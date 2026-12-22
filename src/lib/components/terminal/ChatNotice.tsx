import { AgentBrandMark } from '$lib/components/shared/useAgentBrand';
import type { TerminalChatItem } from '$lib/services/terminal-chat';

export default function ChatNotice({ item }: { item: TerminalChatItem }) {
  const agentSwitch = item.agentSwitch;
  if (!agentSwitch) {
    const legacySwitch = item.text.startsWith('Switched to ');
    return (
      <div className={legacySwitch ? 'terminal-chat-notice terminal-chat-switch-divider' : 'terminal-chat-notice'}>
        {item.text}
      </div>
    );
  }

  const { from, to, model, effort, fromModel } = agentSwitch;
  const sameAgent = from.command === to.command;
  return (
    <div className="terminal-chat-switch-divider">
      <div className="terminal-chat-switch-card">
        <div className="terminal-chat-switch-agents" role="group" aria-label={item.text}>
          <span className="terminal-chat-switch-agent" aria-hidden="true">
            <AgentBrandMark command={from.command} name={sameAgent ? fromModel || 'Default' : from.name} className="terminal-chat-switch-mark" />
            {sameAgent ? fromModel || 'Default' : from.name}
          </span>
          <span className="terminal-chat-switch-arrow" aria-hidden="true">→</span>
          <span className="terminal-chat-switch-agent" aria-hidden="true">
            <AgentBrandMark command={to.command} name={sameAgent ? model || 'Default' : to.name} className="terminal-chat-switch-mark" />
            {sameAgent ? model || 'Default' : to.name}
          </span>
        </div>
        <div className="terminal-chat-switch-details">
          {!sameAgent && model && <span>{model}</span>}
          {effort && <span>{effort} effort</span>}
          <span>Context handed over to {sameAgent ? model || 'the default model' : to.name}</span>
        </div>
      </div>
    </div>
  );
}
