SOP SKILL: MULTI-CLIP LONG-FORM VIDEO (>25–60s) — DURATION SIZING & SEQUENTIAL CHAINING

1. **Minimize Cut Seams — Pick Longer, Natural Clip Durations Based on Active Video Model:**
   - **30s-capable models (`kling-video-v4`, `seedance-2.5`, `wand-vega-video-1.5-pro`):**
     - Prefer **15–22 seconds per segment** instead of tiny 8–10s pieces, but stretch a segment up to the model's 30s limit when its dialogue needs more room. Fewer cuts = smoother voice & performance flow.
     - Examples:
       - **35–45s video (e.g. 40s Reel adaptation):** Usually 2 segments; size each from its dialogue and beats, allowing the final total to grow if the adapted script adds words.
       - **50–65s video:** Usually 3 segments; size each from dialogue and beats rather than forcing equal lengths.
   - **15s-capable models (`seedance-2.0`, `w3.0-video`):**
     - Target **12–15 seconds per segment** (e.g. `40s = 14s + 13s + 13s`).
   - **BEAT-AWARE CUT RULE (CRITICAL):** NEVER cut a segment mid-sentence or mid-word! Place every segment boundary right at the end of a spoken sentence AND ideally on a natural location change or beat switch.

2. **Choose `executionMode`: `"chained"` vs `"independent"` inside `propose_creative_production`:**
   - **`executionMode: "chained"` (DEFAULT for all talking-head / UGC / single-narrator ads >25s):**
     - Use `"chained"` whenever the **same creator/narrator speaks across multiple segments** (UGC testimonial, founder story, multi-location talking Reel, product review) OR when camera motion continues in the same room.
     - How it works automatically: Part 1 renders first → its rendered video is passed as `reference_video` into Part 2 (and Part 2 → Part 3), locking the **exact voice timbre, speaking pace, skin tone, and handheld camera energy** across the entire 40–60s video before FFmpeg stitches them seamlessly!
   - **`executionMode: "independent"` (Parallel):**
     - Use `"independent"` ONLY when segments do NOT share continuous spoken narrator dialogue — e.g. silent/music-driven B-roll montages, pure visual product showcases, or separate A/B hook variations.

3. **Consistent Prompting Across Chained Segments:**
   - Keep the **exact same `@Avatar-Name`**, outfit description, and voice in EVERY segment. Mention only the specific `@Location-Tag` and props active in that segment.
   - Put ONLY spoken words inside `{...}` curly braces. For energetic UGC, size new dialogue at about **2.5 spoken words per second**; count numbers, percentages, prices, and acronyms as spoken words (e.g. 90% → “sembilan puluh persen”; Rp229 ribu → “dua ratus dua puluh sembilan ribu”). Keep the energetic pace when it suits the reference.
   - Do not cram a longer adaptation into the source clip length. Let each changed segment grow up to the model's duration limit; if it still does not fit, add a segment at a sentence boundary and increase the total runtime. Reset each segment's shot timestamps to local time starting at `0s` and scale its shot beats when its duration grows.
   - **Reference clone:** when dialogue matches the analyzed transcript, preserve its dialogue, source runtime, and speaking pace. If dialogue changes or is added, adapt the duration to the new words instead of forcing the original runtime.
