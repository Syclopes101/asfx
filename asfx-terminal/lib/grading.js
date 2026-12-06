// ─────────────────────────────────────────────────────────────────────────────
// Signal grading engine — the accuracy core of this rebuild.
//
// Differences vs a naive candle-touch grader (e.g. TradeHub's client logic):
//  1. Fills require TRADE-THROUGH by default (price trades at least one tick
//     beyond a limit), not a mere range touch. Touch mode is available but
//     always reported as the fill model used.
//  2. Tick mode: when trade ticks are supplied, exits are walked tick-by-tick
//     in real order — no intrabar guessing.
//  3. Candle mode: when one candle spans several exit levels the outcome is
//     AMBIGUOUS. We grade conservatively (SL first) but also compute
//     optimistic/pessimistic bounds and flag the signal so stats can show a
//     range instead of a fake-precise number.
//  4. Spread-aware: candle series are treated as BID series. SELL exits are
//     evaluated against ask = bid + spread; BUY entries against ask.
//     (Trade ticks already are traded prices, so no shift is applied.)
//  5. Slippage (in ticks) is applied to market exits (SL / BE / expiry),
//     and fees are deducted in R units. Both are explicit options.
//  6. After TP1 the stop moves to breakeven — and a breakeven exit is a real
//     outcome (closed_be, ~0R minus fees), not "stop ignored".
// ─────────────────────────────────────────────────────────────────────────────

const EPS = 1e-9;

function dirSign(signal) { return signal.direction === 'BUY' ? 1 : -1; }
function riskOf(signal) {
  const r = Math.abs(signal.entry - signal.stop);
  return r > 0 ? r : NaN;
}
function rOf(signal, exitPrice, fillPrice = signal.entry) {
  const risk = riskOf(signal);
  if (!Number.isFinite(risk)) return null;
  return dirSign(signal) * (exitPrice - fillPrice) / risk;
}
// Does `price` reach `level` in the favourable direction for a BUY (up) or SELL (down)?
function reaches(dir, price, level, through = false) {
  if (level == null || !Number.isFinite(level)) return false;
  if (dir === 1) return through ? price > level + EPS : price >= level - EPS;
  return through ? price < level - EPS : price <= level + EPS;
}
// Does a candle [low, high] (already spread-adjusted) contain `level`?
function candleContains(dir, low, high, level) {
  if (level == null || !Number.isFinite(level)) return false;
  return level >= low - EPS && level <= high + EPS;
}

/**
 * Grade one signal.
 * @param {object} signal {direction, entryType:'limit'|'stop'|'market', entry, stop, tp1, tp2,
 *                         generatedAt (sec), expiresAt (sec|null), spreadPoints (price units, candle mode)}
 * @param {object} series {candles:[{time,open,high,low,close}], ticks:[{time(sec),price}]|null}
 * @param {object} opts   {fillModel:'through'|'touch', tickSize, slippageTicks, feeR}
 */
export function gradeSignal(signal, series, opts = {}) {
  const fillModel = opts.fillModel ?? 'through';
  const through = fillModel === 'through';
  const tickSize = opts.tickSize ?? 0;
  const slippage = (opts.slippageTicks ?? 0) * tickSize;
  const feeR = opts.feeR ?? 0;
  const dir = dirSign(signal);
  const candles = series?.candles ?? [];
  const ticks = Array.isArray(series?.ticks) && series.ticks.length ? series.ticks : null;
  const spread = ticks ? 0 : (Number(signal.spreadPoints) || 0); // ticks are traded prices already

  const finish = (status, exitPrice, exitTime, extra = {}) => {
    let R = exitPrice == null ? null : rOf(signal, exitPrice, extra.fill?.price);
    if (R != null) R -= feeR;
    return {
      status, exitPrice: exitPrice ?? null, exitTime: exitTime ?? null, outcomeR: R,
      fill: extra.fill ?? null, ambiguous: !!extra.ambiguous,
      bounds: extra.bounds ?? null, confidence: ticks ? 'tick' : 'candle',
      reason: extra.reason ?? status,
    };
  };

  // ── Tick mode ──────────────────────────────────────────────────────────────
  if (ticks) {
    const t0 = ticks.filter(t => t.time >= signal.generatedAt - EPS);
    if (!t0.length) return finish('no_data', null, null, { reason: 'no ticks after signal time' });

    let fill = null; // {time, price}
    let tp1Hit = false;
    const slipExit = (p) => p - dir * slippage; // market exit always worsens

    for (const tick of t0) {
      if (signal.expiresAt != null && tick.time > signal.expiresAt) break;
      const p = tick.price;
      if (!fill) {
        if (signal.entryType === 'market') {
          fill = { time: tick.time, price: p };
        } else if (signal.entryType === 'limit') {
          const hit = dir === 1 ? (through ? p < signal.entry - EPS : p <= signal.entry + EPS)
                                : (through ? p > signal.entry + EPS : p >= signal.entry - EPS);
          if (hit) fill = { time: tick.time, price: signal.entry };
        } else { // stop entry: fills when price trades through entry level
          if (reaches(dir, p, signal.entry, through)) {
            fill = { time: tick.time, price: signal.entry + dir * slippage };
          }
        }
        if (!fill) continue;
      }
      // Exits — one price point per tick, so ordering is unambiguous.
      // After TP1 the stop is at breakeven (entry).
      const activeStop = tp1Hit ? fill.price : signal.stop;
      if (reaches(-dir, p, activeStop, false)) {
        const lvl = tp1Hit ? 'be' : 'sl';
        return finish(tp1Hit ? 'closed_be' : 'sl', slipExit(activeStop), tick.time,
          { fill, reason: tp1Hit ? 'breakeven after TP1' : 'stop loss (tick)' });
      }
      if (reaches(dir, p, signal.tp2, false)) {
        return finish('tp2', signal.tp2, tick.time, { fill, reason: 'take profit 2 (tick)' });
      }
      if (!tp1Hit && reaches(dir, p, signal.tp1, false)) tp1Hit = true;
    }

    if (!fill) {
      return signal.expiresAt != null && ticks[ticks.length - 1].time >= signal.expiresAt
        ? finish('not_triggered', null, null, { reason: 'expired before entry (ticks)' })
        : finish('waiting', null, null, { reason: 'entry not traded through yet' });
    }
    if (signal.expiresAt != null && t0[t0.length - 1].time >= signal.expiresAt) {
      const upto = [...t0].reverse().find(t => t.time <= signal.expiresAt);
      if (upto) return finish('expired_flat', slipExit(upto.price), upto.time, { fill, reason: 'expired open (tick close)' });
    }
    const last = t0[t0.length - 1];
    return finish(tp1Hit ? 'tp1' : 'live', null, null,
      { fill, reason: tp1Hit ? 'TP1 hit, stop at breakeven' : 'open' });
  }

  // ── Candle mode ────────────────────────────────────────────────────────────
  // A bar that began before publication can contain look-ahead at entry.
  const after = candles.filter(c => c.time >= signal.generatedAt - EPS);
  if (!after.length) return finish('no_data', null, null, { reason: 'no candles after signal time' });

  // Adjust candle ranges: for SELLs, exits happen at ask = bid + spread.
  const adj = (c) => dir === 1
    ? { low: c.low, high: c.high }
    : { low: c.low + spread, high: c.high + spread };

  // Entry fill scan
  let fillIdx = -1, fill = null;
  for (let i = 0; i < after.length; i++) {
    const c = after[i];
    if (signal.expiresAt != null && c.time > signal.expiresAt) break;
    if (signal.entryType === 'market') {
      fillIdx = i; fill = { time: c.time, price: c.close, model: 'candle-close' }; break;
    }
    // Buy at ask; sell at bid. Exits use the opposite side.
    const low = c.low + (dir === 1 ? spread : 0), high = c.high + (dir === 1 ? spread : 0);
    if (signal.entryType === 'limit') {
      const hit = dir === 1 ? (through ? low < signal.entry - EPS : low <= signal.entry + EPS)
                            : (through ? high > signal.entry + EPS : high >= signal.entry - EPS);
      if (hit) { fillIdx = i; fill = { time: c.time, price: signal.entry, model: fillModel }; break; }
    } else { // stop
      if (candleContains(dir, low, high, signal.entry) &&
          (through ? reaches(dir, dir === 1 ? high : low, signal.entry, true) : true)) {
        fillIdx = i; fill = { time: c.time, price: signal.entry + dir * slippage, model: fillModel }; break;
      }
    }
  }
  if (!fill) {
    const expired = signal.expiresAt != null && after[after.length - 1].time > signal.expiresAt;
    return finish(expired ? 'not_triggered' : 'waiting', null, null,
      { reason: expired ? 'expired before entry (candles)' : 'entry not traded through yet' });
  }

  // Exit walk — run twice: pessimistic priority (SL > BE > TP2 > TP1) and
  // optimistic (TP2 > TP1 > BE > SL) to bound intrabar ambiguity.
  const walk = (priority) => {
    let tp1Hit = false;
    for (let i = fillIdx + (signal.entryType === 'market' ? 1 : 0); i < after.length; i++) {
      const c = after[i];
      if (signal.expiresAt != null && c.time > signal.expiresAt) {
        return { status: 'expired_flat', price: c.open + (dir === -1 ? spread : 0), time: c.time, tp1Hit, ambiguous: false };
      }
      const { low, high } = adj(c);
      const activeStop = tp1Hit ? fill.price : signal.stop;
      const hits = {
        sl: candleContains(dir, low, high, activeStop),
        tp2: candleContains(dir, low, high, signal.tp2),
        tp1: !tp1Hit && candleContains(dir, low, high, signal.tp1),
      };
      const inCandle = Object.values(hits).filter(Boolean).length;
      if (inCandle === 0) continue;
      const ambiguous = inCandle > 1;
      for (const lvl of priority) {
        if (!hits[lvl]) continue;
        if (lvl === 'tp1') { tp1Hit = true; continue; }
        if (lvl === 'tp2') return { status: 'tp2', price: signal.tp2, time: c.time, tp1Hit, ambiguous };
        if (lvl === 'sl') {
          return tp1Hit
            ? { status: 'closed_be', price: fill.price, time: c.time, tp1Hit, ambiguous }
            : { status: 'sl', price: signal.stop, time: c.time, tp1Hit, ambiguous };
        }
      }
      // only TP1 was in this candle
      if (hits.tp1) tp1Hit = true;
    }
    return { status: tp1Hit ? 'tp1' : 'live', price: null, time: null, tp1Hit, ambiguous: false };
  };

  const pess = walk(['sl', 'tp2', 'tp1']);
  const opt = walk(['tp2', 'tp1', 'sl']);
  const ambiguous = pess.ambiguous || opt.ambiguous ||
    (pess.status !== opt.status && (pess.price !== opt.price));

  const slip = leg => leg.price == null ? null : leg.price - (['sl','closed_be','expired_flat'].includes(leg.status) ? dir * slippage : 0);
  const bounds = {
    pessimisticR: pess.price == null ? null : rOf(signal, slip(pess), fill.price) - feeR,
    optimisticR: opt.price == null ? null : rOf(signal, slip(opt), fill.price) - feeR,
  };
  const head = finish(pess.status, slip(pess), pess.time,
    { fill, ambiguous, bounds, reason: ambiguous ? 'intrabar ambiguity — graded pessimistically, see bounds' : pess.status });
  head.bounds.pessimisticStatus = pess.status;
  head.bounds.optimisticStatus = opt.status;
  return head;
}

/** Aggregate OHLCV candles into a larger timeframe (UTC buckets). */
export function aggregateCandles(candles, targetSecs, originOffset = 0) {
  if (!candles?.length) return [];
  const out = [];
  for (const c of candles) {
    const bucket = Math.floor((c.time - originOffset) / targetSecs) * targetSecs + originOffset;
    const last = out[out.length - 1];
    if (last && last.time === bucket) {
      last.high = Math.max(last.high, c.high);
      last.low = Math.min(last.low, c.low);
      last.close = c.close;
      last.volume = (last.volume || 0) + (c.volume || 0);
    } else {
      out.push({ time: bucket, open: c.open, high: c.high, low: c.low, close: c.close, volume: c.volume || 0 });
    }
  }
  return out;
}

/** Find missing bars between first/last candle for a given interval. */
export function findGaps(candles, intervalSecs, limit = 20) {
  const gaps = [];
  if (!candles?.length || !intervalSecs) return gaps;
  for (let i = 1; i < candles.length; i++) {
    const expect = candles[i - 1].time + intervalSecs;
    if (candles[i].time > expect + EPS) {
      gaps.push({ from: expect, to: candles[i].time - intervalSecs, missing: Math.round((candles[i].time - expect) / intervalSecs) });
      if (gaps.length >= limit) break;
    }
  }
  return gaps;
}
