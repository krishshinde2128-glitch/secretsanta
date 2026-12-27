import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { generateNonce, signToken, verifyPassword, verifyToken } from './crypto.js';
import { createRateLimiter } from './rateLimit.js';
import { createStore } from './store.js';

const DEFAULT_PUBLIC_DIR = fileURLToPath(new URL('../public', import.meta.url));
const DEFAULT_INDEX_TEMPLATE = fileURLToPath(new URL('../views/index.html', import.meta.url));
const DEFAULT_ADMIN_TEMPLATE = fileURLToPath(new URL('../views/admin.html', import.meta.url));

function resolveDefaultDataPath() {
  if (process.env.DATA_PATH) return process.env.DATA_PATH;
  if (process.env.VERCEL) return '/tmp/secret-santa-store.json';
  return fileURLToPath(new URL('../data/store.json', import.meta.url));
}

const MAX_BODY_BYTES = 64 * 1024;
const PARTICIPANT_TTL_MS = 24 * 60 * 60 * 1000;
const ADMIN_TTL_MS = 12 * 60 * 60 * 1000;

const PIN_MAX_FAILURES = 5;
const PIN_WINDOW_MS = 15 * 60 * 1000;
const ADMIN_MAX_FAILURES = 5;
const ADMIN_WINDOW_MS = 10 * 60 * 1000;

const PIN_REGEX = /^\d{4}$/;

const STATIC_FILES = new Map([
  ['/styles.css', { file: 'styles.css', type: 'text/css; charset=utf-8' }],
  ['/app.js', { file: 'app.js', type: 'application/javascript; charset=utf-8' }],
  ['/admin.js', { file: 'admin.js', type: 'application/javascript; charset=utf-8' }],
  ['/ui-helpers.js', { file: 'ui-helpers.js', type: 'application/javascript; charset=utf-8' }],
  ['/favicon.svg', { file: 'favicon.svg', type: 'image/svg+xml' }],
]);

const GIFT_RULES = {
  budget: 'Under ₹500/-',
  message: 'Please buy something fun and meaningful!',
};

function isSecureRequest(req) {
  if (req.socket?.encrypted) return true;
  const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  return proto === 'https';
}

function getClientIp(req) {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.trim()) {
    return forwarded.split(',')[0].trim();
  }
  return req.socket?.remoteAddress || 'unknown';
}

function parseCookies(req) {
  const raw = req.headers.cookie;
  const cookies = {};
  if (!raw || typeof raw !== 'string') return cookies;
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (!key) continue;
    try {
      cookies[key] = decodeURIComponent(val);
    } catch {
      cookies[key] = val;
    }
  }
  return cookies;
}

function cookieName(base, secure) {
  return secure ? `__Host-${base}` : base;
}

function appendSetCookie(res, value) {
  const existing = res.getHeader('Set-Cookie');
  if (!existing) {
    res.setHeader('Set-Cookie', [value]);
  } else if (Array.isArray(existing)) {
    res.setHeader('Set-Cookie', [...existing, value]);
  } else {
    res.setHeader('Set-Cookie', [String(existing), value]);
  }
}

function setSessionCookie(res, req, baseName, token, ttlMs) {
  const secure = isSecureRequest(req);
  const name = cookieName(baseName, secure);
  const maxAge = Math.floor(ttlMs / 1000);
  const parts = [
    `${name}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAge}`,
  ];
  if (secure) parts.push('Secure');
  appendSetCookie(res, parts.join('; '));
}

function clearSessionCookie(res, req, baseName) {
  const secure = isSecureRequest(req);
  const name = cookieName(baseName, secure);
  const parts = [
    `${name}=`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    'Max-Age=0',
  ];
  if (secure) parts.push('Secure');
  appendSetCookie(res, parts.join('; '));
}

function readSessionCookie(req, baseName) {
  const cookies = parseCookies(req);
  const secure = isSecureRequest(req);
  const preferred = cookieName(baseName, secure);
  return cookies[preferred] || null;
}

function setCommonSecurityHeaders(res) {
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), geolocation=(), microphone=()');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  res.setHeader('Vary', 'Sec-Fetch-Dest, Sec-Fetch-Mode, Sec-Fetch-Site');
}

function sendJson(res, status, data, extraHeaders = {}) {
  const body = JSON.stringify(data);
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Length', Buffer.byteLength(body));
  for (const [k, v] of Object.entries(extraHeaders)) {
    res.setHeader(k, v);
  }
  res.end(body);
}

function readJsonBody(req) {
  // Handle Vercel/serverless pre-parsed req.body without waiting on stream events
  if (req.body !== undefined) {
    if (req.body === null) {
      return Promise.resolve({});
    }
    if (typeof req.body === 'string' || Buffer.isBuffer(req.body)) {
      const text = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : req.body;
      if (Buffer.byteLength(text, 'utf8') > MAX_BODY_BYTES) {
        return Promise.reject(Object.assign(new Error('Request body is too large.'), { statusCode: 413 }));
      }
      if (!text.trim()) return Promise.resolve({});
      try {
        const parsed = JSON.parse(text);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          return Promise.reject(Object.assign(new Error('JSON body must be an object.'), { statusCode: 400 }));
        }
        return Promise.resolve(parsed);
      } catch {
        return Promise.reject(Object.assign(new Error('Invalid JSON body.'), { statusCode: 400 }));
      }
    }
    if (typeof req.body === 'object' && !Array.isArray(req.body)) {
      return Promise.resolve(req.body);
    }
    return Promise.reject(Object.assign(new Error('JSON body must be an object.'), { statusCode: 400 }));
  }

  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    let aborted = false;

    req.on('data', (chunk) => {
      if (aborted) return;
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        aborted = true;
        reject(Object.assign(new Error('Request body is too large.'), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (aborted) return;
      const text = Buffer.concat(chunks).toString('utf8');
      if (!text.trim()) {
        resolve({});
        return;
      }
      try {
        const parsed = JSON.parse(text);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          reject(Object.assign(new Error('JSON body must be an object.'), { statusCode: 400 }));
          return;
        }
        resolve(parsed);
      } catch {
        reject(Object.assign(new Error('Invalid JSON body.'), { statusCode: 400 }));
      }
    });

    req.on('error', (err) => {
      if (!aborted) reject(err);
    });
  });
}

function checkSameOriginForMutation(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    const parsed = new URL(origin);
    const host = req.headers.host;
    const forwardedHost = String(req.headers['x-forwarded-host'] || '')
      .split(',')[0]
      .trim();
    return parsed.host === host || (Boolean(forwardedHost) && parsed.host === forwardedHost);
  } catch {
    return false;
  }
}

function loadTemplate(primaryPath, fallbackRelPath) {
  if (fs.existsSync(primaryPath)) {
    return fs.readFileSync(primaryPath, 'utf8');
  }
  const cwdPath = path.join(process.cwd(), fallbackRelPath);
  return fs.readFileSync(cwdPath, 'utf8');
}

export function createApp({
  dataPath = resolveDefaultDataPath(),
  adminPassword = process.env.ADMIN_PASSWORD || '2721',
  publicDir = DEFAULT_PUBLIC_DIR,
  redisUrl,
  redisToken,
  blobClient,
  isVercel,
} = {}) {
  const store = createStore({ filePath: dataPath, redisUrl, redisToken, blobClient, isVercel });
  const rateLimiter = createRateLimiter();

  const htmlTemplates = new Map([
    ['/', loadTemplate(DEFAULT_INDEX_TEMPLATE, 'views/index.html')],
    ['/admin', loadTemplate(DEFAULT_ADMIN_TEMPLATE, 'views/admin.html')],
  ]);

  async function getVerifiedParticipantSession(req) {
    const token = readSessionCookie(req, 'ss_participant');
    if (!token) return null;
    const secret = await store.getSecret();
    const payload = verifyToken(token, secret);
    if (!payload || payload.role !== 'participant') return null;

    const state = await store.getState();
    if (payload.roundId !== state.roundId) return null;

    const participant = state.participants.find((p) => p.id === payload.pid) ?? null;
    if (!participant) return null;
    if (!participant.pinHash || !participant.pinSalt) return null;
    if ((payload.pinVersion ?? -1) !== (participant.pinVersion ?? 0)) return null;

    return { participant, roundId: state.roundId };
  }

  async function isAdminAuthenticated(req) {
    const token = readSessionCookie(req, 'ss_admin');
    if (!token) return false;
    const secret = await store.getSecret();
    const payload = verifyToken(token, secret);
    return Boolean(payload && payload.role === 'admin');
  }

  function serveHtml(res, routePath) {
    const template = htmlTemplates.get(routePath);
    if (!template) {
      res.statusCode = 404;
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.end('Not found');
      return;
    }
    const nonce = generateNonce();
    const html = template.replaceAll('{{CSP_NONCE}}', nonce);
    const csp = [
      "default-src 'self'",
      `script-src 'nonce-${nonce}' 'strict-dynamic' 'report-sample'`,
      "style-src 'self'",
      "img-src 'self' data:",
      "font-src 'self'",
      "connect-src 'self'",
      "object-src 'none'",
      "base-uri 'none'",
      "frame-ancestors 'none'",
      "form-action 'self'",
      "require-trusted-types-for 'script'",
    ].join('; ');

    res.statusCode = 200;
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Security-Policy', csp);
    res.setHeader('Content-Length', Buffer.byteLength(html));
    res.end(html);
  }

  function serveStatic(res, pathname) {
    const entry = STATIC_FILES.get(pathname);
    if (!entry) return false;
    const fullPath = path.join(publicDir, entry.file);
    try {
      const content = fs.readFileSync(fullPath);
      res.statusCode = 200;
      res.setHeader('Content-Type', entry.type);
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('Content-Length', content.length);
      res.end(content);
      return true;
    } catch {
      return false;
    }
  }

  function clearParticipantRateLimits(id) {
    rateLimiter.reset(`participant:${id}`);
    rateLimiter.resetMatching((key) => key.startsWith('ip-participant:') && key.endsWith(`:${id}`));
  }

  function clearAllParticipantRateLimits() {
    rateLimiter.resetMatching(
      (key) => key.startsWith('participant:') || key.startsWith('ip-participant:')
    );
  }

  async function handleApi(req, res, pathname) {
    const fetchSite = req.headers['sec-fetch-site'];
    if (fetchSite && fetchSite === 'cross-site') {
      sendJson(res, 403, { error: 'Cross-site requests are not allowed.' });
      return;
    }

    const method = (req.method || 'GET').toUpperCase();
    if (method === 'POST') {
      const contentType = String(req.headers['content-type'] || '').toLowerCase();
      if (!contentType.includes('application/json')) {
        sendJson(res, 415, { error: 'Content-Type must be application/json.' });
        return;
      }
      if (!checkSameOriginForMutation(req)) {
        sendJson(res, 403, { error: 'Invalid request origin.' });
        return;
      }
    }

    // Public endpoints
    if (method === 'GET' && pathname === '/api/participants') {
      sendJson(res, 200, await store.getPublicSnapshot());
      return;
    }

    if (method === 'GET' && pathname === '/api/me') {
      const session = await getVerifiedParticipantSession(req);
      if (!session) {
        sendJson(res, 200, { authenticated: false });
        return;
      }
      const { participant, roundId } = session;
      sendJson(res, 200, {
        authenticated: true,
        roundId,
        participant: {
          id: participant.id,
          name: participant.name,
          revealed: Boolean(participant.revealed),
          revealedAt: participant.revealedAt ?? null,
        },
      });
      return;
    }

    if (method === 'POST' && pathname === '/api/me/logout') {
      clearSessionCookie(res, req, 'ss_participant');
      sendJson(res, 200, { ok: true });
      return;
    }

    if (method === 'POST' && pathname === '/api/me/reveal') {
      const session = await getVerifiedParticipantSession(req);
      if (!session) {
        sendJson(res, 401, { error: 'Your session expired. Please unlock with your PIN again.' });
        return;
      }
      const result = await store.revealForParticipant(session.participant.id);
      if (!result.ok) {
        sendJson(res, result.status || 400, { error: result.error });
        return;
      }
      sendJson(res, 200, {
        ok: true,
        giverName: result.giverName,
        receiverName: result.receiverName,
        revealedAt: result.revealedAt,
        rules: GIFT_RULES,
      });
      return;
    }

    // Setup PIN
    const setupMatch = pathname.match(/^\/api\/participants\/([a-f0-9]{16})\/setup-pin$/);
    if (method === 'POST' && setupMatch) {
      const id = setupMatch[1];
      const body = await readJsonBody(req);
      const pin = typeof body.pin === 'string' ? body.pin.trim() : '';
      const confirmPin = typeof body.confirmPin === 'string' ? body.confirmPin.trim() : '';

      if (!PIN_REGEX.test(pin)) {
        sendJson(res, 400, { error: 'Please choose a 4-digit numeric PIN.' });
        return;
      }
      if (pin !== confirmPin) {
        sendJson(res, 400, { error: 'Both PIN entries must match.' });
        return;
      }

      const result = await store.setupPin(id, pin);
      if (!result.ok) {
        sendJson(res, result.status || 400, { error: result.error });
        return;
      }

      clearParticipantRateLimits(id);
      const secret = await store.getSecret();
      const token = signToken(
        {
          role: 'participant',
          pid: result.participant.id,
          pinVersion: result.participant.pinVersion,
          roundId: result.roundId,
          exp: Date.now() + PARTICIPANT_TTL_MS,
        },
        secret
      );
      setSessionCookie(res, req, 'ss_participant', token, PARTICIPANT_TTL_MS);

      sendJson(res, 200, {
        ok: true,
        roundId: result.roundId,
        participant: {
          id: result.participant.id,
          name: result.participant.name,
          revealed: result.participant.revealed,
          revealedAt: result.participant.revealedAt,
        },
      });
      return;
    }

    // Unlock with PIN
    const unlockMatch = pathname.match(/^\/api\/participants\/([a-f0-9]{16})\/unlock$/);
    if (method === 'POST' && unlockMatch) {
      const id = unlockMatch[1];
      const ip = getClientIp(req);
      const participantKey = `participant:${id}`;
      const ipParticipantKey = `ip-participant:${ip}:${id}`;

      const checkP = rateLimiter.check(participantKey);
      const checkIpP = rateLimiter.check(ipParticipantKey);
      if (!checkP.allowed || !checkIpP.allowed) {
        const retryAfterSeconds = Math.max(checkP.retryAfterSeconds, checkIpP.retryAfterSeconds);
        sendJson(
          res,
          429,
          {
            error: `Too many wrong PIN tries. Please wait ${retryAfterSeconds}s or ask the organizer to reset your PIN.`,
            retryAfterSeconds,
          },
          { 'Retry-After': String(retryAfterSeconds) }
        );
        return;
      }

      const body = await readJsonBody(req);
      const pin = typeof body.pin === 'string' ? body.pin.trim() : '';
      if (!PIN_REGEX.test(pin)) {
        sendJson(res, 400, { error: 'Please enter your 4-digit PIN.' });
        return;
      }

      const result = await store.verifyParticipantPin(id, pin);
      if (!result.ok) {
        if (result.reason === 'not_found') {
          sendJson(res, 404, { error: 'Participant not found.' });
          return;
        }
        if (result.reason === 'no_pin') {
          sendJson(res, 409, { error: 'No PIN is set for this name yet. Tap your name to create one.' });
          return;
        }

        const failP = rateLimiter.recordFailure(participantKey, PIN_MAX_FAILURES, PIN_WINDOW_MS);
        const failIpP = rateLimiter.recordFailure(ipParticipantKey, PIN_MAX_FAILURES, PIN_WINDOW_MS);
        const remaining = Math.min(failP.remaining, failIpP.remaining);
        if (failP.blocked || failIpP.blocked) {
          const retryAfterSeconds = Math.max(failP.retryAfterSeconds, failIpP.retryAfterSeconds);
          sendJson(
            res,
            429,
            {
              error: `Too many wrong PIN tries. Please wait ${retryAfterSeconds}s or ask the organizer to reset your PIN.`,
              retryAfterSeconds,
            },
            { 'Retry-After': String(retryAfterSeconds) }
          );
          return;
        }
        sendJson(res, 401, {
          error: `Incorrect PIN. ${remaining} ${remaining === 1 ? 'try' : 'tries'} left before a short cooldown.`,
          remainingAttempts: remaining,
        });
        return;
      }

      clearParticipantRateLimits(id);
      const secret = await store.getSecret();
      const token = signToken(
        {
          role: 'participant',
          pid: result.participant.id,
          pinVersion: result.participant.pinVersion,
          roundId: result.roundId,
          exp: Date.now() + PARTICIPANT_TTL_MS,
        },
        secret
      );
      setSessionCookie(res, req, 'ss_participant', token, PARTICIPANT_TTL_MS);

      sendJson(res, 200, {
        ok: true,
        roundId: result.roundId,
        participant: {
          id: result.participant.id,
          name: result.participant.name,
          revealed: result.participant.revealed,
          revealedAt: result.participant.revealedAt,
        },
      });
      return;
    }

    // Admin login
    if (method === 'POST' && pathname === '/api/admin/login') {
      const ip = getClientIp(req);
      const key = `admin:${ip}`;
      const limit = rateLimiter.check(key);
      if (!limit.allowed) {
        sendJson(
          res,
          429,
          {
            error: `Too many wrong passwords. Please wait ${limit.retryAfterSeconds}s before trying again.`,
            retryAfterSeconds: limit.retryAfterSeconds,
          },
          { 'Retry-After': String(limit.retryAfterSeconds) }
        );
        return;
      }

      const body = await readJsonBody(req);
      const password = typeof body.password === 'string' ? body.password : '';
      if (!verifyPassword(password, adminPassword)) {
        const fail = rateLimiter.recordFailure(key, ADMIN_MAX_FAILURES, ADMIN_WINDOW_MS);
        if (fail.blocked) {
          sendJson(
            res,
            429,
            {
              error: `Too many wrong passwords. Please wait ${fail.retryAfterSeconds}s before trying again.`,
              retryAfterSeconds: fail.retryAfterSeconds,
            },
            { 'Retry-After': String(fail.retryAfterSeconds) }
          );
          return;
        }
        sendJson(res, 401, {
          error: `Wrong organizer password. ${fail.remaining} ${fail.remaining === 1 ? 'try' : 'tries'} left.`,
          remainingAttempts: fail.remaining,
        });
        return;
      }

      rateLimiter.reset(key);
      const secret = await store.getSecret();
      const token = signToken(
        {
          role: 'admin',
          exp: Date.now() + ADMIN_TTL_MS,
        },
        secret
      );
      setSessionCookie(res, req, 'ss_admin', token, ADMIN_TTL_MS);
      sendJson(res, 200, { ok: true });
      return;
    }

    if (method === 'POST' && pathname === '/api/admin/logout') {
      clearSessionCookie(res, req, 'ss_admin');
      sendJson(res, 200, { ok: true });
      return;
    }

    // Protected admin endpoints
    if (pathname.startsWith('/api/admin/')) {
      if (!(await isAdminAuthenticated(req))) {
        sendJson(res, 401, { error: 'Organizer login required.' });
        return;
      }

      if (method === 'GET' && pathname === '/api/admin/status') {
        sendJson(
          res,
          200,
          await store.getAdminSnapshot((id) => rateLimiter.isBlocked(`participant:${id}`))
        );
        return;
      }

      if (method === 'POST' && pathname === '/api/admin/participants') {
        const body = await readJsonBody(req);
        const namesText = typeof body.namesText === 'string' ? body.namesText : '';
        const forceReshuffle = Boolean(body.forceReshuffle);
        const result = await store.updateParticipantsFromText(namesText, { forceReshuffle });

        if (result.conflict) {
          sendJson(res, 409, {
            conflict: true,
            revealedCount: result.revealedCount,
            duplicatesRemoved: result.duplicatesRemoved,
            error: `${result.revealedCount} ${result.revealedCount === 1 ? 'person has' : 'people have'} already seen their match. Saving this new list will re-randomize all pairings and reset reveal status.`,
          });
          return;
        }
        if (!result.ok) {
          sendJson(res, result.status || 400, { error: result.error });
          return;
        }

        if (result.reshuffled) {
          clearAllParticipantRateLimits();
        }
        sendJson(res, 200, {
          ok: true,
          reshuffled: result.reshuffled,
          duplicatesRemoved: result.duplicatesRemoved,
          count: result.count,
          status: await store.getAdminSnapshot((id) => rateLimiter.isBlocked(`participant:${id}`)),
        });
        return;
      }

      const resetMatch = pathname.match(/^\/api\/admin\/participants\/([a-f0-9]{16})\/reset-pin$/);
      if (method === 'POST' && resetMatch) {
        const id = resetMatch[1];
        const result = await store.resetParticipantPin(id);
        if (!result.ok) {
          sendJson(res, result.status || 400, { error: result.error });
          return;
        }
        clearParticipantRateLimits(id);
        sendJson(res, 200, {
          ok: true,
          name: result.name,
          status: await store.getAdminSnapshot((pid) => rateLimiter.isBlocked(`participant:${pid}`)),
        });
        return;
      }

      if (method === 'POST' && pathname === '/api/admin/randomize') {
        const body = await readJsonBody(req);
        const resetPins = Boolean(body.resetPins);
        const result = await store.randomizeAll({ resetPins });
        if (!result.ok) {
          sendJson(res, result.status || 400, { error: result.error });
          return;
        }
        if (resetPins) {
          clearAllParticipantRateLimits();
        }
        sendJson(res, 200, {
          ok: true,
          roundId: result.roundId,
          randomizedAt: result.randomizedAt,
          resetPins: result.resetPins,
          status: await store.getAdminSnapshot((id) => rateLimiter.isBlocked(`participant:${id}`)),
        });
        return;
      }
    }

    sendJson(res, 404, { error: 'Not found.' });
  }

  async function handleRequest(req, res) {
    setCommonSecurityHeaders(res);

    let url;
    try {
      const host =
        String(req.headers['x-forwarded-host'] || '').split(',')[0].trim() ||
        req.headers.host ||
        'localhost';
      url = new URL(req.url || '/', `http://${host}`);
    } catch {
      res.statusCode = 400;
      res.end('Bad Request');
      return;
    }

    let pathname = url.pathname;
    if (pathname === '/api/index') {
      const rewritePath = url.searchParams.get('__path');
      if (rewritePath && rewritePath.startsWith('/')) {
        pathname = rewritePath;
      }
    }

    try {
      if (pathname.startsWith('/api/')) {
        await handleApi(req, res, pathname);
        return;
      }

      if ((req.method || 'GET').toUpperCase() !== 'GET' && req.method !== 'HEAD') {
        res.statusCode = 405;
        res.end('Method Not Allowed');
        return;
      }

      if (pathname === '/' || pathname === '/index.html') {
        serveHtml(res, '/');
        return;
      }

      if (pathname === '/admin' || pathname === '/admin/' || pathname === '/admin.html') {
        serveHtml(res, '/admin');
        return;
      }

      if (serveStatic(res, pathname)) {
        return;
      }

      res.statusCode = 404;
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.end('Not found');
    } catch (err) {
      const status = err?.statusCode || 500;
      const message = status >= 500 ? 'Internal server error.' : err.message;
      if (status >= 500) {
        console.error('Server error:', err);
      }
      if (!res.headersSent) {
        sendJson(res, status, { error: message });
      } else {
        res.end();
      }
    }
  }

  const server = http.createServer(handleRequest);

  return { server, handleRequest, store, rateLimiter };
}

function getLanAddresses() {
  const interfaces = os.networkInterfaces();
  const ips = [];
  for (const list of Object.values(interfaces)) {
    if (!list) continue;
    for (const net of list) {
      if (net.family === 'IPv4' && !net.internal) {
        ips.push(net.address);
      }
    }
  }
  return ips;
}

const isMain =
  process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isMain) {
  const port = Number(process.env.PORT || 3000);
  const host = process.env.HOST || '0.0.0.0';
  const { server } = createApp();

  server.listen(port, host, () => {
    const lanIps = getLanAddresses();
    console.log('\n🎄 Family Secret Santa is running!');
    console.log(`   Local:     http://localhost:${port}`);
    for (const ip of lanIps) {
      console.log(`   Phone/LAN: http://${ip}:${port}`);
    }
    console.log(`   Organizer: http://localhost:${port}/admin\n`);
  });
}

let defaultApp = null;

export default async function handler(req, res) {
  if (!defaultApp) {
    defaultApp = createApp();
  }
  return defaultApp.handleRequest(req, res);
}
