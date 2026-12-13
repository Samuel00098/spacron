import { expect, it } from 'vitest';
import { buildVisualDocument } from './visualDocument';
import { darkTheme as theme } from './theme';

it('keeps the sandbox intact even for markup containing quotes and frame tags', () => {
  const page = buildVisualDocument('</iframe><input type="password">', theme, { interactive: true });
  expect(page.match(/<\/iframe>/g)).toHaveLength(1);
  expect(page).toContain('sandbox="allow-scripts"');
  expect(page).not.toContain('allow-same-origin');
  expect(page).toContain("default-src 'none'");
  expect(page).not.toContain('ResizeObserver');
});

it('measures the inline body independently of the viewport and keeps static cards script-free in the host', () => {
  const page = buildVisualDocument('<p>Short</p>', theme, { interactive: true, measureHeight: true });
  expect(page).toContain('getBoundingClientRect().height');
  expect(page).not.toContain('scrollHeight');
  const staticPage = buildVisualDocument('<div>Summary</div>', theme, { interactive: false });
  expect(staticPage).toContain('sandbox=""');
  expect(staticPage).not.toContain('ReactNativeWebView');
});
