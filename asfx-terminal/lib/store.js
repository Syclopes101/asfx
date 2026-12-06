// JSON-file store with a tamper-evident signal log.
// Signals are hash-chained: each record includes prevHash + hash over its own
// canonical content, so altering a historical signal (entry/SL/TP/timestamps)
// breaks verification. See db/schema.sql for the Postgres/Supabase version.
import { readFileSync, writeFileSync, renameSync, existsSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomUUID, randomBytes, scryptSync, timingSafeEqual, createHash } from 'node:crypto';

const DB_PATH = process.env.DB_PATH || new URL('../data/db.json', import.meta.url).pathname;
mkdirSync(dirname(DB_PATH), { recursive: true });

let db = { users: [], sessions: {}, signals: [], trades: [], alerts: [] };
if (existsSync(DB_PATH)) {
  try { db = { ...db, ...JSON.parse(readFileSync(DB_PATH, 'utf8')) }; } catch { /* start fresh */ }
}
function save() {
  const tmp = DB_PATH + '.tmp';
  writeFileSync(tmp, JSON.stringify(db, null, 1));
  renameSync(tmp, DB_PATH);
}

// ── Passwords / sessions ─────────────────────────────────────────────────────
export function hashPassword(pw) {
  const salt = randomBytes(16).toString('hex');
  return `${salt}:${scryptSync(pw, salt, 64).toString('hex')}`;
}
export function verifyPassword(pw, stored) {
  const [salt, hash] = String(stored || '').split(':');
  if (!salt || !hash) return false;
  const a = Buffer.from(hash, 'hex');
  const b = scryptSync(pw, salt, 64);
  return a.length === b.length && timingSafeEqual(a, b);
}
export function registerUser(email, password) {
  email = String(email || '').trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error('invalid email');
  if (String(password || '').length < 8) throw new Error('password must be at least 8 characters');
  if (db.users.some(u => u.email === email)) throw new Error('account already exists');
  const user = { id: randomUUID(), email, passwordHash: hashPassword(password), createdAt: new Date().toISOString() };
  db.users.push(user); save();
  return user;
}
export function loginUser(email, password) {
  const user = db.users.find(u => u.email === String(email || '').trim().toLowerCase());
  if (!user || !verifyPassword(password, user.passwordHash)) throw new Error('invalid credentials');
  const token = randomBytes(32).toString('hex');
  db.sessions[token] = { userId: user.id, createdAt: new Date().toISOString() };
  save();
  return { token, user: { id: user.id, email: user.email } };
}
export function logoutUser(token) {
  if (Object.hasOwn(db.sessions, token)) { delete db.sessions[token]; save(); }
}
export function userByToken(token) {
  const s = db.sessions[String(token || '')];
  if (!s) return null;
  const u = db.users.find(x => x.id === s.userId);
  return u ? { id: u.id, email: u.email } : null;
}

// ── Signals (hash-chained) ───────────────────────────────────────────────────
const canonical = (s) => JSON.stringify({
  symbol: s.symbol, direction: s.direction, entryType: s.entryType, entry: s.entry,
  stop: s.stop, tp1: s.tp1, tp2: s.tp2, generatedAt: s.generatedAt,
  expiresAt: s.expiresAt ?? null, priceAtSignal: s.priceAtSignal ?? null,
  spreadPoints: s.spreadPoints ?? null, createdBy: s.createdBy ?? null,
});
export function createSignal(data) {
  const prev = db.signals[db.signals.length - 1];
  const prevHash = prev ? prev.hash : 'GENESIS';
  const rec = { id: randomUUID(), ...data, createdAt: new Date().toISOString(), prevHash };
  rec.hash = createHash('sha256').update(prevHash + canonical(rec)).digest('hex');
  db.signals.push(rec); save();
  return rec;
}
export function listSignals() { return [...db.signals].reverse(); }
export function verifySignalChain() {
  let prevHash = 'GENESIS';
  for (const s of db.signals) {
    if (s.prevHash !== prevHash) return { ok: false, brokenAt: s.id, reason: 'prevHash mismatch' };
    const expect = createHash('sha256').update(prevHash + canonical(s)).digest('hex');
    if (expect !== s.hash) return { ok: false, brokenAt: s.id, reason: 'hash mismatch (record altered)' };
    prevHash = s.hash;
  }
  return { ok: true, count: db.signals.length };
}

// ── Journal trades ───────────────────────────────────────────────────────────
export function addTrade(userId, data) {
  const trade = { id: randomUUID(), userId, ...data, createdAt: new Date().toISOString() };
  db.trades.push(trade); save();
  return trade;
}
export function listTrades(userId) {
  return db.trades.filter(t => t.userId === userId).reverse();
}
export function journalStats(userId) {
  const ts = db.trades.filter(t => t.userId === userId && t.exitPrice != null);
  const wins = ts.filter(t => Number(t.pnlR) > 0).length;
  const losses = ts.filter(t => t.pnlR != null && Number(t.pnlR) < 0).length;
  const measured = ts.filter(t => Number.isFinite(t.pnlR)).length;
  return {
    trades: ts.length, wins, losses,
    winRate: measured ? +(wins / measured * 100).toFixed(1) : null,
    totalR: +ts.reduce((a, t) => a + (Number(t.pnlR) || 0), 0).toFixed(2),
  };
}

// ── Alerts ───────────────────────────────────────────────────────────────────
export function addAlert(userId, data) {
  const alert = { id: randomUUID(), userId, ...data, status: 'waiting', createdAt: new Date().toISOString() };
  db.alerts.push(alert); save();
  return alert;
}
export function listAlerts(userId) { return db.alerts.filter(a => a.userId === userId).reverse(); }
export function deleteAlert(userId, id) {
  const before = db.alerts.length;
  db.alerts = db.alerts.filter(a => !(a.id === id && a.userId === userId));
  if (db.alerts.length !== before) save();
  return db.alerts.length !== before;
}
export function waitingAlerts() { return db.alerts.filter(a => a.status === 'waiting'); }
export function markAlertTriggered(id, price) {
  const a = db.alerts.find(x => x.id === id);
  if (a) { a.status = 'triggered'; a.triggeredAt = new Date().toISOString(); a.triggeredPrice = price; save(); }
}
