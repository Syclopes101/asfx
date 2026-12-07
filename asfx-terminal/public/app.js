// ASFX Terminal frontend — vanilla JS, no build step.
import { apiUrl } from './api-client.js';
const $ = (s) => document.querySelector(s);
const state = {
  symbol: 'XAUUSD', tf: '15m', candles: [], quote: null, signals: [],
  symbols: [], timeframes: [], hoverIdx: -1, token: readToken(),
};
const TF_POLL = { '1m': 10000, '3m': 15000, '5m': 15000, '15m': 20000, '30m': 30000, '1h': 30000, '4h': 60000, '1d': 60000, '1w': 300000, '1mo': 300000 };
const TF_SECS = { '1m': 60, '3m': 180, '5m': 300, '15m': 900, '30m': 1800, '1h': 3600, '4h': 14400, '1d': 86400, '1w': 604800, '1mo': 2592000 };

function readToken() { try { return localStorage.getItem('asfx_token') || ''; } catch { return ''; } }
function saveToken(value) { state.token = value; try { if (value) localStorage.setItem('asfx_token', value); else localStorage.removeItem('asfx_token'); } catch { /* session-only in restricted frames */ } }
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const marks = { XAUUSD:['Au','commodity','Metals · futures proxy'], XAGUSD:['Ag','commodity','Metals · futures proxy'], NAS100:['NQ','index','Index · futures proxy'], US30:['DJ','index','Cash index'], USOIL:['CL','commodity','Energy · futures proxy'], EURUSD:['€','currency','Foreign exchange'], GBPUSD:['£','currency','Foreign exchange'], USDJPY:['¥','currency','Foreign exchange'], BTCUSD:['₿','crypto','Crypto · USDT market'], ETHUSD:['Ξ','crypto','Crypto · USDT market'] };
function elapsed(sec) { const s=Math.max(0,Math.floor(sec)); return !Number.isFinite(s)?'age unknown':s<60?`${s}s old`:s<3600?`${Math.floor(s/60)}m old`:s<86400?`${Math.floor(s/3600)}h old`:`${Math.floor(s/86400)}d old`; }
async function api(path, opts = {}) {
  const r = await fetch(apiUrl(path), {
    ...opts,
    headers: { 'Content-Type': 'application/json', ...(state.token ? { Authorization: `Bearer ${state.token}` } : {}), ...(opts.headers || {}) },
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) { const e = new Error(data.error || `HTTP ${r.status}`); e.status = r.status; throw e; }
  return data;
}
const fmt = (n, d = 2) => n == null || !Number.isFinite(n) ? '—' : Number(n).toLocaleString('en-ZA', { minimumFractionDigits: d, maximumFractionDigits: d });
const digitsFor = () => state.symbols.find(s => s.symbol === state.symbol)?.digits ?? 2;

// ── Chart ────────────────────────────────────────────────────────────────────
function ema(values, period) {
  const k = 2 / (period + 1); const out = []; let prev = null;
  values.forEach((v, i) => { prev = prev == null ? v : v * k + prev * (1 - k); out.push(i < period - 1 ? null : prev); });
  return out;
}
function barsForWidth(w) { return Math.max(40, Math.min(160, Math.floor((w - 72) / 4))); }
function drawChart() {
  const cv = $('#chart'), wrap = $('#chartWrap');
  const dpr = window.devicePixelRatio || 1;
  const W = wrap.clientWidth, H = wrap.clientHeight;
  if (!W || !H) return;
  if (cv.width !== Math.round(W*dpr) || cv.height !== Math.round(H*dpr)) { cv.width=Math.round(W*dpr); cv.height=Math.round(H*dpr); }
  const ctx = cv.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, W, H);
  const data = state.candles.slice(-barsForWidth(W));
  if (!data.length) { ctx.fillStyle = '#7c8aa0'; ctx.fillText('No candle data for this symbol/timeframe.', 16, 24); return; }

  const axisW = 72, volH = Math.round(H * 0.14), axisH = 22;
  const plotW = W - axisW, plotH = H - volH - axisH;
  let min = Infinity, max = -Infinity, volMax = 0;
  data.forEach(c => { min = Math.min(min, c.low); max = Math.max(max, c.high); volMax = Math.max(volMax, c.volume || 0); });
  const pad = (max - min) * 0.08 || max * 0.001; min -= pad; max += pad;
  const x = i => (i + 0.5) * (plotW / data.length);
  const y = p => ((max - p) / (max - min)) * plotH;
  const bw = Math.max(1, (plotW / data.length) * 0.62);

  ctx.font = '11px ui-monospace, monospace';
  // grid + price axis
  ctx.strokeStyle = '#1a2231'; ctx.fillStyle = '#7c8aa0'; ctx.lineWidth = 1;
  for (let g = 0; g <= 5; g++) {
    const p = min + (max - min) * g / 5, yy = y(p);
    ctx.beginPath(); ctx.moveTo(0, yy); ctx.lineTo(plotW, yy); ctx.stroke();
    ctx.fillText(fmt(p, digitsFor()), plotW + 6, yy + 4);
  }
  // time axis (sparse)
  const step = Math.ceil(data.length / Math.max(2, Math.floor(plotW / 110)));
  data.forEach((c, i) => {
    if (i % step) return;
    ctx.fillText(new Date(c.time * 1000).toISOString().slice(5, 16).replace('T', ' '), Math.max(2, x(i) - 28), H - 6);
  });
  // volume
  data.forEach((c, i) => {
    if (!volMax) return;
    const h = (c.volume / volMax) * volH;
    ctx.fillStyle = c.close >= c.open ? 'rgba(69,203,176,.42)' : 'rgba(236,118,133,.42)';
    ctx.fillRect(x(i) - bw / 2, plotH + volH - h, bw, h);
  });
  // candles
  data.forEach((c, i) => {
    const up = c.close >= c.open, col = up ? '#45cbb0' : '#ec7685';
    ctx.strokeStyle = col; ctx.fillStyle = col;
    ctx.beginPath(); ctx.moveTo(x(i), y(c.high)); ctx.lineTo(x(i), y(c.low)); ctx.stroke();
    const top = y(Math.max(c.open, c.close)), bot = y(Math.min(c.open, c.close));
    ctx.fillRect(x(i) - bw / 2, top, bw, Math.max(1, bot - top));
  });
  // EMAs
  const closes = state.candles.map(c => c.close);
  [[ema(closes, 20).slice(-data.length), '#f5a524'], [ema(closes, 50).slice(-data.length), '#4f8cff']].forEach(([line, col]) => {
    ctx.strokeStyle = col; ctx.lineWidth = 1.4; ctx.beginPath();
    line.forEach((v, i) => { if (v == null) return; i === 0 || line[i - 1] == null ? ctx.moveTo(x(i), y(v)) : ctx.lineTo(x(i), y(v)); });
    ctx.stroke(); ctx.lineWidth = 1;
  });
  // signal levels for this symbol
  const level = (price, col, label, dash = []) => {
    if (price == null || !Number.isFinite(price)) return;
    const yy = y(price); if (yy < -20 || yy > plotH + 20) return;
    ctx.strokeStyle = col; ctx.setLineDash(dash);
    ctx.beginPath(); ctx.moveTo(0, yy); ctx.lineTo(plotW, yy); ctx.stroke(); ctx.setLineDash([]);
    ctx.fillStyle = col; ctx.fillText(label, 6, yy - 4);
  };
  state.signals.filter(s => s.symbol === state.symbol).slice(0, 3).forEach(s => {
    level(s.entry, '#4f8cff', 'Entry'); level(s.stop, '#ec7685', 'SL');
    level(s.tp1, '#45cbb0', 'TP1'); level(s.tp2, '#45cbb0', 'TP2', [5, 4]);
  });
  // last price line
  const last = data[data.length - 1];
  if (last) {
    const yy = y(last.close);
    ctx.strokeStyle = '#d7dee8'; ctx.setLineDash([3, 3]);
    ctx.beginPath(); ctx.moveTo(0, yy); ctx.lineTo(plotW, yy); ctx.stroke(); ctx.setLineDash([]);
    ctx.fillStyle = '#1e2635'; ctx.fillRect(plotW, yy - 9, axisW, 18);
    ctx.fillStyle = '#d7dee8'; ctx.fillText(fmt(last.close, digitsFor()), plotW + 6, yy + 4);
  }
  // crosshair
  if (state.hoverIdx >= 0 && state.hoverIdx < data.length) {
    ctx.strokeStyle = '#3a4a63';
    ctx.beginPath(); ctx.moveTo(x(state.hoverIdx), 0); ctx.lineTo(x(state.hoverIdx), plotH); ctx.stroke();
  }
  updateLegend(data[state.hoverIdx >= 0 ? state.hoverIdx : data.length - 1]);
}
function updateLegend(c) {
  if (!c) return;
  const chg = c.close - c.open;
  $('#ohlcLegend').innerHTML =
    `${new Date(c.time * 1000).toISOString().replace('T', ' ').slice(0, 16)}Z · O ${fmt(c.open, digitsFor())} H ${fmt(c.high, digitsFor())} L ${fmt(c.low, digitsFor())} C ${fmt(c.close, digitsFor())} <span class="${chg >= 0 ? 'pos' : 'neg'}">${chg >= 0 ? '+' : ''}${fmt(chg, digitsFor())}</span>`;
}
$('#chart').addEventListener('mousemove', (e) => {
  const rect = e.target.getBoundingClientRect();
  const data = state.candles.slice(-barsForWidth(rect.width));
  const i = Math.floor(((e.clientX - rect.left) / (rect.width - 72)) * data.length);
  state.hoverIdx = i >= 0 && i < data.length ? i : -1;
  drawChart();
});
$('#chart').addEventListener('mouseleave', () => { state.hoverIdx = -1; drawChart(); });
if ('ResizeObserver' in window) new ResizeObserver(drawChart).observe($('#chartWrap'));
else window.addEventListener('resize', drawChart);

// ── Data loading ─────────────────────────────────────────────────────────────
let pendingBars, pendingQuote;
async function loadCandles() {
  const {symbol, tf} = state, key = symbol + '/' + tf;
  if (pendingBars?.key === key) return;
  const job = pendingBars = {key};
  try {
    const d = await api(`/api/market/prices?symbol=${symbol}&tf=${tf}`);
    if (pendingBars !== job) return;
    state.candles = d.candles;
    const stale = d.staleSec != null && d.staleSec > TF_SECS[tf] * 3;
    const banner = $('#chartBanner');
    banner.textContent = !d.candles.length ? 'No candles returned by the source.' : stale ? `Last candle ${elapsed(d.staleSec)} · market may be closed` : '';
    banner.classList.toggle('hidden', !banner.textContent);
    $('#gapNote').textContent = `${d.source} · ${d.candles.length} bars · ${d.gapCount ? `at least ${d.gapCount} missing intervals (includes scheduled closures)` : 'no gaps detected'}.`;
    if (!d.candles.length) $('#ohlcLegend').textContent = 'OHLC unavailable';
    drawChart();
  } catch (e) {
    if (pendingBars !== job) return;
    $('#chartBanner').textContent = 'Candle feed unavailable'; $('#chartBanner').classList.remove('hidden');
    $('#gapNote').textContent = `Could not refresh bars: ${e.message}`;
    if (!state.candles.length) $('#ohlcLegend').textContent = 'OHLC unavailable';
  } finally { if (pendingBars === job) pendingBars = null; }
}
async function loadQuote() {
  const symbol = state.symbol;
  if (pendingQuote?.symbol === symbol) return;
  const job = pendingQuote = {symbol};
  try {
    const q = await api(`/api/market/quote?symbol=${symbol}`);
    if (pendingQuote !== job) return;
    state.quote = q;
    const d = digitsFor();
    $('#quotePrice').textContent = fmt(q.price, d);
    $('#quoteMeta').innerHTML = q.changePct == null ? 'Change unavailable' : `<span class="${q.changePct >= 0 ? 'pos' : 'neg'}">${q.changePct >= 0 ? '+' : ''}${fmt(q.changePct,2)}%</span> vs reference close`;
    $('#dayHigh').textContent = fmt(q.dayHigh,d); $('#dayLow').textContent = fmt(q.dayLow,d);
    $('#quoteSpread').textContent = q.spreadUnknown ? 'Not quoted' : fmt(q.spread,d);
    const badge = $('#sourceBadge'), old = q.sources.some(s => s.ageSec > 300);
    const names = q.sources.map(s => `${s.name === 'binance' ? `Binance ${state.symbols.find(x=>x.symbol === symbol)?.binance}` : s.name.replace('yahoo:', 'Yahoo ')}: ${fmt(s.price,d)} (${elapsed(s.ageSec)})`).join(' · ');
    const compare = q.sources.length < 2 ? 'Single source' : `Two sources · difference ${fmt(q.divergencePct,2)}%`;
    badge.textContent = `${compare}${q.divergenceFlag?' · divergence warning':''} — ${names}`;
    badge.className = 'badge' + (q.divergenceFlag || old || q.sourceErrors?.length ? ' warn' : q.sources.length > 1 ? ' ok' : '');
    badge.title = `Fetched ${new Date(q.receivedAt*1000).toISOString()}${q.bid==null?' · no executable bid/ask':` · bid ${fmt(q.bid,d)}, ask ${fmt(q.ask,d)}`}`;
    if (!$('#sigEntry').value && !$('#sigStop').value && Number.isFinite(q.price)) suggestLevels(q.price);
    riskCalc();
  } catch (e) {
    if (pendingQuote !== job) return;
    $('#sourceBadge').textContent = `Quote feed unavailable: ${e.message}`; $('#sourceBadge').className = 'badge warn';
    $('#quoteMeta').textContent = state.quote ? 'Last received quote · refresh failed' : 'No quote available';
  } finally { if (pendingQuote === job) pendingQuote = null; }
}
function suggestLevels(price) {
  const last = state.candles[state.candles.length - 1];
  const risk = last ? Math.max((last.high - last.low), price * 0.001) : price * 0.002;
  const dir = $('#sigDir').value === 'SELL' ? -1 : 1;
  $('#sigEntry').value = price.toFixed(digitsFor());
  $('#sigStop').value = (price - dir * risk).toFixed(digitsFor());
  $('#sigTp1').value = (price + dir * risk * 1.5).toFixed(digitsFor());
  $('#sigTp2').value = (price + dir * risk * 3).toFixed(digitsFor());
  updateRR();
}
function updateRR() {
  const dir = $('#sigDir').value === 'SELL' ? -1 : 1;
  const e = Number($('#sigEntry').value), s = Number($('#sigStop').value);
  const risk = Math.abs(e - s);
  if (!risk) { $('#rrBox').textContent = 'Risk —'; return; }
  const rr = (lvl) => lvl === '' || lvl == null ? '—' : (dir * (Number(lvl) - e) / risk).toFixed(2) + 'R';
  $('#rrBox').textContent = `Risk ${fmt(risk, digitsFor())} · RR1 ${rr($('#sigTp1').value)} · RR2 ${rr($('#sigTp2').value)}`;
}
['sigDir', 'sigEntry', 'sigStop', 'sigTp1', 'sigTp2'].forEach(id => document.getElementById(id).addEventListener('input', updateRR));

// ── Signals ──────────────────────────────────────────────────────────────────
function feedback(id, text, error=false) { const el=document.getElementById(id); el.textContent=text; el.classList.toggle('error',error); }
function needAccount(id) { if(state.token) return false; feedback(id,'Sign in to save this to your desk.',true); $('#accountMenu').open=true; $('#authEmail').focus(); return true; }
function gradeText(g, digits) {
  if(!g) return 'Grade unavailable';
  const parts=[esc(g.status.replaceAll('_',' '))];
  if(g.outcomeR != null) parts.push(`<span class="${g.outcomeR>=0?'pos':'neg'}">${g.outcomeR>=0?'+':''}${fmt(g.outcomeR,2)}R</span>`);
  if(g.confidence) parts.push(esc(g.confidence)+(g.tickCount?` (${fmt(g.tickCount,0)} trades${g.tickComplete===false?', partial history':''})`:''));
  if(g.ambiguous) parts.push(`<span class="pill warn">Candle ambiguity</span> ${esc(g.bounds?.pessimisticStatus)} ${fmt(g.bounds?.pessimisticR)}R … ${esc(g.bounds?.optimisticStatus)} ${fmt(g.bounds?.optimisticR)}R`);
  if(g.fill) parts.push(`Fill ${fmt(g.fill.price,digits)} (${esc(g.fill.model||'simulated trade tick')})`);
  return parts.join(' · ');
}
let signalUpdate=0;
async function loadSignals() {
  const id=++signalUpdate;
  try {
    const {signals,chain}=await api('/api/signals'); if(id!==signalUpdate) return; state.signals=signals;
    $('#chainState').textContent=chain?.ok ? `${chain.count} published · hash chain checked` : 'Warning: signal chain did not verify';
    $('#signalList').innerHTML=signals.length ? signals.map(s=>{
      const d=state.symbols.find(x=>x.symbol===s.symbol)?.digits??2;
      return `<article class="card"><div class="row"><b>${esc(s.symbol)}</b><span class="pill ${s.direction==='BUY'?'buy':'sell'}">${esc(s.direction)} ${esc(s.entryType)}</span><span class="mono">Entry ${fmt(s.entry,d)} · Stop ${fmt(s.stop,d)} · T1 ${fmt(s.tp1,d)} · T2 ${fmt(s.tp2,d)}</span></div><div class="small">${gradeText(s.grade,d)}</div><div class="muted small">${new Date(s.generatedAt*1000).toISOString().slice(0,19).replace('T',' ')} UTC · Quote ${fmt(s.priceAtSignal,d)} · ${s.spreadUnknown?'spread unknown':'spread '+fmt(s.spreadPoints,d)} · <span title="${esc(s.hash)}">#${esc(s.hash.slice(0,8))}</span></div></article>`;
    }).join('') : '<p class="empty">No signals published yet. Use the signal ticket to record your first idea.</p>';
    drawChart();
  } catch(e) { if(id===signalUpdate) $('#signalList').textContent=`Signal log unavailable: ${e.message}`; }
}
function selectTab(tab,focus=false) {
  document.querySelectorAll('[role=tab]').forEach(t=>{const on=t===tab; t.setAttribute('aria-selected',String(on));t.tabIndex=on?0:-1; document.getElementById(t.getAttribute('aria-controls')).hidden=!on;});
  if(focus) tab.focus();
}
const tabs=[...document.querySelectorAll('[role=tab]')];
tabs.forEach((t,i)=>{t.addEventListener('click',()=>selectTab(t)); t.addEventListener('keydown',e=>{const next=({ArrowRight:(i+1)%tabs.length,ArrowLeft:(i-1+tabs.length)%tabs.length,Home:0,End:tabs.length-1})[e.key];if(next!==undefined){e.preventDefault();selectTab(tabs[next],true);}});});
function formJob(form, msg, fn) {
  $(form).addEventListener('submit',async e=>{e.preventDefault();if(needAccount(msg)) return;const btn=e.currentTarget.querySelector('button[type=submit]');if(btn.disabled) return;btn.disabled=true;
    feedback(msg,'Saving…');try{await fn();}catch(err){feedback(msg,err.message,true);}finally{btn.disabled=false;}});
}
formJob('#signalForm','signalMsg',async()=>{
  const numOrNull=id=>$(id).value===''?null:Number($(id).value);
  const body={symbol:state.symbol,direction:$('#sigDir').value,entryType:$('#sigType').value,entry:numOrNull('#sigEntry'),stop:numOrNull('#sigStop'),tp1:numOrNull('#sigTp1'),tp2:numOrNull('#sigTp2'),expiresInSec:$('#sigExp').value===''?null:Math.round(Number($('#sigExp').value)*3600)};
  await api('/api/signals',{method:'POST',body:JSON.stringify(body)}); feedback('signalMsg',`${body.symbol} signal published. See Desk activity.`);selectTab($('#tabSignals'));await loadSignals();
});
function resetPrivateViews() { $('#tradeList').textContent='';$('#journalStats').textContent='Sign in to see your journal.';$('#alertList').textContent=''; }
async function loadJournal() {
  const token=state.token;if(!token) return;
  try {
    const [trades,stats,alerts]=await Promise.all([api('/api/journal/trades'),api('/api/journal/stats'),api('/api/alerts')]); if(token!==state.token) return;
    $('#journalStats').textContent=`${stats.trades} closed · ${stats.wins} wins / ${stats.losses} losses`+(stats.winRate!=null?` · ${stats.winRate}% win rate · ${stats.totalR}R total`:'');
    $('#tradeList').innerHTML=trades.trades.length?`<table><thead><tr><th>Symbol</th><th>Side</th><th>Entry</th><th>Exit</th><th>R</th></tr></thead><tbody>`+trades.trades.slice(0,10).map(t=>{const d=state.symbols.find(s=>s.symbol===t.symbol)?.digits??2;return `<tr><td>${esc(t.symbol)}</td><td>${esc(t.direction)}</td><td>${fmt(t.entry,d)}</td><td>${fmt(t.exitPrice,d)}</td><td>${fmt(t.pnlR,2)}</td></tr>`;}).join('')+'</tbody></table>':'<p class="empty">No journal entries yet.</p>';
    $('#alertList').innerHTML=alerts.alerts.length?alerts.alerts.map(a=>{const d=state.symbols.find(s=>s.symbol===a.symbol)?.digits??2;return `<div class="row card"><b>${esc(a.symbol)}</b> ${esc(a.direction)} ${fmt(a.price,d)} · ${esc(a.status)}${a.status==='triggered'?' at '+fmt(a.triggeredPrice,d):''} <button type="button" data-del="${esc(a.id)}" aria-label="Remove alert">Remove</button></div>`;}).join(''):'<p class="empty">No price alerts saved.</p>';
  } catch(e) { if(token===state.token) {$('#journalStats').textContent=`Account data unavailable: ${e.message}`; $('#alertList').textContent=`Alerts unavailable: ${e.message}`;} }
}
$('#alertList').addEventListener('click',async e=>{const btn=e.target.closest('[data-del]');if(!btn)return;btn.disabled=true;try{await api(`/api/alerts/${encodeURIComponent(btn.dataset.del)}`,{method:'DELETE'});feedback('alertMsg','Alert removed.');await loadJournal();}catch(err){feedback('alertMsg',err.message,true);btn.disabled=false;}});
formJob('#tradeForm','tradeMsg',async()=>{const body={symbol:$('#trSymbol').value.trim().toUpperCase(),direction:$('#trDir').value,entry:Number($('#trEntry').value),stop:$('#trStop').value===''?null:Number($('#trStop').value),exitPrice:$('#trExit').value===''?null:Number($('#trExit').value)};await api('/api/journal/trades',{method:'POST',body:JSON.stringify(body)});feedback('tradeMsg','Trade logged.');await loadJournal();});
formJob('#alertForm','alertMsg',async()=>{const body={symbol:$('#alSymbol').value.trim().toUpperCase(),direction:$('#alDir').value,price:Number($('#alPrice').value)};await api('/api/alerts',{method:'POST',body:JSON.stringify(body)});feedback('alertMsg','Alert saved.');await loadJournal();});
function riskCalc() {
  const acc=Number($('#rcAccount').value),pct=Number($('#rcRisk').value),stop=Number($('#rcStop').value);const valid=acc>0&&pct>0&&pct<=100&&stop>0;
  $('#rcOut').textContent=valid?`Risk $${fmt(acc*pct/100)} · ${fmt(acc*pct/100/stop,4)} units`:'Enter account, risk and stop distance.';
}
['rcAccount','rcRisk','rcStop'].forEach(id=>document.getElementById(id).addEventListener('input',riskCalc));
function authState(email) {$('#accountLabel').textContent=email?'Account':'Sign in';$('#authForm').hidden=!!email;$('#logoutBtn').hidden=!email;$('#authState').textContent=email?`Signed in as ${email}`:'';}
$('#authForm').addEventListener('submit',async e=>{e.preventDefault();const btn=e.submitter||$('#loginBtn');const mode=btn.id==='registerBtn'?'register':'login';btn.disabled=true;
  try{const d=await api(`/api/auth/${mode}`,{method:'POST',body:JSON.stringify({email:$('#authEmail').value,password:$('#authPass').value})});saveToken(d.token);authState(d.user.email);$('#authPass').value='';$('#accountMenu').open=false;['signalMsg','tradeMsg','alertMsg'].forEach(id=>feedback(id,''));await loadJournal();}catch(err){$('#authState').textContent=err.message;}finally{btn.disabled=false;}});
$('#logoutBtn').addEventListener('click',async()=>{try{await api('/api/auth/logout',{method:'POST'});saveToken('');authState('');resetPrivateViews();$('#accountMenu').open=false;['signalMsg','tradeMsg','alertMsg'].forEach(id=>feedback(id,''));}catch(e){$('#authState').textContent=`Sign-out failed: ${e.message}`;}});
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&$('#accountMenu').open){$('#accountMenu').open=false;$('#accountMenu summary').focus();}});
document.addEventListener('pointerdown',e=>{if($('#accountMenu').open&&!$('#accountMenu').contains(e.target))$('#accountMenu').open=false;});
let candleTimer,quoteTimer;
function restartTimers(){clearInterval(candleTimer);clearInterval(quoteTimer);candleTimer=setInterval(()=>{if(!document.hidden)loadCandles();},TF_POLL[state.tf]||20000);quoteTimer=setInterval(()=>{if(!document.hidden)loadQuote();},5000);}
function clearChart(){state.candles=[];state.hoverIdx=-1;$('#ohlcLegend').textContent='Loading candles…';$('#gapNote').textContent='';$('#chartBanner').classList.add('hidden');drawChart();}
function useSymbol(symbol){
  const spec=state.symbols.find(s=>s.symbol===symbol);if(!spec)return;
  state.symbol=symbol;state.quote=null;clearChart();$('#symTitle').textContent=spec.label;$('#assetClass').textContent=marks[symbol]?.[2]||'Instrument';$('#symCode').textContent=symbol;
  document.querySelectorAll('[data-sym]').forEach(b=>{const on=b.dataset.sym===symbol;b.classList.toggle('active',on);b.setAttribute('aria-pressed',String(on));});
  ['#quotePrice','#dayHigh','#dayLow','#quoteSpread'].forEach(x=>$(x).textContent='—');$('#sourceBadge').className='badge';$('#sourceBadge').textContent='Loading quote sources…';$('#quoteMeta').textContent='Waiting for quote';
  ['#sigEntry','#sigStop','#sigTp1','#sigTp2'].forEach(x=>$(x).value='');updateRR();feedback('signalMsg','');$('#trSymbol').value=symbol;$('#alSymbol').value=symbol;loadCandles();loadQuote();
}
$('#sigDir').addEventListener('change',()=>{ // Mirror the stop/target distances, retaining the ticket entry.
  const entry=Number($('#sigEntry').value),dir=$('#sigDir').value==='BUY'?1:-1;if(!(entry>0))return;
  for(const [id,side] of [['#sigStop',-1],['#sigTp1',1],['#sigTp2',1]])if($(id).value!=='')$(id).value=(entry+side*dir*Math.abs(Number($(id).value)-entry)).toFixed(digitsFor());updateRR();
});
function clock(){ $('#clock').textContent=new Date().toISOString().slice(11,19); }clock();setInterval(()=>{if(!document.hidden)clock();},1000);
async function boot(){
  const d=await api('/api/symbols');state.symbols=d.symbols;state.timeframes=d.timeframes;$('#marketCount').textContent=d.symbols.length;
  $('#symbolBar').innerHTML=d.symbols.map(s=>{const m=marks[s.symbol]||['•','index','Instrument'];return `<button type="button" class="sym-btn" data-sym="${esc(s.symbol)}" title="${esc(s.label)}" aria-label="${esc(s.label)} ${esc(s.symbol)}"><span class="asset-icon ${m[1]}" aria-hidden="true">${m[0]}</span><span class="sym-copy"><b>${esc(s.symbol)}</b><small>${esc(s.label)}</small></span></button>`;}).join('');
  $('#instruments').innerHTML=d.symbols.map(s=>`<option value="${esc(s.symbol)}"></option>`).join('');
  $('#tfBar').innerHTML=d.timeframes.map(t=>`<button type="button" data-tf="${esc(t)}" class="${t===state.tf?'active':''}" aria-pressed="${t===state.tf}">${esc(t)}</button>`).join('');
  $('#symbolBar').addEventListener('click',e=>{const b=e.target.closest('[data-sym]');if(b&&b.dataset.sym!==state.symbol)useSymbol(b.dataset.sym);});
  $('#tfBar').addEventListener('click',e=>{const b=e.target.closest('[data-tf]');if(!b||b.dataset.tf===state.tf)return;state.tf=b.dataset.tf;document.querySelectorAll('[data-tf]').forEach(x=>{x.classList.toggle('active',x===b);x.setAttribute('aria-pressed',String(x===b));});clearChart();loadCandles();restartTimers();});
  useSymbol(state.symbol);loadSignals();restartTimers();
  if(state.token){try{const me=await api('/api/auth/me');authState(me.email);loadJournal();}catch(e){if(e.status===401)saveToken('');authState('');}}
  setInterval(()=>{if(!document.hidden){loadSignals();loadJournal();}},30000);
}
boot().catch(e=>{$('#symTitle').textContent='Desk unavailable';$('#ohlcLegend').textContent=`Could not load instruments: ${e.message}`;});
