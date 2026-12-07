// Pure conversion shared by export, import and tests. Never hashes passwords again.
export const collections = {
  users: { model: 'user', fields: ['email', 'password', 'name', 'avatarUrl', 'authProvider', 'providerId'] },
  canvases: { model: 'canvas', sourceNames: ['canvas', 'canvases'], fields: ['userId', 'title', 'elements', 'appState', 'isPublic', 'publicRole', 'shareToken'] },
  canvascollaborators: { model: 'canvasCollaborator', fields: ['canvasId', 'userId', 'role'] },
  refreshtokens: { model: 'refreshToken', fields: ['user', 'tokenHash', 'expiresAt', 'revokedAt', 'replacedByTokenHash'] },
  passwordresettokens: { model: 'passwordResetToken', fields: ['user', 'tokenHash', 'expiresAt', 'used'] },
  blacklistedtokens: { model: 'blacklistedToken', fields: ['tokenHash'] },
};

// Snapshot keys stay stable; MongoDB's physical collection name can differ.
export const isMappedCollection = (name) => Object.entries(collections)
  .some(([key, spec]) => (spec.sourceNames || [key]).includes(name));

export function resolveSourceCollections(names) {
  return Object.fromEntries(Object.entries(collections).map(([key, spec]) => {
    const candidates = spec.sourceNames || [key];
    const present = candidates.filter(name => names.includes(name));
    if (present.length > 1) throw new Error(`Multiple source collections for ${key}: ${present.join(', ')}. Resolve the overlap before exporting.`);
    return [key, present[0] || candidates[0]];
  }));
}

const id = (value) => {
  const result = value?.toHexString?.() ?? value;
  if (typeof result !== 'string' || !/^[a-f0-9]{24}$/.test(result)) throw new Error('Invalid legacy ObjectId');
  return result;
};
const date = (value) => {
  const result = new Date(value);
  if (value == null || Number.isNaN(result.getTime())) throw new Error('Missing or invalid timestamp');
  return result;
};
const json = (value) => {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (Array.isArray(value)) return value.map(json);
  if (value && Object.getPrototypeOf(value) === Object.prototype) {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, json(item)]));
  }
  throw new Error('Canvas contains a non-JSON value; manual conversion required');
};

export function convertDocument(collection, doc) {
  const spec = collections[collection];
  if (!spec) throw new Error('Unknown collection');
  const allowed = new Set(['_id', '__v', 'createdAt', 'updatedAt', ...spec.fields]);
  if (Object.keys(doc).some(key => !allowed.has(key))) throw new Error(`${collection}: unrecognized fields; refusing data loss`);
  const result = { id: id(doc._id), createdAt: date(doc.createdAt) };
  if (collection !== 'blacklistedtokens') result.updatedAt = date(doc.updatedAt);
  const defaults = {
    users: { password: null, name: null, avatarUrl: null, authProvider: 'local', providerId: null },
    canvases: { title: 'Untitled sketch', elements: [], appState: {}, isPublic: false, publicRole: null, shareToken: null },
    canvascollaborators: { role: 'viewer' },
    refreshtokens: { revokedAt: null, replacedByTokenHash: null },
    passwordresettokens: { used: false },
    blacklistedtokens: {},
  }[collection];
  for (const field of spec.fields) {
    let value = doc[field] === undefined ? defaults[field] : doc[field];
    if (value === undefined) throw new Error(`${collection}: missing required field ${field}`);
    if (['user', 'userId', 'canvasId'].includes(field)) value = id(value);
    if (['expiresAt', 'revokedAt'].includes(field) && value !== null) value = date(value);
    if (['elements', 'appState'].includes(field)) value = json(value);
    result[field] = value;
  }
  return result;
}

export function validateRelationships(data) {
  const users = new Set(data.users.map(row => row.id));
  const canvases = new Set(data.canvases.map(row => row.id));
  for (const [collection, rows] of Object.entries(data)) {
    const seen = new Set();
    for (const row of rows) {
      if (seen.has(row.id)) throw new Error(`${collection}: duplicate ID`);
      seen.add(row.id);
      if ((row.userId && !users.has(row.userId)) || (row.user && !users.has(row.user))) throw new Error(`${collection}: orphaned user reference`);
      if (row.canvasId && !canvases.has(row.canvasId)) throw new Error(`${collection}: orphaned canvas reference`);
    }
  }
  for (const [collection, key] of [['users', 'email'], ['canvases', 'shareToken'], ['refreshtokens', 'tokenHash'], ['passwordresettokens', 'tokenHash'], ['blacklistedtokens', 'tokenHash']]) {
    const keys = data[collection].map(row => row[key]).filter(value => value != null);
    if (new Set(keys).size !== keys.length) throw new Error(`${collection}: duplicate ${key}`);
  }
  const pairs = data.canvascollaborators.map(row => `${row.canvasId}:${row.userId}`);
  if (new Set(pairs).size !== pairs.length) throw new Error('Duplicate collaborator membership');
}

export const canonical = (value) => {
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  return value;
};

export const equalRecord = (left, right) => JSON.stringify(canonical(left)) === JSON.stringify(canonical(right));
