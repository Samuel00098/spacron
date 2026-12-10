import { get } from '$lib/stores/storeCompat';
import { activeProject, activeProjectId, projects, switchToProject } from '$lib/stores/workspace';
import { showProjectListChat, showStandaloneStructuredChat } from '$lib/stores/chatNavigation';
import { workingRootFor } from '$lib/stores/projectWorktrees';
import { allProjectSettings, projectConfigFor } from '$lib/stores/projectSettings';
import { closeBots } from './bots/bots';
import { structuredChatAgentFor } from './structured-chat/panes';
import { structuredChatProvider } from './structured-chat/registry';
import { createProjectListChatRecord, createStandaloneStructuredRecord } from './structured-chat/session-store';
import { sendStandaloneStructuredMessage, virtualPaneForStandaloneRecord } from './structured-chat/standalone-structured';

export function canSendToSharedAgent(command: string): boolean {
  const provider = structuredChatAgentFor(command);
  return Boolean(provider && structuredChatProvider(provider));
}

interface SharedAgentSend {
  command: string;
  text: string;
  /** Omit to use the active project. Null explicitly opens an independent chat. */
  projectId?: string | null;
  cwd?: string | null;
  standaloneWorkspaceId?: string | null;
  model?: string | null;
  effort?: string | null;
  images?: string[];
}

/** Open the normal chat surface using the sender's selection and workspace. */
export async function sendToSharedAgentChat(request: SharedAgentSend): Promise<number> {
  const { command, images, model, effort } = request;
  const provider = structuredChatAgentFor(command);
  if (!provider || !structuredChatProvider(provider)) {
    throw new Error('Choose an agent that supports Spacron chat.');
  }
  let text = request.text.trim();
  if (!text && !images?.length) throw new Error('Enter a message to send.');
  const project = request.projectId === undefined ? get(activeProject)
    : request.projectId !== null ? get(projects).get(request.projectId) : null;
  if (request.projectId && !project) throw new Error('The source project is no longer open.');
  const instructions = project
    ? projectConfigFor(get(allProjectSettings), project.root_path, project.id)?.customInstructions?.trim()
    : null;
  if (instructions && !text.includes(instructions)) {
    text = [text, `Project Instructions & Guidelines:\n${instructions}`].filter(Boolean).join('\n\n');
  }
  if (project && get(activeProjectId) !== project.id) await switchToProject(project.id);

  const options = { provider, model, effort: effort === 'default' ? null : effort };
  const record = project
    ? createProjectListChatRecord({
      ...options,
      projectId: project.id,
      cwd: request.cwd || workingRootFor(project.id, project.root_path),
    })
    : createStandaloneStructuredRecord({
      ...options,
      cwd: request.standaloneWorkspaceId ? request.cwd ?? undefined : undefined,
      workspaceId: request.standaloneWorkspaceId,
    });
  closeBots();
  if (project) {
    showProjectListChat(project.id, record.id);
  } else {
    showStandaloneStructuredChat(record.id);
  }
  const paneId = virtualPaneForStandaloneRecord(record.id);
  await sendStandaloneStructuredMessage(record.id, text, images);
  const state = structuredChatProvider(provider)?.get(paneId);
  if (state?.status === 'failed' || state?.status === 'closed') {
    throw new Error(state.error || 'The agent could not accept the message.');
  }
  return paneId;
}
