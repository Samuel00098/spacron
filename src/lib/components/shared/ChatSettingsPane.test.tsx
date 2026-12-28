// @vitest-environment jsdom
import { fireEvent, render } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
vi.hoisted(() => {
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: vi.fn(), removeItem: vi.fn() });
});
import { savedPrompts } from '$lib/stores/savedPrompts';
import { SavedPromptsCard } from './ChatSettingsPane';

it('expands saved prompts independently and allows editing while collapsed', () => {
  const text = 'First step\nSecond step\nThird step';
  savedPrompts.set([{ id: '1', name: 'release', text }, { id: '2', name: 'review', text: 'Review changes' }]);
  const view = render(<SavedPromptsCard />);
  const title = view.getByText('/release');
  const prompt = title.closest('details')!;
  expect(prompt.open).toBe(false);
  fireEvent.click(title);
  expect(prompt.open).toBe(true);
  expect(prompt.querySelector('small')?.textContent).toBe(text);
  expect(view.getByText('/review').closest('details')?.open).toBe(false);
  fireEvent.click(title);
  expect(prompt.open).toBe(false);
  fireEvent.click(view.getByRole('button', { name: 'Edit release' }));
  expect((view.getByLabelText('Prompt text') as HTMLTextAreaElement).value).toBe(text);
  view.unmount();
  savedPrompts.set([]);
});
