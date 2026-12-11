/** Mirrors the desktop app's dark theme (src/styles/global.css). */
export const theme = {
  bg: '#000000',
  card: '#141416',
  raised: '#1e1e22',
  active: 'rgba(255,255,255,0.09)',
  border: 'rgba(255,255,255,0.07)',
  text: '#ffffff',
  textSecondary: '#a1a1aa',
  textMuted: '#71717a',
  accent: '#ffffff',
  onAccent: '#000000',
  success: '#2ee06d',
  error: '#ff6b6b',
  warning: '#f5b84a',
  radius: { sm: 4, md: 8, lg: 12 },
} as const;
