import { Marked } from 'marked';
import { getChangelogContent, parseChangelog } from '@/lib/changelog';

const marked = new Marked({ gfm: true });

export default async function ChangelogPage() {
  const raw = await getChangelogContent();
  const entries = parseChangelog(raw);

  const renderBody = (body: string) => {
    const html = marked.parse(body, { async: false }) as string;
    return { __html: html };
  };

  return (
    <>
      <header className="page-head">
        <h1>Changelog</h1>
        <p>All notable changes to Spacron.</p>
      </header>
      <div className="releases">
        {entries.map((entry) => (
          <article className="release" id={`v${entry.version}`} key={entry.version}>
            <div className="release-head">
              <h2>
                <a href={`#v${entry.version}`}>v{entry.version}</a>
              </h2>
              <time>{entry.date}</time>
            </div>
            <div className="prose" dangerouslySetInnerHTML={renderBody(entry.body)} />
          </article>
        ))}
      </div>
    </>
  );
}
