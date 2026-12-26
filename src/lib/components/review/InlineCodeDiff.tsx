import { useEffect, useMemo, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { tokenizeDiffLine } from './diffTokenize';
import './InlineCodeDiff.css';

interface DiffLine {
  type: 'header' | 'hunk-header' | 'addition' | 'deletion' | 'normal';
  text: string;
  marker: string;
  oldLineNum: number | null;
  newLineNum: number | null;
}

interface SplitRow {
  type: 'hunk-header' | 'split-line';
  hunkText?: string;
  left?: { type: 'deletion' | 'normal' | 'empty'; lineNum: number | null; text: string };
  right?: { type: 'addition' | 'normal' | 'empty'; lineNum: number | null; text: string };
}

function parseDiff(diffText: string): DiffLine[] {
  if (!diffText) return [];
  const lines = diffText.split(/\r?\n/);
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();

  let oldLineNum = 1;
  let newLineNum = 1;
  const parsed: DiffLine[] = [];

  for (const line of lines) {
    if (
      line.startsWith('diff --git') ||
      line.startsWith('index ') ||
      line.startsWith('similarity index') ||
      line.startsWith('rename ') ||
      line.startsWith('copy ') ||
      line.startsWith('--- ') ||
      line.startsWith('+++ ')
    ) {
      parsed.push({ type: 'header', text: line, marker: ' ', oldLineNum: null, newLineNum: null });
      continue;
    }
    if (line.startsWith('@@')) {
      const m = line.match(/^@@\s+-(\d+)(?:,\d+)?\s+\+(\d+)(?:,\d+)?\s+@@/);
      if (m) {
        oldLineNum = parseInt(m[1], 10);
        newLineNum = parseInt(m[2], 10);
      }
      parsed.push({ type: 'hunk-header', text: line, marker: ' ', oldLineNum: null, newLineNum: null });
      continue;
    }
    if (line.startsWith('+')) {
      parsed.push({ type: 'addition', text: line.substring(1), marker: '+', oldLineNum: null, newLineNum: newLineNum++ });
      continue;
    }
    if (line.startsWith('-')) {
      parsed.push({ type: 'deletion', text: line.substring(1), marker: '-', oldLineNum: oldLineNum++, newLineNum: null });
      continue;
    }
    const text = line.startsWith(' ') ? line.substring(1) : line;
    parsed.push({ type: 'normal', text, marker: ' ', oldLineNum: oldLineNum++, newLineNum: newLineNum++ });
  }
  return parsed;
}

function makeSplitRows(lines: DiffLine[]): SplitRow[] {
  const rows: SplitRow[] = [];
  let pendingDels: DiffLine[] = [];
  let pendingAdds: DiffLine[] = [];

  const flush = () => {
    const maxLen = Math.max(pendingDels.length, pendingAdds.length);
    for (let i = 0; i < maxLen; i++) {
      const del = pendingDels[i];
      const add = pendingAdds[i];
      rows.push({
        type: 'split-line',
        left: del ? { type: 'deletion', lineNum: del.oldLineNum, text: del.text } : { type: 'empty', lineNum: null, text: '' },
        right: add ? { type: 'addition', lineNum: add.newLineNum, text: add.text } : { type: 'empty', lineNum: null, text: '' },
      });
    }
    pendingDels = [];
    pendingAdds = [];
  };

  for (const line of lines) {
    if (line.type === 'header') continue;
    if (line.type === 'hunk-header') {
      flush();
      rows.push({ type: 'hunk-header', hunkText: line.text });
      continue;
    }
    if (line.type === 'deletion') pendingDels.push(line);
    else if (line.type === 'addition') pendingAdds.push(line);
    else if (line.type === 'normal') {
      flush();
      rows.push({
        type: 'split-line',
        left: { type: 'normal', lineNum: line.oldLineNum, text: line.text },
        right: { type: 'normal', lineNum: line.newLineNum, text: line.text },
      });
    }
  }
  flush();
  return rows;
}

export default function InlineCodeDiff({
  projectId,
  repoPath,
  filePath,
  mode,
  wrapLines,
  refreshKey = 0,
}: {
  projectId: string;
  repoPath?: string | null;
  filePath: string;
  mode: 'inline' | 'split';
  wrapLines: boolean;
  refreshKey?: number;
}) {
  const [diffText, setDiffText] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    invoke<string>(
      'workspace_git_diff',
      repoPath ? { projectId, filePath, repoPath } : { projectId, filePath },
    )
      .then((res) => {
        if (!cancelled) setDiffText(res ?? '');
      })
      .catch((err) => {
        if (!cancelled) setError(String(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [projectId, repoPath, filePath, refreshKey]);

  const parsed = useMemo(() => (diffText ? parseDiff(diffText) : []), [diffText]);
  const splitRows = useMemo(() => (mode === 'split' ? makeSplitRows(parsed) : []), [mode, parsed]);

  if (loading) {
    return <div className="icd-state">Loading diff…</div>;
  }
  if (error) {
    return <div className="icd-state icd-error">{error}</div>;
  }
  if (!diffText || parsed.every((line) => line.type === 'header')) {
    return <div className="icd-state">No textual diff available.</div>;
  }

  return (
    <div className="inline-code-diff">
      {mode === 'split' ? (
        <table className={`icd-table icd-split${wrapLines ? ' wrap' : ''}`}>
          <colgroup>
            <col className="icd-col-ln" />
            <col className="icd-col-code" />
            <col className="icd-col-ln" />
            <col className="icd-col-code" />
          </colgroup>
          <tbody>
            {splitRows.map((row, idx) => {
              if (row.type === 'hunk-header') {
                return (
                  <tr key={`hunk-${idx}`} className="icd-hunk-tr">
                    <td colSpan={4} className="icd-hunk-cell">{row.hunkText}</td>
                  </tr>
                );
              }
              const left = row.left!;
              const right = row.right!;
              return (
                <tr key={idx} className="icd-tr">
                  <td className={`icd-ln icd-${left.type}-ln`}>{left.lineNum ?? ''}</td>
                  <td className={`icd-code icd-${left.type}-code`}>
                    {left.type !== 'empty' && tokenizeDiffLine(left.text, filePath).map((t, ti) =>
                      t.type === 'text' ? t.text : <span key={ti} style={{ color: `var(--syntax-${t.type}, inherit)` }}>{t.text}</span>,
                    )}
                  </td>
                  <td className={`icd-ln icd-${right.type}-ln`}>{right.lineNum ?? ''}</td>
                  <td className={`icd-code icd-${right.type}-code`}>
                    {right.type !== 'empty' && tokenizeDiffLine(right.text, filePath).map((t, ti) =>
                      t.type === 'text' ? t.text : <span key={ti} style={{ color: `var(--syntax-${t.type}, inherit)` }}>{t.text}</span>,
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      ) : (
        <table className={`icd-table icd-inline${wrapLines ? ' wrap' : ''}`}>
          <colgroup>
            <col className="icd-col-ln" />
            <col className="icd-col-ln" />
            <col className="icd-col-marker" />
            <col />
          </colgroup>
          <tbody>
            {parsed.map((line, idx) => {
              if (line.type === 'header') return null;
              if (line.type === 'hunk-header') {
                return (
                  <tr key={`hunk-${idx}`} className="icd-hunk-tr">
                    <td colSpan={4} className="icd-hunk-cell">{line.text}</td>
                  </tr>
                );
              }
              return (
                <tr key={idx} className={`icd-tr icd-row-${line.type}`}>
                  <td className="icd-ln">{line.oldLineNum ?? ''}</td>
                  <td className="icd-ln">{line.newLineNum ?? ''}</td>
                  <td className={`icd-marker icd-marker-${line.type}`}>{line.marker !== ' ' ? line.marker : ''}</td>
                  <td className="icd-code">
                    {tokenizeDiffLine(line.text, filePath).map((t, ti) =>
                      t.type === 'text' ? t.text : <span key={ti} style={{ color: `var(--syntax-${t.type}, inherit)` }}>{t.text}</span>,
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </div>
  );
}
