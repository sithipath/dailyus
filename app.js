'use strict';

const CONFIG_KEY = 'dailyus.config';
const DRAFT_KEY = 'dailyus.note';
const MEDIA_CACHE = 'dailyus-media';
const MAX_PHOTOS = 3;
const MAX_WIDTH = 1600;
const JPEG_QUALITY = 0.8;
const MAX_RECORD_SECONDS = 5 * 60;

const $ = (id) => document.getElementById(id);

const state = {
  photos: [],          // { blob, url }
  voice: null,         // { blob, url, mimeType }
  recorder: null,
  recordingPending: false,
  timerId: null,
  sending: false,
  entryId: null,       // reused on retry so the server can ignore duplicates
  nextBefore: null,
  feedLoading: false,
  feedGeneration: 0
};

/* ---------- settings ---------- */

function loadConfig() {
  try {
    const cfg = JSON.parse(localStorage.getItem(CONFIG_KEY));
    if (cfg && cfg.sender === 'Girlfriend') cfg.sender = 'Beau'; // saved before the rename
    return cfg && cfg.url && cfg.secret && cfg.sender ? cfg : null;
  } catch {
    return null;
  }
}

let config = loadConfig();

function openSetup() {
  const form = $('setupForm');
  $('urlInput').value = config ? config.url : '';
  $('secretInput').value = config ? config.secret : '';
  form.querySelectorAll('input[name="sender"]').forEach((r) => {
    r.checked = Boolean(config) && r.value === config.sender;
  });
  $('setupError').textContent = '';
  $('cancelSetupBtn').hidden = !config;
  $('forgetBtn').hidden = !config;
  $('setupDialog').showModal();
}

async function saveSetup(event) {
  event.preventDefault();
  const next = {
    url: $('urlInput').value.trim(),
    secret: $('secretInput').value.trim(),
    sender: $('setupForm').elements.sender.value
  };
  if (!/^https:\/\/script\.google\.com\/.+\/exec$/.test(next.url)) {
    $('setupError').textContent = 'The URL should start with https://script.google.com/ and end with /exec';
    return;
  }
  const button = $('saveSetupBtn');
  button.disabled = true;
  button.textContent = 'Connecting…';
  $('setupError').textContent = '';
  try {
    await apiGet({ action: 'ping' }, next);
    const changed = !config || config.url !== next.url || config.secret !== next.secret;
    config = next;
    localStorage.setItem(CONFIG_KEY, JSON.stringify(config));
    if (changed) await clearMedia();
    $('setupDialog').close();
    toast('Connected 🧡');
    if (!$('feedView').hidden) loadFeed(true);
  } catch (err) {
    $('setupError').textContent = err.message;
  } finally {
    button.disabled = false;
    button.textContent = 'Save and connect';
  }
}

async function forgetDevice() {
  if (!confirm('Remove the URL, passcode and saved photos from this phone? Nothing in Drive is deleted.')) return;
  localStorage.removeItem(CONFIG_KEY);
  localStorage.removeItem(DRAFT_KEY);
  await clearMedia();
  location.reload();
}

/* ---------- API ---------- */

async function parseResponse(res) {
  let data;
  try {
    data = await res.json();
  } catch {
    throw new Error('Unexpected reply. Check the Web App URL, and that access is set to "Anyone".');
  }
  if (!data.ok) throw new Error(data.error || 'Request failed');
  return data;
}

async function request(url, options, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...options, redirect: 'follow', cache: 'no-store', signal: controller.signal });
    return await parseResponse(res);
  } catch (err) {
    if (err.name === 'AbortError') throw new Error('The server took too long. Please try again.');
    if (err instanceof TypeError) throw new Error('Could not reach the server. Check your connection and URL.');
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

function apiGet(params, cfg = config) {
  const url = new URL(cfg.url);
  url.search = new URLSearchParams({ ...params, secret: cfg.secret }).toString();
  return request(url, {}, 60000);
}

function apiPost(payload) {
  // text/plain keeps this a "simple" request: Apps Script cannot answer a CORS preflight.
  return request(config.url, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify({ ...payload, secret: config.secret })
  }, 240000);
}

/* ---------- small helpers ---------- */

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

let toastTimer;
function toast(message) {
  const box = $('toast');
  box.textContent = message;
  box.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { box.hidden = true; }, 4500);
}

function localDate(d = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function prettyDate(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString(undefined, {
    weekday: 'long', day: 'numeric', month: 'long', year: 'numeric'
  });
}

function updateToday() {
  $('todayLabel').textContent = prettyDate(localDate());
}

function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1]);
    reader.onerror = () => reject(new Error('Could not read a file'));
    reader.readAsDataURL(blob);
  });
}

function base64ToBlob(data, type) {
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type });
}

// crypto.randomUUID needs a recent browser; getRandomValues works everywhere.
function newId() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
}

function draftChanged() {
  state.entryId = null;
}

/* ---------- photos ---------- */

async function resizePhoto(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode(); // the browser applies EXIF rotation
    const scale = Math.min(1, MAX_WIDTH / img.naturalWidth);
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(img.naturalWidth * scale);
    canvas.height = Math.round(img.naturalHeight * scale);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff'; // JPEG has no transparency
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', JPEG_QUALITY));
    if (!blob) throw new Error('Could not convert photo');
    return blob;
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function addPhotos(input) {
  const files = Array.from(input.files);
  input.value = '';
  if (files.length > MAX_PHOTOS - state.photos.length) toast(`Up to ${MAX_PHOTOS} photos per entry`);
  for (const file of files) {
    if (state.photos.length >= MAX_PHOTOS || state.sending) break;
    try {
      const blob = await resizePhoto(file);
      if (state.photos.length >= MAX_PHOTOS) break;
      state.photos.push({ blob, url: URL.createObjectURL(blob) });
      draftChanged();
    } catch {
      toast('That photo format could not be opened. Try a JPEG.');
    }
    renderPhotos();
  }
}

function removePhoto(index) {
  const [photo] = state.photos.splice(index, 1);
  URL.revokeObjectURL(photo.url);
  draftChanged();
  renderPhotos();
}

function renderPhotos() {
  const grid = $('photoPreviews');
  grid.replaceChildren(...state.photos.map((photo, i) => {
    const wrap = el('div', 'thumb');
    const img = el('img');
    img.src = photo.url;
    img.alt = `Selected photo ${i + 1}`;
    const remove = el('button', '', '✕');
    remove.type = 'button';
    remove.setAttribute('aria-label', `Remove photo ${i + 1}`);
    remove.disabled = state.sending;
    remove.addEventListener('click', () => removePhoto(i));
    wrap.append(img, remove);
    return wrap;
  }));
  const full = state.photos.length >= MAX_PHOTOS;
  $('photoCount').textContent = `${state.photos.length}/${MAX_PHOTOS}`;
  $('cameraBtn').disabled = full || state.sending;
  $('galleryBtn').disabled = full || state.sending;
}

/* ---------- voice ---------- */

const formatTime = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

// MediaRecorder files often have no duration header; seeking far ahead makes the browser work it out.
function fixDuration(audio) {
  audio.addEventListener('loadedmetadata', () => {
    if (audio.duration !== Infinity) return;
    audio.addEventListener('timeupdate', () => { audio.currentTime = 0; }, { once: true });
    audio.currentTime = 1e7;
  });
}

function setVoiceUi(mode) {
  $('recordBtn').hidden = mode !== 'idle';
  $('stopBtn').hidden = mode !== 'recording';
  $('rerecordBtn').hidden = mode !== 'recorded';
  $('discardBtn').hidden = mode !== 'recorded';
  $('voicePreview').hidden = mode !== 'recorded';
  $('timer').classList.toggle('recording', mode === 'recording');
}

function clearVoice() {
  if (state.voice) {
    URL.revokeObjectURL(state.voice.url);
    $('voicePreview').removeAttribute('src');
    $('voicePreview').load();
    state.voice = null;
    draftChanged();
  }
  $('timer').textContent = '0:00';
  setVoiceUi('idle');
}

async function startRecording() {
  if (state.recordingPending || state.recorder) return;
  if (!navigator.mediaDevices || !window.MediaRecorder) {
    toast('Voice recording is not supported in this browser');
    return;
  }
  state.recordingPending = true;
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const preferred = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'].find((t) => MediaRecorder.isTypeSupported(t));
    const recorder = new MediaRecorder(stream, {
      ...(preferred && { mimeType: preferred }),
      audioBitsPerSecond: 48000
    });
    const chunks = [];
    const started = Date.now();
    recorder.addEventListener('dataavailable', (e) => { if (e.data.size) chunks.push(e.data); });
    recorder.addEventListener('stop', () => {
      clearInterval(state.timerId);
      stream.getTracks().forEach((t) => t.stop());
      state.recorder = null;
      const mimeType = (recorder.mimeType || preferred || 'audio/webm').split(';')[0].replace('video/', 'audio/');
      const blob = new Blob(chunks, { type: mimeType });
      if (!blob.size) {
        clearVoice();
        toast('Nothing was recorded');
        return;
      }
      state.voice = { blob, mimeType, url: URL.createObjectURL(blob) };
      $('voicePreview').src = state.voice.url;
      draftChanged();
      setVoiceUi('recorded');
    });
    recorder.start(1000);
    state.recorder = recorder;
    setVoiceUi('recording');
    $('timer').textContent = '0:00';
    state.timerId = setInterval(() => {
      const seconds = (Date.now() - started) / 1000;
      $('timer').textContent = formatTime(seconds);
      if (seconds >= MAX_RECORD_SECONDS) {
        stopRecording();
        toast('Stopped at 5 minutes');
      }
    }, 250);
  } catch (err) {
    if (stream) stream.getTracks().forEach((t) => t.stop());
    toast(err.name === 'NotAllowedError'
      ? 'Microphone blocked. Allow it in the site settings.'
      : 'Could not start the microphone');
  } finally {
    state.recordingPending = false;
  }
}

function stopRecording() {
  if (state.recorder && state.recorder.state !== 'inactive') state.recorder.stop();
}

/* ---------- submit ---------- */

function setSending(sending) {
  state.sending = sending;
  ['submitBtn', 'recordBtn', 'rerecordBtn', 'discardBtn', 'note', 'settingsBtn'].forEach((id) => {
    $(id).disabled = sending;
  });
  renderPhotos();
  $('progressWrap').hidden = !sending;
}

function setProgress(text, percent) {
  $('progressText').textContent = text;
  // Without a value the bar animates, used while waiting for the server.
  if (percent === undefined) $('progress').removeAttribute('value');
  else $('progress').value = percent;
}

async function submitEntry() {
  if (state.sending) return;
  if (!config) { openSetup(); return; }
  if (state.recorder || state.recordingPending) { toast('Stop the recording first'); return; }
  const note = $('note').value.trim();
  if (!note && !state.photos.length && !state.voice) { toast('Add a photo, voice note or a few words'); return; }

  setSending(true);
  try {
    const total = state.photos.length + (state.voice ? 1 : 0);
    let done = 0;
    const encode = async (blob, label) => {
      setProgress(`Preparing ${label}…`, Math.round((done / total) * 100));
      const data = await blobToBase64(blob);
      done++;
      return data;
    };
    const photos = [];
    for (const [i, photo] of state.photos.entries()) {
      photos.push({ mimeType: 'image/jpeg', data: await encode(photo.blob, `photo ${i + 1}`) });
    }
    const voice = state.voice
      ? { mimeType: state.voice.mimeType, data: await encode(state.voice.blob, 'voice note') }
      : null;

    state.entryId = state.entryId || newId();
    setProgress('Sending to your Drive… keep the app open');
    await apiPost({ id: state.entryId, date: localDate(), sender: config.sender, note, photos, voice });

    state.photos.forEach((p) => URL.revokeObjectURL(p.url));
    state.photos = [];
    clearVoice();
    $('note').value = '';
    localStorage.removeItem(DRAFT_KEY);
    state.entryId = null;
    toast('Sent 💌');
    showView('feed');
  } catch (err) {
    toast(`Not sent: ${err.message}`);
  } finally {
    setSending(false);
  }
}

/* ---------- media loading ---------- */

const mediaUrls = new Map(); // file id -> Promise of object URL
const queue = [];
let active = 0;

function schedule(task) {
  return new Promise((resolve, reject) => {
    queue.push({ task, resolve, reject });
    pump();
  });
}

function pump() {
  while (active < 3 && queue.length) {
    const { task, resolve, reject } = queue.shift();
    active++;
    task().then(resolve, reject).finally(() => { active--; pump(); });
  }
}

const cacheKey = (id) => new URL(`media/${encodeURIComponent(id)}`, location.href).href;

async function fetchMedia(id) {
  const cache = 'caches' in window ? await caches.open(MEDIA_CACHE) : null;
  const hit = cache && await cache.match(cacheKey(id));
  if (hit) return URL.createObjectURL(await hit.blob());

  const res = await schedule(() => apiGet({ action: 'media', id }));
  const blob = base64ToBlob(res.data, res.mimeType.replace(/^video\//, 'audio/'));
  if (cache) {
    await cache.put(cacheKey(id), new Response(blob, { headers: { 'Content-Type': blob.type } })).catch(() => {});
  }
  return URL.createObjectURL(blob);
}

function getMedia(id) {
  if (!mediaUrls.has(id)) {
    const promise = fetchMedia(id);
    promise.catch(() => mediaUrls.delete(id));
    mediaUrls.set(id, promise);
  }
  return mediaUrls.get(id);
}

async function clearMedia() {
  mediaUrls.clear();
  queue.length = 0;
  if ('caches' in window) await caches.delete(MEDIA_CACHE);
}

const observer = new IntersectionObserver((items) => {
  items.forEach((item) => {
    if (!item.isIntersecting) return;
    observer.unobserve(item.target);
    item.target.loadMedia();
  });
}, { rootMargin: '300px' });

/* ---------- feed ---------- */

function photoTile(id, sender) {
  const tile = el('button', 'tile', '…');
  tile.type = 'button';
  tile.setAttribute('aria-label', `Open photo from ${sender}`);
  let url = null;
  tile.loadMedia = async () => {
    try {
      tile.textContent = '…';
      url = await getMedia(id);
      const img = el('img');
      img.src = url;
      img.alt = `Photo from ${sender}`;
      tile.replaceChildren(img);
    } catch {
      tile.textContent = '↻ Retry';
    }
  };
  tile.addEventListener('click', () => {
    if (!url) { tile.loadMedia(); return; }
    $('lightboxImg').src = url;
    $('lightbox').showModal();
  });
  observer.observe(tile);
  return tile;
}

function voicePlayer(id) {
  const box = el('div');
  const status = el('button', 'btn small', 'Loading voice note…');
  status.type = 'button';
  box.append(status);
  box.loadMedia = async () => {
    try {
      status.textContent = 'Loading voice note…';
      const url = await getMedia(id);
      const audio = el('audio');
      audio.controls = true;
      fixDuration(audio);
      audio.src = url;
      box.replaceChildren(audio);
    } catch {
      status.textContent = '↻ Retry voice note';
    }
  };
  status.addEventListener('click', () => box.loadMedia());
  observer.observe(box);
  return box;
}

function entryCard(entry) {
  const card = el('article', 'card entry');
  const who = el('div', 'who');
  const time = new Date(entry.timestamp).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  who.append(el('span', '', entry.sender), el('span', 'muted', time));
  card.append(who);
  if (entry.photoIds.length) {
    const grid = el('div', 'photo-grid');
    grid.append(...entry.photoIds.map((id) => photoTile(id, entry.sender)));
    card.append(grid);
  }
  if (entry.voiceId) card.append(voicePlayer(entry.voiceId));
  if (entry.note) card.append(el('p', 'note', entry.note));
  return card;
}

function appendEntries(entries) {
  const feed = $('feed');
  for (const entry of entries) {
    let day = feed.querySelector(`[data-date="${CSS.escape(entry.date)}"]`);
    if (!day) {
      day = el('section', 'day');
      day.dataset.date = entry.date;
      day.append(el('h2', '', entry.date === localDate() ? 'Today' : prettyDate(entry.date)));
      feed.append(day);
    }
    day.append(entryCard(entry));
  }
}

async function loadFeed(reset) {
  if (!config || (!reset && state.feedLoading)) return;
  // A reset replaces any load still in flight; its late reply is ignored.
  const generation = reset ? ++state.feedGeneration : state.feedGeneration;
  state.feedLoading = true;
  $('moreBtn').hidden = true;
  $('feedStatus').textContent = 'Loading…';
  try {
    const params = { action: 'list', days: 7 };
    if (!reset && state.nextBefore) params.before = state.nextBefore;
    const data = await apiGet(params);
    if (generation !== state.feedGeneration) return;
    if (reset) {
      observer.disconnect();
      $('feed').replaceChildren();
    }
    appendEntries(data.entries);
    state.nextBefore = data.nextBefore;
    $('feedStatus').textContent = $('feed').childElementCount ? '' : 'No moments yet. Send the first one!';
  } catch (err) {
    if (generation !== state.feedGeneration) return;
    $('feedStatus').textContent = err.message;
  }
  state.feedLoading = false;
  $('moreBtn').hidden = !state.nextBefore;
}

function showView(name) {
  const feed = name === 'feed';
  $('composeView').hidden = feed;
  $('feedView').hidden = !feed;
  $('tabFeed').removeAttribute('aria-current');
  $('tabCompose').removeAttribute('aria-current');
  $(feed ? 'tabFeed' : 'tabCompose').setAttribute('aria-current', 'page');
  window.scrollTo(0, 0);
  if (feed) loadFeed(true);
}

/* ---------- start ---------- */

$('setupForm').addEventListener('submit', saveSetup);
$('settingsBtn').addEventListener('click', openSetup);
$('cancelSetupBtn').addEventListener('click', () => $('setupDialog').close());
$('forgetBtn').addEventListener('click', forgetDevice);
$('setupDialog').addEventListener('cancel', (e) => { if (!config) e.preventDefault(); });

$('tabCompose').addEventListener('click', () => showView('compose'));
$('tabFeed').addEventListener('click', () => showView('feed'));
$('refreshBtn').addEventListener('click', () => loadFeed(true));
$('moreBtn').addEventListener('click', () => loadFeed(false));

$('cameraBtn').addEventListener('click', () => $('cameraInput').click());
$('galleryBtn').addEventListener('click', () => $('galleryInput').click());
$('cameraInput').addEventListener('change', (e) => addPhotos(e.target));
$('galleryInput').addEventListener('change', (e) => addPhotos(e.target));

$('recordBtn').addEventListener('click', startRecording);
$('stopBtn').addEventListener('click', stopRecording);
$('rerecordBtn').addEventListener('click', () => { clearVoice(); startRecording(); });
$('discardBtn').addEventListener('click', clearVoice);
fixDuration($('voicePreview'));

$('note').value = localStorage.getItem(DRAFT_KEY) || '';
$('note').addEventListener('input', () => {
  localStorage.setItem(DRAFT_KEY, $('note').value);
  draftChanged();
});
$('submitBtn').addEventListener('click', submitEntry);

$('lightbox').addEventListener('click', () => $('lightbox').close());

window.addEventListener('beforeunload', (e) => {
  if (state.sending || state.recorder || state.photos.length || state.voice) e.preventDefault();
});
document.addEventListener('visibilitychange', () => { if (!document.hidden) updateToday(); });

updateToday();
renderPhotos();
setVoiceUi('idle');
if (!config) openSetup();

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js').catch((err) => console.warn('Service worker failed', err));
}
