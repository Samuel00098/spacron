// @vitest-environment jsdom
import { useState } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import SectionTabs from './SectionTabs';

const items = ['AI Providers', 'MCP & plugins', 'Source Control', 'Environments & access']
  .map(label => ({ id: label, label }));

function Connections() {
  const [value, setValue] = useState(items[0].id);
  return <SectionTabs label="Connections" items={items} value={value} onChange={setValue} />;
}

afterEach(cleanup);

it('keeps one selection and moves focus across connection tabs', () => {
  render(<Connections />);
  const tabs = screen.getAllByRole('tab');
  fireEvent.click(tabs[2]);
  expect(screen.getByRole('tab', { selected: true })).toBe(tabs[2]);
  for (const [key, index] of [['End', 3], ['ArrowRight', 0], ['ArrowLeft', 3], ['Home', 0]] as const) {
    fireEvent.keyDown(screen.getByRole('tab', { selected: true }), { key });
    expect(document.activeElement).toBe(tabs[index]);
    expect(screen.getByRole('tab', { selected: true })).toBe(tabs[index]);
    expect(tabs.filter(tab => tab.tabIndex === 0)).toEqual([tabs[index]]);
  }
});

it('reveals the selected connection horizontally in a narrow panel', () => {
  render(<Connections />);
  const strip = screen.getByRole('tablist');
  const tabs = screen.getAllByRole('tab');
  vi.spyOn(strip, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 300, 40));
  vi.spyOn(tabs[3], 'getBoundingClientRect').mockReturnValue(new DOMRect(400, 0, 160, 40));
  fireEvent.click(tabs[3]);
  expect(strip.scrollLeft).toBeGreaterThanOrEqual(260);
  vi.spyOn(tabs[0], 'getBoundingClientRect').mockReturnValue(new DOMRect(-260, 0, 100, 40));
  fireEvent.click(tabs[0]);
  expect(strip.scrollLeft).toBe(0);
});
