/** Native-craft monochrome palette with restrained semantic accents. */
export const darkTheme = {
  isDark: true,
  bg: '#0B0B0D',
  card: '#141418',
  raised: '#1D1D23',
  active: 'rgba(255,255,255,0.09)',
  pressed: 'rgba(255,255,255,0.06)',
  border: 'rgba(255,255,255,0.08)',
  borderStrong: 'rgba(255,255,255,0.14)',
  text: '#F5F5F7',
  textSecondary: '#9A9AA4',
  textMuted: '#686873',
  accent: '#F5F5F7',
  onAccent: '#0B0B0D',
  success: '#30D158',
  successTint: 'rgba(48,209,88,0.14)',
  error: '#FF453A',
  errorTint: 'rgba(255,69,58,0.15)',
  warning: '#FF9F0A',
  warningTint: 'rgba(255,159,10,0.15)',
  radius: { sm: 6, md: 10, lg: 16 },
} as const;

export const lightTheme = {
  isDark: false,
  bg: '#F2F2F7',
  card: '#FFFFFF',
  raised: '#EBEBF0',
  active: 'rgba(0,0,0,0.07)',
  pressed: 'rgba(0,0,0,0.04)',
  border: 'rgba(0,0,0,0.07)',
  borderStrong: 'rgba(0,0,0,0.12)',
  text: '#111114',
  textSecondary: '#63636B',
  textMuted: '#8E8E96',
  accent: '#111114',
  onAccent: '#FFFFFF',
  success: '#1D8A3A',
  successTint: 'rgba(29,138,58,0.11)',
  error: '#D70015',
  errorTint: 'rgba(215,0,21,0.10)',
  warning: '#B25000',
  warningTint: 'rgba(178,80,0,0.11)',
  radius: { sm: 6, md: 10, lg: 16 },
} as const;

export type Theme = typeof darkTheme | typeof lightTheme;
export type ThemePreference = 'system' | 'light' | 'dark';
