import '../src/config/env.js';
import { readFile } from 'node:fs/promises';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { collections, validateRelationships, equalRecord } from './migration-data.js';
import { requireEnv } from '../src/utils/env.js';

const args = process.argv.slice(2);
const verifyOnly = args.includes('--verify');
const file = args.find(arg => !arg.startsWith('--'));
if (!file) throw new Error('Supply the exported snapshot path: npm run db:import -- migration-data/mongodb-....json');
const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: requireEnv('DIRECT_URL'), max: 1, connectionTimeoutMillis: 15000 }) });
try {
  const snapshot = JSON.parse(await readFile(file, 'utf8'));
  if (snapshot.version !== 1 || !snapshot.data || Object.keys(snapshot.data).sort().join() !== Object.keys(collections).sort().join()) throw new Error('Invalid snapshot format');
  const data = snapshot.data;
  for (const rows of Object.values(data)) {
    if (!Array.isArray(rows)) throw new Error('Invalid snapshot collection');
    for (const row of rows) {
      for (const field of ['createdAt', 'updatedAt', 'expiresAt', 'revokedAt']) {
        if (row[field] != null) {
          row[field] = new Date(row[field]);
          if (Number.isNaN(row[field].getTime())) throw new Error('Invalid snapshot timestamp');
        }
      }
    }
  }
  validateRelationships(data);
  await prisma.$transaction(async tx => {
    for (const [name, spec] of Object.entries(collections)) {
      const target = tx[spec.model];
      const existing = new Map((await target.findMany()).map(row => [row.id, row]));
      const expected = new Set(data[name].map(row => row.id));
      if ([...existing.keys()].some(id => !expected.has(id))) throw new Error(`${name}: destination contains extra records; use an empty destination`);
      let inserted = 0;
      for (const row of data[name]) {
        const present = existing.get(row.id);
        if (present) {
          if (!equalRecord(row, present)) throw new Error(`${name}: destination differs from snapshot; refusing overwrite`);
        } else if (verifyOnly) {
          throw new Error(`${name}: destination is missing records`);
        } else {
          await target.create({ data: row });
          inserted++;
        }
      }
      const result = await target.findMany();
      const expectedById = new Map(data[name].map(row => [row.id, row]));
      if (result.length !== data[name].length || result.some(row => !equalRecord(expectedById.get(row.id), row))) throw new Error(`${name}: verification failed`);
      console.log(`${name}: ${result.length} verified, ${inserted} inserted`);
    }
  }, { timeout: 300000, maxWait: 15000, isolationLevel: 'Serializable' });
  console.log(verifyOnly ? 'All records match the snapshot.' : 'Import committed; all fields and counts verified.');
} catch (error) {
  console.error(`Migration failed (${error.code || error.name}). No partial import committed; MongoDB was not modified.`);
  if (error.constructor === Error) console.error(error.message);
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
