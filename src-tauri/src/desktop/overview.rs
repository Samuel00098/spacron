//! The rest of the desktop, next to the open windows: the taskbar with its tray,
//! and what lies on the desktop. Names only; nothing is opened or changed.

use std::path::Path;

/// One app on the taskbar, pinned or running.
#[derive(Clone, Debug, PartialEq)]
pub struct TaskbarApp {
    /// As the taskbar says it: "File Explorer - 1 running window pinned".
    pub name: String,
    /// Opens it through `shell:AppsFolder`.
    pub app_id: String,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Taskbar {
    pub apps: Vec<TaskbarApp>,
    /// Network, volume, battery, clock and background apps.
    pub tray: Vec<String>,
}

const MAX_APPS: usize = 40;
const MAX_TRAY: usize = 20;
const MAX_ICONS: usize = 60;
const MAX_NAME_CHARS: usize = 80;

/// One line, and not long: these are other programs' words.
fn short(text: &str) -> String {
    let line = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if line.chars().count() <= MAX_NAME_CHARS {
        return line;
    }
    line.chars().take(MAX_NAME_CHARS).chain(['…']).collect()
}

fn letters(text: &str) -> String {
    text.chars().filter(|c| c.is_alphanumeric()).flat_map(char::to_lowercase).collect()
}

/// Whether this names an app agents must not know of. There is no process to go
/// by here, so any mention of its program name counts.
fn is_blocked(text: &str, blocked: &[String]) -> bool {
    let text = letters(text);
    blocked.iter().map(|name| letters(name.trim().to_lowercase().trim_end_matches(".exe")))
        .any(|name| !name.is_empty() && text.contains(&name))
}

fn is_hidden(entry: &std::fs::DirEntry) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const HIDDEN_OR_SYSTEM: u32 = 0x2 | 0x4;
        if entry.metadata().is_ok_and(|m| m.file_attributes() & HIDDEN_OR_SYSTEM != 0) {
            return true;
        }
    }
    entry.file_name().to_string_lossy().starts_with('.')
}

fn icons_in(dir: &Path) -> Vec<String> {
    let Ok(entries) = std::fs::read_dir(dir) else { return Vec::new() };
    entries.flatten().filter(|e| !is_hidden(e)).map(|e| e.file_name().to_string_lossy().into_owned()).collect()
}

/// The files, folders and shortcuts on the desktop, the shared one included.
pub fn desktop_icons() -> Vec<String> {
    let mut icons = dirs::desktop_dir().map(|dir| icons_in(&dir)).unwrap_or_default();
    #[cfg(windows)]
    if let Some(public) = std::env::var_os("PUBLIC") {
        icons.extend(icons_in(&Path::new(&public).join("Desktop")));
    }
    icons.sort_by_key(|name| name.to_lowercase());
    icons.dedup();
    icons
}

fn section(out: &mut String, title: &str, lines: Vec<String>, max: usize) {
    if lines.is_empty() {
        return;
    }
    out.push_str(&format!("\n{title}:\n"));
    let more = lines.len().saturating_sub(max);
    for line in lines.into_iter().take(max) {
        out.push_str(&format!("* {line}\n"));
    }
    if more > 0 {
        out.push_str(&format!("* …and {more} more\n"));
    }
}

/// Follows the window list, whose lines begin with `- id`; these must not.
pub fn format(taskbar: &Taskbar, icons: &[String], blocked: &[String]) -> String {
    let mut out = String::new();
    let apps = taskbar.apps.iter()
        .filter(|a| !is_blocked(&a.name, blocked) && !is_blocked(&a.app_id, blocked))
        .map(|a| format!("{} · app id {}", short(&a.name), a.app_id.replace(['\r', '\n'], " ")))
        .collect();
    section(&mut out, "Apps on the taskbar (click them in the Taskbar window, or click Search/Start on the Taskbar to open any app)", apps, MAX_APPS);
    let named = |names: &[String]| -> Vec<String> {
        names.iter().filter(|n| !is_blocked(n, blocked)).map(|n| short(n)).filter(|n| !n.is_empty()).collect()
    };
    section(&mut out, "In the taskbar corner", named(&taskbar.tray), MAX_TRAY);
    let icons: Vec<String> = named(icons).into_iter()
        .map(|n| n.strip_suffix(".lnk").map(|s| format!("{s} (shortcut)")).unwrap_or(n))
        .collect();
    section(&mut out, "On the desktop", icons, MAX_ICONS);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn describes_the_taskbar_and_desktop_without_blocked_apps() {
        let app = |name: &str, id: &str| TaskbarApp { name: name.into(), app_id: id.into() };
        let taskbar = Taskbar {
            apps: vec![
                app("File Explorer - 1 running window pinned", "Microsoft.Windows.Explorer"),
                app("My vault pinned", "{6D80}\\KeePass Password Safe 2\\KeePass.exe"),
            ],
            tray: vec!["Network Home\nInternet access".into(), "1Password 8".into()],
        };
        let icons = vec!["Blender.lnk".into(), "- id 9 · notes.txt".into(), "Bitwarden.lnk".into()];
        let blocked = ["keepass.exe", "1password.exe", "bitwarden.exe"].map(String::from);
        let text = format(&taskbar, &icons, &blocked);
        assert!(text.contains("* File Explorer - 1 running window pinned · app id Microsoft.Windows.Explorer\n"));
        assert!(text.contains("* Network Home Internet access\n"));
        assert!(text.contains("* Blender (shortcut)\n"));
        for hidden in ["vault", "KeePass", "1Password", "Bitwarden"] {
            assert!(!text.contains(hidden), "{hidden}");
        }
        // Would read as a window.
        assert!(!text.lines().any(|line| line.starts_with("- id")));
    }

    #[test]
    fn long_lists_are_cut_and_empty_ones_left_out() {
        let icons: Vec<String> = (0..MAX_ICONS + 5).map(|n| format!("file {n}")).collect();
        let text = format(&Taskbar::default(), &icons, &[]);
        assert!(text.ends_with("* …and 5 more\n"));
        assert!(!text.contains("taskbar"));
    }
}
