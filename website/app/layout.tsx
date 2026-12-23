import type { Metadata, Viewport } from 'next';
import Link from 'next/link';
import { latestVersion } from '@/lib/releases';
import { Inter, Atkinson_Hyperlegible } from 'next/font/google';
import ScrollFX from './ScrollFX';
import './globals.css';

const inter = Inter({ subsets: ['latin'], variable: '--font-inter' });
const atkinson = Atkinson_Hyperlegible({ subsets: ['latin'], weight: ['400', '700'], variable: '--font-atkinson' });

export const metadata: Metadata = {
  metadataBase: new URL('https://www.spacron.app'),
  title: 'Spacron · One desktop workspace for every coding agent.',
  description:
    'A fast, local-first desktop workspace for all your coding agents, terminals, Git worktrees, and browser previews.',
  // Black mark on light browser chrome, white mark on dark. faviconThemeHook
  // below overrides this when the Spacron app's Preview supplies its theme.
  icons: {
    icon: [
      { url: '/favicon.png', media: '(prefers-color-scheme: light)' },
      { url: '/favicon-white.png', media: '(prefers-color-scheme: dark)' },
    ],
    shortcut: '/favicon.ico',
  },
  openGraph: {
    title: 'Spacron · Local-first agentic coding workspace',
    description:
      'Run 35+ coding CLIs in one fast desktop workspace with Git worktrees, an embedded browser, scheduled bots, and a mobile companion.',
    type: 'website',
    siteName: 'Spacron',
  },
};

// Re-read the changelog for the version shown on every page.
export const revalidate = 300;

export const viewport: Viewport = {
  colorScheme: 'dark',
  themeColor: '#0a0a0a',
};

// Pre-paint class hook so entrance animations never flash hidden text when JS
// is off or slow: paint visible by default, hide only once we know JS will run.
const jsHook = `document.documentElement.classList.add('js');`;

// Inside Spacron's Preview the app's theme wins over the OS one: the preview
// bridge sets data-spacron-preview-theme and fires spacron-preview-theme-change
// (src/lib/components/preview/PreviewPanel.tsx). Pin every icon link to the
// matching mark and drop its media query so the browser can't pick the other.
const faviconThemeHook = `(function(){
  function apply(mode){
    if(mode!=='light'&&mode!=='dark')return;
    var href=mode==='light'?'/favicon.png':'/favicon-white.png';
    document.querySelectorAll('link[rel~="icon"]').forEach(function(l){l.removeAttribute('media');l.href=href;});
  }
  window.addEventListener('spacron-preview-theme-change',function(e){apply(e.detail&&e.detail.theme);});
  window.addEventListener('DOMContentLoaded',function(){apply(document.documentElement.dataset.spacronPreviewTheme);});
})();`;

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const version = await latestVersion();
  // The desktop preview bridge intentionally decorates these root nodes with
  // its selected theme before React hydrates the preview document.
  return (
    <html lang="en" className={`${inter.variable} ${atkinson.variable}`} data-scroll-behavior="smooth" suppressHydrationWarning>
      <body suppressHydrationWarning>
        <script dangerouslySetInnerHTML={{ __html: jsHook }} />
        <script dangerouslySetInnerHTML={{ __html: faviconThemeHook }} />
        <ScrollFX />
        <div className="banner">
          Spacron{version && ` ${version}`} · Free and open source.{' '}
          <a href="https://github.com/Samuel00098/spacron">View on GitHub &rarr;</a>
        </div>
        <div className="page-clip">
          <div className="container">
            <nav className="nav">
              <Link href="/" className="nav-brand">
                <span className="nav-brand-mark" aria-hidden="true" />
                Spacron
              </Link>
              <div className="nav-links">
                <a href="/#agents" className="nav-section-link">Agents</a>
                <a href="/#features" className="nav-section-link">Features</a>
                <Link href="/changelog">Changelog</Link>
                <Link href="/download" className="nav-cta">Download</Link>
              </div>
            </nav>
            <main>{children}</main>
            <footer className="footer">
              <div className="footer-inner">
                <div className="footer-brand">
                  <span className="nav-brand-mark" aria-hidden="true" />
                  <span>Spacron</span>
                </div>
                <div className="footer-links">
                  <a href="/#agents">Agents</a>
                  <a href="/#features">Features</a>
                  <Link href="/changelog">Changelog</Link>
                  <Link href="/download">Download</Link>
                  <Link href="/privacy">Privacy</Link>
                  <Link href="/terms">Terms</Link>
                  <a href="https://github.com/Samuel00098/spacron-releases/releases" target="_blank" rel="noreferrer">
                    Releases
                  </a>
                </div>
                <p className="footer-copy">
                  &copy; 2026 Samuel Solesi.
                </p>
              </div>
            </footer>
          </div>
        </div>
      </body>
    </html>
  );
}
