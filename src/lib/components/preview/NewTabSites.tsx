import type { VisitedSite } from '$lib/stores/previewHistory';
import './NewTabSites.css';

interface NewTabSitesProps {
  sites: VisitedSite[];
  theme: 'light' | 'dark';
  onOpen: (url: string) => void;
}

/** Shortcuts to visited sites, shown over an empty browser tab. */
export default function NewTabSites({ sites, theme, onOpen }: NewTabSitesProps) {
  if (sites.length === 0) return null;
  return (
    <div className="new-tab-sites" data-theme={theme}>
      <section className="new-tab-sites-box" aria-label="Most visited sites">
        <h2>Most visited</h2>
        <div className="new-tab-sites-grid">
          {sites.map((site) => {
            // Visits saved before icons were kept have none.
            const icon = site.favicon ?? (site.url.startsWith('https:') ? `${site.url}favicon.ico` : undefined);
            return (
              <button key={site.name} type="button" title={site.url} onClick={() => onOpen(site.url)}>
                <span className="new-tab-sites-icon" aria-hidden="true">
                  {site.name[0].toUpperCase()}
                  {icon && (
                    <img key={icon} src={icon} alt="" referrerPolicy="no-referrer"
                      onError={(event) => { event.currentTarget.hidden = true; }} />
                  )}
                </span>
                <span className="new-tab-sites-name">{site.name}</span>
              </button>
            );
          })}
        </div>
      </section>
    </div>
  );
}
