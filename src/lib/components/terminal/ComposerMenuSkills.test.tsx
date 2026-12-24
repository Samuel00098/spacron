// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import { ComposerMenu, skillSuggestions, suggestionCommand, type ChatSkillEntry } from './TerminalChatRich';

// jsdom has no layout, so no scrolling either.
Element.prototype.scrollIntoView ??= () => {};

const row = (name: string, kind: ChatSkillEntry['kind'], source: string, insert = `${name} `): ChatSkillEntry => ({ name, kind, source, insert, description: '' });

it('shows plugins and other agents\' skills in their own sections, after the agent\'s own', () => {
  const items = skillSuggestions([
    row('/standup', 'prompt', '', '/standup for today'),
    row('/reel-editor', 'other', 'from Claude', 'Use the "reel-editor" skill from Claude: read "x" and follow it. '),
    row('/vercel', 'plugin', 'Plugin', 'Use the Vercel plugin: '),
    row('/ship', 'skill', 'project'),
  ]);
  const { container } = render(<ComposerMenu items={items} active={0} title="Commands" onPick={() => {}} onHover={() => {}} />);
  expect([...container.querySelectorAll('.tcr-suggest-section')].map((el) => el.textContent)).toEqual(['Saved prompts', 'Skills', 'Plugins', 'Skills from other agents']);
  expect(screen.getByText('from Claude')).toBeTruthy();
  // Enter on a fully typed name sends it only when the agent knows that name.
  expect(items.map(suggestionCommand)).toEqual([null, '/ship', null, null]);
});
