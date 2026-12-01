import test from 'node:test';
import assert from 'node:assert/strict';
import { subscriptionToCheck } from '../../src/lib/billing/subscriptionPayment.js';

test('returning to billing checks the latest pending order without a redirect parameter', () => {
  assert.equal(subscriptionToCheck('', [{ id: 'recent', status: 'pending' }]), 'recent');
  assert.equal(subscriptionToCheck('', [{ id: 'done', status: 'completed' }]), null);
  assert.equal(subscriptionToCheck('', undefined), null);
});

test('an explicitly selected order takes priority over recent history', () => {
  assert.equal(subscriptionToCheck('?subscription=older', [{ id: 'new', status: 'pending' }]), 'older');
});
