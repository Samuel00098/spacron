import { expect, it } from 'vitest';
import type { TerminalChatItem } from '../terminal-chat';
import { visibleSwitches } from './visible-switches';

const user: TerminalChatItem = { kind: 'user', id: 'u', text: 'Question' };
const reply: TerminalChatItem = { kind: 'assistant', id: 'a', text: 'Answer' };
function change(from: string, to: string, fromModel?: string, model?: string): TerminalChatItem {
  return {
    id: 'switch', kind: 'notice', text: '',
    agentSwitch: {
      from: { command: from, name: from }, to: { command: to, name: to },
      fromModel, model, carriesContext: true,
    },
  };
}

it('hides initial and unanswered switches', () => {
  const swap = change('a', 'b');
  expect(visibleSwitches([swap, user, swap, user, reply])).toEqual([user, user, reply]);
});

it('shows a switch as soon as it is picked, in the place it keeps after the next prompt', () => {
  const items = [user, reply, change('a', 'b')];
  const picked = visibleSwitches(items);
  expect(picked[2].agentSwitch).toMatchObject({ from: { command: 'a' }, to: { command: 'b' } });
  expect(visibleSwitches([...items, user]).slice(0, 3)).toEqual(picked);
  expect(visibleSwitches([...items, change('b', 'a')])).toEqual([user, reply]);
});

it('shows a switch away from an agent that was cut off before replying', () => {
  const swap = change('a', 'b');
  swap.agentSwitch!.interrupted = true;
  expect(visibleSwitches([user, swap])).toHaveLength(2);
  expect(visibleSwitches([user, swap, user])[1].agentSwitch).toMatchObject({ to: { command: 'b' }, carriesContext: true });
});

it('shows only the final choice and suppresses round trips', () => {
  const items = [user, reply, change('a', 'b')];
  expect(visibleSwitches([...items, change('b', 'a'), user])).toEqual([user, reply, user]);
  expect(visibleSwitches([...items, change('b', 'c'), user])[2].agentSwitch)
    .toMatchObject({ from: { command: 'a' }, to: { command: 'c' } });
});

it('distinguishes a model change from an effort adjustment', () => {
  const run = (model: string) => visibleSwitches([user, reply, change('a', 'a', 'one', model), user]);
  expect(run('one')).toHaveLength(3);
  expect(run('two')).toHaveLength(4);
});

it('positions a live model change after the previous reply', () => {
  const swap = change('a', 'a', 'one', 'two');
  swap.agentSwitch!.afterItemId = reply.id;
  expect(visibleSwitches([swap, user, reply, user])[2].agentSwitch?.model).toBe('two');
});
