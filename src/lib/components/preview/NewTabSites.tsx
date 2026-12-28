import { useState } from 'react';
import type { VisitedSite } from '$lib/stores/previewHistory';
import './NewTabSites.css';

interface NewTabSitesProps {
  sites: VisitedSite[];
  theme: 'light' | 'dark';
  onOpen: (url: string) => void;
}

const FIRST_ROW = 6;
const BADGES = ['#4d7c2a', '#c2188b', '#8a6212', '#7e4bb0', '#1f6fb5', '#b3402e', '#0f766e'];

function badgeColor(name: string): string {
  let sum = 0;
  for (const char of name) sum = (sum * 31 + char.charCodeAt(0)) >>> 0;
  return BADGES[sum % BADGES.length];
}

/** Shortcuts to visited sites, shown over an empty browser tab. */
export default function NewTabSites({ sites, theme, onOpen }: NewTabSitesProps) {
  const [expanded, setExpanded] = useState(false);
  if (sites.length === 0) return null;
  // The button takes a place itself, so it has to hide at least two sites.
  const collapsible = sites.length > FIRST_ROW + 1;
  const shown = collapsible && !expanded ? sites.slice(0, FIRST_ROW) : sites;
  return (
    <div className="new-tab-sites" data-theme={theme}>
      <section className="new-tab-sites-box" aria-label="Most visited sites">
        {shown.map((site) => {
          // Visits saved before icons were kept have none.
          const icon = site.favicon ?? (site.url.startsWith('https:') ? `${site.url}favicon.ico` : undefined);
          return (
            <button key={site.name} type="button" title={site.url} onClick={() => onOpen(site.url)}>
              <span className="new-tab-sites-icon" aria-hidden="true">
                {icon && (
                  <img key={icon} src={icon} alt="" referrerPolicy="no-referrer"
                    onLoad={(event) => { event.currentTarget.dataset.loaded = ''; }}
                    onError={(event) => { event.currentTarget.hidden = true; }} />
                )}
                <span className="new-tab-sites-letter" style={{ background: badgeColor(site.name) }}>
                  {site.label[0].toUpperCase()}
                </span>
              </span>
              <span className="new-tab-sites-name">{site.label}</span>
            </button>
          );
        })}
        {collapsible && (
          <button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
            <span className="new-tab-sites-icon" aria-hidden="true">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4">
                <path d={expanded ? 'M20 10h-6V4M4 14h6v6' : 'M13 4h7v7M11 20H4v-7'} />
              </svg>
            </span>
            <span className="new-tab-sites-name">{expanded ? 'Show less' : 'Show more'}</span>
          </button>
        )}
      </section>
    </div>
  );
}
