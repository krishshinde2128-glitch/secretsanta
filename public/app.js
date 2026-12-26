import {
  apiFetch,
  bindPinWidget,
  burstConfetti,
  closeDialog,
  initDialog,
  initIntroSplash,
  initSnowfall,
  showToast,
  triggerShake,
} from './ui-helpers.js';

const DEVICE_MEMORY_KEY = 'ss_device_last_member';

const introSplash = document.getElementById('intro-splash');
const splashCanvas = document.getElementById('splash-canvas');
const splashTitle = document.getElementById('splash-title');
const splashSubtitle = document.getElementById('splash-subtitle');
const enterSiteBtn = document.getElementById('enter-site-btn');
const appShell = document.getElementById('app-shell');
const heroTitle = document.getElementById('hero-title');

const snowCanvas = document.getElementById('snow-canvas');
const confettiCanvas = document.getElementById('confetti-canvas');
const snowToggle = document.getElementById('snow-toggle');
const toastContainer = document.getElementById('toast-container');

const homeView = document.getElementById('home-view');
const revealView = document.getElementById('reveal-view');

const roundMeta = document.getElementById('round-meta');
const searchForm = document.getElementById('search-form');
const nameSearch = document.getElementById('name-search');
const namesGrid = document.getElementById('names-grid');
const namesStatus = document.getElementById('names-status');
const namesEmpty = document.getElementById('names-empty');
const emptyTitle = document.getElementById('empty-title');
const emptyText = document.getElementById('empty-text');

const sessionAvatar = document.getElementById('session-avatar');
const sessionUserName = document.getElementById('session-user-name');
const logoutBtn = document.getElementById('logout-btn');
const revealLogoutBtn = document.getElementById('reveal-logout-btn');

const giftClosedPanel = document.getElementById('gift-closed-panel');
const giftHeading = document.getElementById('gift-heading');
const giftSubtitle = document.getElementById('gift-subtitle');
const unwrapBtn = document.getElementById('unwrap-btn');
const unwrapCtaBtn = document.getElementById('unwrap-cta-btn');
const revealError = document.getElementById('reveal-error');

const giftRevealedPanel = document.getElementById('gift-revealed-panel');
const matchNameEl = document.getElementById('match-name');
const hideNameBtn = document.getElementById('hide-name-btn');

const pinDialog = document.getElementById('pin-dialog');
const pinDialogTitle = document.getElementById('pin-dialog-title');
const pinDialogClose = document.getElementById('pin-dialog-close');
const pinDeviceNotice = document.getElementById('pin-device-notice');
const pinForm = document.getElementById('pin-form');
const pinDialogDesc = document.getElementById('pin-dialog-desc');
const pinInputLabel = document.getElementById('pin-input-label');
const pinWidgetEl = document.getElementById('pin-widget');
const pinInput = document.getElementById('pin-input');
const pinSlots = document.getElementById('pin-slots');
const pinToggleBtn = document.getElementById('pin-toggle-btn');
const pinHelp = document.getElementById('pin-help');
const confirmPinGroup = document.getElementById('confirm-pin-group');
const confirmPinWidgetEl = document.getElementById('confirm-pin-widget');
const confirmPinInput = document.getElementById('confirm-pin-input');
const confirmPinSlots = document.getElementById('confirm-pin-slots');
const confirmPinToggleBtn = document.getElementById('confirm-pin-toggle-btn');
const pinError = document.getElementById('pin-error');
const forgotPinNote = document.getElementById('forgot-pin-note');
const pinCancelBtn = document.getElementById('pin-cancel-btn');
const pinSubmitBtn = document.getElementById('pin-submit-btn');

let splashDismissed = false;
initIntroSplash({
  overlay: introSplash,
  canvas: splashCanvas,
  titleEl: splashTitle,
  subtitleEl: splashSubtitle,
  enterBtn: enterSiteBtn,
  appShell,
  onEntered: () => {
    splashDismissed = true;
    if (currentUser && !revealView.hidden) {
      sessionUserName.focus();
    } else {
      heroTitle?.focus();
    }
  },
});

initSnowfall(snowCanvas, snowToggle);
initDialog(pinDialog);

const pinWidget = bindPinWidget(pinWidgetEl, pinInput, pinSlots, pinToggleBtn);
const confirmPinWidget = bindPinWidget(
  confirmPinWidgetEl,
  confirmPinInput,
  confirmPinSlots,
  confirmPinToggleBtn
);

let publicState = {
  roundId: 1,
  ready: false,
  participants: [],
};
let selectedParticipant = null;
let currentMode = 'setup'; // 'setup' | 'unlock'
let currentUser = null;
let cachedMatchName = null;
let isUnwrapping = false;

function readDeviceMemory() {
  try {
    const raw = localStorage.getItem(DEVICE_MEMORY_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function writeDeviceMemory(roundId, participantId, participantName) {
  try {
    localStorage.setItem(
      DEVICE_MEMORY_KEY,
      JSON.stringify({ roundId, participantId, participantName })
    );
  } catch {
    // Ignore storage errors (private browsing, etc.)
  }
}

function clearPinError() {
  pinError.textContent = '';
  pinError.hidden = true;
  pinInput.removeAttribute('aria-invalid');
  confirmPinInput.removeAttribute('aria-invalid');
}

function showPinError(message) {
  pinError.textContent = message;
  pinError.hidden = false;
  pinInput.setAttribute('aria-invalid', 'true');
  triggerShake(pinDialog);
}

function getInitial(name) {
  const trimmed = String(name || '').trim();
  return trimmed ? trimmed[0].toUpperCase() : '🎁';
}

function renderParticipants() {
  const query = nameSearch.value.trim().toLowerCase();
  namesGrid.replaceChildren();

  if (!publicState.ready || publicState.participants.length < 2) {
    roundMeta.textContent =
      publicState.participants.length === 1
        ? '1 member added — waiting for at least 1 more.'
        : 'Draw is being prepared by the organizer.';
    namesEmpty.hidden = false;
    emptyTitle.textContent = 'Waiting for the Organizer';
    emptyText.textContent =
      'At least 2 family members need to be added before you can claim your name. Check back soon!';
    namesStatus.textContent = 'Waiting for organizer to add at least 2 family members.';
    return;
  }

  const total = publicState.participants.length;
  roundMeta.textContent = `${total} family members • Round #${publicState.roundId}`;

  const filtered = query
    ? publicState.participants.filter((p) => p.name.toLowerCase().includes(query))
    : publicState.participants;

  if (filtered.length === 0) {
    namesEmpty.hidden = false;
    emptyTitle.textContent = 'No Matching Name';
    emptyText.textContent = `No family member matched "${nameSearch.value.trim()}". Try clearing the search box.`;
    namesStatus.textContent = 'No matching names found.';
    return;
  }

  namesEmpty.hidden = true;
  const fragment = document.createDocumentFragment();
  for (const person of filtered) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'name-card';
    btn.setAttribute('data-has-pin', person.hasPin ? 'true' : 'false');

    const avatar = document.createElement('span');
    avatar.className = 'avatar-circle';
    avatar.setAttribute('aria-hidden', 'true');
    avatar.textContent = getInitial(person.name);

    const textWrap = document.createElement('span');
    textWrap.className = 'name-card-text';

    const nameEl = document.createElement('span');
    nameEl.className = 'name-card-name';
    nameEl.textContent = person.name;

    const badgeEl = document.createElement('span');
    badgeEl.className = 'name-card-badge';
    badgeEl.textContent = person.hasPin ? '🔒 PIN set • Tap to unlock' : '✨ Tap to join';

    textWrap.append(nameEl, badgeEl);
    btn.append(avatar, textWrap);
    btn.addEventListener('click', () => openPinDialog(person));
    fragment.appendChild(btn);
  }

  namesGrid.appendChild(fragment);
  namesStatus.textContent = `${filtered.length} family ${filtered.length === 1 ? 'member' : 'members'} shown.`;
}

function openPinDialog(person) {
  selectedParticipant = person;
  currentMode = person.hasPin ? 'unlock' : 'setup';
  clearPinError();
  pinWidget.reset();
  confirmPinWidget.reset();

  const memory = readDeviceMemory();
  if (
    memory &&
    memory.roundId === publicState.roundId &&
    memory.participantId &&
    memory.participantId !== person.id &&
    currentMode === 'setup'
  ) {
    pinDeviceNotice.textContent = `Heads up: This phone already opened "${memory.participantName}" for this round. Please make sure you are really ${person.name}!`;
    pinDeviceNotice.hidden = false;
  } else {
    pinDeviceNotice.textContent = '';
    pinDeviceNotice.hidden = true;
  }

  if (currentMode === 'setup') {
    pinDialogTitle.textContent = `Joining as ${person.name}`;
    pinDialogDesc.textContent =
      'Please make sure this is your own name! Set a secret 4-digit PIN so nobody else can check your Secret Santa match.';
    pinInputLabel.textContent = 'Create 4-digit PIN';
    pinHelp.textContent = 'Choose 4 numbers only you will know.';
    pinInput.autocomplete = 'new-password';
    pinInput.enterKeyhint = 'next';
    confirmPinGroup.hidden = false;
    confirmPinInput.required = true;
    forgotPinNote.hidden = true;
    pinSubmitBtn.textContent = 'Save PIN & Continue';
  } else {
    pinDialogTitle.textContent = `Welcome back, ${person.name}`;
    pinDialogDesc.textContent = 'Enter your 4-digit PIN to privately view your Secret Santa match.';
    pinInputLabel.textContent = 'Your 4-digit PIN';
    pinHelp.textContent = 'Enter the 4-digit PIN you created earlier.';
    pinInput.autocomplete = 'current-password';
    pinInput.enterKeyhint = 'done';
    confirmPinGroup.hidden = true;
    confirmPinInput.required = false;
    forgotPinNote.hidden = false;
    pinSubmitBtn.textContent = 'Unlock My Match';
  }

  pinDialog.showModal();
  pinInput.focus();
}

function showHomeView() {
  currentUser = null;
  cachedMatchName = null;
  isUnwrapping = false;
  unwrapBtn.classList.remove('is-unwrapping');
  revealView.hidden = true;
  homeView.hidden = false;
  renderParticipants();
}

function showGiftClosedState(returning = false) {
  giftRevealedPanel.hidden = true;
  giftClosedPanel.hidden = false;
  unwrapBtn.classList.remove('is-unwrapping');
  unwrapBtn.disabled = false;
  unwrapCtaBtn.disabled = false;
  revealError.hidden = true;
  revealError.textContent = '';

  if (returning) {
    giftHeading.textContent = 'Your Match Is Safely Hidden';
    giftSubtitle.textContent =
      'Tap the gift box anytime you want to peek at your Secret Santa person again.';
    unwrapCtaBtn.textContent = 'Tap to Peek at Your Match Again';
  } else {
    giftHeading.textContent = 'Your Secret Match Is Inside!';
    giftSubtitle.textContent =
      'Make sure nobody is looking over your shoulder, then tap the gift box to unwrap your Secret Santa person.';
    unwrapCtaBtn.textContent = 'Tap to Unwrap Your Secret Santa';
  }
}

function showRevealView(user) {
  currentUser = user;
  cachedMatchName = null;
  sessionAvatar.textContent = getInitial(user.name);
  sessionUserName.textContent = user.name;
  homeView.hidden = true;
  revealView.hidden = false;
  showGiftClosedState(Boolean(user.revealed));
  if (splashDismissed) {
    sessionUserName.focus();
  }
}

function showMatchPanel(receiverName) {
  matchNameEl.textContent = receiverName;
  giftClosedPanel.hidden = true;
  giftRevealedPanel.hidden = false;
  matchNameEl.focus();
}

async function handleUnwrap() {
  if (isUnwrapping) return;
  isUnwrapping = true;
  unwrapBtn.disabled = true;
  unwrapCtaBtn.disabled = true;
  revealError.hidden = true;
  revealError.textContent = '';

  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (!reducedMotion) {
    unwrapBtn.classList.add('is-unwrapping');
  }

  const minDelay = reducedMotion
    ? Promise.resolve()
    : new Promise((resolve) => setTimeout(resolve, 640));

  try {
    let revealPromise;
    if (cachedMatchName) {
      revealPromise = Promise.resolve({
        ok: true,
        status: 200,
        data: { receiverName: cachedMatchName },
      });
    } else {
      revealPromise = apiFetch('/api/me/reveal', { method: 'POST' });
    }

    const [res] = await Promise.all([revealPromise, minDelay]);
    if (!res.ok) {
      unwrapBtn.classList.remove('is-unwrapping');
      if (res.status === 401) {
        showToast(toastContainer, res.data?.error || 'Session expired. Please unlock again.', 'error');
        await loadInitialData();
        return;
      }
      revealError.textContent = res.data?.error || 'Could not reveal your match. Please try again.';
      revealError.hidden = false;
      unwrapBtn.disabled = false;
      unwrapCtaBtn.disabled = false;
      return;
    }

    cachedMatchName = res.data.receiverName;
    if (currentUser) {
      currentUser.revealed = true;
    }
    showMatchPanel(cachedMatchName);
    burstConfetti(confettiCanvas);
  } catch {
    unwrapBtn.classList.remove('is-unwrapping');
    revealError.textContent = 'Connection error. Please check your Wi-Fi and try again.';
    revealError.hidden = false;
    unwrapBtn.disabled = false;
    unwrapCtaBtn.disabled = false;
  } finally {
    isUnwrapping = false;
  }
}

async function handleLogout() {
  try {
    await apiFetch('/api/me/logout', { method: 'POST' });
  } catch {
    // Proceed to clear local view regardless
  }
  showToast(toastContainer, 'Locked safely. Pass the phone or close this tab!', 'info');
  await loadParticipants();
  showHomeView();
}

async function loadParticipants() {
  const res = await apiFetch('/api/participants');
  if (res.ok && res.data) {
    publicState = res.data;
  }
  renderParticipants();
}

async function loadInitialData() {
  try {
    const [listRes, meRes] = await Promise.all([
      apiFetch('/api/participants'),
      apiFetch('/api/me'),
    ]);
    if (listRes.ok && listRes.data) {
      publicState = listRes.data;
    }
    if (meRes.ok && meRes.data?.authenticated && meRes.data.participant) {
      showRevealView(meRes.data.participant);
    } else {
      showHomeView();
    }
  } catch {
    namesEmpty.hidden = false;
    emptyTitle.textContent = 'Could Not Connect';
    emptyText.textContent = 'Please refresh the page or check that the Secret Santa server is running.';
    roundMeta.textContent = 'Offline';
  }
}

// Event Listeners
searchForm.addEventListener('submit', (e) => e.preventDefault());
nameSearch.addEventListener('input', () => renderParticipants());

pinDialogClose.addEventListener('click', () => closeDialog(pinDialog));
pinCancelBtn.addEventListener('click', () => closeDialog(pinDialog));

pinForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!selectedParticipant) return;
  clearPinError();

  const pin = pinInput.value.trim();
  if (!/^\d{4}$/.test(pin)) {
    pinInput.setCustomValidity('Please enter exactly 4 digits.');
    showPinError('Please enter exactly 4 digits.');
    pinInput.focus();
    return;
  }

  if (currentMode === 'setup') {
    const confirmPin = confirmPinInput.value.trim();
    if (!/^\d{4}$/.test(confirmPin)) {
      confirmPinInput.setCustomValidity('Please confirm your 4-digit PIN.');
      showPinError('Please re-enter your 4-digit PIN in the confirmation box.');
      confirmPinInput.setAttribute('aria-invalid', 'true');
      confirmPinInput.focus();
      return;
    }
    if (pin !== confirmPin) {
      showPinError('Those two PINs do not match. Please try again.');
      confirmPinInput.setAttribute('aria-invalid', 'true');
      confirmPinInput.focus();
      return;
    }
  }

  pinSubmitBtn.disabled = true;
  const origLabel = pinSubmitBtn.textContent;
  pinSubmitBtn.textContent = currentMode === 'setup' ? 'Saving…' : 'Checking…';

  try {
    const endpoint =
      currentMode === 'setup'
        ? `/api/participants/${selectedParticipant.id}/setup-pin`
        : `/api/participants/${selectedParticipant.id}/unlock`;
    const payload =
      currentMode === 'setup'
        ? { pin, confirmPin: confirmPinInput.value.trim() }
        : { pin };

    const res = await apiFetch(endpoint, { method: 'POST', body: payload });
    if (!res.ok) {
      showPinError(res.data?.error || 'Could not verify PIN. Please try again.');
      if (res.status === 409) {
        await loadParticipants();
      }
      return;
    }

    const roundId = res.data.roundId || publicState.roundId;
    writeDeviceMemory(roundId, res.data.participant.id, res.data.participant.name);
    await closeDialog(pinDialog);
    showRevealView(res.data.participant);
    if (currentMode === 'setup') {
      showToast(toastContainer, `PIN saved! Welcome, ${res.data.participant.name}!`, 'success');
    }
  } catch {
    showPinError('Connection error. Please try again.');
  } finally {
    pinSubmitBtn.disabled = false;
    pinSubmitBtn.textContent = origLabel;
  }
});

unwrapBtn.addEventListener('click', handleUnwrap);
unwrapCtaBtn.addEventListener('click', handleUnwrap);
hideNameBtn.addEventListener('click', () => showGiftClosedState(true));
logoutBtn.addEventListener('click', handleLogout);
revealLogoutBtn.addEventListener('click', handleLogout);

loadInitialData();
