import { createWriteStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import {
  CreateBucketCommand,
  DeleteObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  PutBucketCorsCommand,
  PutObjectCommand,
  GetObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import type { Config } from './config';
import { errorMessage } from './util';

export type StorageConfig = Pick<
  Config,
  | 'S3_ENDPOINT'
  | 'S3_PUBLIC_ENDPOINT'
  | 'S3_REGION'
  | 'S3_BUCKET'
  | 'S3_ACCESS_KEY'
  | 'S3_SECRET_KEY'
  | 'S3_FORCE_PATH_STYLE'
  | 'S3_CORS_ORIGINS'
  | 'PRESIGN_PUT_TTL_SECONDS'
  | 'PRESIGN_GET_TTL_SECONDS'
>;

export interface ObjectInfo {
  size: number;
  contentType?: string;
}

export interface EnsureBucketResult {
  created: boolean;
  corsApplied: boolean;
  corsError?: string;
}

export interface Storage {
  readonly bucket: string;
  /** Cheap reachability + credentials check (HeadBucket). Throws on failure. */
  ping(): Promise<void>;
  /** Create the bucket if missing and (best effort) apply CORS for direct browser uploads. */
  ensureBucket(): Promise<EnsureBucketResult>;
  /** Presigned URL a browser can PUT to. The client MUST send the same Content-Type. */
  presignPut(key: string, contentType: string, expiresInSeconds?: number, publicEndpoint?: string): Promise<string>;
  /** `publicEndpoint` overrides the configured public address for this one link (see public-endpoint.ts). */
  presignGet(key: string, expiresInSeconds?: number, publicEndpoint?: string): Promise<string>;
  /** Returns null when the object does not exist. */
  head(key: string): Promise<ObjectInfo | null>;
  /** First `bytes` bytes of an object, used to verify what was really uploaded. */
  readStart(key: string, bytes: number): Promise<Uint8Array>;
  /** Stream an object directly to a local file. */
  downloadToFile(key: string, destPath: string): Promise<void>;
  putObject(key: string, body: Uint8Array | string, contentType: string): Promise<void>;
  remove(key: string): Promise<void>;
}

const isNotFound = (error: unknown): boolean => {
  const e = error as { name?: string; $metadata?: { httpStatusCode?: number } } | null;
  return e?.name === 'NotFound' || e?.name === 'NoSuchKey' || e?.$metadata?.httpStatusCode === 404;
};

export function createStorage(config: StorageConfig, options: { now?: () => number } = {}): Storage {
  const now = options.now ?? Date.now;
  const credentials = { accessKeyId: config.S3_ACCESS_KEY, secretAccessKey: config.S3_SECRET_KEY };

  const makeClient = (endpoint: string | undefined) =>
    new S3Client({
      region: config.S3_REGION,
      endpoint,
      credentials,
      forcePathStyle: config.S3_FORCE_PATH_STYLE,
      // Newer AWS SDK versions add CRC32 checksums to every request by default. R2 and most
      // S3-compatible servers reject or mishandle them on presigned browser uploads.
      requestChecksumCalculation: 'WHEN_REQUIRED',
      responseChecksumValidation: 'WHEN_REQUIRED',
    });

  // Server-side operations use the (possibly Docker-internal) endpoint...
  const client = makeClient(config.S3_ENDPOINT);
  // ...but presigned URLs are signed against the endpoint PHONES can reach: the host is part
  // of the signature, so it must be the final public host. Signing is local, no network call.
  const defaultPublicEndpoint = config.S3_PUBLIC_ENDPOINT ?? config.S3_ENDPOINT;
  const signers = new Map<string, S3Client>();
  const signerFor = (endpoint: string | undefined) => {
    const key = endpoint ?? '';
    let signer = signers.get(key);
    if (!signer) {
      if (signers.size >= 16) signers.clear(); // hosts come from requests: keep this bounded
      signer = makeClient(endpoint);
      signers.set(key, signer);
    }
    return signer;
  };

  const bucket = config.S3_BUCKET;
  const MAX_PRESIGN_GET_CACHE = 5000;
  let cachedHour = -1;
  const presignGetCache = new Map<string, string>();

  return {
    bucket,

    async ping() {
      await client.send(new HeadBucketCommand({ Bucket: bucket }));
    },

    async ensureBucket() {
      let created = false;
      try {
        await client.send(new HeadBucketCommand({ Bucket: bucket }));
      } catch (error) {
        if (!isNotFound(error)) throw error;
        try {
          await client.send(new CreateBucketCommand({ Bucket: bucket }));
          created = true;
        } catch (createError) {
          const name = (createError as { name?: string }).name;
          if (name !== 'BucketAlreadyOwnedByYou' && name !== 'BucketAlreadyExists') throw createError;
        }
      }

      // CORS is what lets a guest's browser PUT straight to storage. Some local S3 servers
      // configure CORS globally instead and do not implement this call, so failure is non-fatal.
      try {
        await client.send(
          new PutBucketCorsCommand({
            Bucket: bucket,
            CORSConfiguration: {
              CORSRules: [
                {
                  AllowedOrigins: config.S3_CORS_ORIGINS,
                  AllowedMethods: ['PUT', 'GET', 'HEAD'],
                  AllowedHeaders: ['*'],
                  ExposeHeaders: ['ETag'],
                  MaxAgeSeconds: 3600,
                },
              ],
            },
          }),
        );
        return { created, corsApplied: true };
      } catch (corsError) {
        return { created, corsApplied: false, corsError: errorMessage(corsError) };
      }
    },

    presignPut(key, contentType, expiresInSeconds = config.PRESIGN_PUT_TTL_SECONDS, publicEndpoint) {
      return getSignedUrl(signerFor(publicEndpoint ?? defaultPublicEndpoint), new PutObjectCommand({ Bucket: bucket, Key: key, ContentType: contentType }), {
        expiresIn: expiresInSeconds,
        signingDate: new Date(now()),
      });
    },

    async presignGet(key, expiresInSeconds, publicEndpoint) {
      // Default links are signed as of the start of the current hour. Repeated requests within the
      // hour then return the identical URL, so a page that refreshes its list every few seconds
      // does not make the browser re-download every image. An explicit expiry is signed exactly.
      const endpoint = publicEndpoint ?? defaultPublicEndpoint;
      if (expiresInSeconds === undefined) {
        const hour = Math.floor(now() / 3_600_000);
        if (hour !== cachedHour) {
          presignGetCache.clear();
          cachedHour = hour;
        }
        const cacheKey = `${endpoint ?? ''}\0${key}`;
        const cached = presignGetCache.get(cacheKey);
        if (cached) return cached;

        const url = await getSignedUrl(
          signerFor(endpoint),
          new GetObjectCommand({ Bucket: bucket, Key: key }),
          {
            expiresIn: config.PRESIGN_GET_TTL_SECONDS,
            signingDate: new Date(hour * 3_600_000),
          },
        );
        if (presignGetCache.size >= MAX_PRESIGN_GET_CACHE) presignGetCache.clear();
        presignGetCache.set(cacheKey, url);
        return url;
      }

      return getSignedUrl(signerFor(endpoint), new GetObjectCommand({ Bucket: bucket, Key: key }), {
        expiresIn: expiresInSeconds,
        signingDate: new Date(now()),
      });
    },

    async head(key) {
      try {
        const out = await client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
        return { size: out.ContentLength ?? 0, contentType: out.ContentType };
      } catch (error) {
        if (isNotFound(error)) return null;
        throw error;
      }
    },

    async readStart(key, bytes) {
      const out = await client.send(
        new GetObjectCommand({ Bucket: bucket, Key: key, Range: `bytes=0-${bytes - 1}` }),
      );
      const body = out.Body as (AsyncIterable<Uint8Array> & { destroy?: () => void }) | undefined;
      if (!body) return new Uint8Array(0);
      // Read only what we need and drop the connection, even if a server ignores the Range header.
      const chunks: Uint8Array[] = [];
      let total = 0;
      for await (const chunk of body) {
        chunks.push(chunk);
        total += chunk.length;
        if (total >= bytes) break;
      }
      body.destroy?.();
      return new Uint8Array(Buffer.concat(chunks).subarray(0, bytes));
    },

    async downloadToFile(key, destPath) {
      const out = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
      if (!out.Body) throw new Error(`Empty response body for key ${key}`);
      await pipeline(out.Body as NodeJS.ReadableStream | AsyncIterable<Uint8Array>, createWriteStream(destPath));
    },

    async putObject(key, body, contentType) {
      await client.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: body, ContentType: contentType }));
    },

    async remove(key) {
      await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
    },
  };
}
