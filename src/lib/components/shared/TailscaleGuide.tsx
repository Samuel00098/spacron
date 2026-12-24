import './TailscaleGuide.css';

/** An address in 100.64.0.0/10, the range Tailscale hands out. */
export function isTailscaleHost(host: string): boolean {
  return /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}$/.test(host);
}

const Download = () => (
  <a href="https://tailscale.com/download" target="_blank" rel="noopener noreferrer">Tailscale</a>
);

/** Steps for the phone app. `hosts` is the computer's live address list, so the guide can say whether Tailscale is on. */
export function PhoneTailscaleGuide({ hosts }: { hosts: string[] }) {
  const address = hosts.find(isTailscaleHost);
  return (
    <div className="tailscale-guide">
      <p className={`tailscale-guide-status${address ? ' on' : ''}`} role="status">
        {address ? `Tailscale is on for this computer (${address}).` : 'Tailscale is not on for this computer yet.'}
      </p>
      <ol>
        <li>Install <Download /> on this computer and sign in.</li>
        <li>Install Tailscale on your phone, sign in with the same account and turn it on.</li>
        <li>Come back here and show a pairing code, then scan it. A phone you paired before turning Tailscale on needs to be paired again.</li>
      </ol>
      <p>Keep this computer awake and Spacron open while you are away.</p>
    </div>
  );
}

/** Steps for the "Add remote" form. */
export function RemoteTailscaleGuide() {
  return (
    <details className="tailscale-guide">
      <summary>Connect with Tailscale</summary>
      <ol>
        <li>Install <Download /> on this computer and on the remote one. Sign in to the same account on both.</li>
        <li>On the remote computer, run <code>tailscale ip -4</code> to get its address.</li>
        <li>Enter <code>ws://ADDRESS:9000/pty</code> above with that address, and the token its Spacron server uses.</li>
      </ol>
    </details>
  );
}

/** Steps for the SSH way of "Set up a remote VPS". */
export function SetupTailscaleGuide() {
  return (
    <details className="tailscale-guide">
      <summary>Connect with Tailscale</summary>
      <ol>
        <li>Install <Download /> on this computer and on the server. Sign in to the same account on both.</li>
        <li>On the server, run <code>tailscale ip -4</code> to get its address.</li>
        <li>Enter that address as the host below.</li>
      </ol>
    </details>
  );
}
