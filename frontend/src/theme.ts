/**
 * Parchi theme: navy blue and yellow, taken from the team's idea-submission
 * slides (chosen 5 Dec): navy #1C2541 headings and cards, yellow #F2A541
 * highlights on navy, burnt-orange accent text, light blue-gray surfaces.
 * Laid out in the style of the gluestack.io screen patterns (Sign in, Sign up,
 * Chat conversation, Order success): light background, white cards with
 * hairline borders, 16 dp field corners, 20–22 dp bubble and card corners,
 * tight bold headings.
 *
 * Navy is the main accent (buttons, my bubbles, logo tile) with white text on
 * it (15:1). Yellow is the highlight: the mic, and icons on navy. Text on
 * yellow is navy (7.8:1); yellow is never used for text on white (too faint).
 * "Success" (saved, sent) stays green so it never looks like a button.
 *
 * Some token names (`marigold`, `marigoldDeep`) are kept from the first design
 * so every screen picks up the theme; read them as "accent" and "accent text".
 * Screens never hard-code colours (SPEC §3, §14).
 */
import type { TextStyle } from 'react-native';

export const ACCENT = '#1C2541';
/** Text and icons on an accent fill. */
export const ON_ACCENT = '#FFFFFF';
/** The yellow highlight: mic, icons on navy. */
export const HIGHLIGHT = '#F2A541';
/** Text and icons on a yellow fill. */
export const ON_HIGHLIGHT = '#1C2541';

/** `hex` at `alpha` opacity, as rgba(). Same helper as the gluestack patterns. */
export function tint(hex: string, alpha: number) {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}

export const colors = {
  paper: '#F5F6FA', // screen background (light blue-gray)
  card: '#FFFFFF', // cards, fields, sheets
  ink: '#1C2541', // navy: main text, the listening mic
  inkSoft: '#454B5E', // secondary text
  inkMuted: '#6B7080', // hints, timestamps, field labels
  faint: '#9CA1B0', // placeholders
  marigold: ACCENT, // the accent: main buttons, my bubbles, logo tile
  onAccent: ON_ACCENT, // text and icons on the accent
  accentLight: '#3D63C9', // brighter blue, for background glows
  highlight: HIGHLIGHT, // yellow: the mic, icons on navy
  onHighlight: ON_HIGHLIGHT,
  highlightLight: '#F7C77A', // light end of the mic gradient
  highlightDark: '#E08A1E', // dark end of the mic gradient
  marigoldDeep: '#9A4B0B', // burnt orange: accent text on light backgrounds
  wash: '#FCEBD3', // soft yellow fill (badges, icon tiles, selected rows)
  rule: '#D9DDE7', // borders, dividers
  hairline: 'rgba(28,37,65,0.08)', // card borders
  bubble: '#E9ECF3', // Parchi's bubbles
  success: '#15803D', // saved, sent, paid
  successText: '#166534', // success text on the green wash
  successWash: '#DCFCE7',
  online: '#22C55E', // the "connected" dot
  danger: '#DC2626', // errors, stock-out
  warningBg: '#FEF3C7', // low-stock alert background
} as const;

export const type = {
  display: { fontSize: 34, fontWeight: '700', letterSpacing: -1 },
  title: { fontSize: 27, fontWeight: '700', letterSpacing: -0.7 },
  heading: { fontSize: 20, fontWeight: '600', letterSpacing: -0.3 },
  body: { fontSize: 16, fontWeight: '400', lineHeight: 22 },
  label: { fontSize: 16, fontWeight: '600', letterSpacing: -0.2 },
  caption: { fontSize: 14, fontWeight: '400' },
} as const satisfies Record<string, TextStyle>;

/** Dimmed backdrop behind sheets and modals. */
export const overlay = 'rgba(28, 37, 65, 0.45)';

/** Spread onto any Text that shows amounts or counts, so columns line up. */
export const tabularNums: TextStyle = { fontVariant: ['tabular-nums'] };

export const space = { xs: 4, sm: 8, md: 12, lg: 16, xl: 24, xxl: 32 } as const;
export const radius = {
  field: 16,
  bubble: 20,
  card: 22,
  sheet: 28,
  pill: 30,
} as const;
export const touch = {
  min: 56,
  button: 58,
  micFloating: 72,
  micHome: 112,
} as const;

/** Screen side padding. */
export const screenPadding = 24;

/** Spring used for press feedback (from the gluestack Sign in pattern). */
export const SPRING = { damping: 16, stiffness: 200, mass: 0.7 } as const;

/** Soft shadow for raised accent surfaces. */
export const accentShadow = {
  shadowColor: ACCENT,
  shadowOpacity: 0.25,
  shadowRadius: 18,
  shadowOffset: { width: 0, height: 8 },
  elevation: 6,
} as const;

/** Warm shadow for the yellow mic. */
export const highlightShadow = {
  ...accentShadow,
  shadowColor: HIGHLIGHT,
  shadowOpacity: 0.45,
} as const;

/**
 * Font families. `undefined` = system font until the Noto fonts are bundled
 * (SPEC §16 "Could").
 */
export const fonts: { text?: string; accent?: string } = {
  text: undefined,
  accent: undefined,
};
