'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';

type Target = { label: string; href: string };

const FALLBACK: Target = { label: 'Download Spacron', href: '/download' };

/**
 * Only systems whose installer is certain get a direct file. Browsers cannot
 * reliably tell ARM from x64 (or an Intel Mac from Apple Silicon), so those
 * name the system but open the download page.
 */
async function detect(): Promise<Target> {
  const ua = navigator.userAgent;
  if (/iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return FALLBACK;
  if (/Android/.test(ua)) return { label: 'Get the Android app', href: '/download/android' };
  if (/Macintosh/.test(ua)) return { label: 'Download for Mac', href: '/download' };

  const system = /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) && !/CrOS/.test(ua) ? 'Linux' : null;
  if (!system) return FALLBACK;

  type HighEntropy = { architecture?: string; bitness?: string };
  const uaData = (navigator as { userAgentData?: { getHighEntropyValues(h: string[]): Promise<HighEntropy> } })
    .userAgentData;
  const cpu = await uaData?.getHighEntropyValues(['architecture', 'bitness']).catch(() => undefined);
  const base = `/download/${system.toLowerCase()}`;
  const href =
    cpu?.architecture === 'arm' ? `${base}-arm64` : cpu?.architecture === 'x86' && cpu.bitness === '64' ? base : '/download';
  return { label: `Download for ${system}`, href };
}

export default function DownloadButton() {
  const [target, setTarget] = useState(FALLBACK);

  useEffect(() => {
    let live = true;
    void detect().then((t) => live && setTarget(t));
    return () => { live = false; };
  }, []);

  // Installer routes redirect to a file, so they must be plain links.
  return target.href === '/download'
    ? <Link href="/download" className="home-btn">{target.label}</Link>
    : <a href={target.href} className="home-btn">{target.label}</a>;
}
