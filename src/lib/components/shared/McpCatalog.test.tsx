// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const storage = new Map<string, string>();
const localStorageMock = {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => { storage.set(key, String(value)); },
  removeItem: (key: string) => { storage.delete(key); },
  clear: () => { storage.clear(); },
  key: (index: number) => [...storage.keys()][index] ?? null,
  get length() { return storage.size; },
};
Object.defineProperty(globalThis, 'localStorage', { value: localStorageMock, configurable: true });
Object.defineProperty(window, 'localStorage', { value: localStorageMock, configurable: true });

describe('Plugins AddMenu', () => {
  afterEach(() => {
    cleanup();
  });

  it('only applies the positioned is-open class while the menu is open', async () => {
    const { AddMenu } = await import('./McpPlugins');
    const onPick = vi.fn();
    const { container, getByRole } = render(<AddMenu onPick={onPick} />);
    const wrap = container.querySelector('.mcp-add');
    const button = getByRole('button', { name: /add/i });

    expect(wrap?.classList.contains('is-open')).toBe(false);
    expect(container.querySelector('.mcp-add-menu')).toBeNull();

    fireEvent.click(button);
    expect(wrap?.classList.contains('is-open')).toBe(true);
    expect(container.querySelector('.mcp-add-menu')).not.toBeNull();

    fireEvent.click(getByRole('menuitem', { name: 'Create plugin' }));
    expect(onPick).toHaveBeenCalledWith('create');
    expect(wrap?.classList.contains('is-open')).toBe(false);
    expect(container.querySelector('.mcp-add-menu')).toBeNull();
  });

  it('opens Popular first and searches collapsed categories without changing their state', async () => {
    const { McpCatalog } = await import('./McpCatalog');
    const view = render(<McpCatalog onOpenUrl={vi.fn()} onAddCustomServer={vi.fn()} />);
    const category = () => view.getByRole('button', { name: /Developer tools/ });
    expect(view.getByRole('button', { name: /Popular/ }).getAttribute('aria-expanded')).toBe('true');
    expect(category().getAttribute('aria-expanded')).toBe('false');
    const search = view.getByRole('searchbox');
    fireEvent.change(search, { target: { value: 'Developer tools' } });
    expect(view.getByRole('region', { name: 'Developer tools' }).querySelector('.mcp-catalog-row')).toBeTruthy();
    fireEvent.change(search, { target: { value: '' } });
    expect(category().getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(category());
    expect(category().getAttribute('aria-expanded')).toBe('true');
  });

  it('keeps the Add button static at rest and clears global button transitions in McpCatalog.css', () => {
    const css = readFileSync(resolve(import.meta.dirname, 'McpCatalog.css'), 'utf8');
    expect(css).toMatch(/\.mcp-add\s*\{\s*flex:\s*0 0 auto;\s*\}/);
    expect(css).toMatch(/\.mcp-add\.is-open\s*\{\s*position:\s*relative;\s*\}/);
    expect(css).toContain('transition: none !important;');
    expect(css).toContain('box-shadow: none !important;');
  });
});
