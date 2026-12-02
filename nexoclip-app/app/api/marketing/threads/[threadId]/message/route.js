import { randomUUID } from 'node:crypto';
import { requireMarketingTenant, marketingErrorResponse } from '../../../../../../src/lib/marketingAuth.js';
import { getThread, updateThread } from '../../../../../../src/services/marketingArtifactsService.js';
import { MARKETING_MODEL, runMarketingAgentTurn } from '../../../../../../src/services/marketingAgent.js';
import { getPool } from '../../../../../../src/db/pool.js';
import { appendCreditEntry } from '../../../../../../src/services/creditService.js';
import { storyboardTextCredits } from '../../../../../../src/services/storyboardTextPricing.js';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

function minCreditsForLlm(llmModel) {
  const m = String(llmModel || MARKETING_MODEL).trim().toLowerCase();
  if (m.includes('kimi')) return { preflight: 5, floor: 3 };
  return { preflight: 1, floor: 1 };
}

async function loadWorkspaceCreditBalance(workspaceId) {
  const res = await getPool().query(
    'SELECT balance FROM credit_accounts WHERE workspace_id = $1 LIMIT 1',
    [workspaceId],
  );
  return Number(res.rows[0]?.balance ?? 0);
}

export async function POST(request, { params }) {
  let tenant;
  let thread;
  let body;
  try {
    tenant = await requireMarketingTenant(request);
    const { threadId } = await params;
    thread = await getThread(tenant.workspace.id, threadId);
    if (!thread) return Response.json({ error: 'Sesi tidak ditemukan.' }, { status: 404 });
    body = await request.json().catch(() => ({}));
    const message = String(body?.message || '').trim();
    if (!message) return Response.json({ error: 'Pesan tidak boleh kosong.' }, { status: 400 });
  } catch (error) {
    return marketingErrorResponse(error);
  }

  const message = String(body.message).trim();
  const mode = body.mode || thread.mode || 'agent';
  const brandContextEnabled = body.brandContextEnabled ?? thread.brand_context_enabled ?? true;
  const selectedProductIds = Array.isArray(body.selectedProductIds)
    ? body.selectedProductIds
    : thread.selected_product_ids || [];
  const contextRefs = Array.isArray(body.contextRefs) ? body.contextRefs : [];
  const llmModel = typeof body.llmModel === 'string' && body.llmModel.trim() ? body.llmModel.trim() : null;
  const videoModel = typeof body.videoModel === 'string' && body.videoModel.trim() ? body.videoModel.trim() : 'seedance-2.5';
  const skillId = typeof body.skillId === 'string' && body.skillId.trim() ? body.skillId.trim() : null;
  const canvasSnapshot = body.canvasSnapshot && typeof body.canvasSnapshot === 'object' ? body.canvasSnapshot : null;

  // Credit-based billing gate: every AI Creative Marketing turn uses workspace credits
  // (admin accounts bypass the gate for demos/testing).
  const isAdmin = String(tenant.user?.role || '').toLowerCase() === 'admin';
  const { preflight: minRequiredCredits, floor: minChargeCredits } = minCreditsForLlm(llmModel);
  let currentBalance = 0;
  if (!isAdmin) {
    try {
      currentBalance = await loadWorkspaceCreditBalance(tenant.workspace.id);
    } catch {
      currentBalance = Number(tenant.workspace?.credits ?? 0);
    }
    if (currentBalance < minRequiredCredits) {
      return Response.json(
        {
          error: `Saldo kredit tidak cukup untuk AI Creative Marketing (butuh minimal ${minRequiredCredits} kredit). Silakan aktifkan paket atau top up kredit terlebih dahulu.`,
          code: 'INSUFFICIENT_CREDITS',
          requiredCredits: minRequiredCredits,
          currentCredits: currentBalance,
        },
        { status: 402 },
      );
    }
  }

  const turnId = randomUUID();
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const send = (event) => {
        try {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
        } catch {
          // client disconnected
        }
      };

      try {
        await updateThread(tenant.workspace.id, thread.id, { status: 'running' });
        const result = await runMarketingAgentTurn({
          workspaceId: tenant.workspace.id,
          userId: tenant.user.id,
          thread,
          userMessage: message,
          mode,
          brandContextEnabled,
          selectedProductIds,
          contextRefs,
          llmModel,
          videoModel,
          skillId,
          canvasSnapshot,
          onEvent: send,
        });

        let creditsCharged = 0;
        let balanceAfter = currentBalance;
        if (!isAdmin) {
          try {
            const usage = result?.usage || {};
            const usedModel = usage.model || llmModel || MARKETING_MODEL;
            let computedCredits = minChargeCredits;
            let costUsd = null;
            if (usage.inputTokens > 0 || usage.outputTokens > 0) {
              const billed = await storyboardTextCredits({
                model: usedModel,
                inputTokens: Math.max(0, Math.round(usage.inputTokens || 0)),
                outputTokens: Math.max(0, Math.round(usage.outputTokens || 0)),
                cachedInputTokens: Math.min(
                  Math.max(0, Math.round(usage.cachedInputTokens || 0)),
                  Math.max(0, Math.round(usage.inputTokens || 0)),
                ),
              }).catch(() => null);
              if (billed && billed.credits > 0) {
                computedCredits = Math.max(minChargeCredits, billed.credits);
                costUsd = billed.usd;
              }
            }
            const freshBalance = await loadWorkspaceCreditBalance(tenant.workspace.id);
            const toDebit = Math.round(Math.min(freshBalance, computedCredits) * 10) / 10;
            if (toDebit > 0) {
              const entry = await appendCreditEntry(getPool(), {
                workspaceId: tenant.workspace.id,
                amount: -toDebit,
                reason: 'marketing_chat',
                idempotencyKey: `mkt_chat:${turnId}`,
                metadata: {
                  threadId: thread.id,
                  model: usedModel,
                  inputTokens: usage.inputTokens || 0,
                  cachedInputTokens: usage.cachedInputTokens || 0,
                  outputTokens: usage.outputTokens || 0,
                  calls: usage.calls || 0,
                  costUsd,
                },
              });
              creditsCharged = toDebit;
              balanceAfter = Number(entry?.balance_after ?? Math.max(0, freshBalance - toDebit));
              send({ type: 'credits_charged', credits: creditsCharged, balanceAfter });
            }
          } catch (chargeErr) {
            console.error('[marketing-chat-credit-charge]', chargeErr?.message || chargeErr);
          }
        }

        send({ type: 'done', result: { ...result, creditsCharged, balanceAfter } });
      } catch (error) {
        console.error('[marketing-agent-stream]', error);
        await updateThread(tenant.workspace.id, thread.id, { status: 'error' }).catch(() => {});
        send({
          type: 'error',
          error: error?.status && error.status < 500
            ? error.message
            : error?.message || 'Agent gagal menyelesaikan tugas. Coba lagi sebentar.',
        });
      } finally {
        try { controller.close(); } catch {}
      }
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
    },
  });
}
