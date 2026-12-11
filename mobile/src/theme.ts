/** Mirrors the desktop app's dark theme (src/styles/global.css). */
export const darkTheme = {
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

export const lightTheme = {
  ...darkTheme,
  bg: '#f8f8fa',
  card: '#ffffff',
  raised: '#e3e4e9',
  active: '#e3e5eb',
  border: '#dedfe5',
  text: '#17171b',
  textSecondary: '#52525b',
  textMuted: '#62626c',
  accent: '#232328',
  onAccent: '#ffffff',
  success: '#087d3b',
  error: '#b42335',
  warning: '#915900',
} as const;

export type Theme = typeof darkTheme | typeof lightTheme;
export type ThemePreference = 'system' | 'light' | 'dark';
