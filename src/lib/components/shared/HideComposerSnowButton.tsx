import { writable } from '$lib/stores/storeCompat';

export const composerSnowHidden = writable(false);

export function HideComposerSnowButton() {
  return (
    <button
      type="button"
      className="hide-composer-snow"
      onClick={(event) => {
        event.currentTarget.parentElement?.querySelector('textarea')?.focus();
        composerSnowHidden.set(true);
      }}
    >
      Hide snow <span aria-hidden="true">×</span>
    </button>
  );
}
