let supportsDisplayTransition;

export function canTransitionDisplay() {
  if (supportsDisplayTransition !== undefined) return supportsDisplayTransition;
  if (!window.CSS?.supports?.('transition-behavior', 'allow-discrete') || !document.body) {
    return false;
  }
  const probe = document.createElement('div');
  probe.className = 'mwg-display-probe';
  document.body.appendChild(probe);
  getComputedStyle(probe).display;
  probe.classList.add('mwg-display-probe-hidden');
  supportsDisplayTransition = getComputedStyle(probe).display === 'block';
  probe.remove();
  return supportsDisplayTransition;
}

export function supportsTopLayerExit() {
  return Boolean(window.CSS?.supports?.('overlay', 'auto') && canTransitionDisplay());
}

export async function closeDialog(dialog) {
  if (!dialog || !dialog.open) return;
  if (!supportsTopLayerExit()) {
    dialog.setAttribute('data-closing', '');
    const animations = dialog.getAnimations({ subtree: true });
    if (animations.length > 0) {
      await Promise.race([
        Promise.allSettled(animations.map((a) => a.finished)),
        new Promise((r) => setTimeout(r, 400)),
      ]);
    }
    if (!dialog.hasAttribute('data-closing')) return;
    dialog.removeAttribute('data-closing');
  }
  dialog.close();
}

export function initDialog(dialog) {
  if (!dialog) return;

  // Reset returnValue on close to prevent stale values leaking across openings
  dialog.addEventListener('close', () => {
    dialog.removeAttribute('data-closing');
    dialog.returnValue = '';
  });

  // Route Esc / close requests through exit animation fallback
  dialog.addEventListener('cancel', (event) => {
    if (!supportsTopLayerExit()) {
      event.preventDefault();
      closeDialog(dialog);
    }
  });

  // Fallback light-dismiss for browsers without <dialog closedby="any">
  if (dialog.getAttribute('closedby') === 'any' && !('closedBy' in HTMLDialogElement.prototype)) {
    const isOutside = (e) => {
      const r = dialog.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    let pressedOutside = false;
    dialog.addEventListener('pointerdown', (e) => {
      pressedOutside = isOutside(e);
    });
    dialog.addEventListener('pointerup', (e) => {
      if (pressedOutside && isOutside(e)) {
        closeDialog(dialog);
      }
      pressedOutside = false;
    });
  }
}

export async function apiFetch(url, options = {}) {
  const method = (options.method || 'GET').toUpperCase();
  const headers = { Accept: 'application/json', ...(options.headers || {}) };
  let body = options.body;
  if (body !== undefined && typeof body !== 'string') {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(body);
  } else if (method === 'POST' && body === undefined) {
    headers['Content-Type'] = 'application/json';
    body = '{}';
  }

  const response = await fetch(url, {
    method,
    headers,
    body,
    credentials: 'same-origin',
    cache: 'no-store',
  });

  let data = null;
  const contentType = response.headers.get('content-type') || '';
  if (contentType.includes('application/json')) {
    data = await response.json();
  }
  return { ok: response.ok, status: response.status, data };
}

export function formatTimestamp(iso) {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

let toastTimer = null;
export function showToast(container, message, type = 'info') {
  if (!container) return;
  if (toastTimer) {
    clearTimeout(toastTimer);
    toastTimer = null;
  }
  container.replaceChildren();
  const el = document.createElement('div');
  el.className = 'toast';
  el.setAttribute('data-type', type);
  el.setAttribute('role', 'status');
  el.textContent = message;
  container.appendChild(el);

  toastTimer = setTimeout(() => {
    container.replaceChildren();
    toastTimer = null;
  }, 3600);
}

export function triggerShake(element) {
  if (!element) return;
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  element.classList.remove('shake');
  void element.offsetWidth;
  element.classList.add('shake');
}

export function bindPinWidget(widgetEl, inputEl, slotsEl, toggleBtn) {
  const slots = Array.from(slotsEl.querySelectorAll('.pin-slot'));
  let visible = false;

  function renderSlots() {
    const val = inputEl.value;
    widgetEl.setAttribute('data-pin-len', String(val.length));
    widgetEl.setAttribute('data-pin-visible', String(visible));
    for (let i = 0; i < slots.length; i += 1) {
      const slot = slots[i];
      const char = val[i] || '';
      slot.setAttribute('data-filled', char ? 'true' : 'false');
      slot.setAttribute('data-active', i === Math.min(val.length, slots.length - 1) ? 'true' : 'false');
      slot.textContent = char ? (visible ? char : '•') : '';
    }
  }

  inputEl.addEventListener('input', () => {
    const digitsOnly = inputEl.value.replace(/\D/g, '').slice(0, 4);
    if (inputEl.value !== digitsOnly) {
      inputEl.value = digitsOnly;
    }
    inputEl.setCustomValidity('');
    renderSlots();
  });

  inputEl.addEventListener('focus', renderSlots);
  inputEl.addEventListener('blur', renderSlots);

  if (toggleBtn) {
    toggleBtn.addEventListener('click', () => {
      visible = !visible;
      inputEl.type = visible ? 'text' : 'password';
      toggleBtn.setAttribute('aria-pressed', String(visible));
      toggleBtn.textContent = visible ? 'Hide' : 'Show';
      renderSlots();
      inputEl.focus();
    });
  }

  function reset() {
    inputEl.value = '';
    visible = false;
    inputEl.type = 'password';
    if (toggleBtn) {
      toggleBtn.setAttribute('aria-pressed', 'false');
      toggleBtn.textContent = 'Show';
    }
    inputEl.setCustomValidity('');
    renderSlots();
  }

  renderSlots();
  return { reset, renderSlots };
}

/* ==========================================================================
   Stylized 6-Pointed Crystalline Snowflake Renderer (Pinterest Reference)
   ========================================================================== */
function drawGeometricSnowflake(ctx, x, y, radius, rotation, alpha) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(rotation);
  ctx.strokeStyle = `rgba(255, 232, 230, ${alpha})`;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  const armWidth = Math.max(1.4, radius * 0.088);
  ctx.lineWidth = armWidth;

  // Hexagonal inner ring
  const hexR = radius * 0.25;
  ctx.beginPath();
  for (let i = 0; i < 6; i += 1) {
    const a = (i * Math.PI) / 3;
    const hx = Math.cos(a) * hexR;
    const hy = Math.sin(a) * hexR;
    if (i === 0) ctx.moveTo(hx, hy);
    else ctx.lineTo(hx, hy);
  }
  ctx.closePath();
  ctx.stroke();

  // 6 bold radial arms with 2 pairs of angled chevron side tines
  for (let i = 0; i < 6; i += 1) {
    ctx.save();
    ctx.rotate((i * Math.PI) / 3);

    ctx.lineWidth = armWidth;
    ctx.beginPath();
    ctx.moveTo(0, -hexR * 0.6);
    ctx.lineTo(0, -radius);
    ctx.stroke();

    // Inner chevron pair
    ctx.lineWidth = armWidth * 0.85;
    const b1 = radius * 0.48;
    const l1 = radius * 0.26;
    ctx.beginPath();
    ctx.moveTo(-l1 * 0.72, -b1 - l1 * 0.62);
    ctx.lineTo(0, -b1);
    ctx.lineTo(l1 * 0.72, -b1 - l1 * 0.62);
    ctx.stroke();

    // Outer chevron pair
    const b2 = radius * 0.74;
    const l2 = radius * 0.2;
    ctx.beginPath();
    ctx.moveTo(-l2 * 0.72, -b2 - l2 * 0.62);
    ctx.lineTo(0, -b2);
    ctx.lineTo(l2 * 0.72, -b2 - l2 * 0.62);
    ctx.stroke();

    ctx.restore();
  }

  ctx.restore();
}

function createSnowflakeSet(width, height, isSplash) {
  const flakes = [];
  if (isSplash) {
    // Large edge-framing translucent snowflakes echoing the reference composition
    const edgeSpecs = [
      { x: width * 0.96, y: height * 0.34, r: Math.min(width * 0.22, 118), rot: 0.25, alpha: 0.24, vy: 0.28 },
      { x: width * 0.03, y: height * 0.49, r: Math.min(width * 0.16, 86), rot: 0.85, alpha: 0.22, vy: 0.24 },
      { x: width * 0.78, y: height * 0.15, r: Math.min(width * 0.14, 72), rot: 0.1, alpha: 0.22, vy: 0.32 },
      { x: width * 0.08, y: height * 0.11, r: Math.min(width * 0.12, 64), rot: 1.1, alpha: 0.18, vy: 0.26 },
      { x: width * 0.72, y: height * 0.46, r: Math.min(width * 0.11, 56), rot: 0.55, alpha: 0.2, vy: 0.3 },
      { x: width * 0.94, y: height * 0.04, r: Math.min(width * 0.13, 70), rot: 0.4, alpha: 0.18, vy: 0.22 },
      { x: width * 0.24, y: height * 0.25, r: Math.min(width * 0.075, 42), rot: 0.65, alpha: 0.14, vy: 0.2 },
    ];
    for (const s of edgeSpecs) {
      flakes.push({
        x: s.x,
        y: s.y,
        r: Math.max(24, s.r),
        rot: s.rot,
        vrot: (Math.random() < 0.5 ? -1 : 1) * (0.0018 + Math.random() * 0.0022),
        vy: s.vy,
        vx: -0.06 + Math.random() * 0.12,
        alpha: s.alpha,
      });
    }
    const extraCount = width > 720 ? 6 : 2;
    for (let i = 0; i < extraCount; i += 1) {
      flakes.push({
        x: Math.random() * width,
        y: Math.random() * height,
        r: 22 + Math.random() * 44,
        rot: Math.random() * Math.PI,
        vrot: (Math.random() < 0.5 ? -1 : 1) * (0.0015 + Math.random() * 0.0025),
        vy: 0.18 + Math.random() * 0.22,
        vx: -0.08 + Math.random() * 0.16,
        alpha: 0.1 + Math.random() * 0.12,
      });
    }
  } else {
    // Subtle drifting geometric snowflakes behind the main Secret Santa UI
    const count = width < 600 ? 8 : 14;
    for (let i = 0; i < count; i += 1) {
      const large = i < 4;
      flakes.push({
        x: large ? (i % 2 === 0 ? width * (0.02 + Math.random() * 0.08) : width * (0.9 + Math.random() * 0.08)) : Math.random() * width,
        y: Math.random() * height,
        r: large ? 48 + Math.random() * 46 : 16 + Math.random() * 28,
        rot: Math.random() * Math.PI,
        vrot: (Math.random() < 0.5 ? -1 : 1) * (0.0012 + Math.random() * 0.002),
        vy: 0.16 + Math.random() * 0.28,
        vx: -0.08 + Math.random() * 0.16,
        alpha: large ? 0.12 + Math.random() * 0.08 : 0.1 + Math.random() * 0.1,
      });
    }
  }
  return flakes;
}

export function initSnowfall(canvas, toggleBtn) {
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const prefersReduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  let running = !prefersReduced;
  let rafId = null;
  let width = 0;
  let height = 0;
  let flakes = [];

  function resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    width = window.innerWidth;
    height = window.innerHeight;
    canvas.width = Math.floor(width * dpr);
    canvas.height = Math.floor(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    flakes = createSnowflakeSet(width, height, false);
  }

  function drawFrame() {
    ctx.clearRect(0, 0, width, height);
    for (const f of flakes) {
      f.y += f.vy;
      f.x += f.vx;
      f.rot += f.vrot;
      if (f.y > height + f.r * 1.3) {
        f.y = -f.r * 1.3;
        f.x = Math.random() * width;
      }
      if (f.x < -f.r * 1.5) f.x = width + f.r * 1.2;
      if (f.x > width + f.r * 1.5) f.x = -f.r * 1.2;
      drawGeometricSnowflake(ctx, f.x, f.y, f.r, f.rot, f.alpha);
    }
    if (running) {
      rafId = requestAnimationFrame(drawFrame);
    }
  }

  function updateToggleLabel() {
    if (!toggleBtn) return;
    toggleBtn.textContent = running ? 'Pause snow' : 'Resume snow';
  }

  function start() {
    if (rafId !== null) return;
    running = true;
    updateToggleLabel();
    rafId = requestAnimationFrame(drawFrame);
  }

  function stop() {
    running = false;
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    ctx.clearRect(0, 0, width, height);
    updateToggleLabel();
  }

  resize();
  window.addEventListener('resize', resize, { passive: true });
  updateToggleLabel();

  if (running) {
    rafId = requestAnimationFrame(drawFrame);
  }

  if (toggleBtn) {
    toggleBtn.addEventListener('click', () => {
      if (running) stop();
      else start();
    });
  }
}

/* ==========================================================================
   Opening Splash: Golden Stardust Spiral Tree & Randomized Title Reveal
   ========================================================================== */
function drawFourPointSparkle(ctx, x, y, size, alpha, color = '#fff2ad') {
  if (alpha <= 0.01 || size <= 0.5) return;
  ctx.save();
  ctx.translate(x, y);
  ctx.globalAlpha = Math.max(0, Math.min(1, alpha));
  ctx.fillStyle = color;

  const inner = size * 0.16;
  ctx.beginPath();
  ctx.moveTo(0, -size);
  ctx.quadraticCurveTo(inner, -inner, size, 0);
  ctx.quadraticCurveTo(inner, inner, 0, size);
  ctx.quadraticCurveTo(-inner, inner, -size, 0);
  ctx.quadraticCurveTo(-inner, -inner, 0, -size);
  ctx.closePath();
  ctx.fill();

  // Soft pinpoint glow
  ctx.fillStyle = 'rgba(255, 251, 224, 0.9)';
  ctx.beginPath();
  ctx.arc(0, 0, Math.max(0.8, size * 0.18), 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

function gaussianRandom() {
  const u1 = Math.max(1e-6, Math.random());
  const u2 = Math.random();
  return Math.sqrt(-2.0 * Math.log(u1)) * Math.cos(2.0 * Math.PI * u2);
}

function easeOutCubic(t) {
  return 1 - Math.pow(1 - t, 3);
}

export function initIntroSplash({
  overlay,
  canvas,
  titleEl,
  subtitleEl,
  enterBtn,
  appShell,
  onEntered,
}) {
  if (!overlay || !canvas || !titleEl) {
    if (appShell) {
      appShell.removeAttribute('inert');
      appShell.classList.remove('app-pre-enter');
    }
    return;
  }

  const ctx = canvas.getContext('2d');
  if (!ctx) {
    overlay.hidden = true;
    if (appShell) {
      appShell.removeAttribute('inert');
      appShell.classList.remove('app-pre-enter');
    }
    return;
  }

  const prefersReduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const lines = ['MERRY', 'CHRISTMAS'];
  const charSpans = [];

  titleEl.replaceChildren();
  for (const line of lines) {
    const lineSpan = document.createElement('span');
    lineSpan.className = 'splash-line';
    for (const ch of line) {
      const span = document.createElement('span');
      span.className = 'splash-char';
      span.setAttribute('aria-hidden', 'true');
      span.textContent = ch;
      charSpans.push(span);
      lineSpan.appendChild(span);
    }
    titleEl.appendChild(lineSpan);
  }

  // Randomize reveal order just like the After Effects Text Animator in the Pin
  const shuffledChars = [...charSpans];
  for (let i = shuffledChars.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    const tmp = shuffledChars[i];
    shuffledChars[i] = shuffledChars[j];
    shuffledChars[j] = tmp;
  }

  let width = 0;
  let height = 0;
  let cx = 0;
  let topY = 0;
  let bottomY = 0;
  let treeHeight = 0;
  let baseHalfW = 0;
  let snowflakes = [];
  let dustParticles = [];
  let crossSparkles = [];
  let rafId = null;
  let startTime = performance.now();
  let dismissed = false;
  let dismissTime = 0;
  let readyShown = false;
  const timers = [];

  const DRAW_DURATION_MS = 2150;
  const ORB_START_MS = 2050;
  const ORB_DURATION_MS = 650;
  const EXIT_DURATION_MS = prefersReduced ? 220 : 700;

  function getTreePoint(u) {
    // Smooth conical 3D spiral with fuller ~6 horizontal sweeps tapering to apex
    const turns = 3.15;
    const startAngle = 0.25;
    const theta = startAngle + u * turns * Math.PI * 2;
    const r = baseHalfW * Math.pow(Math.max(0, 1 - u), 0.9);
    const x = cx + Math.cos(theta) * r;
    const y = bottomY - u * treeHeight + Math.sin(theta) * r * 0.14;
    return { x, y };
  }

  function buildScene() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    width = window.innerWidth;
    height = window.innerHeight;
    canvas.width = Math.floor(width * dpr);
    canvas.height = Math.floor(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    cx = width * 0.5;
    const titleTop = titleEl.getBoundingClientRect().top;
    const gap = Math.max(28, Math.min(48, height * 0.045));
    const fallbackBottom = height * 0.57;
    bottomY = titleTop > 200 ? titleTop - gap : fallbackBottom;
    const desiredTreeH = Math.min(height * 0.46, Math.max(210, bottomY - Math.max(56, height * 0.12)));
    treeHeight = Math.max(170, Math.min(desiredTreeH, bottomY - 48));
    topY = bottomY - treeHeight;
    baseHalfW = Math.min(width * 0.37, treeHeight * 0.56, 230);

    snowflakes = createSnowflakeSet(width, height, true);

    const goldPalette = ['#fffbe0', '#fff4bf', '#f6d782', '#e8b454', '#ffefba'];
    const totalDust = width < 520 ? 1400 : 1800;
    dustParticles = Array.from({ length: totalDust }, (_, idx) => {
      const u = Math.min(1, Math.max(0, idx / totalDust + (Math.random() - 0.5) * 0.01));
      const base = getTreePoint(u);
      const isCore = Math.random() < 0.52;
      const spreadScale = (1 - u * 0.55) * (isCore ? 4.8 : 13.5);
      const ox = gaussianRandom() * spreadScale;
      const oy = gaussianRandom() * spreadScale * 0.85;
      return {
        u,
        baseX: base.x,
        baseY: base.y,
        x: base.x + ox,
        y: base.y + oy,
        ox,
        oy,
        vx: 0,
        vy: 0,
        r: isCore ? 0.65 + Math.random() * 1.15 : 0.7 + Math.random() * 1.55,
        color: goldPalette[Math.floor(Math.random() * goldPalette.length)],
        phase: Math.random() * Math.PI * 2,
        twinkleSpeed: 2.2 + Math.random() * 3.8,
        alphaBase: isCore ? 0.65 + Math.random() * 0.35 : 0.35 + Math.random() * 0.5,
      };
    });

    crossSparkles = Array.from({ length: 26 }, (_, i) => {
      const u = 0.04 + (i / 26) * 0.94 + (Math.random() - 0.5) * 0.03;
      const pt = getTreePoint(Math.min(0.99, Math.max(0.02, u)));
      return {
        u: Math.min(0.99, Math.max(0.02, u)),
        x: pt.x + (Math.random() - 0.5) * 28 * (1 - u * 0.45),
        y: pt.y + (Math.random() - 0.5) * 20 * (1 - u * 0.45),
        size: 5 + Math.random() * 6.5,
        phase: Math.random() * Math.PI * 2,
        speed: 1.8 + Math.random() * 2.5,
      };
    });
  }

  function renderOrb(scale, elapsedSec) {
    if (scale <= 0.01) return;
    const pulse = 1 + Math.sin(elapsedSec * 2.6) * 0.06;
    const orbR = Math.max(8, Math.min(width, height) * 0.0155) * scale * pulse;

    const halo = ctx.createRadialGradient(cx, topY, 0, cx, topY, orbR * 4.2);
    halo.addColorStop(0, 'rgba(255, 252, 230, 0.98)');
    halo.addColorStop(0.22, 'rgba(255, 234, 152, 0.72)');
    halo.addColorStop(0.55, 'rgba(246, 204, 102, 0.22)');
    halo.addColorStop(1, 'rgba(246, 204, 102, 0)');
    ctx.fillStyle = halo;
    ctx.beginPath();
    ctx.arc(cx, topY, orbR * 4.2, 0, Math.PI * 2);
    ctx.fill();

    // Soft bright creamy-gold spherical core
    ctx.fillStyle = '#fffce8';
    ctx.beginPath();
    ctx.arc(cx, topY, orbR * 0.95, 0, Math.PI * 2);
    ctx.fill();
  }

  function renderFrame(now) {
    const elapsed = prefersReduced ? 4000 : now - startTime;
    const elapsedSec = elapsed / 1000;
    const drawProgress = Math.min(1, elapsed / DRAW_DURATION_MS);

    let exitT = 0;
    if (dismissed) {
      exitT = Math.min(1, (now - dismissTime) / EXIT_DURATION_MS);
    }

    ctx.clearRect(0, 0, width, height);

    // Layer 1: Translucent geometric crystalline snowflakes
    for (const f of snowflakes) {
      if (!prefersReduced) {
        f.y += f.vy;
        f.x += f.vx;
        f.rot += f.vrot;
        if (f.y > height + f.r * 1.2) {
          f.y = -f.r * 1.2;
          f.x = Math.random() * width;
        }
      }
      drawGeometricSnowflake(ctx, f.x, f.y, f.r, f.rot, f.alpha * (1 - exitT));
    }

    // Layer 2: Soft glowing golden spiral core ribbon
    if (drawProgress > 0.005 && (!dismissed || exitT < 0.75)) {
      const steps = Math.max(40, Math.floor(240 * drawProgress));
      ctx.save();
      ctx.beginPath();
      for (let i = 0; i <= steps; i += 1) {
        const u = (i / steps) * drawProgress;
        const pt = getTreePoint(u);
        if (i === 0) ctx.moveTo(pt.x, pt.y);
        else ctx.lineTo(pt.x, pt.y);
      }
      ctx.strokeStyle = `rgba(255, 224, 130, ${0.28 * (1 - exitT)})`;
      ctx.lineWidth = 8.5;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.stroke();

      ctx.strokeStyle = `rgba(255, 248, 210, ${0.48 * (1 - exitT)})`;
      ctx.lineWidth = 2.1;
      ctx.stroke();
      ctx.restore();
    }

    // Layer 3: Fairy-dust stardust particles (bloom out from ribbon, disperse on tap)
    for (const p of dustParticles) {
      if (p.u > drawProgress) continue;
      const ageMs = (drawProgress - p.u) * DRAW_DURATION_MS;
      const bloom = prefersReduced ? 1 : Math.min(1, ageMs / 240);
      const twinkle = prefersReduced
        ? 0.85
        : 0.6 + 0.4 * Math.sin(elapsedSec * p.twinkleSpeed + p.phase);

      if (dismissed && !prefersReduced) {
        p.x += p.vx;
        p.y += p.vy;
        p.vy -= 0.04;
      } else {
        p.x = p.baseX + p.ox * bloom;
        p.y = p.baseY + p.oy * bloom;
      }

      const alpha = p.alphaBase * twinkle * (1 - exitT);
      if (alpha <= 0.02) continue;

      ctx.fillStyle = p.color;
      ctx.globalAlpha = Math.max(0, Math.min(1, alpha));
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;

    // Layer 4: Crisp 4-point golden cross-sparkles twinkling around the ribbon
    for (const s of crossSparkles) {
      if (s.u > drawProgress) continue;
      const wave = prefersReduced ? 0.8 : 0.25 + 0.75 * Math.pow(Math.max(0, Math.sin(elapsedSec * s.speed + s.phase)), 2);
      drawFourPointSparkle(
        ctx,
        s.x,
        s.y,
        s.size * (0.65 + wave * 0.45),
        wave * (1 - exitT),
        '#ffe982'
      );
    }

    // Leading incandescent comet tip while drawing upward
    if (!prefersReduced && !dismissed && drawProgress < 1) {
      const tip = getTreePoint(drawProgress);
      const glow = ctx.createRadialGradient(tip.x, tip.y, 0, tip.x, tip.y, 26);
      glow.addColorStop(0, 'rgba(255, 253, 232, 0.98)');
      glow.addColorStop(0.35, 'rgba(255, 230, 140, 0.65)');
      glow.addColorStop(1, 'rgba(255, 220, 110, 0)');
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(tip.x, tip.y, 26, 0, Math.PI * 2);
      ctx.fill();
      drawFourPointSparkle(ctx, tip.x, tip.y, 13, 1, '#fffce0');
    }

    // Layer 5: Blooming apex golden light orb
    const orbRaw = prefersReduced ? 1 : Math.min(1, Math.max(0, (elapsed - ORB_START_MS) / ORB_DURATION_MS));
    if (orbRaw > 0 && !dismissed) {
      renderOrb(easeOutCubic(orbRaw), elapsedSec);
    } else if (dismissed && exitT < 0.7) {
      ctx.save();
      ctx.globalAlpha = 1 - exitT / 0.7;
      renderOrb(1 + exitT * 0.85, elapsedSec);
      ctx.restore();
    }

    if (!readyShown && (prefersReduced || elapsed >= 2300)) {
      readyShown = true;
      subtitleEl?.classList.add('is-ready');
      enterBtn?.classList.add('is-ready');
    }

    if (!prefersReduced || dismissed) {
      if (!(dismissed && exitT >= 1)) {
        rafId = requestAnimationFrame(renderFrame);
      }
    }
  }

  function scheduleTextReveal() {
    if (prefersReduced) {
      for (const ch of charSpans) ch.classList.add('is-revealed');
      subtitleEl?.classList.add('is-ready');
      enterBtn?.classList.add('is-ready');
      readyShown = true;
      return;
    }

    // Overlap the upper half of the spiral draw (~0.92s to ~2.18s)
    const startDelay = 920;
    const spanWindow = 1220;
    shuffledChars.forEach((span, idx) => {
      const delay = startDelay + Math.round((idx / Math.max(1, shuffledChars.length - 1)) * spanWindow);
      timers.push(setTimeout(() => span.classList.add('is-revealed'), delay));
    });
  }

  function dismiss() {
    if (dismissed) return;
    dismissed = true;
    dismissTime = performance.now();

    for (const id of timers) clearTimeout(id);
    for (const ch of charSpans) ch.classList.add('is-revealed');

    // Launch gentle outward/upward stardust dispersal on tap
    if (!prefersReduced) {
      for (const p of dustParticles) {
        const dx = p.x - cx;
        const dy = p.y - (topY + treeHeight * 0.45);
        const dist = Math.max(20, Math.hypot(dx, dy));
        const speed = 1.6 + Math.random() * 4.5;
        p.vx = (dx / dist) * speed + (Math.random() - 0.5) * 1.4;
        p.vy = (dy / dist) * speed - 0.8 + (Math.random() - 0.5) * 1.2;
      }
      if (rafId === null) {
        rafId = requestAnimationFrame(renderFrame);
      }
    }

    overlay.classList.add('is-exiting');
    if (appShell) {
      appShell.removeAttribute('inert');
      appShell.classList.remove('app-pre-enter');
      appShell.classList.add('app-entered');
    }

    setTimeout(() => {
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      window.removeEventListener('resize', handleResize);
      overlay.hidden = true;
      onEntered?.();
    }, EXIT_DURATION_MS + 20);
  }

  function handleResize() {
    buildScene();
    if (prefersReduced && !dismissed) {
      renderFrame(performance.now());
    }
  }

  buildScene();
  if (document.fonts?.ready) {
    document.fonts.ready.then(() => {
      if (!dismissed) {
        buildScene();
        if (prefersReduced) {
          renderFrame(performance.now());
        }
      }
    });
  }
  scheduleTextReveal();
  window.addEventListener('resize', handleResize, { passive: true });
  rafId = requestAnimationFrame(renderFrame);

  overlay.addEventListener('click', dismiss);
  overlay.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      dismiss();
    }
  });
}

export function burstConfetti(canvas) {
  if (!canvas) return;
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const width = window.innerWidth;
  const height = window.innerHeight;
  canvas.width = Math.floor(width * dpr);
  canvas.height = Math.floor(height * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  const colors = ['#f7e3b0', '#fff5cc', '#e5b557', '#c9332e', '#ff7b78', '#fffdf8'];
  const originX = width * 0.5;
  const originY = Math.min(height * 0.42, 340);

  const pieces = Array.from({ length: 84 }, () => {
    const angle = -Math.PI / 2 + (Math.random() - 0.5) * 1.9;
    const speed = 5 + Math.random() * 9.5;
    return {
      x: originX,
      y: originY,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed - 2.5,
      w: 6 + Math.random() * 6,
      h: 4 + Math.random() * 5,
      rot: Math.random() * Math.PI * 2,
      vrot: (Math.random() - 0.5) * 0.25,
      color: colors[Math.floor(Math.random() * colors.length)],
      life: 1,
    };
  });

  const startTime = performance.now();
  const duration = 2200;

  function step(now) {
    const elapsed = now - startTime;
    ctx.clearRect(0, 0, width, height);
    let alive = false;
    for (const p of pieces) {
      p.x += p.vx;
      p.y += p.vy;
      p.vy += 0.24;
      p.vx *= 0.985;
      p.rot += p.vrot;
      p.life = Math.max(0, 1 - elapsed / duration);
      if (p.life > 0 && p.y < height + 30) {
        alive = true;
        ctx.save();
        ctx.globalAlpha = p.life;
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rot);
        ctx.fillStyle = p.color;
        ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
        ctx.restore();
      }
    }
    if (alive && elapsed < duration) {
      requestAnimationFrame(step);
    } else {
      ctx.clearRect(0, 0, width, height);
    }
  }

  requestAnimationFrame(step);
}
