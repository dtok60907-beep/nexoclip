import OPENART_SHOWCASE_VIDEOS from './openartShowcaseVideos.json';

export const PORTFOLIO_VIDEOS = OPENART_SHOWCASE_VIDEOS;

export const DRAMA_CURATED_IDS = new Set([
  'id-drama-01',
  'id-drama-02',
  'id-drama-03',
  'oa-drama-01',
  'oa-drama-02',
  'oa-drama-03',
  'oa-film-01',
  'oa-film-02',
  'oa-film-03',
  'oa-film-04',
]);

export const UGC_SHOWCASE_CATEGORIES = [
  { id: 'all', label: 'All' },
  { id: 'ugc-commercial', label: 'UGC' },
  { id: 'affiliate-ugc', label: 'Affiliate' },
  { id: 'ads-fnb', label: 'Food & Drink' },
  { id: 'social-ads', label: 'Social Ads' },
  { id: 'cinematic-ads', label: 'Cinematic Ads' },
  { id: 'promo-brand', label: 'Brand & F&B Promo' },
];

export const FILMMAKING_SHOWCASE_CATEGORIES = [
  { id: 'all', label: 'All' },
  { id: 'micro-drama', label: 'Micro Drama' },
  { id: 'film-stories', label: 'Film & Stories' },
  { id: 'animation-illustration', label: '3D & Animation' },
  { id: 'anime', label: 'Anime' },
  { id: 'music-videos', label: 'Music Video' },
  { id: 'explainer', label: 'Explainer' },
];

export const SHOWCASE_CATEGORIES = [
  { id: 'all', label: 'All' },
  { id: 'ugc-commercial', label: 'UGC' },
  { id: 'affiliate-ugc', label: 'Affiliate' },
  { id: 'ads-fnb', label: 'Food & Drink' },
  { id: 'social-ads', label: 'Social Ads' },
  { id: 'cinematic-ads', label: 'Cinematic Ads' },
  { id: 'promo-brand', label: 'Brand & F&B Promo' },
  { id: 'micro-drama', label: 'Micro Drama' },
  { id: 'film-stories', label: 'Film & Stories' },
  { id: 'animation-illustration', label: '3D & Animation' },
  { id: 'anime', label: 'Anime' },
  { id: 'music-videos', label: 'Music Video' },
  { id: 'explainer', label: 'Explainer' },
  { id: 'marketing-ads', label: 'Global Commercials' },
];

const VIDEO_BY_ID = new Map(PORTFOLIO_VIDEOS.map((video) => [video.id, video]));

export const getVideoById = (id) => VIDEO_BY_ID.get(id) || null;

export const getPreviewUrl = (video) => video?.previewUrl || video?.url || '';

export const formatPortfolioName = (video) => {
  if (!video) return 'Showcase';
  return String(video.title || video.id || 'Showcase').trim();
};

export const buildExampleFromPortfolioVideo = (video, override = {}) => {
  const title = override.title || formatPortfolioName(video);
  const categoryLabel = override.categoryLabel || video?.categoryLabel || 'Showcase';
  const durationLabel = video?.durationSeconds ? `${video.durationSeconds}s` : '';
  const modelLabel = video?.model || 'NexoClip AI';
  const subtitle = override.subtitle || [categoryLabel, modelLabel, durationLabel].filter(Boolean).join(' · ');

  return {
    id: video?.id || override.title || 'video',
    category: video?.category || 'ugc-commercial',
    categoryLabel,
    title,
    subtitle,
    icon: override.icon || 'video',
    kind: override.kind || 'video',
    image: override.image || video?.thumbnailUrl || '/showcase/workflow-product.webp',
    videoUrl: override.videoUrl || video?.url || '',
    previewUrl: override.previewUrl || getPreviewUrl(video),
    width: video?.width || 720,
    height: video?.height || 1280,
    isPortrait: Boolean(video?.isPortrait),
    prompt: override.prompt || video?.prompt || `Create a ${categoryLabel} video inspired by "${title}".`,
    promptExtra: override.promptExtra || '',
    assistantLead: override.assistantLead || `Recreated from NexoClip ${categoryLabel} template (${modelLabel}).`,
    actionHeader: override.actionHeader || 'Production plan',
    actions: override.actions || [],
  };
};
