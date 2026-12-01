import fs from 'node:fs/promises';
import type { Storage } from '../src/storage';

/** In-memory Storage for tests: lets a test play the part of the browser's PUT and of S3's metadata. */
export class MemoryStorage implements Storage {
  readonly bucket = 'test-bucket';
  objects = new Map<string, { body: Uint8Array; contentType: string }>();
  failHead = false;
  failRead = false;
  failDownload = false;
  failPut = false;
  /** Keys whose deletion should fail, to simulate storage trouble. */
  failRemoveKeys = new Set<string>();
  removed: string[] = [];

  async ping() {}
  async ensureBucket() {
    return { created: false, corsApplied: true };
  }
  async presignPut(key: string, contentType: string, _expires?: number, publicEndpoint?: string) {
    return `${publicEndpoint ?? 'http://storage.test'}/${this.bucket}/${key}?X-Amz-Signature=fake&ct=${encodeURIComponent(contentType)}`;
  }
  async presignGet(key: string, _expires?: number, publicEndpoint?: string) {
    return `${publicEndpoint ?? 'http://storage.test'}/${this.bucket}/${key}?X-Amz-Signature=fake`;
  }
  async head(key: string) {
    if (this.failHead) throw new Error('storage down');
    const object = this.objects.get(key);
    return object ? { size: object.body.length, contentType: object.contentType } : null;
  }
  async readStart(key: string, bytes: number) {
    if (this.failRead) throw new Error('storage down');
    const object = this.objects.get(key);
    if (!object) throw new Error('NoSuchKey');
    return object.body.slice(0, bytes);
  }
  async downloadToFile(key: string, destPath: string) {
    if (this.failDownload) throw new Error('storage down');
    const object = this.objects.get(key);
    if (!object) {
      const err = new Error('NoSuchKey');
      err.name = 'NoSuchKey';
      throw err;
    }
    await fs.writeFile(destPath, object.body);
  }
  async putObject(key: string, body: Uint8Array | string, contentType: string) {
    if (this.failPut) throw new Error('storage down');
    this.objects.set(key, {
      body: typeof body === 'string' ? new TextEncoder().encode(body) : Uint8Array.from(body),
      contentType,
    });
  }
  async remove(key: string) {
    if (this.failRemoveKeys.has(key)) throw new Error('storage down');
    this.objects.delete(key);
    this.removed.push(key);
  }
}

const pad = (head: number[], total = 64) => Uint8Array.from([...head, ...new Array(Math.max(0, total - head.length)).fill(0)]);
const ascii = (text: string) => [...text].map((c) => c.charCodeAt(0));

/** Minimal byte strings that look like real files to a magic-number check. */
export const SAMPLE_BYTES = {
  jpeg: pad([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, ...ascii('JFIF')]),
  png: pad([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  webp: pad([...ascii('RIFF'), 0, 0, 0, 0, ...ascii('WEBP')]),
  mp4: pad([0, 0, 0, 0x18, ...ascii('ftypisom')]),
  mov: pad([0, 0, 0, 0x14, ...ascii('ftypqt  ')]),
  webm: pad([0x1a, 0x45, 0xdf, 0xa3]),
  heic: pad([0, 0, 0, 0x18, ...ascii('ftypheic')]),
  html: new TextEncoder().encode('<html><script>alert(1)</script></html>'),
};
