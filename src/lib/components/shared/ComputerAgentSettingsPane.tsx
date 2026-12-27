/** Settings > Computer agent: who works from the pill, and what it may use (docs/computer-use.md). */
import { useEffect, useState, type ReactNode } from 'react';
import { useStore } from '$lib/react/useStore';
import { computerUse } from '$lib/stores/settings';
import { computerUseSupported } from '$lib/stores/computerUse';
import { agentPillEnabled, agentPillShortcut, toggleAgentPill } from '$lib/services/agent-pill';
import { getComputerAgentChoice, saveComputerAgentChoice, type ComputerAgentChoice } from '$lib/services/computer-agent';
import {
  DEFAULT_COMPUTER_AGENT_NAME, getComputerAgentName, MAX_COMPUTER_AGENT_NAME, saveComputerAgentName,
} from '$lib/services/computer-agent-name';
import { thinkingCanBeSet } from '$lib/services/computer-agent-ready';
import { modelTogglesFor } from '$lib/services/model-toggles';
import {
  loadStructuredAgentModels, resolveStructuredAgentModels, useStructuredAgentCatalog,
} from '$lib/services/structured-chat/agent-catalog';
import {
  getLiveVoiceSettings, getScreenVoiceChoice, getScreenVoiceControlMode, listScreenVoiceModels, listScreenVoices, liveVoiceProviders,
  resolveScreenVoiceSettings, saveScreenVoiceChoice, type LiveVoiceSettings, type ScreenVoiceChoice, type ScreenVoiceControlMode,
} from '$lib/services/live-voice-settings';
import { customProviders } from '$lib/stores/customProviders';
import type { AiProviderId } from '$lib/stores/settings';
import type { SettingsTab } from '$lib/types/layout';
import { formatShortcutLabel } from '$lib/utils/shortcut-label';
import LiveAgentVoice from '$lib/components/terminal/LiveAgentVoice';
import Dropdown, { type DropdownOption } from './Dropdown';
import { AgentBrandMark } from './useAgentBrand';

const key = (value: string) => value.toLowerCase().replace(/\s+/g, '-');

const toOption = ({ id, label }: { id: string; label: string }): DropdownOption => ({ value: id, label });

/** Keeps the saved choice visible while the list loads, or when it is no longer in it. */
const withPicked = (value: string, options: DropdownOption[]): DropdownOption[] =>
  !value || options.some((option) => option.value === value) ? options : [...options, { value, label: value }];

function Card({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="settings-card" data-settings-section={key(title)}>
      <h3>{title}</h3>
      <div className="settings-card-body">{children}</div>
    </section>
  );
}

function Row({ title, detail, children }: { title: string; detail?: string; children: ReactNode }) {
  return (
    <div className="settings-control-row" data-settings-key={key(title)}>
      <div className="settings-control-copy"><span>{title}</span><small>{detail}</small></div>
      <div className="settings-control">{children}</div>
    </div>
  );
}

function Toggle({ label, checked, disabled, onChange }: { label: string; checked: boolean; disabled?: boolean; onChange: () => void }) {
  return (
    <button type="button" className={`settings-toggle${checked ? ' active' : ''}`} aria-label={label} aria-pressed={checked}
      disabled={disabled} onClick={onChange}>
      <span />
    </button>
  );
}

export default function ComputerAgentSettingsPane({ onOpenTab }: { onOpenTab: (tab: SettingsTab) => void }) {
  const [choice, setChoice] = useState<ComputerAgentChoice>(getComputerAgentChoice);
  const [models, setModels] = useState(() => resolveStructuredAgentModels(choice.provider));
  const [supported, setSupported] = useState<boolean | null>(null);
  const allowed = useStore(computerUse) === true;
  const pillOn = useStore(agentPillEnabled);
  const shortcut = useStore(agentPillShortcut);
  const [voice, setVoice] = useState(getScreenVoiceChoice);
  const [voiceModels, setVoiceModels] = useState<DropdownOption[]>([]);
  const [voices, setVoices] = useState<DropdownOption[]>([]);
  const [voiceProblem, setVoiceProblem] = useState('');
  /** What a call would really use, so its names can be shown. Null while unknown, or when a key or model is missing. */
  const [inUse, setInUse] = useState<LiveVoiceSettings | null>(null);
  const [inUseProblem, setInUseProblem] = useState('');
  const provider: AiProviderId = voice.provider || inUse?.provider || 'google';
  const model = voice.model || inUse?.model || '';
  const voiceId = voice.voice || inUse?.voice || '';
  const voiceControlMode: ScreenVoiceControlMode = getScreenVoiceControlMode(voice);
  const isCustom = !liveVoiceProviders.some(({ id }) => id === provider);
  const custom = useStore(customProviders);
  const catalog = useStructuredAgentCatalog();

  useEffect(() => { void computerUseSupported().then(setSupported); }, []);
  useEffect(() => {
    let current = true;
    setModels(resolveStructuredAgentModels(choice.provider));
    void loadStructuredAgentModels(choice.provider)
      .then((list) => { if (current) setModels(list); })
      .catch(() => { /* the agent's default still works */ });
    return () => { current = false; };
  }, [choice.provider]);

  useEffect(() => {
    let current = true;
    setInUse(null);
    setInUseProblem('');
    // Settles first: a custom provider's voice is typed in letter by letter.
    const timer = setTimeout(() => {
      void resolveScreenVoiceSettings(getLiveVoiceSettings(), { provider: voice.provider, model: voice.model, voice: voice.voice })
        .then((settings) => { if (current) setInUse(settings); })
        .catch((failure) => { if (current) setInUseProblem(failure instanceof Error ? failure.message : String(failure)); });
    }, 150);
    return () => { current = false; clearTimeout(timer); };
  }, [voice.provider, voice.model, voice.voice]);
  useEffect(() => {
    let current = true;
    setVoiceModels([]);
    setVoiceProblem('');
    void listScreenVoiceModels(provider)
      .then((list) => { if (current) setVoiceModels(list.map(toOption)); })
      .catch((failure) => { if (current) setVoiceProblem(failure instanceof Error ? failure.message : String(failure)); });
    return () => { current = false; };
  }, [provider]);
  useEffect(() => {
    let current = true;
    setVoices([]);
    void listScreenVoices(provider, model).then((list) => { if (current) setVoices(list.map(toOption)); });
    return () => { current = false; };
  }, [provider, model]);

  function chooseVoice(next: ScreenVoiceChoice) {
    setVoice(next);
    saveScreenVoiceChoice(next);
  }

  const pickedModel = models.find((model) => (choice.model ? model.id === choice.model : model.isDefault));
  const thinking = choice.thinking ?? 'low';
  const hasFastMode = choice.provider === 'claude' || choice.provider === 'codex';
  const canBeFast = modelTogglesFor(choice.provider, pickedModel ?? null, []).some(({ id }) => id === 'fast');
  const fastUnavailable = Boolean(pickedModel && !canBeFast);
  const thinkingName = (level: string) => (level === 'xhigh' ? 'Extra high' : level.charAt(0).toUpperCase() + level.slice(1));

  const [name, setName] = useState(getComputerAgentName);

  function choose(next: ComputerAgentChoice) {
    setChoice(next);
    saveComputerAgentChoice(next);
  }

  return <>
    <p className="settings-experimental-note" role="note">
      <strong>Experimental:</strong> Computer agent is still in active development and not yet fully ready for everyday use.
    </p>
    <Card title="The pill">
      <Row title="Show the pill" detail={`A small bar above every app for typing or speaking tasks.${shortcut ? ` ${formatShortcutLabel(shortcut)} starts listening.` : ''}`}>
        <Toggle label="Toggle the pill" checked={pillOn} onChange={toggleAgentPill} />
      </Row>
      <Row title="Allow computer use" detail={supported === false
        ? 'Not available in this session. On Linux, sign in with an X11 (Xorg) session to use it.'
        : 'Agents ask before each window, unless Full access is on.'}>
        <Toggle label="Toggle computer use" checked={allowed && supported === true} disabled={supported !== true}
          onChange={() => computerUse.set(!allowed)} />
      </Row>
    </Card>
    <Card title="Who does the work">
      <Row title="Name">
        <input type="text" className="settings-input" aria-label="Name" value={name} maxLength={MAX_COMPUTER_AGENT_NAME}
          placeholder={DEFAULT_COMPUTER_AGENT_NAME} onChange={(event) => setName(event.target.value)}
          onBlur={() => { saveComputerAgentName(name); setName(getComputerAgentName()); }}
          onKeyDown={(event) => { if (event.key === 'Enter') event.currentTarget.blur(); }} />
      </Row>
      <Row title="Full access" detail="Runs commands and uses windows without asking. Ctrl+Alt+Esc stops it.">
        <Toggle label="Toggle full access" checked={choice.access === 'full-access'}
          onChange={() => choose({ ...choice, access: choice.access === 'full-access' ? 'ask' : 'full-access', skipConfirm: undefined })} />
      </Row>
      {choice.access === 'full-access' && (
        <Row title="Ask before risky actions" detail="Asks before Send, Post, Buy, Delete and security actions, which often cannot be undone. Payments, passwords and account access always ask.">
          <Toggle label="Toggle ask before risky actions" checked={!choice.skipConfirm}
            onChange={() => choose({ ...choice, skipConfirm: choice.skipConfirm ? undefined : true })} />
        </Row>
      )}
      <Row title="Agent" detail="Screenshots of the windows it uses go to this agent's provider.">
        <Dropdown ariaLabel="Agent" value={choice.provider} placeholder="Choose agent"
          options={catalog.map((entry) => ({
            value: entry.agent, label: entry.name, disabled: !entry.installed,
            sublabel: entry.installed ? undefined : 'Not installed',
            icon: <AgentBrandMark command={entry.command} name={entry.name} />,
          }))}
          onChange={(value) => {
            if (value !== choice.provider) choose({ ...choice, provider: value as ComputerAgentChoice['provider'], model: null, thinking: undefined, fast: undefined });
          }} />
      </Row>
      <Row title="Model" detail="A change starts a new chat.">
        <Dropdown ariaLabel="Model" value={choice.model ?? ''}
          options={[
            { value: '', label: 'Default model' },
            ...models.map((model) => ({ value: model.id, label: model.label, disabled: model.supported === false })),
          ]}
          onChange={(value) => {
            // Another model may not have the picked level.
            if (value !== (choice.model ?? '')) choose({ ...choice, model: value || null, thinking: choice.thinking === 'agent' ? 'agent' : undefined, fast: undefined });
          }} />
      </Row>
      {thinkingCanBeSet(choice.provider) && (
        <Row title="Thinking" detail="Higher is slower but makes fewer mistakes.">
          <Dropdown ariaLabel="Thinking" value={thinking}
            options={withPicked(thinking, [
              { value: 'low', label: 'Quick' },
              { value: 'agent', label: "The agent's default" },
              ...(pickedModel?.reasoningEfforts ?? []).filter((level) => level !== 'low' && level !== 'default').map((level) => ({ value: level, label: thinkingName(level) })),
            ])}
            onChange={(value) => choose({ ...choice, thinking: value === 'low' ? undefined : value })} />
        </Row>
      )}
      {hasFastMode && (
        <Row title="Fast mode" detail={fastUnavailable
          ? 'Not supported by the selected model.'
          : 'Quicker, but uses more of your plan and may cost extra.'}>
          <Toggle label="Toggle fast mode" checked={choice.fast === true && !fastUnavailable} disabled={fastUnavailable}
            onChange={() => choose({ ...choice, fast: choice.fast ? undefined : true })} />
        </Row>
      )}
      <Row title="Dictation">
        <button type="button" className="settings-secondary" onClick={() => onOpenTab('voice')}>Voice settings</button>
      </Row>
    </Card>
    <Card title="Voice agent">
      <Row
        title="Voice control"
        detail={voiceControlMode === 'direct'
          ? 'The voice model controls your screen itself. Used from the next call.'
          : 'The voice model talks; the agent above does the work. Used from the next call.'}
      >
        <div className="option-cards voice-control-options" role="radiogroup" aria-label="Voice control mode">
          {([
            {
              id: 'direct' as const,
              label: 'Voice acts directly on screen',
              desc: 'Fastest. Voice clicks and types itself.',
            },
            {
              id: 'delegate' as const,
              label: 'Voice hands tasks to the computer agent',
              desc: 'Voice listens; the agent above acts.',
            },
          ]).map((opt) => (
            <button
              key={opt.id}
              type="button"
              role="radio"
              aria-checked={voiceControlMode === opt.id}
              className={`option-card${voiceControlMode === opt.id ? ' selected' : ''}`}
              onClick={() => {
                if (voiceControlMode !== opt.id) chooseVoice({ ...voice, controlMode: opt.id });
              }}
            >
              <span className="option-title">{opt.label}</span>
              <span className="option-desc">{opt.desc}</span>
            </button>
          ))}
        </div>
      </Row>
      <Row title="Voice provider" detail="Models with vision see your windows: pictures go to this provider until the call ends.">
        <Dropdown ariaLabel="Voice provider" value={provider}
          options={[
            ...liveVoiceProviders.map(({ id, label }) => ({ value: id, label })),
            ...custom.map(({ id, name }) => ({ value: id, label: name })),
          ]}
          onChange={(value) => {
            if (value !== provider) chooseVoice({ ...voice, provider: value as AiProviderId, model: '', voice: '' });
          }} />
      </Row>
      <Row title="Voice model" detail={voiceProblem || inUseProblem || 'The live model you talk to.'}>
        <Dropdown ariaLabel="Voice model" value={model} placeholder="Choose a model"
          options={withPicked(model, voiceModels)}
          onChange={(value) => {
            // Another model may not have this voice.
            if (value !== model) chooseVoice({ ...voice, provider, model: value, voice: isCustom ? voice.voice : '' });
          }} />
      </Row>
      <Row title="Voice" detail="How it sounds. Used from the next call.">
        {isCustom
          ? <input className="settings-input" aria-label="Voice" value={voice.voice} placeholder="Provider voice ID"
              onChange={(event) => chooseVoice({ ...voice, voice: event.target.value })} />
          : <Dropdown ariaLabel="Voice" value={voiceId} placeholder="Choose a voice"
              options={withPicked(voiceId, voices)}
              onChange={(value) => chooseVoice({ ...voice, provider, model, voice: value })} />}
      </Row>
      <Row title="Preview voice" detail={inUseProblem || 'Your microphone stays off.'}>
        <LiveAgentVoice key={`${inUse?.provider ?? ''}:${inUse?.model ?? ''}:${inUse?.voice ?? ''}`} disabled={!inUse} preview={inUse ?? getLiveVoiceSettings()} />
      </Row>
    </Card>
  </>;
}
