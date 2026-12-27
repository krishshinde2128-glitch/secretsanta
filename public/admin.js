import {
  apiFetch,
  closeDialog,
  formatTimestamp,
  initDialog,
  initSnowfall,
  showToast,
  triggerShake,
} from './ui-helpers.js';

const snowCanvas = document.getElementById('snow-canvas');
const snowToggle = document.getElementById('snow-toggle');
const toastContainer = document.getElementById('toast-container');

const refreshBtn = document.getElementById('admin-refresh-btn');
const logoutBtn = document.getElementById('admin-logout-btn');

const loginView = document.getElementById('login-view');
const dashboardView = document.getElementById('dashboard-view');

const loginForm = document.getElementById('admin-login-form');
const passwordInput = document.getElementById('admin-password-input');
const pwToggle = document.getElementById('admin-pw-toggle');
const loginError = document.getElementById('login-error');
const loginSubmitBtn = document.getElementById('login-submit-btn');

const statTotal = document.getElementById('stat-total');
const statReady = document.getElementById('stat-ready');
const statPins = document.getElementById('stat-pins');
const statRevealed = document.getElementById('stat-revealed');
const statPending = document.getElementById('stat-pending');
const statRound = document.getElementById('stat-round');
const statRandomizedAt = document.getElementById('stat-randomized-at');
const storageBanner = document.getElementById('storage-banner');

const namesForm = document.getElementById('names-form');
const namesTextarea = document.getElementById('names-textarea');
const namesCountHint = document.getElementById('names-count-hint');
const splitCommasBtn = document.getElementById('split-commas-btn');
const namesSaveFeedback = document.getElementById('names-save-feedback');
const saveNamesBtn = document.getElementById('save-names-btn');

const openRandomizeBtn = document.getElementById('open-randomize-btn');
const randomizeDialog = document.getElementById('randomize-dialog');
const randomizeConfirmForm = document.getElementById('randomize-confirm-form');
const resetPinsCheckbox = document.getElementById('reset-pins-checkbox');
const confirmRandomizeBtn = document.getElementById('confirm-randomize-btn');

const resetPinDialog = document.getElementById('reset-pin-dialog');
const resetPinDialogDesc = document.getElementById('reset-pin-dialog-desc');
const resetPinConfirmForm = document.getElementById('reset-pin-confirm-form');
const confirmResetPinBtn = document.getElementById('confirm-reset-pin-btn');

const reshuffleDialog = document.getElementById('reshuffle-dialog');
const reshuffleDialogDesc = document.getElementById('reshuffle-dialog-desc');
const reshuffleConfirmForm = document.getElementById('reshuffle-confirm-form');
const confirmReshuffleBtn = document.getElementById('confirm-reshuffle-btn');

const tableEmpty = document.getElementById('table-empty');
const statusTableWrap = document.getElementById('status-table-wrap');
const statusTbody = document.getElementById('status-tbody');

initSnowfall(snowCanvas, snowToggle);
initDialog(randomizeDialog);
initDialog(resetPinDialog);
initDialog(reshuffleDialog);

document.querySelectorAll('[data-close-dialog]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const targetId = btn.getAttribute('data-close-dialog');
    const dialog = document.getElementById(targetId);
    if (dialog) closeDialog(dialog);
  });
});

let pendingResetTarget = null;
let pendingNamesText = '';
let textareaDirty = false;

function setFeedback(el, message, type = 'error') {
  if (!message) {
    el.hidden = true;
    el.textContent = '';
    return;
  }
  el.className = `callout callout-${type}`;
  el.textContent = message;
  el.hidden = false;
}

function updateTextareaMeta() {
  const raw = namesTextarea.value;
  const lines = raw.split(/\r?\n/);
  const unique = new Set();
  for (const line of lines) {
    const clean = line.replace(/\s+/g, ' ').trim();
    if (clean) unique.add(clean.toLowerCase());
  }
  namesCountHint.textContent = `${unique.size} unique ${unique.size === 1 ? 'name' : 'names'}`;

  const nonEmptyLines = lines.map((l) => l.trim()).filter(Boolean);
  const looksCommaSeparated = nonEmptyLines.length === 1 && nonEmptyLines[0].includes(',');
  splitCommasBtn.hidden = !looksCommaSeparated;
}

function renderDashboard(status) {
  loginView.hidden = true;
  dashboardView.hidden = false;
  refreshBtn.hidden = false;
  logoutBtn.hidden = false;

  statTotal.textContent = String(status.stats.total);
  statReady.textContent = status.ready ? 'Draw ready!' : 'Add 2+ to start';
  statPins.textContent = String(status.stats.pinsSet);
  statRevealed.textContent = String(status.stats.revealed);
  statPending.textContent = `${status.stats.pending} waiting`;
  statRound.textContent = `#${status.roundId}`;
  statRandomizedAt.textContent = status.randomizedAt
    ? formatTimestamp(status.randomizedAt)
    : 'Not shuffled yet';

  if (storageBanner) {
    if (status.storageMode === 'ephemeral') {
      storageBanner.className = 'callout callout-warn';
      storageBanner.textContent =
        'Temporary storage mode on Vercel: Connect a free Upstash Redis database in Vercel → Storage and redeploy so family names, PINs, and matches stay saved permanently across all phones.';
      storageBanner.hidden = false;
    } else if (status.storageMode === 'blob') {
      storageBanner.className = 'callout callout-success';
      storageBanner.textContent =
        '☁️ Cloud Storage Connected (Vercel Blob Private Store) — all family phones share this live database.';
      storageBanner.hidden = false;
    } else if (status.storageMode === 'redis') {
      storageBanner.className = 'callout callout-success';
      storageBanner.textContent =
        '☁️ Cloud Storage Connected (Upstash Redis) — all family phones share this live database.';
      storageBanner.hidden = false;
    } else {
      storageBanner.textContent = '';
      storageBanner.hidden = true;
    }
  }

  openRandomizeBtn.disabled = status.stats.total < 2;

  if (!textareaDirty) {
    namesTextarea.value = status.participants.map((p) => p.name).join('\n');
    updateTextareaMeta();
  }

  statusTbody.replaceChildren();
  if (status.participants.length === 0) {
    tableEmpty.hidden = false;
    statusTableWrap.hidden = true;
    return;
  }
  tableEmpty.hidden = true;
  statusTableWrap.hidden = false;

  const fragment = document.createDocumentFragment();
  for (const p of status.participants) {
    const tr = document.createElement('tr');

    const th = document.createElement('th');
    th.scope = 'row';
    th.textContent = p.name;

    // PIN Status Cell
    const tdPin = document.createElement('td');
    const pinWrap = document.createElement('div');
    pinWrap.className = 'cell-status-wrap';
    const pinPill = document.createElement('span');
    if (p.isLockedOut) {
      pinPill.className = 'status-pill pill-danger';
      pinPill.textContent = '⚠ Locked (cooldown)';
    } else if (p.hasPin) {
      pinPill.className = 'status-pill pill-success';
      pinPill.textContent = '🔒 PIN set';
    } else {
      pinPill.className = 'status-pill pill-muted';
      pinPill.textContent = '○ Not set';
    }
    pinWrap.appendChild(pinPill);
    if (p.pinSetAt) {
      const t = document.createElement('span');
      t.className = 'cell-time';
      t.textContent = formatTimestamp(p.pinSetAt);
      pinWrap.appendChild(t);
    }
    tdPin.appendChild(pinWrap);

    // Seen Person Cell
    const tdSeen = document.createElement('td');
    const seenWrap = document.createElement('div');
    seenWrap.className = 'cell-status-wrap';
    const seenPill = document.createElement('span');
    if (p.revealed) {
      seenPill.className = 'status-pill pill-success';
      seenPill.textContent = '✅ Seen';
    } else {
      seenPill.className = 'status-pill pill-warn';
      seenPill.textContent = '⏳ Not yet';
    }
    seenWrap.appendChild(seenPill);
    if (p.revealedAt) {
      const t = document.createElement('span');
      t.className = 'cell-time';
      t.textContent = formatTimestamp(p.revealedAt);
      seenWrap.appendChild(t);
    }
    tdSeen.appendChild(seenWrap);

    // Action Cell
    const tdAction = document.createElement('td');
    const resetBtn = document.createElement('button');
    resetBtn.type = 'button';
    resetBtn.className = 'btn-danger btn-sm';
    resetBtn.textContent = 'Reset PIN';
    resetBtn.disabled = !p.hasPin && !p.isLockedOut;
    resetBtn.setAttribute('aria-label', `Reset PIN for ${p.name}`);
    resetBtn.addEventListener('click', () => openResetPinDialog(p));
    tdAction.appendChild(resetBtn);

    tr.append(th, tdPin, tdSeen, tdAction);
    fragment.appendChild(tr);
  }
  statusTbody.appendChild(fragment);
}

function showLoginView() {
  dashboardView.hidden = true;
  refreshBtn.hidden = true;
  logoutBtn.hidden = true;
  loginView.hidden = false;
  passwordInput.focus();
}

function openResetPinDialog(participant) {
  pendingResetTarget = participant;
  resetPinDialogDesc.textContent = `Clear ${participant.name}'s 4-digit PIN (and any cooldown lock)? They can pick a new PIN right away, and their Secret Santa match stays the exact same.`;
  resetPinDialog.showModal();
}

async function fetchStatus() {
  const res = await apiFetch('/api/admin/status');
  if (!res.ok) {
    if (res.status === 401) {
      showLoginView();
      return false;
    }
    showToast(toastContainer, res.data?.error || 'Could not load dashboard.', 'error');
    return false;
  }
  renderDashboard(res.data);
  return true;
}

async function saveParticipants(namesText, forceReshuffle = false) {
  setFeedback(namesSaveFeedback, '');
  saveNamesBtn.disabled = true;
  const origText = saveNamesBtn.textContent;
  saveNamesBtn.textContent = 'Saving…';

  try {
    const res = await apiFetch('/api/admin/participants', {
      method: 'POST',
      body: { namesText, forceReshuffle },
    });

    if (res.status === 401) {
      showLoginView();
      return;
    }

    if (res.status === 409 && res.data?.conflict) {
      pendingNamesText = namesText;
      reshuffleDialogDesc.textContent = res.data.error;
      reshuffleDialog.showModal();
      return;
    }

    if (!res.ok) {
      setFeedback(namesSaveFeedback, res.data?.error || 'Could not save names.', 'error');
      return;
    }

    textareaDirty = false;
    renderDashboard(res.data.status);
    const dupNote =
      res.data.duplicatesRemoved > 0
        ? ` (${res.data.duplicatesRemoved} duplicate${res.data.duplicatesRemoved === 1 ? '' : 's'} removed)`
        : '';
    const shuffleNote = res.data.reshuffled
      ? ' Pairings randomized!'
      : ' Existing pairings preserved.';
    const message = `Saved ${res.data.count} names${dupNote}.${shuffleNote}`;
    setFeedback(namesSaveFeedback, message, 'success');
    showToast(toastContainer, message, 'success');
  } catch {
    setFeedback(namesSaveFeedback, 'Connection error. Please try again.', 'error');
  } finally {
    saveNamesBtn.disabled = false;
    saveNamesBtn.textContent = origText;
  }
}

// Event Listeners
pwToggle.addEventListener('click', () => {
  const show = passwordInput.type === 'password';
  passwordInput.type = show ? 'text' : 'password';
  pwToggle.setAttribute('aria-pressed', String(show));
  pwToggle.textContent = show ? 'Hide' : 'Show';
  passwordInput.focus();
});

loginForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  setFeedback(loginError, '');
  const password = passwordInput.value;
  if (!password) {
    setFeedback(loginError, 'Please enter the organizer password.', 'error');
    passwordInput.focus();
    return;
  }

  loginSubmitBtn.disabled = true;
  loginSubmitBtn.textContent = 'Checking…';
  try {
    const res = await apiFetch('/api/admin/login', {
      method: 'POST',
      body: { password },
    });
    if (!res.ok) {
      setFeedback(loginError, res.data?.error || 'Incorrect password.', 'error');
      triggerShake(loginView);
      passwordInput.select();
      return;
    }
    passwordInput.value = '';
    textareaDirty = false;
    await fetchStatus();
    showToast(toastContainer, 'Welcome to the Organizer Dashboard!', 'success');
  } catch {
    setFeedback(loginError, 'Connection error. Please try again.', 'error');
  } finally {
    loginSubmitBtn.disabled = false;
    loginSubmitBtn.textContent = 'Enter Organizer Dashboard';
  }
});

logoutBtn.addEventListener('click', async () => {
  try {
    await apiFetch('/api/admin/logout', { method: 'POST' });
  } catch {
    // Ignore
  }
  showLoginView();
  showToast(toastContainer, 'Logged out of Organizer Dashboard.', 'info');
});

refreshBtn.addEventListener('click', async () => {
  textareaDirty = false;
  const ok = await fetchStatus();
  if (ok) showToast(toastContainer, 'Progress refreshed!', 'info');
});

namesTextarea.addEventListener('input', () => {
  textareaDirty = true;
  setFeedback(namesSaveFeedback, '');
  updateTextareaMeta();
});

splitCommasBtn.addEventListener('click', () => {
  namesTextarea.value = namesTextarea.value
    .split(',')
    .map((s) => s.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .join('\n');
  textareaDirty = true;
  updateTextareaMeta();
  namesTextarea.focus();
});

namesForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  await saveParticipants(namesTextarea.value, false);
});

reshuffleConfirmForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  confirmReshuffleBtn.disabled = true;
  await closeDialog(reshuffleDialog);
  await saveParticipants(pendingNamesText, true);
  confirmReshuffleBtn.disabled = false;
});

openRandomizeBtn.addEventListener('click', () => {
  resetPinsCheckbox.checked = false;
  randomizeDialog.showModal();
});

randomizeConfirmForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const resetPins = resetPinsCheckbox.checked;
  confirmRandomizeBtn.disabled = true;
  try {
    const res = await apiFetch('/api/admin/randomize', {
      method: 'POST',
      body: { resetPins },
    });
    await closeDialog(randomizeDialog);
    if (!res.ok) {
      if (res.status === 401) {
        showLoginView();
        return;
      }
      showToast(toastContainer, res.data?.error || 'Could not randomize.', 'error');
      return;
    }
    renderDashboard(res.data.status);
    showToast(
      toastContainer,
      resetPins
        ? `Round #${res.data.roundId} randomized and all PINs reset!`
        : `Round #${res.data.roundId} randomized! All matches are brand new.`,
      'success'
    );
  } catch {
    showToast(toastContainer, 'Connection error. Please try again.', 'error');
  } finally {
    confirmRandomizeBtn.disabled = false;
  }
});

resetPinConfirmForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!pendingResetTarget) return;
  const target = pendingResetTarget;
  confirmResetPinBtn.disabled = true;
  try {
    const res = await apiFetch(`/api/admin/participants/${target.id}/reset-pin`, {
      method: 'POST',
    });
    await closeDialog(resetPinDialog);
    if (!res.ok) {
      if (res.status === 401) {
        showLoginView();
        return;
      }
      showToast(toastContainer, res.data?.error || 'Could not reset PIN.', 'error');
      return;
    }
    renderDashboard(res.data.status);
    showToast(toastContainer, `PIN reset for ${res.data.name}. They can choose a new PIN now!`, 'success');
  } catch {
    showToast(toastContainer, 'Connection error. Please try again.', 'error');
  } finally {
    confirmResetPinBtn.disabled = false;
    pendingResetTarget = null;
  }
});

fetchStatus();
