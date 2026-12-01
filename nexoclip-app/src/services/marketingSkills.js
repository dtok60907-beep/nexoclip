// Marketing Skill Playbooks Engine for AI Creative Marketing.
import { readFileSync } from 'node:fs';
import path from 'node:path';
// Combines battle-tested performance marketing frameworks (SLCT prompting,
// Video Ad Reverse-Engineering, 8-Dimension 3-Persona Ad Creative Evaluation,
// 16-Angle Static Ad Concepts) with OpenMontage / Seedance 2.5 production rules.

export const MAX_SKILLS_PER_TURN = 2;

export const SLCT_CORE_PRINCIPLES = `
### CREATIVE PRODUCTION & PROMPTING STANDARDS (BYTEDANCE SEEDANCE 2.5 OMNI + OPENMONTAGE + SLCT)
- **STRICT LANGUAGE RULE FOR EVERY \`visualPrompt\` & VIDEO PROMPT:**
  - Write **100% vivid, concrete directorial ENGLISH** for ALL visual style, camera, blocking, subject, wardrobe, environment, lighting, physics, and SFX descriptions.
  - Put **ONLY the actual spoken words inside curly braces \`{...}\`** in natural conversational ENGLISH (unless the user explicitly asks for another spoken language), e.g. \`Creator speaks casually in natural everyday English: {Honestly I was super skeptical at first, but after a week my recovery feels way lighter.}\`.
  - **CRITICAL:** NEVER put speaker labels like \`Voiceover:\` or \`Creator:\` INSIDE \`{...}\` — Seedance 2.5 literally speaks everything inside \`{...}\` out loud!
- **STRICT AUDIO DELIMITERS (Seedance 2.5 Official Syntax):**
  - Spoken dialogue: \`{exact spoken sentence}\`; for energetic UGC, budget around 2.5 spoken words/sec and keep the requested pace. If the script grows, extend the clip or add a segment at a sentence boundary instead of cramming words into the old runtime.
  - Diegetic SFX: \`<crisp plastic lid pop>\`, \`<ice clinking in shaker>\` (in English!).
  - Music: \`(subtle warm lo-fi beat)\` ONLY for commercials; for smartphone UGC talking-head, write \`Quiet room tone. No background music.\`
- **STRICTLY FORBIDDEN IN VIDEO PROMPTS (CAUSES AI GIBBERISH):**
  - NEVER ask Seedance 2.5 to render on-screen text overlays, subtitles, discount stickers ("DISKON 20%"), percentage charts, infographics, bar graphs, certificates/awards, countdown timers, UI buttons ("BELI SEKARANG"), or photo slideshows.
  - Always translate every claim, offer, or comparison into **real, physical, camera-filmable live action** (pouring powder, tactile hand grip on packaging, side-by-side physical liquid dissolve, genuine human facial reaction).
- **REQUIRED SEEDANCE 2.5 STRUCTURE (140–220 words per video prompt, plain text):**
  - \`GLOBAL STYLE:\` genre/texture, 9:16 or 16:9, camera look + explicit exclusions (\`No on-screen text, no subtitles, no UI overlays, no watermarks.\`)
  - \`SUBJECT & PROPS:\` specific creator age/hair/wardrobe lock + exact \`@Product-Name\` prop lock (use hyphens for spaces, e.g. \`@New-Evowhey\`, label crisp & facing lens) + lived-in Indonesian setting.
  - \`SHOT 1 (0–2.5s):\` exact framing, starting position, observable micro-acting or tactile physics.
  - \`SHOT 2 (2.5–5.5s):\` continuous action / product showcase beat (\`Hard cut.\` if camera changes).
  - \`SHOT 3 (5.5–8s):\` closing beat + stable end frame.
  - \`LIGHTING:\` one committed light source & direction held across all shots.
  - \`AUDIO:\` speaker tone/tempo/language + \`{natural spoken words}\` + \`<SFX>\` + room tone / \`(...)\` music.
- **Anti-Hallucination & Guardrail Contract:**
  - NEVER invent prices, percentages, lab test numbers, BPOM codes, customer ratings, or testimonials not present in My Brand / Products / attached references.
  - Respect every rule in \`Claims to Avoid\` & \`Brand Memory\`.
`.trim();


const skill = (id, name, badge, tagline, triggers, guideFile) => ({ id, name, badge, tagline, triggers, guideFile });

export const MARKETING_SKILLS = [
  skill(
    "ugc-testimonial", "UGC Testimonial", "OpenMontage UGC",
    "OpenMontage smartphone UGC ad playbook for Seedance 2.5 Omni (ID)", new RegExp("\\b(ugc|testimonial|testimoni|review jujur|talking head|creator|ulasan|unboxing|grwm|street interview)\\b", "i"),
    "ugc-testimonial.md"),
  skill(
    "launch-video", "Launch Video", "Campaign",
    "7-day product launch campaign + hero reveal storyboard", new RegExp("\\b(launch|launching|peluncuran|rilis|teaser|produk baru|campaign \\d+ hari|7 hari|14 hari)\\b", "i"),
    "launch-video.md"),
  skill(
    "creative-insight", "Creative Insight", "Research",
    "Live Meta Ads + TikTok trend mining with winning hook patterns", new RegExp("\\b(creative insight|riset tren|trend|winning ads|lagi rame|viral|insight iklan)\\b", "i"),
    "creative-insight.md"),
  skill(
    "ad-clone", "Ad Clone", "Reverse-Engineer",
    "Reverse-engineer a winning competitor ad into a modular brand template", new RegExp("\\b(ad clone|clone|tiru|adaptasi iklan|reverse engineer|bedah iklan|conter|tirukan)\\b", "i"),
    "ad-clone.md"),
  skill(
    "fresh-ideas", "Fresh Ideas", "Ideation",
    "5 anti-mainstream scroll-stopping angles grounded in My Brand", new RegExp("\\b(fresh ideas?|ide konten|ide baru|brainstorm|anti[- ]mainstream|angle baru)\\b", "i"),
    "fresh-ideas.md"),
  skill(
    "review-ads", "Review Ads", "8-Dim Rubric",
    "3-persona, 8-dimension ad creative audit with rewritten hooks", new RegExp("\\b(review ads?|audit iklan|nilai iklan|kritik|evaluasi iklan|score|cek copy|cek script)\\b", "i"),
    "review-ads.md"),
  skill(
    "competitor-analysis", "Competitor Analysis", "Battlecard",
    "Competitor ads & positioning teardown + optional My Brand update", new RegExp("\\b(competitor|kompetitor|pesaing|bandingkan|battlecard|vs\\b|lawan)\\b", "i"),
    "competitor-analysis.md"),
  skill(
    "image-ads", "Image Ads", "16 Angles",
    "4–6 static DR ad concepts with layout specs & keyframe generation", new RegExp("\\b(image ads?|static ads?|banner|carousel|iklan gambar|poster|feed)\\b", "i"),
    "image-ads.md"),
  skill(
    "hook-script", "Hook & Script", "SLCT",
    "10 high-converting 0–3s hooks + full timestamped 20–30s script", new RegExp("\\b(hook|script|skrip|naskah|voiceover|vo|storyboard|copywriting)\\b", "i"),
    "hook-script.md"),
  skill(
    "multi-clip-video", "Long-Form Multi-Clip", "Chained Stitch",
    "Beat-aware 20s+20s segmentation & sequential voice/style chaining for >30s videos", new RegExp("\\b([3-9]\\d\\s*(?:s|sec|second|detik)|1\\s*menit|multi[- ]?clip|auto[- ]?stitch|chain(?:ed|ing)?|panjang|full\\s*video|instagram\\.com\\/(?:p|reel)|tiktok\\.com\\/)\\b", "i"),
    "multi-clip-video.md"),
];



export function listPublicMarketingSkills() {
  return MARKETING_SKILLS.map(({ id, name, badge, tagline }) => ({ id, name, badge, tagline }));
}

export function readMarketingSkill(id) {
  const skill = MARKETING_SKILLS.find((item) => item.id === id);
  if (!skill) return null;
  const file = path.join(process.cwd(), 'src/services/marketing-skills', skill.guideFile);
  return { ...skill, guide: readFileSync(file, 'utf8').trim() };
}

export function pickMarketingSkills({ message = '', history = [], explicitSkillId = null, max = MAX_SKILLS_PER_TURN } = {}) {
  const picked = [];
  const seen = new Set();
  if (explicitSkillId) {
    const exact = MARKETING_SKILLS.find((item) => item.id === explicitSkillId);
    if (exact) { picked.push(exact); seen.add(exact.id); }
  }
  const recentText = (history || []).filter((item) => item?.role === 'user').slice(-3).map((item) => String(item.content || '')).join(' ');
  const scored = MARKETING_SKILLS.filter((item) => !seen.has(item.id)).map((item) => ({
    skill: item,
    score: (item.triggers.test(String(message || '')) ? 2 : 0) + (item.triggers.test(recentText) ? 1 : 0),
  })).filter((item) => item.score > 0).sort((a, b) => b.score - a.score);
  for (const item of scored) {
    if (picked.length >= max) break;
    picked.push(item.skill);
  }
  return picked;
}

export function formatSkillsForPrompt(skills = []) {
  const newline = String.fromCharCode(10);
  const index = MARKETING_SKILLS.map((item) => '- ' + item.id + ': ' + item.name + ' — ' + item.tagline).join(newline);
  const active = (Array.isArray(skills) ? skills : []).map((item) => {
    const loaded = item.guide ? item : readMarketingSkill(item.id);
    return loaded ? '#### [' + loaded.name + ' · ' + loaded.badge + ']' + newline + loaded.guide : '';
  }).filter(Boolean).join(newline + newline);
  return [SLCT_CORE_PRINCIPLES, '### AVAILABLE MARKETING SKILLS' + newline + index, active ? '### ACTIVE MARKETING SKILL PLAYBOOKS' + newline + active : ''].filter(Boolean).join(newline + newline);
}
