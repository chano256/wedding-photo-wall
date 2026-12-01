import { execFile as execFileCallback } from 'node:child_process';
import fs from 'node:fs/promises';
import { promisify } from 'node:util';

const execFile = promisify(execFileCallback);

const DEFAULT_PROBE_TIMEOUT_MS = 30_000;
const DEFAULT_TRANSCODE_TIMEOUT_MS = 180_000;
const DEFAULT_THUMB_TIMEOUT_MS = 30_000;
const MAX_OUTPUT_BUFFER_BYTES = 4 * 1024 * 1024;

export type InvalidVideoReason = 'corrupt' | 'no_video_stream' | 'too_long' | 'invalid_dimensions';

export class InvalidVideoError extends Error {
  readonly reason: InvalidVideoReason;

  constructor(reason: InvalidVideoReason, message: string) {
    super(message);
    this.name = 'InvalidVideoError';
    this.reason = reason;
  }
}

export interface ProbeResult {
  durationSeconds: number;
  width: number;
  height: number;
}

export interface TranscodeResult {
  width: number;
  height: number;
}

export interface VideoProcessor {
  probe(inputPath: string): Promise<ProbeResult>;
  transcode(inputPath: string, outputPath: string): Promise<TranscodeResult>;
  extractThumbnail(inputPath: string, outputPath: string, seekSeconds: number): Promise<void>;
}

export interface FfmpegOptions {
  ffmpegBin?: string;
  ffprobeBin?: string;
  probeTimeoutMs?: number;
  transcodeTimeoutMs?: number;
  thumbTimeoutMs?: number;
}

interface RawProbeStream {
  codec_type?: unknown;
  width?: unknown;
  height?: unknown;
  duration?: unknown;
  disposition?: { attached_pic?: unknown };
  tags?: Record<string, unknown>;
  side_data_list?: Array<{ rotation?: unknown }>;
}

interface RawProbeData {
  format?: { duration?: unknown };
  streams?: RawProbeStream[];
}

function parsePositiveDuration(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) && value > 0 ? value : null;
  }
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;

  const numeric = Number(trimmed);
  if (Number.isFinite(numeric) && numeric > 0) return numeric;

  // WebM/Matroska often stores duration as "HH:MM:SS.sssssssss" in stream tags.
  const match = /^(\d+):(\d{2}):(\d{2}(?:\.\d+)?)$/.exec(trimmed);
  if (!match) return null;
  const seconds = Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]);
  return Number.isFinite(seconds) && seconds > 0 ? seconds : null;
}

function readRotationDegrees(stream: RawProbeStream): number {
  const tagRotate = stream.tags?.rotate ?? stream.tags?.ROTATE;
  if (typeof tagRotate === 'number' && Number.isFinite(tagRotate)) return tagRotate;
  if (typeof tagRotate === 'string') {
    const parsed = Number(tagRotate.trim());
    if (Number.isFinite(parsed)) return parsed;
  }
  const sideData = stream.side_data_list?.find((entry) => typeof entry?.rotation === 'number');
  if (sideData && typeof sideData.rotation === 'number' && Number.isFinite(sideData.rotation)) {
    return sideData.rotation;
  }
  return 0;
}

/** Parse ffprobe JSON output into normalized duration and display dimensions. */
export function parseProbeOutput(stdout: string): ProbeResult {
  let data: RawProbeData;
  try {
    data = JSON.parse(stdout) as RawProbeData;
  } catch {
    throw new InvalidVideoError('corrupt', 'Could not parse ffprobe output');
  }

  const streams = Array.isArray(data?.streams) ? data.streams : [];
  const video = streams.find(
    (stream) => stream?.codec_type === 'video' && stream?.disposition?.attached_pic !== 1,
  );
  if (!video) {
    throw new InvalidVideoError('no_video_stream', 'File contains no video stream');
  }

  let width = Number(video.width);
  let height = Number(video.height);
  const rotation = Math.round(Math.abs(readRotationDegrees(video))) % 360;
  if (rotation === 90 || rotation === 270) {
    [width, height] = [height, width];
  }
  if (!Number.isFinite(width) || width <= 0 || !Number.isFinite(height) || height <= 0) {
    throw new InvalidVideoError('invalid_dimensions', 'Video has invalid dimensions');
  }

  const durationSeconds =
    parsePositiveDuration(data.format?.duration) ??
    parsePositiveDuration(video.duration) ??
    parsePositiveDuration(video.tags?.DURATION) ??
    parsePositiveDuration(video.tags?.duration);

  if (durationSeconds === null) {
    throw new InvalidVideoError('corrupt', 'Video duration could not be determined');
  }

  return { durationSeconds, width: Math.round(width), height: Math.round(height) };
}

/** Distinguish corrupt input (reject media) from missing binary / timeout / signal (retry job). */
export function classifyProbeError(err: unknown): Error {
  const e = err as { code?: unknown; killed?: unknown; signal?: unknown; stderr?: unknown } | null;
  if (!e) return new Error(String(err));
  if (e.code === 'ENOENT' || e.code === 'EACCES' || e.killed === true || Boolean(e.signal)) {
    return err instanceof Error ? err : new Error(String(err));
  }
  if (typeof e.code === 'number') {
    const stderr = typeof e.stderr === 'string' ? e.stderr.trim().split('\n')[0] : '';
    return new InvalidVideoError('corrupt', stderr || `ffprobe exited with code ${e.code}`);
  }
  return err instanceof Error ? err : new Error(String(err));
}

export function buildTranscodeArgs(inputPath: string, outputPath: string): string[] {
  return [
    '-y',
    '-v',
    'error',
    '-i',
    inputPath,
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-crf',
    '23',
    '-pix_fmt',
    'yuv420p',
    '-vf',
    "scale='min(1280,iw)':'min(720,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2",
    '-movflags',
    '+faststart',
    '-an',
    outputPath,
  ];
}

export function buildThumbnailArgs(inputPath: string, outputPath: string, seekSeconds: number): string[] {
  return [
    '-y',
    '-v',
    'error',
    '-ss',
    Math.max(0, seekSeconds).toFixed(3),
    '-i',
    inputPath,
    '-frames:v',
    '1',
    '-vf',
    "scale='min(640,iw)':'min(640,ih)':force_original_aspect_ratio=decrease",
    '-q:v',
    '4',
    outputPath,
  ];
}

async function hasNonEmptyFile(filePath: string): Promise<boolean> {
  try {
    const stat = await fs.stat(filePath);
    return stat.isFile() && stat.size > 0;
  } catch {
    return false;
  }
}

export function createFfmpegVideoProcessor(opts: FfmpegOptions = {}): VideoProcessor {
  const ffmpegBin = opts.ffmpegBin ?? 'ffmpeg';
  const ffprobeBin = opts.ffprobeBin ?? 'ffprobe';
  const probeTimeoutMs = opts.probeTimeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;
  const transcodeTimeoutMs = opts.transcodeTimeoutMs ?? DEFAULT_TRANSCODE_TIMEOUT_MS;
  const thumbTimeoutMs = opts.thumbTimeoutMs ?? DEFAULT_THUMB_TIMEOUT_MS;

  const probe = async (inputPath: string): Promise<ProbeResult> => {
    try {
      const { stdout } = await execFile(
        ffprobeBin,
        ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', inputPath],
        { timeout: probeTimeoutMs, maxBuffer: MAX_OUTPUT_BUFFER_BYTES },
      );
      return parseProbeOutput(stdout);
    } catch (error) {
      if (error instanceof InvalidVideoError) throw error;
      throw classifyProbeError(error);
    }
  };

  return {
    probe,

    async transcode(inputPath, outputPath) {
      await execFile(ffmpegBin, buildTranscodeArgs(inputPath, outputPath), {
        timeout: transcodeTimeoutMs,
        maxBuffer: MAX_OUTPUT_BUFFER_BYTES,
      });
      const result = await probe(outputPath);
      return { width: result.width, height: result.height };
    },

    async extractThumbnail(inputPath, outputPath, seekSeconds) {
      const runThumb = async (seek: number) => {
        await execFile(ffmpegBin, buildThumbnailArgs(inputPath, outputPath, seek), {
          timeout: thumbTimeoutMs,
          maxBuffer: MAX_OUTPUT_BUFFER_BYTES,
        });
      };

      await runThumb(seekSeconds);
      if (await hasNonEmptyFile(outputPath)) return;

      if (seekSeconds > 0) {
        await runThumb(0);
        if (await hasNonEmptyFile(outputPath)) return;
      }

      throw new Error('ffmpeg did not produce a non-empty thumbnail');
    },
  };
}
