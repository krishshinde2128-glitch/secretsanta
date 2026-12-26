import crypto from 'node:crypto';

export function assertValidDerangement(ids, assignments) {
  if (!Array.isArray(ids) || ids.length < 2) {
    throw new Error('At least 2 participants are required for a valid Secret Santa draw.');
  }
  if (!assignments || typeof assignments !== 'object') {
    throw new Error('Assignments must be an object mapping giver IDs to receiver IDs.');
  }

  const idSet = new Set(ids);
  if (idSet.size !== ids.length) {
    throw new Error('Participant IDs must be unique.');
  }

  const givers = Object.keys(assignments);
  if (givers.length !== ids.length) {
    throw new Error(`Expected ${ids.length} assignments, received ${givers.length}.`);
  }

  const receivers = new Set();
  for (const giver of ids) {
    if (!Object.hasOwn(assignments, giver)) {
      throw new Error(`Missing assignment for giver ${giver}.`);
    }
    const receiver = assignments[giver];
    if (!idSet.has(receiver)) {
      throw new Error(`Receiver ${receiver} is not in participant list.`);
    }
    if (giver === receiver) {
      throw new Error(`Self-assignment detected for participant ${giver}.`);
    }
    receivers.add(receiver);
  }

  if (receivers.size !== ids.length) {
    throw new Error('Duplicate receiver detected: assignments must form a strict bijection.');
  }
}

function shuffleWithCrypto(list) {
  const arr = [...list];
  for (let i = arr.length - 1; i > 0; i -= 1) {
    const j = crypto.randomInt(0, i + 1);
    const tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
  }
  return arr;
}

function sattoloCycle(list) {
  const arr = [...list];
  for (let i = arr.length - 1; i > 0; i -= 1) {
    const j = crypto.randomInt(0, i);
    const tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
  }
  return arr;
}

function buildMap(ids, receivers) {
  const map = Object.create(null);
  for (let i = 0; i < ids.length; i += 1) {
    map[ids[i]] = receivers[i];
  }
  return map;
}

function isDerangement(ids, receivers) {
  for (let i = 0; i < ids.length; i += 1) {
    if (ids[i] === receivers[i]) return false;
  }
  return true;
}

function isSameAssignment(ids, a, b) {
  if (!b || typeof b !== 'object') return false;
  for (const id of ids) {
    if (a[id] !== b[id]) return false;
  }
  return true;
}

function drawOnce(ids) {
  for (let attempt = 0; attempt < 2000; attempt += 1) {
    const candidate = shuffleWithCrypto(ids);
    if (isDerangement(ids, candidate)) {
      return buildMap(ids, candidate);
    }
  }
  // Sattolo's algorithm is guaranteed to produce a single-cycle derangement
  return buildMap(ids, sattoloCycle(ids));
}

export function generateDerangement(ids, previousAssignments = null) {
  if (!Array.isArray(ids) || ids.length < 2) {
    throw new Error('At least 2 participants are required to randomize Secret Santa.');
  }

  let assignments = drawOnce(ids);
  if (previousAssignments && ids.length >= 3) {
    for (let retry = 0; retry < 10 && isSameAssignment(ids, assignments, previousAssignments); retry += 1) {
      assignments = drawOnce(ids);
    }
  }

  // Convert null-prototype object to plain JSON-serializable object
  const plain = {};
  for (const id of ids) {
    plain[id] = assignments[id];
  }

  assertValidDerangement(ids, plain);
  return plain;
}
