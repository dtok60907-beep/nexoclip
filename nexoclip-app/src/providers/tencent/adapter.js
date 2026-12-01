const DEFAULT_BASE_URL = 'https://tokenhub-intl.tencentcloudmaas.com/v1';
const DEFAULT_REQUEST_TIMEOUT_MS = 60_000;
// Tencent Cloud TokenHub international baseline rate: $1.60 USD per 1,000,000 tokens.
export const TOKENHUB_USD_PER_MILLION_TOKENS = 1.6;

function errorFor(status, message = '') {
  const code = status === 401 ? 'TENCENT_AUTHENTICATION_FAILED'
    : status === 403 ? 'TENCENT_AUTHORIZATION_FAILED'
      : status >= 500 ? 'TENCENT_UNAVAILABLE' : 'TENCENT_REQUEST_FAILED';
  return Object.assign(new Error(message || 'Tencent TokenHub request failed'), {
    provider: 'tencent',
    code,
    status,
  });
}

function normalizeStatusValue(rawValue) {
  const raw = String(rawValue || '').trim().toLowerCase();
  if (raw === 'succeeded' || raw === 'success' || raw === 'succeed' || raw === 'completed') return 'completed';
  if (raw === 'failed' || raw === 'fail' || raw === 'error') return 'failed';
  if (raw === 'cancelled' || raw === 'canceled') return 'cancelled';
  if (raw === 'expired') return 'expired';
  if (raw === 'queued' || raw === 'pending' || raw === 'submitted') return 'queued';
  return raw || 'running';
}

function extractUsage(payload = {}) {
  const totalTokens = Number(payload?.tokenhub_usage?.total_tokens ?? payload?.usage?.total_tokens);
  const tokens = Number.isFinite(totalTokens) && totalTokens > 0 ? totalTokens : 0;
  return {
    ...(tokens > 0 ? { total_tokens: tokens, costUsd: (tokens * TOKENHUB_USD_PER_MILLION_TOKENS) / 1e6 } : {}),
  };
}

function detectFamily(model = '', env = process.env) {
  const normalized = String(model || '').trim().toLowerCase();
  const vegaEndpoint = String(env?.TOKENHUB_VEGA_VIDEO_ENDPOINT || 'ep-ai4g9eov').trim().toLowerCase();
  if (normalized.includes('vega') || normalized === vegaEndpoint) return 'vega';
  return 'kling';
}

function formatVegaResolution(resolution, model = '') {
  const res = String(resolution || '1080p').trim().toUpperCase();
  const isLite = /lite/i.test(String(model || ''));
  if (isLite && (res === '720P' || res === '480P')) return '768P';
  if (['480P', '720P', '768P', '1080P', '2K', '4K'].includes(res)) return res;
  return '1080P';
}

function formatKlingResolution(resolution) {
  const res = String(resolution || '1080p').trim().toLowerCase();
  if (res === '4k') return '4k';
  if (res === '720p' || res === '1080p') return res;
  return '1080p';
}

function normalizeKlingDataUrl(url) {
  const trimmed = String(url || '').trim();
  // Official Kling API guide: for jpg Base64 inputs, MIME subtype must be "jpeg" (not "jpg").
  return trimmed.replace(/^data:image\/jpg;base64,/i, 'data:image/jpeg;base64,');
}

function normalizeKlingOmniPrompt(prompt = '') {
  // Official Kling 4.0 Omni guide: reference images and feature videos are numbered
  // automatically as `image_1` / `video_1` and cited in prompts as `@image_1` / `@video_1`.
  return String(prompt || '')
    .replace(/@Image\s*_?(\d+)\b/gi, '@image_$1')
    .replace(/<<<image_(\d+)>>>/gi, '@image_$1')
    .replace(/@Video\s*_?(\d+)\b/gi, '@video_$1')
    .replace(/<<<video_(\d+)>>>/gi, '@video_$1');
}

function clampDuration(duration, min, max, fallback) {
  const n = Number(duration);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

function buildVegaRequestBody(params = {}) {
  const content = [{ type: 'text', text: params.prompt }];
  const maxAssets = 12;
  let assetCount = 0;
  for (const image of (params.referenceImages || []).slice(0, 9)) {
    if (assetCount >= maxAssets) break;
    if (typeof image === 'string' && image.trim()) {
      content.push({ type: 'image_url', role: 'reference_image', image_url: { url: image.trim() } });
      assetCount += 1;
    }
  }
  for (const frame of params.frameImages || []) {
    if (assetCount >= maxAssets) break;
    const url = typeof frame === 'string' ? frame.trim() : frame?.image_url?.url;
    if (!url) continue;
    const role = params.frameTask && ['first_frame', 'last_frame'].includes(frame?.frame_type)
      ? frame.frame_type
      : 'reference_image';
    content.push({ type: 'image_url', role, image_url: { url } });
    assetCount += 1;
  }
  for (const video of (params.referenceVideos || []).slice(0, 3)) {
    if (assetCount >= maxAssets) break;
    if (typeof video === 'string' && video.trim()) {
      content.push({ type: 'video_url', role: 'reference_video', video_url: { url: video.trim() } });
      assetCount += 1;
    }
  }
  for (const audio of (params.referenceAudios || []).slice(0, 3)) {
    if (assetCount >= maxAssets) break;
    if (typeof audio === 'string' && audio.trim() && assetCount > 0) {
      content.push({ type: 'audio_url', role: 'reference_audio', audio_url: { url: audio.trim() } });
      assetCount += 1;
    }
  }
  const isLite = /lite/i.test(String(params.model || ''));
  const body = {
    model: params.model,
    content,
    resolution: formatVegaResolution(params.resolution, params.model),
    duration: clampDuration(params.duration, 4, isLite ? 15 : 30, 5),
    ...(params.returnLastFrame === true ? { options: { return_last_frame: true } } : {}),
  };
  if (params.aspectRatio) body.ratio = params.aspectRatio;
  return body;
}

function buildKlingSubmission(params = {}) {
  const hasReferences = Boolean((params.referenceImages || []).length || (params.referenceVideos || []).length);
  const hasFrames = Boolean((params.frameImages || []).length);
  const isV3 = /v3/i.test(String(params.model || ''));
  const isV3Turbo = /v3-turbo/i.test(String(params.model || ''));
  const duration = clampDuration(params.duration, 3, isV3 ? 15 : 30, isV3 ? 5 : 10);
  const resolution = formatKlingResolution(params.resolution);
  const baseSettings = {
    resolution,
    duration,
  };

  if (hasReferences) {
    const contents = [{ type: 'prompt', text: normalizeKlingOmniPrompt(params.prompt) }];
    const imageCandidates = [
      ...(params.referenceImages || []).filter((u) => typeof u === 'string' && u.trim()),
      ...(params.frameImages || []).map((f) => f?.image_url?.url).filter(Boolean),
    ].slice(0, 10);
    for (const url of imageCandidates) {
      contents.push({ type: 'refer_image', url: normalizeKlingDataUrl(url) });
    }
    const videoCandidates = (params.referenceVideos || [])
      .filter((u) => typeof u === 'string' && u.trim())
      .slice(0, 5);
    for (const url of videoCandidates) {
      contents.push({ type: 'feature_video', url: url.trim() });
    }
    const settings = {
      ...baseSettings,
      ...(params.aspectRatio ? { aspect_ratio: params.aspectRatio } : {}),
      ...(params.generateAudio === false && isV3 ? { audio: 'off' } : params.generateAudio !== false ? { audio: 'native' } : {}),
    };
    return {
      path: '/wand/kling/omni-video',
      body: { model: params.model, contents, settings },
    };
  }

  // Official Kling guide: on text-to-video & image-to-video, `settings.audio` is supported ONLY by V3 (not v4 / v4-flash / v3-turbo).
  const settings = {
    ...baseSettings,
    ...(isV3 && !isV3Turbo && params.generateAudio === true ? { audio: 'native' } : {}),
  };

  if (hasFrames) {
    const contents = [{ type: 'prompt', text: params.prompt }];
    for (const frame of params.frameImages || []) {
      const url = frame?.image_url?.url;
      if (!url) continue;
      const type = frame.frame_type === 'last_frame' ? 'last_frame' : 'first_frame';
      contents.push({ type, url: normalizeKlingDataUrl(url) });
    }
    return {
      path: '/wand/kling/image-to-video',
      body: { model: params.model, contents, settings },
    };
  }

  if (params.aspectRatio && params.aspectRatio !== 'adaptive') {
    settings.aspect_ratio = params.aspectRatio;
  }
  return {
    path: '/wand/kling/text-to-video',
    body: {
      model: params.model,
      prompt: params.prompt,
      settings,
    },
  };
}

function parseKlingPoll(payload = {}) {
  const item = Array.isArray(payload?.data) ? payload.data[0] : (payload?.data || payload);
  const status = normalizeStatusValue(item?.status ?? payload?.status);
  const outputs = Array.isArray(item?.outputs)
    ? item.outputs.map((entry) => (typeof entry === 'string' ? entry : entry?.url)).filter(Boolean)
    : [];
  const errorMessage = status === 'failed'
    ? (item?.message || payload?.error?.message || payload?.message || 'Kling video generation failed')
    : null;
  return {
    ...payload,
    id: item?.id || payload?.id,
    status,
    ...(outputs.length ? { output: outputs[0], outputs, content: { video_url: outputs[0] } } : {}),
    ...(errorMessage ? { error: errorMessage } : {}),
    usage: extractUsage(payload),
  };
}

function parseVegaPoll(payload = {}) {
  const status = normalizeStatusValue(payload?.status ?? payload?.data?.status);
  const videoUrl = payload?.content?.video_url
    || payload?.content?.url
    || payload?.data?.content?.video_url
    || payload?.output?.url
    || null;
  const lastFrameUrl = payload?.content?.last_frame_url || payload?.data?.content?.last_frame_url || null;
  const errorMessage = status === 'failed'
    ? (payload?.error?.message || payload?.message || 'Wand Vega video generation failed')
    : null;
  return {
    ...payload,
    id: payload?.id || payload?.data?.id,
    status,
    ...(videoUrl ? { output: videoUrl, outputs: [videoUrl], content: { video_url: videoUrl, ...(lastFrameUrl ? { last_frame_url: lastFrameUrl } : {}) } } : {}),
    ...(lastFrameUrl ? { lastFrameUrl } : {}),
    ...(errorMessage ? { error: errorMessage } : {}),
    usage: extractUsage(payload),
  };
}

function decodeJobId(jobId) {
  const raw = String(jobId || '').trim();
  if (raw.startsWith('tencent:vega:')) {
    return { family: 'vega', taskId: raw.slice('tencent:vega:'.length) };
  }
  if (raw.startsWith('tencent:kling:')) {
    return { family: 'kling', taskId: raw.slice('tencent:kling:'.length) };
  }
  if (/vega/i.test(raw)) return { family: 'vega', taskId: raw };
  return { family: 'kling', taskId: raw };
}

export function createTencentAdapter({
  apiKey,
  baseUrl = DEFAULT_BASE_URL,
  env = process.env,
  fetch: fetchImpl = globalThis.fetch,
  requestTimeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
} = {}) {
  if (!apiKey || typeof apiKey !== 'string') throw new TypeError('apiKey is required');
  if (typeof fetchImpl !== 'function') throw new TypeError('fetch is required');

  const root = String(baseUrl || DEFAULT_BASE_URL).replace(/\/+$/, '');
  const authHeader = { Authorization: `Bearer ${apiKey}` };

  async function requestJson(path, options = {}) {
    let response;
    const reqOptions = options.signal || typeof AbortSignal === 'undefined'
      ? options
      : { ...options, signal: AbortSignal.timeout(requestTimeoutMs) };
    try {
      response = await fetchImpl(`${root}${path}`, {
        ...reqOptions,
        headers: { ...authHeader, ...(options.headers || {}) },
      });
    } catch {
      throw errorFor(503, 'Tencent TokenHub is temporarily unavailable');
    }
    const payload = await response.json().catch(() => null);
    if (!response.ok) {
      const detail = payload?.error?.message || payload?.message || `Tencent TokenHub returned HTTP ${response.status}`;
      throw errorFor(response.status, detail);
    }
    if (payload?.code && Number(payload.code) !== 0) {
      throw errorFor(400, payload?.message || payload?.error?.message || 'Tencent TokenHub request failed');
    }
    return payload;
  }

  async function submit(params = {}) {
    if (!params.prompt || typeof params.prompt !== 'string') throw new TypeError('prompt is required');
    if (!params.model || typeof params.model !== 'string') throw new TypeError('model is required');

    const family = detectFamily(params.model, env);
    if (family === 'vega') {
      const payload = await requestJson('/wand/vega-videos/tasks', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(buildVegaRequestBody(params)),
      });
      const taskId = payload?.id || payload?.data?.id || payload?.task_id;
      if (!taskId) throw Object.assign(new Error('Tencent TokenHub returned no Vega task id'), { provider: 'tencent', code: 'TENCENT_INVALID_RESPONSE', status: 502 });
      const encodedId = `tencent:vega:${taskId}`;
      return {
        provider: 'tencent',
        providerRequestId: encodedId,
        id: encodedId,
        status: normalizeStatusValue(payload?.status || 'queued'),
        usage: extractUsage(payload),
      };
    }

    const { path, body } = buildKlingSubmission(params);
    const payload = await requestJson(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const item = Array.isArray(payload?.data) ? payload.data[0] : (payload?.data || payload);
    const taskId = item?.id || payload?.id || payload?.task_id;
    if (!taskId) throw Object.assign(new Error('Tencent TokenHub returned no Kling task id'), { provider: 'tencent', code: 'TENCENT_INVALID_RESPONSE', status: 502 });
    const encodedId = `tencent:kling:${taskId}`;
    return {
      provider: 'tencent',
      providerRequestId: encodedId,
      id: encodedId,
      status: normalizeStatusValue(item?.status || payload?.status || 'queued'),
      usage: extractUsage(payload),
    };
  }

  async function createVegaMaterial({ url, assetType, assetName }) {
    const payload = await requestJson('/wand/vega-video-assets', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'create', url, asset_type: assetType, asset_name: assetName }),
    });
    const id = payload?.id || payload?.data?.id;
    if (!id) throw Object.assign(new Error('Tencent TokenHub returned no Vega material id'), { provider: 'tencent', code: 'TENCENT_INVALID_RESPONSE', status: 502 });
    return { id };
  }

  async function getVegaMaterial(id) {
    const payload = await requestJson(`/wand/vega-video-assets/${encodeURIComponent(id)}`, { method: 'GET' });
    return payload?.data && typeof payload.data === 'object' ? { ...payload.data, ...payload } : payload;
  }

  async function deleteVegaMaterial(id) {
    return requestJson('/wand/vega-video-assets', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'delete', id }),
    });
  }

  async function poll(jobId) {
    if (!jobId || typeof jobId !== 'string') throw new TypeError('jobId is required');
    const { family, taskId } = decodeJobId(jobId);
    if (family === 'vega') {
      const payload = await requestJson(`/wand/vega-videos/tasks/${encodeURIComponent(taskId)}`, { method: 'GET' });
      return parseVegaPoll(payload);
    }
    const payload = await requestJson(`/wand/kling/tasks/${encodeURIComponent(taskId)}`, { method: 'GET' });
    return parseKlingPoll(payload);
  }

  async function downloadContent(jobId, index = 0) {
    const status = await poll(jobId);
    const url = status?.outputs?.[index] || status?.output || status?.content?.video_url;
    if (!url) {
      throw Object.assign(new Error('Tencent TokenHub returned no video content'), {
        provider: 'tencent',
        status: 502,
        code: 'TENCENT_INVALID_RESPONSE',
      });
    }
    let response;
    try {
      response = await fetchImpl(url);
    } catch {
      throw errorFor(503, 'Tencent TokenHub video download failed');
    }
    if (!response.ok) throw errorFor(response.status, 'Tencent TokenHub video download failed');
    return {
      buffer: Buffer.from(await response.arrayBuffer()),
      contentType: response.headers.get('content-type') || 'video/mp4',
    };
  }

  return { submit, poll, downloadContent, createVegaMaterial, getVegaMaterial, deleteVegaMaterial };
}
