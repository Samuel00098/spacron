import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { marked } from 'marked';
import DOMPurify from 'dompurify';
import { invoke } from '@tauri-apps/api/core';
import { useStore } from '$lib/react/useStore';
import { jumpToLine, openFile } from '$lib/stores/editor';
import { openUrlInPreviewPanel, previewLocalFile } from '$lib/stores/preview';
import { copyPngToClipboard, copyTextToClipboard } from '$lib/utils/clipboard';
import { showToast } from '$lib/stores/notification';
import { sessions, devSessions } from '$lib/stores/terminal';
import { dispatchPromptToAgent, getActiveAgentTargets, resolveDefaultTarget } from '$lib/services/agent-target';
import { highlightCodeElement } from '$lib/services/chat-highlight';
import { CHAT_MARKDOWN_URI_REGEXP, parseChatFileLink, resolveChatFilePath } from '$lib/services/chat-markdown-links';
import ImageViewer, { type ViewerImage } from '$lib/components/shared/ImageViewer';
import Dropdown from '$lib/components/shared/Dropdown';
import {
  addArtifactComment,
  artifactCommentsStore,
  clearArtifactComments,
  formatArtifactCommentsPrompt,
  getArtifactComments,
  removeArtifactComment,
  trimArtifactQuote,
} from './artifactComments';
import { headingSlug, loadMarkdownImageSrc, peekMarkdownImageSrc, resolveMarkdownImageTarget, resolveMarkdownLink } from './markdownLinks';
import {
  alertLabel,
  extractMarkdownHeadings,
  isDescriptiveCaption,
  normalizeMarkdownFileDestinations,
  parseAlertMarker,
  splitArtifactSegments,
  type AlertKind,
  type ArtifactHeading,
} from './markdownArtifact';
import './RichMarkdownEditor.css';
import './MarkdownArtifactView.css';

const ALERT_ICONS: Record<AlertKind, string> = {
  note: '<circle cx="12" cy="12" r="9"/><path d="M12 8h.01M11 12h1v4h1"/>',
  tip: '<path d="M9 18h6M10 22h4M12 2a7 7 0 0 0-4 12.7V17h8v-2.3A7 7 0 0 0 12 2Z"/>',
  important: '<circle cx="12" cy="12" r="9"/><path d="M12 8v5M12 16h.01"/>',
  warning: '<path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z"/><path d="M12 9v4M12 17h.01"/>',
  caution: '<polygon points="7.86 2 16.14 2 22 7.86 22 16.14 16.14 22 7.86 22 2 16.14 2 7.86 7.86 2"/><path d="M12 8v4M12 16h.01"/>',
};

const MORE_ICON_SVG =
  '<svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.9"/><circle cx="12" cy="12" r="1.9"/><circle cx="19" cy="12" r="1.9"/></svg>';

const EXPAND_ICON_SVG =
  '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/></svg>';

const COPY_ICON_SVG =
  '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="8" y="8" width="13" height="13" rx="2"/><path d="M16 8V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h3"/></svg>';

async function copyImageElementToClipboard(img: HTMLImageElement): Promise<void> {
  if (!img.src) throw new Error('Image not loaded');
  const response = await fetch(img.src);
  const blob = await response.blob();
  if (blob.type === 'image/png') {
    await copyPngToClipboard(new Uint8Array(await blob.arrayBuffer()));
    return;
  }
  const bitmap = await createImageBitmap(blob);
  try {
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas unavailable');
    ctx.drawImage(bitmap, 0, 0);
    const pngBlob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
    if (!pngBlob) throw new Error('Could not encode PNG');
    await copyPngToClipboard(new Uint8Array(await pngBlob.arrayBuffer()));
  } finally {
    bitmap.close?.();
  }
}

const COMMENTABLE_BLOCK_SELECTOR = [
  '.md-artifact-block > h1',
  '.md-artifact-block > h2',
  '.md-artifact-block > h3',
  '.md-artifact-block > h4',
  '.md-artifact-block > h5',
  '.md-artifact-block > h6',
  '.md-artifact-block > p',
  '.md-artifact-block > figure.md-artifact-media',
  '.md-artifact-block > ul',
  '.md-artifact-block > ol',
  '.md-artifact-block > blockquote',
  '.md-artifact-block > .md-artifact-code',
  '.md-artifact-block > .md-artifact-table-wrap',
  '.md-artifact-carousel',
].join(', ');

function describeBlockForComment(el: HTMLElement): string {
  if (el.matches('figure.md-artifact-media')) {
    const caption = el.querySelector('figcaption')?.textContent?.trim();
    if (caption) return `Image: ${trimArtifactQuote(caption)}`;
    const img = el.querySelector('img');
    const alt = img?.alt?.trim();
    if (alt) return `Image: ${trimArtifactQuote(alt)}`;
    const localPath = img?.dataset.localPath;
    if (localPath) return `Image: ${basenameOf(localPath)}`;
    return 'Image';
  }
  return trimArtifactQuote(el.textContent ?? '');
}

function basenameOf(path: string): string {
  return path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || path;
}

function parentFolderOf(filePath: string): string {
  return filePath.replace(/\\/g, '/').replace(/\/[^/]*$/, '');
}

/**
 * Strip the leading `[!KIND]` marker from the first text node inside a
 * blockquote's first paragraph, preserving any inline formatting that follows.
 */
function stripAlertMarkerFromParagraph(p: HTMLElement): AlertKind | null {
  const firstChild = p.firstChild;
  if (!firstChild || firstChild.nodeType !== Node.TEXT_NODE) return null;
  const raw = firstChild.textContent ?? '';
  const parsed = parseAlertMarker(raw);
  if (!parsed) return null;
  if (parsed.rest) {
    firstChild.textContent = parsed.rest;
  } else {
    firstChild.remove();
    // If markdown had a soft line break (`<br>`) right after `[!NOTE]`, drop it too.
    if (p.firstChild instanceof HTMLBRElement) p.firstChild.remove();
  }
  if (!p.textContent?.trim() && p.children.length === 0) {
    p.remove();
  }
  return parsed.kind;
}

function ArtifactMarkdownBlock({
  markdown,
  filePath,
  scrollRef,
  onOpenImage,
  onNavigate,
}: {
  markdown: string;
  filePath: string;
  scrollRef: React.RefObject<HTMLDivElement | null>;
  onOpenImage: (img: HTMLImageElement) => void;
  onNavigate: (href: string) => void;
}) {
  const ref = useRef<HTMLDivElement | null>(null);

  const html = useMemo(() => {
    const prepared = normalizeMarkdownFileDestinations(markdown);
    try {
      return DOMPurify.sanitize(
        marked.parse(prepared, { gfm: true, breaks: false }) as string,
        { ALLOWED_URI_REGEXP: CHAT_MARKDOWN_URI_REGEXP },
      );
    } catch {
      return DOMPurify.sanitize(prepared, { ALLOWED_URI_REGEXP: CHAT_MARKDOWN_URI_REGEXP });
    }
  }, [markdown]);

  const innerHtml = useMemo(() => ({ __html: html }), [html]);

  useLayoutEffect(() => {
    const root = ref.current;
    if (!root) return;
    let cancelled = false;

    // 1. GitHub / Antigravity callout alerts (> [!NOTE], [!TIP], [!IMPORTANT], [!WARNING], [!CAUTION])
    root.querySelectorAll<HTMLElement>('blockquote').forEach((quote) => {
      if (quote.dataset.artifactEnhanced) return;
      const firstP = quote.firstElementChild;
      if (!(firstP instanceof HTMLParagraphElement)) return;
      const kind = stripAlertMarkerFromParagraph(firstP);
      if (!kind) return;
      quote.dataset.artifactEnhanced = 'true';
      quote.classList.add('md-artifact-alert', `md-artifact-alert--${kind}`);
      const title = document.createElement('div');
      title.className = 'md-artifact-alert-title';
      title.innerHTML = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ALERT_ICONS[kind]}</svg><span>${alertLabel(kind)}</span>`;
      quote.prepend(title);
    });

    // 2. Code blocks with language pill, syntax highlighting, and Copy button
    root.querySelectorAll<HTMLElement>('pre > code').forEach((code) => {
      const pre = code.parentElement;
      if (!pre || pre.parentElement?.classList.contains('md-artifact-code')) return;
      const wrap = document.createElement('div');
      wrap.className = 'md-artifact-code';
      const info = /language-([\w+#.-]+)/.exec(code.className)?.[1] ?? '';

      const bar = document.createElement('div');
      bar.className = 'md-artifact-code-bar';
      const lang = document.createElement('span');
      lang.className = 'md-artifact-code-lang';
      lang.textContent = info || 'text';
      const copy = document.createElement('button');
      copy.type = 'button';
      copy.className = 'md-artifact-code-copy';
      copy.setAttribute('aria-label', 'Copy code');
      copy.title = 'Copy code';
      copy.innerHTML = COPY_ICON_SVG;
      copy.addEventListener('click', () => {
        void copyTextToClipboard(code.textContent ?? '').then(() => {
          copy.textContent = 'Copied';
          window.setTimeout(() => {
            copy.innerHTML = COPY_ICON_SVG;
          }, 1300);
        });
      });
      bar.append(lang, copy);

      pre.replaceWith(wrap);
      wrap.append(bar, pre);
      void highlightCodeElement(code);
    });

    // 3. Scrollable table wrappers
    root.querySelectorAll<HTMLTableElement>('table').forEach((table) => {
      if (table.parentElement?.classList.contains('md-artifact-table-wrap')) return;
      const wrap = document.createElement('div');
      wrap.className = 'md-artifact-table-wrap';
      table.replaceWith(wrap);
      wrap.appendChild(table);
    });

    // 4. Local & remote images rendered as framed media cards.
    // Start loading all local images in parallel right away so scrolling down
    // never stalls behind per-image IntersectionObserver IPC waits.
    const closeOpenMenus = () => {
      root.querySelectorAll<HTMLElement>('.md-artifact-media-menu').forEach((menu) => menu.remove());
      root.querySelectorAll<HTMLButtonElement>('.md-artifact-media-action[aria-expanded="true"]').forEach((btn) => {
        btn.setAttribute('aria-expanded', 'false');
      });
    };
    const onDocPointerDown = (event: PointerEvent) => {
      const targetEl = event.target as HTMLElement | null;
      if (targetEl?.closest('.md-artifact-media-menu, .md-artifact-media-action')) return;
      closeOpenMenus();
    };
    const onDocKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') closeOpenMenus();
    };
    document.addEventListener('pointerdown', onDocPointerDown, true);
    document.addEventListener('keydown', onDocKeyDown, true);

    let localIndex = 0;
    let remoteIndex = 0;
    root.querySelectorAll<HTMLImageElement>('img').forEach((img) => {
      if (img.dataset.artifactEnhanced) return;
      img.dataset.artifactEnhanced = 'true';
      img.decoding = 'async';

      const rawSrc = img.getAttribute('src') ?? '';
      const alt = img.getAttribute('alt') ?? '';
      const target = resolveMarkdownImageTarget(rawSrc, filePath);

      // Wrap standalone images (`<p><img /></p>`) in a full-width framed card.
      const parent = img.parentElement;
      const isStandalone =
        parent instanceof HTMLParagraphElement &&
        parent.childNodes.length === 1 &&
        parent.firstChild === img;

      let figure: HTMLElement | null = null;
      if (isStandalone) {
        figure = document.createElement('figure');
        figure.className = 'md-artifact-media';
        const frame = document.createElement('div');
        frame.className = 'md-artifact-media-frame';

        const action = document.createElement('button');
        action.type = 'button';
        action.className = 'md-artifact-media-action';
        action.title = 'Image options';
        action.setAttribute('aria-label', `Image options for ${alt || 'image'}`);
        action.setAttribute('aria-haspopup', 'menu');
        action.setAttribute('aria-expanded', 'false');
        action.innerHTML = MORE_ICON_SVG;
        action.addEventListener('click', (event) => {
          event.stopPropagation();
          const wasOpen = action.getAttribute('aria-expanded') === 'true';
          closeOpenMenus();
          if (wasOpen) return;

          action.setAttribute('aria-expanded', 'true');
          const menu = document.createElement('div');
          menu.className = 'md-artifact-media-menu';
          menu.setAttribute('role', 'menu');

          const copyItem = document.createElement('button');
          copyItem.type = 'button';
          copyItem.className = 'md-artifact-media-menu-item';
          copyItem.setAttribute('role', 'menuitem');
          copyItem.innerHTML = `${COPY_ICON_SVG}<span>Copy image</span>`;
          copyItem.addEventListener('click', (e) => {
            e.stopPropagation();
            closeOpenMenus();
            void copyImageElementToClipboard(img).then(
              () => showToast('Copied image to clipboard', 'success', 1800),
              () => showToast('Could not copy image', 'error', 3000),
            );
          });

          const openItem = document.createElement('button');
          openItem.type = 'button';
          openItem.className = 'md-artifact-media-menu-item';
          openItem.setAttribute('role', 'menuitem');
          openItem.innerHTML = `${EXPAND_ICON_SVG}<span>Open full size</span>`;
          openItem.addEventListener('click', (e) => {
            e.stopPropagation();
            closeOpenMenus();
            onOpenImage(img);
          });

          menu.append(copyItem, openItem);
          frame.appendChild(menu);
        });

        parent.replaceWith(figure);
        frame.append(img, action);
        figure.appendChild(frame);

        if (isDescriptiveCaption(alt)) {
          const caption = document.createElement('figcaption');
          caption.className = 'md-artifact-caption';
          caption.textContent = alt.trim();
          figure.appendChild(caption);
        }
      } else {
        img.classList.add('md-artifact-inline-img');
      }

      if (target?.kind === 'local') {
        localIndex += 1;
        img.dataset.localPath = target.path;
        img.fetchPriority = localIndex <= 3 ? 'high' : 'auto';
        const cached = peekMarkdownImageSrc(target.path);
        if (cached) {
          img.src = cached;
          if (figure) figure.dataset.state = 'ready';
          return;
        }

        // Clear raw src until authorized/loaded so WebView never flashes a broken icon.
        img.removeAttribute('src');
        if (figure) figure.dataset.state = 'loading';

        void loadMarkdownImageSrc(target.path)
          .then((resolvedUrl) => {
            if (cancelled) return;
            img.src = resolvedUrl;
            if (figure) figure.dataset.state = 'ready';
          })
          .catch(() => {
            if (cancelled) return;
            if (figure) {
              figure.dataset.state = 'error';
              const fallback = document.createElement('div');
              fallback.className = 'md-artifact-media-error';
              fallback.textContent = `Image not found: ${basenameOf(target.path)}`;
              fallback.title = target.path;
              figure.querySelector('.md-artifact-media-frame')?.replaceChildren(fallback);
            } else {
              img.alt = `${alt || basenameOf(target.path)} (image unavailable)`;
            }
          });
      } else if (target?.kind === 'remote') {
        remoteIndex += 1;
        if (remoteIndex > 4) img.loading = 'lazy';
        else img.fetchPriority = 'high';
        img.src = target.url;
        if (figure) figure.dataset.state = 'ready';
      }
    });

    return () => {
      cancelled = true;
      closeOpenMenus();
      document.removeEventListener('pointerdown', onDocPointerDown, true);
      document.removeEventListener('keydown', onDocKeyDown, true);
    };
  }, [html, filePath, scrollRef, onOpenImage]);

  return (
    <div
      ref={ref}
      className="md-artifact-block"
      onClick={(event) => {
        const el = event.target as HTMLElement;
        if (el instanceof HTMLImageElement && el.complete && el.naturalWidth > 0) {
          onOpenImage(el);
          return;
        }
        const anchor = el.closest('a[href]');
        if (!anchor) return;
        event.preventDefault();
        if (window.getSelection()?.isCollapsed === false) return;
        const href = anchor.getAttribute('href') ?? '';
        if (href) onNavigate(href);
      }}
      dangerouslySetInnerHTML={innerHtml}
    />
  );
}

function ArtifactCarousel({
  slides,
  filePath,
  scrollRef,
  onOpenImage,
  onNavigate,
}: {
  slides: string[];
  filePath: string;
  scrollRef: React.RefObject<HTMLDivElement | null>;
  onOpenImage: (img: HTMLImageElement) => void;
  onNavigate: (href: string) => void;
}) {
  const [index, setIndex] = useState(0);
  const clamped = Math.min(index, Math.max(0, slides.length - 1));

  const step = (delta: number) => {
    setIndex((current) => (current + delta + slides.length) % slides.length);
  };

  return (
    <div
      className="md-artifact-carousel"
      tabIndex={0}
      aria-roledescription="carousel"
      aria-label={`Slide ${clamped + 1} of ${slides.length}`}
      onKeyDown={(event) => {
        if (event.key === 'ArrowLeft') {
          event.preventDefault();
          step(-1);
        } else if (event.key === 'ArrowRight') {
          event.preventDefault();
          step(1);
        }
      }}
    >
      <div className="md-artifact-carousel-stage">
        <ArtifactMarkdownBlock
          key={clamped}
          markdown={slides[clamped] ?? ''}
          filePath={filePath}
          scrollRef={scrollRef}
          onOpenImage={onOpenImage}
          onNavigate={onNavigate}
        />
      </div>
      {slides.length > 1 && (
        <div className="md-artifact-carousel-bar">
          <button type="button" className="md-artifact-carousel-btn" onClick={() => step(-1)} aria-label="Previous slide">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <polyline points="15 18 9 12 15 6" />
            </svg>
            <span>Prev</span>
          </button>
          <div className="md-artifact-carousel-dots" role="tablist" aria-label="Slides">
            {slides.map((_, i) => (
              <button
                key={i}
                type="button"
                role="tab"
                aria-selected={i === clamped}
                aria-label={`Slide ${i + 1}`}
                className={`md-artifact-carousel-dot${i === clamped ? ' active' : ''}`}
                onClick={() => setIndex(i)}
              />
            ))}
          </div>
          <span className="md-artifact-carousel-count">{clamped + 1} / {slides.length}</span>
          <button type="button" className="md-artifact-carousel-btn" onClick={() => step(1)} aria-label="Next slide">
            <span>Next</span>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <polyline points="9 18 15 12 9 6" />
            </svg>
          </button>
        </div>
      )}
    </div>
  );
}

function ArtifactToc({
  headings,
  activeSlug,
  onJump,
  onClose,
}: {
  headings: ArtifactHeading[];
  activeSlug: string | null;
  onJump: (slug: string) => void;
  onClose: () => void;
}) {
  return (
    <aside className="rich-md-toc md-artifact-toc" aria-label="Table of contents">
      <div className="rich-md-toc-header">
        <span className="rich-md-toc-title" title="Table of Contents">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M3 6h.01M3 12h.01M3 18h.01" />
            <path d="M8 6h13M12 12h9M12 18h9" />
          </svg>
          <span>Contents</span>
        </span>
        <button type="button" className="rich-md-toc-close" onClick={onClose} title="Hide table of contents" aria-label="Hide table of contents">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M18 6 6 18M6 6l12 12" />
          </svg>
        </button>
      </div>
      <nav className="rich-md-toc-list">
        {headings.length === 0 && <p className="rich-md-toc-empty">No headings yet</p>}
        {headings.map((h) => (
          <div
            key={h.slug}
            className={`rich-md-toc-item${h.slug === activeSlug ? ' active' : ''}`}
            style={{ paddingLeft: 8 + (h.level - 1) * 12 }}
          >
            <button type="button" className="rich-md-toc-link" onClick={() => onJump(h.slug)} title={h.text}>
              {h.text}
            </button>
          </div>
        ))}
      </nav>
    </aside>
  );
}

/**
 * Antigravity-style Markdown Artifact reader: renders local & remote images in
 * framed cards with lightbox zoom, GitHub callout alerts, interactive
 * carousels, syntax-highlighted code blocks, clickable file/line links, and a
 * table of contents.
 */
export default function MarkdownArtifactView({
  filePath,
  content,
  tocOpen,
  onTocOpenChange,
  onOpenFile,
  onOpenUrl,
  onSendComments,
}: {
  filePath: string;
  content: string;
  tocOpen: boolean;
  onTocOpenChange: (open: boolean) => void;
  /** Optional override for local file links (used by ChatFileViewer in Standalone Chat & Bots). */
  onOpenFile?: (absolutePath: string, line?: number) => void;
  /** Optional override for external web links (used by Standalone Chat & Bots to open in their own browser). */
  onOpenUrl?: (url: string) => void;
  /** Optional override for submitting inline review comments (e.g. Standalone Chat / Bot chat). */
  onSendComments?: (prompt: string) => void | Promise<void>;
}) {
  const viewRef = useRef<HTMLDivElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const articleRef = useRef<HTMLElement | null>(null);
  const commentInputRef = useRef<HTMLTextAreaElement | null>(null);
  const [viewer, setViewer] = useState<{ images: ViewerImage[]; index: number } | null>(null);
  const [activeSlug, setActiveSlug] = useState<string | null>(null);
  // Inline review comments (select text -> Comment -> queue or Send to Agent)
  const commentsMap = useStore(artifactCommentsStore);
  const comments = useMemo(() => getArtifactComments(commentsMap, filePath), [commentsMap, filePath]);
  useStore(sessions);
  useStore(devSessions);
  const agentTargets = onSendComments ? [] : getActiveAgentTargets();
  const defaultTarget = resolveDefaultTarget(agentTargets);
  const [selectedTargetId, setSelectedTargetId] = useState<number | null>(null);
  const activeTarget =
    agentTargets.find((t) => t.sessionId === selectedTargetId) ?? defaultTarget ?? null;
  const [selectionPill, setSelectionPill] = useState<{ quote: string; left: number; top: number } | null>(null);
  const [hoveredBlock, setHoveredBlock] = useState<{ el: HTMLElement; top: number; left: number; width: number; bottom: number } | null>(null);
  const [composer, setComposer] = useState<{ quote: string; left: number; top: number; blockEl?: HTMLElement | null } | null>(null);
  const [commentDraft, setCommentDraft] = useState('');
  const [commentsExpanded, setCommentsExpanded] = useState(false);
  const [sendingComments, setSendingComments] = useState(false);

  const segments = useMemo(() => splitArtifactSegments(content), [content]);
  const headings = useMemo(() => extractMarkdownHeadings(content), [content]);

  useEffect(() => {
    if (composer) commentInputRef.current?.focus();
  }, [composer]);

  // Clear selection pill and hover state when switching files.
  useEffect(() => {
    setSelectionPill(null);
    setHoveredBlock(null);
    setComposer(null);
    setCommentDraft('');
  }, [filePath]);

  // Highlight the hovered or actively-commented block cleanly without shifting layout.
  useEffect(() => {
    const activeEl = composer?.blockEl ?? hoveredBlock?.el ?? null;
    if (!activeEl) return;
    activeEl.dataset.commentHighlight = composer?.blockEl === activeEl ? 'active' : 'hover';
    return () => {
      delete activeEl.dataset.commentHighlight;
    };
  }, [hoveredBlock?.el, composer?.blockEl]);

  const handleArticleMouseMove = useCallback((event: React.MouseEvent<HTMLElement>) => {
    const article = articleRef.current;
    if (!article) return;
    const target = event.target as HTMLElement | null;
    if (!target) return;
    if (target.closest('.md-artifact-block-add-btn, .md-artifact-comment-popover, .md-artifact-media-menu')) return;
    const block = target.closest<HTMLElement>(COMMENTABLE_BLOCK_SELECTOR);
    if (!block || !article.contains(block)) {
      // Keep the hovered block alive while moving horizontally across the gutter toward its `+` button.
      setHoveredBlock((prev) => {
        if (!prev) return null;
        const rect = prev.el.getBoundingClientRect();
        const inRowBand = event.clientY >= rect.top - 8 && event.clientY <= rect.bottom + 8;
        const inGutter = event.clientX >= rect.right - 2 && event.clientX <= rect.right + 48;
        return inRowBand && inGutter ? prev : null;
      });
      return;
    }
    setHoveredBlock((prev) => {
      if (prev?.el === block) return prev;
      const articleRect = article.getBoundingClientRect();
      const rect = block.getBoundingClientRect();
      return {
        el: block,
        top: rect.top - articleRect.top,
        left: rect.left - articleRect.left,
        width: rect.width,
        bottom: rect.bottom - articleRect.top,
      };
    });
  }, []);

  const handleArticleMouseLeave = useCallback((event: React.MouseEvent<HTMLElement>) => {
    const related = event.relatedTarget as HTMLElement | null;
    if (related?.closest('.md-artifact-block-add-btn, .md-artifact-comment-popover')) return;
    setHoveredBlock(null);
  }, []);

  const measureSelection = useCallback(() => {
    const view = viewRef.current;
    const article = articleRef.current;
    if (!view || !article) return;
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
      setSelectionPill(null);
      return;
    }
    const anchorIn = sel.anchorNode && article.contains(sel.anchorNode);
    const focusIn = sel.focusNode && article.contains(sel.focusNode);
    if (!anchorIn || !focusIn) {
      setSelectionPill(null);
      return;
    }
    const text = sel.toString().trim();
    if (!text) {
      setSelectionPill(null);
      return;
    }
    const rangeRect = sel.getRangeAt(0).getBoundingClientRect();
    const articleRect = article.getBoundingClientRect();
    if (!rangeRect.width && !rangeRect.height) return;
    const left = Math.max(0, Math.min(articleRect.width - 96, rangeRect.left - articleRect.left + rangeRect.width / 2 - 44));
    const top = Math.max(0, rangeRect.top - articleRect.top - 36);
    setSelectionPill({ quote: trimArtifactQuote(text), left, top });
  }, []);

  const dispatchReviewPrompt = useCallback(
    async (prompt: string) => {
      setSendingComments(true);
      try {
        if (onSendComments) {
          await onSendComments(prompt);
          showToast('Sent comments to chat', 'success', 2000);
          return true;
        }
        if (activeTarget) {
          await dispatchPromptToAgent(activeTarget, prompt);
          showToast(`Sent comments to ${activeTarget.name}`, 'success', 2000);
          return true;
        }
        await copyTextToClipboard(prompt);
        showToast('No active agent — copied comments to clipboard', 'info', 2600);
        return true;
      } catch (err) {
        showToast(err instanceof Error ? err.message : String(err), 'error', 3500);
        return false;
      } finally {
        setSendingComments(false);
      }
    },
    [onSendComments, activeTarget],
  );

  const handleAddComment = useCallback(
    (sendNow = false) => {
      if (!composer) return;
      const text = commentDraft.trim();
      if (!text) return;
      if (sendNow) {
        const prompt = formatArtifactCommentsPrompt(filePath, [
          { id: 'now', quote: composer.quote, text, createdAt: Date.now() },
        ]);
        setComposer(null);
        setCommentDraft('');
        void dispatchReviewPrompt(prompt);
        return;
      }
      addArtifactComment(filePath, composer.quote, text);
      setComposer(null);
      setCommentDraft('');
      setCommentsExpanded(true);
    },
    [composer, commentDraft, filePath, dispatchReviewPrompt],
  );

  const handleSubmitAllComments = useCallback(async () => {
    if (comments.length === 0 || sendingComments) return;
    const prompt = formatArtifactCommentsPrompt(filePath, comments);
    const ok = await dispatchReviewPrompt(prompt);
    if (ok) {
      clearArtifactComments(filePath);
      setCommentsExpanded(false);
    }
  }, [comments, sendingComments, filePath, dispatchReviewPrompt]);

  // Assign deterministic heading IDs across all rendered blocks for TOC & #anchors.
  useLayoutEffect(() => {
    const article = articleRef.current;
    if (!article) return;
    const seen = new Map<string, number>();
    article.querySelectorAll<HTMLElement>('h1, h2, h3, h4, h5, h6').forEach((heading) => {
      const base = headingSlug(heading.textContent ?? '') || 'section';
      const count = seen.get(base) ?? 0;
      seen.set(base, count + 1);
      heading.id = count ? `${base}-${count}` : base;
    });
  }, [segments]);

  // Highlight active heading in TOC while scrolling.
  useEffect(() => {
    if (!tocOpen) return;
    const scroller = scrollRef.current;
    const article = articleRef.current;
    if (!scroller || !article) return;
    let frame = 0;
    const update = () => {
      frame = 0;
      const top = scroller.getBoundingClientRect().top + 32;
      let current: string | null = null;
      article.querySelectorAll<HTMLElement>('h1[id], h2[id], h3[id], h4[id], h5[id], h6[id]').forEach((h) => {
        if (h.getBoundingClientRect().top <= top) current = h.id;
      });
      setActiveSlug(current ?? headings[0]?.slug ?? null);
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    onScroll();
    scroller.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      scroller.removeEventListener('scroll', onScroll);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [tocOpen, headings]);

  const jumpToSlug = useCallback((slug: string) => {
    const article = articleRef.current;
    if (!article) return;
    const target = article.querySelector<HTMLElement>(`#${CSS.escape(slug)}`);
    target?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  }, []);

  const handleOpenImage = useCallback((clicked: HTMLImageElement) => {
    const article = articleRef.current;
    if (!article) return;
    const all = Array.from(article.querySelectorAll<HTMLImageElement>('img'))
      .filter((img) => Boolean(img.src) && img.complete && img.naturalWidth > 0);
    const index = all.indexOf(clicked);
    if (index < 0) return;
    const images: ViewerImage[] = all.map((img, i) => {
      const localPath = img.dataset.localPath;
      return {
        src: img.src,
        name: img.alt.trim() || (localPath ? basenameOf(localPath) : `Image ${i + 1}`),
        path: localPath,
      };
    });
    setViewer({ images, index });
  }, []);

  const handleNavigate = useCallback((href: string) => {
    const openLocalTarget = (resolved: string, line?: number) => {
      if (onOpenFile) {
        onOpenFile(resolved, line);
        return;
      }
      if (/\.html?$/i.test(resolved)) {
        void previewLocalFile(resolved);
      } else {
        void openFile(resolved).then((opened) => {
          if (opened && line && line > 0) {
            jumpToLine.set({ path: resolved, line });
          }
        });
      }
    };

    // Handle `file://` and line-numbered links (e.g. `file:///C:/...#L10-L20`, `src/a.ts:42`)
    const fileLink = parseChatFileLink(href);
    if (fileLink) {
      const resolved = resolveChatFilePath(parentFolderOf(filePath), fileLink.path);
      openLocalTarget(resolved, fileLink.line);
      return;
    }

    const link = resolveMarkdownLink(href, filePath);
    if (!link) return;
    if (link.kind === 'web') {
      if (onOpenUrl) onOpenUrl(link.url);
      else void openUrlInPreviewPanel(link.url);
    } else if (link.kind === 'mail') {
      void invoke('preview_open_in_browser', { url: link.url }).catch(() => window.open(link.url, '_blank', 'noopener,noreferrer'));
    } else if (link.kind === 'anchor') {
      jumpToSlug(link.slug);
    } else if (link.kind === 'file') {
      openLocalTarget(link.path);
    }
  }, [filePath, jumpToSlug, onOpenFile, onOpenUrl]);

  return (
    <div className="md-artifact-view" ref={viewRef}>
      {tocOpen && (
        <ArtifactToc
          headings={headings}
          activeSlug={activeSlug}
          onJump={jumpToSlug}
          onClose={() => onTocOpenChange(false)}
        />
      )}
      <div className="md-artifact-main">
        <div
          className="md-artifact-scroll markdown-preview"
          ref={scrollRef}
          onMouseUp={measureSelection}
          onKeyUp={measureSelection}
          onScroll={() => setSelectionPill(null)}
        >
          <article
            className="md-artifact-body"
            ref={articleRef}
            onMouseMove={handleArticleMouseMove}
            onMouseLeave={handleArticleMouseLeave}
          >
            {segments.length === 0 ? (
              <p className="md-artifact-empty">Empty Markdown document</p>
            ) : (
              segments.map((segment, i) =>
                segment.kind === 'carousel' ? (
                  <ArtifactCarousel
                    key={`c-${i}`}
                    slides={segment.slides}
                    filePath={filePath}
                    scrollRef={scrollRef}
                    onOpenImage={handleOpenImage}
                    onNavigate={handleNavigate}
                  />
                ) : (
                  <ArtifactMarkdownBlock
                    key={`m-${i}`}
                    markdown={segment.text}
                    filePath={filePath}
                    scrollRef={scrollRef}
                    onOpenImage={handleOpenImage}
                    onNavigate={handleNavigate}
                  />
                ),
              )
            )}

            {hoveredBlock && !composer && (
              <button
                type="button"
                className="md-artifact-block-add-btn"
                style={{ top: Math.max(0, hoveredBlock.top), left: hoveredBlock.left + hoveredBlock.width + 10 }}
                title="Add comment to this section"
                aria-label="Add comment to this section"
                onMouseDown={(e) => e.preventDefault()}
                onClick={(e) => {
                  e.stopPropagation();
                  const quote = describeBlockForComment(hoveredBlock.el);
                  setComposer({
                    quote,
                    left: hoveredBlock.left,
                    top: hoveredBlock.bottom + 8,
                    blockEl: hoveredBlock.el,
                  });
                  setSelectionPill(null);
                }}
              >
                <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="square" shapeRendering="crispEdges" aria-hidden="true">
                  <path d="M7 3v8M3 7h8" />
                </svg>
              </button>
            )}

            {selectionPill && !composer && (
              <button
                type="button"
                className="md-artifact-selection-pill"
                style={{ left: selectionPill.left, top: selectionPill.top }}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  const articleWidth = articleRef.current?.getBoundingClientRect().width ?? 440;
                  const left = Math.max(0, Math.min(articleWidth - 360, selectionPill.left - 80));
                  setComposer({ quote: selectionPill.quote, left, top: selectionPill.top + 38 });
                  setSelectionPill(null);
                  window.getSelection()?.removeAllRanges();
                }}
              >
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
                </svg>
                Comment
              </button>
            )}

            {composer && (
              <div
                className="md-artifact-comment-popover"
                style={{ left: composer.left, top: composer.top }}
                role="dialog"
                aria-label={composer.quote ? 'Leave a comment' : 'Leave a general file comment'}
                onClick={(e) => e.stopPropagation()}
              >
                {!composer.quote && (
                  <div className="md-artifact-comment-quote">General comment (whole file)</div>
                )}
                <textarea
                  ref={commentInputRef}
                  rows={2}
                  value={commentDraft}
                  onChange={(e) => setCommentDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') {
                      e.stopPropagation();
                      setComposer(null);
                      setCommentDraft('');
                    } else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey || !e.shiftKey)) {
                      e.preventDefault();
                      handleAddComment(false);
                    }
                  }}
                  placeholder={composer.quote ? 'Leave a comment' : 'Leave a general comment about this file…'}
                  aria-label={composer.quote ? 'Leave a comment' : 'Leave a general comment about this file'}
                />
                <div className="md-artifact-comment-popover-actions">
                  <button
                    type="button"
                    className="md-artifact-comment-cancel"
                    onClick={() => { setComposer(null); setCommentDraft(''); }}
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    className="primary"
                    disabled={!commentDraft.trim()}
                    onClick={() => handleAddComment(false)}
                  >
                    Add Comment
                  </button>
                </div>
              </div>
            )}
          </article>
        </div>

        {comments.length > 0 && (
          <div className="md-artifact-comments-bar" role="region" aria-label="Review comments">
            {commentsExpanded && (
              <div className="md-artifact-comments-list">
                {comments.map((item, idx) => (
                  <div key={item.id} className="md-artifact-comment-item">
                    <div className="md-artifact-comment-copy">
                      {item.quote && (
                        <div className="md-artifact-comment-quote" title={item.quote}>
                          “{item.quote}”
                        </div>
                      )}
                      <div className="md-artifact-comment-text">
                        <span className="md-artifact-comment-num">{idx + 1}.</span> {item.text}
                      </div>
                    </div>
                    <button
                      type="button"
                      className="md-artifact-comment-remove"
                      onClick={() => removeArtifactComment(filePath, item.id)}
                      aria-label="Remove comment"
                      title="Remove comment"
                    >
                      ×
                    </button>
                  </div>
                ))}
              </div>
            )}
            <div className="md-artifact-comments-footer">
              <button
                type="button"
                className="md-artifact-comments-toggle"
                onClick={() => setCommentsExpanded((open) => !open)}
                aria-expanded={commentsExpanded}
              >
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
                </svg>
                <span>{comments.length} {comments.length === 1 ? 'comment' : 'comments'}</span>
              </button>
              <button
                type="button"
                className="md-artifact-comments-subtle"
                title="Add a general comment for the whole file"
                onClick={() => {
                  const articleHeight = articleRef.current?.scrollHeight ?? 0;
                  setComposer({
                    quote: '',
                    left: 0,
                    top: Math.max(0, articleHeight - 80),
                  });
                }}
              >
                + File note
              </button>
              <button
                type="button"
                className="md-artifact-comments-subtle"
                onClick={() => clearArtifactComments(filePath)}
              >
                Clear
              </button>
              <div className="md-artifact-comments-send-group">
                {!onSendComments && agentTargets.length > 1 && (
                  <span className="md-artifact-comments-agent-dd">
                    <Dropdown
                      direction="up"
                      ariaLabel="Target agent"
                      value={String(activeTarget?.sessionId ?? '')}
                      onChange={(value) => setSelectedTargetId(Number(value))}
                      options={agentTargets.map((t) => ({
                        value: String(t.sessionId),
                        label: t.displayName,
                      }))}
                    />
                  </span>
                )}
                <button
                  type="button"
                  className="md-artifact-comments-send"
                  disabled={sendingComments}
                  onClick={() => void handleSubmitAllComments()}
                >
                  {sendingComments
                    ? 'Sending…'
                    : onSendComments
                      ? 'Send to Chat'
                      : activeTarget
                        ? `Send to ${activeTarget.name}`
                        : 'Copy review'}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>

      {viewer && (
        <ImageViewer
          images={viewer.images}
          startIndex={viewer.index}
          projectRoot={parentFolderOf(filePath)}
          onClose={() => setViewer(null)}
        />
      )}
    </div>
  );
}
