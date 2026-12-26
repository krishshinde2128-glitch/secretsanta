import fs from 'node:fs';
import path from 'node:path';
import { generateId, generateSecret, hashPin, verifyPin } from './crypto.js';
import { assertValidDerangement, generateDerangement } from './derangement.js';

const MAX_NAME_LENGTH = 60;
const MAX_PARTICIPANTS = 200;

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

export function createStore(filePath) {
  const dir = path.dirname(filePath);
  let state = loadFromDisk();
  let lock = Promise.resolve();

  function persist(nextState) {
    fs.mkdirSync(dir, { recursive: true });
    const tmpPath = path.join(
      dir,
      `.${path.basename(filePath)}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`
    );
    const payload = JSON.stringify(nextState, null, 2);
    fs.writeFileSync(tmpPath, payload, { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmpPath, filePath);
  }

  function loadFromDisk() {
    if (!fs.existsSync(filePath)) {
      const fresh = createEmptyState();
      persist(fresh);
      return fresh;
    }
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') {
      throw new Error('Corrupt store file: root must be a JSON object.');
    }
    if (typeof parsed.serverSecret !== 'string' || parsed.serverSecret.length < 32) {
      parsed.serverSecret = generateSecret();
      persist(parsed);
    }
    if (!Array.isArray(parsed.participants)) parsed.participants = [];
    if (!parsed.assignments || typeof parsed.assignments !== 'object') parsed.assignments = {};
    if (typeof parsed.roundId !== 'number' || !Number.isInteger(parsed.roundId) || parsed.roundId < 1) {
      parsed.roundId = 1;
    }
    if (!Object.hasOwn(parsed, 'randomizedAt')) parsed.randomizedAt = null;
    return parsed;
  }

  function withLock(fn) {
    const run = lock.then(() => fn());
    lock = run.catch(() => {});
    return run;
  }

  function getState() {
    return state;
  }

  function getSecret() {
    return state.serverSecret;
  }

  function getPublicSnapshot() {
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
  }

  function getAdminSnapshot(isLockedOutFn = () => false) {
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
      stats: {
        total,
        pinsSet,
        revealed,
        pending: Math.max(0, total - revealed),
      },
      participants,
    };
  }

  function findParticipant(id) {
    return state.participants.find((p) => p.id === id) ?? null;
  }

  function setupPin(id, pin) {
    return withLock(() => {
      if (!hasValidAssignments(state)) {
        return { ok: false, status: 409, error: 'The organizer has not finished setting up the family list yet.' };
      }
      const participant = findParticipant(id);
      if (!participant) {
        return { ok: false, status: 404, error: 'Participant not found.' };
      }
      if (participant.pinHash && participant.pinSalt) {
        return {
          ok: false,
          status: 409,
          error: 'A PIN is already set for this name. Please unlock with your PIN or ask the organizer to reset it.',
        };
      }

      const { salt, hash } = hashPin(pin);
      participant.pinSalt = salt;
      participant.pinHash = hash;
      participant.pinSetAt = new Date().toISOString();
      participant.pinVersion = (participant.pinVersion || 0) + 1;
      persist(state);

      return {
        ok: true,
        roundId: state.roundId,
        participant: {
          id: participant.id,
          name: participant.name,
          pinVersion: participant.pinVersion,
          revealed: Boolean(participant.revealed),
          revealedAt: participant.revealedAt ?? null,
        },
      };
    });
  }

  function verifyParticipantPin(id, pin) {
    const participant = findParticipant(id);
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
  }

  function revealForParticipant(id) {
    return withLock(() => {
      if (!hasValidAssignments(state)) {
        return { ok: false, status: 409, error: 'Secret Santa draw is not ready yet.' };
      }
      const giver = findParticipant(id);
      if (!giver) {
        return { ok: false, status: 404, error: 'Participant not found.' };
      }
      const receiverId = state.assignments[id];
      const receiver = findParticipant(receiverId);
      if (!receiver || receiver.id === giver.id) {
        return { ok: false, status: 500, error: 'Invalid pairing detected. Please ask the organizer to randomize again.' };
      }

      if (!giver.revealed) {
        giver.revealed = true;
        giver.revealedAt = new Date().toISOString();
        persist(state);
      }

      return {
        ok: true,
        giverName: giver.name,
        receiverName: receiver.name,
        revealedAt: giver.revealedAt,
      };
    });
  }

  function updateParticipantsFromText(namesText, { forceReshuffle = false } = {}) {
    return withLock(() => {
      if (typeof namesText !== 'string') {
        return { ok: false, status: 400, error: 'Please provide a list of family names.' };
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
            ok: false,
            status: 400,
            error: `Name "${name.slice(0, 24)}..." is too long (maximum ${MAX_NAME_LENGTH} characters).`,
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
          ok: false,
          status: 400,
          error: `Please enter at most ${MAX_PARTICIPANTS} participants.`,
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

      if (membershipChanged && nextParticipants.length >= 2 && revealedCount > 0 && !forceReshuffle) {
        return {
          ok: false,
          conflict: true,
          revealedCount,
          duplicatesRemoved,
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
        // Membership unchanged (only display casing or order edits): preserve pairings & reveals
        state.participants = nextParticipants;
      }

      persist(state);
      return {
        ok: true,
        reshuffled,
        duplicatesRemoved,
        count: state.participants.length,
        roundId: state.roundId,
      };
    });
  }

  function resetParticipantPin(id) {
    return withLock(() => {
      const participant = findParticipant(id);
      if (!participant) {
        return { ok: false, status: 404, error: 'Participant not found.' };
      }
      participant.pinHash = null;
      participant.pinSalt = null;
      participant.pinSetAt = null;
      participant.pinVersion = (participant.pinVersion || 0) + 1;
      persist(state);
      return { ok: true, name: participant.name };
    });
  }

  function randomizeAll({ resetPins = false } = {}) {
    return withLock(() => {
      if (state.participants.length < 2) {
        return { ok: false, status: 400, error: 'Add at least 2 family members before randomizing.' };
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
      persist(state);
      return { ok: true, roundId: state.roundId, randomizedAt: state.randomizedAt, resetPins };
    });
  }

  return {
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
