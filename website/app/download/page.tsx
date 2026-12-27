const platforms = [
  { key: 'windows', label: 'Windows', sub: 'x64 Setup.exe' },
  { key: 'windows-arm64', label: 'Windows on ARM', sub: 'ARM64 Setup.exe' },
  { key: 'mac', label: 'macOS', sub: 'Apple Silicon .dmg' },
  { key: 'linux', label: 'Linux', sub: 'x64 .AppImage' },
  { key: 'linux-arm64', label: 'Linux ARM64', sub: 'ARM64 .AppImage' },
] as const;

export default function DownloadPage() {
  return (
    <>
      <header className="page-head">
        <h1>Download Spacron</h1>
        <p>Choose your platform to download Spacron for free.</p>
      </header>
      <div className="download">
        <ul className="download-list">
          {platforms.map(({ key, label, sub }) => (
            <li key={key}>
              <a href={`/download/${key}`}>
                <span className="download-name">
                  {label}
                  <span className="download-file">{sub}</span>
                </span>
                <span className="download-go">Download</span>
              </a>
            </li>
          ))}
        </ul>
        <div>
          <section className="download-phone">
            <h2>Mobile Companion for iOS &amp; Android</h2>
            <p>
              Pair your phone from <strong>Settings &rarr; Phone</strong> in the desktop app, or view the source in{' '}
              <a href="https://github.com/Samuel00098/spacron/tree/main/mobile" target="_blank" rel="noreferrer">
                <code>mobile/</code> on GitHub
              </a>
              .
            </p>
            <a className="home-btn" href="/download/android">Download for Android (.apk)</a>
          </section>
          <section className="download-notes">
            <h2>First launch</h2>
            <p>
              <strong>Windows users</strong> may see a Microsoft Defender SmartScreen warning because our Windows
              installers are not yet code-signed.
            </p>
            <p>
              <strong>Mac users</strong> may see a Gatekeeper warning when opening Spacron for the first time. The app is
              not yet signed with an Apple Developer ID or notarized by Apple.
            </p>
          </section>
        </div>
      </div>
    </>
  );
}
