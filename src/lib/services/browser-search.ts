export const browserSearchEngines = {
  google: { label: 'Google', home: 'https://www.google.com/', query: 'https://www.google.com/search?q=' },
  bing: { label: 'Bing', home: 'https://www.bing.com/', query: 'https://www.bing.com/search?q=' },
  duckduckgo: { label: 'DuckDuckGo', home: 'https://duckduckgo.com/', query: 'https://duckduckgo.com/?q=' },
  brave: { label: 'Brave Search', home: 'https://search.brave.com/', query: 'https://search.brave.com/search?q=' },
};

export type BrowserSearchEngine = 'default' | keyof typeof browserSearchEngines;

export function resolveBrowserSearchEngine(engine: BrowserSearchEngine, electron: boolean) {
  if (engine !== 'default' && Object.prototype.hasOwnProperty.call(browserSearchEngines, engine)) {
    return browserSearchEngines[engine];
  }
  return electron ? browserSearchEngines.google : browserSearchEngines.duckduckgo;
}
