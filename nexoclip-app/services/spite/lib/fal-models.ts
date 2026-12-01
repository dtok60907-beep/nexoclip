export type ModelCategory = 'image' | 'video'
export type InputType = 'text' | 'image' | 'video'
export type DirectProvider = 'google' | 'openai' | 'byteplus' | 'mulerouter' | 'tencent'

export interface ModelConfig {
  id: string
  name: string
  provider: DirectProvider
  providerModel: string
  falModel: string // Kept as a UI compatibility alias; contains no fal endpoint.
  category: ModelCategory
  inputTypes: InputType[]
  // Seedance task family: 'omni' takes every reference through @mentions and
  // has no media handles; 'frame' pins a wired first (and optional last) frame.
  videoTaskMode?: 'omni' | 'frame'
  supportsDraft?: boolean
  supportsExtend?: boolean
  supportsEdit?: boolean
  // Duration -1: the model picks the length (edit: the source video's length).
  supportsAutoDuration?: boolean
  supportsReferenceAudio?: boolean
  supportsMov?: boolean
  supportsWatermark?: boolean
  // return_last_frame: keep the final frame to start the next shot from.
  supportsLastFrame?: boolean
  // Most source videos / audio clips one request accepts.
  maxReferenceImages?: number
  maxReferenceVideos?: number
  maxReferenceAudios?: number
  aspectRatios: string[]
  durations?: string[]
  resolutions?: string[]
  supportsAudio?: boolean
  supportsLoop?: boolean
  imageParam?: 'image_url' | 'image_urls' | 'start_image_url'
  referenceParam?: 'image_urls' | 'elements' | 'input_image_urls' | 'subject_reference_image_url'
  referenceModel?: string
  referenceCite?: '@Image' | '@Element'
  editModel?: string
  defaultAspectRatio: string
  defaultDuration?: string
  defaultResolution?: string
  description: string
}

const image = (
  id: string, name: string, provider: DirectProvider, providerModel: string,
  aspectRatios: string[], resolutions?: string[], defaultAspectRatio = '1:1', defaultResolution?: string,
): ModelConfig => ({
  id, name, provider, providerModel, falModel: providerModel, category: 'image',
  inputTypes: ['text', 'image'], imageParam: 'image_urls', aspectRatios, resolutions, defaultAspectRatio,
  defaultResolution, description: `${name} via ${provider === 'byteplus' ? 'BytePlus' : provider === 'mulerouter' ? 'MuleRouter' : provider === 'tencent' ? 'Tencent TokenHub' : provider === 'openai' ? 'OpenAI' : 'Google'}`,
})

const video = (
  id: string, name: string, providerModel: string, resolutions: string[], durations: string[],
): ModelConfig => ({
  id, name, provider: 'byteplus', providerModel, falModel: providerModel,
  category: 'video', inputTypes: ['text', 'image'], imageParam: 'image_urls',
  aspectRatios: ['16:9', '9:16', '1:1', '4:3', '3:4', '21:9'],
  resolutions, durations, supportsAudio: true, supportsLastFrame: true, defaultAspectRatio: '16:9',
  // 720p when offered: nodes now send this default explicitly (it used to be
  // left to the provider), and 1080p costs roughly twice the tokens.
  defaultDuration: '5s', defaultResolution: resolutions.includes('720p') ? '720p' : resolutions[0],
  description: `${name} direct via BytePlus`,
})

const NANO_RATIOS = ['auto', '1:1', '1:4', '1:8', '2:3', '3:2', '3:4', '4:1', '4:3', '4:5', '5:4', '8:1', '9:16', '16:9', '21:9']
const STANDARD_RATIOS = ['auto', '1:1', '16:9', '9:16', '4:3', '3:4']
const SEEDREAM_RATIOS = ['1:1', '16:9', '9:16', '4:3', '3:4', '2:3', '3:2', '21:9']

export const IMAGE_MODELS: ModelConfig[] = [
  image('nano-banana', 'Nano Banana', 'mulerouter', 'nano-banana', NANO_RATIOS),
  image('nano-banana-pro', 'Nano Banana Pro', 'mulerouter', 'nano-banana-pro', NANO_RATIOS, ['1K', '2K', '4K']),
  image('nano-banana-2', 'Nano Banana 2', 'mulerouter', 'nano-banana-2', NANO_RATIOS, ['1K', '2K', '4K'], 'auto', '1K'),
  image('nano-banana-2-lite', 'Nano Banana 2 Lite', 'mulerouter', 'nano-banana-2-lite', NANO_RATIOS),
  image('gpt-image-2', 'GPT Image 2', 'mulerouter', 'gpt-image-2', STANDARD_RATIOS, ['1K', '2K', '4K'], 'auto', '2K'),
  image('seedream-3', 'Seedream 3', 'byteplus', 'seedream-3.0-t2i', SEEDREAM_RATIOS),
  image('seedream-4', 'Seedream 4', 'byteplus', 'seedream-4-0-250828', SEEDREAM_RATIOS, ['1K', '2K', '4K'], '1:1', '4K'),
  image('seedream-4.5', 'Seedream 4.5', 'byteplus', 'seedream-4-5-251128', SEEDREAM_RATIOS, ['2K', '4K'], '1:1', '2K'),
  image('seedream-4.5-unfiltered', 'Seedream 4.5 Unfiltered', 'byteplus', 'ep-20260907150312-xx7gf', SEEDREAM_RATIOS, ['2K', '4K'], '1:1', '2K'),
  image('seedream-5', 'Seedream 5.0', 'byteplus', 'seedream-5-0-260128', SEEDREAM_RATIOS, ['1K', '2K'], '1:1', '1K'),
  image('seedream-5-pro', 'Seedream 5.0 Pro', 'byteplus', 'dola-seedream-5-0-pro-260628', SEEDREAM_RATIOS, ['1K', '2K'], '1:1', '1K'),
  image('seedream-5-pro-unfiltered', 'Seedream 5.0 Pro Unfiltered', 'byteplus', 'seedream-5.0-pro-unfiltered', SEEDREAM_RATIOS, ['1K', '2K'], '1:1', '1K'),
  image('seedream-5-lite-unfiltered', 'Seedream 5.0 Lite Unfiltered', 'byteplus', 'ep-20260907150433-zg8fr', SEEDREAM_RATIOS, ['1K', '2K', '4K'], '1:1', '2K'),
]

const SEEDANCE_25_DURATIONS = Array.from({ length: 27 }, (_, i) => `${i + 4}s`)

const SEEDANCE_25: ModelConfig = {
  ...video('seedance-2.5', 'Seedance 2.5', 'wand-vega-video-1.5-pro', ['480p', '720p', '1080p'], SEEDANCE_25_DURATIONS),
  provider: 'tencent',
  aspectRatios: ['16:9', '9:16', '1:1', '4:3', '3:4', '21:9', 'adaptive'],
  defaultAspectRatio: '9:16',
  defaultResolution: '720p',
  description: 'Wand Vega 1.5 Pro via Tencent TokenHub',
}

// Seedance 2.0 omni: 3 videos + 3 audio clips; audio needs an image or video
// alongside it (the server rejects audio-only requests for 2.0).
const SEEDANCE_20_OMNI: Partial<ModelConfig> = {
  supportsReferenceAudio: true,
  maxReferenceImages: 9,
  maxReferenceVideos: 3,
  maxReferenceAudios: 3,
  inputTypes: ['text', 'image', 'video'],
}

const TENCENT_KLING_4: ModelConfig = {
  ...video('kling-video-v4', 'Kling 4.0', 'kling-video-v4', ['720p', '1080p'], Array.from({ length: 28 }, (_, i) => `${i + 3}s`)),
  provider: 'tencent',
  aspectRatios: ['9:16', '16:9', '1:1', '21:9', 'adaptive'],
  defaultAspectRatio: '9:16',
  defaultResolution: '1080p',
  description: 'Kling 4.0 direct via Tencent TokenHub (up to 30s, 1080p/4K)',
}

// The omni entry keeps each model's original id so existing nodes stay valid.
export const VIDEO_MODELS: ModelConfig[] = [
  { ...TENCENT_KLING_4, videoTaskMode: 'omni', inputTypes: ['text', 'image', 'video'], maxReferenceImages: 10, maxReferenceVideos: 3 },
  { ...SEEDANCE_25, videoTaskMode: 'omni', inputTypes: ['text', 'image', 'video'], maxReferenceImages: 9, maxReferenceVideos: 3, supportsLastFrame: true },
]

export const FAL_MODELS = [...IMAGE_MODELS, ...VIDEO_MODELS]
const MODELS = FAL_MODELS
const LEGACY_ALIASES: Record<string, string> = {
  'seedance-1.5': 'seedance-2.0',
  // Shipped briefly as "Seedance 2.5 Mini"; the model is 2.0 Mini.
  'seedance-2.5-mini': 'seedance-2.0-mini',
  'seedance-2.5-mini-frame': 'seedance-2.0-mini-frame',
  'dreamina-seedance-2-0-fast-260128': 'seedance-2.0-fast',
  'dreamina-seedance-2-0-mini-260615': 'seedance-2.0-mini',
  'bytedance-seedream-v4.5': 'seedream-4.5',
  'seedream-5.0': 'seedream-5',
}

export function getModelById(id: string): ModelConfig | undefined {
  return MODELS.find((model) => model.id === (LEGACY_ALIASES[id] || id))
}
export const getModelsByCategory = (category: ModelCategory) => MODELS.filter((model) => model.category === category)
export const getImageModels = () => IMAGE_MODELS
export const getVideoModels = () => VIDEO_MODELS

export function buildModelInput(model: ModelConfig, prompt: string, options: Record<string, any> = {}) {
  return {
    prompt,
    aspectRatio: options.aspectRatio || model.defaultAspectRatio,
    resolution: options.resolution || model.defaultResolution,
    duration: Number.parseInt(options.duration || model.defaultDuration || '5', 10),
    generateAudio: !!options.enableAudio,
    referenceImages: [options.imageUrl, ...(options.referenceImageUrls || []), ...((options.referenceGroups || []).flatMap((g: { urls: string[] }) => g.urls))].filter(Boolean),
    endImageUrl: options.endImageUrl,
  }
}
