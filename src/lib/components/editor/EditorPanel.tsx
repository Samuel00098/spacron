import { lazy, Suspense, useEffect, useMemo, useState } from 'react';
import EditorTabs from './EditorTabs.tsx';
import ImageViewer from './ImageViewer.tsx';
import MediaViewer from './MediaViewer.tsx';
import { isAudioPath, isVideoPath } from '$lib/stores/editor';
import MarkdownArtifactView from './MarkdownArtifactView.tsx';
import { prewarmMarkdownImages } from './markdownLinks';
import RichMarkdownEditor from './RichMarkdownEditor.tsx';
import { useEditorStore } from '$lib/stores/zustand/editor';
import CodeEditor from './CodeEditor.tsx';
import { copyTextToClipboard } from '$lib/utils/clipboard';
import { showToast } from '$lib/stores/notification';
import Dropdown from '$lib/components/shared/Dropdown';
import './EditorPanel.css';

const DocumentViewer = lazy(() => import('./DocumentViewer'));

const EDITOR_LANGUAGES = [
  ['plaintext', 'Plain text'], ['shell', 'Bash'], ['c', 'C'], ['cpp', 'C++'],
  ['css', 'CSS'], ['diff', 'Diff'], ['go', 'Go'], ['graphql', 'GraphQL'],
  ['html', 'HTML'], ['java', 'Java'], ['javascript', 'JavaScript'], ['json', 'JSON'],
  ['kotlin', 'Kotlin'], ['markdown', 'Markdown'], ['mermaid', 'Mermaid'],
  ['powershell', 'PowerShell'], ['python', 'Python'], ['ruby', 'Ruby'],
  ['rust', 'Rust'], ['scss', 'SCSS'], ['sql', 'SQL'],
] as const;

const LANGUAGE_LABELS = new Map<string, string>([
  ...EDITOR_LANGUAGES,
  ['typescript', 'TypeScript'], ['sass', 'Sass'], ['svelte', 'Svelte'],
  ['php', 'PHP'], ['xml', 'XML'], ['yaml', 'YAML'], ['toml', 'TOML'],
  ['csharp', 'C#'], ['swift', 'Swift'],
]);
const LANGUAGE_OPTIONS = Array.from(LANGUAGE_LABELS, ([value, label]) => ({ value, label }));

function CodeIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
      <polyline points="16 18 22 12 16 6" />
      <polyline points="8 6 2 12 8 18" />
    </svg>
  );
}

function EyeIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  );
}

function PencilIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z" />
    </svg>
  );
}

/**
 * A complete page with no script reads best rendered. Fragments are snippets
 * and scripts cannot run in the sandboxed inline view (the Preview tab runs
 * them), so those open as source.
 */
export function htmlOpensAsArtifact(content: string): boolean {
  if (!/<(html|body)[\s>]|<!doctype\s+html/i.test(content)) return false;
  return !/<script[\s>]/i.test(content);
}

function ArtifactIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
      <polyline points="14 2 14 8 20 8" />
      <circle cx="10" cy="13" r="1.5" />
      <path d="m18 18-3.5-3.5L11 18" />
    </svg>
  );
}

function TableOfContentsIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M9 6h12M9 12h12M9 18h12" />
      <path d="M3 6h.01M3 12h.01M3 18h.01" />
    </svg>
  );
}

export default function EditorPanel() {
  const files = useEditorStore((s) => s.openFiles);
  const active = useEditorStore((s) => s.activeFile);
  const cache = useEditorStore((s) => s.fileCache);
  const markdownCodeModePaths = useEditorStore((s) => s.markdownCodeModePaths);
  const setMarkdownPreview = useEditorStore((s) => s.setMarkdownPreview);
  const setFileLanguage = useEditorStore((s) => s.setFileLanguage);
  // Per-file override of the HTML view; absent means use the default for that file.
  const [htmlViewChoice, setHtmlViewChoice] = useState<Record<string, 'artifact' | 'source'>>({});
  const [markdownTocOpen, setMarkdownTocOpen] = useState(false);
  // Markdown files default to Artifact reader mode; users can switch any tab
  // into WYSIWYG Edit mode (RichMarkdownEditor) or raw Source mode (CodeEditor).
  const [markdownEditPaths, setMarkdownEditPaths] = useState<Set<string>>(() => new Set());

  useEffect(() => {
    setMarkdownTocOpen(false);
  }, [active]);

  const file = active ? cache.get(active) : null;

  // Start loading + decoding a markdown file's images as soon as its content is
  // available, so they are already there when the Artifact view paints.
  const warmContent = file?.kind === 'text' && file.language === 'markdown' ? file.content : null;
  const warmPath = file?.path ?? null;
  useEffect(() => {
    if (warmContent && warmPath) prewarmMarkdownImages(warmContent, warmPath);
  }, [warmContent, warmPath]);

  const canPreviewMarkdown = file?.kind === 'text' && file?.language === 'markdown';
  const canPreviewHtml = file?.kind === 'text' && (file.language === 'html' || /\.(html?|htm)$/i.test(file.path));
  const htmlDefaultsToArtifact = canPreviewHtml && file?.kind === 'text' && htmlOpensAsArtifact(file.content);
  const htmlShowsArtifact = Boolean(
    canPreviewHtml && file && (htmlViewChoice[file.path] ?? (htmlDefaultsToArtifact ? 'artifact' : 'source')) === 'artifact',
  );
  const showMarkdownPreview = canPreviewMarkdown && active ? !markdownCodeModePaths?.has(active) : false;
  const markdownMode: 'artifact' | 'edit' | 'source' = !showMarkdownPreview
    ? 'source'
    : active && markdownEditPaths.has(active)
      ? 'edit'
      : 'artifact';

  const selectMarkdownMode = (mode: 'artifact' | 'edit' | 'source') => {
    if (!active) return;
    if (mode === 'source') {
      setMarkdownPreview(active, false);
      return;
    }
    setMarkdownPreview(active, true);
    setMarkdownEditPaths((prev) => {
      const next = new Set(prev);
      if (mode === 'edit') next.add(active);
      else next.delete(active);
      return next;
    });
  };

  const codeEditorProps = useMemo(
    () =>
      file
        ? {
            filePath: file.path,
            initialContent: file.content,
            language: file.language,
          }
        : undefined,
    [file?.path, file?.content, file?.language],
  );

  if (files.length === 0 || !active || !file) {
    return (
      <div className="editor-panel">
        <div className="editor-empty-placeholder">
          <div className="placeholder-icon">
            <svg width="36" height="36" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" style={{ opacity: 0.35 }}>
              <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
              <polyline points="14 2 14 8 20 8" />
              <line x1="16" y1="13" x2="8" y2="13" />
              <line x1="16" y1="17" x2="8" y2="17" />
            </svg>
          </div>
          <p className="placeholder-text">No document open</p>
          <p className="placeholder-hint">Select a file from the explorer to view or edit</p>
        </div>
      </div>
    );
  }

  return (
    <div className="editor-panel">
      <div className="editor-toolbar">
        <EditorTabs />
        <div className="editor-toolbar-actions">
          {canPreviewMarkdown && (
            <>
              {markdownMode === 'artifact' && file.kind === 'text' && (
                <button
                  type="button"
                  className="markdown-toc-toggle"
                  title="Copy artifact contents"
                  aria-label="Copy artifact contents"
                  onClick={() => {
                    void copyTextToClipboard(file.content).then(
                      () => showToast('Copied artifact to clipboard', 'success', 1800),
                      () => showToast('Could not copy the artifact', 'error', 3000),
                    );
                  }}
                >
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
                    <rect x="8" y="8" width="11" height="12" rx="2" />
                    <path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h2" />
                  </svg>
                </button>
              )}
              {showMarkdownPreview && (
                <button
                  className={`markdown-toc-toggle${markdownTocOpen ? ' active' : ''}`}
                  onClick={() => setMarkdownTocOpen((prev) => !prev)}
                  title={markdownTocOpen ? 'Hide table of contents' : 'Show table of contents'}
                  aria-label={markdownTocOpen ? 'Hide table of contents' : 'Show table of contents'}
                  aria-pressed={markdownTocOpen}
                >
                  <TableOfContentsIcon />
                </button>
              )}
              <div className="markdown-mode-group" role="tablist" aria-label="Markdown view mode">
                <button
                  type="button"
                  role="tab"
                  aria-selected={markdownMode === 'artifact'}
                  className={`markdown-mode-btn${markdownMode === 'artifact' ? ' active' : ''}`}
                  onClick={() => selectMarkdownMode('artifact')}
                  title="Read as formatted Artifact"
                >
                  <ArtifactIcon />
                  <span>Artifact</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={markdownMode === 'edit'}
                  className={`markdown-mode-btn${markdownMode === 'edit' ? ' active' : ''}`}
                  onClick={() => selectMarkdownMode('edit')}
                  title="Edit as formatted text"
                >
                  <PencilIcon />
                  <span>Edit</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={markdownMode === 'source'}
                  className={`markdown-mode-btn${markdownMode === 'source' ? ' active' : ''}`}
                  onClick={() => selectMarkdownMode('source')}
                  title="Edit raw Markdown source"
                >
                  <CodeIcon />
                  <span>Source</span>
                </button>
              </div>
            </>
          )}
          {canPreviewHtml && file && <button type="button" className="html-preview-btn"
            aria-pressed={htmlShowsArtifact}
            onClick={() => setHtmlViewChoice((c) => ({ ...c, [file.path]: htmlShowsArtifact ? 'source' : 'artifact' }))}>
            {htmlShowsArtifact ? 'Source' : 'Artifact'}
          </button>}
          {canPreviewHtml && (
            <button
              type="button"
              className="html-preview-btn"
              onClick={() => {
                void import('$lib/stores/preview').then(({ previewLocalFile }) => {
                  previewLocalFile(file.path);
                });
              }}
              title="Open preview in Preview tab"
              aria-label="Open preview in Preview tab"
            >
              <EyeIcon />
              <span>Preview</span>
            </button>
          )}
          {file.kind === 'text' && !canPreviewMarkdown && (
            <div className="editor-language-picker">
              <Dropdown
                options={LANGUAGE_LABELS.has(file.language)
                  ? LANGUAGE_OPTIONS
                  : [{ value: file.language, label: file.language }, ...LANGUAGE_OPTIONS]}
                value={file.language}
                onChange={(language) => setFileLanguage(file.path, language)}
                ariaLabel="Editor language"
              />
            </div>
          )}
        </div>
      </div>

      <div className="editor-workspace-area">
        {file.kind === 'pdf' || file.kind === 'docx' ? (
          <Suspense fallback={<p role="status">Loading document viewer...</p>}>
            <DocumentViewer key={file.path} kind={file.kind} data={file.documentData} path={file.path} />
          </Suspense>
        ) : file.kind === 'image' && file.imageSrc ? (
          <ImageViewer src={file.imageSrc} path={file.path} mimeType={file.mimeType} size={file.size} />
        ) : file.kind === 'audio' || file.kind === 'video' || isVideoPath(file.path) || isAudioPath(file.path) ? (
          // Decided by the file name too, so a media tab never lands in the text
          // editor; the viewer finds its own source when the entry has none.
          <MediaViewer
            kind={file.kind === 'audio' || file.kind === 'video' ? file.kind : isVideoPath(file.path) ? 'video' : 'audio'}
            src={file.imageSrc ?? null}
            path={file.path}
            mimeType={file.mimeType}
            size={file.size}
          />
        ) : canPreviewHtml && htmlShowsArtifact && file.kind === 'text' ? (
          <iframe title="HTML artifact" sandbox="" referrerPolicy="no-referrer"
            style={{flex:1,width:'100%',height:'100%',border:0,background:'white'}}
            srcDoc={`<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; form-action 'none'; base-uri 'none'">${file.content}`} />
        ) : file.language === 'markdown' && markdownMode === 'artifact' ? (
          <MarkdownArtifactView
            key={file.path}
            filePath={file.path}
            content={file.content}
            tocOpen={markdownTocOpen}
            onTocOpenChange={setMarkdownTocOpen}
          />
        ) : file.language === 'markdown' && markdownMode === 'edit' ? (
          <RichMarkdownEditor
            key={file.path}
            filePath={file.path}
            content={file.content}
            tocOpen={markdownTocOpen}
            onTocOpenChange={setMarkdownTocOpen}
          />
        ) : (
          codeEditorProps && (
            <CodeEditor
              key={file.path}
              {...codeEditorProps}
            />
          )
        )}
      </div>
    </div>
  );
}
