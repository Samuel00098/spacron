import type { Metadata } from 'next';

export const metadata: Metadata = { title: 'Terms of use · Spacron' };

export default function TermsPage() {
  return (
    <section className="changelog-page">
      <h1>Terms of use</h1>
      <p className="subtitle">For the Spacron phone and desktop apps. Last updated December 12, 2026.</p>
      <div className="changelog-content">
        <h2>Using Spacron</h2>
        <p>
          Spacron is published by Samuel Solesi under the{' '}
          <a href="https://github.com/Samuel00098/spacron/blob/main/LICENSE">MIT License</a>. By using it you accept these
          terms.
        </p>

        <h2>AI agents and their output</h2>
        <ul>
          <li>Spacron connects you to AI agents and services run by others. Their own terms apply to your use of them.</li>
          <li>AI output can be wrong, harmful or insecure. Check it before you rely on it or run it.</li>
          <li>
            Agents can run commands and change files on your computer or server. You are responsible for what you allow them
            to do, and for keeping backups.
          </li>
        </ul>

        <h2>Acceptable use</h2>
        <p>
          Do not use Spacron to break the law, to harm others, to access systems you are not allowed to access, or to create
          abusive or unlawful content.
        </p>

        <h2>No warranty</h2>
        <p>
          Spacron is provided as is, without warranty of any kind. As far as the law allows, the publisher is not liable for
          loss or damage arising from its use.
        </p>

        <h2>Reporting and contact</h2>
        <p>
          To report a harmful AI reply or a problem, open an issue on{' '}
          <a href="https://github.com/Samuel00098/spacron-releases/issues">GitHub</a>. Issues are public.
        </p>
      </div>
    </section>
  );
}
