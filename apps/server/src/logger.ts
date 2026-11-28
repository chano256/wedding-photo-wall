import { pino, type Logger } from 'pino';

export type { Logger };

export function createLogger(level: string = 'info'): Logger {
  return pino({
    level,
    base: undefined, // no pid/hostname noise
    timestamp: pino.stdTimeFunctions.isoTime,
  });
}
