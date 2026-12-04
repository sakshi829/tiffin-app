// App colour tokens (light + dark). Kept here, free of React Native, so a unit
// test can check every pairing the screens use against WCAG 2.2 contrast:
// 4.5:1 for text, 3:1 for the outline that identifies a control (colors.test.ts).

// Teal brand palette (owner's brand, 5 Dec 2026: decision T134; replaces Ocean T126). From the owner's list:
// dark teal #075B55, teal #148C70, mint #DDF5E9 / #EAF7F0, cream #FFF9EF, orange #F28C28, text #183B37,
// borders #E5EEE8. Two changes for readability: secondary text #71817B -> #5B6C66 (4.1:1 -> 5.5:1 on white),
// and orange is never text (2.5:1): it is `accent` for decoration, badges use `accentSoftOrange` + dark text.
// accentSoft / onAccentSoft = the tinted highlight (balance card, countdown pill). chartBar is checked on the card colour.
export const lightColors = {
  bg: '#F6FAF7', card: '#FFFFFF', text: '#183B37', muted: '#5B6C66', border: '#E5EEE8',
  inputBorder: '#7C8D86',   // outline of text fields: must reach 3:1 on card and bg
  primary: '#075B55', onPrimary: '#FFFFFF', danger: '#B3261E', onDanger: '#FFFFFF',
  success: '#1E7A4C', warning: '#9A5300', chip: '#EAF7F0', chipActive: '#075B55', onChipActive: '#FFFFFF',
  veg: '#1E7A4C', nonVeg: '#B3261E', overlay: 'rgba(0,0,0,0.45)',
  chartBar: '#148C70',
  accentSoft: '#DDF5E9', onAccentSoft: '#075B55',
  // brand extras: secondary teal, warm cream panels, orange accent (decoration only) and its soft badge colour
  secondary: '#148C70', cream: '#FFF9EF', accent: '#F28C28', accentSoftOrange: '#FDECD9',
};

export type Colors = typeof lightColors;

export const darkColors: Colors = {
  bg: '#0C1716', card: '#13221F', text: '#E6F2EE', muted: '#9DB2AB', border: '#22403B',
  inputBorder: '#5F8078',
  primary: '#62CDB4', onPrimary: '#062B27', danger: '#F2B8B5', onDanger: '#3A0B08',
  success: '#81C995', warning: '#F2C46B', chip: '#1A302C', chipActive: '#62CDB4', onChipActive: '#062B27',
  veg: '#81C995', nonVeg: '#F2B8B5', overlay: 'rgba(0,0,0,0.6)',
  chartBar: '#3FA98F',
  accentSoft: '#173A34', onAccentSoft: '#BFEBDD',
  secondary: '#3FA98F', cream: '#1E2B27', accent: '#F5A35A', accentSoftOrange: '#3A2A18',
};

/** WCAG 2.x contrast ratio between two #RRGGBB colours (1 to 21). */
export function contrastRatio(a: string, b: string): number {
  const lum = (hex: string) => {
    if (!/^#[0-9a-fA-F]{6}$/.test(hex)) throw new Error(`not #RRGGBB: ${hex}`);
    const [r, g, bl] = [1, 3, 5]
      .map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
      .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * bl!;
  };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

/** Blend two #RRGGBB colours (t = 0 gives a, t = 1 gives b), in sRGB. */
export function mixHex(a: string, b: string, t: number): string {
  const p = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  const [x, y] = [p(a), p(b)];
  const k = Math.min(1, Math.max(0, t));
  return '#' + x.map((v, i) => Math.round(v + (y[i]! - v) * k).toString(16).padStart(2, '0')).join('').toUpperCase();
}

export const HEAT_STEPS = 5;

/**
 * Heatmap cell colours: one hue, light (few) to dark (many), in HEAT_STEPS steps,
 * from the chip colour to the chart colour. With the text colour that reads best
 * on each (tested: at least 4.5:1).
 */
export function heatColors(p: Colors): { bg: string; fg: string }[] {
  return Array.from({ length: HEAT_STEPS }, (_, i) => {
    const bg = mixHex(p.chip, p.chartBar, i / (HEAT_STEPS - 1));
    // best of the theme text colours and pure black/white (mid tones need one of the extremes)
    const fg = [p.text, p.onPrimary, '#000000', '#FFFFFF'].reduce((best, c) => (contrastRatio(c, bg) > contrastRatio(best, bg) ? c : best));
    return { bg, fg };
  });
}
