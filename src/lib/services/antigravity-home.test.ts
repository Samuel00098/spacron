import { describe, expect, it } from 'vitest';
import { antigravityHome, antigravityHomeArgs, antigravityHomeFlag } from './antigravity-home';

const env = { GEMINI_HOME: 'C:\\Users\\A B\\work', AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1' };

describe('antigravity account folder', () => {
  it('names the folder with a flag for every way agy is launched', () => {
    const flag = ['--gemini_dir=C:\\Users\\A B\\work'];
    for (const command of ['agy', 'agy.exe', 'C:\\Users\\A B\\bin\\agy.exe', '/opt/antigravity']) {
      expect(antigravityHomeArgs(command, env)).toEqual(flag);
    }
    expect(antigravityHomeFlag(antigravityHome(env))).toBe(' "--gemini_dir=C:\\Users\\A B\\work"');
  });

  it('adds nothing for the main login, another program or the user\'s own GEMINI_HOME', () => {
    expect(antigravityHomeArgs('agy', {})).toEqual([]);
    expect(antigravityHomeArgs('codex', env)).toEqual([]);
    expect(antigravityHomeArgs('C:\\x\\agy_acp_server.exe', env)).toEqual([]);
    expect(antigravityHome({ GEMINI_HOME: '/mine' })).toBeNull();
    expect(antigravityHomeFlag(null)).toBe('');
  });
});
