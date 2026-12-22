import { createContext, useContext, useEffect, useState } from 'react';
import { Image, Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import Ionicons from '@expo/vector-icons/Ionicons';
import assets from './brand-assets.generated.json';
import { getAgentAsset } from './agentBrand';
import type { Theme } from './theme';

export type IconKind = 'project' | 'bot';
export type IconTarget = { kind: IconKind; id: string; name: string; icon?: string };
export type LoadIcon = (kind: IconKind, id: string) => Promise<string | null>;
const projects = new Map(assets.projects.map((icon) => [icon.id, icon]));
const bots = new Map(assets.bots.map((icon) => [icon.id, icon]));

function projectIcon(icon?: string) {
  return !icon || icon === '📁' ? 'icon:folder' : icon;
}

export type DesktopIcons = Record<string, {uri:string; tint:boolean}>;
export const DesktopIconContext = createContext<DesktopIcons>({});

export function AgentMark({ brand, name, size, color, fallback = false }: {
  brand?: string | null;
  name?: string | null;
  size: number;
  color: string;
  fallback?: boolean;
}) {
  const icons = useContext(DesktopIconContext);
  const asset = (brand && Object.prototype.hasOwnProperty.call(icons,brand) ? icons[brand] : undefined)
    ?? getAgentAsset(brand, name);
  if (asset) {
    return <Image source={{ uri: asset.uri }} resizeMode="contain"
      style={{ width: size, height: size, tintColor: asset.tint ? color : undefined }} />;
  }
  if (!fallback) return null;
  const letter = ((name ?? brand ?? '?').trim()[0] || '?').toUpperCase();
  return (
    <Text style={{ color, fontSize: Math.max(12, Math.round(size * 0.72)), fontWeight: '700', includeFontPadding: false }}>
      {letter}
    </Text>
  );
}

export function IconMark({ kind, id, icon, color, size = 24, load }: {
  kind: IconKind; id?: string; icon?: string; color: string; size?: number; load?: LoadIcon;
}) {
  const [remote, setRemote] = useState<{ id: string; uri: string } | null>(null);
  const [failedUri, setFailedUri] = useState<string | null>(null);
  useEffect(() => {
    if (icon !== 'custom' || !id || !load) return;
    let active = true;
    void load(kind, id).then((uri) => { if (active && uri) setRemote({ id, uri }); }).catch(() => {});
    return () => { active = false; };
  }, [icon, id, kind, load]);
  const customUri = icon === 'custom' && remote?.id === id && remote?.uri !== failedUri ? remote?.uri : undefined;
  const asset = kind === 'project' ? projects.get(projectIcon(icon)) : bots.get(icon ?? '') ?? bots.get('robot');
  const uri = customUri ?? asset?.uri;
  if (uri) {
    return <Image source={{ uri }} resizeMode="contain" onError={customUri ? () => setFailedUri(customUri) : undefined}
      style={{ width: size, height: size, tintColor: kind === 'project' && !customUri ? color : undefined }} />;
  }
  if (icon && /\p{Extended_Pictographic}/u.test(icon) && Array.from(icon).length <= 8) {
    return <Text style={{ fontSize: size - 3 }}>{icon}</Text>;
  }
  return <Ionicons name="folder-outline" size={size} color={color} />;
}

export function IconPicker({ target, theme, onClose, onSave }: {
  target: IconTarget; theme: Theme; onClose: () => void; onSave: (icon: string) => Promise<void>;
}) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(false);
  const selected = target.kind === 'project' ? projectIcon(target.icon) : target.icon ?? 'robot';
  const choices = target.kind === 'bot' ? assets.bots : [
    ...assets.projects,
    ...assets.emojis.map((emoji) => ({ id: emoji, label: emoji })),
  ];
  return (
    <Modal visible animationType="slide" onRequestClose={() => { if (!saving) onClose(); }} supportedOrientations={['portrait', 'landscape']}>
      <SafeAreaView style={[styles.screen, { backgroundColor: theme.bg }]}>
        <View style={styles.container}>
        <View style={styles.header}>
          <View style={styles.copy}>
            <Text style={[styles.title, { color: theme.text }]}>{target.kind === 'bot' ? 'Bot avatar' : 'Project icon'}</Text>
            <Text numberOfLines={1} style={{ color: theme.textSecondary }}>{target.name}</Text>
          </View>
          <Pressable accessibilityRole="button" accessibilityLabel="Close icon picker" disabled={saving}
            onPress={onClose} style={styles.close}><Ionicons name="close" size={24} color={theme.text} /></Pressable>
        </View>
        {error && <Text accessibilityRole="alert" style={[styles.error, { color: theme.error }]}>
          Could not save. Check that the desktop is connected and up to date.
        </Text>}
        <ScrollView contentContainerStyle={styles.choices}>
          {choices.map(({ id, label }) => (
            <Pressable key={id} accessibilityRole="button" accessibilityLabel={label}
              accessibilityState={{ selected: id === selected, disabled: saving }} disabled={saving}
              style={[styles.choice, { backgroundColor: theme.card, borderColor: id === selected ? theme.text : theme.border }]}
              onPress={async () => {
                setSaving(true);
                setError(false);
                try { await onSave(id); } catch { setError(true); } finally { setSaving(false); }
              }}>
              <IconMark kind={target.kind} icon={id} size={30} color={theme.text} />
            </Pressable>
          ))}
        </ScrollView>
        </View>
      </SafeAreaView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  container: { flex: 1, width: '100%', maxWidth: 760, alignSelf: 'center' },
  header: { flexDirection: 'row', alignItems: 'center', padding: 18, gap: 12 },
  copy: { flex: 1, gap: 4 },
  title: { fontSize: 24, fontWeight: '700' },
  close: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  error: { marginHorizontal: 18, marginBottom: 12 },
  choices: { flexDirection: 'row', flexWrap: 'wrap', paddingHorizontal: 18, paddingBottom: 24, gap: 10 },
  choice: { width: 54, height: 54, borderRadius: 14, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
});
