-- ASFX Terminal — Postgres/Supabase schema (production version of lib/store.js)
-- The Node prototype uses a JSON file; this is the same model scaled up.
-- Run in Supabase SQL editor (or psql). Requires pgcrypto for gen_random_uuid().

create extension if not exists pgcrypto;

-- ── Signals: immutable, hash-chained, with provenance ───────────────────────
create table if not exists signals (
  id             uuid primary key default gen_random_uuid(),
  symbol         text not null,
  direction      text not null check (direction in ('BUY','SELL')),
  entry_type     text not null check (entry_type in ('limit','stop','market')),
  entry          numeric not null,
  stop           numeric not null,
  tp1            numeric,
  tp2            numeric,
  generated_at   timestamptz not null default now(),
  expires_at     timestamptz,
  price_at_signal numeric,               -- snapshot at creation
  spread_points  numeric not null default 0,
  spread_unknown boolean not null default false,  -- single-price source?
  quote_sources  jsonb not null default '[]',     -- [{name, price, time}] cross-check snapshot
  tick_size      numeric,
  created_by     uuid,                   -- auth.users id in Supabase
  notes          text,
  prev_hash      text not null,
  hash           text not null,          -- sha256(prev_hash || canonical record) — verify in app code
  created_at     timestamptz not null default now()
);
create index if not exists signals_symbol_time_idx on signals (symbol, generated_at desc);

-- ── Grades: computed outcomes stored separately so re-grading never rewrites history ──
create table if not exists signal_grades (
  id            uuid primary key default gen_random_uuid(),
  signal_id     uuid not null references signals(id) on delete cascade,
  status        text not null,           -- tp2|sl|tp1|closed_be|expired_flat|not_triggered|live|waiting
  outcome_r     numeric,
  fill_price    numeric,
  fill_time     timestamptz,
  exit_price    numeric,
  exit_time     timestamptz,
  ambiguous     boolean not null default false,  -- intrabar ambiguity (candle mode)
  pessimistic_r numeric,
  optimistic_r  numeric,
  confidence    text not null check (confidence in ('tick','candle')),
  fill_model    text not null,           -- 'through' | 'touch'
  fee_r         numeric not null default 0,
  slippage_ticks numeric not null default 0,
  reason        text,
  graded_at     timestamptz not null default now()
);
create index if not exists grades_signal_idx on signal_grades (signal_id, graded_at desc);

-- ── Candles with provenance + gap detection support ─────────────────────────
create table if not exists candles (
  symbol     text not null,
  timeframe  text not null,
  time       timestamptz not null,
  open       numeric not null, high numeric not null, low numeric not null, close numeric not null,
  volume     numeric,
  source     text not null,              -- 'binance' | 'yahoo:GC=F' | ...
  fetched_at timestamptz not null default now(),
  primary key (symbol, timeframe, time)
);
-- Tick trades for crypto grading (partition by month in production):
create table if not exists ticks (
  symbol text not null,
  time   timestamptz not null,
  price  numeric not null,
  qty    numeric,
  source text not null default 'binance-aggTrades'
);
create index if not exists ticks_symbol_time_idx on ticks (symbol, time);

-- ── Journal & alerts ────────────────────────────────────────────────────────
create table if not exists journal_trades (
  id        uuid primary key default gen_random_uuid(),
  user_id   uuid not null,
  symbol    text not null,
  direction text not null check (direction in ('BUY','SELL')),
  entry     numeric not null,
  stop      numeric,
  exit_price numeric,
  pnl_r     numeric,                     -- computed server-side, never client-supplied trustingly
  signal_id uuid references signals(id),
  notes     text,
  created_at timestamptz not null default now()
);

create table if not exists price_alerts (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null,
  symbol      text not null,
  direction   text not null check (direction in ('above','below')),
  price       numeric not null,
  status      text not null default 'waiting' check (status in ('waiting','triggered','cancelled')),
  triggered_at timestamptz,
  triggered_price numeric,
  created_at  timestamptz not null default now()
);

-- ── Row Level Security (Supabase): users only touch their own rows ─────────
alter table journal_trades enable row level security;
alter table price_alerts   enable row level security;
alter table signals        enable row level security;
alter table signal_grades  enable row level security;
alter table candles        enable row level security;
alter table ticks          enable row level security;

create policy "own trades"   on journal_trades for all using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "own alerts"   on price_alerts   for all using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "signals readable" on signals for select using (true);
create policy "grades readable"  on signal_grades for select using (true);
create policy "candles readable" on candles for select using (true);
create policy "ticks readable"   on ticks for select using (true);
-- Writes to signals/candles/ticks should go through your server (service role),
-- which snapshots quotes and maintains the hash chain. Do not grant direct inserts.
