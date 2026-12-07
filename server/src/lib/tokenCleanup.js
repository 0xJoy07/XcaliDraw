// Each deletion is independent: a transaction adds no consistency benefit here.
// Share an in-flight run so a slow database cannot accumulate cleanup jobs.
export function createTokenCleanup(db) {
  let running;
  return function cleanup() {
    if (running) return running;
    running = (async () => {
      const now = new Date();
      const jobs = [
        ['refreshToken', { expiresAt: { lte: now } }],
        ['passwordResetToken', { expiresAt: { lte: now } }],
        ['blacklistedToken', { createdAt: { lte: new Date(now.getTime() - 900000) } }],
      ];
      const failures = [];
      for (const [model, where] of jobs) {
        try {
          await db[model].deleteMany({ where });
        } catch (error) {
          // Report codes only: Prisma error messages can contain connection details.
          const code = error.code || error.cause?.code || error.name || 'UnknownError';
          const kind = error.meta?.driverAdapterError?.cause?.kind;
          const details = [code, kind].filter(Boolean)
            .map(value => String(value).replace(/[^a-zA-Z0-9_]/g, '').slice(0, 80));
          failures.push(`${model}: ${details.join('/')}`);
        }
      }
      if (failures.length) throw new Error(`Expired token cleanup failed (${failures.join(', ')})`);
    })().finally(() => { running = undefined; });
    return running;
  };
}
