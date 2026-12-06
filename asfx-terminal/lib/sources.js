// ─────────────────────────────────────────────────────────────────────────────
// Market-data layer — multi-source by design (the accuracy upgrade).
//
//  • Crypto (BTCUSD/ETHUSD): Binance public market-data host
//    (data-api.binance.vision — no key, exchange-accurate trades/candles,
//    real bid/ask bookTicker, aggTrades for tick-accurate grading),
//    cross-checked against Yahoo spot index.
//  • Gold / silver / oil / indices / FX: Yahoo Finance chart API
//    (COMEX GC=F, SI=F, CL=F futures; ^DJI cash index; spot FX) — server-side
//    only, single-price (no bid/ask), so quotes are flagged spreadUnknown.
//
// Every quote carries provenance: per-source price, source timestamp, and how
// old it was when received. Cross-source divergence is computed and flagged
// instead of silently picking one feed.
// ─────────────────────────────────────────────────────────────────────────────
import { aggregateCandles, findGaps } from './grading.js';

const BINANCE = process.env.BINANCE_BASE || 'https://data-api.binance.vision';
const YAHOO = 'https://query1.finance.yahoo.com';
const UA = { 'User-Agent': 'Mozilla/5.0 (compatible; asfx-terminal/1.0)' };

export const SYMBOLS = {
  XAUUSD: { label: 'Gold',          yahoo: 'GC=F',     digits: 2, tickSize: 0.1 },
  XAGUSD: { label: 'Silver',        yahoo: 'SI=F',     digits: 3, tickSize: 0.005 },
  NAS100: { label: 'Nasdaq 100',    yahoo: 'NQ=F',     digits: 2, tickSize: 0.25 },
  US30:   { label: 'Dow Jones',     yahoo: '^DJI',     digits: 2, tickSize: 1 },
  USOIL:  { label: 'WTI Oil',       yahoo: 'CL=F',     digits: 2, tickSize: 0.01 },
  EURUSD: { label: 'EUR/USD',       yahoo: 'EURUSD=X', digits: 5, tickSize: 0.00001 },
  GBPUSD: { label: 'GBP/USD',       yahoo: 'GBPUSD=X', digits: 5, tickSize: 0.00001 },
  USDJPY: { label: 'USD/JPY',       yahoo: 'USDJPY=X', digits: 3, tickSize: 0.001 },
  BTCUSD: { label: 'Bitcoin',       binance: 'BTCUSDT', yahoo: 'BTC-USD', digits: 2, tickSize: 0.01 },
  ETHUSD: { label: 'Ethereum',      binance: 'ETHUSDT', yahoo: 'ETH-USD', digits: 2, tickSize: 0.01 },
};

// UI timeframe -> fetch spec. `aggFrom` = build this TF by aggregating a finer one.
export const TIMEFRAMES = {
  '1m':  { secs: 60,     binance: '1m',  yahoo: { interval: '1m',  range: '5d' } },
  '3m':  { secs: 180,    binance: '3m',  yahoo: { interval: '1m',  range: '5d' }, aggFromSecs: 60 },
  '5m':  { secs: 300,    binance: '5m',  yahoo: { interval: '5m',  range: '5d' } },
  '15m': { secs: 900,    binance: '15m', yahoo: { interval: '15m', range: '5d' } },
  '30m': { secs: 1800,   binance: '30m', yahoo: { interval: '30m', range: '1mo' } },
  '1h':  { secs: 3600,   binance: '1h',  yahoo: { interval: '60m', range: '1mo' } },
  '4h':  { secs: 14400,  binance: '4h',  yahoo: { interval: '60m', range: '3mo' }, aggFromSecs: 3600 },
  '1d':  { secs: 86400,  binance: '1d',  yahoo: { interval: '1d',  range: '6mo' } },
  '1w':  { secs: 604800, binance: '1w',  yahoo: { interval: '1wk', range: '2y' } },
  '1mo': { secs: 2592000, binance: '1M', yahoo: { interval: '1mo', range: '5y' } },
};

async function getJson(url) {
  const r = await fetch(url, { headers: UA, signal: AbortSignal.timeout(9000) });
  if (!r.ok) throw new Error(`HTTP ${r.status} from ${new URL(url).hostname}`);
  return r.json();
}
const nowSec = () => Math.floor(Date.now() / 1000);

// ── Binance ──────────────────────────────────────────────────────────────────
async function binanceCandles(binanceSymbol, interval, limit = 500) {
  const rows = await getJson(`${BINANCE}/api/v3/klines?symbol=${binanceSymbol}&interval=${interval}&limit=${limit}`);
  return rows.map(r => ({
    time: Math.floor(r[0] / 1000), open: +r[1], high: +r[2], low: +r[3], close: +r[4], volume: +r[5],
  }));
}
async function binanceBookTicker(binanceSymbol) {
  const t = await getJson(`${BINANCE}/api/v3/ticker/bookTicker?symbol=${binanceSymbol}`);
  return { bid: +t.bidPrice, ask: +t.askPrice, time: Math.floor((+t.time || Date.now()) / 1000) };
}
async function binanceServerTime() {
  const t = await getJson(`${BINANCE}/api/v3/time`);
  return Math.floor(t.serverTime / 1000);
}
/** Trade ticks (aggTrades) between two epoch-second bounds. Capped — flagged if truncated. */
export async function getTicks(symbol, fromSec, toSec, maxTicks = 5000) {
  const cfg = SYMBOLS[symbol];
  if (!cfg?.binance) throw new Error(`tick grading unavailable for ${symbol} (no trade-tick source)`);
  if (![fromSec, toSec].every(Number.isFinite) || fromSec > toSec) throw new Error('invalid tick interval');
  const ticks = [], startMs = Math.ceil(fromSec * 1000), stopMs = Math.floor(toSec * 1000);
  const result = truncated => ({ ticks, source: 'binance-aggTrades', complete: !truncated, truncated });
  let fromId = null;
  for (;;) {
    const cursor = fromId == null ? `startTime=${startMs}` : `fromId=${fromId}`;
    const rows = await getJson(`${BINANCE}/api/v3/aggTrades?symbol=${cfg.binance}&${cursor}&limit=1000`);
    for (const r of rows) {
      if (r.T > stopMs) return result(false);
      if (r.T < startMs) continue;
      if (ticks.length >= maxTicks) return result(true);
      ticks.push({time: r.T / 1000, price: +r.p, qty: +r.q});
    }
    if (rows.length < 1000) return result(false);
    const nextId = Number(rows[rows.length-1].a) + 1;
    if (!Number.isSafeInteger(nextId) || (fromId != null && nextId <= fromId)) return result(true);
    fromId = nextId;
  }
}

// ── Yahoo ────────────────────────────────────────────────────────────────────
async function yahooChart(yahooSymbol, interval, range) {
  const d = await getJson(`${YAHOO}/v8/finance/chart/${encodeURIComponent(yahooSymbol)}?interval=${interval}&range=${range}&includePrePost=false`);
  const res = d?.chart?.result?.[0];
  if (!res) throw new Error(`Yahoo returned no data for ${yahooSymbol}: ${d?.chart?.error?.description || 'empty'}`);
  const ts = res.timestamp || [];
  const q = res.indicators?.quote?.[0] || {};
  const candles = ts.map((t, i) => ({
    time: t, open: q.open?.[i], high: q.high?.[i], low: q.low?.[i], close: q.close?.[i], volume: q.volume?.[i] || 0,
  })).filter(c => [c.open, c.high, c.low, c.close].every(Number.isFinite));
  return { candles, meta: res.meta };
}

// ── Public API ───────────────────────────────────────────────────────────────
export async function getCandles(symbol, tf, limit = 500) {
  const cfg = SYMBOLS[symbol];
  const spec = TIMEFRAMES[tf];
  if (!cfg || !spec) throw new Error(`unknown symbol/timeframe ${symbol}/${tf}`);
  const fetchedAt = nowSec();
  let candles, sourceName;

  if (cfg.binance) {
    candles = await binanceCandles(cfg.binance, spec.binance, Math.min(limit, 1000));
    sourceName = 'binance';
  } else {
    const { candles: raw } = await yahooChart(cfg.yahoo, spec.yahoo.interval, spec.yahoo.range);
    candles = spec.aggFromSecs
      ? aggregateCandles(raw, spec.secs)
      : raw;
    sourceName = `yahoo:${cfg.yahoo}`;
  }
  candles = candles.slice(-limit);
  const gaps = findGaps(candles, spec.secs);
  const last = candles[candles.length - 1];
  return {
    symbol, tf, source: sourceName, candles, gaps,
    gapCount: gaps.reduce((a, g) => a + g.missing, 0),
    fetchedAt, lastCandleTime: last?.time ?? null,
    staleSec: last ? fetchedAt - last.time : null,
  };
}

export async function getQuote(symbol) {
  const cfg = SYMBOLS[symbol];
  if (!cfg) throw new Error(`unknown symbol ${symbol}`);
  const receivedAt = nowSec();
  const sources = [];
  let bid = null, ask = null, price = null, serverTime = null, dayHigh = null, dayLow = null, prevClose = null;

  const jobs = [];
  if (cfg.binance) jobs.push((async () => {
    const [book, st] = await Promise.all([binanceBookTicker(cfg.binance), binanceServerTime().catch(() => null)]);
    bid = book.bid; ask = book.ask; serverTime = st ?? book.time;
    sources.push({ name: 'binance', price: book.bid, bid: book.bid, ask: book.ask, time: book.time, ageSec: receivedAt - book.time });
  })());
  if (cfg.yahoo) jobs.push((async () => {
    const { meta } = await yahooChart(cfg.yahoo, '1m', '1d');
    const p = meta.regularMarketPrice;
    if (Number.isFinite(p)) {
      sources.push({ name: `yahoo:${cfg.yahoo}`, price: p, time: meta.regularMarketTime, ageSec: receivedAt - meta.regularMarketTime });
      dayHigh = meta.regularMarketDayHigh ?? null; dayLow = meta.regularMarketDayLow ?? null;
      prevClose = meta.chartPreviousClose ?? meta.previousClose ?? null;
    }
  })());
  const settled = await Promise.allSettled(jobs);
  const failed = settled.filter(s => s.status === 'rejected').map(s => String(s.reason?.message || s.reason));
  if (!sources.length) throw new Error(`all quote sources failed for ${symbol}: ${failed.join('; ')}`);

  price = bid ?? sources[0].price;
  const prices = sources.map(s => s.price).filter(Number.isFinite).sort((a, b) => a - b);
  const mid = Math.floor(prices.length / 2);
  const median = prices.length ? (prices.length % 2 ? prices[mid] : (prices[mid-1]+prices[mid])/2) : price;
  const divergencePct = prices.length > 1 && median ? (prices[prices.length-1]-prices[0]) / median * 100 : null;
  return {
    symbol, price, bid, ask,
    spread: bid != null && ask != null ? +(ask - bid).toFixed(cfg.digits) : null,
    spreadUnknown: bid == null,
    sources, median, divergencePct,
    divergenceFlag: divergencePct != null && divergencePct > 0.5, // >0.5% between sources = investigate
    dayHigh, dayLow, prevClose,
    changePct: prevClose ? +(((price - prevClose) / prevClose) * 100).toFixed(3) : null,
    serverTime, receivedAt, sourceErrors: failed,
  };
}

export async function healthProbe() {
  const probe = async (name, fn) => { try { await fn(); return { name, ok: true }; } catch (e) { return { name, ok: false, error: String(e.message || e) }; } };
  const [b, y] = await Promise.all([
    probe('binance', () => binanceServerTime()),
    probe('yahoo', () => yahooChart('GC=F', '1m', '1d')),
  ]);
  return [b, y];
}
