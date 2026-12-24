import { useState } from 'react';
import {
  redeemResetCredit,
  supportsResetRedemption,
  type ProviderUsage,
  type ResetOutcome,
} from '$lib/stores/usage';

const OUTCOME_NOTE: Record<ResetOutcome, string> = {
  reset: 'Reset used. Your limits have been refreshed.',
  nothingToReset: 'Nothing to reset right now. Your credit was not used.',
  noCredit: 'No reset credit is available to use.',
  alreadyRedeemed: 'That reset was already used.',
};

function describeCreditLabel(resetType: string | null): string {
  const raw = resetType?.trim();
  if (!raw || raw === 'codex_rate_limits') return 'Rate-limit reset';
  switch (raw.toLowerCase()) {
    case 'weekly':
      return 'Weekly limit reset';
    case 'session':
    case 'five_hour':
      return 'Session limit reset';
    case 'full':
      return 'Full limit reset';
    default:
      if (!raw.includes(' ') && raw.includes('_')) {
        const pretty = raw.replace(/_/g, ' ');
        return pretty.charAt(0).toUpperCase() + pretty.slice(1);
      }
      return raw;
  }
}

function describeCreditExpiry(expiresAtIso: string | null, now: number): string {
  if (!expiresAtIso) return 'no expiry';
  const at = Date.parse(expiresAtIso);
  if (Number.isNaN(at)) return 'expiry unavailable';
  const diffMs = at - now;
  if (diffMs <= 0) return 'expires now';
  const hours = Math.ceil(diffMs / 3_600_000);
  if (hours < 24) return `expires in ${hours}h`;
  const days = Math.ceil(diffMs / 86_400_000);
  return `expires in ${days}d`;
}

/**
 * A provider's banked rate-limit resets, each with a Use button where Spacron
 * can redeem it (Codex and Claude). Using one takes a second click, because a
 * spent credit cannot be given back.
 */
export default function ResetCredits({
  provider,
  now,
  className,
}: {
  provider: ProviderUsage;
  now: number;
  className?: string;
}) {
  /** The credit awaiting confirmation; '' is "whichever the provider picks". */
  const [confirming, setConfirming] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const count = provider.resetCreditsAvailable ?? 0;
  // Keep the card clean when no credits are banked, unless we just redeemed
  // the last one and still need to show the confirmation message.
  if (count <= 0 && !message) return null;

  const canUse = supportsResetRedemption(provider.provider) && count > 0;
  // The count and the list may come from separate fields/requests; if only the
  // list is absent, the reset is still usable without naming it.
  const rows =
    provider.resetCredits.length > 0
      ? provider.resetCredits.map((credit) => ({
          id: credit.id,
          label: describeCreditLabel(credit.resetType),
          expiry: describeCreditExpiry(credit.expiresAtIso, now),
          usableNow: credit.usableNow !== false,
          unavailableReason: credit.unavailableReason ?? null,
        }))
      : canUse
        ? [{ id: '', label: 'Rate-limit reset', expiry: '', usableNow: true, unavailableReason: null }]
        : [];

  async function redeem(id: string) {
    setBusy(true);
    setMessage(null);
    try {
      const outcome = await redeemResetCredit(provider.provider, id || null);
      setMessage(OUTCOME_NOTE[outcome] ?? `${provider.name} returned an unknown result.`);
    } catch (error) {
      setMessage(`Could not use the reset: ${String(error).replace(/^[a-z_]+: /, '')}`);
    } finally {
      setBusy(false);
      setConfirming(null);
    }
  }

  return (
    <div className={`usage-row-credits${className ? ` ${className}` : ''}`}>
      {count > 0 && (
        <span className="usage-row-credits-title">
          {count} reset credit{count === 1 ? '' : 's'} available
        </span>
      )}
      {rows.length > 0 && (
        <ul className="usage-row-credit-list">
          {rows.map((row) => (
            <li key={row.id}>
              <span>{row.label}</span>
              <span>{row.expiry}</span>
              {canUse && (
                <span className="usage-row-credit-action">
                  {!row.usableNow ? (
                    <span
                      className="usage-row-credit-unavailable"
                      title={row.unavailableReason ?? 'Available once you reach a limit'}
                    >
                      At limit only
                    </span>
                  ) : confirming === row.id ? (
                    <>
                      <button
                        type="button"
                        className="usage-row-connect"
                        disabled={busy}
                        onClick={() => void redeem(row.id)}
                      >
                        {busy ? 'Using…' : 'Confirm use'}
                      </button>
                      <button
                        type="button"
                        className="usage-row-connect"
                        disabled={busy}
                        onClick={() => setConfirming(null)}
                      >
                        Cancel
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      className="usage-row-connect"
                      disabled={busy}
                      onClick={() => {
                        setMessage(null);
                        setConfirming(row.id);
                      }}
                    >
                      Use
                    </button>
                  )}
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
      {message && (
        <p className="usage-row-credit-status" role="status">
          {message}
        </p>
      )}
    </div>
  );
}
