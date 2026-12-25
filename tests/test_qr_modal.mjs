// tests/test_qr_modal.mjs - QR login modal state machine (status 5 verification, fallback exchange)
import test from 'node:test';
import assert from 'node:assert/strict';
import { setupMockEnvironment, MockElement } from './mock_dom.mjs';

const env = setupMockEnvironment();
// Prevent app.js from bootstrapping the full app; we only need the VKVideoApp class
env.doc.readyState = 'loading';
localStorage.clear();

await import('../src/js/api.js');
await import('../src/js/app.js');
const VKVideoApp = globalThis.window.VKVideoApp;

const QR_IDS = [
  'qr-modal', 'qr-canvas-container', 'qr-status', 'qr-auth-code', 'btn-refresh-qr',
  'qr-verification', 'qr-verification-code', 'qr-verification-error',
  'btn-qr-verify', 'btn-qr-backspace', 'btn-close-qr'
];

function buildQrDom() {
  const els = {};
  for (const id of QR_IDS) els[id] = env.doc.getElementById(id);
  els['qr-modal'].style.display = 'none';
  els['qr-verification'].style.display = 'none';
  els['qr-verification-error'].textContent = '';
  els['qr-verification-code'].textContent = '';
  els['qr-status'].textContent = '';
  els['qr-auth-code'].textContent = '';
  const verification = els['qr-verification'];
  verification.children = [];
  const digitBtns = [];
  for (const digit of '0123456789') {
    const btn = new MockElement('button', '', 'player-btn focusable qr-keypad-key');
    btn.dataset.digit = digit;
    btn.parentElement = verification;
    verification.children.push(btn);
    digitBtns.push(btn);
  }
  return { els, digitBtns };
}

function makeApp(api, completed) {
  return {
    api,
    qrSessionId: 0,
    qrPollTimer: null,
    qrRefreshTimer: null,
    activeDeviceAuth: null,
    nav: {
      focused: null,
      setFocus(el) { this.focused = el; }
    },
    _saveModalReturnFocus() {},
    openQRModal: VKVideoApp.prototype.openQRModal,
    async completeLoginWithToken(token, userId) {
      completed.push({ token, userId });
    }
  };
}

function codePayload() {
  return {
    authCode: 'abc123',
    authHash: 'hash-1',
    qrUrl: 'https://qr.vk.ru/ca?q=abc123',
    expiresAt: Math.floor(Date.now() / 1000) + 180,
    expiresIn: 180,
    qrToken: 'anon-1'
  };
}

function captureIntervals() {
  const origSetInterval = globalThis.setInterval;
  const origClearInterval = globalThis.clearInterval;
  const ticks = [];
  globalThis.setInterval = (fn, ms) => {
    ticks.push({ fn, ms });
    return { fakeInterval: ticks.length };
  };
  globalThis.clearInterval = () => {};
  return {
    ticks,
    restore() {
      globalThis.setInterval = origSetInterval;
      globalThis.clearInterval = origClearInterval;
    }
  };
}

test('QR modal: status 5 reveals keypad, invalid code is rejected, valid code leads to login', async () => {
  const { els, digitBtns } = buildQrDom();
  const completed = [];
  const validateCalls = [];
  let mode = 'verification';
  const api = {
    async getDeviceAuthCode() { return codePayload(); },
    async pollDeviceToken(hash, token) {
      assert.equal(hash, 'hash-1');
      assert.equal(token, 'anon-1');
      if (mode === 'verification') return { status: 'pending', verification: true };
      return { status: 'success', token: 'user-token', userId: 123 };
    },
    async validateAuthCode(hash, token, code) {
      validateCalls.push([hash, token, code]);
      if (code === '123456') {
        mode = 'done';
        return { status: 'accepted' };
      }
      return { status: 'invalid' };
    },
    async exchangeSuperAppToken() { throw new Error('exchange must not be called in this flow'); }
  };
  const app = makeApp(api, completed);
  const { ticks, restore } = captureIntervals();
  const realSetTimeout = globalThis.setTimeout;

  try {
    await VKVideoApp.prototype.openQRModal.call(app, true);

    assert.equal(els['qr-modal'].style.display, 'flex');
    assert.equal(els['qr-auth-code'].textContent, 'abc123');
    assert.equal(els['qr-verification'].style.display, 'none', 'keypad must stay hidden before VK asks for a code');
    assert.equal(ticks.length, 1);
    assert.equal(ticks[0].ms, 2000, 'QR modal must poll every 2 seconds');
    assert.equal(app.nav.focused, els['btn-close-qr'], 'initial focus is on the close button');

    // VK answered status 5 -> verification keypad is shown and gets focus
    await ticks[0].fn();
    assert.equal(els['qr-verification'].style.display, 'flex');
    assert.match(els['qr-status'].textContent, /подтверждение/);
    assert.equal(app.nav.focused, digitBtns[0], 'focus moves to first keypad digit');
    assert.equal(els['qr-verification-code'].textContent, '······');

    // Enter 123459, backspace twice, enter 56 -> 123456
    for (const d of '123459') digitBtns[Number(d)].onclick();
    assert.equal(els['qr-verification-code'].textContent, '123459');
    els['btn-qr-backspace'].onclick();
    els['btn-qr-backspace'].onclick();
    assert.equal(els['qr-verification-code'].textContent, '1234··');
    digitBtns[5].onclick();
    digitBtns[6].onclick();
    assert.equal(els['qr-verification-code'].textContent, '123456');

    // A 7th digit must be ignored
    digitBtns[0].onclick();
    assert.equal(els['qr-verification-code'].textContent, '123456', '7th digit must be ignored');

    // Wrong code first: rejected, input cleared, panel stays visible
    for (let i = 0; i < 6; i++) els['btn-qr-backspace'].onclick();
    assert.equal(els['qr-verification-code'].textContent, '······');
    for (const d of '654321') digitBtns[Number(d)].onclick();
    await els['btn-qr-verify'].onclick();
    assert.deepEqual(validateCalls[0], ['hash-1', 'anon-1', '654321']);
    assert.equal(els['qr-verification-code'].textContent, '······');
    assert.match(els['qr-verification-error'].textContent, /Неверный код/);
    assert.equal(els['qr-verification'].style.display, 'flex');

    // Correct code 123456
    for (const d of '123456') digitBtns[Number(d)].onclick();
    await els['btn-qr-verify'].onclick();
    assert.deepEqual(validateCalls[1], ['hash-1', 'anon-1', '123456']);
    assert.equal(els['qr-verification-code'].textContent, '······');
    assert.match(els['qr-status'].textContent, /Код принят/);

    // Immediate poll (500 ms after acceptance) completes the login with the received token
    await new Promise(r => realSetTimeout(r, 700));
    assert.deepEqual(completed, [{ token: 'user-token', userId: 123 }]);
    assert.equal(app.qrPollTimer, null);
  } finally {
    globalThis.clearTimeout(app.qrRefreshTimer);
    restore();
  }
});

test('QR modal: validateAuthCode "expired" requests a fresh QR code', async () => {
  const { els, digitBtns } = buildQrDom();
  const completed = [];
  let authCodeCalls = 0;
  let mode = 'verification';
  const api = {
    async getDeviceAuthCode() {
      authCodeCalls++;
      return { ...codePayload(), authCode: 'code-' + authCodeCalls, authHash: 'hash-' + authCodeCalls };
    },
    async pollDeviceToken() {
      if (mode === 'verification') return { status: 'pending', verification: true };
      return { status: 'pending', opened: false };
    },
    async validateAuthCode() { return { status: 'expired' }; },
    async exchangeSuperAppToken() { throw new Error('not expected'); }
  };
  const app = makeApp(api, completed);
  const { ticks, restore } = captureIntervals();
  try {
    await VKVideoApp.prototype.openQRModal.call(app, true);
    await ticks[0].fn(); // status 5
    for (const d of '123456') digitBtns[Number(d)].onclick();
    await els['btn-qr-verify'].onclick();
    await new Promise(r => setTimeout(r, 10)); // let the non-awaited openQRModal(true) finish

    assert.equal(authCodeCalls, 2, 'expired confirmation must fetch a brand new QR code');
    assert.equal(els['qr-auth-code'].textContent, 'code-2');
    assert.equal(els['qr-verification'].style.display, 'none', 'verification panel is reset for the new code');
    assert.equal(ticks.length, 2, 'polling restarts for the new code');
  } finally {
    globalThis.clearTimeout(app.qrRefreshTimer);
    restore();
  }
});

test('QR modal: super_app_token uses fallback exchange and completes login', async () => {
  const { els } = buildQrDom();
  const completed = [];
  let exchangeArg = null;
  const api = {
    async getDeviceAuthCode() { return codePayload(); },
    async pollDeviceToken() {
      return { status: 'needs_exchange', superAppToken: 'super-app-tok', userId: 55 };
    },
    async validateAuthCode() { throw new Error('not expected'); },
    async exchangeSuperAppToken(token) {
      exchangeArg = token;
      return { token: 'exchanged-web-token', userId: 55 };
    }
  };
  const app = makeApp(api, completed);
  const { ticks, restore } = captureIntervals();
  try {
    await VKVideoApp.prototype.openQRModal.call(app, true);
    await ticks[0].fn();

    assert.equal(exchangeArg, 'super-app-tok');
    assert.deepEqual(completed, [{ token: 'exchanged-web-token', userId: 55 }]);
    assert.equal(app.qrPollTimer, null, 'polling must stop after the QR session is consumed');
    assert.equal(app.activeDeviceAuth, null);
    assert.match(els['qr-status'].textContent, /VK ID/);
  } finally {
    globalThis.clearTimeout(app.qrRefreshTimer);
    restore();
  }
});
