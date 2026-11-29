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
  presignPut(key: string, contentType: string, expiresInSeconds?: number): Promise<string>;
  presignGet(key: string, expiresInSeconds?: number): Promise<string>;
  /** Returns null when the object does not exist. */
  head(key: string): Promise<ObjectInfo | null>;
  /** First `bytes` bytes of an object, used to verify what was really uploaded. */
  readStart(key: string, bytes: number): Promise<Uint8Array>;
  putObject(key: string, body: Uint8Array | string, contentType: string): Promise<void>;
  remove(key: string): Promise<void>;
}

const isNotFound = (error: unknown): boolean => {
  const e = error as { name?: string; $metadata?: { httpStatusCode?: number } } | null;
  return e?.name === 'NotFound' || e?.name === 'NoSuchKey' || e?.$metadata?.httpStatusCode === 404;
};

export function createStorage(config: StorageConfig): Storage {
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
  const signer = makeClient(config.S3_PUBLIC_ENDPOINT ?? config.S3_ENDPOINT);

  const bucket = config.S3_BUCKET;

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

    presignPut(key, contentType, expiresInSeconds = config.PRESIGN_PUT_TTL_SECONDS) {
      return getSignedUrl(signer, new PutObjectCommand({ Bucket: bucket, Key: key, ContentType: contentType }), {
        expiresIn: expiresInSeconds,
      });
    },

    presignGet(key, expiresInSeconds = config.PRESIGN_GET_TTL_SECONDS) {
      return getSignedUrl(signer, new GetObjectCommand({ Bucket: bucket, Key: key }), {
        expiresIn: expiresInSeconds,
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

    async putObject(key, body, contentType) {
      await client.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: body, ContentType: contentType }));
    },

    async remove(key) {
      await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
    },
  };
}
