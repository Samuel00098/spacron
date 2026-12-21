const platforms = [
  { key: 'windows', label: 'Windows', sub: 'x64 Setup.exe' },
  { key: 'windows-arm64', label: 'Windows on ARM', sub: 'ARM64 Setup.exe' },
  { key: 'mac', label: 'macOS', sub: 'Apple Silicon .dmg' },
  { key: 'linux', label: 'Linux', sub: 'x64 .AppImage' },
  { key: 'linux-arm64', label: 'Linux ARM64', sub: 'ARM64 .AppImage' },
] as const;

export default function DownloadPage() {
  return (
    <section className="section download-gate">
      <div className="download-card">
        <p className="section-eyebrow" data-reveal>Open source</p>
        <h1 className="download-title" data-reveal>Download Spacron</h1>
        <p className="download-lead" data-reveal>Choose your platform to download Spacron for free.</p>
        <div className="download-platforms" data-reveal="scale">
          {platforms.map(({ key, label, sub }) => (
            <a key={key} className="btn btn-primary" href={`/download/${key}`}>
              {label} <span className="pill">{sub}</span>
            </a>
          ))}
        </div>
        <p className="download-lead">
          <strong>Windows users</strong> may see a Microsoft Defender SmartScreen warning
          because our Windows installers are not yet code-signed.
        </p>
        <p className="download-lead">
          <strong>Mac users</strong> may see a Gatekeeper warning when opening Spacron
          for the first time. The app is not yet signed with an Apple Developer ID or
          notarized by Apple.
        </p>
        <div className="download-companion" data-reveal>
          <span className="download-companion-tag">Mobile Companion · iOS &amp; Android</span>
          <p>
            Pair your phone from <strong>Settings &rarr; Phone</strong> in the desktop app, or view the source in{' '}
            <a href="https://github.com/Samuel00098/spacron/tree/main/mobile" target="_blank" rel="noreferrer">
              <code>mobile/</code> on GitHub &rarr;
            </a>
          </p>
          <a
            className="btn btn-primary"
            href="/download/android"
          >
            Download for Android <span className="pill">.apk</span>
          </a>
        </div>
      </div>
    </section>
  );
}
