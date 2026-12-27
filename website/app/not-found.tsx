import type { Metadata } from 'next';
import Link from 'next/link';

export const metadata: Metadata = { title: 'Page not found · Spacron' };

export default function NotFound() {
  return (
    <>
      <header className="page-head">
        <h1>Page not found</h1>
        <p>This page does not exist, or it has moved.</p>
      </header>
      <div className="prose legal">
        <p>
          Go to the <Link href="/">home page</Link> or <Link href="/download">download Spacron</Link>.
        </p>
      </div>
    </>
  );
}
