import { useState } from 'react';
import { redeemCodexReset, type ProviderUsage, type ResetOutcome } from '$lib/stores/usage';

const OUTCOME_NOTE: Record<ResetOutcome, string> = {
  reset: 'Reset used. Your limits have been refreshed.',
  nothingToReset: 'Nothing to reset right now. Your credit was not used.',
  noCredit: 'No reset credit is available to use.',
  alreadyRedeemed: 'That reset was already used.',
};

function describeCreditExpiry(expiresAtIso: string | null, now: number): string {
  if (!expiresAtIso) return 'no expiry';
  const at = Date.parse(expiresAtIso);
  if (Number.isNaN(at)) return 'expiry unavailable';
  const days = Math.ceil((at - now) / 86_400_000);
  if (days <= 0) return 'expires now';
  return `expires in ${days}d`;
}

/**
 * A provider's banked rate-limit resets, each with a Use button where Spacron
 * can redeem it (Codex only). Using one takes a second click, because a spent
 * credit cannot be given back.
 */
export default function ResetCredits({ provider, now, className }: { provider: ProviderUsage; now: number; className?: string }) {
  /** The credit awaiting confirmation; '' is "whichever Codex picks". */
  const [confirming, setConfirming] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const count = provider.resetCreditsAvailable;
  if (count == null) return null;

  const canUse = provider.provider === 'codex' && count > 0;
  // The count and the list come from two requests; if only the list failed, the
  // reset is still usable without naming it.
  const rows = provider.resetCredits.length > 0
    ? provider.resetCredits.map((credit) => ({
        id: credit.id,
        label: !credit.resetType || credit.resetType === 'codex_rate_limits' ? 'Rate-limit reset' : credit.resetType,
        expiry: describeCreditExpiry(credit.expiresAtIso, now),
      }))
    : canUse ? [{ id: '', label: 'Rate-limit reset', expiry: '' }] : [];

  async function redeem(id: string) {
    setBusy(true);
    setMessage(null);
    try {
      const outcome = await redeemCodexReset(id || null);
      setMessage(OUTCOME_NOTE[outcome] ?? 'Codex returned an unknown result.');
    } catch (error) {
      setMessage(`Could not use the reset: ${String(error).replace(/^[a-z_]+: /, '')}`);
    } finally {
      setBusy(false);
      setConfirming(null);
    }
  }

  return (
    <div className={`usage-row-credits${className ? ` ${className}` : ''}`}>
      <span className="usage-row-credits-title">
        {count === 0 ? 'No reset credits available' : `${count} reset credit${count === 1 ? '' : 's'} available`}
      </span>
      {rows.length > 0 && (
        <ul className="usage-row-credit-list">
          {rows.map((row) => (
            <li key={row.id}>
              <span>{row.label}</span>
              <span>{row.expiry}</span>
              {canUse && (
                <span className="usage-row-credit-action">
                  {confirming === row.id ? (
                    <>
                      <button type="button" className="usage-row-connect" disabled={busy} onClick={() => void redeem(row.id)}>
                        {busy ? 'Using…' : 'Confirm use'}
                      </button>
                      <button type="button" className="usage-row-connect" disabled={busy} onClick={() => setConfirming(null)}>
                        Cancel
                      </button>
                    </>
                  ) : (
                    <button type="button" className="usage-row-connect" disabled={busy} onClick={() => { setMessage(null); setConfirming(row.id); }}>
                      Use
                    </button>
                  )}
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
      {message && <p className="usage-row-credit-status" role="status">{message}</p>}
    </div>
  );
}
