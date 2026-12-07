import test from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';
import { collections, convertDocument, validateRelationships, equalRecord, isMappedCollection, resolveSourceCollections } from '../scripts/migration-data.js';

const userId = '0123456789abcdef01234567';
const canvasId = '1123456789abcdef01234567';
const timestamp = new Date('2026-01-01T00:00:00.000Z');
const base = { _id: userId, createdAt: timestamp, updatedAt: timestamp };
const emptyData = () => Object.fromEntries(Object.keys(collections).map(name => [name, []]));

test('physical canvas collection maps to the canonical canvases snapshot key', () => {
  const names = ['users', 'canvas', 'canvascollaborators', 'refreshtokens', 'passwordresettokens', 'blacklistedtokens'];
  assert.ok(names.every(isMappedCollection));
  assert.equal(resolveSourceCollections(names).canvases, 'canvas');
  assert.equal(resolveSourceCollections(names).users, 'users');
  assert.equal(isMappedCollection('unrelated'), false);
});

test('plural canvas collection remains supported without changing snapshot format', () => {
  assert.equal(resolveSourceCollections(['canvases']).canvases, 'canvases');
});

test('ambiguous canvas sources are rejected rather than silently losing records', () => {
  assert.throws(() => resolveSourceCollections(['canvas', 'canvases']), /Multiple source collections/);
});

test('migration preserves password hash and existing user ID without rehashing', async () => {
  const password = await bcrypt.hash('existing-password', 4);
  const row = convertDocument('users', { ...base, email: 'test@example.com', password });
  assert.equal(row.id, userId);
  assert.equal(row.password, password);
  assert.ok(await bcrypt.compare('existing-password', row.password));
  assert.equal(row.authProvider, 'local');
});

test('OAuth identifiers and profile fields remain intact', () => {
  const row = convertDocument('users', { ...base, email: 'test@example.com', authProvider: 'google', providerId: 'provider-123', name: 'Name', avatarUrl: 'https://example.com/avatar.png' });
  assert.equal(row.providerId, 'provider-123');
  assert.equal(row.authProvider, 'google');
  assert.equal(row.password, null);
});

test('canvas JSON, share token, role and timestamps survive conversion', () => {
  const elements = [{ type: 'freedraw', points: [[1, 2], [3, 4]], text: 'বাংলা' }];
  const row = convertDocument('canvases', { ...base, _id: canvasId, userId: { toHexString: () => userId }, elements, appState: { zoom: 1.5 }, isPublic: true, publicRole: 'editor', shareToken: 'old-link' });
  assert.deepEqual(row.elements, elements);
  assert.equal(row.shareToken, 'old-link');
  assert.equal(row.userId, userId);
  assert.equal(row.createdAt.getTime(), timestamp.getTime());
});

test('revoked refresh tokens stay revoked with replacement hashes preserved', () => {
  const row = convertDocument('refreshtokens', { ...base, user: userId, tokenHash: 'old-hash', expiresAt: timestamp, revokedAt: timestamp, replacedByTokenHash: 'new-hash' });
  assert.equal(row.revokedAt.getTime(), timestamp.getTime());
  assert.equal(row.replacedByTokenHash, 'new-hash');
  assert.equal(row.tokenHash, 'old-hash');
});

test('active refresh tokens map absent revocation to SQL null', () => {
  const row = convertDocument('refreshtokens', { ...base, user: userId, tokenHash: 'hash', expiresAt: timestamp });
  assert.equal(row.revokedAt, null);
  assert.equal(row.replacedByTokenHash, null);
});

test('blacklist creation time and used password reset state are preserved', () => {
  const blacklist = convertDocument('blacklistedtokens', { _id: userId, createdAt: timestamp, tokenHash: 'revoked-access' });
  assert.equal(blacklist.tokenHash, 'revoked-access');
  assert.equal(blacklist.createdAt.getTime(), timestamp.getTime());
  const reset = convertDocument('passwordresettokens', { ...base, user: userId, tokenHash: 'reset-hash', expiresAt: timestamp, used: true });
  assert.equal(reset.used, true);
});

test('orphaned references and duplicate emails stop migration', () => {
  const data = emptyData();
  data.canvases.push({ id: canvasId, userId });
  assert.throws(() => validateRelationships(data), /orphaned/);
  data.users.push({ id: userId, email: 'same@example.com' });
  validateRelationships(data);
  data.users.push({ id: '2123456789abcdef01234567', email: 'same@example.com' });
  assert.throws(() => validateRelationships(data), /duplicate email/);
});

test('unknown fields and non-JSON drawing values stop migration instead of losing data', () => {
  assert.throws(() => convertDocument('users', { ...base, email: 'test@example.com', unexpected: true }), /unrecognized fields/);
  assert.throws(() => convertDocument('canvases', { ...base, userId, elements: [new Date()] }), /non-JSON/);
});

test('record verification ignores key order but detects changed hashes and drawings', () => {
  assert.ok(equalRecord({ a: timestamp, b: { y: 2, x: 1 } }, { b: { x: 1, y: 2 }, a: timestamp.toISOString() }));
  assert.equal(equalRecord({ password: 'hash' }, { password: 'different' }), false);
  assert.equal(equalRecord({ elements: [1, 2] }, { elements: [2, 1] }), false);
});
