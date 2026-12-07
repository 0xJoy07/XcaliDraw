import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import '../src/config/env.js';

test('PostgreSQL authentication and canvas regression checks', { skip: !process.env.TEST_DATABASE_URL }, async () => {
  // Use a dedicated Neon test branch with the Prisma schema already deployed.
  // Only records created by this test are removed; no database reset or truncation.
  if (process.env.TEST_DATABASE_URL === process.env.DATABASE_URL || process.env.TEST_DATABASE_URL === process.env.DIRECT_URL) {
    throw new Error('TEST_DATABASE_URL must point to a separate test database');
  }
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
  process.env.JWT_ACCESS_SECRET = 'integration-only-access-secret';
  process.env.JWT_REFRESH_SECRET = 'integration-only-refresh-secret';
  process.env.JWT_ACCESS_EXPIRES_IN = '15m';
  process.env.JWT_REFRESH_EXPIRES_IN = '7d';
  process.env.REFRESH_COOKIE_NAME = 'refreshToken';
  process.env.NODE_ENV = 'test';
  // Satisfy import-time mail configuration without sending or verifying email.
  for (const key of ['GMAIL_USER', 'GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'GMAIL_REFRESH_TOKEN', 'MAIL_FROM_NAME']) {
    process.env[key] ||= 'integration-unused';
  }
  const { default: express } = await import('express');
  const { default: cookieParser } = await import('cookie-parser');
  const { default: bcrypt } = await import('bcryptjs');
  const { prisma } = await import('../src/lib/prisma.js');
  const { default: auth } = await import('../src/routes/auth.js');
  const { default: canvases } = await import('../src/routes/canvases.js');
  const app = express();
  app.use(express.json(), cookieParser());
  app.use('/api/auth', auth);
  app.use('/api/canvases', canvases);
  app.use((error, _req, res, _next) => res.status(500).json({ error: error.code || error.name }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const emails = [];
  const hashes = [];
  const call = async (url, { method = 'GET', body, token, cookie } = {}) => {
    const response = await fetch(origin + url, {
      method,
      headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), ...(cookie ? { cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, body: response.status === 204 ? null : await response.json(), cookie: response.headers.get('set-cookie')?.split(';')[0] };
  };
  try {
    const email = `migration-test-${crypto.randomUUID()}@example.invalid`;
    emails.push(email);
    const registered = await call('/api/auth/register', { method: 'POST', body: { email, password: 'original-password', name: 'Test' } });
    assert.equal(registered.status, 201);
    assert.match(registered.body.user.id, /^[a-f0-9]{24}$/);
    assert.equal(registered.body.user.password, undefined);
    const user = await prisma.user.findUnique({ where: { email } });
    assert.ok(await bcrypt.compare('original-password', user.password));
    const login = await call('/api/auth/login', { method: 'POST', body: { email, password: 'original-password' } });
    assert.equal(login.status, 200);
    const token = login.body.accessToken;
    assert.equal((await call('/api/auth/me', { token })).status, 200);
    assert.equal((await call('/api/auth/login', { method: 'POST', body: { email, password: 'wrong' } })).status, 401);

    const refreshed = await call('/api/auth/refresh', { method: 'POST', cookie: login.cookie });
    assert.equal(refreshed.status, 200);
    const oldHash = crypto.createHash('sha256').update(decodeURIComponent(login.cookie.split('=')[1])).digest('hex');
    const revoked = await prisma.refreshToken.findUnique({ where: { tokenHash: oldHash } });
    assert.ok(revoked.revokedAt);
    assert.ok(revoked.replacedByTokenHash);
    await prisma.refreshToken.update({ where: { id: revoked.id }, data: { revokedAt: new Date(Date.now() - 5000) } });
    assert.equal((await call('/api/auth/refresh', { method: 'POST', cookie: login.cookie })).status, 401);
    assert.equal((await call('/api/auth/refresh', { method: 'POST', cookie: refreshed.cookie })).status, 200);

    const created = await call('/api/canvases', { method: 'POST', token, body: { title: 'Migration check', elements: [{ type: 'rectangle', x: 4 }], appState: { zoom: 1 } } });
    assert.equal(created.status, 201);
    const canvasId = created.body.canvas.id;
    assert.equal((await call('/api/canvases', { token })).body.canvases.length, 1);
    const edited = await call(`/api/canvases/${canvasId}`, { method: 'PATCH', token, body: { appState: { theme: 'dark' } } });
    assert.deepEqual(edited.body.canvas.appState, { zoom: 1, theme: 'dark' });
    const shared = await call(`/api/canvases/${canvasId}/share`, { method: 'POST', token, body: { isPublic: true, publicRole: 'viewer' } });
    assert.equal(shared.status, 200);
    const link = shared.body.canvas.shareToken;
    assert.equal((await call(`/api/canvases/shared/${link}`)).body.canvas.role, 'viewer');
    const revokedShare = await call(`/api/canvases/${canvasId}/revoke`, { method: 'POST', token });
    assert.equal(revokedShare.status, 200);
    assert.equal(await prisma.canvas.count({ where: { id: canvasId, shareToken: null } }), 1);
    assert.equal((await call(`/api/canvases/shared/${link}`)).status, 404);
    assert.equal((await call(`/api/canvases/${canvasId}`, { method: 'DELETE', token })).status, 204);

    const resetRaw = crypto.randomBytes(32).toString('hex');
    const resetHash = crypto.createHash('sha256').update(resetRaw).digest('hex');
    await prisma.passwordResetToken.create({ data: { user: user.id, tokenHash: resetHash, expiresAt: new Date(Date.now() + 60000) } });
    const reset = await call('/api/auth/reset-password', { method: 'POST', body: { token: resetRaw, newPassword: 'replacement-password' } });
    assert.equal(reset.status, 200);
    assert.equal(await prisma.refreshToken.count({ where: { user: user.id } }), 0);
    assert.equal((await call('/api/auth/reset-password', { method: 'POST', body: { token: resetRaw, newPassword: 'another-password' } })).status, 400);
    assert.equal((await call('/api/auth/login', { method: 'POST', body: { email, password: 'replacement-password' } })).status, 200);

    const accessHash = crypto.createHash('sha256').update(token).digest('hex');
    hashes.push(accessHash);
    assert.equal((await call('/api/auth/logout', { method: 'POST', token })).status, 204);
    assert.equal((await call('/api/auth/me', { token })).status, 401);
    assert.equal((await call('/api/auth/logout', { method: 'POST', token })).status, 204);
    console.log('PASS: registration, login, refresh rotation/replay, password reset, blacklist, canvas CRUD and sharing');
  } finally {
    await new Promise(resolve => server.close(resolve));
    await prisma.blacklistedToken.deleteMany({ where: { tokenHash: { in: hashes } } });
    await prisma.user.deleteMany({ where: { email: { in: emails } } });
    await prisma.$disconnect();
  }
});
