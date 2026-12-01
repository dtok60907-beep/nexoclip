import test from 'node:test';
import assert from 'node:assert/strict';
import { createBillingWebhookService, hasBillingPayment } from '../../src/services/billingService.js';

function fakePool() {
  const calls = [];
  let inserted = false;
  return { calls, async connect() {
    return {
      async query(text, values) {
        calls.push({ text, values });
        if (text.includes('INSERT INTO billing_webhook_events')) {
          if (inserted) return { rows: [] };
          inserted = true;
          return { rows: [{ id: 'event-1', status: 'pending' }] };
        }
        if (text.includes('SELECT') && text.includes('FROM billing_webhook_events')) return { rows: [{ id: 'event-1', status: 'processed' }] };
        if (text.includes('UPDATE billing_webhook_events')) return { rows: [{ id: 'event-1', status: 'processed' }] };
        return { rows: [] };
      }, release() {},
    };
  } };
}

test('verifies and processes a webhook once, then records it processed', async () => {
  const pool = fakePool();
  let handled = 0;
  const service = createBillingWebhookService({
    pool,
    verifier: async ({ rawBody, signature }) => rawBody === '{"ok":true}' && signature === 'sig',
    handler: async (event) => { handled += 1; assert.equal(event.eventId, 'evt-1'); },
  });
  const result = await service.receive({ providerKey: 'development', eventId: 'evt-1', rawBody: '{"ok":true}', signature: 'sig' });
  assert.equal(result.status, 'processed');
  assert.equal(handled, 1);
  assert.equal(pool.calls.filter(({ text }) => text.includes('UPDATE billing_webhook_events')).length, 1);
});

test('rejects an invalid webhook signature before persistence', async () => {
  const pool = fakePool();
  const service = createBillingWebhookService({ pool, verifier: async () => false, handler: async () => {} });
  await assert.rejects(() => service.receive({ providerKey: 'development', eventId: 'evt-2', rawBody: '{}', signature: 'bad' }), /Invalid webhook signature/);
  assert.equal(pool.calls.length, 0);
});

test('checks a provider invoice against subscription and top-up records', async () => {
  let queryArgs;
  const pool = { async query(text, values) { queryArgs = { text, values }; return { rows: [{ found: true }] }; } };
  assert.equal(await hasBillingPayment(pool, 'meldapay', 'invoice-1'), true);
  assert.deepEqual(queryArgs.values, ['meldapay', 'invoice-1']);
  assert.match(queryArgs.text, /subscription_orders/);
  assert.match(queryArgs.text, /credit_topups/);
});

test('rechecks the provider when the same invoice callback is delivered again', async () => {
  const pool = fakePool();
  let handled = 0;
  const service = createBillingWebhookService({ pool, verifier: async () => true, handler: async () => { handled += 1; } });
  const args = { providerKey: 'meldapay', eventId: 'invoice-1', rawBody: '{"status":"paid"}' };
  await service.receive(args);
  await service.receive(args);
  assert.equal(handled, 2);
  assert.equal(pool.calls.filter(({ text }) => text.includes('INSERT INTO billing_webhook_events')).length, 2);
});
