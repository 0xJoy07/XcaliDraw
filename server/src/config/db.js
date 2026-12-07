import { prisma } from '../lib/prisma.js';
import { createTokenCleanup } from '../lib/tokenCleanup.js';

export const cleanupExpiredTokens = createTokenCleanup(prisma);

export const connectDb = async () => {
  await prisma.$connect();
  await prisma.$queryRaw`SELECT 1`;
  await cleanupExpiredTokens().catch(error => console.error(error.message));
  // Replace MongoDB TTL indexes with periodic expiry cleanup.
  const timer = setInterval(() => {
    cleanupExpiredTokens().catch(error => console.error(error.message));
  }, 60000);
  timer.unref();
  console.log('PostgreSQL connected via Prisma');
};
