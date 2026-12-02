import { contrastInkForHex, DEFAULT_THEME_ACCENT, normalizeHexColor } from '@wedding/shared';

/**
 * Inline CSS variables that apply the couple's wedding theme accent to the guest upload view.
 * Returns an empty object for the brand default so `style.css` tokens render unchanged.
 */
export function weddingThemeVars(accent: string | null | undefined): Record<string, string> {
  const normalized = normalizeHexColor(accent, DEFAULT_THEME_ACCENT);
  if (normalized === DEFAULT_THEME_ACCENT) return {};
  return {
    '--color-accent': normalized,
    '--color-accent-hover': `color-mix(in srgb, ${normalized} 82%, #000000)`,
    '--color-accent-ink': contrastInkForHex(normalized),
    '--color-surface-soft': `color-mix(in srgb, ${normalized} 10%, #faf7f2)`,
  };
}

/**
 * Inline CSS variables for subtle wedding accents on the dark venue display stage.
 */
export function displayThemeVars(accent: string | null | undefined): Record<string, string> {
  const normalized = normalizeHexColor(accent, DEFAULT_THEME_ACCENT);
  return {
    '--display-accent': normalized,
    '--display-accent-soft': `color-mix(in srgb, ${normalized} 28%, #ffffff)`,
    '--display-accent-glow': `color-mix(in srgb, ${normalized} 24%, #0b0d12)`,
  };
}
