import fs from 'node:fs';
import path from 'node:path';
import { generateId, generateSecret, hashPin, verifyPin } from './crypto.js';
import { assertValidDerangement, generateDerangement } from './derangement.js';

const MAX_NAME_LENGTH = 60;
const MAX_PARTICIPANTS = 200;

const REDIS_STATE_KEY = 'secret_santa:state';
const REDIS_LOCK_KEY = 'secret_santa:lock';
const REDIS_LOCK_TTL_MS = 5000;
const REDIS_LOCK_TIMEOUT_MS = 3000;
const REDIS_LOCK_RETRY_MS = 45;

const BLOB_PATHNAME = 'secret-santa/state.json';
const BLOB_MAX_RETRIES = 6;

function isPreconditionError(err) {
  if (!err) return false;
  if (err.name === 'BlobPreconditionFailedError' || err.code === 'precondition_failed') {
    return true;
  }
  return /precondition|etag|if-match|already exists/i.test(String(err.message || ''));
}

function isBlobAlreadyExistsError(err) {
  if (!err) return false;
  return /already exists|conflict/i.test(String(err.message || ''));
}

function createEmptyState() {
  return {
    version: 1,
    serverSecret: generateSecret(),
    roundId: 1,
    randomizedAt: null,
    participants: [],
    assignments: {},
  };
}

function normalizeStateObject(parsed) {
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('Corrupt store data: root must be a JSON object.');
  }
  let changed = false;
  if (typeof parsed.serverSecret !== 'string' || parsed.serverSecret.length < 32) {
    parsed.serverSecret = generateSecret();
    changed = true;
  }
  if (!Array.isArray(parsed.participants)) {
    parsed.participants = [];
    changed = true;
  }
  if (!parsed.assignments || typeof parsed.assignments !== 'object') {
    parsed.assignments = {};
    changed = true;
  }
  if (typeof parsed.roundId !== 'number' || !Number.isInteger(parsed.roundId) || parsed.roundId < 1) {
    parsed.roundId = 1;
    changed = true;
  }
  if (!Object.hasOwn(parsed, 'randomizedAt')) {
    parsed.randomizedAt = null;
    changed = true;
  }
  return { state: parsed, changed };
}

function normalizeName(raw) {
  return String(raw ?? '').replace(/\s+/g, ' ').trim();
}

function sortByName(participants) {
  return [...participants].sort((a, b) =>
    a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })
  );
}

function hasValidAssignments(state) {
  if (state.participants.length < 2) return false;
  try {
    assertValidDerangement(
      state.participants.map((p) => p.id),
      state.assignments
    );
    return true;
  } catch {
    return false;
  }
}

function findInState(state, id) {
  return state.participants.find((p) => p.id === id) ?? null;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function createStore(optionsOrPath = {}) {
  const opts = typeof optionsOrPath === 'string' ? { filePath: optionsOrPath } : optionsOrPath || {};
  const redisUrl = (
    opts.redisUrl ??
    process.env.UPSTASH_REDIS_REST_URL ??
    process.env.KV_REST_API_URL ??
    ''
  ).trim().replace(/\/+$/, '');
  const redisToken = (
    opts.redisToken ??
    process.env.UPSTASH_REDIS_REST_TOKEN ??
    process.env.KV_REST_API_TOKEN ??
    ''
  ).trim();
  const isVercel = opts.isVercel ?? Boolean(process.env.VERCEL);
  const injectedBlobClient = opts.blobClient || null;
  const hasBlobEnv = Boolean(
    (process.env.BLOB_READ_WRITE_TOKEN || '').trim() || (process.env.BLOB_STORE_ID || '').trim()
  );

  const useRedis = Boolean(redisUrl && redisToken);
  const useBlob = !useRedis && Boolean(injectedBlobClient || hasBlobEnv);
  const storageMode = useRedis ? 'redis' : useBlob ? 'blob' : isVercel ? 'ephemeral' : 'file';
  const filePath =
    opts.filePath ||
    (isVercel ? '/tmp/secret-santa-store.json' : path.resolve('data/store.json'));
  const dir = path.dirname(filePath);

  let blobModulePromise = null;
  let fileState = null;
  let localLock = Promise.resolve();

  async function getBlobClient() {
    if (injectedBlobClient) return injectedBlobClient;
    if (!blobModulePromise) {
      blobModulePromise = import('@vercel/blob');
    }
    return blobModulePromise;
  }

  function normalizeEtag(etag) {
    if (!etag || typeof etag !== 'string') return null;
    const trimmed = etag.trim();
    return trimmed.startsWith('W/') ? trimmed.slice(2).trim() : trimmed;
  }

  async function readBlobState({ forMutation = false } = {}) {
    const blob = await getBlobClient();
    let headEtag = null;

    if (forMutation && typeof blob.head === 'function') {
      try {
        const meta = await blob.head(BLOB_PATHNAME);
        headEtag = meta?.etag ?? null;
      } catch (err) {
        if (
          err?.name !== 'BlobNotFoundError' &&
          err?.status !== 404 &&
          !/not found/i.test(String(err?.message || ''))
        ) {
          throw err;
        }
      }
    }

    const result = await blob.get(BLOB_PATHNAME, { access: 'private', useCache: false });
    if (!result) {
      const fresh = createEmptyState();
      try {
        const uploaded = await blob.put(BLOB_PATHNAME, JSON.stringify(fresh), {
          access: 'private',
          addRandomSuffix: false,
          allowOverwrite: false,
          contentType: 'application/json',
        });
        return { state: fresh, etag: uploaded?.etag ?? null };
      } catch (err) {
        if (isPreconditionError(err) || isBlobAlreadyExistsError(err)) {
          const retryMeta =
            forMutation && typeof blob.head === 'function'
              ? await blob.head(BLOB_PATHNAME).catch(() => null)
              : null;
          const retry = await blob.get(BLOB_PATHNAME, { access: 'private', useCache: false });
          if (retry) {
            const text = await new Response(retry.stream).text();
            const parsed = JSON.parse(text);
            const { state } = normalizeStateObject(parsed);
            return {
              state,
              etag: retryMeta?.etag ?? normalizeEtag(retry.blob?.etag),
            };
          }
        }
        throw err;
      }
    }

    const text = await new Response(result.stream).text();
    const parsed = JSON.parse(text);
    const { state, changed } = normalizeStateObject(parsed);
    let etag = headEtag ?? normalizeEtag(result.blob?.etag);
    if (changed) {
      try {
        const updated = await blob.put(BLOB_PATHNAME, JSON.stringify(state), {
          access: 'private',
          addRandomSuffix: false,
          allowOverwrite: true,
          contentType: 'application/json',
          ...(etag ? { ifMatch: etag } : {}),
        });
        etag = updated?.etag ?? etag;
      } catch {
        // Another instance updated concurrently; next read/mutation will pick it up
      }
    }
    return { state, etag };
  }

  async function withBlobMutation(fn) {
    const blob = await getBlobClient();
    for (let attempt = 0; attempt < BLOB_MAX_RETRIES; attempt += 1) {
      const { state, etag } = await readBlobState({ forMutation: true });
      const { result, dirty } = await fn(state);
      if (!dirty) {
        return result;
      }
      try {
        await blob.put(BLOB_PATHNAME, JSON.stringify(state), {
          access: 'private',
          addRandomSuffix: false,
          allowOverwrite: true,
          contentType: 'application/json',
          ...(etag ? { ifMatch: etag } : {}),
        });
        return result;
      } catch (err) {
        if (isPreconditionError(err) && attempt < BLOB_MAX_RETRIES - 1) {
          await sleep(40 + Math.floor(Math.random() * 80));
          continue;
        }
        if (isPreconditionError(err)) {
          throw Object.assign(new Error('Database is busy. Please try again in a moment.'), {
            statusCode: 503,
          });
        }
        throw err;
      }
    }
    throw Object.assign(new Error('Database is busy. Please try again in a moment.'), {
      statusCode: 503,
    });
  }

  function persistFile(nextState) {
    fs.mkdirSync(dir, { recursive: true });
    const tmpPath = path.join(
      dir,
      `.${path.basename(filePath)}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`
    );
    const payload = JSON.stringify(nextState, null, 2);
    fs.writeFileSync(tmpPath, payload, { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmpPath, filePath);
  }

  function loadFileState() {
    if (!fs.existsSync(filePath)) {
      const fresh = createEmptyState();
      persistFile(fresh);
      return fresh;
    }
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw);
    const { state, changed } = normalizeStateObject(parsed);
    if (changed) persistFile(state);
    return state;
  }

  async function ensureFileLoaded() {
    if (fileState === null) {
      fileState = loadFileState();
    }
    return fileState;
  }

  async function redisCommand(command) {
    const res = await fetch(redisUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${redisToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(command),
    });
    const text = await res.text();
    let payload = null;
    try {
      payload = text ? JSON.parse(text) : null;
    } catch {
      throw new Error(`Redis REST API returned invalid JSON (${res.status}).`);
    }
    if (!res.ok) {
      throw new Error(
        `Redis REST API error (${res.status}): ${payload?.error || text || 'Unknown error'}`
      );
    }
    if (payload && payload.error) {
      throw new Error(`Redis command error: ${payload.error}`);
    }
    return payload ? payload.result : null;
  }

  async function loadRedisState() {
    let raw = await redisCommand(['GET', REDIS_STATE_KEY]);
    if (raw == null) {
      const fresh = createEmptyState();
      await redisCommand(['SET', REDIS_STATE_KEY, JSON.stringify(fresh), 'NX']);
      raw = await redisCommand(['GET', REDIS_STATE_KEY]);
      if (raw == null) {
        return fresh;
      }
    }
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
    const { state, changed } = normalizeStateObject(parsed);
    if (changed) {
      await redisCommand(['SET', REDIS_STATE_KEY, JSON.stringify(state)]);
    }
    return state;
  }

  async function withRead(fn) {
    if (useRedis) {
      const state = await loadRedisState();
      return fn(state);
    }
    if (useBlob) {
      const { state } = await readBlobState();
      return fn(state);
    }
    const state = await ensureFileLoaded();
    return fn(state);
  }

  async function withMutation(fn) {
    if (useRedis) {
      const token = generateId();
      const deadline = Date.now() + REDIS_LOCK_TIMEOUT_MS;
      let acquired = false;
      while (Date.now() < deadline) {
        const res = await redisCommand([
          'SET',
          REDIS_LOCK_KEY,
          token,
          'NX',
          'PX',
          String(REDIS_LOCK_TTL_MS),
        ]);
        if (res === 'OK' || res === true) {
          acquired = true;
          break;
        }
        await sleep(REDIS_LOCK_RETRY_MS);
      }
      if (!acquired) {
        throw Object.assign(new Error('Database is busy. Please try again in a moment.'), {
          statusCode: 503,
        });
      }
      try {
        const state = await loadRedisState();
        const { result, dirty } = await fn(state);
        if (dirty) {
          await redisCommand(['SET', REDIS_STATE_KEY, JSON.stringify(state)]);
        }
        return result;
      } finally {
        try {
          const holder = await redisCommand(['GET', REDIS_LOCK_KEY]);
          if (holder === token) {
            await redisCommand(['DEL', REDIS_LOCK_KEY]);
          }
        } catch {
          // Lock auto-expires via PX TTL
        }
      }
    }

    if (useBlob) {
      return withBlobMutation(fn);
    }

    const run = localLock.then(async () => {
      const state = await ensureFileLoaded();
      const { result, dirty } = await fn(state);
      if (dirty) {
        persistFile(state);
      }
      return result;
    });
    localLock = run.catch(() => {});
    return run;
  }

  async function getState() {
    return withRead((state) => state);
  }

  async function getSecret() {
    return withRead((state) => state.serverSecret);
  }

  async function getPublicSnapshot() {
    return withRead((state) => {
      const ready = hasValidAssignments(state);
      const participants = sortByName(state.participants).map((p) => ({
        id: p.id,
        name: p.name,
        hasPin: Boolean(p.pinHash && p.pinSalt),
      }));
      return {
        roundId: state.roundId,
        randomizedAt: state.randomizedAt,
        ready,
        participants,
      };
    });
  }

  async function getAdminSnapshot(isLockedOutFn = () => false) {
    return withRead((state) => {
      const ready = hasValidAssignments(state);
      const sorted = sortByName(state.participants);
      let pinsSet = 0;
      let revealed = 0;

      const participants = sorted.map((p) => {
        const hasPin = Boolean(p.pinHash && p.pinSalt);
        if (hasPin) pinsSet += 1;
        if (p.revealed) revealed += 1;
        return {
          id: p.id,
          name: p.name,
          hasPin,
          pinSetAt: p.pinSetAt ?? null,
          revealed: Boolean(p.revealed),
          revealedAt: p.revealedAt ?? null,
          isLockedOut: Boolean(isLockedOutFn(p.id)),
        };
      });

      const total = participants.length;
      return {
        roundId: state.roundId,
        randomizedAt: state.randomizedAt,
        ready,
        storageMode,
        stats: {
          total,
          pinsSet,
          revealed,
          pending: Math.max(0, total - revealed),
        },
        participants,
      };
    });
  }

  async function findParticipant(id) {
    return withRead((state) => findInState(state, id));
  }

  async function setupPin(id, pin) {
    return withMutation((state) => {
      if (!hasValidAssignments(state)) {
        return {
          dirty: false,
          result: {
            ok: false,
            status: 409,
            error: 'The organizer has not finished setting up the family list yet.',
          },
        };
      }
      const participant = findInState(state, id);
      if (!participant) {
        return {
          dirty: false,
          result: { ok: false, status: 404, error: 'Participant not found.' },
        };
      }
      if (participant.pinHash && participant.pinSalt) {
        return {
          dirty: false,
          result: {
            ok: false,
            status: 409,
            error:
              'A PIN is already set for this name. Please unlock with your PIN or ask the organizer to reset it.',
          },
        };
      }

      const { salt, hash } = hashPin(pin);
      participant.pinSalt = salt;
      participant.pinHash = hash;
      participant.pinSetAt = new Date().toISOString();
      participant.pinVersion = (participant.pinVersion || 0) + 1;

      return {
        dirty: true,
        result: {
          ok: true,
          roundId: state.roundId,
          participant: {
            id: participant.id,
            name: participant.name,
            pinVersion: participant.pinVersion,
            revealed: Boolean(participant.revealed),
            revealedAt: participant.revealedAt ?? null,
          },
        },
      };
    });
  }

  async function verifyParticipantPin(id, pin) {
    return withRead((state) => {
      const participant = findInState(state, id);
      if (!participant) {
        return { ok: false, reason: 'not_found' };
      }
      if (!participant.pinHash || !participant.pinSalt) {
        return { ok: false, reason: 'no_pin' };
      }
      const matched = verifyPin(pin, participant.pinSalt, participant.pinHash);
      if (!matched) {
        return { ok: false, reason: 'wrong_pin' };
      }
      return {
        ok: true,
        roundId: state.roundId,
        participant: {
          id: participant.id,
          name: participant.name,
          pinVersion: participant.pinVersion || 0,
          revealed: Boolean(participant.revealed),
          revealedAt: participant.revealedAt ?? null,
        },
      };
    });
  }

  async function revealForParticipant(id) {
    return withMutation((state) => {
      if (!hasValidAssignments(state)) {
        return {
          dirty: false,
          result: { ok: false, status: 409, error: 'Secret Santa draw is not ready yet.' },
        };
      }
      const giver = findInState(state, id);
      if (!giver) {
        return {
          dirty: false,
          result: { ok: false, status: 404, error: 'Participant not found.' },
        };
      }
      const receiverId = state.assignments[id];
      const receiver = findInState(state, receiverId);
      if (!receiver || receiver.id === giver.id) {
        return {
          dirty: false,
          result: {
            ok: false,
            status: 500,
            error: 'Invalid pairing detected. Please ask the organizer to randomize again.',
          },
        };
      }

      let dirty = false;
      if (!giver.revealed) {
        giver.revealed = true;
        giver.revealedAt = new Date().toISOString();
        dirty = true;
      }

      return {
        dirty,
        result: {
          ok: true,
          giverName: giver.name,
          receiverName: receiver.name,
          revealedAt: giver.revealedAt,
        },
      };
    });
  }

  async function updateParticipantsFromText(namesText, { forceReshuffle = false } = {}) {
    return withMutation((state) => {
      if (typeof namesText !== 'string') {
        return {
          dirty: false,
          result: { ok: false, status: 400, error: 'Please provide a list of family names.' },
        };
      }

      const rawLines = namesText.split(/\r?\n/);
      const seenLower = new Set();
      const uniqueNames = [];
      let duplicatesRemoved = 0;

      for (const rawLine of rawLines) {
        const name = normalizeName(rawLine);
        if (!name) continue;
        if (name.length > MAX_NAME_LENGTH) {
          return {
            dirty: false,
            result: {
              ok: false,
              status: 400,
              error: `Name "${name.slice(0, 24)}..." is too long (maximum ${MAX_NAME_LENGTH} characters).`,
            },
          };
        }
        const key = name.toLowerCase();
        if (seenLower.has(key)) {
          duplicatesRemoved += 1;
          continue;
        }
        seenLower.add(key);
        uniqueNames.push(name);
      }

      if (uniqueNames.length > MAX_PARTICIPANTS) {
        return {
          dirty: false,
          result: {
            ok: false,
            status: 400,
            error: `Please enter at most ${MAX_PARTICIPANTS} participants.`,
          },
        };
      }

      const existingByLower = new Map();
      for (const p of state.participants) {
        existingByLower.set(p.name.toLowerCase(), p);
      }

      const nextParticipants = uniqueNames.map((name) => {
        const existing = existingByLower.get(name.toLowerCase());
        if (existing) {
          return {
            ...existing,
            name,
          };
        }
        return {
          id: generateId(),
          name,
          pinHash: null,
          pinSalt: null,
          pinSetAt: null,
          pinVersion: 0,
          revealed: false,
          revealedAt: null,
        };
      });

      const oldIds = new Set(state.participants.map((p) => p.id));
      const newIds = new Set(nextParticipants.map((p) => p.id));
      const membershipChanged =
        oldIds.size !== newIds.size || [...newIds].some((id) => !oldIds.has(id));
      const hadValid = hasValidAssignments(state);
      const revealedCount = state.participants.filter((p) => p.revealed).length;

      if (
        membershipChanged &&
        nextParticipants.length >= 2 &&
        revealedCount > 0 &&
        !forceReshuffle
      ) {
        return {
          dirty: false,
          result: {
            ok: false,
            conflict: true,
            revealedCount,
            duplicatesRemoved,
          },
        };
      }

      let reshuffled = false;
      if (nextParticipants.length < 2) {
        state.participants = nextParticipants;
        state.assignments = {};
        state.randomizedAt = null;
        if (membershipChanged || hadValid) {
          state.roundId += 1;
          reshuffled = true;
        }
      } else if (membershipChanged || !hadValid) {
        for (const p of nextParticipants) {
          p.revealed = false;
          p.revealedAt = null;
        }
        const ids = nextParticipants.map((p) => p.id);
        const prev = hadValid ? state.assignments : null;
        state.participants = nextParticipants;
        state.assignments = generateDerangement(ids, prev);
        state.roundId += 1;
        state.randomizedAt = new Date().toISOString();
        reshuffled = true;
      } else {
        state.participants = nextParticipants;
      }

      return {
        dirty: true,
        result: {
          ok: true,
          reshuffled,
          duplicatesRemoved,
          count: state.participants.length,
          roundId: state.roundId,
        },
      };
    });
  }

  async function resetParticipantPin(id) {
    return withMutation((state) => {
      const participant = findInState(state, id);
      if (!participant) {
        return {
          dirty: false,
          result: { ok: false, status: 404, error: 'Participant not found.' },
        };
      }
      participant.pinHash = null;
      participant.pinSalt = null;
      participant.pinSetAt = null;
      participant.pinVersion = (participant.pinVersion || 0) + 1;
      return {
        dirty: true,
        result: { ok: true, name: participant.name },
      };
    });
  }

  async function randomizeAll({ resetPins = false } = {}) {
    return withMutation((state) => {
      if (state.participants.length < 2) {
        return {
          dirty: false,
          result: {
            ok: false,
            status: 400,
            error: 'Add at least 2 family members before randomizing.',
          },
        };
      }
      const ids = state.participants.map((p) => p.id);
      const prev = hasValidAssignments(state) ? state.assignments : null;
      state.assignments = generateDerangement(ids, prev);

      for (const p of state.participants) {
        p.revealed = false;
        p.revealedAt = null;
        if (resetPins) {
          p.pinHash = null;
          p.pinSalt = null;
          p.pinSetAt = null;
          p.pinVersion = (p.pinVersion || 0) + 1;
        }
      }

      state.roundId += 1;
      state.randomizedAt = new Date().toISOString();
      return {
        dirty: true,
        result: {
          ok: true,
          roundId: state.roundId,
          randomizedAt: state.randomizedAt,
          resetPins,
        },
      };
    });
  }

  return {
    storageMode,
    getState,
    getSecret,
    getPublicSnapshot,
    getAdminSnapshot,
    findParticipant,
    setupPin,
    verifyParticipantPin,
    revealForParticipant,
    updateParticipantsFromText,
    resetParticipantPin,
    randomizeAll,
  };
}
