'use strict';

const $ = (selector) => document.querySelector(selector);
const loginView = $('#loginView');
const appView = $('#appView');
const tokenInput = $('#accessToken');
const screen = $('#browserScreen');
const stage = $('#browserStage');
const addressInput = $('#addressInput');
const toast = $('#toast');
const VIEWPORT = { width: 1366, height: 768 };

// Show measured frames received by this browser, not the requested target rate.
const frameRateIndicator = document.createElement('span');
frameRateIndicator.className = 'frame-rate-indicator';
frameRateIndicator.textContent = '0 FPS';
frameRateIndicator.title = 'Frames received by this NightBrowse client over the last second';
$('#connectionState').insertAdjacentElement('afterend', frameRateIndicator);
let receivedFramesThisSecond = 0;
setInterval(() => {
  frameRateIndicator.textContent = `${receivedFramesThisSecond} FPS`;
  receivedFramesThisSecond = 0;
}, 1000);
let socket;
let toastTimer;
let activeTabId = null;
let currentTitle = '';

async function api(path, options = {}) {
  const response = await fetch(path, {
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options
  });
  const contentType = response.headers.get('content-type') || '';
  const data = contentType.includes('application/json') ? await response.json() : {};
  if (!response.ok) throw new Error(data.error || `Request failed (${response.status}).`);
  return data;
}

function showToast(message) {
  toast.textContent = message;
  toast.classList.add('visible');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove('visible'), 3200);
}

function showApp() {
  loginView.classList.add('hidden');
  appView.classList.remove('hidden');
  void boot();
}

async function checkSession() {
  try { await api('/api/me'); showApp(); }
  catch { loginView.classList.remove('hidden'); appView.classList.add('hidden'); }
}

$('#loginForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  $('#loginError').textContent = '';
  try {
    await api('/api/login', { method: 'POST', body: JSON.stringify({ token: tokenInput.value }) });
    tokenInput.value = '';
    showApp();
  } catch (error) { $('#loginError').textContent = error.message; }
});

$('#logoutButton').addEventListener('click', async () => {
  try { await api('/api/logout', { method: 'POST', body: '{}' }); }
  finally { if (socket) socket.close(); window.location.reload(); }
});

function connectSocket() {
  const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  socket = new WebSocket(`${protocol}//${location.host}/ws`);
  socket.addEventListener('open', () => {
    $('#connectionState').innerHTML = '<i></i> Connected';
    $('#connectionState').classList.add('online');
  });
  socket.addEventListener('close', () => {
    $('#connectionState').textContent = 'Disconnected';
    $('#connectionState').classList.remove('online');
    setTimeout(() => { if (appView && !appView.classList.contains('hidden')) connectSocket(); }, 2500);
  });
  socket.addEventListener('error', () => $('#connectionState').classList.remove('online'));
  socket.addEventListener('message', (event) => {
    let message;
    try { message = JSON.parse(event.data); } catch { return; }
    if (message.type === 'frame') {
      receivedFramesThisSecond += 1;
      screen.src = `data:image/jpeg;base64,${message.data}`;
      $('#stagePlaceholder').classList.add('hidden');
      currentTitle = message.title || '';
      if (message.url && message.url !== 'about:blank' && document.activeElement !== addressInput) addressInput.value = message.url;
      $('#pageStatus').textContent = currentTitle || message.url || 'Ready';
    } else if (message.type === 'tabs') {
      activeTabId = message.activeTabId;
      renderTabs(message.tabs || []);
    } else if (message.type === 'input-error') showToast(message.error);
  });
}

function sendInput(payload) {
  if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(payload));
}

async function boot() {
  connectSocket();
  await Promise.all([refreshTabs(), refreshBookmarks(), refreshHistory()]);
}

function renderTabs(tabs) {
  const bar = $('#tabBar');
  bar.replaceChildren();
  for (const tab of tabs) {
    const wrapper = document.createElement('div');
    wrapper.className = `browser-tab${tab.active ? ' active' : ''}`;
    const select = document.createElement('button');
    select.className = 'tab-select';
    select.textContent = tab.title || (tab.url === 'about:blank' ? 'New tab' : new URL(tab.url).hostname);
    select.title = tab.url;
    select.addEventListener('click', () => api(`/api/tabs/${tab.id}/activate`, { method: 'POST', body: '{}' }).catch((error) => showToast(error.message)));
    const close = document.createElement('button');
    close.className = 'tab-close';
    close.textContent = '×';
    close.setAttribute('aria-label', 'Close tab');
    close.addEventListener('click', (event) => {
      event.stopPropagation();
      api(`/api/tabs/${tab.id}`, { method: 'DELETE' }).then(refreshTabs).catch((error) => showToast(error.message));
    });
    wrapper.append(select, close);
    bar.append(wrapper);
  }
}

async function refreshTabs() {
  const data = await api('/api/tabs');
  activeTabId = data.activeTabId;
  renderTabs(data.tabs || []);
}

$('#newTabButton').addEventListener('click', async () => {
  try { await api('/api/tabs', { method: 'POST', body: '{}' }); await refreshTabs(); }
  catch (error) { showToast(error.message); }
});

async function navigate(input) {
  const value = input.trim();
  if (!value) return;
  $('#searchPanel').classList.add('hidden');
  $('#pageStatus').textContent = 'Loading…';
  try {
    const result = await api('/api/navigate', { method: 'POST', body: JSON.stringify({ input: value }) });
    if (result.results) renderSearchResults(result);
    else { addressInput.value = result.url; await refreshTabs(); }
  } catch (error) { showToast(error.message); $('#pageStatus').textContent = 'Navigation failed'; }
}

$('#addressForm').addEventListener('submit', (event) => {
  event.preventDefault();
  void navigate(addressInput.value);
});
$('#backButton').addEventListener('click', () => api('/api/navigation/back', { method: 'POST', body: '{}' }).then(refreshTabs).catch((error) => showToast(error.message)));
$('#forwardButton').addEventListener('click', () => api('/api/navigation/forward', { method: 'POST', body: '{}' }).then(refreshTabs).catch((error) => showToast(error.message)));
$('#reloadButton').addEventListener('click', () => api('/api/navigation/reload', { method: 'POST', body: '{}' }).then(refreshTabs).catch((error) => showToast(error.message)));

function renderSearchResults(data) {
  $('#searchHeading').textContent = `Results for “${data.query}”`;
  const container = $('#searchResults');
  container.replaceChildren();
  if (!data.results.length) {
    const note = document.createElement('p'); note.className = 'empty-note'; note.textContent = 'No results were returned.'; container.append(note);
  }
  for (const item of data.results) {
    const article = document.createElement('article'); article.className = 'search-result';
    const title = document.createElement('button'); title.className = 'result-title'; title.textContent = item.title;
    title.addEventListener('click', () => api('/api/open-result', { method: 'POST', body: JSON.stringify({ url: item.url }) }).then(() => { $('#searchPanel').classList.add('hidden'); refreshTabs(); }).catch((error) => showToast(error.message)));
    const url = document.createElement('p'); url.className = 'result-url'; url.textContent = item.url;
    const content = document.createElement('p'); content.className = 'result-content'; content.textContent = item.content;
    article.append(title, url, content);
    container.append(article);
  }
  $('#searchPanel').classList.remove('hidden');
  $('#pageStatus').textContent = `${data.results.length} search results`;
}
$('#closeSearchButton').addEventListener('click', () => $('#searchPanel').classList.add('hidden'));

$('#bookmarkButton').addEventListener('click', async () => {
  try { await api('/api/bookmarks', { method: 'POST', body: '{}' }); await refreshBookmarks(); showToast('Bookmark saved.'); }
  catch (error) { showToast(error.message); }
});

function renderSavedList(container, items, kind) {
  container.replaceChildren();
  if (!items.length) {
    const note = document.createElement('p'); note.className = 'empty-note'; note.textContent = kind === 'bookmark' ? 'No bookmarks saved.' : 'No browsing history yet.'; container.append(note); return;
  }
  for (const item of items.slice(0, 120)) {
    const row = document.createElement('div'); row.className = 'saved-item';
    const open = document.createElement('button'); open.className = 'saved-open';
    const name = document.createElement('strong'); name.textContent = item.title || item.url;
    const url = document.createElement('span'); url.textContent = item.url;
    const date = document.createElement('small'); date.textContent = new Date(item.timestamp || item.createdAt).toLocaleString();
    open.append(name, url, date);
    open.addEventListener('click', () => {
      if (item.url.startsWith('search:')) { addressInput.value = item.url.slice(7); void navigate(addressInput.value); }
      else { addressInput.value = item.url; void navigate(item.url); }
    });
    row.append(open);
    if (kind === 'bookmark') {
      const remove = document.createElement('button'); remove.className = 'remove-button'; remove.textContent = '×'; remove.title = 'Remove bookmark';
      remove.addEventListener('click', async () => { try { await api(`/api/bookmarks/${item.id}`, { method: 'DELETE' }); await refreshBookmarks(); } catch (error) { showToast(error.message); } });
      row.append(remove);
    }
    container.append(row);
  }
}

async function refreshBookmarks() {
  const data = await api('/api/bookmarks');
  $('#bookmarkCount').textContent = data.bookmarks.length;
  renderSavedList($('#bookmarkList'), data.bookmarks, 'bookmark');
}
async function refreshHistory() {
  const data = await api('/api/history');
  renderSavedList($('#historyList'), data.history, 'history');
}

for (const tab of document.querySelectorAll('.sidebar-tab')) {
  tab.addEventListener('click', () => {
    document.querySelectorAll('.sidebar-tab').forEach((item) => item.classList.remove('selected'));
    tab.classList.add('selected');
    document.querySelectorAll('.sidebar-content').forEach((item) => item.classList.add('hidden'));
    $(`#${tab.dataset.panel}`).classList.remove('hidden');
  });
}
$('#clearHistoryButton').addEventListener('click', async () => {
  if (!confirm('Clear NightBrowse browsing history?')) return;
  try { await api('/api/history', { method: 'DELETE' }); await refreshHistory(); showToast('History cleared.'); }
  catch (error) { showToast(error.message); }
});

function screenPoint(event) {
  const rect = screen.getBoundingClientRect();
  const scale = Math.min(rect.width / VIEWPORT.width, rect.height / VIEWPORT.height);
  const width = VIEWPORT.width * scale; const height = VIEWPORT.height * scale;
  const offsetX = (rect.width - width) / 2; const offsetY = (rect.height - height) / 2;
  const x = (event.clientX - rect.left - offsetX) / scale;
  const y = (event.clientY - rect.top - offsetY) / scale;
  if (x < 0 || y < 0 || x > VIEWPORT.width || y > VIEWPORT.height) return null;
  return { x: Math.round(x), y: Math.round(y) };
}
screen.addEventListener('pointerdown', (event) => {
  screen.focus();
  const point = screenPoint(event);
  if (point) sendInput({ type: 'click', ...point, button: event.button === 2 ? 'right' : event.button === 1 ? 'middle' : 'left' });
});
screen.addEventListener('contextmenu', (event) => event.preventDefault());
screen.addEventListener('pointermove', (event) => {
  const point = screenPoint(event);
  if (point) sendInput({ type: 'move', ...point });
});
screen.addEventListener('wheel', (event) => {
  event.preventDefault(); sendInput({ type: 'wheel', deltaX: event.deltaX, deltaY: event.deltaY });
}, { passive: false });
screen.addEventListener('keydown', (event) => {
  if (event.key.length === 1 && !event.ctrlKey && !event.altKey && !event.metaKey) {
    event.preventDefault(); sendInput({ type: 'text', text: event.key }); return;
  }
  const key = event.key === ' ' ? 'Space' : event.key === 'Esc' ? 'Escape' : event.key;
  const modifiers = [];
  if (event.ctrlKey) modifiers.push('Control');
  if (event.shiftKey) modifiers.push('Shift');
  if (event.altKey) modifiers.push('Alt');
  if (event.metaKey) modifiers.push('Meta');
  if (['Enter', 'Tab', 'Escape', 'Backspace', 'Delete', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown', 'Space', 'F5'].includes(key) || /^[a-zA-Z0-9]$/.test(key)) {
    event.preventDefault(); sendInput({ type: 'key', key, modifiers });
  }
});

$('#securityButton').addEventListener('click', async () => {
  $('#securityPanel').classList.toggle('hidden');
  if (!$('#securityPanel').classList.contains('hidden')) await refreshObservations();
});
$('#closeSecurityButton').addEventListener('click', () => $('#securityPanel').classList.add('hidden'));

async function uploadEvidence(file) {
  if (!file) return '';
  const allowed = ['image/png', 'image/jpeg', 'image/webp'];
  if (!allowed.includes(file.type) || file.size > 5 * 1024 * 1024) throw new Error('Screenshot must be PNG, JPEG or WebP and smaller than 5 MB.');
  const response = await fetch('/api/security/evidence', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': file.type }, body: file });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'Screenshot upload failed.');
  return result.evidenceFile;
}

$('#observationForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  const status = $('#observationStatus'); status.textContent = 'Saving…';
  try {
    const evidenceFile = await uploadEvidence($('#evidenceImage').files[0]);
    const body = {
      website: $('#testWebsite').value,
      category: $('#testCategory').value,
      expected: $('#expectedResult').value,
      observed: $('#observedResult').value,
      approvalReference: $('#approvalReference').value,
      notes: $('#testNotes').value,
      evidenceFile
    };
    const result = await api('/api/security/observations', { method: 'POST', body: JSON.stringify(body) });
    status.textContent = `Saved. Result: ${result.observation.result}.`;
    $('#observationForm').reset();
    await refreshObservations();
    showToast('Security observation saved.');
  } catch (error) { status.textContent = error.message; }
});

async function refreshObservations() {
  const data = await api('/api/security/observations');
  const list = $('#observationList');
  list.replaceChildren();
  if (!data.observations.length) {
    const empty = document.createElement('p'); empty.className = 'empty-note'; empty.textContent = 'No observations recorded yet.'; list.append(empty); return;
  }
  for (const observation of data.observations) {
    const card = document.createElement('article'); card.className = 'observation-item';
    const title = document.createElement('strong'); title.textContent = observation.website;
    const result = document.createElement('span'); result.className = `result-pill ${observation.result}`; result.textContent = observation.result.toUpperCase();
    const meta = document.createElement('p'); meta.className = 'observation-meta'; meta.textContent = `${observation.category || 'Unspecified category'} · expected ${observation.expected} · observed ${observation.observed} · ${new Date(observation.recordedAt).toLocaleString()}`;
    const note = document.createElement('p'); note.className = 'observation-notes'; note.textContent = observation.notes || `Approval: ${observation.approvalReference}`;
    card.append(title, result, meta, note);
    if (observation.evidenceFile) {
      const link = document.createElement('a'); link.href = observation.evidenceFile; link.target = '_blank'; link.rel = 'noopener noreferrer'; link.textContent = 'View attached screenshot'; card.append(link);
    }
    list.append(card);
  }
}
$('#refreshObservationsButton').addEventListener('click', () => refreshObservations().catch((error) => showToast(error.message)));
$('#exportReportButton').addEventListener('click', async () => {
  try {
    const response = await fetch('/api/security/export', { credentials: 'same-origin' });
    if (!response.ok) throw new Error('Could not export report.');
    const payload = await response.json();
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a'); link.href = url; link.download = 'nightbrowse-security-report.json'; link.click();
    URL.revokeObjectURL(url);
  } catch (error) { showToast(error.message); }
});

checkSession();
