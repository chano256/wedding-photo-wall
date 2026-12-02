import type { DisplayItem } from '@wedding/shared';

export const COLLAGE_EVERY_N = 20;
export const COLLAGE_MIN_PHOTOS = 6;
export const COLLAGE_MAX_PHOTOS = 8;
export const COLLAGE_DURATION_MS = 10_000;

export interface CollageCard {
  item: DisplayItem;
  rotateDeg: number;
  offsetY: number;
  delayMs: number;
}

export interface CollageSlide {
  cards: CollageCard[];
  totalMoments: number;
}

const CARD_ROTATIONS = [-4.5, 3.2, -2.1, 4.1, -3.4, 2.6, -1.8, 3.8] as const;
const CARD_OFFSETS_Y = [-6, 8, -4, 10, 6, -8, 4, -6] as const;

/**
 * Select distinct cached photos for a periodic Polaroid stack slide, preferring guest photos
 * before topping up with featured photos. Returns [] when fewer than COLLAGE_MIN_PHOTOS exist.
 */
export function pickCollagePhotos(
  items: readonly DisplayItem[],
  maxPhotos: number = COLLAGE_MAX_PHOTOS,
  rotationSeed: number = 0,
): DisplayItem[] {
  const cap = Math.max(COLLAGE_MIN_PHOTOS, Math.min(maxPhotos, COLLAGE_MAX_PHOTOS));
  const seenIds = new Set<string>();
  const guestPhotos: DisplayItem[] = [];
  const featuredPhotos: DisplayItem[] = [];

  for (const item of items) {
    if (item.kind !== 'photo' || seenIds.has(item.id)) continue;
    seenIds.add(item.id);
    if (item.featured) featuredPhotos.push(item);
    else guestPhotos.push(item);
  }

  const ordered = [...guestPhotos, ...featuredPhotos];
  if (ordered.length < COLLAGE_MIN_PHOTOS) return [];

  const take = Math.min(cap, ordered.length);
  const start = ordered.length > take ? Math.abs(rotationSeed * take) % ordered.length : 0;
  const picked: DisplayItem[] = [];
  for (let i = 0; i < take; i++) {
    picked.push(ordered[(start + i) % ordered.length]!);
  }
  return picked;
}

export function buildCollageSlide(
  items: readonly DisplayItem[],
  totalMoments: number,
  rotationSeed: number = 0,
): CollageSlide | null {
  const photos = pickCollagePhotos(items, COLLAGE_MAX_PHOTOS, rotationSeed);
  if (photos.length === 0) return null;

  return {
    totalMoments: Math.max(totalMoments, photos.length),
    cards: photos.map((item, idx) => ({
      item,
      rotateDeg: CARD_ROTATIONS[idx % CARD_ROTATIONS.length]!,
      offsetY: CARD_OFFSETS_Y[idx % CARD_OFFSETS_Y.length]!,
      delayMs: idx * 75,
    })),
  };
}
