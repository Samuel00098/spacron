import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { isTailscaleHost, PhoneTailscaleGuide, RemoteTailscaleGuide } from './TailscaleGuide';

describe('TailscaleGuide', () => {
  it('recognises only addresses in the Tailscale range', () => {
    for (const h of ['100.64.0.1', '100.99.4.2', '100.127.255.254']) expect(isTailscaleHost(h)).toBe(true);
    for (const h of ['100.63.0.1', '100.128.0.1', '192.168.1.5', '10.0.0.2', 'my-laptop']) expect(isTailscaleHost(h)).toBe(false);
  });

  it('says whether Tailscale is on for this computer', () => {
    expect(renderToStaticMarkup(<PhoneTailscaleGuide hosts={['100.99.4.2', '192.168.1.5']} />)).toContain('is on for this computer (100.99.4.2)');
    expect(renderToStaticMarkup(<PhoneTailscaleGuide hosts={['192.168.1.5']} />)).toContain('not on for this computer yet');
  });

  it('shows the address form the remote needs', () => {
    expect(renderToStaticMarkup(<RemoteTailscaleGuide />)).toContain('ws://ADDRESS:9000/pty');
  });
});
