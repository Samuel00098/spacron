import { describe, expect, it } from 'vitest';
import { getAgentDisplayName } from './terminal';

describe('agent display names', () => {
  it('names a local ACP agent, never its internal chat id', () => {
    expect(getAgentDisplayName('acp:kilo')).toBe('Kilo');
    expect(getAgentDisplayName('kilo')).toBe('Kilo');
    expect(getAgentDisplayName('acp:dsh')).toBe('DeepSeek Harness');
    expect(getAgentDisplayName('acp:my-agent')).toBe('my-agent');
  });
});
