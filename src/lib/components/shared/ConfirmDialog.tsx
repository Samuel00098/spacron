import { useRef } from 'react';
import { Button } from '$lib/components/ui/button';
import { useModalFocus } from '$lib/react/useModalFocus';
import './ConfirmDialog.css';

export interface ConfirmDialogProps {
  title: string;
  /** The consequence, in the user's terms. Shown under the title. */
  body: React.ReactNode;
  confirmLabel: string;
  cancelLabel?: string;
  /** Styles the confirm button as destructive. */
  danger?: boolean;
  confirmDisabled?: boolean;
  /** A second way to go ahead, between Cancel and confirm. */
  alternative?: { label: string; onSelect: () => void; disabled?: boolean };
  /** A permission only the user may give: computer use cannot answer it (docs/computer-use.md). */
  userOnly?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

/**
 * A small yes/no dialog for an action that cannot be undone.
 *
 * Render it CONDITIONALLY (`{pending && <ConfirmDialog … />}`) — never mounted
 * with an `isOpen` prop returning null. `useModalFocus` bumps the app-wide
 * `modalOpenCount` on mount, and a host that stays mounted pins that count and
 * silently kills every keyboard shortcut in the app (see
 * `.spacron/memory/modal-open-count-gate.md`).
 */
export default function ConfirmDialog({
  title,
  body,
  confirmLabel,
  cancelLabel = 'Cancel',
  danger = false,
  confirmDisabled = false,
  alternative,
  userOnly = false,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  const backdropRef = useRef<HTMLDivElement | null>(null);
  useModalFocus(backdropRef, onCancel);

  return (
    <div
      className="confirm-backdrop"
      ref={backdropRef}
      onMouseDown={(e) => {
        // Escape and an outside click both mean "no" — the safe answer is the
        // one that is easiest to give.
        if (e.target === e.currentTarget) onCancel();
      }}
    >
      <div className={`confirm-modal${userOnly ? ' user-only' : ''}`} role="alertdialog" aria-modal="true" aria-label={title}>
        <div className="confirm-body">
          <h2 className="confirm-title">{title}</h2>
          <div className="confirm-text">{body}</div>
        </div>
        <div className="confirm-actions" data-slot="dialog-actions">
          <Button type="button" className="confirm-btn" size="sm" variant="secondary" onClick={onCancel}>
            {cancelLabel}
          </Button>
          {alternative && (
            <Button type="button" className="confirm-btn" size="sm" variant="secondary" disabled={alternative.disabled} onClick={alternative.onSelect}>
              {alternative.label}
            </Button>
          )}
          <Button
            type="button"
            className="confirm-btn"
            size="sm"
            variant={danger ? 'destructive' : 'default'}
            disabled={confirmDisabled}
            onClick={onConfirm}
          >
            {confirmLabel}
          </Button>
        </div>
      </div>
    </div>
  );
}
