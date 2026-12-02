import http from 'node:http';

/**
 * Lightweight in-memory S3-compatible server for self-contained local load and chaos tests.
 * Supports path-style bucket/key operations, Range reads, CORS preflight, and fault injection.
 */
export function createMockS3() {
  /** @type {Map<string, { body: Buffer; contentType: string }>} */
  const objects = new Map();
  /** @type {'none' | 'quota_full' | 'outage'} */
  let failMode = 'none';

  const parseTarget = (rawUrl) => {
    const u = new URL(rawUrl, 'http://127.0.0.1');
    const trimmed = u.pathname.replace(/^\/+/, '');
    const slash = trimmed.indexOf('/');
    if (slash === -1) return { bucket: trimmed, key: '', search: u.search };
    return {
      bucket: trimmed.slice(0, slash),
      key: decodeURIComponent(trimmed.slice(slash + 1)),
      search: u.search,
    };
  };

  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const reqBody = Buffer.concat(chunks);

    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, PUT, HEAD, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', '*');

    if (req.method === 'OPTIONS') {
      res.writeHead(200);
      res.end();
      return;
    }

    if (failMode === 'outage') {
      res.writeHead(503, { 'content-type': 'application/xml' });
      res.end('<Error><Code>ServiceUnavailable</Code></Error>');
      return;
    }

    const { bucket, key } = parseTarget(req.url || '/');
    if (!bucket) {
      res.writeHead(404);
      res.end();
      return;
    }

    // Bucket-level operations (HeadBucket, CreateBucket, PutBucketCors)
    if (!key) {
      res.writeHead(200);
      res.end();
      return;
    }

    const storeKey = `${bucket}/${key}`;

    if (failMode === 'quota_full' && (req.method === 'PUT' || req.method === 'HEAD' || req.method === 'GET')) {
      res.writeHead(507, { 'content-type': 'application/xml' });
      res.end('<Error><Code>InsufficientStorage</Code></Error>');
      return;
    }

    if (req.method === 'PUT') {
      const contentType = String(req.headers['content-type'] || 'application/octet-stream');
      objects.set(storeKey, { body: reqBody, contentType });
      res.writeHead(200, { ETag: '"mock-etag"' });
      res.end();
      return;
    }

    if (req.method === 'HEAD') {
      const obj = objects.get(storeKey);
      if (!obj) {
        res.writeHead(404);
        res.end();
        return;
      }
      res.writeHead(200, {
        'content-length': String(obj.body.length),
        'content-type': obj.contentType,
        ETag: '"mock-etag"',
      });
      res.end();
      return;
    }

    if (req.method === 'GET') {
      const obj = objects.get(storeKey);
      if (!obj) {
        res.writeHead(404);
        res.end();
        return;
      }
      const rangeHeader = req.headers.range;
      if (typeof rangeHeader === 'string' && rangeHeader.startsWith('bytes=')) {
        const match = /^bytes=(\d+)-(\d*)$/.exec(rangeHeader);
        if (match) {
          const start = Number(match[1]);
          const end = match[2] ? Math.min(Number(match[2]), obj.body.length - 1) : obj.body.length - 1;
          const slice = obj.body.subarray(start, end + 1);
          res.writeHead(206, {
            'content-length': String(slice.length),
            'content-range': `bytes ${start}-${end}/${obj.body.length}`,
            'content-type': obj.contentType,
          });
          res.end(slice);
          return;
        }
      }
      res.writeHead(200, {
        'content-length': String(obj.body.length),
        'content-type': obj.contentType,
        ETag: '"mock-etag"',
      });
      res.end(obj.body);
      return;
    }

    if (req.method === 'DELETE') {
      objects.delete(storeKey);
      res.writeHead(204);
      res.end();
      return;
    }

    res.writeHead(405);
    res.end();
  });

  return {
    /** @param {'none' | 'quota_full' | 'outage'} mode */
    setFailMode(mode) {
      failMode = mode;
    },
    /** @param {boolean} full */
    setQuotaFull(full) {
      failMode = full ? 'quota_full' : 'none';
    },
    objectCount() {
      return objects.size;
    },
    has(bucket, key) {
      return objects.has(`${bucket}/${key}`);
    },
    get(bucket, key) {
      return objects.get(`${bucket}/${key}`) ?? null;
    },
    keys() {
      return [...objects.keys()];
    },
    async start() {
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
      });
      const addr = server.address();
      if (!addr || typeof addr === 'string') throw new Error('Failed to bind mock S3 server');
      return `http://127.0.0.1:${addr.port}`;
    },
    async stop() {
      await new Promise((resolve) => server.close(resolve));
    },
  };
}
