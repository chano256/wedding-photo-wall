import { DEFAULT_THEME_ACCENT } from '@wedding/shared';
import { describe, expect, it } from 'vitest';
import { displayThemeVars, weddingThemeVars } from '../src/lib/theme';

describe('weddingThemeVars', () => {
  it('returns an empty style map for the default brand accent', () => {
    expect(weddingThemeVars(DEFAULT_THEME_ACCENT)).toEqual({});
    expect(weddingThemeVars(undefined)).toEqual({});
    expect(weddingThemeVars('invalid')).toEqual({});
  });

  it('returns accent CSS variables with contrast-safe button ink for custom colors', () => {
    expect(weddingThemeVars('#7A263A')).toMatchObject({
      '--color-accent': '#7a263a',
      '--color-accent-ink': '#ffffff',
    });
    expect(weddingThemeVars('#f6e27f')).toMatchObject({
      '--color-accent': '#f6e27f',
      '--color-accent-ink': '#1c1917',
    });
  });
});

describe('displayThemeVars', () => {
  it('provides subtle display accent CSS variables with fallback to default', () => {
    expect(displayThemeVars('#243B6B')).toMatchObject({
      '--display-accent': '#243b6b',
    });
    expect(displayThemeVars('bad')).toMatchObject({
      '--display-accent': DEFAULT_THEME_ACCENT,
    });
  });
});
