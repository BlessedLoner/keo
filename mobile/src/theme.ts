/**
 * Keo's look on the phone, the same as the desktop app and heykeo.com: black glass, white light,
 * a little chrome, Outfit. Every screen takes its colours, sizes and type from here.
 */
import { Platform } from 'react-native';

export const color = {
  bg: '#050506',
  bgSide: '#060607',
  glass: 'rgba(255,255,255,0.035)',
  glass2: 'rgba(255,255,255,0.06)',
  glass3: 'rgba(255,255,255,0.09)',
  hair: 'rgba(255,255,255,0.08)',
  hair2: 'rgba(255,255,255,0.14)',
  text: '#f4f4f6',
  text2: '#bcbfc7',
  text3: '#8f9097',
  ok: '#3ecf8e',
  warn: '#f5a524',
  bad: '#ff6b6b',
  onChrome: '#050506',
} as const;

/** The chrome gradient (top → bottom), for primary buttons and highlights. */
export const chrome = ['#ffffff', '#e8e9ec', '#b9bcc4'] as const;

export const radius = { lg: 22, md: 16, sm: 11, pill: 999 } as const;
export const space = { xs: 4, sm: 8, md: 12, lg: 16, xl: 24, xxl: 32 } as const;

/** Outfit's weights, by the name each platform knows them by. */
const outfit = (w: '400Regular' | '500Medium' | '600SemiBold' | '700Bold') => (Platform.OS === 'ios' ? `Outfit-${w.replace(/^\d+/, '')}` : `Outfit_${w}`);
export const font = {
  regular: outfit('400Regular'),
  medium: outfit('500Medium'),
  semibold: outfit('600SemiBold'),
  bold: outfit('700Bold'),
} as const;

export const type = {
  display: { fontFamily: font.semibold, fontSize: 30, letterSpacing: -1, color: color.text },
  title: { fontFamily: font.semibold, fontSize: 20, letterSpacing: -0.4, color: color.text },
  body: { fontFamily: font.regular, fontSize: 15, lineHeight: 22, color: color.text },
  small: { fontFamily: font.regular, fontSize: 13, lineHeight: 18, color: color.text2 },
  label: { fontFamily: font.medium, fontSize: 12, letterSpacing: 0.4, color: color.text3 },
} as const;
