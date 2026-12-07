// ASFX Terminal — API server (Node >=18, zero dependencies).
// Run: node server.js  →  http://localhost:3000
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SYMBOLS, TIMEFRAMES, getCandles, getQuote, getTicks, healthProbe } from './lib/sources.js';
import { gradeSignal } from './lib/grading.js';
import * as store from './lib/store.js';
import { makeBillingHandler } from './lib/billing-http.js';

const PORT = process.env.PORT || 3000;
const PUBLIC = fileURLToPath(new URL('./public/', import.meta.url));
const IS_MAIN = Boolean(process.argv[1]) && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.webmanifest': 'application/manifest+json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.pdf':'application/pdf' };

// Grading options (explicit, tunable — see README "Accuracy design")
const GRADE_OPTS = {
  fillModel: process.env.FILL_MODEL || 'through',     // 'through' (strict) | 'touch'
  slippageTicks: Number(process.env.SLIPPAGE_TICKS || 1),
  feeR: Number(process.env.FEE_R || 0.02),            // round-trip cost in R units
};
const candleCache = new Map(); // `${symbol}|${tf}` -> {at, data}
async function candlesCached(symbol, tf, limit = 500) {
  const key = `${symbol}|${tf}|${limit}`;
  const hit = candleCache.get(key);
  if (hit && Date.now() - hit.at < 15000) return hit.data;
  const data = await getCandles(symbol, tf, limit);
  candleCache.set(key, { at: Date.now(), data });
  return data;
}

async function gradeWithMarketData(signal) {
  const cfg = SYMBOLS[signal.symbol];
  const opts = { ...GRADE_OPTS, tickSize: cfg?.tickSize ?? 0 };
  // Tick-accurate grading for crypto when ticks are available and complete.
  if (cfg?.binance) {
    try {
      const to = signal.expiresAt ? Math.min(signal.expiresAt + 86400, Date.now() / 1000) : Date.now() / 1000;
      const { ticks, complete } = await getTicks(signal.symbol, signal.generatedAt, to);
      if (ticks.length) {
        const g = gradeSignal(signal, { ticks }, opts);
        g.tickCount = ticks.length; g.tickComplete = complete;
        return g;
      }
    } catch { /* fall through to candles */ }
  }
  const { candles } = await candlesCached(signal.symbol, '5m', 1000);
  return gradeSignal(signal, { candles }, opts);
}

function sendJson(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body), 'Cache-Control':'no-store' });
  res.end(body);
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', c => { data += c; if (data.length > 1_000_000) reject(new Error('body too large')); });
    req.on('end', () => { try { resolve(data ? JSON.parse(data) : {}); } catch { reject(new Error('invalid JSON')); } });
    req.on('error', reject);
  });
}
const authUser = (req) => store.userByToken((req.headers.authorization || '').replace(/^Bearer\s+/i, ''));

const billing=makeBillingHandler({
  ledgerPath: (process.env.DB_PATH || fileURLToPath(new URL('./data/db.json', import.meta.url))) + '.billing.json',
  getUser: authUser, getTrades: store.listTrades,
});

export async function handleApi(req, res, url) {
  if(url.pathname.startsWith('/api/billing/')) return billing(req,res,url);
  const p = url.pathname;
  try {
    if (p === '/api/health' && req.method === 'GET') {
      return sendJson(res, 200, { ok: true, time: new Date().toISOString(), gradeOpts: GRADE_OPTS, sources: await healthProbe() });
    }
    if (p === '/api/symbols' && req.method === 'GET') {
      return sendJson(res, 200, { symbols: Object.entries(SYMBOLS).map(([symbol, c]) => ({ symbol, ...c })), timeframes: Object.keys(TIMEFRAMES) });
    }
    if (p === '/api/market/prices' && req.method === 'GET') {
      const symbol = url.searchParams.get('symbol'), tf = url.searchParams.get('tf') || '15m';
      return sendJson(res, 200, await getCandles(symbol, tf, 500));
    }
    if (p === '/api/market/quote' && req.method === 'GET') {
      return sendJson(res, 200, await getQuote(url.searchParams.get('symbol')));
    }
    if (p === '/api/market/ticks' && req.method === 'GET') {
      const symbol = url.searchParams.get('symbol');
      const from = Number(url.searchParams.get('from')), to = Number(url.searchParams.get('to') || Math.floor(Date.now() / 1000));
      if (!from) return sendJson(res, 400, { error: 'from (epoch sec) required' });
      return sendJson(res, 200, await getTicks(symbol, from, to));
    }

    // ── Auth ──
    if (p === '/api/auth/register' && req.method === 'POST') {
      const { email, password } = await readBody(req);
      const user = store.registerUser(email, password);
      const { token } = store.loginUser(email, password);
      return sendJson(res, 201, { token, user: { id: user.id, email: user.email } });
    }
    if (p === '/api/auth/login' && req.method === 'POST') {
      const { email, password } = await readBody(req);
      return sendJson(res, 200, store.loginUser(email, password));
    }
    if (p === '/api/auth/logout' && req.method === 'POST') {
      store.logoutUser((req.headers.authorization || '').replace(/^Bearer\s+/i, ''));
      return sendJson(res, 200, { ok: true });
    }
    if (p === '/api/auth/me' && req.method === 'GET') {
      const u = authUser(req);
      return u ? sendJson(res, 200, u) : sendJson(res, 401, { error: 'unauthorized' });
    }

    // ── Signals ──
    if (p === '/api/signals' && req.method === 'GET') {
      const signals = store.listSignals().slice(0, 50);
      const graded = await Promise.all(signals.map(async s => ({ ...s, grade: await gradeWithMarketData(s).catch(e => ({ status: 'error', reason: String(e.message || e) })) })));
      return sendJson(res, 200, { signals: graded, chain: store.verifySignalChain(), gradeOpts: GRADE_OPTS });
    }
    if (p === '/api/signals' && req.method === 'POST') {
      const u = authUser(req);
      if (!u) return sendJson(res, 401, { error: 'login required to publish a signal' });
      const b = await readBody(req);
      const cfg = SYMBOLS[b.symbol];
      if (!Object.hasOwn(SYMBOLS, b.symbol)) return sendJson(res, 400, { error: 'unknown symbol' });
      if (!['BUY','SELL'].includes(b.direction) || !['limit','stop','market'].includes(b.entryType)) return sendJson(res, 400, { error: 'invalid direction or entry type' });
      const num = v => v == null || v === '' ? null : Number(v);
      if (b.expiresInSec != null && !(Number.isSafeInteger(b.expiresInSec) && b.expiresInSec > 0)) return sendJson(res, 400, { error: 'expiry must be a positive number of seconds' });
      const signal = {
        symbol: b.symbol, direction: b.direction === 'SELL' ? 'SELL' : 'BUY',
        entryType: ['limit', 'stop', 'market'].includes(b.entryType) ? b.entryType : 'limit',
        entry: num(b.entry), stop: num(b.stop), tp1: num(b.tp1), tp2: num(b.tp2),
        generatedAt: null, expiresAt: null, // timestamped when published, after fetching the quote
        createdBy: u.id, notes: String(b.notes || '').slice(0, 500),
      };
      if (![signal.entry, signal.stop].every(Number.isFinite)) return sendJson(res, 400, { error: 'entry and stop are required numbers' });
      const side = signal.direction === 'BUY' ? 1 : -1;
      if (signal.entry <= 0 || signal.stop <= 0 || (signal.entry - signal.stop)*side <= 0) return sendJson(res, 400, { error: 'place the stop on the loss side of the entry' });
      if ([signal.tp1, signal.tp2].some(t => t != null && (!Number.isFinite(t) || t <= 0 || (t - signal.entry)*side <= 0)) || (signal.tp1 != null && signal.tp2 != null && (signal.tp2 - signal.tp1)*side <= 0)) return sendJson(res, 400, { error: 'targets must be on the profit side, with target 2 beyond target 1' });
      // Snapshot the real quote at creation — provenance for later grading.
      const q = await getQuote(signal.symbol);
      signal.generatedAt = Date.now() / 1000;
      signal.expiresAt = b.expiresInSec ? signal.generatedAt + b.expiresInSec : null;
      signal.priceAtSignal = q.price;
      signal.spreadPoints = q.spread ?? 0;          // 0 when source has no bid/ask (flagged below)
      signal.spreadUnknown = q.spreadUnknown;
      signal.quoteSources = q.sources;
      signal.tickSize = cfg.tickSize;
      const rec = store.createSignal(signal);
      return sendJson(res, 201, { ...rec, grade: await gradeWithMarketData(rec).catch(() => null) });
    }
    if (p === '/api/signals/verify' && req.method === 'GET') {
      return sendJson(res, 200, store.verifySignalChain());
    }

    // ── Journal ──
    if (p.startsWith('/api/journal')) {
      const u = authUser(req);
      if (!u) return sendJson(res, 401, { error: 'login required' });
      if (p === '/api/journal/trades' && req.method === 'GET') return sendJson(res, 200, { trades: store.listTrades(u.id) });
      if (p === '/api/journal/trades' && req.method === 'POST') {
        const b = await readBody(req);
        const entry = Number(b.entry), exit = b.exitPrice == null ? null : Number(b.exitPrice);
        if (!Object.hasOwn(SYMBOLS, b.symbol) || !['SELL','BUY'].includes(b.direction) || !Number.isFinite(entry) || entry <= 0 || (exit != null && !(Number.isFinite(exit) && exit>0)) || (b.stop != null && !(Number.isFinite(Number(b.stop)) && Number(b.stop)>0 && Number(b.stop)!==entry))) return sendJson(res,400,{error:'select a listed instrument and use positive prices; stop must differ from entry'});
        let pnlR = null;
        if (exit != null && b.stop != null) {
          const risk = Math.abs(entry - Number(b.stop));
          pnlR = risk ? +(((b.direction === 'SELL' ? -1 : 1) * (exit - entry)) / risk).toFixed(3) : null;
        }
        return sendJson(res, 201, store.addTrade(u.id, {
          symbol: b.symbol, direction: b.direction, entry, exitPrice: exit,
          stop: b.stop ? Number(b.stop) : null, pnlR, notes: String(b.notes || '').slice(0, 500),
        }));
      }
      if (p === '/api/journal/stats' && req.method === 'GET') return sendJson(res, 200, store.journalStats(u.id));
    }

    // ── Alerts ──
    if (p.startsWith('/api/alerts')) {
      const u = authUser(req);
      if (!u) return sendJson(res, 401, { error: 'login required' });
      if (p === '/api/alerts' && req.method === 'GET') return sendJson(res, 200, { alerts: store.listAlerts(u.id) });
      if (p === '/api/alerts' && req.method === 'POST') {
        const b = await readBody(req);
        if (!Object.hasOwn(SYMBOLS,b.symbol) || !Number.isFinite(Number(b.price)) || Number(b.price)<=0 || !['above','below'].includes(b.direction)) return sendJson(res, 400, { error: 'symbol and numeric price required' });
        return sendJson(res, 201, store.addAlert(u.id, { symbol: b.symbol, price: Number(b.price), direction: b.direction === 'below' ? 'below' : 'above' }));
      }
      const m = p.match(/^\/api\/alerts\/([^/]+)$/);
      if (m && req.method === 'DELETE') return sendJson(res, 200, { deleted: store.deleteAlert(u.id, m[1]) });
    }

    return sendJson(res, 404, { error: 'not found' });
  } catch (e) {
    return sendJson(res, 400, { error: String(e.message || e) });
  }
}

if (IS_MAIN) {
  // Price-alert checker: polls quotes for symbols with waiting alerts.
  setInterval(async () => {
    const waiting = store.waitingAlerts();
    if (!waiting.length) return;
    const symbols = [...new Set(waiting.map(a => a.symbol))];
    for (const sym of symbols) {
      try {
        const q = await getQuote(sym);
        for (const a of waiting.filter(x => x.symbol === sym)) {
          if ((a.direction === 'above' && q.price >= a.price) || (a.direction === 'below' && q.price <= a.price)) {
            store.markAlertTriggered(a.id, q.price);
          }
        }
      } catch { /* source hiccup — try again next tick */ }
    }
  }, 5000).unref?.();

  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://asfx.local');
    if (url.pathname.startsWith('/api/')) return handleApi(req, res, url);
    // Static + SPA fallback
    const rel = normalize(url.pathname === '/' ? '/index.html' : /^\/billing\/?$/.test(url.pathname) ? '/billing.html' : url.pathname).replace(/^(\.\.[/\\])+/, '');
    let file = join(PUBLIC, rel);
    if (!existsSync(file)) file = join(PUBLIC, 'index.html');
    try {
      const data = await readFile(file);
      res.writeHead(200, { 'Content-Type': MIME[extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store', 'Referrer-Policy':'same-origin', 'X-Content-Type-Options':'nosniff' });
      res.end(data);
    } catch {
      res.writeHead(404); res.end('not found');
    }
  });
  server.listen(PORT, '0.0.0.0', () => console.log(`ASFX Terminal listening on http://localhost:${PORT}`));
}
