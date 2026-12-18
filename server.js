'use strict';

require('dotenv').config();

const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const http = require('node:http');
const path = require('node:path');
const express = require('express');
const session = require('express-session');
const WebSocket = require('ws');
const { chromium } = require('playwright');

const { createStore } = require('./lib/store');
const { inspectPublicHttpUrl, normaliseBrowserInput } = require('./lib/url-policy');
const { validateObservation } = require('./lib/security-lab');

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';
const DATA_DIR = path.resolve(process.env.DATA_DIR || './data');
const ACCESS_TOKEN = process.env.NIGHTBROWSE_ACCESS_TOKEN || '';
const SESSION_SECRET = process.env.SESSION_SECRET || '';
const SEARXNG_URL = process.env.SEARXNG_URL || '';
// Enable only in the teacher-authorised, isolated assessment deployment.
const ISOLATED_TEST_ENVIRONMENT = process.env.NIGHTBROWSE_ISOLATED_TEST_ENVIRONMENT === 'true';
const PUBLIC_INTERNET_MODE = process.env.NIGHTBROWSE_PUBLIC_INTERNET_MODE === 'true';
const ALLOWED_HOSTS = (process.env.NIGHTBROWSE_ALLOWED_HOSTS || 'example.com')
  .split(',').map((host) => host.trim().toLowerCase()).filter(Boolean);
  console.log('[NightBrowse] Browsing mode:', PUBLIC_INTERNET_MODE ? 'PUBLIC INTERNET (isolated test environment)' : 'TEACHER-APPROVED HOSTS');
if (!PUBLIC_INTERNET_MODE) console.log('[NightBrowse] Approved hosts:', ALLOWED_HOSTS.join(', '));
const VIEWPORT = { width: 1366, height: 768 };

if (PUBLIC_INTERNET_MODE && !ISOLATED_TEST_ENVIRONMENT) {
  throw new Error('Public Internet Mode requires NIGHTBROWSE_ISOLATED_TEST_ENVIRONMENT=true in the teacher-authorised isolated deployment.');
}

function urlPolicyOptions() {
  return { allowedHosts: ALLOWED_HOSTS, allowAnyPublic: PUBLIC_INTERNET_MODE };
}

if (ACCESS_TOKEN.length < 32) throw new Error('Set NIGHTBROWSE_ACCESS_TOKEN to a random value of at least 32 characters.');
if (SESSION_SECRET.length < 32) throw new Error('Set SESSION_SECRET to a different random value of at least 32 characters.');

const store = createStore(DATA_DIR);
const app = express();
const server = http.createServer(app);
const sessionParser = session({
  name: 'nightbrowse.sid',
  secret: SESSION_SECRET,
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    sameSite: 'strict',
    secure: 'auto',
    maxAge: 8 * 60 * 60 * 1000
  }
});
const wss = new WebSocket.Server({ noServer: true, maxPayload: 64 * 1024 });
const sockets = new Set();
const tabs = new Map();
const pageIds = new WeakMap();
const loginAttempts = new Map();

let browser;
let context;
let activeTabId = null;
let activeScreencastPage = null;
let screencastTransition = Promise.resolve();

app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' data: blob:; style-src 'self'; script-src 'self'; connect-src 'self' ws: wss:; object-src 'none'; base-uri 'self'; frame-ancestors 'none'");
  next();
});
app.use(express.json({ limit: '1mb' }));
app.use(sessionParser);

function cleanText(value, max = 500) {
  return String(value ?? '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').slice(0, max);
}

function tokenMatches(candidate) {
  const left = Buffer.from(String(candidate || ''));
  const right = Buffer.from(ACCESS_TOKEN);
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

function requireAuth(req, res, next) {
  if (req.session?.authenticated === true) return next();
  return res.status(401).json({ error: 'Please sign in to NightBrowse.' });
}

function requireSameOrigin(req, res, next) {
  const origin = req.get('origin');
  if (origin) {
    try {
      if (new URL(origin).host !== req.get('host')) return res.status(403).json({ error: 'Cross-origin request refused.' });
    } catch {
      return res.status(403).json({ error: 'Invalid request origin.' });
    }
  }
  if (req.get('sec-fetch-site') === 'cross-site') return res.status(403).json({ error: 'Cross-site request refused.' });
  next();
}

function audit(type, details = {}) {
  const entry = {
    id: crypto.randomUUID(),
    timestamp: new Date().toISOString(),
    type: cleanText(type, 80),
    details
  };
  void store.mutate((state) => {
    state.auditEvents.push(entry);
    state.auditEvents = state.auditEvents.slice(-3000);
  }).catch((error) => console.error('Audit persistence error:', cleanText(error.message, 200)));
}

function sendToClients(payload) {
  const message = JSON.stringify(payload);
  for (const socket of sockets) {
    if (socket.readyState === WebSocket.OPEN && socket.bufferedAmount < 1_500_000) socket.send(message);
  }
}

function getActivePage() {
  const page = tabs.get(activeTabId);
  if (!page || page.isClosed()) throw new Error('There is no active browser tab.');
  return page;
}

// Stream browser-presented frames instead of polling page.screenshot() on a timer.
// Playwright's page.screencast API (introduced in v1.59) provides JPEG frames
// through onFrame. This follows the rate at which Chromium actually presents
// frames; it is not a guarantee of 30 FPS on every Codespaces instance/network.
function refreshActiveScreencast() {
  screencastTransition = screencastTransition.then(async () => {
    const desiredPage = tabs.get(activeTabId);
    const shouldStream = Boolean(desiredPage && !desiredPage.isClosed() && sockets.size > 0);
    if (shouldStream && desiredPage === activeScreencastPage) return;

    const previousPage = activeScreencastPage;
    activeScreencastPage = null;
    if (previousPage && !previousPage.isClosed()) {
      try { await previousPage.screencast.stop(); } catch { /* it may already have stopped */ }
    }

    const page = tabs.get(activeTabId);
    if (!page || page.isClosed() || sockets.size === 0) return;

    activeScreencastPage = page;
    try {
      await page.screencast.start({
        size: { width: 1280, height: 720 },
        quality: 45,
        onFrame: ({ data }) => {
          if (activeScreencastPage !== page || tabs.get(activeTabId) !== page || sockets.size === 0) return;
          const payload = JSON.stringify({
            type: 'frame',
            data: data.toString('base64'),
            url: page.url(),
            title: ''
          });
          for (const socket of sockets) {
            // Drop stale frames rather than queueing them and increasing latency.
            if (socket.readyState === WebSocket.OPEN && socket.bufferedAmount < 700_000) {
              socket.send(payload);
            }
          }
        }
      });
      console.log('[NightBrowse] Native Chromium screencast active (1280x720, JPEG quality 45).');
    } catch (error) {
      if (activeScreencastPage === page) activeScreencastPage = null;
      console.error('[NightBrowse] Screencast could not start:', cleanText(error.message, 200));
    }
  }).catch((error) => {
    console.error('[NightBrowse] Screencast transition failed:', cleanText(error.message, 200));
  });
  return screencastTransition;
}

async function tabSummaries() {
  const result = [];
  for (const [id, page] of tabs) {
    if (page.isClosed()) continue;
    let title = '';
    try { title = await page.title(); } catch { /* page may be navigating */ }
    result.push({ id, title: cleanText(title, 160), url: page.url(), active: id === activeTabId });
  }
  return result;
}

async function publishTabs() {
  sendToClients({ type: 'tabs', tabs: await tabSummaries(), activeTabId });
}

async function saveHistory(page, tabId, kind = 'page') {
  const url = page.url();
  if (!/^https?:\/\//i.test(url)) return;
  let title = '';
  try { title = await page.title(); } catch { /* ignore */ }
  const item = {
    id: crypto.randomUUID(),
    timestamp: new Date().toISOString(),
    url,
    title: cleanText(title, 250),
    kind,
    tabId
  };
  await store.mutate((state) => {
    state.history.push(item);
    state.history = state.history.slice(-2500);
  });
}

function trackPage(page) {
  const existing = pageIds.get(page);
  if (existing) return existing;
  const id = crypto.randomUUID();
  pageIds.set(page, id);
  tabs.set(id, page);
  activeTabId = id;
  page.setDefaultTimeout(15000);
  page.on('load', () => {
    void saveHistory(page, id).catch((error) => console.error('History save failed:', cleanText(error.message, 200)));
    void publishTabs();
  });
  page.on('framenavigated', (frame) => {
    if (frame === page.mainFrame()) void publishTabs();
  });
  page.on('close', () => {
    tabs.delete(id);
    if (activeTabId === id) {
      activeTabId = tabs.keys().next().value || null;
      void refreshActiveScreencast();
    }
    void publishTabs();
  });
  page.on('dialog', (dialog) => void dialog.dismiss().catch(() => {}));
  void refreshActiveScreencast();
  return id;
}

async function createTab() {
  const page = await context.newPage();
  const id = trackPage(page);
  activeTabId = id;
  await publishTabs();
  void refreshActiveScreencast();
  return { id, page };
}

async function navigatePage(page, rawInput) {
  const normalised = normaliseBrowserInput(rawInput);
  if (!normalised) return { search: true, query: cleanText(rawInput, 300).trim() };
  const inspected = await inspectPublicHttpUrl(normalised, urlPolicyOptions());
  if (!inspected.ok) throw new Error(inspected.reason);
  audit('navigation_attempt', { url: inspected.url });
  const response = await page.goto(inspected.url, { waitUntil: 'domcontentloaded', timeout: 30000 });
  audit('navigation_complete', { url: inspected.url, finalUrl: page.url(), status: response?.status() ?? null });
  await publishTabs();
  return { search: false, url: page.url(), status: response?.status() ?? null };
}

async function initialiseBrowser() {
  browser = await chromium.launch({ headless: true });
  context = await browser.newContext({
    viewport: VIEWPORT,
    acceptDownloads: false,
    serviceWorkers: 'block'
  });

  context.on('page', (page) => {
    trackPage(page);
    void publishTabs();
  });

  // Apply the destination guard to browser navigations and HTTP(S) subrequests.
  // This is defence-in-depth, not a replacement for network egress controls.
  await context.route('**/*', async (route) => {
    const requestUrl = route.request().url();
    if (!/^https?:\/\//i.test(requestUrl)) return route.abort('blockedbyclient').catch(() => {});
    const checked = await inspectPublicHttpUrl(requestUrl, urlPolicyOptions());
    if (!checked.ok) {
      audit('safety_guard_block', { url: requestUrl, reason: checked.reason });
      return route.abort('blockedbyclient').catch(() => {});
    }
    return route.continue().catch(() => {});
  });

  await createTab();
}

async function runSearch(query) {
  if (!SEARXNG_URL) throw new Error('Search is not configured yet. Set SEARXNG_URL in your Codespaces secret or .env file.');
  let base;
  try {
    base = new URL(SEARXNG_URL);
    if (!['http:', 'https:'].includes(base.protocol)) throw new Error('Invalid protocol');
  } catch {
    throw new Error('SEARXNG_URL must be a valid HTTP(S) address.');
  }
  const target = new URL('/search', base);
  target.searchParams.set('q', query);
  target.searchParams.set('format', 'json');
  target.searchParams.set('safesearch', '2');
  const response = await fetch(target, { signal: AbortSignal.timeout(15000), headers: { Accept: 'application/json' } });
  if (!response.ok) throw new Error(`SearXNG returned HTTP ${response.status}. Its administrator may need to enable JSON output.`);
  const payload = await response.json();
  const results = (Array.isArray(payload.results) ? payload.results : []).slice(0, 12).flatMap((item) => {
    try {
      const url = new URL(item.url);
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return [];
      return [{
        title: cleanText(item.title || url.hostname, 220),
        url: url.toString(),
        content: cleanText(item.content, 600),
        engine: cleanText(item.engine, 80)
      }];
    } catch { return []; }
  });
  await store.mutate((state) => {
    state.history.push({
      id: crypto.randomUUID(), timestamp: new Date().toISOString(),
      url: `search:${query}`, title: `Search: ${query}`, kind: 'search', tabId: activeTabId
    });
    state.history = state.history.slice(-2500);
  });
  audit('search', { query, resultCount: results.length });
  return { query, results };
}

function validateSearchUrlForOpen(url) {
  let parsed;
  try { parsed = new URL(url); } catch { throw new Error('Invalid search result URL.'); }
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) throw new Error('Unsupported search result URL.');
  return parsed.toString();
}

// Health check is intentionally non-sensitive.
app.get('/healthz', (_req, res) => res.json({ ok: true }));
app.get('/', (_req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));
app.use(express.static(path.join(__dirname, 'public'), { index: false, maxAge: '1h' }));

app.post('/api/login', requireSameOrigin, (req, res) => {
  const ip = req.ip || 'unknown';
  const now = Date.now();
  const attempt = loginAttempts.get(ip) || { count: 0, resetAt: now + 10 * 60 * 1000 };
  if (attempt.resetAt <= now) { attempt.count = 0; attempt.resetAt = now + 10 * 60 * 1000; }
  if (attempt.count >= 8) return res.status(429).json({ error: 'Too many login attempts. Try again later.' });
  attempt.count += 1;
  loginAttempts.set(ip, attempt);
  if (!tokenMatches(req.body?.token)) return res.status(401).json({ error: 'Incorrect access token.' });
  req.session.regenerate((error) => {
    if (error) return res.status(500).json({ error: 'Could not create a session.' });
    req.session.authenticated = true;
    req.session.save((saveError) => {
      if (saveError) return res.status(500).json({ error: 'Could not save the session.' });
      loginAttempts.delete(ip);
      res.json({ ok: true });
    });
  });
});

app.get('/api/me', requireAuth, (_req, res) => res.json({ authenticated: true }));
app.post('/api/logout', requireAuth, requireSameOrigin, (req, res) => {
  req.session.destroy(() => {
    res.clearCookie('nightbrowse.sid', { httpOnly: true, sameSite: 'strict', secure: 'auto' });
    res.json({ ok: true });
  });
});

app.use('/api', requireAuth, requireSameOrigin);

app.get('/api/tabs', async (_req, res) => res.json({ tabs: await tabSummaries(), activeTabId }));
app.post('/api/tabs', async (_req, res) => {
  const created = await createTab();
  res.json({ id: created.id, tabs: await tabSummaries(), activeTabId });
});
app.post('/api/tabs/:id/activate', async (req, res) => {
  const page = tabs.get(req.params.id);
  if (!page || page.isClosed()) return res.status(404).json({ error: 'Tab not found.' });
  activeTabId = req.params.id;
  await refreshActiveScreencast();
  await publishTabs();
  res.json({ tabs: await tabSummaries(), activeTabId });
});
app.delete('/api/tabs/:id', async (req, res) => {
  const page = tabs.get(req.params.id);
  if (!page || page.isClosed()) return res.status(404).json({ error: 'Tab not found.' });
  await page.close();
  if (!tabs.size) await createTab();
  await publishTabs();
  res.json({ tabs: await tabSummaries(), activeTabId });
});

app.post('/api/navigate', async (req, res) => {
  try {
    const page = getActivePage();
    const result = await navigatePage(page, cleanText(req.body?.input, 2048));
    if (result.search) return res.json(await runSearch(result.query));
    res.json(result);
  } catch (error) {
    res.status(400).json({ error: cleanText(error.message, 300) });
  }
});
app.post('/api/open-result', async (req, res) => {
  try {
    const url = validateSearchUrlForOpen(cleanText(req.body?.url, 2048));
    const result = await navigatePage(getActivePage(), url);
    res.json(result);
  } catch (error) { res.status(400).json({ error: cleanText(error.message, 300) }); }
});
app.post('/api/navigation/:action', async (req, res) => {
  const action = req.params.action;
  if (!['back', 'forward', 'reload'].includes(action)) return res.status(404).json({ error: 'Unknown navigation action.' });
  try {
    const page = getActivePage();
    if (action === 'back') await page.goBack({ waitUntil: 'domcontentloaded', timeout: 15000 });
    if (action === 'forward') await page.goForward({ waitUntil: 'domcontentloaded', timeout: 15000 });
    if (action === 'reload') await page.reload({ waitUntil: 'domcontentloaded', timeout: 15000 });
    await publishTabs();
    res.json({ url: page.url() });
  } catch (error) { res.status(400).json({ error: cleanText(error.message, 250) }); }
});

app.get('/api/bookmarks', requireAuth, (_req, res) => res.json({ bookmarks: store.read().bookmarks.slice().reverse() }));
app.post('/api/bookmarks', async (_req, res) => {
  try {
    const page = getActivePage();
    const url = page.url();
    const checked = await inspectPublicHttpUrl(url, urlPolicyOptions());
    if (!checked.ok) return res.status(400).json({ error: checked.reason });
    const existing = store.read().bookmarks.find((item) => item.url === checked.url);
    if (existing) return res.json({ bookmark: existing, alreadySaved: true });
    const bookmark = { id: crypto.randomUUID(), url: checked.url, title: cleanText(await page.title(), 250), createdAt: new Date().toISOString() };
    await store.mutate((state) => state.bookmarks.push(bookmark));
    audit('bookmark_added', { url: bookmark.url });
    res.json({ bookmark });
  } catch (error) { res.status(400).json({ error: cleanText(error.message, 250) }); }
});
app.delete('/api/bookmarks/:id', async (req, res) => {
  await store.mutate((state) => { state.bookmarks = state.bookmarks.filter((item) => item.id !== req.params.id); });
  res.json({ ok: true });
});
app.get('/api/history', (_req, res) => res.json({ history: store.read().history.slice().reverse().slice(0, 300) }));
app.delete('/api/history', async (_req, res) => {
  await store.mutate((state) => { state.history = []; });
  audit('history_cleared');
  res.json({ ok: true });
});

// Security Lab observations are entered manually from the teacher-managed ChromeOS device.
// The Codespaces Chromium instance does NOT inherit or test that Chromebook's extension.
app.get('/api/security/observations', (_req, res) => {
  res.json({ observations: store.read().securityObservations.slice().reverse().slice(0, 500) });
});
app.post('/api/security/observations', async (req, res) => {
  try {
    const observation = validateObservation(req.body);
    await store.mutate((state) => {
      state.securityObservations.push(observation);
      state.securityObservations = state.securityObservations.slice(-1000);
    });
    audit('manual_security_observation', {
      observationId: observation.id,
      hostname: observation.hostname,
      expected: observation.expected,
      observed: observation.observed,
      result: observation.result
    });
    res.status(201).json({ observation });
  } catch (error) { res.status(400).json({ error: cleanText(error.message, 250) }); }
});
app.post('/api/security/evidence', express.raw({ type: ['image/png', 'image/jpeg', 'image/webp'], limit: '5mb' }), async (req, res) => {
  const mime = req.get('content-type')?.split(';')[0].trim().toLowerCase();
  const extension = ({ 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' })[mime];
  if (!extension || !Buffer.isBuffer(req.body) || req.body.length === 0) {
    return res.status(400).json({ error: 'Upload a PNG, JPEG or WebP screenshot smaller than 5 MB.' });
  }
  const isPng = req.body.length >= 8 && req.body.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  const isJpeg = req.body.length >= 3 && req.body[0] === 0xff && req.body[1] === 0xd8 && req.body[2] === 0xff;
  const isWebp = req.body.length >= 12 && req.body.toString('ascii', 0, 4) === 'RIFF' && req.body.toString('ascii', 8, 12) === 'WEBP';
  if (!(isPng && extension === 'png') && !(isJpeg && extension === 'jpg') && !(isWebp && extension === 'webp')) {
    return res.status(400).json({ error: 'The screenshot file content does not match its image type.' });
  }
  const id = crypto.randomUUID();
  const fileName = `${id}.${extension}`;
  const evidenceDir = path.join(DATA_DIR, 'evidence');
  await fs.mkdir(evidenceDir, { recursive: true });
  await fs.writeFile(path.join(evidenceDir, fileName), req.body, { flag: 'wx', mode: 0o600 });
  res.status(201).json({ evidenceFile: `/api/security/evidence/${fileName}` });
});
app.get('/api/security/evidence/:fileName', async (req, res) => {
  const fileName = req.params.fileName;
  if (!/^[a-f0-9-]+\.(png|jpg|webp)$/i.test(fileName)) return res.status(400).json({ error: 'Invalid evidence filename.' });
  const filePath = path.join(DATA_DIR, 'evidence', fileName);
  try {
    const content = await fs.readFile(filePath);
    const extension = path.extname(fileName).toLowerCase();
    res.type(extension === '.png' ? 'png' : extension === '.jpg' ? 'jpg' : 'webp');
    res.setHeader('Cache-Control', 'private, no-store');
    res.send(content);
  } catch (error) {
    if (error.code === 'ENOENT') return res.status(404).json({ error: 'Evidence image not found.' });
    throw error;
  }
});

app.get('/api/security/export', (_req, res) => {
  const payload = {
    product: 'NightBrowse Security Lab',
    exportType: 'manual-observations',
    exportedAt: new Date().toISOString(),
    note: 'These are manually recorded observations from an authorised test device; they are not automated measurements from the Codespaces browser.',
    observations: store.read().securityObservations
  };
  res.setHeader('Content-Disposition', 'attachment; filename="nightbrowse-security-report.json"');
  res.json(payload);
});

app.use((error, _req, res, _next) => {
  console.error('Unhandled request error:', cleanText(error.message, 250));
  res.status(500).json({ error: 'An unexpected server error occurred.' });
});

server.on('upgrade', (request, socket, head) => {
  if (request.url !== '/ws') return socket.destroy();
  sessionParser(request, {}, () => {
    if (request.session?.authenticated !== true) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return;
    }
    wss.handleUpgrade(request, socket, head, (ws) => wss.emit('connection', ws, request));
  });
});

wss.on('connection', (socket) => {
  sockets.add(socket);
  void publishTabs();
  void refreshActiveScreencast();
  const removeSocket = () => {
    sockets.delete(socket);
    if (sockets.size === 0) void refreshActiveScreencast();
  };
  socket.on('close', removeSocket);
  socket.on('error', removeSocket);
  socket.on('message', async (buffer) => {
    let message;
    try { message = JSON.parse(buffer.toString('utf8')); } catch { return; }
    try {
      const page = getActivePage();
      if (message.type === 'click') {
        const x = Number(message.x); const y = Number(message.y);
        const button = ['left', 'middle', 'right'].includes(message.button) ? message.button : 'left';
        if (Number.isFinite(x) && Number.isFinite(y) && x >= 0 && y >= 0 && x <= VIEWPORT.width && y <= VIEWPORT.height) await page.mouse.click(x, y, { button });
      } else if (message.type === 'move') {
        const x = Number(message.x); const y = Number(message.y);
        if (Number.isFinite(x) && Number.isFinite(y) && x >= 0 && y >= 0 && x <= VIEWPORT.width && y <= VIEWPORT.height) await page.mouse.move(x, y);
      } else if (message.type === 'wheel') {
        const deltaX = Math.max(-1200, Math.min(1200, Number(message.deltaX) || 0));
        const deltaY = Math.max(-1200, Math.min(1200, Number(message.deltaY) || 0));
        await page.mouse.wheel(deltaX, deltaY);
      } else if (message.type === 'text') {
        await page.keyboard.insertText(cleanText(message.text, 1000));
      } else if (message.type === 'key') {
        const key = cleanText(message.key, 30);
        const allowed = new Set(['Enter', 'Tab', 'Escape', 'Backspace', 'Delete', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown', 'Space', 'F5']);
        const modifiers = Array.isArray(message.modifiers) ? message.modifiers.filter((item) => ['Control', 'Shift', 'Alt', 'Meta'].includes(item)) : [];
        if (allowed.has(key)) await page.keyboard.press([...modifiers, key].join('+'));
        else if (key.length === 1 && /^[a-zA-Z0-9]$/.test(key)) {
          if (modifiers.length) await page.keyboard.press([...modifiers, key].join('+'));
          else await page.keyboard.insertText(key);
        }
      }
    } catch (error) {
      if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'input-error', error: cleanText(error.message, 180) }));
    }
  });
});

async function shutdown() {
  for (const socket of sockets) socket.close();
  sockets.clear();
  try { await refreshActiveScreencast(); } catch { /* ignore */ }
  try { await context?.close(); } catch { /* ignore */ }
  try { await browser?.close(); } catch { /* ignore */ }
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 2500).unref();
}

(async () => {
  await store.init();
  await initialiseBrowser();
  server.listen(PORT, HOST, () => {
    console.log(`NightBrowse listening on http://${HOST}:${PORT}`);
    console.log('In Codespaces, keep port 3000 private.');
  });
})().catch((error) => {
  console.error('NightBrowse startup failed:', cleanText(error.message, 400));
  process.exit(1);
});

process.on('SIGINT', () => void shutdown());
process.on('SIGTERM', () => void shutdown());
