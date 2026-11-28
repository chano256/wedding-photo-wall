export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Retry an async operation, used to wait for dependencies (e.g. storage) to come up. */
export async function retry<T>(
  fn: () => Promise<T>,
  opts: { retries: number; delayMs: number; onRetry?: (error: unknown, attempt: number) => void },
): Promise<T> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= opts.retries; attempt++) {
    try {
      return await fn();
    } catch (error) {
      lastError = error;
      if (attempt === opts.retries) break;
      opts.onRetry?.(error, attempt);
      await sleep(opts.delayMs);
    }
  }
  throw lastError;
}

export function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: NodeJS.Timeout;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/** Human-readable error text; AWS SDK errors get their HTTP status (e.g. a 404 means the bucket is missing). */
export const errorMessage = (error: unknown): string => {
  if (!(error instanceof Error)) return String(error);
  const status = (error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode;
  const base = error.message || error.name;
  return status ? `${base} (HTTP ${status})` : base;
};
