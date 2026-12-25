/**
 * Which of the app's pages this is. `dash` is the hidden page that will run the
 * computer agent (docs/dash-process-plan.md); everything else is the main window.
 */
export const APP_PAGE: 'main' | 'dash' = typeof location !== 'undefined' && location.pathname?.endsWith('/dash.html') ? 'dash' : 'main';
