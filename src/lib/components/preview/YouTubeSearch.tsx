import { useRef, useState, type FormEvent } from 'react';
import { invoke } from '@tauri-apps/api/core';

type Video = { id: string; title: string; channel: string };
type SearchResponse = { ok: boolean; status: number; body: string };

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? value as Record<string, unknown> : {};
}

function text(value: unknown): string {
  const { simpleText, runs } = record(value);
  if (typeof simpleText === 'string') return simpleText;
  if (!Array.isArray(runs)) return '';
  return runs.map((run) => record(run).text).filter((part): part is string => typeof part === 'string').join('');
}

function collectVideos(node: unknown, results: Map<string, Video>): void {
  if (!node || typeof node !== 'object' || results.size >= 30) return;
  const item = record(node);
  const video = record(item.videoRenderer);
  const id = video.videoId;
  const title = text(video.title);
  if (typeof id === 'string' && /^[\w-]{11}$/.test(id) && title && !results.has(id)) {
    results.set(id, { id, title, channel: text(video.ownerText) || text(video.longBylineText) || text(video.shortBylineText) });
  }
  for (const value of Object.values(item)) collectVideos(value, results);
}

async function searchVideos(query: string): Promise<Video[]> {
  // The former Media Player used the YouTube web client's search endpoint.
  const response = await invoke<SearchResponse>('http_send_request', {
    method: 'POST',
    url: 'https://www.youtube.com/youtubei/v1/search?prettyPrint=false',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({
      context: { client: { clientName: 'WEB', clientVersion: '2.20240701.00.00', hl: 'en' } },
      query,
    }),
  });
  if (!response.ok) throw new Error(`YouTube search failed (${response.status}).`);
  const results = new Map<string, Video>();
  collectVideos(JSON.parse(response.body), results);
  return [...results.values()];
}

export default function YouTubeSearch({ active }: { active: boolean }) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<Video[] | null>(null);
  const [selected, setSelected] = useState<Video | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const request = useRef(0);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const search = query.trim();
    if (!search) return;
    const id = ++request.current;
    setLoading(true);
    setError('');
    setResults(null);
    try {
      const videos = await searchVideos(search);
      if (id === request.current) setResults(videos);
    } catch (error) {
      if (id === request.current) setError(error instanceof Error ? error.message : 'YouTube search failed. Try again.');
    } finally {
      if (id === request.current) setLoading(false);
    }
  }

  async function openOnYouTube(video: Video) {
    try {
      await invoke('preview_open_in_browser', { url: `https://www.youtube.com/watch?v=${video.id}` });
    } catch {
      setError('Could not open YouTube in the system browser.');
    }
  }

  return (
    <section className="preview-youtube-tab" aria-label="YouTube" hidden={!active}>
      <form onSubmit={(event) => void submit(event)}>
        <input type="search" value={query} onChange={(event) => setQuery(event.target.value)}
          aria-label="Search YouTube videos or creators" placeholder="Search videos or creators" />
        <button type="submit" disabled={!query.trim()}>Search</button>
      </form>
      <div className="preview-youtube-content">
        {selected && (
          <div className="preview-youtube-player">
            <iframe
              src={`https://www.youtube.com/embed/${selected.id}`}
              title={selected.title}
              referrerPolicy="strict-origin-when-cross-origin"
              allow="encrypted-media; picture-in-picture"
              sandbox="allow-scripts allow-same-origin allow-presentation allow-popups"
              allowFullScreen
            />
            <strong>{selected.title}</strong>
            <button type="button" onClick={() => void openOnYouTube(selected)}>Open on YouTube</button>
          </div>
        )}
        <div className="preview-youtube-results" aria-busy={loading}>
          {loading && <p role="status">Searching YouTube?</p>}
          {error && <p role="alert">{error}</p>}
          {results?.length === 0 && <p role="status">No videos found.</p>}
          {results?.map((video) => (
            <button key={video.id} type="button" className="preview-youtube-result"
              aria-pressed={selected?.id === video.id} onClick={() => setSelected(video)}>
              <img
                className="preview-youtube-thumbnail"
                src={`https://i.ytimg.com/vi/${video.id}/mqdefault.jpg`}
                alt=""
                loading="lazy"
                onError={(event) => { event.currentTarget.style.visibility = 'hidden'; }}
              />
              <span className="preview-youtube-result-copy">
                <span>{video.title}</span>
                {video.channel && <small>{video.channel}</small>}
              </span>
            </button>
          ))}
        </div>
      </div>
    </section>
  );
}
