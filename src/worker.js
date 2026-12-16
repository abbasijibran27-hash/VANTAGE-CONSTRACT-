// Vantage Construct — API for code-protected client site updates.
// Static files are served from ./public; only /api/* reaches this code.

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const CODE_RE = /^VC-[A-Z0-9]{4}-[A-Z0-9]{4}$/;
const MAX_PHOTOS = 8;
const MAX_PHOTO_BYTES = 1.5 * 1024 * 1024;

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status,
  headers: {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  },
});

function random(n) {
  const bytes = crypto.getRandomValues(new Uint8Array(n));
  return Array.from(bytes, (b) => ALPHABET[b % ALPHABET.length]).join('');
}
const newCode = () => `VC-${random(4)}-${random(4)}`;
const normCode = (c) => String(c || '').toUpperCase().replace(/\s+/g, '');
const text = (v, max) => String(v == null ? '' : v).trim().slice(0, max);
const list = (v, maxItems, maxLen) =>
  (Array.isArray(v) ? v : String(v || '').split('\n'))
    .map((x) => text(x, maxLen)).filter(Boolean).slice(0, maxItems);

async function sameSecret(a, b) {
  const enc = new TextEncoder();
  const [x, y] = await Promise.all([
    crypto.subtle.digest('SHA-256', enc.encode(String(a))),
    crypto.subtle.digest('SHA-256', enc.encode(String(b))),
  ]);
  const A = new Uint8Array(x), B = new Uint8Array(y);
  let diff = 0;
  for (let i = 0; i < A.length; i++) diff |= A[i] ^ B[i];
  return diff === 0;
}

// Simple per-isolate rate limit (best effort).
const hits = new Map();
function limited(key, max) {
  const now = Date.now();
  const arr = (hits.get(key) || []).filter((t) => now - t < 60000);
  arr.push(now);
  hits.set(key, arr);
  if (hits.size > 5000) hits.clear();
  return arr.length > max;
}

async function readJSON(req, maxBytes) {
  const declared = Number(req.headers.get('content-length') || 0);
  if (declared > maxBytes) throw new HttpError(413, 'Request too large');
  const body = await req.text();
  if (body.length > maxBytes) throw new HttpError(413, 'Request too large');
  try { return JSON.parse(body || '{}'); } catch { throw new HttpError(400, 'Invalid JSON'); }
}

const summary = (s) => ({
  name: text(s.name, 80), client: text(s.client, 60),
  n: (s.entries || []).length,
  last: (s.entries || []).reduce((m, e) => (e.date > m ? e.date : m), ''),
});

async function saveSite(env, s) {
  s.updatedAt = new Date().toISOString();
  await env.SITE.put('site:' + s.code, JSON.stringify(s), { metadata: summary(s) });
}

function publicView(s) {
  return {
    name: s.name, client: s.client, location: s.location,
    entries: (s.entries || []).map((e) => ({
      id: e.id, date: e.date, at: e.at, title: e.title, progress: e.progress,
      weather: e.weather, workers: e.workers, done: e.done, pending: e.pending,
      note: e.note, videos: e.videos, photos: e.photos,
    })),
  };
}

function decodePhoto(dataUrl) {
  const m = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl || ''));
  if (!m) throw new HttpError(400, 'Photos must be JPG, PNG or WEBP images');
  const bin = atob(m[2]);
  if (bin.length > MAX_PHOTO_BYTES) throw new HttpError(413, 'A photo is larger than 1.5 MB');
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return { type: m[1], bytes };
}

async function adminRoutes(req, env, path) {
  const method = req.method;
  let m;

  if (path === '/api/admin/sites' && method === 'GET') {
    const out = [];
    let cursor;
    do {
      const page = await env.SITE.list({ prefix: 'site:', cursor });
      for (const k of page.keys) out.push({ code: k.name.slice(5), ...(k.metadata || {}) });
      cursor = page.list_complete ? undefined : page.cursor;
    } while (cursor);
    return json({ sites: out });
  }

  if (path === '/api/admin/sites' && method === 'POST') {
    const b = await readJSON(req, 4000);
    const name = text(b.name, 80);
    if (name.length < 2) throw new HttpError(400, 'Project name is required');
    let code;
    for (let i = 0; i < 6; i++) {
      code = newCode();
      if (!(await env.SITE.get('site:' + code))) break;
    }
    const site = { code, name, client: text(b.client, 60), location: text(b.location, 80), createdAt: new Date().toISOString(), entries: [] };
    await saveSite(env, site);
    return json({ site }, 201);
  }

  if ((m = path.match(/^\/api\/admin\/sites\/(VC-[A-Z0-9]{4}-[A-Z0-9]{4})$/))) {
    const key = 'site:' + m[1];
    const site = await env.SITE.get(key, 'json');
    if (!site) throw new HttpError(404, 'Not found');
    if (method === 'GET') return json({ site });
    if (method === 'DELETE') {
      for (const e of site.entries || []) for (const id of e.photos || []) await env.SITE.delete('ph:' + id);
      await env.SITE.delete(key);
      return json({ ok: true });
    }
  }

  if ((m = path.match(/^\/api\/admin\/sites\/(VC-[A-Z0-9]{4}-[A-Z0-9]{4})\/entries$/)) && method === 'POST') {
    const site = await env.SITE.get('site:' + m[1], 'json');
    if (!site) throw new HttpError(404, 'Not found');
    const b = await readJSON(req, 14 * 1024 * 1024);
    const date = text(b.date, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new HttpError(400, 'Date is required');
    const title = text(b.title, 120);
    if (title.length < 3) throw new HttpError(400, 'Title is required');
    const progress = Math.max(0, Math.min(100, Math.round(Number(b.progress) || 0)));
    const videos = list(b.videos, 6, 500).filter((u) => /^https:\/\/[^\s"'<>]+$/i.test(u));
    const photosIn = Array.isArray(b.photos) ? b.photos.slice(0, MAX_PHOTOS) : [];
    const decoded = photosIn.map(decodePhoto);
    const photos = [];
    for (const p of decoded) {
      const id = random(24);
      await env.SITE.put('ph:' + id, p.bytes, { metadata: { type: p.type } });
      photos.push(id);
    }
    const entry = {
      id: random(10), at: new Date().toISOString(), date, title, progress,
      weather: text(b.weather, 40), workers: text(b.workers, 20),
      done: list(b.done, 30, 300), pending: list(b.pending, 30, 300),
      note: text(b.note, 2000), videos, photos,
    };
    site.entries = (site.entries || []).concat(entry);
    await saveSite(env, site);
    return json({ entry }, 201);
  }

  if ((m = path.match(/^\/api\/admin\/sites\/(VC-[A-Z0-9]{4}-[A-Z0-9]{4})\/entries\/([A-Z0-9]{10})$/)) && method === 'DELETE') {
    const site = await env.SITE.get('site:' + m[1], 'json');
    if (!site) throw new HttpError(404, 'Not found');
    const entry = (site.entries || []).find((e) => e.id === m[2]);
    if (!entry) throw new HttpError(404, 'Not found');
    for (const id of entry.photos || []) await env.SITE.delete('ph:' + id);
    site.entries = site.entries.filter((e) => e.id !== m[2]);
    await saveSite(env, site);
    return json({ ok: true });
  }

  throw new HttpError(404, 'Not found');
}

async function api(req, env, url) {
  const path = url.pathname;
  const ip = req.headers.get('cf-connecting-ip') || 'local';

  if (path === '/api/track' && req.method === 'POST') {
    if (limited('t:' + ip, 15)) throw new HttpError(429, 'Too many attempts');
    const b = await readJSON(req, 2000);
    const code = normCode(b.code);
    if (!CODE_RE.test(code)) throw new HttpError(404, 'Not found');
    const site = await env.SITE.get('site:' + code, 'json');
    if (!site) throw new HttpError(404, 'Not found');
    return json(publicView(site));
  }

  const ph = path.match(/^\/api\/photo\/([A-Z0-9]{24})$/);
  if (ph && req.method === 'GET') {
    const { value, metadata } = await env.SITE.getWithMetadata('ph:' + ph[1], { type: 'arrayBuffer' });
    if (!value) return new Response('Not found', { status: 404 });
    return new Response(value, {
      headers: {
        'content-type': (metadata && metadata.type) || 'image/jpeg',
        'cache-control': 'private, max-age=86400',
        'x-content-type-options': 'nosniff',
      },
    });
  }

  if (path.startsWith('/api/admin/')) {
    if (!env.ADMIN_KEY) throw new HttpError(503, 'Admin key is not configured');
    if (limited('a:' + ip, 90)) throw new HttpError(429, 'Too many requests');
    const auth = req.headers.get('authorization') || '';
    const key = auth.startsWith('Bearer ') ? auth.slice(7) : '';
    if (!key || !(await sameSecret(key, env.ADMIN_KEY))) throw new HttpError(401, 'Wrong admin key');
    return adminRoutes(req, env, path);
  }

  throw new HttpError(404, 'Not found');
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(req);
    try {
      return await api(req, env, url);
    } catch (err) {
      if (err instanceof HttpError) return json({ error: err.message }, err.status);
      return json({ error: 'Server error' }, 500);
    }
  },
};
