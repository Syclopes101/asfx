import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gradeSignal, aggregateCandles, findGaps } from '../lib/grading.js';

const base = { direction: 'BUY', entryType: 'limit', entry: 100, stop: 95, tp1: 105, tp2: 110, generatedAt: 1000, expiresAt: null, spreadPoints: 0 };
const OPTS = { fillModel: 'through', tickSize: 0.01, slippageTicks: 0, feeR: 0 };

test('tick mode: trade-through fill, TP1 then breakeven scratch', () => {
  const ticks = [
    { time: 1000, price: 101 }, { time: 1001, price: 100.5 },   // touch only — must NOT fill
    { time: 1002, price: 99.9 },                                 // trade-through → fill at 100
    { time: 1003, price: 105 },                                  // TP1
    { time: 1004, price: 100 },                                  // breakeven stop
  ];
  const g = gradeSignal(base, { ticks }, OPTS);
  assert.equal(g.fill.time, 1002);
  assert.equal(g.status, 'closed_be');
  assert.equal(g.outcomeR, 0);
  assert.equal(g.confidence, 'tick');
});

test('candle mode: candle spanning SL+TP1+TP2 is ambiguous, graded pessimistically with bounds', () => {
  const candles = [
    { time: 1000, open: 101, high: 102, low: 99, close: 101 },   // fill (low < entry)
    { time: 1060, open: 101, high: 111, low: 94, close: 100 },   // spans 95 / 105 / 110
  ];
  const g = gradeSignal(base, { candles }, OPTS);
  assert.equal(g.status, 'sl');
  assert.equal(g.ambiguous, true);
  assert.equal(g.bounds.pessimisticR, -1);
  assert.equal(g.bounds.optimisticR, 2);
  assert.equal(g.bounds.optimisticStatus, 'tp2');
});

test('touch vs through: exact-touch candle only fills in touch mode', () => {
  const candles = [{ time: 1000, open: 101, high: 102, low: 100, close: 101 }];
  assert.equal(gradeSignal(base, { candles }, OPTS).status, 'waiting');
  assert.equal(gradeSignal(base, { candles }, { ...OPTS, fillModel: 'touch' }).status, 'live');
});

test('candle mode: SELL exits are spread-adjusted (ask series)', () => {
  const sig = { direction: 'SELL', entryType: 'limit', entry: 1.1, stop: 1.105, tp1: 1.095, tp2: 1.09, generatedAt: 1000, expiresAt: null, spreadPoints: 0.0002 };
  const candles = [
    { time: 1000, open: 1.099, high: 1.101, low: 1.098, close: 1.0995 },  // ask high 1.1012 > entry → fill
    { time: 1060, open: 1.099, high: 1.1049, low: 1.098, close: 1.104 },  // bid high misses stop; ask high 1.1051 hits it
  ];
  const g = gradeSignal(sig, { candles }, { ...OPTS, tickSize: 0.00001 });
  assert.equal(g.status, 'sl');
  assert.equal(g.outcomeR, -1);
});

test('expiry before entry → not_triggered', () => {
  const sig = { ...base, entry: 90, expiresAt: 2000 };
  const candles = [
    { time: 1000, open: 101, high: 102, low: 95, close: 101 },
    { time: 2060, open: 101, high: 102, low: 95, close: 101 },
  ];
  assert.equal(gradeSignal(sig, { candles }, OPTS).status, 'not_triggered');
});

test('tick mode: market entry fills at first tick, TP2 wins', () => {
  const sig = { ...base, entryType: 'market' };
  const ticks = [{ time: 1000, price: 100 }, { time: 1001, price: 110 }];
  const g = gradeSignal(sig, { ticks }, OPTS);
  assert.equal(g.status, 'tp2');
  assert.equal(g.outcomeR, 2);
});

test('fees and slippage reduce outcomeR', () => {
  const ticks = [{ time: 1000, price: 99.9 }, { time: 1001, price: 94 }];
  const plain = gradeSignal(base, { ticks }, OPTS);
  const loaded = gradeSignal(base, { ticks }, { ...OPTS, slippageTicks: 10, feeR: 0.05 });
  assert.ok(loaded.outcomeR < plain.outcomeR);
});

test('aggregateCandles + findGaps', () => {
  const m1 = [
    { time: 0, open: 1, high: 2, low: 0.5, close: 1.5, volume: 1 },
    { time: 60, open: 1.5, high: 3, low: 1, close: 2, volume: 2 },
    { time: 180, open: 2, high: 2.5, low: 1.5, close: 2, volume: 1 }, // 120s bar missing
  ];
  const m3 = aggregateCandles(m1, 180);
  assert.equal(m3.length, 2);
  assert.equal(m3[0].high, 3);
  assert.equal(m3[0].volume, 3);
  const gaps = findGaps(m1, 60);
  assert.equal(gaps.length, 1);
  assert.equal(gaps[0].missing, 1);
});

test('a filled signal does not expire before the feed reaches expiry', () => {
  const sig = {...base, expiresAt: 1600};
  const ticks = [{time:1001,price:99.99},{time:1010,price:102}];
  assert.equal(gradeSignal(sig,{ticks},OPTS).status,'live');
  const grade = gradeSignal(sig,{ticks:[...ticks,{time:1601,price:103}]},OPTS);
  assert.equal(grade.status,'expired_flat');
  assert.equal(grade.exitPrice,102);
});

test('a BUY limit cannot fill on a bid-only touch when ask is higher', () => {
  const sig = {...base, spreadPoints:0.2};
  const candles = [{time:1000,open:101,high:102,low:99.9,close:101}];
  assert.equal(gradeSignal(sig,{candles},OPTS).status,'waiting');
});

test('a market fill at candle close cannot hit a target earlier in that bar', () => {
  const sig = {...base,entryType:'market'};
  const candles = [{time:1000,open:101,high:111,low:94,close:102}];
  assert.equal(gradeSignal(sig,{candles},OPTS).status,'live');
  const grade = gradeSignal(sig,{candles:[...candles,{time:1060,open:102,high:110,low:101,close:108}]},{...OPTS,slippageTicks:1});
  assert.equal(grade.exitPrice,110);
  assert.equal(grade.outcomeR,(110-102)/5);
});
