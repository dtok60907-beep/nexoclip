import assert from 'node:assert/strict';
import test from 'node:test';
import { buildFfmpegStitchArgs, resolveStitchDimensions } from './videoStitchService.js';
import { buildApprovalCanvasSeedPayload, normalizeVideoSegments } from './marketingArtifactsService.js';
import { executeGenerateMultiClipVideo, syncApprovalVideoStatus } from './marketingExecutionService.js';

test('buildFfmpegStitchArgs normalizes resolution, FPS, and synthesizes audio when a clip is silent', () => {
  const dims = resolveStitchDimensions('9:16', '1080p');
  assert.deepEqual(dims, { width: 1080, height: 1920 });

  const args = buildFfmpegStitchArgs({
    clips: [
      { path: '/tmp/p1.mp4', hasAudio: true, durationSeconds: 10 },
      { path: '/tmp/p2.mp4', hasAudio: false, durationSeconds: 10 },
    ],
    outputPath: '/tmp/out.mp4',
    width: 720,
    height: 1280,
    fps: 30,
  });

  const fcIdx = args.indexOf('-filter_complex');
  assert.ok(fcIdx > 0);
  const fc = args[fcIdx + 1];
  assert.match(fc, /\[0:a\]aresample=44100/);
  assert.match(fc, /dynaudnorm=f=150:g=11/);
  assert.match(fc, /afade=t=in:st=0:d=0\.05/);
  assert.match(fc, /anullsrc=channel_layout=stereo:sample_rate=44100:d=10\[a1\]/);
  assert.match(fc, /\[v0\]\[a0\]\[v1\]\[a1\]concat=n=2:v=1:a=1\[outv\]\[outa\]/);
  assert.equal(args.at(-1), '/tmp/out.mp4');
});

test('normalizeVideoSegments auto-splits a 40s video and buildApprovalCanvasSeedPayload uses 2 × 20s beat-aware segments on 30s models', () => {
  const segments = normalizeVideoSegments({
    prompt: 'GLOBAL STYLE: Smartphone UGC.\nSHOT 1 (0-10s): Warung.\nSHOT 2 (10-20s): Cafe.\nSHOT 3 (20-30s): Desk.\nSHOT 4 (30-40s): Rooftop.\nNEGATIVE / AVOID: studio.',
    totalDurationSeconds: 40,
    maxClipDuration: 30,
    preferredClipDuration: 10,
  });
  assert.equal(segments.length, 4);
  assert.equal(segments.reduce((s, x) => s + x.durationSeconds, 0), 40);

  const seed = buildApprovalCanvasSeedPayload({
    approval: {
      id: 'appr-40s',
      action_type: 'generate_video',
      title: 'Render Full 40s Ad (Kling 4.0)',
      payload_json: {
        videoModel: 'kling-video-v4',
        durationSeconds: 40,
        aspectRatio: '9:16',
        prompt: 'GLOBAL STYLE: Smartphone UGC.\nSHOT 1: Warung.\nSHOT 2: Cafe.\nSHOT 3: Desk.\nSHOT 4: Rooftop.\nAUDIO: Creator speaks: {Guys, jujur ini gampang banget!}',
      },
      result_json: {},
    },
    videoModel: 'kling-video-v4',
  });

  assert.equal(seed.modelId, 'kling-video-v4');
  assert.equal(seed.executionMode, 'chained');
  assert.equal(Array.isArray(seed.segments), true);
  assert.equal(seed.segments.length, 2);
  assert.equal(seed.segments[0].duration, '20s');
  assert.equal(seed.segments[1].duration, '20s');
});

test('executeGenerateMultiClipVideo queues N jobs and syncApprovalVideoStatus auto-stitches into 1 MP4', async () => {
  const reserved = [];
  const batch = await executeGenerateMultiClipVideo({
    workspaceId: 'ws-1',
    userId: 'u-1',
    approvalId: 'appr-batch-1',
    videoModel: 'kling-video-v4',
    aspectRatio: '9:16',
    resolution: '1080p',
    db: {},
    segments: [
      { title: 'Part 1 (0-10s)', durationSeconds: 10, prompt: 'Warung hook shot' },
      { title: 'Part 2 (10-20s)', durationSeconds: 10, prompt: 'Cafe demo shot' },
    ],
    deps: {
      reserve: async (_db, _ws, req) => {
        const id = `gen-${reserved.length + 1}`;
        reserved.push({ id, ...req });
        return { id, status: 'queued', progress: 0, estimated_cost: 210 };
      },
      publish: async () => {},
    },
  });

  assert.equal(batch.mediaType, 'video_batch_job');
  assert.equal(batch.totalClips, 2);
  assert.equal(batch.totalDuration, 20);
  assert.equal(reserved.length, 2);

  let storedApproval = {
    id: 'appr-batch-1',
    workspace_id: 'ws-1',
    thread_id: null,
    status: 'executing',
    result_json: batch,
  };
  const fakeDb = {
    query: async (sql, params) => {
      if (/SELECT \* FROM marketing_approvals/i.test(sql)) return { rows: [storedApproval] };
      if (/jsonb_set/i.test(sql)) {
        storedApproval = {
          ...storedApproval,
          result_json: { ...storedApproval.result_json, stitching: true },
        };
        return { rows: [storedApproval] };
      }
      if (/UPDATE marketing_approvals SET status = 'completed'/i.test(sql)) {
        storedApproval = {
          ...storedApproval,
          status: 'completed',
          result_json: JSON.parse(params[1]),
        };
        return { rows: [storedApproval] };
      }
      return { rows: [storedApproval] };
    },
  };

  let stitchedCalled = 0;
  const { approval: done } = await syncApprovalVideoStatus({
    workspaceId: 'ws-1',
    approvalId: 'appr-batch-1',
    db: fakeDb,
    deps: {
      storage: {},
      getGenerationJob: async (_ws, genId) => ({
        id: genId,
        status: 'succeeded',
        progress: 100,
        estimated_cost: 210,
        outputs: [{ assetId: `asset-${genId}`, contentType: 'video/mp4', download: { url: `https://r2.test/${genId}.mp4` } }],
      }),
      fetchImpl: async () => ({ ok: true, arrayBuffer: async () => Uint8Array.from([1, 2, 3, 4]).buffer }),
      stitchVideoBuffers: async ({ clips }) => {
        stitchedCalled = clips.length;
        return Buffer.from('stitched-mp4-bytes');
      },
      importWorkspaceAsset: async () => ({
        asset: { id: 'asset-stitched-1' },
        url: '/api/assets/asset-stitched-1/download',
      }),
    },
  });

  assert.equal(stitchedCalled, 2);
  assert.equal(done.status, 'completed');
  assert.equal(done.result_json.mediaType, 'video');
  assert.equal(done.result_json.stitched, true);
  assert.equal(done.result_json.assetId, 'asset-stitched-1');
  assert.equal(done.result_json.clips.length, 2);
});

test('executeGenerateMultiClipVideo in chained mode queues Part 1 first, injects referenceVideos into Part 2, then auto-stitches', async () => {
  const reserved = [];
  const batch = await executeGenerateMultiClipVideo({
    workspaceId: 'ws-1',
    userId: 'u-1',
    approvalId: 'appr-chain-1',
    executionMode: 'chained',
    videoModel: 'seedance-2.5',
    aspectRatio: '9:16',
    resolution: '720p',
    db: {},
    segments: [
      { title: 'Part 1 (0-14s)', durationSeconds: 14, prompt: 'Dinda talks in warung' },
      { title: 'Part 2 (14-28s)', durationSeconds: 14, prompt: 'Dinda talks in cafe' },
    ],
    deps: {
      reserve: async (_db, _ws, req) => {
        const id = `gen-chain-${reserved.length + 1}`;
        reserved.push({ id, ...req });
        return { id, status: 'queued', progress: 0, estimated_cost: 180 };
      },
      publish: async () => {},
    },
  });

  assert.equal(batch.executionMode, 'chained');
  assert.equal(reserved.length, 1);
  assert.equal(batch.clips[0].jobStatus, 'queued');
  assert.equal(batch.clips[1].jobStatus, 'waiting_chain');
  assert.equal(batch.clips[1].generationId, null);

  let storedApproval = {
    id: 'appr-chain-1',
    workspace_id: 'ws-1',
    thread_id: null,
    status: 'executing',
    result_json: batch,
  };
  let chainingPart = -1;
  let stitchingLocked = false;
  const fakeDb = {
    query: async (sql, params) => {
      if (/SELECT \* FROM marketing_approvals/i.test(sql)) return { rows: [storedApproval] };
      if (/chainingPart/i.test(sql)) {
        if (chainingPart === params[2]) return { rows: [] };
        chainingPart = params[2];
        storedApproval = {
          ...storedApproval,
          result_json: { ...storedApproval.result_json, chainingPart },
        };
        return { rows: [storedApproval] };
      }
      if (/stitching/i.test(sql) && /jsonb_set/i.test(sql)) {
        if (stitchingLocked) return { rows: [] };
        stitchingLocked = true;
        storedApproval = {
          ...storedApproval,
          result_json: { ...storedApproval.result_json, stitching: true },
        };
        return { rows: [storedApproval] };
      }
      if (/UPDATE marketing_approvals SET status = 'completed'/i.test(sql)) {
        storedApproval = {
          ...storedApproval,
          status: 'completed',
          result_json: JSON.parse(params[1]),
        };
        return { rows: [storedApproval] };
      }
      if (/UPDATE marketing_approvals SET result_json =/i.test(sql)) {
        storedApproval = {
          ...storedApproval,
          result_json: JSON.parse(params[1]),
        };
        return { rows: [storedApproval] };
      }
      return { rows: [storedApproval] };
    },
  };

  // Poll 1: Part 1 succeeded -> Part 2 must be reserved with Part 1's output as referenceVideos!
  const { approval: mid } = await syncApprovalVideoStatus({
    workspaceId: 'ws-1',
    approvalId: 'appr-chain-1',
    db: fakeDb,
    deps: {
      storage: {},
      reserve: async (_db, _ws, req) => {
        const id = `gen-chain-${reserved.length + 1}`;
        reserved.push({ id, ...req });
        return { id, status: 'queued', progress: 0, estimated_cost: 180 };
      },
      publish: async () => {},
      getGenerationJob: async (_ws, genId) => ({
        id: genId,
        status: genId === 'gen-chain-1' ? 'succeeded' : 'queued',
        progress: genId === 'gen-chain-1' ? 100 : 0,
        estimated_cost: 180,
        outputs: genId === 'gen-chain-1'
          ? [{ assetId: 'asset-part-1', contentType: 'video/mp4', download: { url: 'https://r2.test/p1.mp4' } }]
          : [],
      }),
    },
  });

  assert.equal(mid.status, 'executing');
  assert.equal(reserved.length, 2);
  assert.deepEqual(reserved[1].parameters.referenceVideos, ['/api/assets/asset-part-1/download']);
  assert.equal(reserved[1].parameters.omniReferenceTaskType, 'reference');
  assert.match(reserved[1].prompt, /VOICE & PERFORMANCE CONTINUITY/);
  assert.equal(mid.result_json.clips[1].generationId, 'gen-chain-2');
  assert.equal(mid.result_json.clips[1].chainedFromAssetId, 'asset-part-1');

  // Poll 2: Part 2 succeeded -> FFmpeg auto-stitch completes!
  const { approval: finalDone } = await syncApprovalVideoStatus({
    workspaceId: 'ws-1',
    approvalId: 'appr-chain-1',
    db: fakeDb,
    deps: {
      storage: {},
      getGenerationJob: async (_ws, genId) => ({
        id: genId,
        status: 'succeeded',
        progress: 100,
        estimated_cost: 180,
        outputs: [{ assetId: genId === 'gen-chain-1' ? 'asset-part-1' : 'asset-part-2', contentType: 'video/mp4', download: { url: `https://r2.test/${genId}.mp4` } }],
      }),
      fetchImpl: async () => ({ ok: true, arrayBuffer: async () => Uint8Array.from([1, 2, 3, 4]).buffer }),
      stitchVideoBuffers: async () => Buffer.from('stitched-chained-mp4'),
      importWorkspaceAsset: async () => ({
        asset: { id: 'asset-stitched-chain' },
        url: '/api/assets/asset-stitched-chain/download',
      }),
    },
  });

  assert.equal(finalDone.status, 'completed');
  assert.equal(finalDone.result_json.stitched, true);
  assert.equal(finalDone.result_json.assetId, 'asset-stitched-chain');
});
