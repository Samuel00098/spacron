import { useMemo, useState } from 'react';
import { Modal, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import Ionicons from '@expo/vector-icons/Ionicons';
import type { Theme } from './theme';

export type ChangedFileSummary = {
  path: string;
  kind: 'edit' | 'write' | 'delete';
  added: number;
  removed: number;
  byCommand?: boolean;
  count?: number;
};

export type ChangedFileEntry = ChangedFileSummary & {
  fullPath?: string;
  diff?: string[];
};

const MONO = Platform.OS === 'ios' ? 'Menlo' : 'monospace';

function kindBadge(kind: ChangedFileSummary['kind'], t: Theme): { label: string; color: string; tint: string } {
  if (kind === 'write') return { label: 'Added', color: t.success, tint: t.successTint };
  if (kind === 'delete') return { label: 'Deleted', color: t.error, tint: t.errorTint };
  return { label: 'Modified', color: t.textSecondary, tint: t.active };
}

function fileNameOf(path: string): string {
  const parts = path.replace(/\\/g, '/').split('/').filter(Boolean);
  return parts[parts.length - 1] || path;
}

/** Compact inline summary under a turn's reply showing which files were changed. */
export function TurnChangesStrip({
  changes,
  theme: t,
  onOpen,
}: {
  changes: ChangedFileSummary[];
  theme: Theme;
  onOpen: (focusPath?: string) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const totals = useMemo(
    () => changes.reduce((acc, file) => ({ added: acc.added + file.added, removed: acc.removed + file.removed }), { added: 0, removed: 0 }),
    [changes],
  );
  const s = useMemo(() => styles(t), [t]);
  if (!changes.length) return null;

  return (
    <View style={s.strip}>
      <View style={s.stripHead}>
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded }}
          onPress={() => setExpanded((v) => !v)}
          style={s.stripToggle}
        >
          <Ionicons name="git-compare-outline" size={15} color={t.textSecondary} />
          <Text style={s.stripTitle}>
            {changes.length === 1 ? '1 file changed' : `${changes.length} files changed`}
          </Text>
          {totals.added > 0 && <Text style={[s.stat, { color: t.success }]}>+{totals.added}</Text>}
          {totals.removed > 0 && <Text style={[s.stat, { color: t.error }]}>-{totals.removed}</Text>}
          <Ionicons name={expanded ? 'chevron-up' : 'chevron-down'} size={15} color={t.textSecondary} />
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="View changed files and diffs"
          onPress={() => onOpen(changes[0]?.path)}
          style={({ pressed }) => [s.diffBtn, pressed && { opacity: 0.7 }]}
        >
          <Text style={s.diffBtnText}>Diff</Text>
        </Pressable>
      </View>
      {expanded && (
        <View style={s.stripList}>
          {changes.map((file) => {
            const badge = kindBadge(file.kind, t);
            return (
              <Pressable
                key={file.path}
                accessibilityRole="button"
                onPress={() => onOpen(file.path)}
                style={({ pressed }) => [s.stripFileRow, pressed && { backgroundColor: t.pressed }]}
              >
                <View style={[s.kindDot, { backgroundColor: badge.color }]} />
                <Text numberOfLines={1} ellipsizeMode="middle" style={s.stripFilePath}>{file.path}</Text>
                {file.byCommand && (
                  <View style={[s.kindBadge, { backgroundColor: t.active }]}>
                    <Text style={[s.kindBadgeText, { color: t.textSecondary }]}>by command</Text>
                  </View>
                )}
                {file.count != null && <Text style={s.muted}>{file.count} files</Text>}
                {file.added > 0 && <Text style={[s.statSmall, { color: t.success }]}>+{file.added}</Text>}
                {file.removed > 0 && <Text style={[s.statSmall, { color: t.error }]}>-{file.removed}</Text>}
                <Ionicons name="chevron-forward" size={13} color={t.textMuted} />
              </Pressable>
            );
          })}
        </View>
      )}
    </View>
  );
}

/** Full sheet listing every changed file in the chat with expandable diffs and file viewer jump. */
export function ChangedFilesModal({
  visible,
  files,
  initialPath,
  theme: t,
  onClose,
  onOpenFile,
}: {
  visible: boolean;
  files: ChangedFileEntry[];
  initialPath?: string | null;
  theme: Theme;
  onClose: () => void;
  onOpenFile?: (file: ChangedFileEntry) => void;
}) {
  const [openPaths, setOpenPaths] = useState<Record<string, boolean>>({});
  const s = useMemo(() => styles(t), [t]);
  const totals = useMemo(
    () => files.reduce((acc, file) => ({ added: acc.added + file.added, removed: acc.removed + file.removed }), { added: 0, removed: 0 }),
    [files],
  );

  const isExpanded = (path: string, index: number) => {
    if (path in openPaths) return openPaths[path];
    if (initialPath) return path === initialPath;
    return index === 0;
  };

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose} supportedOrientations={['portrait', 'landscape']}>
      <SafeAreaView style={s.modalRoot} edges={['top', 'left', 'right', 'bottom']}>
        <View style={s.modalHeader}>
          <Pressable accessibilityRole="button" accessibilityLabel="Close changed files" onPress={onClose} style={s.iconBtn} hitSlop={6}>
            <Ionicons name="close" size={20} color={t.text} />
          </Pressable>
          <View style={s.modalCopy}>
            <Text style={s.modalTitle}>Changed files</Text>
            <View style={s.modalMeta}>
              <Text style={s.muted}>{files.length === 1 ? '1 file' : `${files.length} files`}</Text>
              {totals.added > 0 && <Text style={[s.stat, { color: t.success }]}>+{totals.added}</Text>}
              {totals.removed > 0 && <Text style={[s.stat, { color: t.error }]}>-{totals.removed}</Text>}
            </View>
          </View>
        </View>
        <ScrollView style={s.modalBody} contentContainerStyle={s.modalContent}>
          {files.length === 0 ? (
            <View style={s.emptyCard}>
              <Ionicons name="document-text-outline" size={24} color={t.textSecondary} />
              <Text style={s.fileName}>No file changes recorded yet</Text>
              <Text style={s.muted}>Files created, edited, or deleted by the agent in this chat appear here.</Text>
            </View>
          ) : (
            files.map((file, index) => {
              const expanded = isExpanded(file.path, index);
              const badge = kindBadge(file.kind, t);
              const hasDiff = Boolean(file.diff?.length);
              return (
                <View key={file.path} style={s.fileCard}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityState={{ expanded }}
                    onPress={() => setOpenPaths((prev) => ({ ...prev, [file.path]: !expanded }))}
                    style={({ pressed }) => [s.fileHead, pressed && { backgroundColor: t.pressed }]}
                  >
                    <View style={s.fileCopy}>
                      <View style={s.fileTitleRow}>
                        <Text numberOfLines={1} style={s.fileName}>{fileNameOf(file.path)}</Text>
                        <View style={[s.kindBadge, { backgroundColor: badge.tint }]}>
                          <Text style={[s.kindBadgeText, { color: badge.color }]}>{badge.label}</Text>
                        </View>
                        {file.byCommand && (
                          <View style={[s.kindBadge, { backgroundColor: t.active }]}>
                            <Text style={[s.kindBadgeText, { color: t.textSecondary }]}>By command</Text>
                          </View>
                        )}
                      </View>
                      <Text numberOfLines={1} ellipsizeMode="middle" style={s.filePath}>
                        {file.count != null ? `${file.path} · ${file.count} files` : file.path}
                      </Text>
                    </View>
                    <View style={s.fileRight}>
                      {file.added > 0 && <Text style={[s.statSmall, { color: t.success }]}>+{file.added}</Text>}
                      {file.removed > 0 && <Text style={[s.statSmall, { color: t.error }]}>-{file.removed}</Text>}
                      <Ionicons name={expanded ? 'chevron-up' : 'chevron-down'} size={16} color={t.textSecondary} />
                    </View>
                  </Pressable>
                  {expanded && (
                    <View style={s.diffWrap}>
                      {onOpenFile && file.kind !== 'delete' && (
                        <View style={s.diffToolbar}>
                          <Pressable
                            accessibilityRole="button"
                            accessibilityLabel={`Open ${file.path}`}
                            onPress={() => onOpenFile(file)}
                            style={({ pressed }) => [s.openBtn, pressed && { opacity: 0.72 }]}
                          >
                            <Ionicons name="document-text-outline" size={14} color={t.text} />
                            <Text style={s.openBtnText}>Open file</Text>
                          </Pressable>
                        </View>
                      )}
                      {hasDiff ? (
                        <ScrollView horizontal showsHorizontalScrollIndicator style={s.diffScroll}>
                          <View style={s.diffLines}>
                            {file.diff!.map((line, lineIndex) => {
                              const isGap = line === '⋯';
                              const isAdd = !isGap && line.startsWith('+');
                              const isDel = !isGap && line.startsWith('-');
                              return (
                                <View
                                  key={lineIndex}
                                  style={[
                                    s.diffLine,
                                    isAdd && { backgroundColor: t.successTint },
                                    isDel && { backgroundColor: t.errorTint },
                                    isGap && { backgroundColor: t.raised },
                                  ]}
                                >
                                  <Text
                                    selectable
                                    style={[
                                      s.diffLineText,
                                      isAdd && { color: t.success },
                                      isDel && { color: t.error },
                                      isGap && { color: t.textMuted },
                                    ]}
                                  >
                                    {line}
                                  </Text>
                                </View>
                              );
                            })}
                          </View>
                        </ScrollView>
                      ) : (
                        <Text style={[s.muted, { padding: 12 }]}>
                          {file.kind === 'delete' ? 'File was deleted.' : 'Line diff preview unavailable for this edit.'}
                        </Text>
                      )}
                    </View>
                  )}
                </View>
              );
            })
          )}
        </ScrollView>
      </SafeAreaView>
    </Modal>
  );
}

const styles = (t: Theme) => StyleSheet.create({
  strip: { marginTop: 8, backgroundColor: t.card, borderRadius: 14, borderWidth: 1, borderColor: t.border, overflow: 'hidden' },
  stripHead: { flexDirection: 'row', alignItems: 'center', paddingLeft: 12, paddingRight: 8, minHeight: 40, gap: 6 },
  stripToggle: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 6, paddingVertical: 9, minWidth: 0 },
  stripTitle: { color: t.text, fontSize: 13, fontWeight: '600', flexShrink: 1 },
  stat: { fontSize: 12.5, fontWeight: '700', fontFamily: MONO },
  statSmall: { fontSize: 11.5, fontWeight: '700', fontFamily: MONO },
  diffBtn: { paddingHorizontal: 10, paddingVertical: 5, borderRadius: 999, backgroundColor: t.raised, borderWidth: 1, borderColor: t.borderStrong },
  diffBtnText: { color: t.text, fontSize: 12, fontWeight: '600' },
  stripList: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: t.border },
  stripFileRow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12, paddingVertical: 9, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: t.border },
  kindDot: { width: 6, height: 6, borderRadius: 3, flexShrink: 0 },
  stripFilePath: { flex: 1, minWidth: 0, color: t.textSecondary, fontSize: 12.5, fontFamily: MONO },
  modalRoot: { flex: 1, backgroundColor: t.bg },
  modalHeader: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 14, paddingVertical: 10, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: t.border },
  iconBtn: { width: 36, height: 36, borderRadius: 18, backgroundColor: t.card, borderWidth: 1, borderColor: t.border, alignItems: 'center', justifyContent: 'center' },
  modalCopy: { flex: 1, minWidth: 0, gap: 2 },
  modalTitle: { color: t.text, fontSize: 18, fontWeight: '700', letterSpacing: -0.3 },
  modalMeta: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  muted: { color: t.textSecondary, fontSize: 13, lineHeight: 18 },
  modalBody: { flex: 1 },
  modalContent: { padding: 14, gap: 10, paddingBottom: 32, width: '100%', maxWidth: 860, alignSelf: 'center' },
  emptyCard: { backgroundColor: t.card, borderRadius: 16, borderWidth: 1, borderColor: t.border, padding: 20, gap: 8, alignItems: 'flex-start' },
  fileCard: { backgroundColor: t.card, borderRadius: 16, borderWidth: 1, borderColor: t.border, overflow: 'hidden' },
  fileHead: { flexDirection: 'row', alignItems: 'center', gap: 10, padding: 12 },
  fileCopy: { flex: 1, minWidth: 0, gap: 3 },
  fileTitleRow: { flexDirection: 'row', alignItems: 'center', gap: 7 },
  fileName: { color: t.text, fontSize: 14.5, fontWeight: '600', flexShrink: 1 },
  filePath: { color: t.textSecondary, fontSize: 12, fontFamily: MONO },
  fileRight: { flexDirection: 'row', alignItems: 'center', gap: 6, flexShrink: 0 },
  kindBadge: { paddingHorizontal: 7, paddingVertical: 2, borderRadius: 999 },
  kindBadgeText: { fontSize: 11, fontWeight: '600' },
  diffWrap: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: t.border },
  diffToolbar: { flexDirection: 'row', justifyContent: 'flex-end', paddingHorizontal: 10, paddingVertical: 7, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: t.border },
  openBtn: { flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 10, paddingVertical: 5, borderRadius: 999, backgroundColor: t.raised, borderWidth: 1, borderColor: t.borderStrong },
  openBtnText: { color: t.text, fontSize: 12, fontWeight: '600' },
  diffScroll: { maxHeight: 360 },
  diffLines: { minWidth: '100%', paddingVertical: 4 },
  diffLine: { paddingHorizontal: 10, paddingVertical: 2 },
  diffLineText: { color: t.text, fontSize: 12, lineHeight: 17, fontFamily: MONO },
});
