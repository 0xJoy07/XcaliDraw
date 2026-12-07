import test from 'node:test';
import assert from 'node:assert/strict';
import { createTokenCleanup } from '../src/lib/tokenCleanup.js';

test('cleanup deletes only expired records and preserves the blacklist retention window', async () => {
  const queries = {};
  const db = Object.fromEntries(['refreshToken', 'passwordResetToken', 'blacklistedToken'].map(name => [name, {
    deleteMany: async args => { queries[name] = args; },
  }]));
  await createTokenCleanup(db)();
  const now = queries.refreshToken.where.expiresAt.lte;
  assert.deepEqual(queries.passwordResetToken.where, { expiresAt: { lte: now } });
  assert.equal(now - queries.blacklistedToken.where.createdAt.lte, 900000);
});

test('slow cleanup runs are shared rather than overlapping', async () => {
  let release;
  let calls = 0;
  const wait = new Promise(resolve => { release = resolve; });
  const db = {
    refreshToken: { deleteMany: async () => { calls++; await wait; } },
    passwordResetToken: { deleteMany: async () => {} },
    blacklistedToken: { deleteMany: async () => {} },
  };
  const cleanup = createTokenCleanup(db);
  const first = cleanup();
  assert.equal(cleanup(), first);
  assert.equal(calls, 1);
  release();
  await first;
  await cleanup();
  assert.equal(calls, 2);
});

test('cleanup failures identify the table/code without logging secrets and can retry', async () => {
  let fail = true;
  let otherDeletes = 0;
  const db = {
    refreshToken: { deleteMany: async () => {
      if (fail) throw Object.assign(new Error('postgresql://secret-password@example.com'), { code: 'P1001' });
    } },
    passwordResetToken: { deleteMany: async () => { otherDeletes++; } },
    blacklistedToken: { deleteMany: async () => { otherDeletes++; } },
  };
  const cleanup = createTokenCleanup(db);
  await assert.rejects(cleanup(), error => {
    assert.equal(error.message, 'Expired token cleanup failed (refreshToken: P1001)');
    return true;
  });
  assert.equal(otherDeletes, 2);
  fail = false;
  await cleanup();
});
