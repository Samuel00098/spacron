import { useEffect, useRef, useState } from 'react';
import { SearchAddon, type ISearchOptions } from '@xterm/addon-search';
import type { Terminal } from '@xterm/xterm';
import './TerminalFind.css';

const OPTIONS: ISearchOptions = {
  decorations: {
    matchBackground: '#6b5a1e',
    matchOverviewRuler: '#6b5a1e',
    activeMatchBackground: '#b8860b',
    activeMatchColorOverviewRuler: '#f2cc60',
  },
};
const LIMIT = 1000;

/** Find in one terminal's output and scrollback, starting from the newest line. */
export default function TerminalFind({ term, onClose }: { term: Terminal; onClose: () => void }) {
  const [query, setQuery] = useState('');
  const [result, setResult] = useState({ index: -1, count: 0 });
  const inputRef = useRef<HTMLInputElement | null>(null);
  const addonRef = useRef<SearchAddon | null>(null);

  useEffect(() => {
    const addon = new SearchAddon({ highlightLimit: LIMIT });
    term.loadAddon(addon);
    addonRef.current = addon;
    const results = addon.onDidChangeResults(({ resultIndex, resultCount }) => setResult({ index: resultIndex, count: resultCount }));
    inputRef.current?.focus();
    return () => {
      results.dispose();
      addon.clearDecorations();
      addon.dispose();
      addonRef.current = null;
    };
  }, [term]);

  function search(next: string) {
    setQuery(next);
    // Without a selection the search starts again from the bottom.
    term.clearSelection();
    if (next) addonRef.current?.findPrevious(next, OPTIONS);
    else {
      addonRef.current?.clearDecorations();
      setResult({ index: -1, count: 0 });
    }
  }

  function step(older: boolean) {
    if (!query) return;
    if (older) addonRef.current?.findPrevious(query, OPTIONS);
    else addonRef.current?.findNext(query, OPTIONS);
  }

  const count = !query ? ''
    : !result.count ? 'No results'
      : result.index < 0 ? `${result.count >= LIMIT ? `${LIMIT}+` : result.count} found`
        : `${result.index + 1} of ${result.count}`;

  return (
    <div className="terminal-find" role="search" onMouseDown={(event) => event.stopPropagation()} onClick={(event) => event.stopPropagation()}>
      <input
        ref={inputRef}
        value={query}
        placeholder="Find in terminal"
        aria-label="Find in terminal"
        spellCheck={false}
        onChange={(event) => search(event.target.value)}
        onKeyDown={(event) => {
          event.stopPropagation();
          if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); step(!event.shiftKey); }
          if (event.key === 'Escape') { event.preventDefault(); onClose(); }
          if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f') { event.preventDefault(); inputRef.current?.select(); }
        }}
      />
      <span className="terminal-find-count" aria-live="polite">{count}</span>
      <button type="button" title="Older match (Enter)" aria-label="Older match" disabled={!result.count} onClick={() => step(true)}>
        <svg width="11" height="11" viewBox="0 0 10 10" aria-hidden="true"><path d="M2.5 6.2 5 3.7l2.5 2.5" stroke="currentColor" strokeWidth="1.5" fill="none" strokeLinecap="round" strokeLinejoin="round" /></svg>
      </button>
      <button type="button" title="Newer match (Shift+Enter)" aria-label="Newer match" disabled={!result.count} onClick={() => step(false)}>
        <svg width="11" height="11" viewBox="0 0 10 10" aria-hidden="true"><path d="M2.5 3.8 5 6.3l2.5-2.5" stroke="currentColor" strokeWidth="1.5" fill="none" strokeLinecap="round" strokeLinejoin="round" /></svg>
      </button>
      <button type="button" title="Close (Esc)" aria-label="Close find" onClick={onClose}>
        <svg width="9" height="9" viewBox="0 0 8 8" aria-hidden="true"><path d="M1 1l6 6M7 1 1 7" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" /></svg>
      </button>
    </div>
  );
}
