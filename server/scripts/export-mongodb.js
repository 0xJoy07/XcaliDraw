import '../src/config/env.js';
import mongoose from 'mongoose';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { collections, convertDocument, validateRelationships, isMappedCollection, resolveSourceCollections } from './migration-data.js';
import { requireEnv } from '../src/utils/env.js';

const directory = fileURLToPath(new URL('../migration-data/', import.meta.url));
const mongo = new mongoose.mongo.MongoClient(requireEnv('MONGODB_URI'), { serverSelectionTimeoutMS: 15000 });
try {
  await mongo.connect();
  const db = mongo.db();
  const found = await db.listCollections({}, { nameOnly: true }).toArray();
  const unknown = found.filter(item => !isMappedCollection(item.name) && !item.name.startsWith('system.'));
  if (process.argv.includes('--inspect')) {
    // Print metadata only, never document values, credentials, or token hashes.
    for (const { name } of found.filter(item => !item.name.startsWith('system.'))) {
      const collection = db.collection(name);
      const count = await collection.countDocuments();
      const fields = await collection.aggregate([
        { $limit: 100 },
        { $project: { fields: { $objectToArray: '$$ROOT' } } },
        { $unwind: '$fields' },
        { $group: { _id: '$fields.k', types: { $addToSet: { $type: '$fields.v' } } } },
        { $sort: { _id: 1 } },
      ]).toArray();
      console.log(JSON.stringify({ collection: name, mapped: isMappedCollection(name), count,
        sampledFields: fields.map(field => ({ name: field._id, types: field.types })) }));
    }
  } else {
    if (unknown.length) throw new Error(`Unmapped MongoDB collections: ${unknown.map(item => JSON.stringify(item.name)).join(', ')}. Run bun run db:export --inspect to list collection counts and field types without exposing record values.`);
    const sourceCollections = resolveSourceCollections(found.map(item => item.name));
    const session = mongo.startSession();
    let data;
    try {
      await session.withTransaction(async () => {
        data = {};
        for (const name of Object.keys(collections)) {
          data[name] = (await db.collection(sourceCollections[name]).find({}, { session }).toArray()).map(doc => convertDocument(name, doc));
        }
      }, { readConcern: { level: 'snapshot' }, readPreference: 'primary' });
    } finally {
      await session.endSession();
    }
    validateRelationships(data);
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const filename = `mongodb-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
    await writeFile(`${directory}/${filename}`, JSON.stringify({ version: 1, exportedAt: new Date(), data }), { flag: 'wx', mode: 0o600 });
    console.log(`Export saved to migration-data/${filename}`);
    console.table(Object.fromEntries(Object.entries(data).map(([name, rows]) => [name, { count: rows.length }])));
  }
} catch (error) {
  // Database driver errors can include credentials or record values.
  console.error(`Export failed (${error.name}). Source was not modified.`);
  if (error.constructor === Error) console.error(error.message);
  process.exitCode = 1;
} finally {
  await mongo.close();
}
