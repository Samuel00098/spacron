import { useState } from 'react';
import Dropdown from './Dropdown';

/** Longest a run may be given: 12 hours, the most the box will honour. */
export const MAX_RUN_MINUTES = 12 * 60;
const PRESETS = [10, 30, 60, 120, 240];

function label(minutes: number) {
  if (minutes >= 60 && minutes % 60 === 0) return `${minutes / 60} hour${minutes === 60 ? '' : 's'}`;
  return `${minutes} minute${minutes === 1 ? '' : 's'}`;
}

/** How long a run may last: a few presets, or any number of minutes or hours. */
export default function RunLimitControl({ value, onChange, ariaLabel }: { value: number; onChange: (minutes: number) => void; ariaLabel: string }) {
  const custom = !PRESETS.includes(value);
  const [editing, setEditing] = useState(false);
  const showCustom = custom || editing;
  const useHours = value >= 60 && value % 60 === 0;
  const [unit, setUnit] = useState<'minutes' | 'hours'>(useHours ? 'hours' : 'minutes');
  const shown = unit === 'hours' ? value / 60 : value;
  const commit = (n: number, u: 'minutes' | 'hours') => {
    if (!Number.isFinite(n) || n <= 0) return;
    onChange(Math.min(MAX_RUN_MINUTES, Math.max(1, Math.round(u === 'hours' ? n * 60 : n))));
  };
  return <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
    <Dropdown ariaLabel={ariaLabel} value={showCustom ? 'custom' : String(value)}
      onChange={(v) => { if (v === 'custom') setEditing(true); else { setEditing(false); onChange(Number(v)); } }}
      options={[...PRESETS.map((m) => ({ value: String(m), label: label(m) })), { value: 'custom', label: showCustom ? `Custom (${label(value)})` : 'Custom…' }]} />
    {showCustom && <>
      <input type="number" min={1} max={unit === 'hours' ? MAX_RUN_MINUTES / 60 : MAX_RUN_MINUTES} step="any" aria-label={`${ariaLabel}, amount`}
        value={Number.isInteger(shown) ? shown : Number(shown.toFixed(2))} style={{ width: 80 }}
        onChange={(e) => commit(Number(e.target.value), unit)} />
      <Dropdown ariaLabel={`${ariaLabel}, unit`} value={unit}
        onChange={(u) => setUnit(u as 'minutes' | 'hours')}
        options={[{ value: 'minutes', label: 'minutes' }, { value: 'hours', label: 'hours' }]} />
    </>}
  </div>;
}
