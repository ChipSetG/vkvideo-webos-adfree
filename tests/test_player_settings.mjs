// tests/test_player_settings.mjs - Player settings mini-menu & persisted ad-skip type choices
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { setupMockEnvironment, MockElement } from './mock_dom.mjs';

const { doc, elements } = setupMockEnvironment();
doc.readyState = 'loading'; // Prevent app.js from bootstrapping the full application
localStorage.clear();

const videoEl = new MockElement('video', 'native-player');
videoEl.play = async () => {};
videoEl.pause = () => {};
videoEl.currentTime = 0;
videoEl.duration = 1000;
videoEl.paused = false;
elements.set('native-player', videoEl);
for (const [id, tag] of [
  ['player-container', 'div'], ['player-osd', 'div'], ['osd-video-title', 'div'], ['osd-video-channel', 'div'],
  ['osd-active-quality', 'div'], ['osd-buffering', 'div'], ['progress-played', 'div'], ['progress-buffered', 'div'],
  ['progress-thumb', 'div'], ['time-current', 'div'], ['time-total', 'div'], ['time-remaining', 'span'],
  ['play-btn-icon', 'div'], ['seek-bubble', 'div'], ['seek-bubble-text', 'span'], ['seek-bubble-icon', 'span'],
  ['progress-track', 'div'], ['player-settings-modal', 'div'], ['ps-quality-section', 'div'],
  ['ps-speed-section', 'div'], ['ps-skip-section', 'div'], ['ps-quality-chips', 'div'],
  ['ps-speed-chips', 'div'], ['ps-skip-chips', 'div']
]) {
  elements.set(id, new MockElement(tag, id));
}
// Mirror the real DOM nesting so modal.querySelector(...) can find chips inside sections.
const _settingsModal = elements.get('player-settings-modal');
for (const [sectionId, listId] of [
  ['ps-quality-section', 'ps-quality-chips'],
  ['ps-speed-section', 'ps-speed-chips'],
  ['ps-skip-section', 'ps-skip-chips']
]) {
  const section = elements.get(sectionId);
  section.appendChild(elements.get(listId));
  _settingsModal.appendChild(section);
}

await import('../src/js/player.js');
await import('../src/js/app.js');
const VideoPlayer = globalThis.VideoPlayer;
const VKVideoApp = globalThis.window.VKVideoApp;

class MockApp {
  constructor() {
    this.toasts = [];
    this.watchProgress = {};
  }
  addToHistory() {}
  showToast(msg) { this.toasts.push(msg); }
  saveWatchProgress(id, cur, dur) { this.watchProgress[id] = { currentTime: cur, duration: dur }; }
  getSavedPosition() { return 0; }
  focusCurrentSection() {}
}

const STORAGE_KEY = 'vk_player_skip_categories';

test('Player settings: ad-skip categories default to intro/sponsor/self-promo and persist for all videos', () => {
  localStorage.clear();
  const app = new MockApp();
  try {
    const player = new VideoPlayer(app);
    assert.deepEqual(player.getEnabledSkipCategories(), [3, 4, 5], 'Default skip types: intro (3), sponsor (4), self-promo (5)');
    assert.deepEqual(
      player.getSkipSettingOptions().map(o => o.id),
      [3, 4, 5],
      'Only user-facing ad insertion types are offered (credits are not auto-skipped)'
    );
    assert.equal(localStorage.getItem(STORAGE_KEY), null, 'Defaults are not written until the user changes them');

    // Turn intro OFF
    assert.equal(player.toggleSkipCategory(3), false, 'toggleSkipCategory returns the new state');
    assert.deepEqual(player.getEnabledSkipCategories(), [4, 5]);
    assert.deepEqual(JSON.parse(localStorage.getItem(STORAGE_KEY)), [4, 5], 'Choice is persisted globally');

    // A new player instance (next video / app restart) restores the saved choice
    const restored = new VideoPlayer(app);
    assert.deepEqual(restored.getEnabledSkipCategories(), [4, 5], 'Saved choice must apply to all videos');

    // Explicitly disabling everything persists [] instead of silently restoring defaults
    restored.setSkipCategory(4, false);
    restored.setSkipCategory(5, false);
    assert.deepEqual(restored.getEnabledSkipCategories(), []);
    const allOff = new VideoPlayer(app);
    assert.deepEqual(allOff.getEnabledSkipCategories(), [], 'All-off state must persist as []');

    // Not offered / invalid categories are rejected
    assert.equal(allOff.setSkipCategory(6, true), false, 'Credits (6) cannot be enabled');
    assert.equal(allOff.setSkipCategory('x', true), false);
    assert.deepEqual(allOff.getEnabledSkipCategories(), []);

    // Corrupted storage falls back to defaults
    localStorage.setItem(STORAGE_KEY, '{not-json');
    const recovered = new VideoPlayer(app);
    assert.deepEqual(recovered.getEnabledSkipCategories(), [3, 4, 5], 'Corrupted settings fall back to defaults');
  } finally {
    localStorage.clear();
  }
});

test('Player settings: chosen ad types filter SignalSkip and description segments and drive auto-skip', async () => {
  localStorage.clear();
  localStorage.setItem(STORAGE_KEY, JSON.stringify([3, 5])); // Sponsor integrations disabled
  const app = new MockApp();
  app.api = {
    getSignalSkipSegments: async () => [
      { category_id: 3, start: 0, end: 20 },
      { category_id: 4, start: 100, end: 130 },
      { category_id: 5, start: 150, end: 180 },
      { category_id: 6, start: 900, end: 950 }
    ]
  };
  const desc = [
    '0:00 — Вступление',
    '05:00 — Интеграция: спонсор',
    '10:00 — Подписка на канал',
    '15:00 — Итоги'
  ].join('\n');
  const player = new VideoPlayer(app);
  player.video.duration = 1000;
  const track = doc.getElementById('progress-track');

  try {
    player.loadAndPlay({
      id: '-213802301_456241564',
      title: 'Настройки пропуска',
      description: desc,
      duration: 1000,
      streams: { mp4_360: 'https://cdn.vk.com/settings.mp4' }
    });
    await new Promise(r => setTimeout(r, 0));

    assert.deepEqual(
      player.signalSkipSegments.map(s => [s.categoryId, s.start, s.end]),
      [[3, 0, 20], [5, 150, 180]],
      'Disabled sponsor (4) and non-skippable credits (6) must be filtered out'
    );
    assert.deepEqual(
      player.sponsorSegments.map(s => [s.categoryId, s.start, s.end]),
      [[5, 600, 900]],
      'Description sponsor chapter (category 4) must be hidden when sponsor type is off; self-promo stays'
    );
    assert.equal(track.querySelectorAll('.progress-sponsor-marker').length, 3, 'Markers only for active skip segments');

    // Enabled intro skips; disabled sponsor does not
    player.video.currentTime = 1;
    player.onTimeUpdate();
    assert.equal(player.video.currentTime, 20, 'Intro must skip');
    player.video.currentTime = 105;
    player.onTimeUpdate();
    assert.equal(player.video.currentTime, 105, 'Disabled sponsor type must not be skipped');
    // Description sponsor at 05:00-10:00 is disabled too
    player.video.currentTime = 305;
    player.onTimeUpdate();
    assert.equal(player.video.currentTime, 305, 'Description sponsor integration must not skip when sponsor type is off');
    // Enabled self-promo skips (description chapter 10:00-15:00 and SignalSkip 150-180)
    player.video.currentTime = 605;
    player.onTimeUpdate();
    assert.equal(player.video.currentTime, 900, 'Self-promotion description chapter must skip');
    player.video.currentTime = 155;
    player.onTimeUpdate();
    assert.equal(player.video.currentTime, 180, 'Self-promotion SignalSkip segment must skip');

    // Enable sponsor type live in the same session: raw data is re-filtered, no refetch needed
    const enabled = player.toggleSkipCategory(4);
    assert.equal(enabled, true);
    assert.deepEqual(player.signalSkipSegments.map(s => [s.categoryId, s.start, s.end]), [[3, 0, 20], [4, 100, 130], [5, 150, 180]]);
    assert.deepEqual(player.sponsorSegments.map(s => [s.categoryId, s.start, s.end]), [[4, 300, 600], [5, 600, 900]]);
    assert.equal(track.querySelectorAll('.progress-sponsor-marker').length, 5, 'Markers update after enabling sponsor type (3 SignalSkip + 2 description)');

    player.video.currentTime = 110;
    player.onTimeUpdate();
    assert.equal(player.video.currentTime, 130, 'Newly enabled sponsor SignalSkip segment must skip');
    player.video.currentTime = 305;
    player.onTimeUpdate();
    assert.equal(player.video.currentTime, 600, 'Newly enabled description sponsor integration must skip');

    // Disabling self-promo removes its segments and markers immediately
    player.toggleSkipCategory(5);
    assert.deepEqual(player.signalSkipSegments.map(s => [s.categoryId, s.start, s.end]), [[3, 0, 20], [4, 100, 130]]);
    assert.deepEqual(player.sponsorSegments.map(s => [s.categoryId, s.start, s.end]), [[4, 300, 600]]);
    assert.equal(track.querySelectorAll('.progress-sponsor-marker').length, 3);
  } finally {
    player.close();
    localStorage.clear();
  }
});

test('Player settings: delayed SignalSkip segment overlapping an already skipped description block does not double-skip', async () => {
  localStorage.clear();
  const pending = [];
  const app = new MockApp();
  app.api = {
    getSignalSkipSegments: () => new Promise(resolve => pending.push(resolve))
  };
  const desc = [
    '0:00 — Вступление',
    '09:00 — Интеграция: спонсор',
    '10:00 — Основная часть'
  ].join('\n');
  const player = new VideoPlayer(app);
  player.video.duration = 1400;
  try {
    player.loadAndPlay({
      id: '-100_777',
      title: 'Запоздавший ответ SignalSkip',
      description: desc,
      duration: 1400,
      streams: { mp4_360: 'https://cdn.vk.com/late.mp4' }
    });
    await new Promise(r => setTimeout(r, 0));
    assert.deepEqual(player.sponsorSegments.map(s => [s.categoryId, s.start, s.end]), [[4, 540, 600]]);

    player.video.currentTime = 550;
    player.onTimeUpdate();
    assert.equal(player.video.currentTime, 600, 'Description integration must skip to 10:00');

    // SignalSkip response arrives late with a wider sponsor segment 09:00-12:00
    pending[0]([{ category_id: 4, start: 540, end: 720 }]);
    await new Promise(r => setTimeout(r, 0));
    assert.deepEqual(player.signalSkipSegments.map(s => [s.start, s.end]), [[540, 720]]);
    assert.ok(player.skippedSponsorIds.has('signalskip_540_720'), 'Late overlapping segment must inherit skipped state');

    player.video.currentTime = 600;
    player.onTimeUpdate();
    assert.equal(player.video.currentTime, 600, 'Late overlapping SignalSkip segment must not skip content after the description block');
  } finally {
    player.close();
    localStorage.clear();
  }
});

function buildSettingsApp(player) {
  for (const id of ['ps-quality-chips', 'ps-speed-chips', 'ps-skip-chips']) {
    const el = doc.getElementById(id);
    el.innerHTML = '';
  }
  const modal = doc.getElementById('player-settings-modal');
  modal.style.display = 'none';
  const nav = {
    focused: null,
    setFocus(el) { this.focused = el; }
  };
  const app = {
    player,
    nav,
    _saveModalReturnFocus() {},
    _createSettingChip: VKVideoApp.prototype._createSettingChip,
    _setActiveChip: VKVideoApp.prototype._setActiveChip,
    _formatQualityChipLabel: VKVideoApp.prototype._formatQualityChipLabel,
    _renderPlayerSettings: VKVideoApp.prototype._renderPlayerSettings,
    openPlayerSettingsModal: VKVideoApp.prototype.openPlayerSettingsModal
  };
  return { app, modal, nav };
}

function chipLabels(container) {
  return container.children
    .filter(c => c.classList.contains('ps-chip'))
    .map(c => {
      const labelEl = c.children.find(ch => ch.classList.contains('ps-chip-label'));
      return labelEl ? labelEl.textContent : '';
    });
}

test('Player settings UI: gear opens bottom-right mini-menu with quality, speed and ad-skip toggles; choices update and persist', () => {
  localStorage.clear();
  const appCtx = new MockApp();
  const player = new VideoPlayer(appCtx);
  player.shakaPlayer = null;
  player.hls = null;
  player.currentVideo = { id: '-1_2', title: 'Меню', duration: 1000, streams: { hls: 'https://cdn.vk.com/m.m3u8' } };
  player.availableLevels = [
    { height: 2160, bitrate: 20000000, url: 'https://cdn.vk.com/2160.mp4' },
    { height: 1080, bitrate: 6000000, url: 'https://cdn.vk.com/1080.mp4' },
    { height: 720, bitrate: 3000000, url: 'https://cdn.vk.com/720.mp4' }
  ];
  player.currentLevelIndex = 1; // 1080p selected
  player.video.playbackRate = 1.0;
  player.video.duration = 1000;

  const { app, modal, nav } = buildSettingsApp(player);
  try {
    app.openPlayerSettingsModal();
    assert.equal(modal.style.display, 'flex', 'Gear must open the settings popup');

    const qualityList = doc.getElementById('ps-quality-chips');
    assert.deepEqual(chipLabels(qualityList), ['Авто', '4K', '1080p', '720p'], 'Quality chips: Auto + unique heights descending');
    const activeQuality = qualityList.children.find(c => c.classList.contains('active'));
    assert.equal(activeQuality.children.find(c => c.classList.contains('ps-chip-label')).textContent, '1080p');
    assert.equal(nav.focused, activeQuality, 'Initial focus lands on the current option');

    const speedList = doc.getElementById('ps-speed-chips');
    assert.deepEqual(chipLabels(speedList), ['0.5x', '0.75x', '1x', '1.25x', '1.5x', '2x']);
    const activeSpeed = speedList.children.find(c => c.classList.contains('active'));
    assert.equal(activeSpeed.children.find(c => c.classList.contains('ps-chip-label')).textContent, '1x');

    const skipList = doc.getElementById('ps-skip-chips');
    assert.deepEqual(chipLabels(skipList), ['Заставки', 'Рекламные вставки', 'Самореклама']);
    assert.deepEqual(skipList.children.map(c => c.children.find(ch => ch.classList.contains('ps-chip-state')).textContent), ['ВКЛ', 'ВКЛ', 'ВКЛ']);
    assert.equal(skipList.children.every(c => c.classList.contains('active')), true);

    // Selecting another speed keeps popup open, updates active chip and playbackRate
    const speed2x = speedList.children[5];
    speed2x.click();
    assert.equal(player.video.playbackRate, 2.0, 'Speed chip must apply playbackRate');
    assert.equal(speed2x.classList.contains('active'), true);
    assert.equal(activeSpeed.classList.contains('active'), false, 'Only one speed chip stays active');
    assert.equal(modal.style.display, 'flex', 'Popup stays open for multi-setting adjustments');

    // Selecting 4K quality applies level and moves active highlight
    const chip4k = qualityList.children[1];
    chip4k.click();
    assert.equal(player.currentLevelIndex, 0, 'Quality chip must call setQuality with original level index');
    assert.equal(chip4k.classList.contains('active'), true);
    assert.equal(activeQuality.classList.contains('active'), false);

    // Toggling an ad type updates label, active state, aria-pressed and localStorage
    const sponsorChip = skipList.children[1];
    sponsorChip.click();
    assert.equal(sponsorChip.classList.contains('active'), false);
    assert.equal(sponsorChip.getAttribute('aria-pressed'), 'false');
    assert.equal(sponsorChip.children.find(ch => ch.classList.contains('ps-chip-state')).textContent, 'ВЫКЛ');
    assert.deepEqual(JSON.parse(localStorage.getItem(STORAGE_KEY)), [3, 5]);
    assert.equal(player.isSkipCategoryEnabled(4), false);

    // Re-open after reopening app: saved state is reflected in the UI
    const { app: app2 } = buildSettingsApp(player);
    app2.openPlayerSettingsModal();
    const skipList2 = doc.getElementById('ps-skip-chips');
    assert.deepEqual(skipList2.children.map(c => c.classList.contains('active')), [true, false, true]);
    assert.deepEqual(skipList2.children.map(c => c.children.find(ch => ch.classList.contains('ps-chip-state')).textContent), ['ВКЛ', 'ВЫКЛ', 'ВКЛ']);

    // Live stream: speed section hidden, quality and ad-type preference remain accessible
    player.currentVideo = { id: '-1_3', isLive: true, streams: {} };
    player.availableLevels = [];
    player.currentLevelIndex = -1;
    app2._renderPlayerSettings();
    assert.equal(doc.getElementById('ps-speed-section').style.display, 'none', 'Speed section is hidden for live streams');
    const qualityListLive = doc.getElementById('ps-quality-chips');
    assert.equal(qualityListLive.children.length, 1, 'Fixed-quality live stream shows an explanatory note');
    assert.equal(qualityListLive.children[0].classList.contains('ps-empty-note'), true);
    assert.equal(skipList2.children.length, 3, 'Ad-type choices stay available in live mode');

    // Back to VOD: speed section visible again
    player.currentVideo = { id: '-1_2', duration: 1000, streams: { hls: 'https://cdn.vk.com/m.m3u8' } };
    app2._renderPlayerSettings();
    assert.equal(doc.getElementById('ps-speed-section').style.display, '', 'Speed section returns for regular videos');
  } finally {
    player.close();
    localStorage.clear();
  }
});

test('Player settings HTML/CSS: gear button replaces old quality/speed buttons and popup is anchored bottom-right', () => {
  const html = fs.readFileSync(path.join(process.cwd(), 'src/index.html'), 'utf8');
  const css = fs.readFileSync(path.join(process.cwd(), 'src/css/style.css'), 'utf8');
  assert.ok(html.includes('id="btn-player-settings"'), 'Gear settings button must exist');
  assert.ok(html.includes('id="player-settings-modal"'), 'Settings popup must exist');
  assert.ok(html.includes('id="ps-quality-chips"'), 'Quality chips container');
  assert.ok(html.includes('id="ps-speed-chips"'), 'Speed chips container');
  assert.ok(html.includes('id="ps-skip-chips"'), 'Ad-skip chips container');
  assert.equal(html.includes('id="btn-quality"'), false, 'Old quality button removed');
  assert.equal(html.includes('id="btn-speed"'), false, 'Old speed button removed');
  assert.equal(html.includes('id="quality-modal"'), false, 'Old quality modal removed');
  assert.equal(html.includes('id="speed-modal"'), false, 'Old speed modal removed');
  assert.ok(css.includes('.player-settings-overlay'), 'Popup overlay CSS exists');
  assert.ok(/\.player-settings-overlay\s*\{[^}]*justify-content:\s*flex-end[^}]*align-items:\s*flex-end/s.test(css), 'Popup anchored to bottom-right');
  assert.ok(css.includes('.ps-chip.focused'), 'High-contrast TV focus style exists for chips');
});
