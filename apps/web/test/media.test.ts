import { describe, expect, it } from 'vitest';
import {
  classifyFile,
  fitWithin,
  formatBytes,
  maxVideoSecondsClient,
  mediaPreviewUrl,
  videoContentType,
} from '../src/lib/media';

describe('classifyFile', () => {
  it('uses the MIME type first', () => {
    expect(classifyFile({ name: 'x', type: 'image/jpeg' })).toBe('photo');
    expect(classifyFile({ name: 'x', type: 'video/mp4' })).toBe('video');
  });
  it('falls back to the extension when the phone reports no type', () => {
    expect(classifyFile({ name: 'IMG_0001.HEIC', type: '' })).toBe('photo');
    expect(classifyFile({ name: 'clip.MOV', type: '' })).toBe('video');
  });
  it('returns null for anything else', () => {
    expect(classifyFile({ name: 'notes.pdf', type: 'application/pdf' })).toBeNull();
    expect(classifyFile({ name: 'noextension', type: '' })).toBeNull();
  });
});

describe('videoContentType', () => {
  it('keeps accepted types', () => {
    expect(videoContentType({ name: 'a.mp4', type: 'video/mp4' })).toBe('video/mp4');
    expect(videoContentType({ name: 'a.mov', type: 'video/quicktime' })).toBe('video/quicktime');
  });
  it('maps by extension when the type is missing or unusual', () => {
    expect(videoContentType({ name: 'a.mov', type: '' })).toBe('video/quicktime');
    expect(videoContentType({ name: 'a.m4v', type: 'video/x-m4v' })).toBe('video/mp4');
  });
  it('refuses formats the server does not accept', () => {
    expect(videoContentType({ name: 'a.3gp', type: 'video/3gpp' })).toBeNull();
    expect(videoContentType({ name: 'a.avi', type: 'video/x-msvideo' })).toBeNull();
  });
});

describe('fitWithin', () => {
  it('scales the longest side down and keeps the aspect ratio', () => {
    expect(fitWithin(4000, 3000, 1600)).toEqual({ width: 1600, height: 1200 });
    expect(fitWithin(3000, 4000, 1600)).toEqual({ width: 1200, height: 1600 });
  });
  it('never upscales', () => {
    expect(fitWithin(800, 600, 1600)).toEqual({ width: 800, height: 600 });
    expect(fitWithin(1600, 1600, 1600)).toEqual({ width: 1600, height: 1600 });
  });
  it('never collapses to zero', () => {
    expect(fitWithin(10_000, 1, 1600)).toEqual({ width: 1600, height: 1 });
  });
});

describe('misc', () => {
  it('formats sizes', () => {
    expect(formatBytes(500)).toBe('1 KB');
    expect(formatBytes(2048)).toBe('2 KB');
    expect(formatBytes(5.5 * 1024 * 1024)).toBe('5.5 MB');
    expect(formatBytes(45 * 1024 * 1024)).toBe('45 MB');
  });
  it('allows a little slack on video length', () => {
    expect(maxVideoSecondsClient()).toBeGreaterThan(10);
    expect(maxVideoSecondsClient()).toBeLessThan(11);
  });
  it('chooses thumbnail URLs for photos and videos', () => {
    expect(mediaPreviewUrl({ kind: 'photo', url: 'https://s/raw.jpg', thumbUrl: 'https://s/thumb.jpg' })).toBe(
      'https://s/thumb.jpg',
    );
    expect(mediaPreviewUrl({ kind: 'photo', url: 'https://s/raw.jpg', thumbUrl: null })).toBe('https://s/raw.jpg');
    expect(mediaPreviewUrl({ kind: 'video', url: 'https://s/web.mp4', thumbUrl: 'https://s/thumb.jpg' })).toBe(
      'https://s/thumb.jpg',
    );
    expect(mediaPreviewUrl({ kind: 'video', url: 'https://s/raw.mp4', thumbUrl: null })).toBeNull();
  });
});
