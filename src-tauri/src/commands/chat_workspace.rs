use crate::state::AppState;
use crate::workspace::project::Project;
use std::path::{Path, PathBuf};
use crate::rpc::{HostHandle, State};

fn chat_root(config_dir: &Path, workspace_id: &str) -> Result<PathBuf, String> {
    if workspace_id.is_empty() || workspace_id.len() > 128
        || !workspace_id.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_') {
        return Err("Invalid chat workspace identifier".into());
    }
    let base = config_dir.join("chat-files");
    std::fs::create_dir_all(&base).map_err(|e| e.to_string())?;
    let base = std::fs::canonicalize(base).map_err(|e| e.to_string())?;
    // A chat given a named folder remembers where it is. Identifiers cannot
    // hold a dot, so this file never collides with a chat's own folder.
    if let Ok(saved) = std::fs::read_to_string(base.join(format!("{workspace_id}.folder"))) {
        let root = PathBuf::from(saved.trim());
        std::fs::create_dir_all(&root).map_err(|e| e.to_string())?;
        let root = std::fs::canonicalize(root).map_err(|e| e.to_string())?;
        return Ok(crate::commands::clean_path_buf(root));
    }
    let root = base.join(workspace_id);
    std::fs::create_dir_all(&root).map_err(|e| e.to_string())?;
    let root = std::fs::canonicalize(root).map_err(|e| e.to_string())?;
    if !root.starts_with(&base) { return Err("Chat workspace is outside its file area".into()); }
    Ok(crate::commands::clean_path_buf(root))
}

/// The first words of free text as a lowercase, dashed folder name part.
fn slug(text: &str) -> String {
    let kept: String = text
        .chars()
        .map(|c| if c.is_alphanumeric() { c } else { ' ' })
        .collect();
    let mut name = String::new();
    for word in kept.split_whitespace().take(6) {
        if !name.is_empty() && name.chars().count() + word.chars().count() >= 40 {
            break;
        }
        if !name.is_empty() {
            name.push('-');
        }
        name.extend(word.to_lowercase().chars().take(40));
    }
    if name.is_empty() { "chat".into() } else { name }
}

/// `2026-12-23-plan-a-herb-garden-44dda70a`: the (UTC) day, the first words, and
/// a code that keeps two chats with the same first words apart.
pub(super) fn folder_name(text: &str) -> String {
    let days = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |since| since.as_secs() / 86_400);
    let (y, m, d) = crate::commands::agent_transcript::civil_from_days(days as i64);
    let code = uuid::Uuid::new_v4().simple().to_string();
    format!("{y:04}-{m:02}-{d:02}-{}-{}", slug(text), &code[..8])
}

/// `~/.spacron/scratch`, where new chats keep their files.
pub(super) fn scratch_shelf(config_dir: &Path) -> PathBuf {
    dirs::home_dir().map_or_else(|| config_dir.join("scratch"), |home| home.join(".spacron").join("scratch"))
}

/// Where a new chat's files go: its own dated folder in `shelf`, named after
/// `name`. A chat that already has a folder, named or hidden, keeps it, so an
/// agent can still resume there.
fn named_chat_root(config_dir: &Path, shelf: &Path, workspace_id: &str, name: &str) -> Result<PathBuf, String> {
    let pointer = config_dir.join("chat-files").join(format!("{workspace_id}.folder"));
    // `chat_root` validates the identifier before it is used as a path below.
    let known = pointer.exists() || config_dir.join("chat-files").join(workspace_id).exists();
    let valid = !workspace_id.is_empty() && workspace_id.len() <= 128
        && workspace_id.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_');
    if known || !valid {
        return chat_root(config_dir, workspace_id);
    }
    std::fs::create_dir_all(config_dir.join("chat-files")).map_err(|e| e.to_string())?;
    let mut builder = std::fs::DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    std::os::unix::fs::DirBuilderExt::mode(&mut builder, 0o700);
    let folder = shelf.join(folder_name(name));
    builder.create(&folder).map_err(|e| e.to_string())?;
    std::fs::write(&pointer, folder.to_string_lossy().as_bytes()).map_err(|e| e.to_string())?;
    chat_root(config_dir, workspace_id)
}

#[spacron_rpc_macro::spacron_command(async)]
pub fn chat_workspace_open(
    workspace_id: String,
    name: Option<String>,
    state: State<AppState>,
) -> Result<Project, String> {
    let name = name.as_deref().unwrap_or("Chat");
    let root = named_chat_root(&state.config_dir, &scratch_shelf(&state.config_dir), &workspace_id, name)?;
    Ok(state.workspace_manager.register_chat_workspace(&workspace_id, root))
}

#[spacron_rpc_macro::spacron_command(async)]
pub fn chat_workspace_reveal(workspace_id: String, app: HostHandle, state: State<AppState>) -> Result<(), String> {
    let root = chat_root(&state.config_dir, &workspace_id)?;
    app.open_external(root.to_string_lossy().as_ref()).map_err(|e| format!("Could not open chat files: {e}"))
}

fn copy_chat_files(source: &Path, target: &Path, root: &Path, files: &mut Vec<String>) -> Result<(), String> {
    for entry in std::fs::read_dir(source).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        // Execution checkpoints and worker leases belong to the original chat.
        if source == root && entry.file_name() == ".spacron" { continue; }
        let kind = entry.file_type().map_err(|e| e.to_string())?;
        if kind.is_symlink() { return Err("Chat files contain a symbolic link. Export regular files before creating a project.".into()); }
        let from = entry.path();
        let to = target.join(entry.file_name());
        if kind.is_dir() {
            if to.exists() && std::fs::symlink_metadata(&to).map_err(|e| e.to_string())?.file_type().is_symlink() {
                return Err("Project destination contains a symbolic link".into());
            }
            std::fs::create_dir_all(&to).map_err(|e| e.to_string())?;
            copy_chat_files(&from, &to, root, files)?;
        } else if kind.is_file() {
            let bytes = std::fs::read(&from).map_err(|e| e.to_string())?;
            use std::io::Write;
            match std::fs::OpenOptions::new().write(true).create_new(true).open(&to) {
                Ok(mut file) => file.write_all(&bytes).map_err(|e| e.to_string())?,
                Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
                    let metadata = std::fs::symlink_metadata(&to).map_err(|e| e.to_string())?;
                    if !metadata.is_file() || metadata.file_type().is_symlink() || std::fs::read(&to).map_err(|e| e.to_string())? != bytes {
                        return Err("An exported chat file already exists with different content; it was not overwritten.".into());
                    }
                }
                Err(e) => return Err(e.to_string()),
            }
            files.push(from.strip_prefix(root).map_err(|e| e.to_string())?.to_string_lossy().replace('\\', "/"));
        }
    }
    Ok(())
}

#[spacron_rpc_macro::spacron_command(async)]
pub fn chat_workspace_export(workspace_id: String, project_id: String, state: State<AppState>) -> Result<Vec<String>, String> {
    let source = chat_root(&state.config_dir, &workspace_id)?;
    let project = state.workspace_manager.list_projects().into_iter().find(|p| p.id == project_id && !p.id.starts_with("chat-"))
        .ok_or_else(|| "Open the destination project before exporting chat files".to_string())?;
    let target = std::fs::canonicalize(&project.root_path).map_err(|e| e.to_string())?;
    if target.starts_with(&source) || source.starts_with(&target) { return Err("The chat and project file areas must be separate".into()); }
    let mut files = Vec::new();
    copy_chat_files(&source, &target, &source, &mut files)?;
    Ok(files)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn temporary() -> PathBuf { let path = std::env::temp_dir().join(format!("spacron-chat-test-{}", uuid::Uuid::new_v4())); std::fs::create_dir_all(&path).unwrap(); path }
    #[test]
    fn chat_paths_are_stable_and_identifiers_cannot_escape() {
        let config = temporary();
        let root = chat_root(&config, "chat-thread-123").unwrap();
        assert_eq!(root, chat_root(&config, "chat-thread-123").unwrap());
        for id in ["../outside", "", "a/b", "C:\\outside"] { assert!(chat_root(&config, id).is_err()); }
        std::fs::remove_dir_all(config).unwrap();
    }
    #[test]
    fn a_new_chat_gets_a_named_folder_and_keeps_it() {
        let base = temporary();
        let config = base.join("config");
        let shelf = base.join("scratch");
        let first = named_chat_root(&config, &shelf, "ss_1", "Plan a herb garden: balcony?").unwrap();
        let home = crate::commands::clean_path_buf(std::fs::canonicalize(&shelf).unwrap());
        assert_eq!(first.parent(), Some(home.as_path()));
        let folder = first.file_name().unwrap().to_string_lossy().into_owned();
        assert_eq!(&folder[10..folder.len() - 8], "-plan-a-herb-garden-balcony-");
        assert!(folder.starts_with("20") && folder.as_bytes()[4] == b'-' && folder.as_bytes()[7] == b'-');
        // Later calls, with or without a name, find the same folder.
        assert_eq!(first, named_chat_root(&config, &shelf, "ss_1", "something else").unwrap());
        assert_eq!(first, chat_root(&config, "ss_1").unwrap());
        // Same name, separate folder, even once the first was cleaned away.
        std::fs::remove_dir_all(&first).unwrap();
        let second = named_chat_root(&config, &shelf, "ss_2", "Plan a herb garden balcony").unwrap();
        assert_ne!(first, second);
        // A cleaned folder comes back empty at the same path.
        assert_eq!(first, chat_root(&config, "ss_1").unwrap());
        assert!(first.is_dir());
        // A chat that already had a hidden folder is left there.
        let old = chat_root(&config, "ss_old").unwrap();
        assert_eq!(old, named_chat_root(&config, &shelf, "ss_old", "Renamed").unwrap());
        // Existing named folders outside app data keep their saved paths.
        let legacy = base.join("Documents").join("Spacron Chats").join("Research");
        std::fs::create_dir_all(&legacy).unwrap();
        std::fs::write(legacy.join("report.md"), "Saved research").unwrap();
        std::fs::write(
            config.join("chat-files/ss_legacy.folder"),
            legacy.to_string_lossy().as_bytes(),
        ).unwrap();
        let reopened = named_chat_root(&config, &shelf, "ss_legacy", "Research").unwrap();
        assert_eq!(reopened, crate::commands::clean_path_buf(std::fs::canonicalize(legacy).unwrap()));
        assert_eq!(std::fs::read_to_string(reopened.join("report.md")).unwrap(), "Saved research");
        assert!(named_chat_root(&config, &shelf, "../outside", "x").is_err());
        assert_eq!(slug("../.."), "chat");
        assert_eq!(slug("One two three four five six seven"), "one-two-three-four-five-six");
        assert_eq!(slug(&"x".repeat(200)).len(), 40);
        std::fs::remove_dir_all(base).unwrap();
    }
    #[test]
    fn registering_chat_files_keeps_the_active_project_and_recents() {
        let base = temporary();
        let manager = crate::workspace::manager::WorkspaceManager::new(base.clone(), std::sync::Arc::new(std::sync::RwLock::new(None)));
        let project = manager.open_project(base.clone()).unwrap();
        manager.set_active_project(Some(project.id.clone()));
        let chat = manager.register_chat_workspace("standalone-123", chat_root(&base, "standalone-123").unwrap());
        assert_eq!(chat.id, "chat-standalone-123");
        assert_eq!(manager.get_active_project().unwrap().id, project.id);
        assert_eq!(manager.get_recent_projects().len(), 1);
        assert!(manager.list_projects().iter().any(|p| p.id == chat.id));
        std::fs::remove_dir_all(base).unwrap();
    }
    #[test]
    fn export_preserves_files_and_retries_without_overwriting_or_copying_checkpoints() {
        let base = temporary(); let source = base.join("source"); let target = base.join("target");
        std::fs::create_dir_all(source.join("notes")).unwrap(); std::fs::create_dir_all(source.join(".spacron")).unwrap(); std::fs::create_dir_all(&target).unwrap();
        std::fs::write(source.join("notes/idea.md"), "Keep this decision").unwrap(); std::fs::write(source.join(".spacron/checkpoint.json"), "private state").unwrap();
        let mut files = vec![]; copy_chat_files(&source, &target, &source, &mut files).unwrap();
        assert_eq!(files, vec!["notes/idea.md"]); assert!(!target.join(".spacron").exists());
        copy_chat_files(&source, &target, &source, &mut vec![]).unwrap();
        std::fs::write(target.join("notes/idea.md"), "User changed this").unwrap();
        assert!(copy_chat_files(&source, &target, &source, &mut vec![]).is_err());
        assert_eq!(std::fs::read_to_string(target.join("notes/idea.md")).unwrap(), "User changed this");
        std::fs::remove_dir_all(base).unwrap();
    }
}
