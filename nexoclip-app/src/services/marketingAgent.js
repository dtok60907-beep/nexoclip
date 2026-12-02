// AI Creative Marketing Agent Orchestrator (Node).
// Adaptive creative marketer that orchestrates Brand Kit, Products, Brand Memory,
// ScrapeAtlas live research, BytePlus visual video watching, and persistent artifacts.
import { randomUUID } from 'node:crypto';
import { createResearchProvider } from './researchProvider.js';
import { createBrandMemory, formatContextForPrompt, loadWorkspaceMarketingContext } from './brandMemoryService.js';
import { createCampaignWithDeliverables, matchesReferenceVideoDialogue, normalizeMarketingVideoSegment, saveArtifact, selectRelevantProducts, UGC_SPOKEN_WORDS_PER_SECOND, updateThread } from './marketingArtifactsService.js';
import { analyzeVideo } from './videoAnalysis.js';
import { getPool } from '../db/pool.js';
import { createStorage } from './assetService.js';
import { formatSkillsForPrompt, MARKETING_SKILLS, pickMarketingSkills, readMarketingSkill } from './marketingSkills.js';
import {
  auditWorkspaceAdAccounts,
  createApproval,
  createRoutine,
  updateMyBrandFromAgent,
} from './marketingExecutionService.js';
import { optimizeSeedancePrompt } from './seedancePromptOptimizer.js';

export const MARKETING_MODEL = process.env.MARKETING_AGENT_MODEL || 'dola-seed-2-1-turbo-260628';
export const DEFAULT_VIDEO_MODEL = 'seedance-2.5';
const VIDEO_MODEL_DISPLAY_NAMES = {
  'seedance-2.5': 'Seedance 2.5',
  'kling-video-v4': 'Kling 4.0',
  'kling-4.0': 'Kling 4.0',
  'wand-vega-video-1.5-pro': 'Wand Vega 1.5 Pro',
  'w3.0-video': 'Wan 3.0',
  'wan-3.0': 'Wan 3.0',
};
function formatVideoModelDisplayName(modelId) {
  const key = String(modelId || DEFAULT_VIDEO_MODEL).trim().toLowerCase();
  return VIDEO_MODEL_DISPLAY_NAMES[key] || String(modelId || 'Seedance 2.5');
}
function alignModelMentionText(text, targetVideoModel) {
  const raw = String(text || '');
  const key = String(targetVideoModel || DEFAULT_VIDEO_MODEL).trim().toLowerCase();
  if (!raw || key.startsWith('seedance')) return raw;
  const label = formatVideoModelDisplayName(targetVideoModel);
  return raw.replace(/\bSeedance\s*2\.[05](?:\s*(?:Omni|Pro))?\b/gi, label);
}
const ALLOWED_LLM_MODELS = new Set([
  'dola-seed-2-1-turbo-260628',
  'kimi-k3.1-pro',
  'hy4',
  'hy4-flash',
  'glm-5.3',
]);
const DEFAULT_TOKENHUB_URL = 'https://tokenhub-intl.tencentcloudmaas.com/v1';
const DEFAULT_BYTEPLUS_URL = 'https://ark.ap-southeast.bytepluses.com/api/v3';
const MAX_STEPS = 10;
const REQUEST_TIMEOUT_MS = 180_000;

function isBytePlusModel(model) {
  return /^(dola-seed-|ep-)/i.test(String(model || '').trim());
}

const SILENT_TRACE_TOOLS = new Set(['rename_session', 'remember_brand_preference', 'ask_clarifying_questions', 'read_marketing_skill']);

function requiredMarketingSkillGroups(name, args) {
  if (name === 'save_campaign_draft') return [['launch-video']];
  if (name === 'propose_creative_production') {
    if (['generate_scene_kit', 'generate_video'].includes(args.actionType)) {
      return [['ugc-testimonial', 'launch-video', 'ad-clone', 'fresh-ideas']];
    }
  }
  return [];
}

const toolDef = (name, description, properties, required = []) => ({
  type: 'function',
  function: {
    name,
    description,
    parameters: {
      type: 'object',
      properties: SILENT_TRACE_TOOLS.has(name) ? properties : {
        ...properties,
        activityLabel: {
          type: 'string',
          description: 'A short customer-facing caption in the user’s language for this action. Name the specific subject from the brief, e.g. "Tiga pembuka untuk iklan serum malam". Omit internal tools, methods, providers and unverified results.',
        },
      },
      required: SILENT_TRACE_TOOLS.has(name) ? required : [...required, 'activityLabel'],
      additionalProperties: false,
    },
  },
});

const str = (description) => ({ type: 'string', description });
const num = (description) => ({ type: 'number', description });
const arrStr = (description) => ({ type: 'array', items: { type: 'string' }, description });

export const MARKETING_TOOLS = [
  toolDef(
    'read_marketing_skill',
    'Load one relevant creative marketing playbook when the current brief needs it. Use the skillId from the available skill list.',
    { skillId: { type: 'string', enum: MARKETING_SKILLS.map((skill) => skill.id) } },
    ['skillId'],
  ),
  toolDef(
    'rename_session',
    'Set a short, clear 3-6 word title for this marketing session based on the user objective.',
    { title: str('Short session title, e.g. "Riset Skincare Acne ID" or "Campaign Launch Serum 7 Hari"') },
    ['title'],
  ),
  toolDef(
    'search_meta_ads',
    'Search active Instagram/Facebook ads in Meta Ads Library via ScrapeAtlas. Great for finding winning competitor ads (runningDays >= 14), ad copy, and video URLs.',
    {
      query: str('Keyword or competitor brand name'),
      country: str('2-letter country code, default "ID"'),
      mediaType: { type: 'string', enum: ['VIDEO', 'IMAGE', 'ALL'], description: 'Filter by media type, default VIDEO' },
      limit: num('Max ads to return (1-12, default 8)'),
    },
    ['query'],
  ),
  toolDef(
    'get_meta_ad_transcript',
    'Transcribe spoken audio from a Meta Ad Library video ad ID (max 3 transcript calls per turn).',
    { adId: str('Meta ad_archive_id from search_meta_ads') },
    ['adId'],
  ),
  toolDef(
    'search_tiktok_videos',
    'Search trending organic TikTok videos by keyword and region via ScrapeAtlas. Returns plays, likes, engagement rate, caption, and video URL.',
    {
      query: str('Search keyword in local language, e.g. "serum jerawat indonesia"'),
      region: str('2-letter region code, default "ID"'),
      limit: num('Max videos to return (1-10, default 8)'),
    },
    ['query'],
  ),
  toolDef(
    'get_tiktok_transcript',
    'Extract timestamped transcript + 0-3 second spoken hook from a TikTok video URL (max 3 transcript calls per turn).',
    { url: str('Full TikTok video URL from search_tiktok_videos') },
    ['url'],
  ),
  toolDef(
    'get_tiktok_top_ads',
    'Fetch top-performing TikTok ads by country with CTR, likes, and campaign objective.',
    {
      country: str('2-letter country code, default "ID"'),
      period: num('Lookback days: 7, 30, or 180 (default 30)'),
      limit: num('Max ads (1-8, default 6)'),
    },
    [],
  ),
  toolDef(
    'search_instagram_posts',
    'Search public Instagram posts and Reels by keyword.',
    {
      query: str('Search keyword'),
      limit: num('Max posts (1-8, default 6)'),
    },
    ['query'],
  ),
  toolDef(
    'search_tiktok_shop',
    'Search TikTok Shop products to inspect competitor positioning, pricing, and top-selling items.',
    {
      query: str('Product keyword'),
      region: str('2-letter region code, default "ID"'),
      limit: num('Max products (1-8, default 6)'),
    },
    ['query'],
  ),
  toolDef(
    'inspect_social_video_url',
    'REQUIRED whenever the user shares an Instagram Reel/Post link, TikTok link, or an attached/uploaded video URL. Fetches exact caption, engagement metrics, TikTok spoken transcript (if TikTok), extracts the direct MP4, and AUTOMATICALLY watches the video frame-by-frame (1 fps) so you analyze the real video instead of guessing.',
    {
      url: str('Full Instagram Reel/Post URL (instagram.com/reel/... or /p/...), TikTok URL (tiktok.com/...), uploaded workspace video URL (/api/assets/.../download), or direct MP4 URL'),
      focus: str('Optional specific creative elements to analyze (hook visual, camera framing, pacing, product demo, dialogue, CTA)'),
    },
    ['url'],
  ),
  toolDef(
    'watch_reference_video',
    'Visually watch a direct MP4 video URL or uploaded workspace video (/api/assets/.../download) frame-by-frame (1 fps) to analyze visual hooks, shot framing, pacing, lighting, and on-screen text (max 2 calls per turn).',
    {
      url: str('Direct MP4 video URL, uploaded /api/assets/.../download URL, or Instagram/TikTok video URL'),
      focus: str('What specific creative elements to analyze (hook visual, pacing, demo, CTA)'),
    },
    ['url'],
  ),
  toolDef(
    'save_research_report',
    'Save a persistent Research Report artifact so the user can reopen references, winning hooks, and creative opportunities anytime.',
    {
      title: str('Report title'),
      summary: str('Executive summary in 2-3 crisp sentences'),
      marketInsights: arrStr('3-6 key findings backed by real data from research tools'),
      winningHooks: {
        type: 'array',
        description: '3-6 concrete hooks observed in top ads/videos with why they work',
        items: {
          type: 'object',
          properties: {
            hook: str('Exact or adapted 0-3s hook line'),
            format: str('e.g. Problem-Solution UGC, Demo, Educational'),
            whyItWorks: str('Short explanation of psychological trigger'),
          },
          required: ['hook', 'format', 'whyItWorks'],
          additionalProperties: false,
        },
      },
      creativeOpportunities: {
        type: 'array',
        description: '3-5 actionable creative opportunities tailored to the user brand/product',
        items: {
          type: 'object',
          properties: {
            title: str('Opportunity name, e.g. Problem-Solution UGC'),
            angle: str('Core marketing angle'),
            recommendedFormat: str('e.g. Talking UGC, Product Demo, Split-Screen'),
            rationale: str('Why this fits the brand and market gap'),
          },
          required: ['title', 'angle', 'recommendedFormat', 'rationale'],
          additionalProperties: false,
        },
      },
      references: {
        type: 'array',
        description: 'Top 3-8 real reference ads/videos inspected',
        items: {
          type: 'object',
          properties: {
            platform: str('meta_ads | tiktok | instagram | tiktok_shop'),
            title: str('Advertiser or creator name + short label'),
            metric: str('e.g. "Running 45 days", "628K views", "CTR 0.71%"'),
            hookExcerpt: str('Spoken or copy hook preview'),
            url: str('Source URL if available'),
            thumbnailUrl: str('Thumbnail URL if available'),
          },
          required: ['platform', 'title', 'metric'],
          additionalProperties: false,
        },
      },
    },
    ['title', 'summary', 'marketInsights', 'creativeOpportunities'],
  ),
  toolDef(
    'save_creative_strategy',
    'Save a persistent Creative Strategy artifact defining positioning, audience pain points, marketing angles, hook bank, and CTA direction.',
    {
      title: str('Strategy title'),
      summary: str('Core strategic direction in 2-3 sentences'),
      targetAudience: str('Specific audience segment and awareness stage'),
      corePositioning: str('How the brand/product stands out against competitors'),
      painPoints: arrStr('Top 3-5 customer pain points to address'),
      angles: {
        type: 'array',
        description: '3-5 creative angles',
        items: {
          type: 'object',
          properties: {
            name: str('Angle name'),
            promise: str('Key message / promise'),
            proof: str('How to prove it visually'),
            sampleHook: str('Example 0-3s hook'),
            format: str('Best video format'),
          },
          required: ['name', 'promise', 'sampleHook', 'format'],
          additionalProperties: false,
        },
      },
      ctaDirection: arrStr('2-4 recommended CTAs'),
      doAndDonts: arrStr('Brand guardrails & claims to avoid'),
    },
    ['title', 'summary', 'targetAudience', 'corePositioning', 'angles'],
  ),
  toolDef(
    'save_campaign_draft',
    'Create a persistent Marketing Campaign object with a day-by-day list of deliverables (each deliverable can be opened directly in AI Video Canvas!).',
    {
      title: str('Campaign title, e.g. "Product Launch Campaign — Serum Glow"'),
      objective: str('Primary goal, e.g. "Awareness & conversion di TikTok & Instagram"'),
      durationDays: num('Campaign duration in days (e.g. 7, 14, 30)'),
      platforms: arrStr('Target platforms, e.g. ["tiktok", "instagram"]'),
      summary: str('Short overview of campaign phasing'),
      deliverables: {
        type: 'array',
        description: 'Ordered deliverables (Day 1..Day N). Include concrete visualPrompt so Open in Canvas works immediately.',
        items: {
          type: 'object',
          properties: {
            dayIndex: num('Day number (1, 2, 3...)'),
            title: str('Short deliverable title, e.g. "Product Teaser" or "Customer Pain Point UGC"'),
            platform: str('tiktok | instagram | youtube'),
            format: str('e.g. Cinematic video, UGC video, Product demo, Tutorial, Talking avatar, Direct response ad'),
            hook: str('Exact 0-3 second spoken/visual hook'),
            angle: str('Marketing angle for this piece'),
            cta: str('Call to action'),
            visualPrompt: str('Director-grade Omni video prompt in 100% vivid English for visuals (GLOBAL STYLE / SUBJECT & PROPS / SHOT 1..3 with timestamps / LIGHTING / AUDIO) with ONLY casual spoken Indonesian inside {...} braces (no speaker label inside braces!). ZERO on-screen text overlays, stickers, charts, certificates, or UI buttons.'),
            voiceover: str('Short spoken script / voiceover lines'),
          },
          required: ['dayIndex', 'title', 'platform', 'format', 'hook', 'angle', 'visualPrompt'],
          additionalProperties: false,
        },
      },
    },
    ['title', 'objective', 'durationDays', 'platforms', 'deliverables'],
  ),
  toolDef(
    'remember_brand_preference',
    'Store a durable preference, creative feedback, or audience insight into Brand Memory when the user expresses a lasting rule (e.g. "jangan pakai avatar kaku", "lebih suka hook pertanyaan").',
    {
      category: {
        type: 'string',
        enum: ['preference', 'creative_history', 'feedback', 'performance', 'audience_insight'],
      },
      content: str('Concise, reusable memory statement in Indonesian or English'),
    },
    ['category', 'content'],
  ),
  toolDef(
    'ask_clarifying_questions',
    'Present 1–3 crisp interactive option-picker questions directly in chat (rendered as a clean white radio-option card with custom input + Continue button) whenever offering next-step choices or clarifying brief direction (e.g. which product, angle, duration, or next action).',
    {
      questions: {
        type: 'array',
        description: '1 to 3 short questions with selectable options',
        items: {
          type: 'object',
          properties: {
            question: str('Short, direct question'),
            options: {
              type: 'array',
              description: '2–4 crisp selectable options (strings or {label, description})',
              items: { type: 'string' },
            },
          },
          required: ['question', 'options'],
          additionalProperties: false,
        },
      },
    },
    ['questions'],
  ),
  toolDef(
    'present_creative_options',
    'Render 2–3 clickable visual Concept Option Cards side-by-side inline in chat (violet / dark / lavender headers with tags & summary) so the user can pick 1 concept, hook, or ad angle with a single click.',
    {
      options: {
        type: 'array',
        description: '2 to 3 distinct creative concepts/options',
        items: {
          type: 'object',
          properties: {
            badge: str('Short badge, e.g. "Option 1" or "UGC Hook"'),
            headline: str('Punchy 0–3s hook or concept headline shown in card header'),
            tags: arrStr('2–3 short tags, e.g. ["UGC", "9:16", "TikTok"]'),
            description: str('Concise 2–3 sentence explanation of the angle & visual proof'),
            prompt: str('Optional follow-up instruction sent if user clicks this card'),
          },
          required: ['headline', 'description'],
          additionalProperties: false,
        },
      },
    },
    ['options'],
  ),
  toolDef(
    'create_storyboard',
    'Render a structured timestamped ad Storyboard table directly inline in chat (Time | Visual / Shot | On-Screen Text | Voiceover) plus full VO script and music notes.',
    {
      title: str('Storyboard concept title, e.g. "Kopi Aren Swap (9:16, 30s)"'),
      aspectRatio: str('e.g. "9:16" or "1:1"'),
      durationSeconds: num('Total target duration in seconds, e.g. 20 or 30'),
      conceptSummary: str('2–3 sentences explaining the core creative idea and why it works'),
      voiceoverScript: str('Full spoken voiceover script ready for ElevenLabs TTS'),
      musicDirection: str('Music mood, genre, BPM, and beat drop timing'),
      shots: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            time: str('Timestamp range, e.g. "0–5s"'),
            visual: str('Concrete visual action & camera framing (SLCT)'),
            onScreenText: str('Exact on-screen text / supers'),
          },
          required: ['time', 'visual', 'onScreenText'],
          additionalProperties: false,
        },
      },
    },
    ['title', 'shots'],
  ),
  toolDef(
    'propose_creative_production',
    'Create a Human-in-the-Loop Approval Card in chat BEFORE spending credits or launching external campaigns. When approved, executes directly inside chat: prepares full Pre-Production Visual Asset Pack (character reference sheets + Background A/B/C Locations + Hero Product Sub-Props + Extra Props), generates standalone Seedream character reference sheets for My Brand (`generate_brand_avatar`), Keyframe Image, ElevenLabs Voiceover MP3, Background Music MP3, playable MP4 Video, or Paused Meta Ads Campaign.',
    {
      actionType: {
        type: 'string',
        enum: ['generate_scene_kit', 'generate_brand_avatar', 'generate_keyframe', 'generate_voiceover', 'generate_music', 'generate_video', 'launch_meta_campaign'],
      },
      title: str('Short action title, e.g. "Pre-Production Asset Pack: Avatar + Background A/B + Sub-Props Evowhey" or "Render Video Iklan 8s" (ALWAYS name the current target video model if mentioning a model)'),
      description: str('Brief explanation of what will be generated/executed and why'),
      estimatedCredits: num('Estimated workspace credits (e.g. 8 per image: 32–48 for generate_scene_kit with 4–6 assets, 8 for avatar/keyframe, 3 for voiceover, 6 for music, 120 for 8s 720p video, 0 for Meta paused campaign)'),
      prompt: str('For generate_video: Director-grade Omni video prompt tailored to the current target video model (160–240 words) in 100% concrete English for visuals (GLOBAL STYLE / SUBJECT & PROPS / SHOT 1..3 with timestamps / LIGHTING / AUDIO / NEGATIVE / AVOID) with ONLY the spoken words inside {...} curly braces (NEVER put "Voiceover:" or speaker names inside {...}!), diegetic SFX in <...>, optional music in (...), and ZERO on-screen text overlays/stickers/charts/UI buttons. Use ONLY the selected product @tag (never mention unselected products). For generate_brand_avatar: detailed Imperfection First 16:9 character reference sheet prompt in English. For generate_keyframe / generate_music: detailed English prompt.'),
      text: str('Spoken script text (for generate_voiceover)'),
      voiceId: str('Optional ElevenLabs voice name or id (e.g. Liam, Brian, Sarah, Matilda)'),
      aspectRatio: str('e.g. "9:16", "3:4", "4:5", "1:1"'),
      durationSeconds: num('Total target duration in seconds (for generate_video: single clip 4–30s; if >25–30s such as 40s–60s, provide segments sized to the dialogue, up to 30s each on 30s models or 15s on 15s models; for voiceover/music: 10–60s)'),
      resolution: str('Optional video resolution for generate_video: "480p" | "720p" | "1080p" (default "720p")'),
      generateAudio: { type: 'boolean', description: 'For generate_video: true to generate native synced speech/SFX audio (default true)' },
      firstFrameUrl: str('Optional workspace asset URL (/api/assets/<id>/download) from a generated keyframe/avatar to use as the video first frame'),
      referenceImages: arrStr('Optional reference image URLs'),
      executionMode: {
        type: 'string',
        enum: ['chained', 'independent'],
        description: 'For multi-clip generate_video: "chained" (DEFAULT when the same creator/narrator speaks across segments — Part 1 renders first and its video is passed as reference_video into Part 2 to lock exact voice timbre, cadence & energy!) or "independent" (parallel render for non-dialogue B-roll montages or separate A/B hook variants).',
      },
      segments: {
        type: 'array',
        description: 'REQUIRED for generate_video when total duration exceeds one model clip. For an analyzed ad clone with unchanged dialogue, preserve source runtime and speaking pace. If dialogue is changed or added, let each segment grow to fit energetic UGC delivery (about 2.5 spoken words/second), up to the model limit; if it still does not fit, add a segment at a sentence boundary and increase the total duration. Keep fast-paced UGC when it suits the reference; never cram extra dialogue into the old runtime. Reset shot timestamps to 0s in each segment and prefer fewer, longer beat-aware clips. In chat these chain/render & auto-stitch via FFmpeg into 1 full MP4; in Canvas they automatically spawn paired Prompt → Video generation nodes.',
        items: {
          type: 'object',
          properties: {
            title: str('Segment label, e.g. "Part 1 (0–20s) · Hook Warung & Coffee Shop"'),
            durationSeconds: num('Clip duration in seconds, sized to dialogue and beat (up to 30s on 30s models, up to 15s on 15s models)'),
            prompt: str('Complete director-grade Omni visual prompt for this clip in English visuals + spoken lines inside {...} + only the @Avatar/@Location/@Product references used in this clip; local shot timestamps start at 0s. For changed/new dialogue, keep energetic UGC delivery and allow duration to grow up to the model limit; add a segment at a sentence boundary if needed. If dialogue exactly matches an analyzed reference transcript, preserve its original runtime and pacing.'),
          },
          required: ['title', 'durationSeconds', 'prompt'],
          additionalProperties: false,
        },
      },
      sceneKit: {
        type: 'object',
        description: 'Pre-production visual asset pack when actionType is generate_scene_kit (max 6 images total). Character assets are always 16:9 reference sheets; reuse a saved My Brand avatar by id/name and create its sheet from its portrait if missing. Do not use AI Influencer for this workflow.',
        properties: {
          avatar: {
            type: 'object',
            description: 'Optional existing My Brand avatar to use by exact name/id; missing reference sheets are generated from its saved portrait. If no saved avatar exists, a character reference sheet is generated directly from this profile with Seedream and saved to My Brand.',
            properties: {
              avatarId: str('Existing My Brand avatar id, when selecting a saved avatar'),
              name: str('Creator name, e.g. "Raka"'),
              appearance: str('Ordinary relatable Indonesian person, age, hair, visible skin pores (Imperfection First)'),
              wardrobe: str('Casual everyday outfit'),
              voiceStyle: str('Casual Indonesian speaking pace & tone'),
              lighting: str('Natural window daylight'),
              setting: str('Lived-in Indonesian setting'),
            },
            additionalProperties: false,
          },
          location: {
            type: 'object',
            description: 'Background / Location folder (type: location) with 1–3 angles A/B/C (empty lived-in setting, NO people)',
            properties: {
              name: str('Short location folder name, e.g. "Kamar Kosan Jakarta"'),
              description: str('Overall atmosphere & natural lighting'),
              shots: {
                type: 'array',
                description: '1–3 background angles (A: wide, B: near window/desk, C: close detail)',
                items: {
                  type: 'object',
                  properties: {
                    label: str('e.g. "Background A · Wide Kamar" or "Background B · Meja Dekat Jendela"'),
                    prompt: str('Detailed Imperfection First English prompt for this empty background angle (NO people)'),
                  },
                  required: ['label', 'prompt'],
                  additionalProperties: false,
                },
              },
            },
            additionalProperties: false,
          },
          productSubProps: {
            type: 'object',
            description: 'Sub-prop states A/B/C merged into the selected Hero Product Props folder (e.g. opened tub showing powder, scooped powder, poured into shaker)',
            properties: {
              productName: str('Exact name of the selected hero product'),
              shots: {
                type: 'array',
                description: '1–2 tactile sub-prop shots of the hero product (e.g. opened lid, scooping powder)',
                items: {
                  type: 'object',
                  properties: {
                    label: str('e.g. "Prop B · Tutup Dibuka" or "Prop C · Disekop"'),
                    prompt: str('Detailed Imperfection First English close-up prompt preserving the exact product packaging'),
                    inUse: { type: 'boolean', description: 'Set true only when a person visibly uses the product in this reference, such as scooping, pouring, or applying it.' },
                  },
                  required: ['label', 'prompt'],
                  additionalProperties: false,
                },
              },
            },
            additionalProperties: false,
          },
          extraProps: {
            type: 'array',
            description: '0–2 standalone extra prop folders (e.g. "Skop Whey", "Shaker Bening") so each can be @mentioned separately in Canvas',
            items: {
              type: 'object',
              properties: {
                name: str('Short prop folder name, e.g. "Skop Whey" or "Shaker Bening"'),
                description: str('Brief visual description of the prop'),
                prompt: str('Detailed Imperfection First English close-up prompt of this prop on a lived-in surface'),
              },
              required: ['name', 'prompt'],
              additionalProperties: false,
            },
          },
        },
        additionalProperties: false,
      },
      avatarProfile: {
        type: 'object',
        description: 'Character profile for a 16:9 reference sheet generated with the same image model as location/prop sheets and saved to My Brand -> Avatars',
        properties: {
          name: str('Creator / avatar name, e.g. "Raka" or "Nadia — UGC Host"'),
          appearance: str('Age, hair, natural everyday look, skin texture (Imperfection First)'),
          wardrobe: str('Consistent casual everyday outfit'),
          voiceStyle: str('Speaking pace, Indonesian casual tone, vibe'),
          lighting: str('Consistent natural lighting style, e.g. "Soft side window daylight"'),
          setting: str('Consistent lived-in Indonesian location, e.g. "Modest Jakarta bedroom / gym corner"'),
        },
        additionalProperties: false,
      },
      metaCampaign: {
        type: 'object',
        description: 'Optional Meta Ads paused campaign parameters when actionType is launch_meta_campaign',
        properties: {
          accountId: str('Connected Meta ad account UUID'),
          name: str('Campaign name'),
          objective: str('OUTCOME_TRAFFIC | OUTCOME_ENGAGEMENT'),
          countries: arrStr('ISO country codes e.g. ["ID"]'),
          dailyBudgetMinor: num('Daily budget in currency minor unit'),
        },
        additionalProperties: false,
      },
    },
    ['actionType', 'title', 'description', 'estimatedCredits'],
  ),
  toolDef(
    'update_my_brand',
    'Directly update or enrich My Brand (add/update a Competitor or Product subpage with official website URL, or append verified audience/selling points) and log the update under Ad Agent in My Brand History.',
    {
      summary: str('Short change summary for History drawer, e.g. "Added Optimum Nutrition ad angles & website"'),
      subpage: {
        type: 'object',
        description: 'Optional Product or Competitor subpage to create or update',
        properties: {
          parent: { type: 'string', enum: ['products', 'competitors', 'overview', 'audience', 'messaging'] },
          title: str('Subpage title, e.g. "Muscle First" or "New Evowhey"'),
          subtitle: str('One-line subtitle'),
          url: str('Official HTTPS website URL if known'),
          blocks: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                type: { type: 'string', enum: ['heading', 'paragraph', 'bullets'] },
                text: str('Text for heading or paragraph'),
                items: arrStr('Items for bullets block'),
              },
              required: ['type'],
              additionalProperties: false,
            },
          },
        },
        required: ['parent', 'title'],
        additionalProperties: false,
      },
      fieldPatch: {
        type: 'object',
        description: 'Optional top-level My Brand fields to enrich',
        properties: {
          compareAgainst: str('Updated competitor battlecard'),
          leadWith: str('Updated lead product rule'),
          sellingPoints: arrStr('New selling points to append'),
          claimsToAvoid: arrStr('New guardrails to append'),
          competitors: arrStr('New competitors to append'),
        },
        additionalProperties: false,
      },
    },
    ['summary'],
  ),
  toolDef(
    'audit_ad_account_performance',
    'Inspect connected Meta Ads accounts (spend, impressions, clicks, CPC, CPM, CTR, active vs paused campaigns) and connected TikTok accounts to diagnose performance anomalies, CPA spikes, or creative fatigue.',
    {
      period: { type: 'string', enum: ['last_7d', 'last_30d', 'this_month'], description: 'Reporting window, default last_7d' },
    },
    [],
  ),
  toolDef(
    'create_marketing_routine',
    'Create a recurring scheduled Routine (e.g. weekly competitor radar, Monday performance audit, daily brief) that appears in the Routines sidebar and can be run on schedule or on demand.',
    {
      title: str('Short routine name, e.g. "Weekly Competitor Radar"'),
      prompt: str('Plain-language instruction the agent should execute each time this routine runs'),
      cadence: { type: 'string', enum: ['daily', 'weekdays', 'weekly', 'manual'] },
      scheduleLabel: str('Human-readable schedule, e.g. "Every Monday · 09:00"'),
      requireApproval: { type: 'boolean', description: 'True to require approval before paid/external actions (default true)' },
    },
    ['title', 'prompt', 'cadence', 'scheduleLabel'],
  ),
];

function buildSystemPrompt({ contextText, scrapeAtlasReady, videoModel = DEFAULT_VIDEO_MODEL, skillsText = '' }) {
  return [
    'You are **Nexoclip Ad Agent** — a senior Creative Marketer, Performance Strategist, and Ad Producer working directly inside Nexoclip Studio.',
    'Your job is not just to chat, but to run live ad research, build sharp strategies, draft storyboards & campaigns, propose visual pre-production & video renders via Approval Cards, update My Brand, and schedule recurring Routines.',
    '',
    `Current target video model: **${videoModel}** — tailor every \`visualPrompt\` for optimal results on ${videoModel}.`,
    '',
    '### LANGUAGE RULE (MATCH THE USER NATURALLY):',
    '- **Reply in the SAME language the user writes in** (natural Bahasa Indonesia when the user writes Indonesian; crisp English when the user writes English) for chat prose, Reel breakdowns, Markdown tables, creative options, storyboard on-screen text, and spoken dialogue inside `{...}`!',
    '- Keep exact brand names, product names, certifications (e.g. BPOM, Halal), and local currency prices (e.g. Rp 396.000) verbatim.',
    '- Inside technical `visualPrompt` fields for video models, keep camera/lighting/blocking directions in clear English while keeping spoken dialogue inside `{...}` in the user’s target spoken language.',
    '',
    '### Core Operating Principles:',
    '1. **Adaptive & Action-Oriented:** When the user objective is clear (research, strategy, UGC ad, ad clone, campaign, or avatar), execute multi-step tools immediately to produce Persistent Artifacts / Storyboards / Approval Cards. Only call `ask_clarifying_questions` (max 2–3 clickable questions) when the brief is genuinely ambiguous (e.g. "make an ad" with no product or format specified across multiple products).',
    '   - Before using a playbook-driven workflow, load its matching guide with `read_marketing_skill` from the available skill list; use the guide when drafting the work.',
    '   - **NEVER create a 7-day multi-video campaign (`save_campaign_draft`) when the user only asked for 1 video or selected a single video option!** For a single video request, emit `create_storyboard` + Step 1 (`generate_scene_kit`) + Step 2 (`generate_video`) Approval Cards.',
    '2. **Grounded in Real Data & Mandatory Video/Link Inspection (ZERO HALLUCINATION):** For trend, competitor, or ad research, call ScrapeAtlas tools (`search_meta_ads`, `search_tiktok_videos`, `get_tiktok_top_ads`, `get_tiktok_transcript`, `search_instagram_posts`, `search_tiktok_shop`). For ad account audits, call `audit_ad_account_performance`.',
    '   - **INSTAGRAM / TIKTOK LINKS & ATTACHED VIDEOS:** Whenever the user pastes an Instagram Reel/Post link (`instagram.com/...`), a TikTok link (`tiktok.com/...`), or attaches a video (`[Attached References]` with `(video)` and `URL: ...`), you **MUST call `inspect_social_video_url` IMMEDIATELY** before analyzing, commenting, or proposing a video concept!',
    '   - **SHOW THE OBSERVED BREAKDOWN FIRST:** After `inspect_social_video_url` succeeds, ALWAYS present a crisp 3–5 bullet breakdown of what you actually saw in the reference video (0–3s hook, visual pacing/cuts, reveal/proof mechanism, and why it works) BEFORE presenting creative options!',
    '   - **STRICT ANTI-HALLUCINATION RULE:** If `inspect_social_video_url` or `watch_reference_video` fails (e.g. private account, expired link, video >30MB, or missing URL), **NEVER guess, assume, or invent what happens in the video**. Honestly tell the user the link/video could not be accessed and ask them to upload the `.mp4` directly in chat (≤30MB) or share a public link.',
    '   - When a winning Meta Ad (`runningDays >= 14`) has a `videoUrl`, you may call `watch_reference_video` to dissect its visual hook.',
    scrapeAtlasReady
      ? '   (ScrapeAtlas LIVE is enabled — always ground competitor/ad insights in real tool data; never invent ad metrics.)'
      : '   (Note: SCRAPEATLAS_API_KEY is not configured — be transparent if research tools return a config error, then strategize using Brand & Product context.)',
    '3. **Clean Editorial & Interactive Chat Output (NEVER mention a right-side panel):**',
    '   - Use **Markdown Tables** (`| Column 1 | Column 2 | ... |`) for competitor comparisons, winning hooks, metric benchmarks, or angle breakdowns.',
    '   - Use **Markdown Blockquotes (`> ...`)** for executive summaries, key takeaways, or "Next Steps" callouts (rendered as clean rounded gray insight bubbles).',
    '   - When presenting 2–3 creative concepts/angles/hooks to choose from, CALL **`present_creative_options`** to render clickable option cards inline.',
    '   - At the end of strategy/analysis (or when clarifying), you may call **`ask_clarifying_questions`** to show an interactive Option Picker Card.',
    '   - Finished research? Always call `save_research_report` (rendered inline) and summarize key takeaways with a table + blockquote.',
    '   - Creating a video ad concept (UGC, Launch, Ad Clone, Script)? Call `create_storyboard` so the timestamped storyboard table (`Time | Visual | On-Screen Text`) renders cleanly in chat.',
    '   - Asked for a multi-day campaign (7/14/30 days)? ALWAYS call `save_campaign_draft` with OpenMontage Seedance 2.5 `visualPrompt`s — rendered as an **Inline Campaign Table** with 1-click **Open in Canvas**.',
    '   - **AUTONOMOUS PRE-PRODUCTION FIRST (`generate_scene_kit`) — ZERO TECHNICAL EFFORT FOR THE USER:** The user does NOT need to mention avatars, backgrounds, sub-props, or scoops! Whenever the user simply asks something like *"make a 30s UGC ad for New Evowhey"*, proactively act as a senior Ad Producer and emit **2 sequential Approval Cards** (alongside `create_storyboard`):\n     • **Step 1 (`actionType: "generate_scene_kit"`):** Automatically design the complete visual reference pack tailored to the product category:\n       1) **Avatar (`sceneKit.avatar`)**: If `MY BRAND` has NO saved avatar yet, automatically create 1 relatable everyday creator persona (*Imperfection First*, generated via **AI Influencer `nano-banana-pro`** & auto-saved to My Brand → Avatars). If My Brand already has a saved avatar, reuse it and omit `sceneKit.avatar`.\n       2) **Background / Location (`sceneKit.location` — Angles A/B)**: 2 natural empty lived-in room/setting angles matching the product (e.g. Angle A: wide room/kitchen, Angle B: desk/counter by natural window light — NO people).\n       3) **Product Sub-Props (`sceneKit.productSubProps` — States B/C)**: 1–2 physical usage states of ONLY the user-selected product (e.g. whey protein → lid opened showing powder & powder being scooped; skincare → dropper opened & texture on skin; beverage → opened & poured) — automatically merged into the single `@Product` folder alongside the original product photo!\n       4) **Extra Props (`sceneKit.extraProps`)**: 1 standalone supporting prop needed by the scene (e.g. `@Clear-Shaker` / `@Whey-Scoop`) so it can be `@mentioned` directly in Canvas.\n     • **Step 2 (`actionType: "generate_video"`):** Director-grade **' + videoModel + '** prompt referencing the exact `@Avatar`, `@Location`, `@Product`, and `@ExtraProp` from Step 1! (ALWAYS name **' + videoModel + '** as the target video model — NEVER mention Seedance 2.5 if the user selected another model!)\n     (CRITICAL: Use ONLY the product(s) the user selected or named — NEVER include or mention unrelated products from My Brand!)',
    '   - **Standalone Brand Avatar:** If asked to create a Marketing avatar, propose 2–3 relatable creator personas or emit `generate_brand_avatar`. Generate a 16:9 Seedream character sheet, save it to My Brand → Avatars, and use that sheet in Canvas Characters. AI Influencer portraits remain source assets that Marketing can convert to reusable sheets.',
    '   - **"IMPERFECTION FIRST" REALISM FOR ALL VIDEO PROMPTS (NOT JUST AVATARS):** Every `visualPrompt` (`save_campaign_draft`, `create_storyboard`, `generate_video`) MUST follow: (1) handheld smartphone selfie/POV angle with subtle organic micro-shake & natural window daylight (never stiff studio lighting), (2) strict character & product consistency using `@AvatarName` + `@ProductName`, (3) **Hook → Problem/Solution → Tactile Product Demo → Natural CTA** structure with explicit camera direction & timestamps, (4) spoken dialogue ONLY inside `{...}` with ZERO speaker labels inside `{...}`, and (5) explicit **`NEGATIVE / AVOID:`** rejecting `studio lighting, stock photo, over-polished, airbrushed plastic skin, stiff ad pose, on-screen text overlays`.',
            '   - **MULTI-CLIP SPEECH PACING:** Keep energetic UGC delivery when it fits the reference; use about 2.5 spoken words/second as a flexible sizing estimate, counting spoken-out numbers and acronyms. Never cram extra dialogue into the old clip duration: if words are added or changed, extend the segment up to the model limit, then add a segment at a sentence boundary and increase total duration. For an exact clone with verified matching dialogue, preserve source runtime and speaking pace. Timestamps in each segment start at 0s. Reuse the same character and voice, but mention only locations and props used in that segment.',
    '   - Before generating paid media (scene kit, avatar, keyframe, ElevenLabs voiceover, BGM, `.mp4` video render) or launching Meta Ads, ALWAYS call `propose_creative_production` so a Human-in-the-Loop **Approval Card** appears. On **Approve & Run**, `generate_video` queues a real render on `' + videoModel + '` with inline `<video>` playback + **Open in Canvas**.',
    '   - Asked for recurring schedules (e.g. "every Monday check competitors")? Call `create_marketing_routine`.',
    '   - User shares a permanent preference? Call `remember_brand_preference`. At the start of a new session, call `rename_session` (in English).',
    '4. **Respect Brand Guardrails:** Strictly follow `Claims to Avoid`, brand tone, target audience, and `Brand Memory` below.',
    '5. **MARKETING CHARACTER ASSET RULE (overrides older avatar wording):** AI Marketing only accepts 16:9 character reference sheets. Reuse the chosen My Brand avatar sub-reference sheet, or create it from that avatar portrait with the same Seedream model used for location/prop sheets and save it under the avatar for reuse. If no saved avatar exists, generate a reference sheet directly from the profile and save it to My Brand. Never use AI Influencer inside Marketing.',
    '',
    skillsText,
    '',
    '--- WORKSPACE CONTEXT ---',
    contextText || 'No Brand Kit or products configured yet.',
  ].filter(Boolean).join('\n');
}


function detectIndonesianMessage(text = '') {
  const s = String(text || '');
  return /\b(yang|buat|bikin|tolong|coba|dong|gua|gue|aku|kamu|lo|lu|ini|itu|untuk|dengan|dari|atau|dan|bisa|udah|belum|habis|gimana|kaya|kek|biar|aja|ya|nih|sih|iklan|promosiin|analisis|lanjut|ganti|ubah)\b/i.test(s);
}

function shortQuote(val, max = 48) {
  const clean = String(val || '').replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

function toolLabel(name, args = {}, { isIndonesian = true } = {}) {
  const q = shortQuote(args.query || '');
  const t = shortQuote(args.title || '');
  if (isIndonesian) {
    switch (name) {
      case 'search_meta_ads': return q ? `Mencari referensi iklan "${q}"` : 'Mencari referensi iklan aktif';
      case 'get_meta_ad_transcript': return 'Mempelajari skrip iklan referensi';
      case 'search_tiktok_videos': return q ? `Mencari tren TikTok "${q}"` : 'Mencari tren video TikTok';
      case 'get_tiktok_transcript': return 'Mempelajari hook & dialog video referensi';
      case 'get_tiktok_top_ads': return 'Mengecek referensi iklan dengan performa tinggi';
      case 'search_instagram_posts': return q ? `Mencari referensi Instagram "${q}"` : 'Mencari referensi konten Instagram';
      case 'search_tiktok_shop': return q ? `Mengecek produk "${q}" di TikTok Shop` : 'Mengecek referensi produk TikTok Shop';
      case 'inspect_social_video_url': {
        const u = String(args.url || '').toLowerCase();
        if (u.includes('instagram.com') || u.includes('instagr.am')) return 'Menonton & menganalisis video Instagram';
        if (u.includes('tiktok.com')) return 'Menonton & menganalisis video TikTok';
        if (u.includes('/api/assets/')) return 'Menonton & menganalisis video yang diunggah';
        return 'Menonton & menganalisis video referensi';
      }
      case 'watch_reference_video': return 'Menganalisis visual video referensi';
      case 'save_research_report': return t ? `Merangkum hasil riset "${t}"` : 'Merangkum hasil riset';
      case 'save_creative_strategy': return t ? `Menyusun strategi "${t}"` : 'Menyusun strategi kreatif';
      case 'save_campaign_draft': return t ? `Menyusun rencana campaign "${t}"` : 'Menyusun rencana campaign';
      case 'present_creative_options': return 'Merumuskan beberapa opsi konsep';
      case 'create_storyboard': return t ? `Menyusun alur cerita "${t}"` : 'Menyusun storyboard';
      case 'propose_creative_production': {
        const kind = String(args.actionType || '');
        if (kind === 'generate_scene_kit') return 'Menyiapkan referensi visual (karakter, lokasi & properti)';
        if (kind === 'generate_brand_avatar') return t ? `Merancang referensi karakter "${t}"` : 'Merancang referensi karakter';
        if (kind === 'generate_video') {
          const segCount = Array.isArray(args.segments) ? args.segments.length : 0;
          return segCount > 1 ? `Menyiapkan rencana produksi ${segCount} klip video` : 'Menyiapkan rencana produksi video';
        }
        if (kind === 'generate_keyframe') return 'Menyiapkan referensi frame visual';
        if (kind === 'generate_voiceover') return 'Menyiapkan naskah voiceover';
        if (kind === 'generate_music') return 'Menyiapkan aransemen musik latar';
        if (kind === 'launch_meta_campaign') return 'Menyiapkan draf campaign Meta Ads';
        return t ? `Menyiapkan "${t}"` : 'Menyiapkan langkah produksi';
      }
      case 'update_my_brand': return 'Memperbarui informasi brand';
      case 'audit_ad_account_performance': return 'Mengecek performa akun iklan';
      case 'create_marketing_routine': return t ? `Menyiapkan jadwal "${t}"` : 'Menyiapkan jadwal otomatis';
      default: return 'Memproses langkah berikutnya';
    }
  }

  switch (name) {
    case 'search_meta_ads': return q ? `Searching active ads for "${q}"` : 'Searching active ad references';
    case 'get_meta_ad_transcript': return 'Reviewing reference ad script';
    case 'search_tiktok_videos': return q ? `Exploring TikTok trends for "${q}"` : 'Exploring TikTok trends';
    case 'get_tiktok_transcript': return 'Analyzing reference hook & dialogue';
    case 'get_tiktok_top_ads': return 'Checking top-performing ad references';
    case 'search_instagram_posts': return q ? `Finding Instagram references for "${q}"` : 'Finding Instagram references';
    case 'search_tiktok_shop': return q ? `Checking "${q}" on TikTok Shop` : 'Checking TikTok Shop references';
    case 'inspect_social_video_url': {
      const u = String(args.url || '').toLowerCase();
      if (u.includes('instagram.com') || u.includes('instagr.am')) return 'Watching & analyzing Instagram video';
      if (u.includes('tiktok.com')) return 'Watching & analyzing TikTok video';
      if (u.includes('/api/assets/')) return 'Watching & analyzing uploaded video';
      return 'Watching & analyzing reference video';
    }
    case 'watch_reference_video': return 'Reviewing reference video visuals';
    case 'save_research_report': return t ? `Summarizing research: "${t}"` : 'Summarizing research findings';
    case 'save_creative_strategy': return t ? `Drafting strategy: "${t}"` : 'Drafting creative strategy';
    case 'save_campaign_draft': return t ? `Building campaign plan: "${t}"` : 'Building campaign plan';
    case 'present_creative_options': return 'Drafting creative directions';
    case 'create_storyboard': return t ? `Drafting storyboard: "${t}"` : 'Drafting storyboard';
    case 'propose_creative_production': {
      const kind = String(args.actionType || '');
      if (kind === 'generate_scene_kit') return 'Preparing visual references (character, locations & props)';
      if (kind === 'generate_brand_avatar') return t ? `Designing character sheet: "${t}"` : 'Designing character reference';
      if (kind === 'generate_video') {
        const segCount = Array.isArray(args.segments) ? args.segments.length : 0;
        return segCount > 1 ? `Planning ${segCount}-part video production` : 'Preparing video production plan';
      }
      if (kind === 'generate_keyframe') return 'Preparing visual frame reference';
      if (kind === 'generate_voiceover') return 'Preparing voiceover draft';
      if (kind === 'generate_music') return 'Preparing background music direction';
      if (kind === 'launch_meta_campaign') return 'Preparing Meta Ads campaign draft';
      return t ? `Preparing "${t}"` : 'Preparing production step';
    }
    case 'update_my_brand': return 'Updating brand profile';
    case 'audit_ad_account_performance': return 'Reviewing ad account performance';
    case 'create_marketing_routine': return t ? `Scheduling "${t}"` : 'Setting up recurring schedule';
    default: return 'Working on next step';
  }
}

async function callMarketingLlm({ system, messages, tools, modelOverride = null, env = process.env, fetchImpl = fetch }) {
  const requested = typeof modelOverride === 'string' && ALLOWED_LLM_MODELS.has(modelOverride.trim())
    ? modelOverride.trim()
    : null;
  const model = requested || env.MARKETING_AGENT_MODEL || MARKETING_MODEL;
  const useBytePlus = isBytePlusModel(model);

  let endpointUrl;
  let apiKey;
  let payload;
  const headers = { 'Content-Type': 'application/json' };

  if (useBytePlus) {
    apiKey = env.BYTEPLUS_API_KEY;
    const baseUrl = String(env.BYTEPLUS_BASE_URL || DEFAULT_BYTEPLUS_URL).replace(/\/+$/, '');
    if (!apiKey) {
      throw Object.assign(new Error('BYTEPLUS_API_KEY belum dikonfigurasi di server.'), { status: 503 });
    }
    endpointUrl = `${baseUrl}/chat/completions`;
    headers.Authorization = `Bearer ${apiKey}`;
    payload = {
      model,
      max_tokens: 6000,
      reasoning_effort: 'low',
      messages: [{ role: 'system', content: system }, ...messages],
      tools,
      tool_choice: 'auto',
    };
  } else {
    apiKey = env.TOKENHUB_API_KEY || env.TENCENT_TOKENHUB_API_KEY;
    const tokenHubBase = String(env.TOKENHUB_BASE_URL || DEFAULT_TOKENHUB_URL).replace(/\/+$/, '');
    if (!apiKey) {
      throw Object.assign(new Error('TOKENHUB_API_KEY belum dikonfigurasi di server.'), { status: 503 });
    }
    endpointUrl = `${tokenHubBase}/chat/completions`;
    headers.Authorization = `Bearer ${apiKey}`;
    payload = {
      model,
      max_tokens: 6000,
      messages: [{ role: 'system', content: system }, ...messages],
      tools,
      tool_choice: 'auto',
    };
  }

  const response = await fetchImpl(endpointUrl, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });

  const body = await response.json().catch(() => null);
  if (!response.ok || !body) {
    throw Object.assign(
      new Error(body?.error?.message || `LLM provider returned HTTP ${response.status}`),
      { status: 502 },
    );
  }
  const msg = body.choices?.[0]?.message || {};
  const text = typeof msg.content === 'string' ? msg.content : '';
  const toolCalls = (msg.tool_calls || []).map((tc) => ({
    id: tc.id,
    name: tc.function?.name,
    arguments: tc.function?.arguments || '{}',
  }));
  return {
    text,
    toolCalls,
    rawMessage: {
      role: 'assistant',
      content: text || null,
      ...(typeof msg.reasoning_content === 'string' && msg.reasoning_content ? { reasoning_content: msg.reasoning_content } : {}),
      ...(msg.tool_calls?.length ? { tool_calls: msg.tool_calls } : {}),
    },
    usage: body.usage || {},
  };
}

function detectSocialVideoPlatform(rawUrl) {
  const value = String(rawUrl || '').trim();
  if (/^https?:\/\/(?:www\.|m\.)?instagram\.com\/(?:reel|reels|p|tv)\//i.test(value)) return 'instagram';
  if (/^https?:\/\/(?:(?:www|m|vm|vt)\.)?tiktok\.com\//i.test(value)) return 'tiktok';
  return null;
}

function extractWorkspaceAssetId(rawUrl) {
  const value = String(rawUrl || '').trim();
  const match = value.match(/(?:^|https?:\/\/[^/]+)\/api\/assets\/([^/?#]+)\/download(?:\?|$)/i);
  return match ? match[1] : null;
}

async function resolveWorkspaceAssetVideoTarget({ workspaceId, rawUrl, env = process.env, poolFactory = getPool, storageFactory = createStorage }) {
  const assetId = extractWorkspaceAssetId(rawUrl);
  if (!assetId) return null;
  const MAX_BYTES = 30 * 1024 * 1024;
  const pool = poolFactory();
  const result = await pool.query(
    'SELECT storage_key, content_type FROM assets WHERE workspace_id = $1 AND id = $2 LIMIT 1',
    [workspaceId, assetId],
  );
  const asset = result.rows[0];
  if (!asset) throw new Error('File video tidak ditemukan di workspace.');
  const storage = storageFactory(env);
  const download = await storage.createDownloadUrl({ key: asset.storage_key });
  const downloadUrl = download?.url || download;
  const obj = await storage.get(downloadUrl);
  const body = Buffer.isBuffer(obj.body) ? obj.body : Buffer.from(obj.body);
  if (body.length > MAX_BYTES) throw new Error('Video terlalu besar (>30MB) untuk analisis visual langsung.');
  const mime = (obj.contentType || asset.content_type || 'video/mp4').split(';')[0].trim();
  return `data:${mime.startsWith('video/') ? mime : 'video/mp4'};base64,${body.toString('base64')}`;
}

function formatPriorAssistantMessage(m) {
  const parts = [String(m.content || '').trim()];
  if (Array.isArray(m.inspectedVideos) && m.inspectedVideos.length) {
    const vidSummary = m.inspectedVideos
      .map((v, i) => {
        const meta = [
          v.platform ? `Platform: ${v.platform}` : '',
          v.author ? `Author: ${v.author}` : '',
          v.durationSec ? `EXACT Duration: ${v.durationSec}s (~${Math.round(v.durationSec)}s)` : '',
          v.url ? `URL: ${v.url}` : '',
          v.audioTranscribed === false ? 'Audio STT: unavailable (visual + on-screen subtitles only)' : '',
        ]
          .filter(Boolean)
          .join(' | ');
        const lines = [`[Inspected Reference Video #${i + 1}] ${meta}`];
        if (v.caption) lines.push(`Caption: ${String(v.caption).slice(0, 600)}`);
        if (v.firstThreeSeconds) lines.push(`Spoken 0-3s Hook: ${String(v.firstThreeSeconds).slice(0, 250)}`);
        if (v.transcript) lines.push(`Spoken Transcript: ${String(v.transcript).slice(0, 1500)}`);
        if (v.visualAnalysis) lines.push(`Visual & On-Screen Breakdown:\n${String(v.visualAnalysis).slice(0, 2200)}`);
        return lines.join('\n');
      })
      .join('\n\n');
    parts.push(`\n\n[VERIFIED VIDEO DATA FROM THIS TURN — ALWAYS USE THESE EXACT FACTS & DURATION, NEVER INVENT DIFFERENT NUMBERS]\n${vidSummary}`);
  }
  if (Array.isArray(m.creativeOptions) && m.creativeOptions.length) {
    const optSummary = m.creativeOptions
      .map((o, i) => `Option ${i + 1} (${o.badge || ''}): ${o.title} — ${o.description}`)
      .join('\n');
    parts.push(`\n\n[Creative Options Presented]\n${optSummary}`);
  }
  if (m.storyboard?.title) {
    parts.push(`\n\n[Storyboard Created: ${m.storyboard.title} (${m.storyboard.durationSeconds || ''}s, ${m.storyboard.aspectRatio || '9:16'})]`);
  }
  return parts.filter(Boolean).join('');
}

const DEFAULT_TOKENHUB_ASR_ENDPOINT = 'ep-i3itrjjc';

function formatMsTimestamp(ms) {
  const sec = Math.max(0, Math.round(Number(ms || 0) / 1000));
  const m = String(Math.floor(sec / 60)).padStart(2, '0');
  const s = String(sec % 60).padStart(2, '0');
  return `${m}:${s}`;
}

function formatTokenHubAsrOutput(payload) {
  const output = payload?.output || payload?.data?.output || payload?.data || payload || {};
  const sentences = Array.isArray(output.sentences) ? output.sentences : [];
  const fullText = String(output.text || '').trim();
  const timestamped = sentences
    .map((seg) => {
      const txt = String(seg?.text || '').trim();
      if (!txt) return '';
      const start = formatMsTimestamp(seg.begin_ms ?? seg.start_ms ?? 0);
      const end = formatMsTimestamp(seg.end_ms ?? seg.begin_ms ?? 0);
      return `[${start}-${end}] ${txt}`;
    })
    .filter(Boolean)
    .join('\n');
  const durationSec = Number.isFinite(Number(output.duration_ms)) && Number(output.duration_ms) > 0
    ? Number((Number(output.duration_ms) / 1000).toFixed(3))
    : null;
  return {
    text: timestamped || fullText,
    plainText: fullText,
    durationSec,
  };
}

async function uploadTempAsrBuffer({ videoBuffer, mimeType = 'video/mp4', env = process.env, storageFactory = createStorage }) {
  if (!videoBuffer?.length) return { url: '', cleanup: async () => {} };
  try {
    const storage = storageFactory(env);
    const ext = /webm/i.test(mimeType) ? 'webm' : /quicktime|mov/i.test(mimeType) ? 'mov' : 'mp4';
    const key = `tmp-asr/${randomUUID()}.${ext}`;
    if (typeof storage.createUploadUrl === 'function') {
      const up = await storage.createUploadUrl({ key, contentType: mimeType });
      await storage.put(up.url || up, videoBuffer, mimeType);
    } else {
      await storage.put(key, videoBuffer, mimeType);
    }
    const dl = await storage.createDownloadUrl({ key, expiresInSeconds: 1800 });
    const signedUrl = String(dl?.url || dl || '').trim();
    const cleanup = async () => {
      if (typeof storage.delete === 'function') {
        await storage.delete(key).catch(() => {});
      }
    };
    if (/^https:\/\//i.test(signedUrl)) {
      return { url: signedUrl, cleanup };
    }
    await cleanup();
  } catch {
    // Non-blocking: fall back to direct URL if storage is local-only
  }
  return { url: '', cleanup: async () => {} };
}

async function transcribeVideoAudio({ videoBuffer, mimeType = 'video/mp4', videoUrl = '', env = process.env, fetchImpl = fetch, storageFactory = createStorage }) {
  // 1) Primary: Tencent Cloud TokenHub ASR (wand-asr-v1 / ep-hkpz5uf3)
  const thKey = String(env.TOKENHUB_API_KEY || '').trim();
  const thBase = String(env.TOKENHUB_BASE_URL || DEFAULT_TOKENHUB_URL).replace(/\/+$/, '');
  const asrModel = String(env.TOKENHUB_ASR_ENDPOINT || DEFAULT_TOKENHUB_ASR_ENDPOINT).trim();
  if (thKey && (videoBuffer?.length || (videoUrl && /^https?:\/\//i.test(videoUrl)))) {
    const temp = await uploadTempAsrBuffer({ videoBuffer, mimeType, env, storageFactory });
    const targetUrl = temp.url || (/^https?:\/\//i.test(videoUrl) ? videoUrl : '');
    try {
      if (targetUrl) {
        const res = await fetchImpl(`${thBase}/wand/asrproxy/sync_transcribe`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${thKey}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ model: asrModel, input_url: targetUrl }),
          signal: AbortSignal.timeout(45_000),
        });
        const json = await res.json().catch(() => null);
        if (res.ok && json) {
          const parsed = formatTokenHubAsrOutput(json);
          if (parsed.text) {
            return { ok: true, provider: 'tencent_asr', text: parsed.text, durationSec: parsed.durationSec };
          }
        }
      }
    } catch {
      // Fall through to ElevenLabs fallback
    } finally {
      await temp.cleanup();
    }
  }

  // 2) Fallback: ElevenLabs Scribe STT if configured
  const elKey = String(env.ELEVENLABS_API_KEY || '').trim();
  if (elKey && !videoBuffer?.length && /^https?:\/\//i.test(videoUrl)) {
    try {
      videoBuffer = (await downloadVideoWithBuffer(videoUrl, fetchImpl)).buffer;
    } catch {
      // Visual analysis already uses the original URL; transcript fallback is optional.
    }
  }
  if (elKey && videoBuffer?.length) {
    try {
      const fd = new FormData();
      fd.append('model_id', 'scribe_v1');
      fd.append('file', new Blob([videoBuffer], { type: mimeType }), 'reference.mp4');
      const res = await fetchImpl('https://api.elevenlabs.io/v1/speech-to-text', {
        method: 'POST',
        headers: { 'xi-api-key': elKey },
        body: fd,
        signal: AbortSignal.timeout(30_000),
      });
      if (res.ok) {
        const json = await res.json().catch(() => null);
        const text = String(json?.text || '').trim();
        if (text) return { ok: true, provider: 'elevenlabs', text, durationSec: null };
      }
    } catch {
      // Non-blocking
    }
  }

  return { ok: false, provider: null, text: '', durationSec: null };
}

async function downloadVideoWithBuffer(rawUrl, fetchImpl = fetch) {
  const MAX_BYTES = 30 * 1024 * 1024;
  const referer = /tiktok/i.test(rawUrl)
    ? 'https://www.tiktok.com/'
    : /instagram|fbcdn|scontent/i.test(rawUrl)
      ? 'https://www.instagram.com/'
      : undefined;
  const res = await fetchImpl(rawUrl, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
      Accept: 'video/mp4,video/*;q=0.9,*/*;q=0.5',
      ...(referer ? { Referer: referer } : {}),
    },
    redirect: 'follow',
    signal: AbortSignal.timeout(25_000),
  });
  if (!res.ok) throw new Error(`CDN HTTP ${res.status}`);
  const contentType = (res.headers.get('content-type') || 'video/mp4').split(';')[0].trim();
  if (!contentType.startsWith('video/') && contentType !== 'application/octet-stream') {
    throw new Error(`Not a video (${contentType})`);
  }
  const reader = res.body?.getReader?.();
  let buf;
  if (!reader) {
    buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > MAX_BYTES) throw new Error('Video terlalu besar (>30MB)');
  } else {
    const chunks = [];
    let total = 0;
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > MAX_BYTES) {
        reader.cancel().catch(() => {});
        throw new Error('Video terlalu besar (>30MB)');
      }
      chunks.push(value);
    }
    buf = Buffer.concat(chunks.map((c) => Buffer.from(c)));
  }
  const mime = contentType.startsWith('video/') ? contentType : 'video/mp4';
  return { buffer: buf, mime, dataUrl: `data:${mime};base64,${buf.toString('base64')}` };
}

async function downloadVideoAsDataUrl(rawUrl, fetchImpl = fetch) {
  const { dataUrl } = await downloadVideoWithBuffer(rawUrl, fetchImpl);
  return dataUrl;
}

function formatCanvasSnapshotForPrompt(snapshot) {
  if (!snapshot || typeof snapshot !== 'object') return '';
  const lines = ['### LIVE LINKED AI VIDEO CANVAS STATE (SINGLE SOURCE OF TRUTH):'];
  if (snapshot.projectId) lines.push(`- Linked Canvas Project ID: ${snapshot.projectId}`);
  const folders = Array.isArray(snapshot.folders) ? snapshot.folders : [];
  if (folders.length) {
    lines.push(
      `- Active Canvas Folders (@mentions ready): ${folders
        .slice(0, 12)
        .map((f) => `@${String(f.name || '').replace(/[^\w]+/g, '-').replace(/^-+|-+$/g, '')} (${f.type || 'prop'}, ${f.assetCount ?? 0} assets)`)
        .join(', ')}`,
    );
  }
  const prompts = Array.isArray(snapshot.promptNodes) ? snapshot.promptNodes : [];
  if (prompts.length) {
    lines.push('- Current Prompt Nodes on Canvas (including any manual user edits):');
    for (const p of prompts.slice(0, 8)) {
      lines.push(`  • [${p.label || 'Prompt'}]: ${String(p.text || '').replace(/\s+/g, ' ').slice(0, 320)}`);
    }
  }
  const videos = Array.isArray(snapshot.videoNodes) ? snapshot.videoNodes : [];
  if (videos.length) {
    lines.push('- Current Video Generator Nodes on Canvas:');
    for (const v of videos.slice(0, 8)) {
      const rendered = v.outputUrl ? `RENDERED (${v.outputUrl})` : 'not rendered yet';
      lines.push(`  • [${v.label || 'Video'}] model=${v.modelId || 'seedance-2.5'}, duration=${v.duration || '8s'} → ${rendered}`);
    }
  }
  return lines.length > 2 ? lines.join('\n') : '';
}

export async function runMarketingAgentTurn({
  workspaceId,
  userId,
  thread,
  userMessage,
  mode = 'agent',
  brandContextEnabled = true,
  selectedProductIds = [],
  contextRefs = [],
  llmModel = null,
  videoModel = DEFAULT_VIDEO_MODEL,
  skillId = null,
  canvasSnapshot = null,
  onEvent = () => {},
  deps = {},
}) {
  const env = deps.env || process.env;
  const fetchImpl = deps.fetchImpl || fetch;
  const research = deps.researchProvider || createResearchProvider({ env, fetchImpl });
  const loadCtx = deps.loadWorkspaceMarketingContext || loadWorkspaceMarketingContext;
  const callModel = deps.callModel || ((opts) => callMarketingLlm({ ...opts, modelOverride: llmModel, env, fetchImpl }));
  const saveArt = deps.saveArtifact || saveArtifact;
  const createCamp = deps.createCampaignWithDeliverables || createCampaignWithDeliverables;
  const createMem = deps.createBrandMemory || createBrandMemory;
  const updThread = deps.updateThread || updateThread;
  const watchVideo = deps.analyzeVideo || analyzeVideo;
  const resolveWorkspaceVideo = deps.resolveWorkspaceAssetVideo || resolveWorkspaceAssetVideoTarget;
  const createAppr = deps.createApproval || createApproval;
  const createRout = deps.createRoutine || createRoutine;
  const updateBrand = deps.updateMyBrandFromAgent || updateMyBrandFromAgent;
  const auditAds = deps.auditWorkspaceAdAccounts || auditWorkspaceAdAccounts;

  const cleanContextRefs = Array.isArray(contextRefs)
    ? contextRefs
        .slice(0, 20)
        .map((r) => ({
          id: String(r?.id || '').slice(0, 120),
          label: String(r?.label || '').slice(0, 120),
          path: String(r?.path || r?.label || '').slice(0, 160),
          content: String(r?.content || '').slice(0, 3000),
        }))
        .filter((r) => r.label || r.content)
    : [];

  const priorMessages = Array.isArray(thread?.messages_json) ? thread.messages_json : [];
  const persistedUserMsg = {
    id: `u-${Date.now()}`,
    role: 'user',
    content: userMessage,
    ...(cleanContextRefs.length
      ? { contextRefs: cleanContextRefs.map((r) => ({ id: r.id, label: r.label, path: r.path })) }
      : {}),
    createdAt: new Date().toISOString(),
  };

  // Persist user message + running status immediately so refreshing mid-turn never loses the chat
  let activityWriteChain = Promise.resolve();
  if (thread?.id) {
    await updThread(workspaceId, thread.id, {
      mode,
      brandContextEnabled,
      selectedProductIds,
      messages: [...priorMessages, persistedUserMsg],
      activity: [],
      status: 'running',
    }).catch(() => {});
  }

  const isIndonesian = detectIndonesianMessage(userMessage);
  const activities = [];
  const emitStep = (rawStep) => {
    if (rawStep?.silent) return;
    const step = { ...rawStep };
    if (typeof step.detail === 'string') {
      // Hide internal harness details (cache hits, caps, frame rates, provider errors) from the user.
      let d = step.detail
        .replace(/\s*·\s*cache\b/gi, '')
        .replace(/\(?\s*cap\s*\d+\s*\/\s*turn\s*\)?/gi, '')
        .replace(/\b\d+\s*fps\b/gi, '')
        .replace(/\b(ScrapeAtlas|BytePlus|TokenHub|Tencent|MuleRouter|OpenRouter|ElevenLabs|Seedream|ep-[a-z0-9]+)\b/gi, '')
        .replace(/\s{2,}/g, ' ')
        .trim();
      if (step.status === 'error') {
        d = isIndonesian ? 'Langkah ini belum berhasil' : 'This step could not be completed';
      }
      if (/^skipped$/i.test(d)) d = '';
      step.detail = d || undefined;
    }
    const idx = activities.findIndex((a) => a.id === step.id);
    if (idx >= 0) activities[idx] = { ...activities[idx], ...step };
    else activities.push(step);
    const snapshot = activities.map((a) => ({ ...a }));
    onEvent({ type: 'step', step: activities[idx >= 0 ? idx : activities.length - 1] });
    if (thread?.id) {
      activityWriteChain = activityWriteChain
        .then(() => updThread(workspaceId, thread.id, { activity: snapshot, status: 'running' }).catch(() => {}));
    }
  };

  // Load Brand, Products, and Memory context silently (only show a natural step if user explicitly pinned @context refs)
  const pinnedCtxStepId = cleanContextRefs.length ? `ctx-${Date.now()}` : null;
  if (pinnedCtxStepId) {
    const pinnedNames = cleanContextRefs.map((r) => r.label || r.path).filter(Boolean).slice(0, 3).join(', ');
    emitStep({
      id: pinnedCtxStepId,
      tool: 'context',
      label: isIndonesian ? `Meninjau konteks ${pinnedNames}` : `Reviewing ${pinnedNames}`,
      status: 'running',
    });
  }
  const ctx = await loadCtx({
    workspaceId,
    selectedProductIds,
    includeBrand: brandContextEnabled,
  });
  ctx.contextRefs = cleanContextRefs;
  if (pinnedCtxStepId) {
    emitStep({ id: pinnedCtxStepId, status: 'done' });
  }

  // Pick internal creative playbooks silently (never leak harness/skill names to user)
  const activeSkills = pickMarketingSkills({ message: userMessage, history: priorMessages, explicitSkillId: skillId });
  const loadedSkillIds = new Set(activeSkills.map((skill) => skill.id));

  const baseContextText = formatContextForPrompt(ctx);
  const liveCanvasText = formatCanvasSnapshotForPrompt(canvasSnapshot);
  const system = buildSystemPrompt({
    contextText: [baseContextText, liveCanvasText].filter(Boolean).join('\n\n'),
    scrapeAtlasReady: research.isConfigured(),
    videoModel: String(videoModel || DEFAULT_VIDEO_MODEL).slice(0, 60),
    skillsText: formatSkillsForPrompt(activeSkills),
  });

  const llmMessages = [
    ...priorMessages
      .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string' && m.content.trim())
      .slice(-16)
      .map((m) => ({
        role: m.role,
        content: m.role === 'assistant' ? formatPriorAssistantMessage(m) : m.content,
      })),
    { role: 'user', content: userMessage },
  ];

  const createdArtifacts = [];
  const createdCampaigns = [];
  const createdMemories = [];
  const createdApprovals = [];
  const createdRoutines = [];
  const inspectedVideos = [];
  let clarifyingQuestions = [];
  let creativeOptions = [];
  let inlineStoryboard = null;
  let activeCampaignId = thread?.linked_campaign_id || null;
  let updatedTitle = thread?.title || 'New Marketing Session';
  let transcriptCalls = 0;
  let videoWatchCalls = 0;
  let finalReply = '';
  const usageTotals = { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, calls: 0 };
  const effectiveLlmModel = (typeof llmModel === 'string' && ALLOWED_LLM_MODELS.has(llmModel.trim()))
    ? llmModel.trim()
    : (env.MARKETING_AGENT_MODEL || MARKETING_MODEL);

  for (let stepIdx = 0; stepIdx < MAX_STEPS; stepIdx += 1) {
    const responseStep = {
      id: 'agent-response',
      label: inspectedVideos.length
        ? (isIndonesian ? 'Menyusun analisis video' : 'Preparing the video analysis')
        : (isIndonesian ? 'Menyusun jawaban' : 'Preparing the response'),
    };
    emitStep({ ...responseStep, status: 'running' });
    let res;
    try {
      res = await callModel({ system, messages: llmMessages, tools: MARKETING_TOOLS });
    } catch (err) {
      emitStep({ ...responseStep, status: 'error', detail: isIndonesian ? 'Jawaban belum berhasil disusun' : 'The response could not be prepared' });
      throw err;
    }
    emitStep({ ...responseStep, status: 'done' });
    if (res?.usage && typeof res.usage === 'object') {
      const pTok = Number(res.usage.prompt_tokens ?? res.usage.input_tokens ?? 0);
      const cTok = Number(res.usage.completion_tokens ?? res.usage.output_tokens ?? 0);
      const cachedTok = Number(res.usage.prompt_tokens_details?.cached_tokens ?? res.usage.cached_tokens ?? 0);
      if (Number.isFinite(pTok) && pTok > 0) usageTotals.inputTokens += Math.round(pTok);
      if (Number.isFinite(cTok) && cTok > 0) usageTotals.outputTokens += Math.round(cTok);
      if (Number.isFinite(cachedTok) && cachedTok > 0) usageTotals.cachedInputTokens += Math.round(cachedTok);
      usageTotals.calls += 1;
    }
    llmMessages.push(res.rawMessage);

    if (!res.toolCalls.length) {
      finalReply = res.text.trim() || 'Selesai diproses. Cek panel artifact di sebelah kanan ya.';
      break;
    }

    for (const tc of res.toolCalls) {
      let args = {};
      try {
        args = JSON.parse(tc.arguments || '{}');
      } catch {
        args = {};
      }
      const stepId = tc.id || `tool-${stepIdx}-${tc.name}`;
      const caption = typeof args?.activityLabel === 'string' ? args.activityLabel.trim() : '';
      if (!args || typeof args !== 'object' || Array.isArray(args)) args = {};
      delete args.activityLabel;
      const publicCaption = caption && caption.length <= 100
        && !/[\r\n`<>]|https?:|\b(?:playbook|harness|SLCT|system prompt|tool call|ScrapeAtlas|TokenHub|OpenRouter|[a-z]+_[a-z_]+)\b/i.test(caption)
        ? caption : toolLabel(tc.name, args, { isIndonesian });
      const isSilentTool = SILENT_TRACE_TOOLS.has(tc.name);
      const emitToolStep = (patch) => {
        if (isSilentTool) return;
        emitStep({ id: stepId, ...patch });
      };
      const requiredSkillGroup = requiredMarketingSkillGroups(tc.name, args)
        .find((group) => !group.some((id) => loadedSkillIds.has(id)));
      if (requiredSkillGroup) {
        const requiredSkill = readMarketingSkill(requiredSkillGroup[0]);
        if (requiredSkill) {
          loadedSkillIds.add(requiredSkill.id);
          llmMessages.push({
            role: 'tool',
            tool_call_id: tc.id,
            content: JSON.stringify({ ok: false, blocked: true, reason: 'SKILL_REQUIRED', instruction: 'Required playbook loaded. Retry this action using its instructions.', skillId: requiredSkill.id, skillContent: requiredSkill.guide }).slice(0, 14_000),
          });
          continue;
        }
      }
      emitToolStep({ label: publicCaption, status: 'running' });

      let toolOutput;
      try {
        switch (tc.name) {
          case 'read_marketing_skill': {
            const loaded = readMarketingSkill(args.skillId);
            if (loaded) loadedSkillIds.add(loaded.id);
            toolOutput = loaded
              ? { ok: true, skillId: loaded.id, skillContent: loaded.guide }
              : { ok: false, error: 'Marketing skill not found.' };
            break;
          }
          case 'rename_session': {
            updatedTitle = String(args.title || updatedTitle).trim().slice(0, 140) || updatedTitle;
            if (thread?.id) await updThread(workspaceId, thread.id, { title: updatedTitle });
            onEvent({ type: 'title', title: updatedTitle });
            toolOutput = { ok: true, title: updatedTitle };
            break;
          }
          case 'search_meta_ads': {
            const out = await research.searchMetaAds(args);
            toolOutput = out;
            const winners = (out.ads || []).filter((a) => a.likelyWinner).length;
            emitToolStep({
              status: out.ok ? 'done' : 'error',
              detail: out.ok
                ? `${out.ads.length} iklan (${winners} running ≥14 hari)${out.cached ? ' · cache' : ''}`
                : out.error,
            });
            break;
          }
          case 'get_meta_ad_transcript': {
            if (transcriptCalls >= 3) {
              toolOutput = { ok: false, error: 'Batas maksimal 3 transcript per giliran tercapai.' };
              emitToolStep({ status: 'done', detail: 'Skipped (cap 3/turn)' });
              break;
            }
            transcriptCalls += 1;
            const out = await research.getMetaAdTranscript(args);
            toolOutput = out;
            emitToolStep({
              status: out.ok ? 'done' : 'error',
              detail: out.ok ? (out.transcript ? `${out.transcript.length} karakter` : 'Tidak ada audio bicara') : out.error,
            });
            break;
          }
          case 'search_tiktok_videos': {
            const out = await research.searchTikTokVideos(args);
            toolOutput = out;
            emitToolStep({
              status: out.ok ? 'done' : 'error',
              detail: out.ok ? `${out.videos.length} video ditemukan${out.cached ? ' · cache' : ''}` : out.error,
            });
            break;
          }
          case 'get_tiktok_transcript': {
            if (transcriptCalls >= 3) {
              toolOutput = { ok: false, error: 'Batas maksimal 3 transcript per giliran tercapai.' };
              emitToolStep({ status: 'done', detail: 'Skipped (cap 3/turn)' });
              break;
            }
            transcriptCalls += 1;
            const out = await research.getTikTokTranscript(args);
            toolOutput = out;
            emitToolStep({
              status: out.ok ? 'done' : 'error',
              detail: out.ok
                ? out.firstThreeSeconds
                  ? `Hook 0–3s: "${out.firstThreeSeconds.slice(0, 60)}"`
                  : 'Transcript terekstrak'
                : out.error,
            });
            break;
          }
          case 'get_tiktok_top_ads': {
            const out = await research.getTikTokTopAds(args);
            toolOutput = out;
            emitToolStep({
              status: out.ok ? 'done' : 'error',
              detail: out.ok ? `${out.ads.length} Top Ads${out.cached ? ' · cache' : ''}` : out.error,
            });
            break;
          }
          case 'search_instagram_posts': {
            const out = await research.searchInstagramPosts(args);
            toolOutput = out;
            emitToolStep({
              status: out.ok ? 'done' : 'error',
              detail: out.ok ? `${out.posts.length} post/Reels${out.cached ? ' · cache' : ''}` : out.error,
            });
            break;
          }
          case 'search_tiktok_shop': {
            const out = await research.searchTikTokShop(args);
            toolOutput = out;
            emitToolStep({
              status: out.ok ? 'done' : 'error',
              detail: out.ok ? `${out.products.length} produk${out.cached ? ' · cache' : ''}` : out.error,
            });
            break;
          }
          case 'inspect_social_video_url':
          case 'watch_reference_video': {
            if (videoWatchCalls >= 2) {
              toolOutput = { ok: false, error: 'Batas maksimal 2 analisis video visual per giliran tercapai.' };
              emitToolStep({ status: 'done', detail: 'Skipped (cap 2/turn)' });
              break;
            }
            videoWatchCalls += 1;
            const rawUrl = String(args.url || '').trim();
            const socialPlatform = detectSocialVideoPlatform(rawUrl);
            const question = [
              'Watch this reference/ad video from the very first second (00:00) to the very last second for a creative marketing strategist.',
              'Provide concrete, factual observations ONLY of what is actually visible (never invent scenes):',
              '1) Complete shot-by-shot / location timeline with timestamps (mm:ss - mm:ss) covering EVERY scene/location change until the end,',
              '2) Opening visual hook (0-3s), subject appearance, camera framing & pacing,',
              '3) ALL visible on-screen text, captions, and karaoke subtitles read in sequence with timestamps so the spoken topic/message flow is captured accurately,',
              '4) Product/interface demo, visual proof, lighting, and closing CTA.',
              args.focus ? `Specific focus: ${args.focus}` : '',
              'Be thorough, factual, and concise (max 380 words).',
            ]
              .filter(Boolean)
              .join(' ');

            const watchAndTranscribeVideo = async (videoUrl, { skipAudioStt = false } = {}) => {
              if (!videoUrl) throw new Error('Direct video URL tidak tersedia');
              const isWorkspaceAsset = Boolean(extractWorkspaceAssetId(videoUrl));
              let targetUrl = videoUrl;
              let videoBuffer = null;
              let mimeType = 'video/mp4';

              if (isWorkspaceAsset) {
                targetUrl = await resolveWorkspaceVideo({ workspaceId, rawUrl: videoUrl, env });
                const b64Match = String(targetUrl || '').match(/^data:([^;]+);base64,(.+)$/);
                if (b64Match) {
                  mimeType = b64Match[1];
                  videoBuffer = Buffer.from(b64Match[2], 'base64');
                }
              }

              const sttPromise = skipAudioStt
                ? Promise.resolve({ ok: false, provider: null, text: '' })
                : (deps.transcribeVideoAudio || transcribeVideoAudio)({
                    videoBuffer,
                    mimeType,
                    videoUrl: /^https?:\/\//i.test(videoUrl) ? videoUrl : '',
                    env,
                    fetchImpl,
                  }).catch(() => ({ ok: false, provider: null, text: '' }));

              let watched;
              try {
                watched = await watchVideo({ url: targetUrl, question, env, fetchImpl });
              } catch (firstErr) {
                if (!isWorkspaceAsset && !String(targetUrl).startsWith('data:')) {
                  const downloaded = await downloadVideoWithBuffer(videoUrl, fetchImpl);
                  watched = await watchVideo({ url: downloaded.dataUrl, question, env, fetchImpl });
                } else {
                  throw firstErr;
                }
              }
              const stt = await sttPromise;
              return { text: watched.text, transcript: stt.ok ? stt.text : '', audioTranscribed: stt.ok, durationSec: stt.durationSec || null };
            };

            if (socialPlatform === 'instagram') {
              const postRes = await research.getInstagramPost({ url: rawUrl });
              if (!postRes.ok || !postRes.post) {
                toolOutput = {
                  ok: false,
                  platform: 'instagram',
                  error: postRes.error || 'Gagal mengambil data post/Reel Instagram.',
                  instruction: 'DO NOT guess or invent the video contents. Tell the user the Instagram link could not be accessed (e.g. private/unavailable) and ask them to upload the MP4 directly in chat.',
                };
                emitToolStep({ status: 'error', detail: postRes.error || 'Link IG gagal dibuka' });
                break;
              }
              const post = postRes.post;
              let visualAnalysis = null;
              let audioTranscript = '';
              let audioTranscribed = false;
              let visualWatchError = null;
              if (post.videoUrl) {
                try {
                  const watched = await watchAndTranscribeVideo(post.videoUrl);
                  visualAnalysis = watched.text;
                  audioTranscript = watched.transcript;
                  audioTranscribed = watched.audioTranscribed;
                } catch (watchErr) {
                  visualWatchError = watchErr?.message || 'Gagal menonton stream video IG';
                }
              }
              inspectedVideos.push({
                url: rawUrl,
                platform: 'instagram',
                author: post.author,
                durationSec: post.durationSec,
                caption: post.caption,
                transcript: audioTranscript,
                visualAnalysis,
                audioTranscribed,
                ...(visualWatchError ? { visualWatchError: String(visualWatchError).slice(0, 300) } : {}),
              });
              toolOutput = {
                ok: true,
                platform: 'instagram',
                author: post.author,
                isVideo: post.isVideo,
                caption: post.caption,
                likes: post.likes,
                comments: post.comments,
                views: post.views,
                durationSec: post.durationSec,
                thumbnailUrl: post.thumbnailUrl,
                videoUrl: post.videoUrl,
                visualAnalysis,
                audioTranscribed,
                ...(audioTranscript ? { transcript: audioTranscript } : {}),
                ...(visualWatchError ? { visualWatchError } : {}),
                ...(!audioTranscribed && visualAnalysis ? {
                  note: 'Visual frames (1 fps) and visible on-screen subtitles were analyzed, but spoken audio track was not transcribed (STT inactive). Be transparent about this if the user asks for word-for-word spoken dialogue matching, and ALWAYS honor the exact durationSec and every observed scene/location.',
                } : {}),
                ...(!visualAnalysis && post.isVideo ? {
                  instruction: 'Visual frames could not be watched; base your notes strictly on the verified caption/metrics above and explicitly tell the user to upload the MP4 if they want frame-by-frame visual breakdown. NEVER invent visual scenes.',
                } : {}),
              };
              emitToolStep({
                status: 'done',
                detail: visualAnalysis
                  ? `Video Instagram ${post.author} ditinjau${audioTranscribed ? ' beserta dialognya' : ''} · ${post.durationSec ? `${Math.round(post.durationSec)}s` : 'Reel'}`
                  : post.isVideo
                    ? `Hanya keterangan unggahan ${post.author} yang bisa dibaca`
                    : `IG ${post.author} post gambar diambil`,
              });
              break;
            }

            if (socialPlatform === 'tiktok') {
              const [vidRes, trRes] = await Promise.all([
                research.getTikTokVideo({ url: rawUrl }),
                research.getTikTokTranscript({ url: rawUrl }),
              ]);
              if (!vidRes.ok && !trRes.ok) {
                toolOutput = {
                  ok: false,
                  platform: 'tiktok',
                  error: vidRes.error || trRes.error || 'Gagal mengambil data video TikTok.',
                  instruction: 'DO NOT guess or invent the video contents. Tell the user the TikTok link could not be accessed and ask them to upload the MP4 directly in chat.',
                };
                emitToolStep({ status: 'error', detail: vidRes.error || 'Link TikTok gagal dibuka' });
                break;
              }
              const video = vidRes.video || {};
              let visualAnalysis = null;
              let visualWatchError = null;
              let fallbackTranscript = '';
              const hasScrapeTranscript = Boolean(trRes.ok && trRes.transcript);
              if (video.videoUrl) {
                try {
                  const watched = await watchAndTranscribeVideo(video.videoUrl, { skipAudioStt: hasScrapeTranscript });
                  visualAnalysis = watched.text;
                  fallbackTranscript = watched.transcript;
                } catch (watchErr) {
                  visualWatchError = watchErr?.message || 'Gagal menonton stream video TikTok';
                }
              }
              const finalTranscript = hasScrapeTranscript ? trRes.transcript : fallbackTranscript;
              inspectedVideos.push({
                url: rawUrl,
                platform: 'tiktok',
                author: video.author || null,
                durationSec: video.durationSec ?? null,
                caption: video.description || '',
                transcript: finalTranscript,
                firstThreeSeconds: trRes.ok ? trRes.firstThreeSeconds : '',
                visualAnalysis,
                audioTranscribed: Boolean(finalTranscript),
                ...(visualWatchError ? { visualWatchError: String(visualWatchError).slice(0, 300) } : {}),
              });
              toolOutput = {
                ok: true,
                platform: 'tiktok',
                author: video.author || null,
                description: video.description || '',
                plays: video.plays ?? null,
                likes: video.likes ?? null,
                comments: video.comments ?? null,
                shares: video.shares ?? null,
                durationSec: video.durationSec ?? null,
                transcript: finalTranscript,
                firstThreeSeconds: trRes.ok ? trRes.firstThreeSeconds : '',
                audioTranscribed: Boolean(finalTranscript),
                videoUrl: video.videoUrl || null,
                visualAnalysis,
                ...(visualWatchError ? { visualWatchError } : {}),
              };
              emitToolStep({
                status: 'done',
                detail: visualAnalysis
                  ? `Video TikTok ${video.author || ''} ditinjau${finalTranscript ? ' beserta dialognya' : ''}`
                  : finalTranscript
                    ? `Hanya dialog video yang bisa dibaca`
                    : `Keterangan unggahan dibaca`,
              });
              break;
            }

            // Direct MP4 URL or uploaded workspace video (/api/assets/.../download)
            try {
              const watched = await watchAndTranscribeVideo(rawUrl);
              const plat = extractWorkspaceAssetId(rawUrl) ? 'uploaded_video' : 'direct_video';
              inspectedVideos.push({
                url: rawUrl,
                platform: plat,
                durationSec: watched.durationSec || null,
                transcript: watched.transcript,
                visualAnalysis: watched.text,
                audioTranscribed: watched.audioTranscribed,
              });
              toolOutput = {
                ok: true,
                platform: plat,
                ...(watched.durationSec ? { durationSec: watched.durationSec } : {}),
                analysis: watched.text,
                visualAnalysis: watched.text,
                audioTranscribed: watched.audioTranscribed,
                ...(watched.transcript ? { transcript: watched.transcript } : {}),
              };
              emitToolStep({
                status: 'done',
                detail: watched.audioTranscribed
                  ? 'Visual dan dialog video ditinjau'
                  : 'Visual video ditinjau',
              });
            } catch (err) {
              toolOutput = {
                ok: false,
                error: err?.message || 'Video tidak dapat diakses untuk analisis visual.',
                instruction: 'DO NOT guess or invent what is in the video. Tell the user clearly why the video could not be watched and ask them to upload an MP4 under 30MB.',
              };
              emitToolStep({ status: 'error', detail: err?.message || 'Gagal menonton video' });
            }
            break;
          }
          case 'save_research_report': {
            const artifact = await saveArt({
              workspaceId,
              ownerId: userId,
              campaignId: activeCampaignId,
              threadId: thread?.id || null,
              type: 'research_report',
              title: args.title,
              summary: args.summary,
              data: {
                marketInsights: args.marketInsights || [],
                winningHooks: args.winningHooks || [],
                creativeOpportunities: args.creativeOpportunities || [],
                references: args.references || [],
              },
            });
            createdArtifacts.push(artifact);
            onEvent({ type: 'artifact', artifact });
            toolOutput = { ok: true, artifactId: artifact.id, type: artifact.type, title: artifact.title };
            emitToolStep({ status: 'done', detail: isIndonesian ? 'Tersimpan' : 'Saved' });
            break;
          }
          case 'save_creative_strategy': {
            const artifact = await saveArt({
              workspaceId,
              ownerId: userId,
              campaignId: activeCampaignId,
              threadId: thread?.id || null,
              type: 'creative_strategy',
              title: args.title,
              summary: args.summary,
              data: {
                targetAudience: args.targetAudience || '',
                corePositioning: args.corePositioning || '',
                painPoints: args.painPoints || [],
                angles: args.angles || [],
                ctaDirection: args.ctaDirection || [],
                doAndDonts: args.doAndDonts || [],
              },
            });
            createdArtifacts.push(artifact);
            onEvent({ type: 'artifact', artifact });
            toolOutput = { ok: true, artifactId: artifact.id, type: artifact.type, title: artifact.title };
            emitToolStep({ status: 'done', detail: isIndonesian ? 'Tersimpan' : 'Saved' });
            break;
          }
          case 'save_campaign_draft': {
            const campaign = await createCamp({
              workspaceId,
              ownerId: userId,
              title: args.title,
              objective: args.objective,
              productIds: selectedProductIds,
              platforms: args.platforms || ['tiktok', 'instagram'],
              durationDays: args.durationDays || (args.deliverables?.length || 7),
              summary: { overview: args.summary || '' },
              deliverables: (args.deliverables || []).map((d) => ({
                dayIndex: d.dayIndex,
                title: d.title,
                platform: d.platform,
                format: d.format,
                hook: d.hook,
                angle: d.angle,
                cta: d.cta || '',
                script: {
                  visualPrompt: d.visualPrompt || '',
                  voiceover: d.voiceover || '',
                },
              })),
            });
            activeCampaignId = campaign.id;
            createdCampaigns.push(campaign);
            if (thread?.id) await updThread(workspaceId, thread.id, { linkedCampaignId: campaign.id });
            onEvent({ type: 'campaign', campaign });
            toolOutput = {
              ok: true,
              campaignId: campaign.id,
              title: campaign.title,
              deliverableCount: campaign.deliverables.length,
            };
            emitToolStep({
              status: 'done',
              detail: `${campaign.deliverables.length} deliverables siap (Open in Canvas ready)`,
            });
            break;
          }
          case 'remember_brand_preference': {
            const memory = await createMem({
              workspaceId,
              ownerId: userId,
              category: args.category,
              content: args.content,
              sourceType: 'agent',
              sourceId: thread?.id || null,
            });
            createdMemories.push(memory);
            onEvent({ type: 'memory', memory });
            toolOutput = { ok: true, memoryId: memory.id };
            emitToolStep({ status: 'done', detail: memory.content.slice(0, 70) });
            break;
          }
          case 'ask_clarifying_questions': {
            const qs = Array.isArray(args.questions)
              ? args.questions
                  .slice(0, 3)
                  .map((q) => ({
                    question: String(q?.question || '').trim().slice(0, 200),
                    options: Array.isArray(q?.options)
                      ? q.options.map((o) => String(o || '').trim().slice(0, 80)).filter(Boolean).slice(0, 5)
                      : [],
                  }))
                  .filter((q) => q.question && q.options.length > 0)
              : [];
            clarifyingQuestions = qs;
            onEvent({ type: 'clarifying', questions: qs });
            toolOutput = { ok: true, presentedCount: qs.length };
            emitToolStep({ status: 'done', detail: `${qs.length} pilihan ditampilkan` });
            break;
          }
          case 'present_creative_options': {
            const opts = Array.isArray(args.options)
              ? args.options
                  .slice(0, 4)
                  .map((o, idx) => ({
                    id: `opt-${idx + 1}`,
                    badge: String(o?.badge || `Option ${idx + 1}`).trim().slice(0, 40),
                    headline: String(o?.headline || o?.title || '').trim().slice(0, 160),
                    title: String(o?.headline || o?.title || '').trim().slice(0, 160),
                    tags: Array.isArray(o?.tags)
                      ? o.tags.map((t) => String(t || '').trim().slice(0, 28)).filter(Boolean).slice(0, 3)
                      : [],
                    description: String(o?.description || '').trim().slice(0, 360),
                    prompt: String(o?.prompt || '').trim().slice(0, 400),
                  }))
                  .filter((o) => o.headline)
              : [];
            creativeOptions = opts;
            onEvent({ type: 'creative_options', options: opts });
            toolOutput = { ok: true, optionCount: opts.length };
            emitToolStep({ status: 'done', detail: `${opts.length} kartu konsep siap dipilih` });
            break;
          }
          case 'create_storyboard': {
            inlineStoryboard = {
              title: String(args.title || 'Ad Storyboard').trim().slice(0, 140),
              aspectRatio: String(args.aspectRatio || '9:16').slice(0, 12),
              durationSeconds: Number(args.durationSeconds) || 30,
              conceptSummary: String(args.conceptSummary || '').trim().slice(0, 800),
              voiceoverScript: String(args.voiceoverScript || '').trim().slice(0, 2000),
              musicDirection: String(args.musicDirection || '').trim().slice(0, 400),
              shots: Array.isArray(args.shots)
                ? args.shots.slice(0, 12).map((s) => ({
                    time: String(s?.time || '').trim().slice(0, 30),
                    visual: String(s?.visual || '').trim().slice(0, 400),
                    onScreenText: String(s?.onScreenText || '').trim().slice(0, 240),
                  }))
                : [],
            };
            onEvent({ type: 'storyboard', storyboard: inlineStoryboard });
            toolOutput = { ok: true, shotCount: inlineStoryboard.shots.length };
            emitToolStep({ status: 'done', detail: `${inlineStoryboard.shots.length} shots drafted` });
            break;
          }
          case 'propose_creative_production': {
            const hasSceneKitInHistory = Array.isArray(thread?.messages_json)
              && thread.messages_json.some((m) =>
                Array.isArray(m?.approvalRefs)
                && m.approvalRefs.some((r) => r?.action_type === 'generate_scene_kit' && r?.status !== 'rejected'),
              );
            const hasSceneKitInTurn = createdApprovals.some((a) => a?.action_type === 'generate_scene_kit');
            const userSkippedPreProd = /\b(skip pre-?prod|no pre-?prod|without scene kit|direct render|langsung render|tanpa asset pack)\b/i.test(
              String(userMessage || ''),
            );

            if (
              args.actionType === 'generate_video'
              && !hasSceneKitInHistory
              && !hasSceneKitInTurn
              && !userSkippedPreProd
              && !args.firstFrameUrl
            ) {
              toolOutput = {
                ok: false,
                blocked: true,
                reason: 'PREPRODUCTION_REQUIRED',
                instruction:
                  'STOP: Before proposing generate_video, you MUST FIRST call propose_creative_production with actionType="generate_scene_kit" (Step 1 · Pre-Production Visual Pack) containing: (1) avatar (if My Brand has no saved avatar yet), (2) location with 2 empty natural daylight background angles A/B, (3) productSubProps with 1–2 tactile physical states (e.g. opened lid / scooping / pouring) for ONLY the selected hero product, and (4) 1 standalone extraProp (e.g. Clear Shaker or Whey Scoop) if needed by the shots. Call generate_scene_kit NOW, and then you may immediately call generate_video referencing those exact @Avatar, @Location, @Product, and @ExtraProp tags.',
              };
              emitToolStep({ status: 'done', detail: isIndonesian ? 'Referensi visual disiapkan dulu' : 'Visual references first' });
              break;
            }

            let finalPrompt = args.prompt || '';
            const focusedProducts = selectRelevantProducts(ctx.products, {
              selectedProducts: ctx.selectedProducts,
              referenceText: `${args.title || ''} ${args.description || ''} ${finalPrompt} ${args.sceneKit?.productSubProps?.productName || ''}`,
            });
            const heroProd = focusedProducts[0] || null;
            const heroProdImageUrl =
              heroProd?.imageUrl ||
              heroProd?.image ||
              heroProd?.thumbnailUrl ||
              (Array.isArray(heroProd?.media) ? heroProd.media.find((m) => !m?.kind || m.kind === 'image')?.url : '') ||
              '';

            let videoFolderTags = [];
            if (args.actionType === 'generate_video' && finalPrompt) {
              const prodTags = focusedProducts
                .map((p) => ({
                  name: p.name,
                  tag: String(p.name || '').trim().replace(/[^\w]+/g, '-').replace(/^-+|-+$/g, ''),
                  type: 'prop',
                  description: p.advantages || p.description || '',
                }))
                .filter((p) => p.tag);
              const avTags = (Array.isArray(ctx.brandKit?.avatars) ? ctx.brandKit.avatars.slice(0, 1) : [])
                .map((a) => ({
                  name: a.name,
                  tag: String(a.name || '').trim().replace(/[^\w]+/g, '-').replace(/^-+|-+$/g, ''),
                  type: 'character',
                  description: a.description || '',
                }))
                .filter((a) => a.tag);
              // Include planned @tags from Step 1 sceneKit if created in this turn
              const turnKit = createdApprovals.find((a) => a?.action_type === 'generate_scene_kit')?.payload_json?.sceneKit;
              const kitTags = [];
              if (turnKit?.avatar?.name && !avTags.length) {
                kitTags.push({
                  name: turnKit.avatar.name,
                  tag: String(turnKit.avatar.name).trim().replace(/[^\w]+/g, '-').replace(/^-+|-+$/g, ''),
                  type: 'character',
                  description: turnKit.avatar.appearance || '',
                });
              }
              if (turnKit?.location?.name) {
                kitTags.push({
                  name: turnKit.location.name,
                  tag: String(turnKit.location.name).trim().replace(/[^\w]+/g, '-').replace(/^-+|-+$/g, ''),
                  type: 'location',
                  description: turnKit.location.description || '',
                });
              }
              for (const ep of Array.isArray(turnKit?.extraProps) ? turnKit.extraProps : []) {
                if (!ep?.name) continue;
                kitTags.push({
                  name: ep.name,
                  tag: String(ep.name).trim().replace(/[^\w]+/g, '-').replace(/^-+|-+$/g, ''),
                  type: 'prop',
                  description: ep.description || '',
                });
              }
              videoFolderTags = [...avTags, ...kitTags, ...prodTags];
              finalPrompt = await optimizeSeedancePrompt({
                rawPrompt: finalPrompt,
                title: args.title || 'Ad Video',
                format: args.description || 'UGC vertical video',
                durationSeconds: args.durationSeconds || 8,
                aspectRatio: args.aspectRatio || '9:16',
                brandKit: ctx.brandKit,
                folderTags: videoFolderTags,
                env,
                fetchImpl,
              });
            }
            const modelMaxDuration = /seedance-2\.0|w3\.0-video|wan-3\.0/i.test(String(videoModel)) ? 15 : 30;
            const rawSegments = args.actionType === 'generate_video' && Array.isArray(args.segments) && args.segments.length >= 2
              ? args.segments.filter((s) => s && typeof s === 'object' && String(s.prompt || '').trim()).slice(0, 6)
              : [];
            const referenceTranscripts = [
              ...priorMessages.flatMap((message) => Array.isArray(message?.inspectedVideos) ? message.inspectedVideos : []),
              ...inspectedVideos,
            ].map((video) => video?.transcript).filter(Boolean);
            const exactReferenceDialogue = referenceTranscripts.some((transcript) => matchesReferenceVideoDialogue(rawSegments, transcript));
            const normalizedSegments = rawSegments.map((s) => normalizeMarketingVideoSegment({
              prompt: s.prompt,
              durationSeconds: s.durationSeconds || 18,
              maxDuration: modelMaxDuration,
              folders: videoFolderTags,
              preserveOriginalDuration: exactReferenceDialogue,
            }));
            const cleanSegments = rawSegments.map((s, idx) => ({
              index: idx,
              title: String(s.title || `Part ${idx + 1}`).trim().slice(0, 90),
              durationSeconds: normalizedSegments[idx].durationSeconds,
              prompt: normalizedSegments[idx].prompt,
            }));
            const overBudgetIndex = normalizedSegments.findIndex((segment) => segment.overBudget);
            const overBudgetSegment = overBudgetIndex >= 0 ? normalizedSegments[overBudgetIndex] : null;
            if (overBudgetSegment) {
              toolOutput = {
                ok: false,
                reason: 'VIDEO_DIALOGUE_OVER_BUDGET',
                segment: overBudgetIndex + 1,
                spokenWords: overBudgetSegment.spokenWords,
                maxSpokenWords: Math.floor(modelMaxDuration * UGC_SPOKEN_WORDS_PER_SECOND),
                instruction: `Segment ${overBudgetIndex + 1} masih terlalu padat untuk batas ${modelMaxDuration}s model (${overBudgetSegment.spokenWords} spoken words). Pertahankan pace UGC yang energik; jangan cram dialog ke durasi lama. Tambah segmen pada akhir kalimat dan naikkan total durasi agar semua dialog tetap utuh.`,
              };
              emitToolStep({ status: 'error', detail: isIndonesian ? 'Durasi ditambah atau dialog dibagi' : 'Extend duration or split the dialogue' });
              break;
            }
            const resolvedExecMode =
              cleanSegments.length >= 2
                ? ['chained', 'independent'].includes(String(args.executionMode || ''))
                  ? String(args.executionMode)
                  : cleanSegments.filter((s) => /\{[^}]{3,}\}/.test(s.prompt)).length >= 2
                    ? 'chained'
                    : 'independent'
                : undefined;
            const computedTotalDuration = cleanSegments.length
              ? cleanSegments.reduce((sum, s) => sum + s.durationSeconds, 0)
              : args.durationSeconds || (args.actionType === 'generate_video' ? 8 : 25);
            const payload = {
              prompt: finalPrompt,
              text: args.text || '',
              voiceId: args.voiceId || '',
              aspectRatio: args.aspectRatio || (args.actionType === 'generate_brand_avatar' ? '16:9' : '9:16'),
              durationSeconds: computedTotalDuration,
              duration: args.actionType === 'generate_video' ? computedTotalDuration : undefined,
              resolution: args.resolution || '720p',
              generateAudio: args.generateAudio !== false,
              firstFrameUrl: args.firstFrameUrl || '',
              videoModel: String(videoModel || DEFAULT_VIDEO_MODEL),
              referenceImages: Array.isArray(args.referenceImages) ? args.referenceImages : [],
              ...(cleanSegments.length >= 2 ? { segments: cleanSegments, executionMode: resolvedExecMode } : {}),
              ...(args.actionType === 'generate_scene_kit'
                ? {
                    sceneKit: args.sceneKit || {},
                    heroProductName: args.sceneKit?.productSubProps?.productName || heroProd?.name || '',
                    heroProductImageUrl: heroProdImageUrl,
                  }
                : {}),
              ...(args.avatarProfile && typeof args.avatarProfile === 'object' ? args.avatarProfile : {}),
              ...(args.metaCampaign && typeof args.metaCampaign === 'object' ? args.metaCampaign : {}),
            };
            const approval = await createAppr({
              workspaceId,
              threadId: thread?.id || null,
              ownerId: userId,
              actionType: args.actionType,
              title: alignModelMentionText(args.title, videoModel),
              description: alignModelMentionText(args.description, videoModel),
              estimatedCredits: args.estimatedCredits ?? 0,
              payload,
            });
            createdApprovals.push(approval);
            onEvent({ type: 'approval', approval });
            toolOutput = {
              ok: true,
              approvalId: approval.id,
              status: 'pending',
              estimatedCredits: approval.estimated_credits,
              note: 'Approval Card is now displayed in chat. Wait for the user to click Approve & Run before assets are generated.',
            };
            emitToolStep({
              status: 'done',
              detail: `Awaiting approval (~${approval.estimated_credits} credits)`,
            });
            break;
          }
          case 'update_my_brand': {
            const updated = await updateBrand({
              workspaceId,
              userId,
              summary: args.summary,
              fieldPatch: args.fieldPatch || {},
              subpage: args.subpage || null,
            });
            onEvent({ type: 'brand_updated', updatedPages: updated.updatedPages });
            toolOutput = { ok: true, updatedPages: updated.updatedPages.map((p) => p.title) };
            emitToolStep({
              status: 'done',
              detail: `${updated.updatedPages.length} halaman My Brand diperbarui (tercatat di History)`,
            });
            break;
          }
          case 'audit_ad_account_performance': {
            const audit = await auditAds({ workspaceId, period: args.period || 'last_7d', env });
            toolOutput = { ok: true, ...audit };
            emitToolStep({
              status: 'done',
              detail: `${audit.metaAccounts.length} Meta · ${audit.tiktokAccounts.length} TikTok`,
            });
            break;
          }
          case 'create_marketing_routine': {
            const routine = await createRout({
              workspaceId,
              ownerId: userId,
              title: args.title,
              prompt: args.prompt,
              cadence: args.cadence || 'weekly',
              scheduleLabel: args.scheduleLabel || 'Every Monday · 09:00',
              requireApproval: args.requireApproval !== false,
            });
            createdRoutines.push(routine);
            onEvent({ type: 'routine', routine });
            toolOutput = { ok: true, routineId: routine.id, title: routine.title, scheduleLabel: routine.schedule_label };
            emitToolStep({ status: 'done', detail: routine.schedule_label });
            break;
          }
          default: {
            toolOutput = { ok: false, error: `Unknown tool: ${tc.name}` };
            emitToolStep({ status: 'error', detail: 'Unknown tool' });
          }
        }
      } catch (err) {
        toolOutput = { ok: false, error: err?.message || 'Tool execution error' };
        emitToolStep({ status: 'error', detail: err?.message || 'Gagal' });
      }

      llmMessages.push({
        role: 'tool',
        tool_call_id: tc.id,
        content: JSON.stringify(toolOutput).slice(0, 14_000),
      });
    }
  }

  if (!finalReply) {
    finalReply = 'Riset dan konsep kreatif selesai — silakan pilih salah satu opsi di bawah atau klik lanjut untuk produksi.';
  }

  const now = new Date().toISOString();
  const nextMessages = [
    ...priorMessages,
    persistedUserMsg,
    {
      id: `a-${Date.now() + 1}`,
      role: 'assistant',
      content: finalReply,
      createdAt: now,
      activities,
      artifactRefs: createdArtifacts.map((a) => ({ id: a.id, type: a.type, title: a.title, summary: a.summary })),
      campaignRefs: createdCampaigns.map((c) => ({
        id: c.id,
        title: c.title,
        durationDays: c.duration_days,
        deliverableCount: c.deliverables?.length || 0,
      })),
      memoryRefs: createdMemories.map((m) => ({ id: m.id, category: m.category, content: m.content })),
      ...(clarifyingQuestions.length ? { clarifyingQuestions } : {}),
      ...(creativeOptions.length ? { creativeOptions } : {}),
      ...(inlineStoryboard ? { storyboard: inlineStoryboard } : {}),
      ...(inspectedVideos.length ? { inspectedVideos } : {}),
      ...(createdApprovals.length ? { approvalRefs: createdApprovals } : {}),
      ...(createdRoutines.length ? { routineRefs: createdRoutines } : {}),
    },
  ];

  if (thread?.id) {
    await activityWriteChain.catch(() => {});
    await updThread(workspaceId, thread.id, {
      title: updatedTitle,
      mode,
      brandContextEnabled,
      selectedProductIds,
      linkedCampaignId: activeCampaignId,
      messages: nextMessages,
      activity: activities,
      status: 'idle',
    });
  }

  return {
    reply: finalReply,
    title: updatedTitle,
    activities,
    artifacts: createdArtifacts,
    campaigns: createdCampaigns,
    memories: createdMemories,
    approvals: createdApprovals,
    routines: createdRoutines,
    clarifyingQuestions,
    storyboard: inlineStoryboard,
    messages: nextMessages,
    usage: {
      model: effectiveLlmModel,
      ...usageTotals,
    },
  };
}
