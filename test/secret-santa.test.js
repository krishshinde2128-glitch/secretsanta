import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { assertValidDerangement, generateDerangement } from '../src/derangement.js';
import { createApp } from '../src/server.js';

function createTempDataPath() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'secret-santa-test-'));
  return { dir, dataPath: path.join(dir, 'store.json') };
}

class CookieJar {
  constructor() {
    this.cookies = new Map();
  }
  update(headers) {
    const setCookies = headers.getSetCookie ? headers.getSetCookie() : [];
    for (const header of setCookies) {
      const first = header.split(';')[0];
      const idx = first.indexOf('=');
      if (idx === -1) continue;
      const name = first.slice(0, idx).trim();
      const val = first.slice(idx + 1).trim();
      if (!val || header.includes('Max-Age=0')) {
        this.cookies.delete(name);
      } else {
        this.cookies.set(name, val);
      }
    }
  }
  header() {
    return Array.from(this.cookies.entries())
      .map(([k, v]) => `${k}=${v}`)
      .join('; ');
  }
}

async function api(baseUrl, jar, route, { method = 'GET', body, headers = {} } = {}) {
  const reqHeaders = { Accept: 'application/json', ...headers };
  if (jar) {
    const c = jar.header();
    if (c) reqHeaders.Cookie = c;
  }
  let rawBody;
  if (body !== undefined) {
    reqHeaders['Content-Type'] = reqHeaders['Content-Type'] || 'application/json';
    rawBody = typeof body === 'string' ? body : JSON.stringify(body);
  } else if (method.toUpperCase() === 'POST') {
    reqHeaders['Content-Type'] = reqHeaders['Content-Type'] || 'application/json';
    rawBody = '{}';
  }
  const res = await fetch(`${baseUrl}${route}`, {
    method,
    headers: reqHeaders,
    body: rawBody,
  });
  if (jar) jar.update(res.headers);
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    // Non-JSON response
  }
  return { res, text, json };
}

test('generateDerangement produces valid bijective derangements across 1,000 runs', () => {
  const sizes = [2, 3, 4, 5, 10, 25];
  for (const size of sizes) {
    const ids = Array.from({ length: size }, (_, i) => `member_${i}`);
    let previous = null;
    for (let run = 0; run < 1000; run += 1) {
      const mapping = generateDerangement(ids, previous);
      assertValidDerangement(ids, mapping);
      if (previous && size >= 3) {
        // With 10 retries, extremely unlikely to stay identical
        const allSame = ids.every((id) => mapping[id] === previous[id]);
        if (size >= 4) {
          assert.equal(allSame, false, `Expected different mapping for size ${size}`);
        }
      }
      previous = mapping;
    }
  }
});

test('full HTTP API, security headers, PIN lock, uniqueness, reset, and re-randomize lifecycle', async (t) => {
  const { dir, dataPath } = createTempDataPath();
  const { server } = createApp({ dataPath, adminPassword: '2721' });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  });

  // 1. HTML pages carry strict CSP nonce and security headers
  for (const page of ['/', '/admin']) {
    const res = await fetch(`${baseUrl}${page}`);
    assert.equal(res.status, 200);
    const html = await res.text();
    const csp = res.headers.get('content-security-policy') || '';
    assert.match(csp, /script-src 'nonce-[A-Za-z0-9+/=]+' 'strict-dynamic'/);
    assert.match(csp, /require-trusted-types-for 'script'/);
    assert.match(csp, /style-src 'self'/);
    assert.equal(res.headers.get('x-frame-options'), 'DENY');
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('cross-origin-resource-policy'), 'same-origin');
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.ok(!html.includes('{{CSP_NONCE}}'), 'Nonce placeholder must be replaced');
    assert.ok(!html.includes('2721'), 'Admin password must never appear in HTML');
  }

  // 2. Fetch Metadata cross-site requests rejected with 403
  const crossSite = await api(baseUrl, null, '/api/participants', {
    headers: { 'Sec-Fetch-Site': 'cross-site' },
  });
  assert.equal(crossSite.res.status, 403);

  // 3. Unauthenticated admin access rejected
  const unauthAdmin = await api(baseUrl, null, '/api/admin/status');
  assert.equal(unauthAdmin.res.status, 401);

  // 4. Admin wrong password fails + rate limit after 5 attempts
  const badAdminIp = { 'X-Forwarded-For': '203.0.113.9' };
  for (let i = 1; i <= 4; i += 1) {
    const attempt = await api(baseUrl, null, '/api/admin/login', {
      method: 'POST',
      body: { password: '9999' },
      headers: badAdminIp,
    });
    assert.equal(attempt.res.status, 401);
  }
  const lockedAdmin = await api(baseUrl, null, '/api/admin/login', {
    method: 'POST',
    body: { password: '9999' },
    headers: badAdminIp,
  });
  assert.equal(lockedAdmin.res.status, 429);
  assert.ok(Number(lockedAdmin.res.headers.get('retry-after')) > 0);

  // 5. Real admin login with 2721 from a fresh IP
  const adminJar = new CookieJar();
  const login = await api(baseUrl, adminJar, '/api/admin/login', {
    method: 'POST',
    body: { password: '2721' },
    headers: { 'X-Forwarded-For': '198.51.100.1' },
  });
  assert.equal(login.res.status, 200);
  assert.equal(login.json.ok, true);

  // 6. Add family members with duplicates & whitespace
  const saveRes = await api(baseUrl, adminJar, '/api/admin/participants', {
    method: 'POST',
    body: { namesText: '  Aarav \nMom\nDad\nmom\nPriya\nRohan\n\n' },
  });
  assert.equal(saveRes.res.status, 200);
  assert.equal(saveRes.json.count, 5);
  assert.equal(saveRes.json.duplicatesRemoved, 1);
  assert.equal(saveRes.json.reshuffled, true);

  // Spoiler-free admin snapshot must NOT expose assignments
  const adminStatusRaw = JSON.stringify(saveRes.json.status);
  assert.ok(!adminStatusRaw.includes('assignments'));
  assert.ok(!adminStatusRaw.includes('receiverName'));
  assert.ok(!adminStatusRaw.includes('pinHash'));

  // 7. Public list must NOT leak assignments or reveal state
  const pubRes = await api(baseUrl, null, '/api/participants');
  assert.equal(pubRes.res.status, 200);
  assert.equal(pubRes.json.ready, true);
  assert.equal(pubRes.json.participants.length, 5);
  assert.equal(Object.hasOwn(pubRes.json.participants[0], 'revealed'), false);
  assert.equal(Object.hasOwn(pubRes.json.participants[0], 'pinHash'), false);

  // 8. Every family member sets a PIN and reveals their match — verify bijection!
  const members = pubRes.json.participants;
  const memberJars = new Map();
  const receivedNames = [];
  const pairings = new Map();

  for (let i = 0; i < members.length; i += 1) {
    const m = members[i];
    const jar = new CookieJar();
    const pin = `12${i}4`;

    // Reject mismatched confirmPin
    const badConfirm = await api(baseUrl, jar, `/api/participants/${m.id}/setup-pin`, {
      method: 'POST',
      body: { pin, confirmPin: '0000' },
    });
    assert.equal(badConfirm.res.status, 400);

    // Valid PIN setup
    const setup = await api(baseUrl, jar, `/api/participants/${m.id}/setup-pin`, {
      method: 'POST',
      body: { pin, confirmPin: pin },
    });
    assert.equal(setup.res.status, 200);
    assert.equal(setup.json.participant.name, m.name);

    // Prevent overwriting existing PIN
    const overwrite = await api(baseUrl, new CookieJar(), `/api/participants/${m.id}/setup-pin`, {
      method: 'POST',
      body: { pin: '5555', confirmPin: '5555' },
    });
    assert.equal(overwrite.res.status, 409);

    // Reveal match
    const reveal = await api(baseUrl, jar, '/api/me/reveal', { method: 'POST' });
    assert.equal(reveal.res.status, 200);
    assert.notEqual(reveal.json.receiverName, m.name, 'No one should get themself');
    assert.equal(reveal.json.rules.budget, 'Under ₹500/-');
    receivedNames.push(reveal.json.receiverName);
    pairings.set(m.id, reveal.json.receiverName);
    memberJars.set(m.id, { jar, pin, name: m.name });
  }

  assert.equal(new Set(receivedNames).size, members.length, 'Every person must get a unique recipient');

  // 9. Admin dashboard tracks PINs set and Matches seen without leaking pairings
  const statusAfter = await api(baseUrl, adminJar, '/api/admin/status');
  assert.equal(statusAfter.json.stats.total, 5);
  assert.equal(statusAfter.json.stats.pinsSet, 5);
  assert.equal(statusAfter.json.stats.revealed, 5);
  assert.equal(statusAfter.json.stats.pending, 0);

  // 10. Participant unlock rate limit & lockout
  const victim = members[0];
  for (let i = 1; i <= 4; i += 1) {
    const wrong = await api(baseUrl, new CookieJar(), `/api/participants/${victim.id}/unlock`, {
      method: 'POST',
      body: { pin: '9999' },
      headers: { 'X-Forwarded-For': '192.0.2.50' },
    });
    assert.equal(wrong.res.status, 401);
  }
  const lockedVictim = await api(baseUrl, new CookieJar(), `/api/participants/${victim.id}/unlock`, {
    method: 'POST',
    body: { pin: '9999' },
    headers: { 'X-Forwarded-For': '192.0.2.50' },
  });
  assert.equal(lockedVictim.res.status, 429);

  // 11. Admin resets PIN -> revokes old session, clears lockout, keeps assignment intact
  const oldSession = memberJars.get(victim.id).jar;
  const resetRes = await api(baseUrl, adminJar, `/api/admin/participants/${victim.id}/reset-pin`, {
    method: 'POST',
  });
  assert.equal(resetRes.res.status, 200);

  const oldMe = await api(baseUrl, oldSession, '/api/me');
  assert.equal(oldMe.json.authenticated, false, 'Old session must be revoked after PIN reset');

  const newJar = new CookieJar();
  const reSetup = await api(baseUrl, newJar, `/api/participants/${victim.id}/setup-pin`, {
    method: 'POST',
    body: { pin: '4321', confirmPin: '4321' },
  });
  assert.equal(reSetup.res.status, 200);

  const reReveal = await api(baseUrl, newJar, '/api/me/reveal', { method: 'POST' });
  assert.equal(reReveal.res.status, 200);
  assert.equal(
    reReveal.json.receiverName,
    pairings.get(victim.id),
    'PIN reset must preserve original Secret Santa assignment'
  );

  // 12. List edit that changes membership after reveals returns 409 conflict unless forceReshuffle
  const conflict = await api(baseUrl, adminJar, '/api/admin/participants', {
    method: 'POST',
    body: { namesText: 'Aarav\nMom\nDad\nPriya\nRohan\nGrandma' },
  });
  assert.equal(conflict.res.status, 409);
  assert.equal(conflict.json.conflict, true);

  // 13. Randomize All Again (preserving PINs) increments round, revokes sessions, resets reveals
  const randKeepPins = await api(baseUrl, adminJar, '/api/admin/randomize', {
    method: 'POST',
    body: { resetPins: false },
  });
  assert.equal(randKeepPins.res.status, 200);
  assert.equal(randKeepPins.json.status.roundId, 3);
  assert.equal(randKeepPins.json.status.stats.revealed, 0);
  assert.equal(randKeepPins.json.status.stats.pinsSet, 5);

  const staleAfterRand = await api(baseUrl, newJar, '/api/me');
  assert.equal(staleAfterRand.json.authenticated, false, 'Old round cookie must be invalidated');

  // Unlock still works with the preserved PIN
  const unlockAgain = await api(baseUrl, new CookieJar(), `/api/participants/${victim.id}/unlock`, {
    method: 'POST',
    body: { pin: '4321' },
  });
  assert.equal(unlockAgain.res.status, 200);

  // 14. Randomize All Again WITH resetPins clears all PINs too
  const randResetPins = await api(baseUrl, adminJar, '/api/admin/randomize', {
    method: 'POST',
    body: { resetPins: true },
  });
  assert.equal(randResetPins.res.status, 200);
  assert.equal(randResetPins.json.status.stats.pinsSet, 0);
  assert.equal(randResetPins.json.status.stats.revealed, 0);
});
