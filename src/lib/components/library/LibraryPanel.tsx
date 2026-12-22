import { useCallback, useEffect, useMemo, useState } from 'react';
import { convertFileSrc, invoke } from '@tauri-apps/api/core';
import { useStore } from '$lib/react/useStore';
import { activeProject } from '$lib/stores/workspace';
import { useWorkspaceStore } from '$lib/stores/zustand/workspace';
import { allProjectSettings, isProjectHidden, projectConfigFor } from '$lib/stores/projectSettings';
import { HIDDEN_PROJECTS_KEY, loadPathSet, normalizeProjectPath } from '$lib/components/workspace/projectListPrefs';
import { sessions, devSessions, allProjectSessions, sendPromptToSession, getAgentDisplayName, isAgentSession } from '$lib/stores/terminal';
import { mediaGeneration } from '$lib/stores/settings';
import { editImageInThread } from '$lib/stores/orchestrator';
import { getActiveThreadId } from '$lib/stores/chatThreads';
import { setInteractionMode } from '$lib/stores/interactionMode';
import { showToast } from '$lib/stores/notification';
import {
  cancelMediaGeneration,
  failureNotice,
  fallbackNotice,
  generateMedia,
  imageEditPrompt,
  mediaProviderLabel,
} from '$lib/services/media-generation';
import ImageViewer, { type ViewerImage } from '$lib/components/shared/ImageViewer';
import type { DropdownOption } from '$lib/components/shared/Dropdown';
import { isTauriRuntime } from '$lib/utils/tauri';
import './LibraryPanel.css';

interface GenerationEntry {
  path: string;
  name: string;
  size: number;
  modified: number;
}

interface LibraryImageEntry extends GenerationEntry {
  projectName: string;
  projectRoot: string;
  relativePath: string;
}

/** An edit running on an image provider straight from the Library. */
interface PendingEdit {
  requestId: string;
  sourceName: string;
  prompt: string;
  provider: string;
}

// Re-reads project image folders while the overlay is open so newly generated
// or saved images appear automatically.
const REFRESH_MS = 6000;
const IMAGE_GLOB_PATTERN = '(?i)\\.(png|jpe?g|webp|gif|bmp|avif|svg)$';

const API_TARGET = 'api:';
const AGENT_TARGET = 'agent:';
const CHAT_TARGET = 'chat';

function agentEditRequest(image: ViewerImage, request: string, markPath?: string): string {
  const references = markPath ? [image.path!, markPath] : [image.path!];
  return [
    `Edit the image at ${image.path} (open it first if you can view images).`,
    `Requested change: ${request}`,
    '',
    `Call Spacron's generate_image tool with reference_images ${JSON.stringify(references)} and this prompt:`,
    imageEditPrompt(request, Boolean(markPath)),
    '',
    "It saves the result in the project's generations folder, where it shows up in the Library. Tell me the saved path when it is done.",
  ].join('\n');
}

function joinPath(root: string, relative: string): string {
  const sep = root.includes('\\') ? '\\' : '/';
  const cleanRoot = root.replace(/[\\/]+$/, '');
  const cleanRel = relative.replace(/^[\\/]+/, '').replace(/[\\/]+/g, sep);
  return `${cleanRoot}${sep}${cleanRel}`;
}

function relativeFromRoot(root: string, fullPath: string): string {
  const normRoot = root.replace(/\\/g, '/').replace(/\/+$/, '');
  const normPath = fullPath.replace(/\\/g, '/');
  if (normPath.toLowerCase().startsWith(`${normRoot.toLowerCase()}/`)) {
    return normPath.slice(normRoot.length + 1);
  }
  return fullPath;
}

/**
 * The Library overlay: shows images across all projects currently listed in the
 * app (both generated images and image files inside open projects). Hovering an
 * image reveals its file path so you immediately know where it lives.
 */
export default function LibraryPanel() {
  const project = useStore(activeProject);
  const workspaceProjects = useWorkspaceStore((s) => s.projects);
  const recentWorkspacesList = useWorkspaceStore((s) => s.recentWorkspaces) || [];
  const allProjectConfigs = useStore(allProjectSettings);
  const shellSessions = useStore(sessions);
  const devShellSessions = useStore(devSessions);
  const everySession = useStore(allProjectSessions);
  const mediaSettings = useStore(mediaGeneration);
  const [entries, setEntries] = useState<LibraryImageEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  // A snapshot: the grid refreshes underneath, which must not move the open image.
  const [viewer, setViewer] = useState<{ images: ViewerImage[]; index: number; projectRoot: string | null } | null>(null);
  const [pending, setPending] = useState<PendingEdit[]>([]);

  const listedProjects = useMemo(() => {
    const legacyHidden = loadPathSet(HIDDEN_PROJECTS_KEY);
    const byNormPath = new Map<string, { id: string | null; name: string; root_path: string }>();
    const add = (rootPath: string, fallbackName: string, id: string | null = null) => {
      if (!rootPath) return;
      const norm = normalizeProjectPath(rootPath);
      if (isProjectHidden(allProjectConfigs, rootPath, id, legacyHidden.has(norm))) return;
      const baseName = fallbackName?.trim() || rootPath.replace(/\\/g, '/').split('/').filter(Boolean).pop() || rootPath;
      const displayName = projectConfigFor(allProjectConfigs, rootPath, id).displayName || baseName;
      const existing = byNormPath.get(norm);
      byNormPath.set(norm, {
        id: id ?? existing?.id ?? null,
        name: displayName,
        root_path: rootPath,
      });
    };
    for (const ws of recentWorkspacesList) {
      const paths = ws.project_paths ?? [];
      for (const p of paths) {
        const name = paths.length > 1 ? p.replace(/\\/g, '/').split('/').filter(Boolean).pop() || p : ws.name;
        add(p, name, null);
      }
    }
    for (const live of workspaceProjects.values()) {
      add(live.root_path, live.name, live.id);
    }
    if (project) {
      add(project.root_path, project.name, project.id);
    }
    return Array.from(byNormPath.values());
  }, [recentWorkspacesList, workspaceProjects, project, allProjectConfigs]);

  const refresh = useCallback(async () => {
    if (!isTauriRuntime() || listedProjects.length === 0) {
      setEntries([]);
      return;
    }
    try {
      const perProject = await Promise.all(
        listedProjects.map(async (proj): Promise<LibraryImageEntry[]> => {
          const seen = new Map<string, LibraryImageEntry>();
          const gens = await invoke<GenerationEntry[]>('list_generations', { projectRoot: proj.root_path }).catch(() => []);
          for (const g of gens) {
            const key = normalizeProjectPath(g.path);
            seen.set(key, {
              ...g,
              projectName: proj.name,
              projectRoot: proj.root_path,
              relativePath: relativeFromRoot(proj.root_path, g.path),
            });
          }
          // Scan all image files inside projects accessible to the workspace root guard.
          const globbed = await invoke<string[]>('fs_glob_files', {
            rootPath: proj.root_path,
            pattern: IMAGE_GLOB_PATTERN,
            matchAnywhere: true,
            max: 200,
          }).catch(() => []);
          const toAllow: string[] = [];
          for (const rel of globbed) {
            const fullPath = joinPath(proj.root_path, rel);
            const key = normalizeProjectPath(fullPath);
            if (seen.has(key)) continue;
            const name = rel.split('/').pop() || rel;
            toAllow.push(fullPath);
            seen.set(key, {
              path: fullPath,
              name,
              size: 0,
              modified: 0,
              projectName: proj.name,
              projectRoot: proj.root_path,
              relativePath: rel,
            });
          }
          if (toAllow.length > 0) {
            await Promise.allSettled(
              toAllow.map((path) => invoke('fs_allow_media', { path })),
            );
          }
          return Array.from(seen.values());
        }),
      );
      const merged = perProject.flat().sort((a, b) =>
        b.modified - a.modified
        || a.projectName.localeCompare(b.projectName, undefined, { numeric: true, sensitivity: 'base' })
        || a.relativePath.localeCompare(b.relativePath, undefined, { numeric: true, sensitivity: 'base' }),
      );
      setEntries(merged);
      setError(null);
    } catch (err) {
      setError(String(err ?? 'Could not load project images'));
    }
  }, [listedProjects]);

  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => void refresh(), REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [refresh]);

  const images: ViewerImage[] = useMemo(
    () => (entries ?? []).map((entry) => ({ src: convertFileSrc(entry.path), name: entry.name, path: entry.path })),
    [entries],
  );

  const agents = useMemo(
    () => {
      const byId = new Map([...everySession, ...shellSessions, ...devShellSessions].map((s) => [s.id, s]));
      return [...byId.values()].filter((s) => s.isRunning && isAgentSession(s) && !s.hidden && (!project || s.projectId === project.id));
    },
    [everySession, shellSessions, devShellSessions, project],
  );

  const editTargets: DropdownOption[] = useMemo(() => {
    const product = (preset: string | null | undefined) => getAgentDisplayName(preset) ?? preset ?? 'Agent';
    return [
      { value: `${API_TARGET}auto`, label: 'Image API' },
      ...agents.map((s) => ({
        value: `${AGENT_TARGET}${s.id}`,
        label: s.agentName ? `${s.agentName} (${product(s.agentPreset)})` : product(s.agentPreset),
      })),
      ...(agents.length === 0
        ? [{ value: `${AGENT_TARGET}none`, label: 'No agents open in this project', disabled: true, tooltip: 'Start an agent in this project and it appears here' }]
        : []),
      { value: `${API_TARGET}chatgpt`, label: 'ChatGPT' },
      { value: `${API_TARGET}openai`, label: 'OpenAI API' },
      { value: CHAT_TARGET, label: 'Chat' },
    ];
  }, [agents]);

  async function editWithProvider(
    image: ViewerImage,
    request: string,
    markPath: string | undefined,
    provider: string,
    targetProjectRoot: string | null,
  ) {
    const requestId = crypto.randomUUID();
    const label = provider === 'auto' ? 'Image API' : mediaProviderLabel(provider);
    setPending((list) => [{ requestId, sourceName: image.name, prompt: request, provider: label }, ...list]);
    try {
      const result = await generateMedia({
        requestId,
        kind: 'image',
        prompt: imageEditPrompt(request, Boolean(markPath)),
        referenceImages: markPath ? [image.path!, markPath] : [image.path!],
        projectRoot: targetProjectRoot ?? project?.root_path ?? null,
        settings: provider === 'auto' ? mediaSettings : { ...mediaSettings, imageProvider: provider as typeof mediaSettings.imageProvider },
      });
      showToast(fallbackNotice(result) ?? `Edited with ${mediaProviderLabel(result.provider)}`, 'success');
      await refresh();
    } catch (err) {
      const message = String(err ?? 'the edit failed');
      if (!message.startsWith('cancelled:')) showToast(failureNotice(message, 'image')?.replace(/\*\*/g, '') ?? `The edit failed: ${message}`, 'error', 8000);
    } finally {
      setPending((list) => list.filter((p) => p.requestId !== requestId));
    }
  }

  function onEdit(image: ViewerImage, request: string, markPath?: string, target?: string) {
    if (!image.path) return;
    const ownerEntry = entries?.find((e) => e.path === image.path) ?? null;
    const targetRoot = ownerEntry?.projectRoot ?? viewer?.projectRoot ?? project?.root_path ?? null;
    const chosen = target ?? `${API_TARGET}auto`;
    if (chosen.startsWith(API_TARGET)) {
      void editWithProvider(image, request, markPath, chosen.slice(API_TARGET.length), targetRoot);
      return;
    }
    if (chosen === CHAT_TARGET && project) {
      void editImageInThread({
        projectId: project.id,
        rootPath: targetRoot ?? project.root_path,
        threadId: getActiveThreadId(project.id) ?? undefined,
        imagePath: image.path,
        imageName: image.name,
        markPath,
        prompt: request,
      });
      setInteractionMode('chat');
      return;
    }
    if (chosen.startsWith(AGENT_TARGET)) {
      const id = Number(chosen.slice(AGENT_TARGET.length));
      const session = agents.find((s) => s.id === id);
      if (!session) { showToast('That agent is no longer running', 'warning'); return; }
      sendPromptToSession(id, agentEditRequest(image, request, markPath), session.agentPreset);
      showToast(`Sent the edit to ${session.agentName ?? getAgentDisplayName(session.agentPreset) ?? 'the agent'}`, 'success');
    }
  }

  if (listedProjects.length === 0) {
    return <div className="library-panel"><p className="library-empty">Open a project to see images across your projects.</p></div>;
  }

  return (
    <div className="library-panel">
      <header className="library-head">
        <span className="library-count">
          {entries ? `${entries.length} image${entries.length === 1 ? '' : 's'}` : 'Loading…'}
          {listedProjects.length > 1 ? ` across ${listedProjects.length} projects` : ''}
        </span>
        <button type="button" className="library-button" onClick={() => void refresh()}>Refresh</button>
      </header>
      {error && <p className="library-error">{error}</p>}
      <div className="library-scroll">
        {entries && entries.length === 0 && pending.length === 0 ? (
          <p className="library-empty">No images found in your open projects yet.</p>
        ) : (
          <ul className="library-grid">
            {pending.map((p) => (
              <li key={p.requestId} className="library-card pending">
                <div className="library-thumb">
                  <span className="library-pending-label">Editing with {p.provider}…</span>
                </div>
                <div className="library-meta">
                  <span className="library-name" title={p.prompt}>{p.prompt}</span>
                  <button type="button" className="library-button" onClick={() => cancelMediaGeneration(p.requestId)}>Cancel</button>
                </div>
              </li>
            ))}
            {(entries ?? []).map((entry, index) => (
              <li key={entry.path} className="library-card">
                <button
                  type="button"
                  className="library-thumb"
                  onClick={() => setViewer({ images, index, projectRoot: entry.projectRoot })}
                  title={entry.path}
                >
                  <img src={images[index].src} alt={entry.name} loading="lazy" draggable={false} />
                  <span className="library-path-overlay" title={entry.path}>
                    <span className="library-path-text">{entry.path}</span>
                  </span>
                </button>
                <div className="library-meta">
                  <span className="library-name" title={entry.path}>{entry.name}</span>
                  <span className="library-project-tag" title={entry.projectRoot}>{entry.projectName}</span>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
      {viewer && (
        <ImageViewer
          images={viewer.images}
          startIndex={viewer.index}
          projectRoot={viewer.projectRoot ?? project?.root_path ?? null}
          onClose={() => setViewer(null)}
          onRename={(previous, renamed) => {
            setViewer((current) => current ? {
              ...current, images: current.images.map((entry) => entry.path === previous.path ? renamed : entry),
            } : null);
            void refresh();
          }}
          onEdit={onEdit}
          editTargets={editTargets}
          defaultEditTarget={`${API_TARGET}auto`}
        />
      )}
    </div>
  );
}
