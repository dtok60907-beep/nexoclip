// Multi-clip video auto-stitch engine using FFmpeg.
// Normalizes resolution, aspect ratio, SAR, FPS, and audio streams across clips
// so hard-cut multi-segment videos (>30s) play seamlessly as a single MP4.
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const ASPECT_DIMENSIONS = {
  '9:16': { width: 720, height: 1280 },
  '16:9': { width: 1280, height: 720 },
  '1:1': { width: 1080, height: 1080 },
  '3:4': { width: 720, height: 960 },
  '4:5': { width: 864, height: 1080 },
};

export function resolveStitchDimensions(aspectRatio = '9:16', resolution = '720p') {
  const base = ASPECT_DIMENSIONS[String(aspectRatio || '9:16').trim()] || ASPECT_DIMENSIONS['9:16'];
  const is1080 = String(resolution || '').toLowerCase() === '1080p';
  if (!is1080) return base;
  if (aspectRatio === '9:16') return { width: 1080, height: 1920 };
  if (aspectRatio === '16:9') return { width: 1920, height: 1080 };
  return base;
}

/**
 * Pure helper that builds FFmpeg CLI arguments to normalize and concatenate N video clips.
 * Each clip entry specifies `{ path, hasAudio, durationSeconds }`.
 */
export function buildFfmpegStitchArgs({
  clips = [],
  outputPath,
  width = 720,
  height = 1280,
  fps = 30,
}) {
  if (!Array.isArray(clips) || clips.length < 2) {
    throw new Error('At least 2 clips are required for stitching.');
  }
  const args = ['-y'];
  const filterParts = [];
  const concatInputs = [];
  let nextInputIdx = 0;

  for (let i = 0; i < clips.length; i += 1) {
    const clip = clips[i];
    const vIdx = nextInputIdx;
    args.push('-i', clip.path);
    nextInputIdx += 1;

    filterParts.push(
      `[${vIdx}:v]scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:black,setsar=1,fps=${fps},format=yuv420p[v${i}]`,
    );

    if (clip.hasAudio) {
      const dur = Math.max(1, Number(clip.durationSeconds || 8));
      const fadeOutStart = Math.max(0.05, Number((dur - 0.06).toFixed(2)));
      // Smart polish: level perceived speech loudness across clips (prevents volume jump between Part 1 & Part 2)
      // and apply 50ms micro fade-in/out ramps at boundaries to eliminate hard-cut pops without 1ms of lip-sync drift.
      filterParts.push(
        `[${vIdx}:a]aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo,dynaudnorm=f=150:g=11,afade=t=in:st=0:d=0.05,afade=t=out:st=${fadeOutStart}:d=0.05[a${i}]`,
      );
    } else {
      const dur = Math.max(1, Number(clip.durationSeconds || 8));
      filterParts.push(`anullsrc=channel_layout=stereo:sample_rate=44100:d=${dur}[a${i}]`);
    }
    concatInputs.push(`[v${i}][a${i}]`);
  }

  filterParts.push(`${concatInputs.join('')}concat=n=${clips.length}:v=1:a=1[outv][outa]`);

  args.push(
    '-filter_complex',
    filterParts.join(';'),
    '-map',
    '[outv]',
    '-map',
    '[outa]',
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-crf',
    '21',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    '-b:a',
    '128k',
    '-movflags',
    '+faststart',
    outputPath,
  );
  return args;
}

async function probeHasAudio(filePath) {
  try {
    const { stdout } = await execFileAsync(
      'ffprobe',
      ['-v', 'error', '-select_streams', 'a', '-show_entries', 'stream=codec_type', '-of', 'csv=p=0', filePath],
      { timeout: 15_000 },
    );
    return /audio/i.test(String(stdout || ''));
  } catch {
    return false;
  }
}

/**
 * Stitches an ordered list of MP4 buffers into a single seamless MP4 buffer via FFmpeg.
 */
export async function stitchVideoBuffers({
  clips = [], // [{ buffer: Buffer, durationSeconds?: number }]
  aspectRatio = '9:16',
  resolution = '720p',
  fps = 30,
  timeoutMs = 180_000,
}) {
  if (!Array.isArray(clips) || clips.length === 0) {
    throw new Error('Tidak ada klip untuk digabungkan.');
  }
  if (clips.length === 1) {
    return clips[0].buffer;
  }

  const workDir = await mkdtemp(path.join(tmpdir(), 'nexoclip-stitch-'));
  try {
    const prepared = [];
    for (let i = 0; i < clips.length; i += 1) {
      const clipPath = path.join(workDir, `part-${String(i + 1).padStart(2, '0')}.mp4`);
      await writeFile(clipPath, clips[i].buffer);
      const hasAudio = await probeHasAudio(clipPath);
      prepared.push({
        path: clipPath,
        hasAudio,
        durationSeconds: Number(clips[i].durationSeconds || 8),
      });
    }

    const { width, height } = resolveStitchDimensions(aspectRatio, resolution);
    const outputPath = path.join(workDir, 'stitched.mp4');
    const args = buildFfmpegStitchArgs({ clips: prepared, outputPath, width, height, fps });

    await execFileAsync('ffmpeg', args, { timeout: timeoutMs, maxBuffer: 10 * 1024 * 1024 });
    return await readFile(outputPath);
  } finally {
    await rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}
