/**
 * FourScan brand palette (proposal, Phase 1).
 *  Ink    #14161C  — primary surface for brand moments (icon, splash)
 *  Ember  #E4572E  — primary action / accent (the four corner brackets)
 *  Paper  #FFFFFF  — the scanned page
 */
import '@/global.css';

import { Platform } from 'react-native';

export const Brand = {
  ink: '#14161C',
  ember: '#E4572E',
  emberPressed: '#C2410C',
  paper: '#FFFFFF',
  success: '#15803D',
  info: '#2563EB',
  warning: '#B45309',
  danger: '#B91C1C',
} as const;

export const Colors = {
  light: {
    text: '#14161C',
    background: '#FFFFFF',
    backgroundElement: '#F3F4F6',
    backgroundSelected: '#E4E7EC',
    textSecondary: '#5B6472',
    border: '#E4E7EC',
    tint: Brand.ember,
  },
  dark: {
    text: '#F4F5F7',
    background: '#0F1115',
    backgroundElement: '#1B1E25',
    backgroundSelected: '#262A33',
    textSecondary: '#A3ABB8',
    border: '#2A2E37',
    tint: Brand.ember,
  },
} as const;

export type ThemeColor = keyof typeof Colors.light & keyof typeof Colors.dark;

export const Fonts = Platform.select({
  ios: { sans: 'system-ui', serif: 'ui-serif', rounded: 'ui-rounded', mono: 'ui-monospace' },
  default: { sans: 'normal', serif: 'serif', rounded: 'normal', mono: 'monospace' },
  web: {
    sans: 'var(--font-display)',
    serif: 'var(--font-serif)',
    rounded: 'var(--font-rounded)',
    mono: 'var(--font-mono)',
  },
});

export const Spacing = {
  half: 2,
  one: 4,
  two: 8,
  three: 16,
  four: 24,
  five: 32,
  six: 64,
} as const;

export const Radius = { sm: 8, md: 12, lg: 20, pill: 999 } as const;

export const BottomTabInset = Platform.select({ ios: 50, android: 80 }) ?? 0;
export const MaxContentWidth = 960;
