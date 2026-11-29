import { describe, expect, it } from 'vitest';
import { sniffMediaKind } from '../src/sniff';
import { SAMPLE_BYTES } from './memory-storage';

describe('sniffMediaKind', () => {
  it.each([
    ['jpeg', 'photo'],
    ['png', 'photo'],
    ['webp', 'photo'],
    ['mp4', 'video'],
    ['mov', 'video'],
    ['webm', 'video'],
  ] as const)('recognises %s as %s', (name, kind) => {
    expect(sniffMediaKind(SAMPLE_BYTES[name])).toBe(kind);
  });

  it('refuses HEIC stills, which share the video container format', () => {
    expect(sniffMediaKind(SAMPLE_BYTES.heic)).toBeNull();
  });

  it('refuses scripts, text and truncated data', () => {
    expect(sniffMediaKind(SAMPLE_BYTES.html)).toBeNull();
    expect(sniffMediaKind(new Uint8Array([0xff, 0xd8]))).toBeNull();
    expect(sniffMediaKind(new Uint8Array(0))).toBeNull();
  });
});
