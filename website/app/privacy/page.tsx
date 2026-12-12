import type { Metadata } from 'next';

export const metadata: Metadata = { title: 'Privacy policy · Spacron' };

export default function PrivacyPage() {
  return (
    <section className="changelog-page">
      <h1>Privacy policy</h1>
      <p className="subtitle">For the Spacron phone and desktop apps. Last updated December 12, 2026.</p>
      <div className="changelog-content">
        <h2>The short version</h2>
        <p>
          Spacron is published by Samuel Solesi. The phone app needs no account, shows no ads and contains no analytics.
          It talks to your own computer or server. We do not receive your chats, photos or files.
        </p>

        <h2>Where your content goes</h2>
        <ul>
          <li>Messages, photos and files you send go from your phone to the computer or server you paired it with.</li>
          <li>
            The AI agents you use there send that content to their providers. Which providers depends on what you set up,
            and their privacy policies apply.
          </li>
          <li>Images or links inside a reply may be loaded from other websites, which then see your IP address.</li>
        </ul>

        <h2>What the phone app can access</h2>
        <ul>
          <li>Camera: to scan the pairing code.</li>
          <li>
            Microphone: for voice input. Your phone&apos;s speech service (for example Google or Apple) turns speech into
            text and may process the audio on its servers.
          </li>
          <li>Photos and files: only the ones you choose to attach.</li>
          <li>Notifications: to tell you when an agent finishes, fails or needs you.</li>
        </ul>

        <h2>Notifications</h2>
        <p>
          When notifications are on, your computer or server sends the alert to your phone through Expo&apos;s push service
          and then Google or Apple. The alert can contain the agent or chat name and a short summary of what happened, and
          these services handle it in order to deliver it. A push token that identifies your phone is kept on your computer
          or server. You can turn notifications off in the app.
        </p>

        <h2>What is stored, and how to delete it</h2>
        <p>
          Your phone keeps the pairing details and your app settings. Unpairing in the app removes the pairing details;
          uninstalling the app removes what it stored. Chats and projects live on your own computer or server, where you can
          delete them. Content already sent to an AI provider is handled under that provider&apos;s policy.
        </p>

        <h2>Website and downloads</h2>
        <p>
          This website and the release downloads are hosted by Vercel and GitHub, which keep their own technical logs, such
          as IP addresses.
        </p>

        <h2>Children</h2>
        <p>Spacron is a developer tool and is not intended for children under 13.</p>

        <h2>Changes and contact</h2>
        <p>
          Updates to this policy are posted on this page. To ask a question, open an issue on{' '}
          <a href="https://github.com/Samuel00098/spacron-releases/issues">GitHub</a>. Issues are public, so do not include
          anything private.
        </p>
      </div>
    </section>
  );
}
