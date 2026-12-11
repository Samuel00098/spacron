import { describe, expect, it } from 'vitest';
import { serverPhoneUrl } from './phone-server-link';

describe('serverPhoneUrl', () => {
  it('maps the pty endpoint to /phone over wss', () => {
    expect(serverPhoneUrl('wss://box.example.com:9000/pty?x=1')).toBe('wss://box.example.com:9000/phone');
  });
  it('refuses plain ws and junk', () => {
    expect(serverPhoneUrl('ws://box.example.com/pty')).toBeNull();
    expect(serverPhoneUrl('nope')).toBeNull();
    expect(serverPhoneUrl(undefined)).toBeNull();
  });
});
