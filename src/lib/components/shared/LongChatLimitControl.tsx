import { useState } from 'react';
import Dropdown from '$lib/components/shared/Dropdown';
import { useStore } from '$lib/react/useStore';
import { clampLimit, LONG_CHAT_LIMITS, longChatLimit, MAX_LIMIT_K, MIN_LIMIT_K } from '$lib/services/long-chat';

const CUSTOM = 'custom';

/** The warning size: a preset, or the user's own number in thousands of tokens. */
export default function LongChatLimitControl() {
  const limit = useStore(longChatLimit);
  const [chosen, setChosen] = useState(false);
  // What is being typed; null shows the saved value.
  const [draft, setDraft] = useState<string | null>(null);
  const custom = chosen || !(LONG_CHAT_LIMITS as readonly number[]).includes(limit);

  // Saved on leaving the field, so "1" on the way to "130" is not clamped.
  const commit = () => {
    if (draft == null) return;
    const next = clampLimit(Number(draft));
    if (draft.trim() && next != null) longChatLimit.set(next);
    setDraft(null);
  };

  return (
    <div className="long-chat-custom">
      {custom && (
        <>
          <input
            type="number"
            aria-label="Custom warning size in thousands of tokens"
            min={MIN_LIMIT_K}
            max={MAX_LIMIT_K}
            step={10}
            value={draft ?? String(limit ? limit / 1000 : '')}
            onChange={(event) => setDraft(event.target.value)}
            onBlur={commit}
            onKeyDown={(event) => {
              if (event.key === 'Enter') commit();
            }}
          />
          <span>k tokens</span>
        </>
      )}
      <Dropdown
        options={[
          ...LONG_CHAT_LIMITS.map((value) => ({ value: String(value), label: value ? `${value / 1000}k tokens` : 'Off' })),
          { value: CUSTOM, label: 'Custom…' },
        ]}
        value={custom ? CUSTOM : String(limit)}
        onChange={(value) => {
          setDraft(null);
          setChosen(value === CUSTOM);
          if (value !== CUSTOM) longChatLimit.set(Number(value));
          // Starting from Off there is no number to edit yet.
          else if (!limit) longChatLimit.set(120_000);
        }}
        ariaLabel="Long conversation warning size"
      />
    </div>
  );
}
