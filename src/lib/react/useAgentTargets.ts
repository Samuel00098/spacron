import { useMemo } from 'react';
import { useStore } from './useStore';
import { sessions, devSessions, activeSessionId, devActiveSessionId, manualPromptTargetId } from '$lib/stores/terminal';
import { structuredChatPanes } from '$lib/services/structured-chat/panes';
import { getPopupAgentTargets } from '$lib/services/agent-target';
import { projectListChat, selectedStandaloneChatId, chatScope } from '$lib/stores/chatNavigation';
import { sideChats } from '$lib/services/structured-chat/side-chats';
import { useStructuredAgentCatalog } from '$lib/services/structured-chat/agent-catalog';

/** Keep visual-context destinations current while an inspector is open. */
export function useAgentTargets() {
  const normal = useStore(sessions);
  const dev = useStore(devSessions);
  const active = useStore(activeSessionId);
  const devActive = useStore(devActiveSessionId);
  const manual = useStore(manualPromptTargetId);
  const panes = useStore(structuredChatPanes);
  const projectChat = useStore(projectListChat);
  const standaloneChat = useStore(selectedStandaloneChatId);
  const scope = useStore(chatScope);
  const side = useStore(sideChats);
  const catalog = useStructuredAgentCatalog();
  return useMemo(() => getPopupAgentTargets(), [
    normal, dev, active, devActive, manual, panes, projectChat, standaloneChat, scope, side, catalog,
  ]);
}
