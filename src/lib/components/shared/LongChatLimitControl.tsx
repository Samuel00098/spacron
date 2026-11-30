import { useState } from 'react';
import Dropdown from '$lib/components/shared/Dropdown';
import { useStore } from '$lib/react/useStore';
import { clampLimit, LONG_CHAT_LIMITS, longChatLimit, MAX_LIMIT_K, MIN_LIMIT_K } from '$lib/services/long-chat';

const CUSTOM = 'custom';

interface Props {
  store?: typeof longChatLimit;
  presets?: readonly number[];
  minK?: number;
  maxK?: number;
  /** What 0 is called. */
  offLabel?: string;
  /** Where Custom starts when there is no number yet. */
  startAt?: number;
  name?: string;
}

/** A token size: a preset, or the user's own number in thousands of tokens. */
export default function LongChatLimitControl({
  store = longChatLimit,
  presets = LONG_CHAT_LIMITS,
  minK = MIN_LIMIT_K,
  maxK = MAX_LIMIT_K,
  offLabel = 'Off',
  startAt = 120_000,
  name = 'Long conversation warning size',
}: Props) {
  const limit = useStore(store);
  const [chosen, setChosen] = useState(false);
  // What is being typed; null shows the saved value.
  const [draft, setDraft] = useState<string | null>(null);
  const custom = chosen || !presets.includes(limit);

  // Saved on leaving the field, so "1" on the way to "130" is not clamped.
  const commit = () => {
    if (draft == null) return;
    const next = clampLimit(Number(draft));
    if (draft.trim() && next != null) store.set(Math.min(maxK * 1000, Math.max(minK * 1000, next)));
    setDraft(null);
  };

  return (
    <div className="long-chat-custom">
      {custom && (
        <>
          <input
            type="number"
            aria-label={`${name}: custom, in thousands of tokens`}
            min={minK}
            max={maxK}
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
          ...presets.map((value) => ({ value: String(value), label: value ? `${value / 1000}k tokens` : offLabel })),
          { value: CUSTOM, label: 'Custom…' },
        ]}
        value={custom ? CUSTOM : String(limit)}
        onChange={(value) => {
          setDraft(null);
          setChosen(value === CUSTOM);
          if (value !== CUSTOM) store.set(Number(value));
          // Starting from 0 there is no number to edit yet.
          else if (!limit) store.set(startAt);
        }}
        ariaLabel={name}
      />
    </div>
  );
}
