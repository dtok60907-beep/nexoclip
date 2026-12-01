import { createOpenRouterVideoAdapter } from './openrouter/videoAdapter.js';
import { createOpenAIImageAdapter, createGoogleImageAdapter, createBytePlusImageAdapter, createTencentImageAdapter } from './direct/imageAdapters.js';
import { createBytePlusAdapter } from './direct/byteplusAdapter.js';
import { createOpenAIVideoAdapter } from './direct/openaiVideoAdapter.js';
import { createMuleRouterAdapter } from './mulerouter/adapter.js';
import { createTencentAdapter } from './tencent/adapter.js';
import { getDirectProvider, resolveDirectProviderModel, createDirectProviderUnavailableError } from './providerRegistry.js';
import { randomUUID } from 'node:crypto';

const TRUSTED_ASSET_REQUEST = Symbol('trustedBytePlusAssetRequest');

export function markTrustedAssetRequest(params) {
  Object.defineProperty(params, TRUSTED_ASSET_REQUEST, { value: true });
  return params;
}

export function isTrustedAssetRequest(params) {
  return params?.[TRUSTED_ASSET_REQUEST] === true;
}

function hasAssetUri(params) {
  const urls = [
    ...(params?.referenceImages || []),
    ...(params?.frameImages || []).map((frame) => frame?.image_url?.url),
    ...(params?.referenceVideos || []),
    ...(params?.referenceAudios || []),
  ];
  return urls.some((url) => typeof url === 'string' && url.trim().toLowerCase().startsWith('asset://'));
}

function directConfigured(env, provider) {
  if (provider === 'google') return Boolean(env.GEMINI_API_KEY || env.GOOGLE_API_KEY);
  if (provider === 'openai') return Boolean(env.OPENAI_API_KEY);
  if (provider === 'byteplus') return Boolean(env.BYTEPLUS_API_KEY && env.BYTEPLUS_BASE_URL);
  if (provider === 'mulerouter') return Boolean(env.MULEROUTER_API_KEY);
  if (provider === 'tencent') return Boolean(env.TOKENHUB_API_KEY || env.TENCENT_TOKENHUB_API_KEY);
  return false;
}

// BytePlus's task status vocabulary ('succeeded'/'running'/'queued'/'failed') doesn't match
// the OpenRouter vocabulary ('completed'/'failed'/'cancelled'/'expired') that the video poll
// route checks against — an un-normalized 'succeeded' never satisfies `status !== 'completed'`,
// so a BytePlus job would poll as "running" forever even after it actually finished.
function normalizeBytePlusStatus(status) {
  if (status?.status === 'succeeded') return { ...status, status: 'completed' };
  if (status?.error && typeof status.error === 'object') {
    return { ...status, error: status.error.message || status.error.code || 'BytePlus generation failed', error_code: status.error.code };
  }
  return status;
}

function directAdapter(env, provider, operation, fetchImpl) {
  if (operation === 'image' && provider === 'google') return createGoogleImageAdapter({ apiKey: env.GEMINI_API_KEY || env.GOOGLE_API_KEY, fetch: fetchImpl });
  if (operation === 'image' && provider === 'openai') return createOpenAIImageAdapter({ apiKey: env.OPENAI_API_KEY, fetch: fetchImpl });
  if (operation === 'image' && provider === 'byteplus') return createBytePlusImageAdapter({ apiKey: env.BYTEPLUS_API_KEY, baseUrl: env.BYTEPLUS_BASE_URL, fetch: fetchImpl });
  if (operation === 'video' && provider === 'byteplus') return createBytePlusAdapter({ apiKey: env.BYTEPLUS_API_KEY, baseUrl: env.BYTEPLUS_BASE_URL, fetch: fetchImpl });
  if (operation === 'video' && provider === 'openai') return createOpenAIVideoAdapter({ apiKey: env.OPENAI_API_KEY, fetch: fetchImpl });
  if (provider === 'mulerouter') return createMuleRouterAdapter({ apiKey: env.MULEROUTER_API_KEY, baseUrl: env.MULEROUTER_BASE_URL, vendor: env.MULEROUTER_DEFAULT_VENDOR, fetch: fetchImpl });
  if (operation === 'image' && provider === 'tencent') {
    return createTencentImageAdapter({
      apiKey: env.TOKENHUB_API_KEY || env.TENCENT_TOKENHUB_API_KEY,
      baseUrl: env.TOKENHUB_BASE_URL,
      fetch: fetchImpl,
    });
  }
  if (operation === 'video' && provider === 'tencent') {
    return createTencentAdapter({
      apiKey: env.TOKENHUB_API_KEY || env.TENCENT_TOKENHUB_API_KEY,
      baseUrl: env.TOKENHUB_BASE_URL,
      env,
      fetch: fetchImpl,
    });
  }
  return null;
}

export function createProviderRouter({ env = process.env, fetch: fetchImpl = globalThis.fetch } = {}) {
  const openrouterVideo = () => createOpenRouterVideoAdapter({ apiKey: env.OPENROUTER_API_KEY, fetch: fetchImpl });

  async function observeDispatch(operation, provider, invoke, { onProviderUsage } = {}) {
    if (!onProviderUsage) return invoke();
    const dispatchId = randomUUID();
    const observe = async (eventType, details = {}) => {
      const observation = { provider, dispatchId, eventType, usage: {}, ...details };
      if (eventType === 'dispatch') {
        try { await onProviderUsage(observation); } catch (cause) {
          throw Object.assign(new Error('Provider cost recording is unavailable', { cause }), {
            code: 'COST_RECORDING_FAILED', retryable: false,
          });
        }
      } else {
        // The request has already reached the provider. Keep the dispatch's
        // durable unknown marker if its later observation cannot be saved.
        try { await onProviderUsage(observation); } catch {
          console.error('[cogs] provider observation could not be saved', { provider, dispatchId, eventType });
        }
      }
    };
    await observe('dispatch');
    let result;
    try { result = await invoke(); } catch (error) {
      await observe('failed', {
        providerRequestId: error?.providerRequestId || error?.requestId || null,
        usage: error?.usage || {},
      });
      throw error;
    }
    await observe(operation === 'image' ? 'succeeded' : 'submitted', {
      providerRequestId: result?.providerRequestId || result?.id || null,
      usage: result?.usage || {},
    });
    return result;
  }

  async function run(operation, params, options) {
    if (operation === 'video' && hasAssetUri(params) && !isTrustedAssetRequest(params)) {
      throw Object.assign(new Error('Provider asset references must be resolved by the workspace service'), {
        code: 'INVALID_REFERENCE_IMAGE', status: 400,
      });
    }
    const mapping = getDirectProvider(params.model);
    if (!mapping) {
      throw createDirectProviderUnavailableError(params.model, null);
    }
    if (!directConfigured(env, mapping.provider)) {
      throw createDirectProviderUnavailableError(params.model, mapping.provider);
    }
    const adapter = directAdapter(env, mapping.provider, operation, fetchImpl);
    if (!adapter) {
      throw createDirectProviderUnavailableError(params.model, mapping.provider);
    }
    const directModel = resolveDirectProviderModel(mapping, env);
    const directParams = {
      ...params,
      model: directModel,
      ...(mapping.imageSizing ? { imageSizing: mapping.imageSizing } : {}),
    };
    const result = await observeDispatch(
      operation,
      mapping.provider,
      () => (operation === 'image' ? adapter.generate(directParams) : adapter.submit(directParams)),
      options,
    );
    return { ...result, provider: mapping.provider };
  }

  return {
    generateImage: (params, options) => run('image', params, options),
    submitVideo: (params, options) => run('video', params, options),
    pollVideo: async (provider, id) => {
      if (provider === 'openrouter') return openrouterVideo().poll(id);
      const adapter = directAdapter(env, provider, 'video', fetchImpl);
      if (!adapter) throw createDirectProviderUnavailableError(id, provider);
      const status = await adapter.poll(id);
      // Direct providers each speak their own status vocabulary; only BytePlus's diverges
      // from the 'completed'/'failed' contract the video poll route checks against.
      return provider === 'byteplus' ? normalizeBytePlusStatus(status) : status;
    },
    downloadVideo: (provider, id, index = 0) => {
      if (provider === 'openrouter') return openrouterVideo().downloadContent(id, index);
      const adapter = directAdapter(env, provider, 'video', fetchImpl);
      if (!adapter) throw createDirectProviderUnavailableError(id, provider);
      return adapter.downloadContent(id, index);
    },
    createVideoMaterial: input => {
      if (!directConfigured(env, 'tencent')) throw createDirectProviderUnavailableError('Tencent Vega material library', 'tencent');
      return directAdapter(env, 'tencent', 'video', fetchImpl).createVegaMaterial(input);
    },
    getVideoMaterial: id => {
      if (!directConfigured(env, 'tencent')) throw createDirectProviderUnavailableError('Tencent Vega material library', 'tencent');
      return directAdapter(env, 'tencent', 'video', fetchImpl).getVegaMaterial(id);
    },
    deleteVideoMaterial: id => {
      if (!directConfigured(env, 'tencent')) throw createDirectProviderUnavailableError('Tencent Vega material library', 'tencent');
      return directAdapter(env, 'tencent', 'video', fetchImpl).deleteVegaMaterial(id);
    },
  };
}
