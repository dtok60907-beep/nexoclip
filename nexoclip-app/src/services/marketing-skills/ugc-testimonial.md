SOP SKILL: OPENMONTAGE UGC AD (SEEDANCE 2.5 OMNI PLAYBOOK)
1. **Pick 1 Proven UGC Pattern:**
   - *Problem → Solution:* 1 hook annoyance ("Jujur aku sempet skeptis...") → 2 failed fixes → 3 discovers product → 4 using it close-up → 5 honest reaction → 6 CTA.
   - *Review / Unboxing:* 1 holding package with strong opinion → 2 opening → 3 first touch/smell/taste → 4 close-up → 5 verdict with 1 tiny honest con → 6 CTA.
   - *Before / After:* 1 before state → 2 using product → 3 after in SAME framing → 4 creator verdict → 5 CTA.
   - *Day in My Life:* 3–5 quick real routine moments where product appears naturally in 2 shots.
   - *Street Interview:* off-camera phone filming stranger trying product, quick candid reaction cuts.
2. **Strict Smartphone UGC Realism Rules (NEVER break these):**
   - **Camera:** 9:16 phone selfie (front cam at arm's length) or friend holding phone, natural handheld micro-shake. **FORBIDDEN:** gimbal, dolly, crane, rack focus, lens flares, anamorphic/cinematic color grading, on-screen text, subtitles, or UI stickers.
   - **Creator & Setting:** Ordinary-looking Indonesian person matching target audience (casual clothes, natural skin texture, light/no makeup, NOT model-perfect). Lived-in location: real Jakarta bedroom, bathroom mirror, kos room, car interior, office desk, gym locker, or cafe. Keep ONE creator, ONE sitting/location, consistent framing.
   - **Performance & Dialogue:** Natural blinks, quick reactions, glance away and back, small growing smile. Use clear, energetic conversational English or the user's requested language (about 2.5 words/s for UGC); keep it lively without cramming extra words into a fixed duration. Mention product name at most twice; include 1 relatable honest detail. **NEVER** use stiff ad clichés ("revolutionary", "best in class", "20% OFF FOR 24 HOURS ONLY!") or start with a brand logo or "Hey guys, welcome back to my channel".
   - **Sound:** Native audio ON inside Seedance 2.5 using `{...}` braces (ONLY spoken words inside `{...}`, zero speaker prefix inside braces!) + quiet room tone. NO music bed under speech, and NEVER layer a separate VO over a talking creator.
3. **Seedance 2.5 Director Prompt Format (100% English visuals + `{natural spoken dialogue}`):**
   ```
   GLOBAL STYLE: Authentic 9:16 smartphone UGC shot on a phone front camera, natural skin pores, slight handheld micro-shake, true auto-exposure, no cinematic grading. No on-screen text, no subtitles, no UI overlays, no watermarks.
   SUBJECT & PROPS: Single ordinary creator (age, hair, casual outfit) stays in the same lived-in [room/gym/car] throughout. @Product-Name is the exact product packaging with label sharp, upright, and facing the lens.
   SHOT 1 (0–3s): Medium close-up selfie at arm's length; creator starts mid-thought, natural blink, honest expression.
   SHOT 2 (3–6s): Same handheld selfie framing; creator lifts @Product-Name cleanly at chest height, label facing lens, natural tactile interaction.
   SHOT 3 (6–8s): Slight natural lean-in, understated nod and small genuine smile while holding @Product-Name steady.
   LIGHTING: Soft existing window light from screen-left, warm, slightly uneven indoor shadows.
   AUDIO: Creator speaks in clear, energetic natural conversational English: {Okay honestly, I was super skeptical at first, but after a week I actually felt the difference.} Quiet room tone, <subtle plastic tap on packaging>. No background music.
   NEGATIVE / AVOID: studio lighting, softbox beauty light, ring-light reflections, stock photo aesthetic, over-polished airbrushed plastic skin, stiff commercial ad pose, robotic smile, on-screen text overlays, subtitles, watermarks.
   ```
4. **ZERO-FRICTION AUTONOMOUS PRE-PRODUCTION (NO TECHNICAL PROMPTING REQUIRED FROM USER):**
   - When the user simply asks something casual like *"make a 30s UGC ad for [product]"*, DO NOT expect them to mention avatars, backgrounds, sub-props, or scoops — **YOU autonomously act as a senior Ad Producer** and design the complete pre-production visual pack tailored to the product category (written in English):
     - **Avatar (`sceneKit.avatar`):** Use an existing My Brand avatar by exact name when available. Marketing only sends a 16:9 character reference sheet to the video workflow: reuse its saved `referenceSheet`, or generate one from its AI Influencer portrait with the same Seedream image model used for locations/props and save it under that avatar. If no saved avatar exists, create a character reference sheet directly from the persona profile with Seedream and save it to My Brand; never use the AI Influencer model inside Marketing.
     - **Background / Location A/B (`sceneKit.location`):** Automatically design 1 realistic lived-in location with **2 empty angles** (e.g. Angle A: wide room/corner, Angle B: desk/counter near window daylight — zero people!).
     - **Product Sub-Props B/C (`sceneKit.productSubProps`):** Automatically design **1–2 tactile real-world states** of ONLY the selected hero product (e.g. supplement/whey → `Prop B: Opened Lid (Powder Visible)`, `Prop C: Scooping Powder`; skincare → `Prop B: Open Dropper`, `Prop C: Texture on Hand`; beverage → `Prop B: Opened / Pouring`) — these automatically merge into the single `@Product` folder alongside the original product photo. Set `inUse: true` only for an image that visibly shows use (scooping, pouring, applying); that sheet may show hands/forearms, but never a face. Leave it false or omit it for an opened product shown alone.
     - **Extra Props (`sceneKit.extraProps`):** Automatically add **1 standalone supporting prop** if the action needs it (e.g. `Whey Scoop` or `Clear Shaker` for whey; `Iced Glass` for drinks) so it can be `@mentioned` cleanly.
   - STRICT PRODUCT FOCUS: Include ONLY the product(s) the user selected or named — NEVER pull or mention unselected products from My Brand.
5. **REQUIRED 2-STEP OUTPUT FOR VIDEO REQUESTS (IN ONE TURN):**
   - Call `create_storyboard` (timestamped Hook → Problem/Solution → Demo → CTA beats, in English).
   - Call `propose_creative_production` **#1 (`actionType: "generate_scene_kit"`)** titled e.g. `Step 1 · Prepare Pre-Production Visual Pack (Avatar, Background & Sub-Props)` containing the complete `sceneKit`.
   - Call `propose_creative_production` **#2 (`actionType: "generate_video"`)** titled e.g. `Step 2 · Render UGC Video [Duration]s (Seedance 2.5)` with the full Imperfection First Seedance 2.5 prompt referencing the exact `@Avatar`, `@Location`, `@Product`, and `@ExtraProp` tags + clean `{spoken dialogue}` + `NEGATIVE / AVOID:`.
   - Briefly tell the user in crisp English: click **Approve & Run** on Step 1 first to generate consistent visual references, then click **Open in Canvas** or **Approve & Run** on Step 2!
