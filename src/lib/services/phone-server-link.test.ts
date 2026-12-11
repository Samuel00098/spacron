import { describe, expect, it } from 'vitest';
import { serverPhoneUrl } from './phone-server-link';

describe('serverPhoneUrl', () => {
  it('maps the pty endpoint to /phone over wss', () => {
    expect(serverPhoneUrl('wss://box.example.com:9000/pty?x=1')).toBe('wss://box.example.com:9000/phone');
  });
  it('allows plain ws only on private hosts', () => {
    expect(serverPhoneUrl('ws://100.101.1.2:9000/pty')).toBe('ws://100.101.1.2:9000/phone');
    expect(serverPhoneUrl('ws://box.tail1234.ts.net/pty')).toBe('ws://box.tail1234.ts.net/phone');
    expect(serverPhoneUrl('ws://192.168.1.5/pty')).toBe('ws://192.168.1.5/phone');
    expect(serverPhoneUrl('ws://8.8.8.8/pty')).toBeNull();
    expect(serverPhoneUrl('ws://172.32.0.1/pty')).toBeNull();
  });
  it('refuses plain ws on public hosts and junk', () => {
    expect(serverPhoneUrl('ws://box.example.com/pty')).toBeNull();
    expect(serverPhoneUrl('nope')).toBeNull();
    expect(serverPhoneUrl(undefined)).toBeNull();
  });
});
