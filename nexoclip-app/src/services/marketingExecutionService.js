// Execution engine for AI Creative Marketing:
// - Marketing Routines CRUD
// - Human-in-the-Loop Approval Cards CRUD + Real Execution (Keyframe Image, ElevenLabs VO/Music, Meta Paused Campaign, Video)
// - Ad Agent -> My Brand direct updates (with automatic History entry)
// - Real Ad Account Performance Diagnostics (Meta Ads Insights & TikTok stats)
import { randomUUID } from 'node:crypto';
import { Queue, Worker } from 'bullmq';
import IORedis from 'ioredis';
import { getPool } from '../db/pool.js';
import { appendCreditEntry } from './creditService.js';
import { createAssetDownload, createStorage, importWorkspaceAsset } from './assetService.js';
import {
  ELEVENLABS_VOICES,
  MUSIC_MODEL,
  VOICEOVER_MODEL,
  audioCredits,
  generateElevenLabsAudio,
  validateAudioInput,
} from './elevenlabsAudio.js';
import { createProviderRouter } from '../providers/providerRouter.js';
import { getWorkspaceBrandKit, saveWorkspaceBrandKit } from '../repositories/brandKitRepository.js';
import { buildBaseBrandKit, validateBrandKit } from './brandKitService.js';
import { createMetaPausedCampaign, readMetaAdInsights, readMetaCampaigns } from './metaService.mjs';
import { createImageGenerationJobWithReservation, getGenerationJob } from './generationService.js';
import { generationQueueName, recoverQueuedGenerations } from '../queue/generationQueue.js';
import { createBullMqGenerationQueue } from '../queue/bullmqGenerationQueue.js';
import { detectDefaultExecutionMode, getThread, normalizeVideoSegments, updateThread } from './marketingArtifactsService.js';
import { stitchVideoBuffers } from './videoStitchService.js';

const DEFAULT_KEYFRAME_MODEL = process.env.MARKETING_IMAGE_MODEL || 'tencent/seedream-5.0-pro';
const DEFAULT_AVATAR_MODEL = DEFAULT_KEYFRAME_MODEL;
const DEFAULT_KEYFRAME_CREDITS = 8;
const DEFAULT_VIDEO_ESTIMATED_CREDITS = 25;

const IMAGE_MODEL_ALIASES = {
  'nano-banana-pro': 'google/gemini-3-pro-image',
  'nano-banana-2': 'google/gemini-3.1-flash-image',
  'nano-banana': 'google/gemini-2.5-flash-image',
  'seedream-4.5': 'tencent/seedream-5.0-pro',
  'seedream-5.0-pro': 'tencent/seedream-5.0-pro',
  'bytedance-seed/seedream-4.5': 'tencent/seedream-5.0-pro',
  'bytedance-seed/seedream-5-0-pro': 'tencent/seedream-5.0-pro',
  'tencent/seedream-5.0-pro': 'tencent/seedream-5.0-pro',
};

function resolveImageModelId(model, fallback = DEFAULT_KEYFRAME_MODEL) {
  const key = String(model || fallback).trim();
  return IMAGE_MODEL_ALIASES[key] || key;
}

const VIDEO_MODEL_SPECS = {
  'seedance-2.5': {
    id: 'seedance-2.5',
    label: 'Seedance 2.5',
    model: 'tencent/wand-vega-video-1.5-pro',
    minDuration: 4,
    maxDuration: 30,
    defaultDuration: 8,
    resolutions: ['480p', '720p', '1080p'],
    defaultResolution: '720p',
    supportsAudio: true,
    isSeedance25: true,
  },
  'kling-video-v4': {
    id: 'kling-video-v4',
    label: 'Kling 4.0',
    model: 'tencent/kling-video-v4',
    minDuration: 3,
    maxDuration: 30,
    defaultDuration: 5,
    resolutions: ['720p', '1080p'],
    defaultResolution: '1080p',
    supportsAudio: true,
  },
  'kling-4.0': {
    id: 'kling-video-v4',
    label: 'Kling 4.0',
    model: 'tencent/kling-video-v4',
    minDuration: 3,
    maxDuration: 30,
    defaultDuration: 5,
    resolutions: ['720p', '1080p'],
    defaultResolution: '1080p',
    supportsAudio: true,
  },
  'wand-vega-video-1.5-pro': {
    id: 'wand-vega-video-1.5-pro',
    label: 'Wand Vega 1.5 Pro',
    model: 'tencent/wand-vega-video-1.5-pro',
    minDuration: 4,
    maxDuration: 30,
    defaultDuration: 5,
    resolutions: ['720p', '1080p'],
    defaultResolution: '1080p',
    supportsAudio: true,
  },
  'w3.0-video': {
    id: 'w3.0-video',
    label: 'Wan 3.0',
    model: 'w3.0-video',
    minDuration: 2,
    maxDuration: 15,
    defaultDuration: 5,
    resolutions: ['480p', '720p', '1080p'],
    defaultResolution: '720p',
    supportsAudio: false,
  },
  'wan-2.6': {
    id: 'w3.0-video',
    label: 'Wan 3.0',
    model: 'w3.0-video',
    minDuration: 2,
    maxDuration: 15,
    defaultDuration: 5,
    resolutions: ['480p', '720p', '1080p'],
    defaultResolution: '720p',
    supportsAudio: false,
  },
  'wan-3.0': {
    id: 'w3.0-video',
    label: 'Wan 3.0',
    model: 'w3.0-video',
    minDuration: 2,
    maxDuration: 15,
    defaultDuration: 5,
    resolutions: ['480p', '720p', '1080p'],
    defaultResolution: '720p',
    supportsAudio: false,
  },
};

const VALID_VIDEO_RATIOS = new Set(['9:16', '16:9', '1:1', '4:5', '3:4', 'adaptive']);
const TENANT_ASSET_URL_RE = /^\/api\/assets\/[^/]+\/download(?:\?|$)/;

export function resolveMarketingVideoSpec({
  videoModel = 'seedance-2.5',
  duration,
  durationSeconds,
  aspectRatio = '9:16',
  resolution,
  generateAudio = true,
  firstFrameUrl = '',
  referenceImages = [],
  referenceVideos = [],
} = {}) {
  const key = String(videoModel || 'seedance-2.5').trim().toLowerCase();
  const spec =
    VIDEO_MODEL_SPECS[key] ||
    Object.values(VIDEO_MODEL_SPECS).find((s) => s.model.toLowerCase() === key) ||
    VIDEO_MODEL_SPECS['seedance-2.5'];

  const rawDur = Number(duration ?? durationSeconds);
  const clampedDur =
    Number.isFinite(rawDur) && rawDur > 0
      ? Math.min(Math.max(Math.round(rawDur), spec.minDuration), spec.maxDuration)
      : spec.defaultDuration;

  const cleanRatio = VALID_VIDEO_RATIOS.has(String(aspectRatio || '').trim())
    ? String(aspectRatio || '').trim()
    : '9:16';

  const parameters = {
    aspectRatio: cleanRatio,
    duration: clampedDur,
  };

  if (spec.resolutions) {
    const reqRes = String(resolution || '').toLowerCase();
    parameters.resolution = spec.resolutions.includes(reqRes) ? reqRes : spec.defaultResolution;
  }
  if (spec.supportsAudio) {
    parameters.generateAudio = generateAudio !== false;
  }

  const cleanFirstFrame = typeof firstFrameUrl === 'string' && TENANT_ASSET_URL_RE.test(firstFrameUrl.trim())
    ? firstFrameUrl.trim()
    : '';
  const cleanRefs = Array.isArray(referenceImages)
    ? referenceImages
        .map((u) => (typeof u === 'string' ? u.trim() : ''))
        .filter((u) => TENANT_ASSET_URL_RE.test(u) && u !== cleanFirstFrame)
        .slice(0, 6)
    : [];
  const cleanRefVideos = Array.isArray(referenceVideos)
    ? referenceVideos
        .map((u) => (typeof u === 'string' ? u.trim().split('?')[0] : ''))
        .filter((u) => TENANT_ASSET_URL_RE.test(u))
        .slice(0, 2)
    : [];

  if (cleanFirstFrame && cleanRefs.length === 0 && cleanRefVideos.length === 0) {
    parameters.frameImages = [{ url: cleanFirstFrame, frameType: 'first_frame' }];
    if (spec.isSeedance25) parameters.aspectRatio = 'adaptive';
  } else if (cleanRefs.length > 0 || cleanFirstFrame) {
    parameters.referenceImages = [cleanFirstFrame, ...cleanRefs].filter(Boolean);
  }
  if (cleanRefVideos.length > 0) {
    parameters.referenceVideos = cleanRefVideos;
    if (spec.isSeedance25) {
      parameters.omniReferenceTaskType = 'reference';
    }
  }

  return {
    id: spec.id,
    label: spec.label,
    model: spec.model,
    maxDuration: spec.maxDuration,
    parameters,
  };
}

async function publishVideoGenerationJob({ pool, env = process.env }) {
  if (!env.REDIS_URL) return false;
  const connection = new IORedis(env.REDIS_URL, { maxRetriesPerRequest: null });
  const queue = createBullMqGenerationQueue({
    Queue,
    Worker,
    connection,
    queueName: generationQueueName('video'),
  });
  try {
    await recoverQueuedGenerations({ pool, queue, kind: 'video' });
    return true;
  } finally {
    await queue.close();
    await connection.quit();
  }
}

const WORKSPACE_ASSET_UUID_RE = /^\/api\/assets\/([0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\/download(?:\?|$)/i;

/**
 * Ensures every image asset in Canvas seed folders has a canonical tenant workspace asset URL
 * (`/api/assets/<uuid>/download`) and `workspaceAssetId` so Seedance 2.5 Omni @mentions work
 * out-of-the-box even for external product photos scraped from My Brand.
 */
export async function materializeCanvasSeedFolders({
  workspaceId,
  folders = [],
  db = getPool(),
  fetchImpl = fetch,
}) {
  if (!Array.isArray(folders) || !folders.length) return [];
  const storage = createStorage();
  const out = [];

  for (const folder of folders) {
    const assets = [];
    for (const asset of folder.assets || []) {
      const rawUrl = String(asset?.url || '').trim();
      if (!rawUrl) continue;
      const existingMatch = rawUrl.match(WORKSPACE_ASSET_UUID_RE);
      if (existingMatch) {
        const wsAssetId = asset.workspaceAssetId || existingMatch[1];
        assets.push({
          ...asset,
          url: `/api/assets/${wsAssetId}/download`,
          workspaceAssetId: wsAssetId,
        });
        continue;
      }

      if (/^https?:\/\//i.test(rawUrl) && (asset.mediaType || 'image') === 'image') {
        try {
          const res = await fetchImpl(rawUrl, {
            redirect: 'follow',
            signal: AbortSignal.timeout(8000),
          });
          const ct = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
          if (res.ok && ct.startsWith('image/')) {
            const buf = Buffer.from(await res.arrayBuffer());
            if (buf.length > 0 && buf.length <= 8 * 1024 * 1024) {
              const ext = ct.includes('webp') ? 'webp' : ct.includes('jpeg') || ct.includes('jpg') ? 'jpg' : 'png';
              const filename = (asset.filename || `${folder.tag || 'prop'}.${ext}`).replace(/\.[^.]+$/, `.${ext}`);
              const imported = await importWorkspaceAsset(
                workspaceId,
                { filename, contentType: ct, body: buf },
                storage,
                db,
              );
              assets.push({
                ...asset,
                url: `/api/assets/${imported.asset.id}/download`,
                workspaceAssetId: imported.asset.id,
              });
              continue;
            }
          }
        } catch {
          // Fall back gracefully to raw URL if remote host is unreachable
        }
      }
      assets.push(asset);
    }
    if (assets.length > 0) {
      out.push({ ...folder, assets });
    }
  }
  return out;
}

export async function syncApprovalIntoThreadMessages({ workspaceId, approval, db = getPool() }) {
  if (!approval?.thread_id) return;
  try {
    const thread = await getThread(workspaceId, approval.thread_id, { db });
    if (!thread || !Array.isArray(thread.messages_json)) return;
    let changed = false;
    const nextMessages = thread.messages_json.map((msg) => {
      if (!Array.isArray(msg?.approvalRefs)) return msg;
      let msgChanged = false;
      const updatedRefs = msg.approvalRefs.map((ref) => {
        if (ref?.id === approval.id) {
          msgChanged = true;
          changed = true;
          return approval;
        }
        return ref;
      });
      return msgChanged ? { ...msg, approvalRefs: updatedRefs } : msg;
    });
    if (changed) {
      await updateThread(workspaceId, thread.id, { messages: nextMessages }, { db });
    }
  } catch {
    // non-blocking thread sync
  }
}

function mp3Seconds(bytes) {
  return Math.round(((bytes * 8) / 128000) * 100) / 100;
}

async function readCreditBalance(pool, workspaceId) {
  const result = await pool.query('SELECT balance FROM credit_accounts WHERE workspace_id = $1', [workspaceId]);
  return Number(result.rows[0]?.balance ?? 0);
}

async function chargeCreditsBestEffort(pool, { workspaceId, amount, reason, idempotencyKey, metadata }) {
  const credits = Math.max(0, Math.round(Number(amount) || 0));
  if (!credits) return 0;
  try {
    await appendCreditEntry(pool, { workspaceId, amount: -credits, reason, idempotencyKey, metadata });
    return credits;
  } catch (error) {
    if (error?.message !== 'Insufficient credits') throw error;
    const balance = await readCreditBalance(pool, workspaceId);
    const partial = Math.max(0, Math.floor(balance));
    if (partial > 0) {
      await appendCreditEntry(pool, {
        workspaceId,
        amount: -partial,
        reason,
        idempotencyKey,
        metadata: { ...metadata, partial: true, quotedCredits: credits },
      });
    }
    return partial;
  }
}

// ---------- ROUTINES ----------

export async function listRoutines(workspaceId, { db = getPool() } = {}) {
  const res = await db.query(
    `SELECT * FROM marketing_routines WHERE workspace_id = $1 ORDER BY enabled DESC, updated_at DESC LIMIT 40`,
    [workspaceId],
  );
  return res.rows;
}

export async function createRoutine({
  workspaceId,
  ownerId,
  title,
  prompt,
  cadence = 'weekly',
  scheduleLabel = 'Every Monday · 09:00',
  requireApproval = true,
  db = getPool(),
}) {
  const cleanTitle = String(title || '').trim().slice(0, 140);
  const cleanPrompt = String(prompt || '').trim().slice(0, 2000);
  if (!cleanTitle || !cleanPrompt) {
    throw Object.assign(new Error('Judul dan instruksi routine wajib diisi.'), { status: 400 });
  }
  const cleanCadence = ['daily', 'weekdays', 'weekly', 'manual'].includes(cadence) ? cadence : 'weekly';
  const cleanSchedule = String(scheduleLabel || 'Every Monday · 09:00').trim().slice(0, 80);
  const res = await db.query(
    `INSERT INTO marketing_routines (workspace_id, owner_id, title, prompt, cadence, schedule_label, require_approval)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     RETURNING *`,
    [workspaceId, ownerId, cleanTitle, cleanPrompt, cleanCadence, cleanSchedule, Boolean(requireApproval)],
  );
  return res.rows[0];
}

export async function updateRoutine(workspaceId, routineId, patch = {}, { db = getPool() } = {}) {
  const sets = ['updated_at = now()'];
  const params = [workspaceId, routineId];
  const push = (col, val) => {
    params.push(val);
    sets.push(`${col} = $${params.length}`);
  };
  if (typeof patch.title === 'string' && patch.title.trim()) push('title', patch.title.trim().slice(0, 140));
  if (typeof patch.prompt === 'string' && patch.prompt.trim()) push('prompt', patch.prompt.trim().slice(0, 2000));
  if (['daily', 'weekdays', 'weekly', 'manual'].includes(patch.cadence)) push('cadence', patch.cadence);
  if (typeof patch.scheduleLabel === 'string' && patch.scheduleLabel.trim()) push('schedule_label', patch.scheduleLabel.trim().slice(0, 80));
  if (typeof patch.requireApproval === 'boolean') push('require_approval', patch.requireApproval);
  if (typeof patch.enabled === 'boolean') push('enabled', patch.enabled);
  if (['idle', 'running', 'succeeded', 'failed'].includes(patch.lastStatus)) push('last_status', patch.lastStatus);
  if (patch.lastRunAt) push('last_run_at', patch.lastRunAt);
  if (patch.lastThreadId) push('last_thread_id', patch.lastThreadId);

  const res = await db.query(
    `UPDATE marketing_routines SET ${sets.join(', ')} WHERE workspace_id = $1 AND id = $2 RETURNING *`,
    params,
  );
  return res.rows[0] || null;
}

export async function deleteRoutine(workspaceId, routineId, { db = getPool() } = {}) {
  const res = await db.query(
    `DELETE FROM marketing_routines WHERE workspace_id = $1 AND id = $2 RETURNING id`,
    [workspaceId, routineId],
  );
  return Boolean(res.rows[0]);
}

// ---------- APPROVAL CARDS ----------

export async function listApprovals(workspaceId, { threadId = null, limit = 30, db = getPool() } = {}) {
  const params = [workspaceId];
  let where = 'workspace_id = $1';
  if (threadId) {
    params.push(threadId);
    where += ` AND thread_id = $${params.length}`;
  }
  params.push(Math.min(Math.max(Number(limit) || 30, 1), 100));
  const res = await db.query(
    `SELECT * FROM marketing_approvals WHERE ${where} ORDER BY created_at DESC LIMIT $${params.length}`,
    params,
  );
  return res.rows;
}

export async function createApproval({
  workspaceId,
  threadId = null,
  ownerId,
  actionType,
  title,
  description = '',
  estimatedCredits = 0,
  payload = {},
  db = getPool(),
}) {
  const ALLOWED = new Set([
    'generate_scene_kit',
    'generate_brand_avatar',
    'generate_keyframe',
    'generate_voiceover',
    'generate_music',
    'generate_video',
    'launch_meta_campaign',
    'update_brand',
  ]);
  if (!ALLOWED.has(actionType)) {
    throw Object.assign(new Error(`Tipe approval tidak dikenal: ${actionType}`), { status: 400 });
  }
  const cleanTitle = String(title || 'Confirm Production Action').trim().slice(0, 160);
  const cleanDesc = String(description || '').trim().slice(0, 1000);
  const est = Math.max(0, Math.round(Number(estimatedCredits) || 0));
  const res = await db.query(
    `INSERT INTO marketing_approvals (workspace_id, thread_id, owner_id, action_type, title, description, estimated_credits, payload_json)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)
     RETURNING *`,
    [workspaceId, threadId, ownerId, actionType, cleanTitle, cleanDesc, est, JSON.stringify(payload || {})],
  );
  return res.rows[0];
}

// ---------- REAL MEDIA EXECUTION HELPERS ----------

export async function executeGenerateVoiceover({
  workspaceId,
  userId,
  text,
  voiceId,
  targetSeconds = null,
  db = getPool(),
  env = process.env,
}) {
  const selectedVoice =
    ELEVENLABS_VOICES.find((v) => v.id === voiceId || v.name.toLowerCase() === String(voiceId || '').toLowerCase()) ||
    ELEVENLABS_VOICES[3]; // Liam (energetic) or default
  const audio = validateAudioInput({ type: 'voiceover', voiceId: selectedVoice.id, text });
  const { usd, credits } = await audioCredits(audio, { env });
  const balance = await readCreditBalance(db, workspaceId);
  if (balance < credits) {
    throw Object.assign(new Error(`Kredit workspace tidak cukup (butuh ${credits} kredit, saldo ${balance}).`), { status: 402 });
  }

  const file = await generateElevenLabsAudio(audio, { env });
  const slug = selectedVoice.name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  const imported = await importWorkspaceAsset(
    workspaceId,
    {
      filename: `ad-vo-${slug}-${Date.now()}.mp3`,
      contentType: file.contentType || 'audio/mpeg',
      body: file.body,
      allowAudio: true,
    },
    createStorage(),
    db,
  );
  const charged = await chargeCreditsBestEffort(db, {
    workspaceId,
    amount: credits,
    reason: 'marketing_voiceover',
    idempotencyKey: `mkt-vo:${randomUUID()}`,
    metadata: { model: `elevenlabs/${VOICEOVER_MODEL}`, voiceId: selectedVoice.id, assetId: imported.asset.id, providerCostUsd: usd, userId },
  });

  const seconds = mp3Seconds(file.body.length);
  const wordCount = audio.text.split(/\s+/).filter(Boolean).length;
  const hasDigits = /\d/.test(audio.text);
  let speechCheckNote = `Durasi ${seconds}s (${wordCount} kata) — tempo pas untuk iklan singkat.`;
  if (targetSeconds && seconds > Number(targetSeconds) + 2) {
    speechCheckNote = `Durasi ${seconds}s melebihi target ${targetSeconds}s — disarankan pangkas ${Math.ceil((seconds - targetSeconds) * 2.3)} kata.`;
  } else if (hasDigits) {
    speechCheckNote = `Durasi ${seconds}s (${wordCount} kata) — cek pelafalan angka agar natural.`;
  }

  return {
    mediaType: 'audio',
    subtype: 'voiceover',
    assetId: imported.asset.id,
    url: imported.url,
    voiceName: selectedVoice.name,
    seconds,
    creditsCharged: charged,
    speechCheckNote,
  };
}

export async function executeGenerateMusic({
  workspaceId,
  userId,
  prompt,
  durationSeconds = 25,
  db = getPool(),
  env = process.env,
}) {
  const seconds = Math.min(Math.max(Math.round(Number(durationSeconds) || 25), 10), 60);
  const audio = validateAudioInput({ type: 'music', text: prompt, durationSeconds: seconds, instrumental: true });
  const { usd, credits } = await audioCredits(audio, { env });
  const balance = await readCreditBalance(db, workspaceId);
  if (balance < credits) {
    throw Object.assign(new Error(`Kredit workspace tidak cukup (butuh ${credits} kredit, saldo ${balance}).`), { status: 402 });
  }

  const file = await generateElevenLabsAudio(audio, { env });
  const imported = await importWorkspaceAsset(
    workspaceId,
    {
      filename: `ad-music-${Date.now()}.mp3`,
      contentType: file.contentType || 'audio/mpeg',
      body: file.body,
      allowAudio: true,
    },
    createStorage(),
    db,
  );
  const charged = await chargeCreditsBestEffort(db, {
    workspaceId,
    amount: credits,
    reason: 'marketing_music',
    idempotencyKey: `mkt-music:${randomUUID()}`,
    metadata: { model: `elevenlabs/${MUSIC_MODEL}`, durationSeconds: seconds, assetId: imported.asset.id, providerCostUsd: usd, userId },
  });

  return {
    mediaType: 'audio',
    subtype: 'music',
    assetId: imported.asset.id,
    url: imported.url,
    seconds: mp3Seconds(file.body.length) || seconds,
    creditsCharged: charged,
    prompt,
  };
}

async function downloadImagePayload(output) {
  const url = typeof output === 'string' ? output : output?.url;
  if (!url) throw new Error('Provider tidak mengembalikan gambar.');
  if (url.startsWith('data:')) {
    const m = url.match(/^data:([^;,]+)?;base64,(.+)$/);
    if (!m) throw new Error('Data URL gambar tidak valid.');
    return { body: Buffer.from(m[2], 'base64'), contentType: m[1] || 'image/png' };
  }
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Gagal mengunduh gambar (${res.status}).`);
  return {
    body: Buffer.from(await res.arrayBuffer()),
    contentType: res.headers.get('content-type') || 'image/png',
  };
}

export async function executeGenerateKeyframe({
  workspaceId,
  userId,
  prompt,
  aspectRatio = '9:16',
  model = DEFAULT_KEYFRAME_MODEL,
  referenceImages = [],
  db = getPool(),
}) {
  const balance = await readCreditBalance(db, workspaceId);
  if (balance < DEFAULT_KEYFRAME_CREDITS) {
    throw Object.assign(
      new Error(`Kredit workspace tidak cukup (butuh ${DEFAULT_KEYFRAME_CREDITS} kredit, saldo ${balance}).`),
      { status: 402 },
    );
  }
  const router = createProviderRouter();
  const cleanRefs = Array.isArray(referenceImages)
    ? referenceImages.filter((u) => typeof u === 'string' && /^https?:\/\//i.test(u)).slice(0, 4)
    : [];
  const resolvedModel = resolveImageModelId(model, DEFAULT_KEYFRAME_MODEL);
  const safeAspect = ['9:16', '1:1', '4:5', '16:9', '3:4'].includes(aspectRatio) ? aspectRatio : '9:16';
  const invokeGenerate = (refs) =>
    router.generateImage({
      model: resolvedModel,
      prompt: String(prompt || '').trim(),
      aspectRatio: safeAspect,
      ...(refs.length ? { referenceImages: refs } : {}),
    });
  let result;
  try {
    result = await invokeGenerate(cleanRefs);
  } catch (err) {
    // 1) If external product refs caused failure, retry text-only without broken ref.
    // 2) If transient network/5xx error (e.g. "byteplus image request failed"), retry after brief pause.
    const isTransient = (e) =>
      Number(e?.status) >= 500 || /image request failed|timeout|fetch failed|ECONNRESET|ETIMEDOUT|socket/i.test(String(e?.message || ''));
    if (cleanRefs.length > 0) {
      try {
        result = await invokeGenerate([]);
      } catch (err2) {
        if (isTransient(err2)) {
          await new Promise((r) => setTimeout(r, 1200));
          result = await invokeGenerate([]);
        } else {
          throw err2;
        }
      }
    } else if (isTransient(err)) {
      await new Promise((r) => setTimeout(r, 1200));
      result = await invokeGenerate([]);
    } else {
      throw err;
    }
  }
  const first = result?.outputs?.[0];
  const { body, contentType } = await downloadImagePayload(first);
  const imported = await importWorkspaceAsset(
    workspaceId,
    {
      filename: `ad-keyframe-${Date.now()}.png`,
      contentType,
      body,
    },
    createStorage(),
    db,
  );
  const charged = await chargeCreditsBestEffort(db, {
    workspaceId,
    amount: DEFAULT_KEYFRAME_CREDITS,
    reason: 'marketing_keyframe',
    idempotencyKey: `mkt-kf:${randomUUID()}`,
    metadata: { model, aspectRatio, assetId: imported.asset.id, userId },
  });

  return {
    mediaType: 'image',
    subtype: 'keyframe',
    assetId: imported.asset.id,
    url: imported.url,
    model,
    aspectRatio,
    creditsCharged: charged,
  };
}

const DRAMAGIC_REALISTIC_LOOK =
  'Photorealistic, real photograph / live-action footage: real people with natural skin texture and real proportions, real materials and physically accurate light, shot on a full-frame cinema camera. Not an illustration, not a 3D render, not anime, not a cartoon, not CGI.';

const DRAMAGIC_REALISTIC_SKIN =
  'Unretouched: natural skin texture with visible pores and small imperfections, ordinary believable faces, no beauty filter, no airbrushed, doll-like or idol-like look.';

function stripInternalPromptLabels(text = '') {
  return String(text || '')
    .replace(/\bImperfection\s*First\b/gi, '')
    .replace(/\(\s*\)/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function cleanLocationShotName(label = '', fallback = 'Lokasi') {
  const cleaned = String(label || '')
    .replace(/^(?:Background|Lokasi|Location|Setting|Angle|Shot)\s*[A-Z0-9]+\s*[·:\-–—]\s*/i, '')
    .replace(/\s*·\s*4-Panel Sheet$/i, '')
    .trim();
  return (cleaned || String(fallback || 'Lokasi').trim()).slice(0, 60);
}

/**
 * Builds an exact Dramagic 16:9 Character Reference Sheet prompt (matching director_service/board.py):
 * left 40% upper-body close-up + right 60% full-body front/side/back on a plain light-grey studio
 * background with zero dividing lines, zero room setting/window lighting leak, and explicit
 * photorealistic + unretouched natural skin lock (never anime/3D/CGI).
 */
export function buildImperfectionFirstAvatarPrompt({
  name = 'UGC Creator',
  appearance = '',
  wardrobe = '',
  rawPrompt = '',
} = {}) {
  const cleanCustom = stripInternalPromptLabels(rawPrompt);
  const cleanAppearance = stripInternalPromptLabels(appearance);
  const cleanWardrobe = stripInternalPromptLabels(wardrobe);
  const hasLowerBody = /\b(pants|jeans|trousers|skirt|shorts|dress|leggings|chinos|celana|rok|shoes|sneakers|sepatu)\b/i.test(
    `${cleanWardrobe} ${cleanCustom}`,
  );
  const fullOutfit = cleanWardrobe
    ? `${cleanWardrobe}${hasLowerBody ? '' : ', paired with relaxed everyday jeans/trousers and casual sneakers (complete head-to-toe clothed outfit)'}`
    : 'casual everyday cotton t-shirt, relaxed jeans, and casual sneakers (complete head-to-toe clothed outfit)';

  const characterDesc = [
    cleanCustom || cleanAppearance || 'Ordinary, relatable Indonesian person in their mid-20s, natural dark hair, friendly understated expression, subtle everyday features.',
    `Wardrobe: ${fullOutfit}.`,
  ]
    .filter(Boolean)
    .join(' ');

  return [
    'Character reference sheet, one 16:9 image on a plain light-grey studio background, without dividing lines.',
    'Left, about 40% of the width: an upper-body close-up from the chest up, frontal and at eye level, showing the face, hairstyle, expression, eye contact, upper-body clothing and accessories.',
    'Right, about 60% of the width: the same character full body three times, front view, side view and back view, in a neutral standing pose.',
    'Identical face, proportions, hairstyle, outfit and colours in every view; even soft lighting; only this one character; no windows, no room props, no dividing lines, no text, labels or watermarks.',
    'If a reference portrait is attached, preserve that exact person identity, facial features, skin tone, hair, and age across every view; do not redesign or beautify them.',
    `Character: ${characterDesc}`,
    `Style: ${DRAMAGIC_REALISTIC_LOOK} ${DRAMAGIC_REALISTIC_SKIN}`,
  ].join('\n');
}

export async function executeGenerateBrandAvatar({
  workspaceId,
  userId,
  name = 'Brand Creator',
  description = '',
  appearance = '',
  wardrobe = '',
  voiceStyle = '',
  lighting = '',
  setting = '',
  prompt = '',
  aspectRatio = '16:9',
  model = DEFAULT_KEYFRAME_MODEL,
  db = getPool(),
  deps = {},
}) {
  const cleanName = String(name || 'Brand Creator').trim().slice(0, 100);
  const avatarPrompt = buildImperfectionFirstAvatarPrompt({
    name: cleanName,
    appearance: appearance || description,
    wardrobe,
    setting,
    lighting,
    rawPrompt: prompt,
  });

  const genKeyframe = deps.executeGenerateKeyframe || executeGenerateKeyframe;
  const resolvedAspect = ['16:9', '3:4', '9:16', '1:1', '4:5'].includes(aspectRatio) ? aspectRatio : '16:9';
  const primaryModel = resolveImageModelId(model, DEFAULT_AVATAR_MODEL);
  let generated;
  try {
    generated = await genKeyframe({
      workspaceId,
      userId,
      prompt: avatarPrompt,
      aspectRatio: resolvedAspect,
      model: primaryModel,
      db,
    });
  } catch (err) {
    // Graceful fallback to Seedream if Nano Banana Pro / Google Gemini image endpoint is unavailable
    if (primaryModel !== DEFAULT_KEYFRAME_MODEL && !deps.executeGenerateKeyframe) {
      generated = await genKeyframe({
        workspaceId,
        userId,
        prompt: avatarPrompt,
        aspectRatio: resolvedAspect,
        model: DEFAULT_KEYFRAME_MODEL,
        db,
      });
    } else {
      throw err;
    }
  }

  const canonicalUrl = generated.assetId
    ? `/api/assets/${generated.assetId}/download?workspace_id=${encodeURIComponent(workspaceId)}`
    : generated.url;

  const fullDescription = [
    String(description || appearance || '').trim(),
    wardrobe ? `Wardrobe: ${wardrobe}` : '',
    voiceStyle ? `Gaya bicara: ${voiceStyle}` : '',
    lighting ? `Lighting: ${lighting}` : '',
    setting ? `Setting: ${setting}` : '',
  ]
    .filter(Boolean)
    .join(' · ')
    .slice(0, 580);

  // Save directly into My Brand (brandKit.avatars + Ad Agent History entry)
  const loadBrand = deps.getWorkspaceBrandKit || getWorkspaceBrandKit;
  const saveBrand = deps.saveWorkspaceBrandKit || saveWorkspaceBrandKit;
  const existing = (await loadBrand(db, workspaceId)) || {};
  const currentAvatars = Array.isArray(existing.avatars) ? [...existing.avatars] : [];
  const existingIdx = currentAvatars.findIndex(
    (a) => String(a?.name || '').trim().toLowerCase() === cleanName.toLowerCase(),
  );
  const avatarEntry = {
    id: existingIdx >= 0 ? currentAvatars[existingIdx].id : `avatar-${Date.now()}`,
    name: cleanName,
    description: fullDescription || 'UGC Brand Creator (Imperfection First)',
    tag: 'UGC Avatar',
    imageUrl: canonicalUrl,
    assetId: generated.assetId || '',
    wardrobe: String(wardrobe || '').slice(0, 300),
    voiceStyle: String(voiceStyle || '').slice(0, 300),
    lighting: String(lighting || '').slice(0, 300),
    setting: String(setting || '').slice(0, 300),
    referenceSheet: {
      assetId: generated.assetId || '',
      imageUrl: canonicalUrl,
      model: generated.model || primaryModel,
      createdAt: new Date().toISOString(),
    },
  };
  if (existingIdx >= 0) currentAvatars[existingIdx] = avatarEntry;
  else currentAvatars.unshift(avatarEntry);

  const historyEntry = {
    id: `hist-avatar-${Date.now()}`,
    actorType: 'agent',
    actorName: 'Ad Agent',
    source: 'AI Marketing Chat',
    createdAt: new Date().toISOString(),
    pages: [
      {
        targetType: 'section',
        targetId: 'avatars',
        title: `Avatars · ${cleanName}`,
        summary: `Generated & saved UGC Avatar "${cleanName}" (Imperfection First) to My Brand`,
      },
    ],
  };

  const nextBrand = validateBrandKit({
    ...buildBaseBrandKit(existing),
    avatars: currentAvatars,
    history: [historyEntry, ...(Array.isArray(existing.history) ? existing.history : [])].slice(0, 50),
  });
  await saveBrand(db, { workspaceId, userId, data: nextBrand });

  return {
    mediaType: 'avatar',
    subtype: 'brand_avatar',
    engine: 'character-reference-sheet',
    modelLabel: generated.model || primaryModel,
    assetId: generated.assetId,
    url: canonicalUrl,
    name: cleanName,
    description: avatarEntry.description,
    wardrobe: avatarEntry.wardrobe,
    voiceStyle: avatarEntry.voiceStyle,
    lighting: avatarEntry.lighting,
    setting: avatarEntry.setting,
    savedToMyBrand: true,
    model: generated.model || primaryModel,
    aspectRatio: generated.aspectRatio || aspectRatio,
    creditsCharged: generated.creditsCharged || DEFAULT_KEYFRAME_CREDITS,
  };
}

// ---------- PRE-PRODUCTION SCENE KIT (16:9 REFERENCE SHEETS: CHARACTER + LOCATION 2x2 + PROP SHEETS) ----------

export function buildImperfectionFirstLocationPrompt({
  name = 'Indoor Room',
  description = '',
  angleLabel = '',
  rawPrompt = '',
} = {}) {
  const custom = stripInternalPromptLabels(rawPrompt);
  const locDesc = custom || `${name}${description ? ` (${stripInternalPromptLabels(description)})` : ''}${angleLabel ? ` — ${angleLabel}` : ''}`;
  return [
    'Location reference sheet, one 16:9 image in four panels of the same place: top left the front view, centred and complete; top right a top-down view of the whole layout from high above; bottom left the reverse view from behind; bottom right a side view.',
    'The same place, lighting, colours and time of day in all four panels. Only the place and its fixed furniture: no people, no animals, nothing that moves on its own, no effects.',
    'Straight lines stay straight, the horizon level and verticals vertical: no fisheye, no barrel distortion, no curvature. No text, labels or watermarks.',
    `Location: ${locDesc}.`,
    `Style: ${DRAMAGIC_REALISTIC_LOOK}`,
  ].join('\n');
}

export function buildImperfectionFirstSubPropPrompt({
  productName = 'Product',
  propLabel = '',
  rawPrompt = '',
} = {}) {
  const custom = stripInternalPromptLabels(rawPrompt);
  const propDesc = custom || `${productName}${propLabel ? ` — ${stripInternalPromptLabels(propLabel)}` : ''}`;
  return [
    'Prop / product reference sheet, one 16:9 image on a plain light-grey studio background. The object alone: front, side, back and three-quarter views, plus a close-up of materials, details and any branding.',
    'Preserve exact original product packaging, colours, typography, and shape faithfully if a reference image is attached.',
    'No people, no hands, no body parts, no mannequins. Identical shape, scale, colours and finish in every view; soft even lighting; no text, labels or watermarks.',
    `Object: ${propDesc}.`,
    `Style: ${DRAMAGIC_REALISTIC_LOOK}`,
  ].join('\n');
}

export function buildImperfectionFirstInUseSubPropPrompt({
  productName = 'Product',
  propLabel = '',
  rawPrompt = '',
} = {}) {
  const custom = String(rawPrompt || '').trim();
  const propDesc = custom || `${productName}${propLabel ? ` — ${propLabel}` : ''}`;
  return [
    'Product-in-use reference sheet, one 16:9 image with two clean side-by-side views on a natural lived-in surface.',
    'Left view: the exact product alone, front-facing with packaging clearly visible. Right view: a close-up of the product being used exactly as described, with only the necessary hands or forearms in frame; never show a face or additional person.',
    'Preserve the exact original packaging, colours, typography, shape, and branding faithfully if a reference image is attached. Keep the product as the clear focus; photorealistic natural light and real material texture.',
    `Product and action: ${propDesc}.`,
    'STRICTLY AVOID: faces, extra people, changed branding, invented labels, floating CGI, callout text, watermarks.',
  ].join(' ');
}

export async function executeGenerateSceneKit({
  workspaceId,
  userId,
  sceneKit = {},
  heroProductName = '',
  heroProductImageUrl = '',
  aspectRatio = '16:9',
  db = getPool(),
  deps = {},
  onProgress = async () => {},
}) {
  const kit = sceneKit && typeof sceneKit === 'object' ? sceneKit : {};
  const genKeyframe = deps.executeGenerateKeyframe || executeGenerateKeyframe;
  const loadBrand = deps.getWorkspaceBrandKit || getWorkspaceBrandKit;
  const saveBrand = deps.saveWorkspaceBrandKit || saveWorkspaceBrandKit;
  const existingBrand = await loadBrand(db, workspaceId).catch(() => ({})) || {};
  const brandAvatars = Array.isArray(existingBrand.avatars) ? existingBrand.avatars : [];
  const requestedAvatar = kit.avatar && typeof kit.avatar === 'object' ? kit.avatar : null;
  const savedAvatar = requestedAvatar
    ? brandAvatars.find((avatar) => (requestedAvatar.avatarId && avatar.id === requestedAvatar.avatarId)
      || (requestedAvatar.id && avatar.id === requestedAvatar.id)
      || (requestedAvatar.name && String(avatar.name || '').trim().toLowerCase() === String(requestedAvatar.name).trim().toLowerCase())) || null
    : brandAvatars.find((avatar) => avatar && (avatar.imageUrl || avatar.assetId || avatar.referenceSheet?.imageUrl || avatar.referenceSheet?.assetId)) || null;
  const avatarProfile = savedAvatar || requestedAvatar;
  const avatarNeedsSheet = Boolean(avatarProfile && !(avatarProfile.referenceSheet?.assetId || avatarProfile.referenceSheet?.imageUrl || avatarProfile.referenceSheet?.url));
  const sheetAspect = '16:9';

  const MAX_TOTAL_IMAGES = 9;
  let generatedCount = 0;
  const totalPlanned = Math.min(MAX_TOTAL_IMAGES,
    (avatarNeedsSheet ? 1 : 0)
    + (Array.isArray(kit.location?.shots) && kit.location.shots.length ? Math.min(5, kit.location.shots.length) : (kit.location ? 1 : 0))
    + Math.min(3, Array.isArray(kit.productSubProps?.shots) ? kit.productSubProps.shots.length : Array.isArray(kit.productSubProps) ? kit.productSubProps.length : 0)
    + Math.min(2, Array.isArray(kit.extraProps) ? kit.extraProps.length : 0));
  const reportProgress = async (label) => {
    try {
      await onProgress({
        mediaType: 'scene_kit', jobStatus: 'processing', progress: totalPlanned ? Math.round((generatedCount / totalPlanned) * 100) : 0,
        completedAssets: generatedCount, totalAssets: totalPlanned, progressLabel: `${label} · aset ${Math.min(generatedCount + 1, totalPlanned)} dari ${totalPlanned}`,
      });
    } catch {}
  };
  let totalCredits = 0;
  const warnings = [];

  // 1. Reuse or create a Seedream character sheet for the chosen My Brand avatar.
  let avatarResult = null;
  if (avatarProfile) {
    try {
      const avName = String(avatarProfile.name || 'Brand Creator').trim();
      let refSheet = savedAvatar?.referenceSheet || null;
      let sheetAssetId = String(refSheet?.assetId || '').trim();
      let sheetUrl = String(refSheet?.imageUrl || refSheet?.url || '').trim();
      if (sheetAssetId && !sheetUrl) sheetUrl = `/api/assets/${encodeURIComponent(sheetAssetId)}/download?workspace_id=${encodeURIComponent(workspaceId)}`;
      if (!sheetAssetId && !sheetUrl) {
        await reportProgress('Membuat reference sheet karakter');
        let sourceImageUrl = /^https?:\/\//i.test(String(avatarProfile.imageUrl || '')) ? avatarProfile.imageUrl : '';
        const sourceAssetId = String(avatarProfile.assetId || String(avatarProfile.imageUrl || '').match(/\/api\/assets\/([^/]+)\/download/)?.[1] || '').trim();
        if (!sourceImageUrl && sourceAssetId && typeof db?.query === 'function') {
          try {
            const sourceRes = await db.query('SELECT storage_key FROM assets WHERE workspace_id = $1 AND id = $2 LIMIT 1', [workspaceId, sourceAssetId]);
            if (sourceRes.rows[0]?.storage_key) {
              const storage = (deps.createStorage || createStorage)();
              const download = await storage.createDownloadUrl({ key: sourceRes.rows[0].storage_key, expiresInSeconds: 900 });
              if (/^https?:\/\//i.test(download?.url || '')) sourceImageUrl = download.url;
            }
          } catch {}
        }
        if (savedAvatar && (savedAvatar.imageUrl || savedAvatar.assetId) && !sourceImageUrl) {
          throw new Error(`Foto sumber avatar ${avName} belum bisa diakses untuk membuat reference sheet.`);
        }
        const sheetPrompt = buildImperfectionFirstAvatarPrompt({
          name: avName,
          appearance: avatarProfile.appearance || avatarProfile.description || '',
          wardrobe: avatarProfile.wardrobe || '',
          setting: avatarProfile.setting || '',
          lighting: avatarProfile.lighting || '',
          rawPrompt: avatarProfile.prompt || '',
        });
        const generated = await genKeyframe({
          workspaceId, userId, prompt: sheetPrompt, aspectRatio: sheetAspect, model: DEFAULT_KEYFRAME_MODEL,
          referenceImages: sourceImageUrl ? [sourceImageUrl] : [], db,
        });
        generatedCount += 1;
        totalCredits += Number(generated.creditsCharged || DEFAULT_KEYFRAME_CREDITS);
        sheetAssetId = generated.assetId || '';
        sheetUrl = sheetAssetId
          ? `/api/assets/${encodeURIComponent(sheetAssetId)}/download?workspace_id=${encodeURIComponent(workspaceId)}`
          : generated.url;
        refSheet = { assetId: sheetAssetId, imageUrl: sheetUrl, model: generated.model || DEFAULT_KEYFRAME_MODEL, createdAt: new Date().toISOString() };

        const savedEntry = {
          ...(savedAvatar || {}),
          id: savedAvatar?.id || `avatar-${Date.now()}`,
          name: avName,
          description: String(avatarProfile.description || avatarProfile.appearance || 'UGC Brand Creator').slice(0, 600),
          tag: savedAvatar?.tag || 'UGC Avatar',
          ...(!savedAvatar ? { imageUrl: sheetUrl, ...(sheetAssetId ? { assetId: sheetAssetId } : {}) } : {}),
          referenceSheet: refSheet,
          wardrobe: String(avatarProfile.wardrobe || '').slice(0, 300),
          voiceStyle: String(avatarProfile.voiceStyle || '').slice(0, 300),
          lighting: String(avatarProfile.lighting || '').slice(0, 300),
          setting: String(avatarProfile.setting || '').slice(0, 300),
        };
        const nextAvatars = savedAvatar
          ? brandAvatars.map((avatar) => avatar.id === savedAvatar.id ? savedEntry : avatar)
          : [savedEntry, ...brandAvatars];
        const nextBrand = validateBrandKit({ ...buildBaseBrandKit(existingBrand), avatars: nextAvatars });
        await saveBrand(db, { workspaceId, userId, data: nextBrand });
      }
      const canonicalSheetUrl = sheetAssetId
        ? `/api/assets/${encodeURIComponent(sheetAssetId)}/download?workspace_id=${encodeURIComponent(workspaceId)}`
        : sheetUrl;
      avatarResult = {
        name: avName,
        tag: avName.replace(/[^\w]+/g, '-').replace(/^-+|-+$/g, ''),
        url: canonicalSheetUrl,
        assetId: sheetAssetId,
        description: avatarProfile.description || avatarProfile.appearance || '',
        savedToMyBrand: true,
        reusedFromMyBrand: Boolean(savedAvatar),
        modelLabel: refSheet?.model || DEFAULT_KEYFRAME_MODEL,
        sheetType: 'character_sheet',
      };
    } catch (err) {
      if (Number(err?.status) === 402) throw err;
      warnings.push(`Avatar gagal: ${err?.message || 'error'}`);
    }
  }

  // 2. Location Reference Sheets (16:9 4-panel 2x2 grids — stored under ONE Location folder in Canvas)
  let locationResult = null;
  if (kit.location && typeof kit.location === 'object' && (kit.location.name || Array.isArray(kit.location.shots))) {
    const locName = String(kit.location.name || 'Lokasi Syuting').trim().slice(0, 60);
    const locDesc = String(kit.location.description || '').trim().slice(0, 240);
    const rawShots = Array.isArray(kit.location.shots) && kit.location.shots.length
      ? kit.location.shots
      : [{ label: `${locName} · 4-Panel Sheet`, prompt: kit.location.prompt || locDesc || locName }];

    const locAssets = [];
    const usedLocTags = new Set();
    for (const shot of rawShots.slice(0, 5)) {
      if (generatedCount >= MAX_TOTAL_IMAGES) break;
      const label = String(shot?.label || `Location Sheet ${String.fromCharCode(65 + locAssets.length)}`).trim().slice(0, 60);
      const shotShortName = cleanLocationShotName(label, locName);
      let shotTag = shotShortName.replace(/[^\w]+/g, '-').replace(/^-+|-+$/g, '') || `Location-${locAssets.length + 1}`;
      if (usedLocTags.has(shotTag.toLowerCase())) {
        shotTag = `${shotTag}-${locAssets.length + 1}`;
      }
      usedLocTags.add(shotTag.toLowerCase());
      const locPrompt = buildImperfectionFirstLocationPrompt({
        name: shotShortName,
        description: locDesc,
        angleLabel: label,
        rawPrompt: shot?.prompt || '',
      });
      try {
        await reportProgress(`Membuat lokasi ${label}`);
        const res = await genKeyframe({
          workspaceId,
          userId,
          prompt: locPrompt,
          aspectRatio: sheetAspect,
          model: DEFAULT_KEYFRAME_MODEL,
          db,
        });
        generatedCount += 1;
        locAssets.push({
          label,
          name: shotShortName,
          tag: shotTag,
          url: res.assetId ? `/api/assets/${res.assetId}/download?workspace_id=${encodeURIComponent(workspaceId)}` : res.url,
          assetId: res.assetId || '',
          sheetType: 'location_sheet',
        });
        totalCredits += Number(res.creditsCharged || DEFAULT_KEYFRAME_CREDITS);
      } catch (err) {
        if (Number(err?.status) === 402) throw err;
        warnings.push(`${label} gagal: ${err?.message || 'error'}`);
      }
    }
    if (locAssets.length > 0) {
      locationResult = {
        name: locName,
        tag: locName.replace(/[^\w]+/g, '-').replace(/^-+|-+$/g, ''),
        description: locDesc || `Location 4-panel reference sheets (${locAssets.length})`,
        assets: locAssets,
      };
    }
  }

  // 3. Hero Product Reference Sheets (16:9 multi-view) -> merged into Hero Product folder!
  let productSubPropsResult = null;
  const subPropShots = Array.isArray(kit.productSubProps?.shots)
    ? kit.productSubProps.shots
    : Array.isArray(kit.productSubProps)
      ? kit.productSubProps
      : [];
  const resolvedProductName = String(kit.productSubProps?.productName || kit.productName || heroProductName || 'Hero Product').trim().slice(0, 60);
  const refImg = String(kit.productSubProps?.referenceImageUrl || heroProductImageUrl || '').trim();
  const refImages = /^https?:\/\//i.test(refImg) ? [refImg] : [];

  if (subPropShots.length > 0) {
    const subAssets = [];
    for (const shot of subPropShots.slice(0, 3)) {
      if (generatedCount >= MAX_TOTAL_IMAGES) break;
      const label = String(shot?.label || `Prop Sheet ${String.fromCharCode(66 + subAssets.length)}`).trim().slice(0, 60);
      const inUse = shot?.inUse === true;
      const subPrompt = (inUse ? buildImperfectionFirstInUseSubPropPrompt : buildImperfectionFirstSubPropPrompt)({
        productName: resolvedProductName,
        propLabel: label,
        rawPrompt: shot?.prompt || '',
      });
      try {
        await reportProgress(`Membuat referensi produk ${label}`);
        const res = await genKeyframe({
          workspaceId,
          userId,
          prompt: subPrompt,
          aspectRatio: sheetAspect,
          model: DEFAULT_KEYFRAME_MODEL,
          referenceImages: refImages,
          db,
        });
        generatedCount += 1;
        subAssets.push({
          label,
          url: res.assetId ? `/api/assets/${res.assetId}/download?workspace_id=${encodeURIComponent(workspaceId)}` : res.url,
          assetId: res.assetId || '',
          sheetType: inUse ? 'prop_in_use' : 'prop_sheet',
        });
        totalCredits += Number(res.creditsCharged || DEFAULT_KEYFRAME_CREDITS);
      } catch (err) {
        if (Number(err?.status) === 402) throw err;
        warnings.push(`${label} gagal: ${err?.message || 'error'}`);
      }
    }
    if (subAssets.length > 0) {
      productSubPropsResult = {
        productName: resolvedProductName,
        tag: resolvedProductName.replace(/[^\w]+/g, '-').replace(/^-+|-+$/g, ''),
        assets: subAssets,
      };
    }
  }

  // 4. Optional Standalone Extra Prop Reference Sheets (16:9 multi-view) -> own mentionable Props folders!
  const extraPropsResult = [];
  const rawExtraProps = Array.isArray(kit.extraProps) ? kit.extraProps : [];
  for (const prop of rawExtraProps.slice(0, 2)) {
    if (generatedCount >= MAX_TOTAL_IMAGES) break;
    const pName = String(prop?.name || '').trim().slice(0, 60);
    if (!pName) continue;
    const pPrompt = buildImperfectionFirstSubPropPrompt({
      productName: pName,
      propLabel: prop.description || '',
      rawPrompt: prop.prompt || '',
    });
    try {
      await reportProgress(`Membuat properti ${pName}`);
      const res = await genKeyframe({
        workspaceId,
        userId,
        prompt: pPrompt,
        aspectRatio: sheetAspect,
        model: DEFAULT_KEYFRAME_MODEL,
        db,
      });
      generatedCount += 1;
      extraPropsResult.push({
        name: pName,
        tag: pName.replace(/[^\w]+/g, '-').replace(/^-+|-+$/g, ''),
        description: String(prop.description || `Prop Reference Sheet: ${pName}`).slice(0, 200),
        url: res.assetId ? `/api/assets/${res.assetId}/download?workspace_id=${encodeURIComponent(workspaceId)}` : res.url,
        assetId: res.assetId || '',
        sheetType: 'prop_sheet',
      });
      totalCredits += Number(res.creditsCharged || DEFAULT_KEYFRAME_CREDITS);
    } catch (err) {
      if (Number(err?.status) === 402) throw err;
      warnings.push(`Prop ${pName} gagal: ${err?.message || 'error'}`);
    }
  }

  if (generatedCount === 0 && warnings.length > 0) {
    throw new Error(warnings[0]);
  }

  try {
    await onProgress({ mediaType: 'scene_kit', jobStatus: 'processing', progress: 100, completedAssets: generatedCount, totalAssets: generatedCount, progressLabel: 'Semua aset siap' });
  } catch {}

  return {
    mediaType: 'scene_kit',
    subtype: 'preproduction_pack',
    avatar: avatarResult,
    location: locationResult,
    productSubProps: productSubPropsResult,
    extraProps: extraPropsResult,
    totalAssets: generatedCount,
    creditsCharged: totalCredits,
    ...(warnings.length ? { warnings } : {}),
  };
}

// ---------- MY BRAND AGENT UPDATE ----------

export async function updateMyBrandFromAgent({
  workspaceId,
  userId,
  summary = 'Updated by Ad Agent',
  fieldPatch = {},
  subpage = null,
  db = getPool(),
}) {
  const existing = (await getWorkspaceBrandKit(db, workspaceId)) || {};
  const next = {
    ...buildBaseBrandKit(existing),
    subpages: Array.isArray(existing.subpages) ? [...existing.subpages] : [],
    history: Array.isArray(existing.history) ? [...existing.history] : [],
  };

  const updatedPages = [];

  // Apply safe text/array field patches
  const ALLOWED_TEXT = new Set(['about', 'category', 'positioning', 'tone', 'compareAgainst', 'leadWith', 'disclaimer']);
  const ALLOWED_ARRAY = new Set(['audience', 'sellingPoints', 'claimsToAvoid', 'competitors', 'glossary', 'products']);
  for (const [k, v] of Object.entries(fieldPatch || {})) {
    if (ALLOWED_TEXT.has(k) && typeof v === 'string' && v.trim()) {
      next[k] = v.trim();
      updatedPages.push({ targetType: 'section', targetId: k === 'compareAgainst' ? 'competitors' : k === 'leadWith' ? 'products' : k === 'tone' || k === 'disclaimer' ? 'messaging' : 'overview', title: k, summary });
    } else if (ALLOWED_ARRAY.has(k) && Array.isArray(v) && v.length) {
      const current = Array.isArray(next[k]) ? next[k] : [];
      const merged = [...current];
      for (const item of v) {
        const s = String(item || '').trim();
        if (s && !merged.some((x) => x.toLowerCase() === s.toLowerCase())) merged.push(s);
      }
      next[k] = merged;
      const secId = k === 'sellingPoints' || k === 'claimsToAvoid' || k === 'glossary' ? 'messaging' : k;
      updatedPages.push({ targetType: 'section', targetId: secId, title: secId.charAt(0).toUpperCase() + secId.slice(1), summary });
    }
  }

  // Upsert subpage (product or competitor)
  if (subpage && typeof subpage === 'object' && String(subpage.title || '').trim()) {
    const title = String(subpage.title).trim();
    const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || `page-${Date.now()}`;
    const parent = ['products', 'competitors', 'overview', 'audience', 'messaging', 'custom'].includes(subpage.parent)
      ? subpage.parent
      : 'competitors';
    const idx = next.subpages.findIndex(
      (p) => p.parent === parent && String(p.title || '').trim().toLowerCase() === title.toLowerCase(),
    );
    const id = idx >= 0 ? next.subpages[idx].id : `sub-${parent}-${slug}`;
    const newSub = {
      id,
      slug,
      parent,
      title,
      subtitle: String(subpage.subtitle || (idx >= 0 ? next.subpages[idx].subtitle : '') || '').slice(0, 240),
      url: String(subpage.url || (idx >= 0 ? next.subpages[idx].url : '') || '').slice(0, 500),
      imageUrl: String(subpage.imageUrl || (idx >= 0 ? next.subpages[idx].imageUrl : '') || '').slice(0, 800),
      blocks: Array.isArray(subpage.blocks) && subpage.blocks.length ? subpage.blocks : idx >= 0 ? next.subpages[idx].blocks : [],
    };
    if (idx >= 0) next.subpages[idx] = newSub;
    else next.subpages.push(newSub);
    updatedPages.push({ targetType: 'subpage', targetId: id, title, summary });
  }

  const historyEntry = {
    id: `hist-agent-${Date.now()}`,
    actorType: 'agent',
    actorName: 'Ad Agent',
    source: 'AI Marketing Chat',
    createdAt: new Date().toISOString(),
    pages: updatedPages.length
      ? updatedPages
      : [{ targetType: 'section', targetId: 'overview', title: 'Overview', summary }],
  };
  next.history = [historyEntry, ...next.history].slice(0, 50);

  const validated = validateBrandKit(next);
  await saveWorkspaceBrandKit(db, { workspaceId, userId, data: validated });
  return { ok: true, updatedPages, historyEntry };
}

// ---------- AD ACCOUNT DIAGNOSTICS ----------

export async function auditWorkspaceAdAccounts({ workspaceId, period = 'last_7d', db = getPool(), env = process.env }) {
  const safePeriod = ['last_7d', 'last_30d', 'this_month'].includes(period) ? period : 'last_7d';
  const report = { period: safePeriod, metaAccounts: [], tiktokAccounts: [], integrations: [], notes: [] };

  try {
    const intRes = await db.query(
      `SELECT provider, display_name, status FROM workspace_integrations WHERE workspace_id = $1 AND status = 'connected'`,
      [workspaceId],
    );
    report.integrations = intRes.rows || [];
  } catch {}

  try {
    const saRes = await db.query(
      `SELECT id, provider, display_name, status, profile_data FROM social_accounts WHERE workspace_id = $1 AND status = 'connected' LIMIT 10`,
      [workspaceId],
    );
    for (const acc of saRes.rows || []) {
      if (acc.provider === 'tiktok') {
        report.tiktokAccounts.push({
          id: acc.id,
          name: acc.display_name || 'TikTok Account',
          stats: acc.profile_data || {},
        });
      }
    }
  } catch {}

  try {
    const metaAccRes = await db.query(
      `SELECT id, name, currency, status FROM meta_ad_accounts WHERE workspace_id = $1 LIMIT 5`,
      [workspaceId],
    );
    for (const acc of metaAccRes.rows || []) {
      try {
        const [insights, campaigns] = await Promise.all([
          readMetaAdInsights(db, { workspaceId, accountId: acc.id, period: safePeriod }, env).catch(() => null),
          readMetaCampaigns(db, { workspaceId, accountId: acc.id, period: safePeriod }, env).catch(() => null),
        ]);
        report.metaAccounts.push({
          id: acc.id,
          name: acc.name,
          currency: acc.currency,
          insights: insights?.rows?.[0] || null,
          campaigns: (campaigns?.campaigns || []).slice(0, 12),
        });
      } catch (err) {
        report.notes.push(`Meta account ${acc.name}: ${err.message}`);
      }
    }
  } catch {
    // meta_ad_accounts table or credentials not configured yet
  }

  if (!report.metaAccounts.length && !report.tiktokAccounts.length) {
    report.notes.push(
      'Belum ada akun Meta Ads atau TikTok yang terhubung di Integrations (/studio/accounts). User bisa menghubungkan akun untuk audit ROAS/CPA/CTR real.',
    );
  }
  return report;
}

export async function executeGenerateVideo({
  workspaceId,
  userId,
  approvalId,
  prompt,
  videoModel = 'seedance-2.5',
  duration,
  durationSeconds,
  aspectRatio = '9:16',
  resolution,
  generateAudio = true,
  firstFrameUrl = '',
  referenceImages = [],
  db = getPool(),
  env = process.env,
  deps = {},
}) {
  const cleanPrompt = String(prompt || '').trim();
  if (!cleanPrompt) throw Object.assign(new Error('Prompt video tidak boleh kosong.'), { status: 400 });

  const spec = resolveMarketingVideoSpec({
    videoModel,
    duration,
    durationSeconds,
    aspectRatio,
    resolution,
    generateAudio,
    firstFrameUrl,
    referenceImages,
  });

  const reserve = deps.reserve || createImageGenerationJobWithReservation;
  const publish = deps.publish || publishVideoGenerationJob;
  const idempotencyKey = `mkt-vid:${approvalId || randomUUID()}`;

  const generation = await reserve(
    db,
    workspaceId,
    {
      kind: 'video',
      prompt: cleanPrompt,
      model: spec.model,
      parameters: spec.parameters,
      idempotencyKey,
    },
    { userId },
  );

  try {
    await publish({ pool: db, env });
  } catch (err) {
    console.error('[marketing] video_generation_publish_deferred', generation?.id, err?.message);
  }

  return {
    mediaType: 'video_job',
    generationId: generation.id,
    jobStatus: generation.status || 'queued',
    progress: Number(generation.progress || 0),
    videoModel: spec.id,
    videoModelLabel: spec.label,
    providerModel: spec.model,
    prompt: cleanPrompt,
    aspectRatio: spec.parameters.aspectRatio,
    duration: spec.parameters.duration,
    resolution: spec.parameters.resolution || '720p',
    generateAudio: spec.parameters.generateAudio ?? false,
    estimatedCredits: Number(generation.estimated_cost || DEFAULT_VIDEO_ESTIMATED_CREDITS),
    studioUrl: `/studio/video?prompt=${encodeURIComponent(cleanPrompt.slice(0, 1200))}`,
  };
}

export async function executeGenerateMultiClipVideo({
  workspaceId,
  userId,
  approvalId,
  segments = [],
  executionMode = 'independent',
  videoModel = 'seedance-2.5',
  aspectRatio = '9:16',
  resolution,
  generateAudio = true,
  firstFrameUrl = '',
  referenceImages = [],
  db = getPool(),
  env = process.env,
  deps = {},
}) {
  if (!Array.isArray(segments) || segments.length < 2) {
    throw Object.assign(new Error('Minimal 2 segmen diperlukan untuk multi-clip auto-stitch.'), { status: 400 });
  }
  const reserve = deps.reserve || createImageGenerationJobWithReservation;
  const publish = deps.publish || publishVideoGenerationJob;
  const safeMode = executionMode === 'chained' ? 'chained' : 'independent';

  const clips = [];
  let totalCredits = 0;
  let totalDuration = 0;
  let firstSpec = null;

  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i];
    const segPrompt = String(seg?.prompt || seg?.visualPrompt || '').trim();
    if (!segPrompt) continue;
    const spec = resolveMarketingVideoSpec({
      videoModel,
      durationSeconds: seg.durationSeconds || seg.duration || 18,
      aspectRatio,
      resolution,
      generateAudio,
      firstFrameUrl: i === 0 ? firstFrameUrl : '',
      referenceImages,
    });
    if (!firstSpec) firstSpec = spec;
    const dur = Number(spec.parameters.duration || 18);
    totalDuration += dur;

    // In chained mode, reserve & queue Part 1 immediately; Parts 2..N wait for the previous clip's
    // rendered video so it can be injected as `reference_video` (locking voice timbre & camera vibe!).
    if (safeMode === 'chained' && clips.length > 0) {
      clips.push({
        index: clips.length,
        title: String(seg.title || `Part ${clips.length + 1}`).slice(0, 90),
        duration: dur,
        prompt: segPrompt,
        generationId: null,
        jobStatus: 'waiting_chain',
        progress: 0,
        estimatedCredits: 0,
      });
      continue;
    }

    const generation = await reserve(
      db,
      workspaceId,
      {
        kind: 'video',
        prompt: segPrompt,
        model: spec.model,
        parameters: spec.parameters,
        idempotencyKey: `mkt-vid:${approvalId || randomUUID()}:part-${clips.length + 1}`,
      },
      { userId },
    );
    const est = Number(generation.estimated_cost || DEFAULT_VIDEO_ESTIMATED_CREDITS);
    totalCredits += est;
    clips.push({
      index: clips.length,
      title: String(seg.title || `Part ${clips.length + 1}`).slice(0, 90),
      duration: dur,
      prompt: segPrompt,
      generationId: generation.id,
      jobStatus: generation.status || 'queued',
      progress: Number(generation.progress || 0),
      estimatedCredits: est,
    });
  }

  if (!clips.length) {
    throw Object.assign(new Error('Tidak ada prompt segmen video yang valid.'), { status: 400 });
  }

  try {
    await publish({ pool: db, env });
  } catch (err) {
    console.error('[marketing] multi_clip_video_publish_deferred', approvalId, err?.message);
  }

  return {
    mediaType: 'video_batch_job',
    executionMode: safeMode,
    userId,
    referenceImages,
    stitched: false,
    stitching: false,
    totalClips: clips.length,
    totalDuration,
    duration: totalDuration,
    jobStatus: 'queued',
    progress: 0,
    videoModel: firstSpec?.id || videoModel,
    videoModelLabel: firstSpec?.label || videoModel,
    providerModel: firstSpec?.model || videoModel,
    aspectRatio: firstSpec?.parameters?.aspectRatio || aspectRatio,
    resolution: firstSpec?.parameters?.resolution || resolution || '720p',
    generateAudio: firstSpec?.parameters?.generateAudio ?? generateAudio,
    estimatedCredits: safeMode === 'chained' ? totalCredits * clips.length : totalCredits,
    clips,
  };
}

async function fetchClipBuffer({ workspaceId, assetId, fallbackUrl, storage, fetchImpl = fetch }) {
  let targetUrl = fallbackUrl || '';
  if (assetId) {
    try {
      const dl = await createAssetDownload(workspaceId, assetId, storage);
      if (dl?.url) targetUrl = dl.url;
    } catch {}
  }
  if (!targetUrl || !/^https?:\/\//i.test(targetUrl)) {
    throw new Error(`URL unduhan klip (${assetId || 'unknown'}) tidak tersedia.`);
  }
  const res = await fetchImpl(targetUrl);
  if (!res.ok) throw new Error(`Gagal mengunduh klip video (${res.status}).`);
  return Buffer.from(await res.arrayBuffer());
}

async function syncMultiClipBatchStatus({
  workspaceId,
  approvalId,
  approval,
  db = getPool(),
  deps = {},
}) {
  const currentResult = approval.result_json || {};
  const clips = Array.isArray(currentResult.clips) ? currentResult.clips : [];
  if (!clips.length) return { approval, generation: null };

  const storage = deps.storage || createStorage();
  const getGen = deps.getGenerationJob || ((wsId, genId) => getGenerationJob(wsId, genId, storage));
  const stitch = deps.stitchVideoBuffers || stitchVideoBuffers;
  const importAsset = deps.importWorkspaceAsset || importWorkspaceAsset;
  const fetchImpl = deps.fetchImpl || fetch;

  const updatedClips = [];
  let sumProgress = 0;
  let allSucceeded = true;
  let failedClip = null;
  let anyRunning = false;
  const wsQuery = `workspace_id=${encodeURIComponent(workspaceId)}`;

  for (const clip of clips) {
    if (clip.jobStatus === 'succeeded' && (clip.url || clip.assetId)) {
      updatedClips.push(clip);
      sumProgress += 100;
      continue;
    }
    const gen = clip.generationId ? await getGen(workspaceId, clip.generationId) : null;
    const st = String(gen?.status || clip.jobStatus || 'queued').toLowerCase();
    const prog = st === 'succeeded' ? 100 : Math.min(99, Math.max(0, Number(gen?.progress || clip.progress || 0)));
    sumProgress += prog;
    if (st === 'running' || st === 'processing') anyRunning = true;

    if (st === 'succeeded') {
      const outputs = Array.isArray(gen?.outputs) ? gen.outputs : [];
      const videoOut = outputs.find((o) => /^video\//i.test(String(o?.contentType || ''))) || outputs[0] || null;
      const assetId = videoOut?.assetId || clip.assetId || null;
      const url = assetId ? `/api/assets/${assetId}/download?${wsQuery}` : videoOut?.download?.url || clip.url || '';
      const downloadUrl = assetId ? `/api/assets/${assetId}/download?${wsQuery}&download=1` : url;
      updatedClips.push({
        ...clip,
        jobStatus: 'succeeded',
        progress: 100,
        assetId,
        url,
        downloadUrl,
        directDownloadUrl: videoOut?.download?.url || '',
        filename: videoOut?.filename || `part-${clip.index + 1}.mp4`,
        creditsCharged: Number(gen?.estimated_cost || clip.estimatedCredits || 0),
      });
    } else if (['failed', 'cancelled', 'expired'].includes(st)) {
      allSucceeded = false;
      const errMsg = typeof gen?.error === 'string' && gen.error.trim() ? gen.error.trim() : `Clip ${clip.index + 1} ${st}.`;
      const failedEntry = { ...clip, jobStatus: st, error: errMsg };
      updatedClips.push(failedEntry);
      if (!failedClip) failedClip = failedEntry;
    } else {
      allSucceeded = false;
      updatedClips.push({ ...clip, jobStatus: st, progress: prog });
    }
  }

  // Sequential Voice & Style Chaining: when Clip k finishes in 'chained' mode, automatically
  // queue Clip k+1 with Clip k's output video attached as `reference_video`!
  if (!failedClip && currentResult.executionMode === 'chained') {
    const reserve = deps.reserve || createImageGenerationJobWithReservation;
    const publish = deps.publish || publishVideoGenerationJob;
    for (let i = 1; i < updatedClips.length; i += 1) {
      const prev = updatedClips[i - 1];
      const curr = updatedClips[i];
      if (prev?.jobStatus === 'succeeded' && (curr?.jobStatus === 'waiting_chain' || (!curr?.generationId && curr?.jobStatus !== 'succeeded'))) {
        const chainLock = await db.query(
          `UPDATE marketing_approvals
           SET result_json = jsonb_set(COALESCE(result_json, '{}'::jsonb), '{chainingPart}', $2::jsonb, true),
               updated_at = now()
           WHERE id = $1 AND status = 'executing' AND COALESCE((result_json->>'chainingPart')::int, -1) <> $3
           RETURNING *`,
          [approvalId, JSON.stringify(i), i],
        );
        if (!chainLock.rows[0]) break;
        const prevAssetId = prev.assetId || String(prev.url || '').match(/\/api\/assets\/([^/?#]+)\/download/)?.[1] || '';
        const refVideos = prevAssetId ? [`/api/assets/${prevAssetId}/download`] : [];
        const chainedPrompt = refVideos.length
          ? `[VOICE & PERFORMANCE CONTINUITY: Match the exact creator voice timbre, speaking cadence, skin tone, and handheld camera energy from @Video 1.]\n${curr.prompt}`
          : curr.prompt;
        const spec = resolveMarketingVideoSpec({
          videoModel: currentResult.videoModel || 'seedance-2.5',
          durationSeconds: curr.duration || 18,
          aspectRatio: currentResult.aspectRatio || '9:16',
          resolution: currentResult.resolution,
          generateAudio: currentResult.generateAudio !== false,
          referenceImages: Array.isArray(currentResult.referenceImages) ? currentResult.referenceImages : [],
          referenceVideos: refVideos,
        });
        const nextGen = await reserve(
          db,
          workspaceId,
          {
            kind: 'video',
            prompt: chainedPrompt,
            model: spec.model,
            parameters: spec.parameters,
            idempotencyKey: `mkt-vid:${approvalId}:part-${i + 1}`,
          },
          { userId: currentResult.userId || approval.owner_id },
        );
        try {
          await publish({ pool: db });
        } catch {}
        updatedClips[i] = {
          ...curr,
          generationId: nextGen.id,
          jobStatus: nextGen.status || 'queued',
          progress: Number(nextGen.progress || 0),
          estimatedCredits: Number(nextGen.estimated_cost || DEFAULT_VIDEO_ESTIMATED_CREDITS),
          chainedFromAssetId: prevAssetId || null,
        };
        anyRunning = true;
        allSucceeded = false;
        break;
      }
    }
  }

  if (failedClip) {
    const nextResult = {
      ...currentResult,
      mediaType: 'video_batch_job',
      jobStatus: 'failed',
      stitching: false,
      clips: updatedClips,
      error: `${failedClip.title || `Part ${failedClip.index + 1}`} gagal: ${failedClip.error}`,
    };
    const updatedRes = await db.query(
      `UPDATE marketing_approvals SET status = 'failed', result_json = $2::jsonb, updated_at = now() WHERE id = $1 RETURNING *`,
      [approvalId, JSON.stringify(nextResult)],
    );
    const updated = updatedRes.rows[0];
    await syncApprovalIntoThreadMessages({ workspaceId, approval: updated, db });
    return { approval: updated, generation: null };
  }

  if (allSucceeded) {
    // Atomic lock so concurrent status polls never double-stitch
    const lockRes = await db.query(
      `UPDATE marketing_approvals
       SET result_json = jsonb_set(COALESCE(result_json, '{}'::jsonb), '{stitching}', 'true'::jsonb, true),
           updated_at = now()
       WHERE id = $1 AND status = 'executing' AND COALESCE(result_json->>'stitching', 'false') <> 'true'
       RETURNING *`,
      [approvalId],
    );
    if (!lockRes.rows[0]) {
      return {
        approval: {
          ...approval,
          result_json: {
            ...currentResult,
            jobStatus: 'stitching',
            stitching: true,
            progress: 94,
            clips: updatedClips,
          },
        },
        generation: null,
      };
    }

    const totalCredits = updatedClips.reduce((sum, c) => sum + Number(c.creditsCharged || c.estimatedCredits || 0), 0);
    const cleanClips = updatedClips.map(({ directDownloadUrl, ...rest }) => rest);

    try {
      const clipBuffers = [];
      for (const c of updatedClips) {
        const buffer = await fetchClipBuffer({
          workspaceId,
          assetId: c.assetId,
          fallbackUrl: c.directDownloadUrl,
          storage,
          fetchImpl,
        });
        clipBuffers.push({ buffer, durationSeconds: c.duration });
      }
      const stitchedBuffer = await stitch({
        clips: clipBuffers,
        aspectRatio: currentResult.aspectRatio || '9:16',
        resolution: currentResult.resolution || '720p',
      });
      const totalDur = Number(currentResult.totalDuration || currentResult.duration || updatedClips.reduce((s, c) => s + Number(c.duration || 8), 0));
      const filename = `ad-video-stitched-${totalDur}s-${Date.now()}.mp4`;
      const imported = await importAsset(
        workspaceId,
        {
          filename,
          contentType: 'video/mp4',
          body: stitchedBuffer,
          allowVideo: true,
          maxBytes: 250 * 1024 * 1024,
        },
        storage,
        db,
      );
      const stitchedAssetId = imported?.asset?.id || null;
      const stitchedUrl = stitchedAssetId
        ? `/api/assets/${stitchedAssetId}/download?${wsQuery}`
        : imported?.url || cleanClips[0]?.url || '';
      const stitchedDownloadUrl = stitchedAssetId
        ? `/api/assets/${stitchedAssetId}/download?${wsQuery}&download=1`
        : stitchedUrl;

      const finalResult = {
        ...currentResult,
        mediaType: 'video',
        stitched: true,
        stitching: false,
        jobStatus: 'succeeded',
        progress: 100,
        assetId: stitchedAssetId,
        url: stitchedUrl,
        downloadUrl: stitchedDownloadUrl,
        filename,
        contentType: 'video/mp4',
        duration: totalDur,
        totalDuration: totalDur,
        creditsCharged: totalCredits,
        clips: cleanClips,
      };
      const doneRes = await db.query(
        `UPDATE marketing_approvals SET status = 'completed', result_json = $2::jsonb, updated_at = now() WHERE id = $1 RETURNING *`,
        [approvalId, JSON.stringify(finalResult)],
      );
      const updated = doneRes.rows[0];
      await syncApprovalIntoThreadMessages({ workspaceId, approval: updated, db });
      return { approval: updated, generation: null };
    } catch (stitchErr) {
      // Never lose rendered clips if FFmpeg fails: deliver playable individual clips cleanly!
      console.error('[marketing] video_auto_stitch_fallback', approvalId, stitchErr?.message);
      const fallbackResult = {
        ...currentResult,
        mediaType: 'video',
        stitched: false,
        stitching: false,
        stitchWarning: `Auto-stitch dilewati (${stitchErr?.message || 'FFmpeg error'}) — semua ${cleanClips.length} klip tetap tersimpan & siap diputar/di-download.`,
        jobStatus: 'succeeded',
        progress: 100,
        assetId: cleanClips[0]?.assetId || null,
        url: cleanClips[0]?.url || '',
        downloadUrl: cleanClips[0]?.downloadUrl || cleanClips[0]?.url || '',
        filename: cleanClips[0]?.filename || 'part-1.mp4',
        contentType: 'video/mp4',
        creditsCharged: totalCredits,
        clips: cleanClips,
      };
      const doneRes = await db.query(
        `UPDATE marketing_approvals SET status = 'completed', result_json = $2::jsonb, updated_at = now() WHERE id = $1 RETURNING *`,
        [approvalId, JSON.stringify(fallbackResult)],
      );
      const updated = doneRes.rows[0];
      await syncApprovalIntoThreadMessages({ workspaceId, approval: updated, db });
      return { approval: updated, generation: null };
    }
  }

  const avgProgress = Math.min(92, Math.round(sumProgress / updatedClips.length));
  const liveResult = {
    ...currentResult,
    mediaType: 'video_batch_job',
    jobStatus: anyRunning ? 'processing' : 'queued',
    progress: avgProgress,
    clips: updatedClips,
  };
  const updatedRes = await db.query(
    `UPDATE marketing_approvals SET result_json = $2::jsonb, updated_at = now() WHERE id = $1 RETURNING *`,
    [approvalId, JSON.stringify(liveResult)],
  );
  return { approval: updatedRes.rows[0] || { ...approval, result_json: liveResult }, generation: null };
}

export async function syncApprovalVideoStatus({
  workspaceId,
  approvalId,
  db = getPool(),
  deps = {},
}) {
  const existingRes = await db.query(
    `SELECT * FROM marketing_approvals WHERE workspace_id = $1 AND id = $2 LIMIT 1`,
    [workspaceId, approvalId],
  );
  const approval = existingRes.rows[0];
  if (!approval) throw Object.assign(new Error('Approval card tidak ditemukan.'), { status: 404 });

  const currentResult = approval.result_json || {};
  if (currentResult.mediaType === 'video_batch_job' || (Array.isArray(currentResult.clips) && currentResult.clips.length > 1 && approval.status === 'executing')) {
    return syncMultiClipBatchStatus({ workspaceId, approvalId, approval, db, deps });
  }
  const generationId = currentResult.generationId;
  if (!generationId) return { approval, generation: null };

  const getGen = deps.getGenerationJob || ((wsId, genId) => getGenerationJob(wsId, genId, createStorage()));
  const generation = await getGen(workspaceId, generationId);
  if (!generation) return { approval, generation: null };

  const genStatus = String(generation.status || 'queued').toLowerCase();
  const progress = Number(generation.progress || 0);

  if (genStatus === 'succeeded') {
    const outputs = Array.isArray(generation.outputs) ? generation.outputs : [];
    const videoOut = outputs.find((o) => /^video\//i.test(String(o?.contentType || ''))) || outputs[0] || null;
    const assetId = videoOut?.assetId || null;
    const wsQuery = `workspace_id=${encodeURIComponent(workspaceId)}`;
    const url = assetId
      ? `/api/assets/${assetId}/download?${wsQuery}`
      : videoOut?.download?.url || currentResult.url || '';
    const downloadUrl = assetId
      ? `/api/assets/${assetId}/download?${wsQuery}&download=1`
      : url;

    const nextResult = {
      ...currentResult,
      mediaType: 'video',
      jobStatus: 'succeeded',
      progress: 100,
      assetId,
      url,
      downloadUrl,
      filename: videoOut?.filename || `ad-video-${generationId.slice(0, 8)}.mp4`,
      contentType: videoOut?.contentType || 'video/mp4',
      creditsCharged: Number(generation.estimated_cost || currentResult.estimatedCredits || 0),
    };
    const updatedRes = await db.query(
      `UPDATE marketing_approvals
       SET status = 'completed', result_json = $2::jsonb, updated_at = now()
       WHERE id = $1
       RETURNING *`,
      [approvalId, JSON.stringify(nextResult)],
    );
    const updated = updatedRes.rows[0];
    await syncApprovalIntoThreadMessages({ workspaceId, approval: updated, db });
    return { approval: updated, generation };
  }

  if (['failed', 'cancelled', 'expired'].includes(genStatus)) {
    const errMsg =
      typeof generation.error === 'string' && generation.error.trim()
        ? generation.error.trim()
        : `Video generation ${genStatus}.`;
    const nextResult = {
      ...currentResult,
      mediaType: 'video_job',
      jobStatus: genStatus,
      error: errMsg,
    };
    const updatedRes = await db.query(
      `UPDATE marketing_approvals
       SET status = 'failed', result_json = $2::jsonb, updated_at = now()
       WHERE id = $1
       RETURNING *`,
      [approvalId, JSON.stringify(nextResult)],
    );
    const updated = updatedRes.rows[0];
    await syncApprovalIntoThreadMessages({ workspaceId, approval: updated, db });
    return { approval: updated, generation };
  }

  // Still queued / processing — return live status & progress
  const liveResult = {
    ...currentResult,
    jobStatus: genStatus,
    progress,
  };
  if (currentResult.jobStatus !== genStatus || Number(currentResult.progress || 0) !== progress) {
    const updatedRes = await db.query(
      `UPDATE marketing_approvals SET result_json = $2::jsonb, updated_at = now() WHERE id = $1 RETURNING *`,
      [approvalId, JSON.stringify(liveResult)],
    );
    return { approval: updatedRes.rows[0], generation };
  }
  return { approval: { ...approval, result_json: liveResult }, generation };
}

/**
 * Collects canonical workspace asset reference URLs from completed Step 1 Pre-Production
 * Scene Kits / Avatars / Keyframes in the same thread (plus saved My Brand avatar),
 * so direct-in-chat `Approve & Run` on Step 2 `generate_video` gets the exact same
 * multi-reference Seedance 2.5 consistency as Canvas!
 */
export async function collectThreadVideoReferenceImages({
  workspaceId,
  approval,
  payloadRefs = [],
  db = getPool(),
  deps = {},
} = {}) {
  const seen = new Set();
  const ordered = [];
  const pushRef = (rawUrl, assetId = '') => {
    const cleanId = String(assetId || '').trim();
    let url = String(rawUrl || '').trim();
    if (!url && cleanId) {
      url = `/api/assets/${encodeURIComponent(cleanId)}/download?workspace_id=${encodeURIComponent(workspaceId)}`;
    }
    if (!url || !TENANT_ASSET_URL_RE.test(url)) return;
    if (!url.includes('workspace_id=') && workspaceId) {
      url = `${url}${url.includes('?') ? '&' : '?'}workspace_id=${encodeURIComponent(workspaceId)}`;
    }
    const dedupeKey = url.split('?')[0].toLowerCase();
    if (seen.has(dedupeKey)) return;
    seen.add(dedupeKey);
    ordered.push(url);
  };

  for (const r of Array.isArray(payloadRefs) ? payloadRefs : []) pushRef(r);

  if (approval?.thread_id && typeof db?.query === 'function') {
    try {
      const sibRes = await db.query(
        `SELECT action_type, result_json FROM marketing_approvals
         WHERE workspace_id = $1 AND thread_id = $2 AND id <> $3 AND status = 'completed'
         ORDER BY updated_at DESC LIMIT 8`,
        [workspaceId, approval.thread_id, approval.id],
      );
      for (const row of sibRes.rows || []) {
        const r = row?.result_json || {};
        if (r.mediaType === 'scene_kit') {
          if (r.avatar) pushRef(r.avatar.url, r.avatar.assetId);
          for (const a of Array.isArray(r.location?.assets) ? r.location.assets.slice(0, 2) : []) {
            pushRef(a?.url, a?.assetId);
          }
          for (const a of Array.isArray(r.productSubProps?.assets) ? r.productSubProps.assets.slice(0, 2) : []) {
            pushRef(a?.url, a?.assetId);
          }
          for (const ep of Array.isArray(r.extraProps) ? r.extraProps.slice(0, 2) : []) {
            pushRef(ep?.url, ep?.assetId);
          }
        } else if (r.mediaType === 'avatar' || r.mediaType === 'image') {
          pushRef(r.url, r.assetId);
        }
      }
    } catch {
      // Non-blocking: proceed with any available refs
    }
  }

  // Fallback: include primary saved My Brand avatar if not yet attached
  if (ordered.length < 6) {
    try {
      const loadBrand = deps.getWorkspaceBrandKit || getWorkspaceBrandKit;
      const brandKit = await loadBrand(db, workspaceId);
      const primaryAv = Array.isArray(brandKit?.avatars) ? brandKit.avatars.find((avatar) => avatar?.referenceSheet) : null;
      if (primaryAv?.referenceSheet) pushRef(primaryAv.referenceSheet.imageUrl, primaryAv.referenceSheet.assetId);
    } catch {
      // Non-blocking
    }
  }

  return ordered.slice(0, 6);
}

// ---------- EXECUTE APPROVED ACTION ----------

export async function decideApproval({
  workspaceId,
  userId,
  approvalId,
  decision,
  db = getPool(),
  env = process.env,
}) {
  const existingRes = await db.query(
    `SELECT * FROM marketing_approvals WHERE workspace_id = $1 AND id = $2 LIMIT 1`,
    [workspaceId, approvalId],
  );
  const approval = existingRes.rows[0];
  if (!approval) throw Object.assign(new Error('Approval card tidak ditemukan.'), { status: 404 });
  if (approval.status !== 'pending' && !(decision === 'approve' && approval.status === 'failed')) {
    return approval;
  }

  if (decision === 'reject') {
    const rej = await db.query(
      `UPDATE marketing_approvals SET status = 'rejected', updated_at = now() WHERE id = $1 RETURNING *`,
      [approvalId],
    );
    return rej.rows[0];
  }

  await db.query(`UPDATE marketing_approvals SET status = 'executing', updated_at = now() WHERE id = $1`, [approvalId]);
  const payload = approval.payload_json || {};

  try {
    let result = {};
    let nextStatus = 'completed';
    if (approval.action_type === 'generate_keyframe') {
      result = await executeGenerateKeyframe({
        workspaceId,
        userId,
        prompt: payload.prompt,
        aspectRatio: payload.aspectRatio || '9:16',
        model: payload.model || DEFAULT_KEYFRAME_MODEL,
        referenceImages: payload.referenceImages || [],
        db,
      });
    } else if (approval.action_type === 'generate_brand_avatar') {
      result = await executeGenerateBrandAvatar({
        workspaceId,
        userId,
        name: payload.name || approval.title,
        description: payload.description || approval.description || '',
        appearance: payload.appearance || '',
        wardrobe: payload.wardrobe || '',
        voiceStyle: payload.voiceStyle || '',
        lighting: payload.lighting || '',
        setting: payload.setting || '',
        prompt: payload.prompt || '',
        aspectRatio: payload.aspectRatio || '3:4',
        model: payload.model || DEFAULT_AVATAR_MODEL,
        db,
      });
    } else if (approval.action_type === 'generate_scene_kit') {
      result = await executeGenerateSceneKit({
        workspaceId,
        userId,
        sceneKit: payload.sceneKit || payload,
        heroProductName: payload.heroProductName || payload.sceneKit?.productName || '',
        heroProductImageUrl: payload.heroProductImageUrl || payload.sceneKit?.productSubProps?.referenceImageUrl || '',
        aspectRatio: payload.aspectRatio || '9:16',
        db,
        onProgress: async (progress) => {
          await db.query(
            `UPDATE marketing_approvals SET result_json = $2::jsonb, updated_at = now() WHERE id = $1 AND status = 'executing'`,
            [approvalId, JSON.stringify(progress)],
          );
        },
      });
    } else if (approval.action_type === 'generate_voiceover') {
      result = await executeGenerateVoiceover({
        workspaceId,
        userId,
        text: payload.text,
        voiceId: payload.voiceId,
        targetSeconds: payload.targetSeconds,
        db,
        env,
      });
    } else if (approval.action_type === 'generate_music') {
      result = await executeGenerateMusic({
        workspaceId,
        userId,
        prompt: payload.prompt,
        durationSeconds: payload.durationSeconds || 25,
        db,
        env,
      });
    } else if (approval.action_type === 'launch_meta_campaign') {
      result = await createMetaPausedCampaign(
        db,
        {
          workspaceId,
          userId,
          accountId: payload.accountId,
          name: payload.name,
          objective: payload.objective || 'OUTCOME_TRAFFIC',
          specialCategory: payload.specialCategory || 'NONE',
          countries: payload.countries || ['ID'],
          dailyBudgetMinor: Number(payload.dailyBudgetMinor) || 100000,
          confirm: true,
        },
        env,
      );
    } else if (approval.action_type === 'update_brand') {
      result = await updateMyBrandFromAgent({
        workspaceId,
        userId,
        summary: payload.summary || approval.title,
        fieldPatch: payload.fieldPatch,
        subpage: payload.subpage,
        db,
      });
    } else if (approval.action_type === 'generate_video') {
      const mergedRefs = await collectThreadVideoReferenceImages({
        workspaceId,
        approval,
        payloadRefs: payload.referenceImages || [],
        db,
      });
      const targetModel = payload.videoModel || 'seedance-2.5';
      const baseSpec = resolveMarketingVideoSpec({ videoModel: targetModel });
      const requestedDuration = Number(payload.durationSeconds || payload.duration || 8);
      const maxClip = baseSpec.maxDuration || 30;
      const multiSegments = normalizeVideoSegments({
        prompt: payload.prompt || '',
        segments: Array.isArray(payload.segments) ? payload.segments : [],
        totalDurationSeconds: requestedDuration,
        maxClipDuration: maxClip,
        preferredClipDuration: maxClip >= 30 ? 20 : 14,
      });
      if (multiSegments.length >= 2) {
        const execMode = ['chained', 'independent'].includes(String(payload.executionMode || ''))
          ? String(payload.executionMode)
          : detectDefaultExecutionMode(multiSegments, payload.prompt);
        result = await executeGenerateMultiClipVideo({
          workspaceId,
          userId,
          approvalId,
          segments: multiSegments,
          executionMode: execMode,
          videoModel: targetModel,
          aspectRatio: payload.aspectRatio || '9:16',
          resolution: payload.resolution,
          generateAudio: payload.generateAudio !== false,
          firstFrameUrl: payload.firstFrameUrl || payload.firstFrameAssetUrl || '',
          referenceImages: mergedRefs,
          db,
          env,
        });
      } else {
        result = await executeGenerateVideo({
          workspaceId,
          userId,
          approvalId,
          prompt: payload.prompt || '',
          videoModel: targetModel,
          duration: payload.duration,
          durationSeconds: payload.durationSeconds,
          aspectRatio: payload.aspectRatio || '9:16',
          resolution: payload.resolution,
          generateAudio: payload.generateAudio !== false,
          firstFrameUrl: payload.firstFrameUrl || payload.firstFrameAssetUrl || '',
          referenceImages: mergedRefs,
          db,
          env,
        });
      }
      result.referenceCount = mergedRefs.length;
      nextStatus = 'executing';
    }

    const done = await db.query(
      `UPDATE marketing_approvals SET status = $3, result_json = $2::jsonb, updated_at = now() WHERE id = $1 RETURNING *`,
      [approvalId, JSON.stringify(result), nextStatus],
    );
    return done.rows[0];
  } catch (error) {
    const failed = await db.query(
      `UPDATE marketing_approvals SET status = 'failed', result_json = $2::jsonb, updated_at = now() WHERE id = $1 RETURNING *`,
      [approvalId, JSON.stringify({ error: error?.message || 'Eksekusi gagal.' })],
    );
    return failed.rows[0];
  }
}
