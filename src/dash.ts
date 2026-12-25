/**
 * Entry point for the hidden Dash engine page (`dash.html`).
 *
 * Installs the `localStorage` write guard BEFORE any app store or service is
 * imported, so module-load subscriptions can never overwrite main-window keys.
 */
import { installDashStorageGuard } from '$lib/platform/dash-storage-guard';

installDashStorageGuard();

void import('./dash-boot').then(({ bootDashEngine }) => bootDashEngine());
