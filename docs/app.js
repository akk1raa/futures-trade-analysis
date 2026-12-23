'use strict';
/* Asia range trade journal.
   Data: one document per trade in `trades`, one per custom case in `cases` (db capability),
   with a localStorage fallback when the page has no database. */

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const col = { bg: '#010407', line: '#1c2427', tx: '#d6f3fa', mu: '#8a9ea5', ac: '#2fd0f0', ice: '#b9ecfa', win: '#35f0dc', loss: '#7f86ff', warn: '#eafcff', be: '#8fb3bf' };
const still = matchMedia('(prefers-reduced-motion: reduce)').matches;

/* ---------- strategy constants (edit here as the rules firm up) ---------- */
const PT = 20;                                   // NQ dollars per point, per mini
const RULES = { maxFromLine: 8,   /* only splits near and far entries in the stats */
  rrMin: 6, rrMax: 10, rrTol: 0.3, bands: { 1: [200, 400], 2: [500, 700] },
  lock: { 1: { at: 500, to: 100 }, 2: { at: 700, to: 180 } } };   // open profit that triggers the stop move, and the profit it locks
const BUILTIN = [{ id: 'breakout', name: 'Breakout + retest' }, { id: 'consolidation', name: 'Consolidation' }];
const MISTAKES = ['Chased entry', 'No retest', 'Weak rejection', 'Traded the open noise', 'No conviction', 'Entered mid-range', 'Against bias', 'Stop too tight', 'Stop too wide', 'Moved stop', 'Cut winner early', 'Gave back locked profit', 'Oversized', 'Outside session'];
const BIAS = { bull: 'Bullish', bear: 'Bearish', unsure: 'Unsure' };

/* ---------- state ---------- */
const S = { src: '', trades: [], cases: [], verdicts: [], blind: [], mode: 'loading', sel: null, part: 'range', seed: 11, focus: null, dirty: false, editing: null };
let view = 'overview', T = 0;

function rng(seed) { let a = seed >>> 0; return () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
const hash = s => { let h = 2166136261; for (const c of String(s)) h = Math.imul(h ^ c.charCodeAt(0), 16777619); return h >>> 0; };
const q = x => Math.round(x * 4) / 4;

/* ---------- where the numbers come from: the user's own trades, or the backtest on sample nights ---------- */
const SRC = { mine: 'My trades', all: 'Backtest all', limit: 'Backtest wait' };
let btJ = { all: [], limit: [] };                             // filled by backtest.js once its files load
const pickOf = t => t.bt ? (S.blind.find(x => x.id === 'b-' + t.bt.t) || {}).v : undefined;   // blind test answer for this trade, if any
const real = () => S.trades;
const srcNow = () => S.src || (S.trades.length ? 'mine' : 'all'), usingEx = () => srcNow() !== 'mine';
const shown = () => usingEx() ? btJ[srcNow()] : S.trades.slice().sort((a, b) => (a.date + (a.time || '')).localeCompare(b.date + (b.time || '')));
const setups = () => BUILTIN.concat(S.cases.map(c => ({ id: c.id, name: c.name })));
const setupName = id => (setups().find(s => s.id === id) || { name: id || 'Unlabelled' }).name;

/* ---------- derived numbers and rule checks for one trade ---------- */
const hhmm = m => String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
const tokyoCache = {};
function tokyoOpen(date) {                                    // minutes past midnight ET: 19:00 in winter, 20:00 in summer
  if (tokyoCache[date]) return tokyoCache[date]; const d = new Date(date + 'T00:00:00Z'); if (isNaN(d)) return 1140; d.setUTCDate(d.getUTCDate() + 1);
  return tokyoCache[date] = (+new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: '2-digit', hour12: false }).format(d) % 24) * 60;
}
function derive(t) {
  const sign = t.dir === 'long' ? 1 : -1, level = t.line === 'top' ? t.rangeHigh : t.rangeLow;
  const riskPts = Math.abs(t.entry - t.stop), rewardPts = (t.target - t.entry) * sign;
  const rr = riskPts ? rewardPts / riskPts : 0;
  const closed = t.exit != null && isFinite(t.exit);
  const riskUsd = riskPts * PT * t.contracts, pnl = closed && riskPts ? (t.exit - t.entry) * sign * PT * t.contracts - (t.fee || 0) : null, R = pnl == null ? null : pnl / riskUsd;
  const outcome = R == null ? 'open' : R > .15 ? 'win' : R < -.15 ? 'loss' : 'be';
  const fromLine = (t.entry - level) * sign;                 // + = entered past the line, away from the stop
  const band = RULES.bands[t.contracts];
  const mins = t.time ? +t.time.slice(0, 2) * 60 + +t.time.slice(3, 5) : null;
  const custom = !BUILTIN.some(b => b.id === t.setup);
  const lk = RULES.lock[t.contracts] || null, hitTrig = lk && t.mfe != null ? t.mfe >= lk.at : null, fullUsd = rewardPts * PT * t.contracts;
  let planPnl = pnl;                                          // the result if the lock and target rules were followed
  if (closed && lk && t.mfe != null) { if (fullUsd > 0 && t.mfe >= fullUsd - 1) planPnl = Math.max(pnl, fullUsd); else if (hitTrig) planPnl = Math.max(pnl, lk.to); }
  const planR = planPnl == null || !riskUsd ? R : planPnl / riskUsd;
  const safeMin = tokyoOpen(t.date) + 30;                    // 30 minutes after Tokyo opens
  const checks = [
    { k: 'Distance from the line', ok: null, d: `${Math.abs(fromLine).toFixed(2)} pts · your judgment call, no fixed limit`, auto: 'Chased entry' },
    { k: 'Stop inside your fixed risk', ok: band ? riskUsd >= band[0] && riskUsd <= band[1] : null, d: band ? `$${Math.round(riskUsd)} · band $${band[0]} to $${band[1]} for ${t.contracts} mini${t.contracts > 1 ? 's' : ''}` : `No band set for ${t.contracts} minis`, auto: band && riskUsd > band[1] ? 'Oversized' : 'Stop too tight' },
    { k: `Target between 1:${RULES.rrMin} and 1:${RULES.rrMax}`, ok: rr >= RULES.rrMin - RULES.rrTol && rr <= RULES.rrMax + RULES.rrTol, d: `Planned 1:${rr.toFixed(2)}`, auto: rr < RULES.rrMin ? `Target under 1:${RULES.rrMin}` : `Target over 1:${RULES.rrMax}` },
    { k: 'Stop on the right side of the line', ok: custom ? null : (level - t.stop) * sign > 0, d: custom ? 'Not graded for custom cases yet' : t.setup === 'breakout' ? 'Breakout: just back inside the range' : 'Consolidation: just outside the range', auto: 'Stop not past the line' },
    { k: 'Profit locked at the trigger', ok: hitTrig && closed ? pnl >= lk.to * .8 : null,
      d: !lk ? `No lock rule for ${t.contracts} minis` : t.mfe == null ? 'No highest open profit logged' : hitTrig ? `Peaked at +$${Math.round(t.mfe)} · at +$${lk.at} the stop moves to +$${lk.to}` : `Peaked at +$${Math.round(t.mfe)}, under the +$${lk.at} trigger`, auto: 'Gave back locked profit' },
    { k: 'Patient around the opens', ok: mins == null || mins < 1080 || mins >= safeMin ? (mins == null || (mins > 180 && mins < 1080) ? null : true) : t.bias !== 'unsure', d: mins == null ? 'No entry time logged' : mins >= 1080 && mins < safeMin ? `Before ${hhmm(safeMin)} ET · fine only with a clear 4H bias (yours: ${BIAS[t.bias].toLowerCase()})` : `After the safer start, ${hhmm(safeMin)} ET`, auto: 'Early without clear bias' },
    { k: 'Taken during Asia', ok: mins == null ? null : mins >= 1080 || mins <= 180, d: mins == null ? 'No entry time logged' : `${t.time} ET · session 18:00 to 03:00`, auto: 'Outside session' },
  ];
  const graded = checks.filter(c => c.ok != null);
  const score = graded.length ? graded.filter(c => c.ok).length / graded.length : null;
  const aligned = (t.bias === 'bull' && t.dir === 'long') || (t.bias === 'bear' && t.dir === 'short') ? 'with' : t.bias === 'unsure' ? 'unsure' : 'against';
  let better = null;                                          // same stop and target, entry moved to the line
  if (!custom && fromLine > 1 && riskPts - fromLine > 2) {
    const r2 = riskPts - fromLine;
    better = { riskPts: r2, riskUsd: r2 * PT * t.contracts, rr: (rewardPts + fromLine) / r2, R: R == null ? null : ((t.exit - t.entry) * sign + fromLine) / r2 };
  }
  return { sign, level, riskPts, rewardPts, rr, R, riskUsd, pnl, outcome, fromLine, checks, score, aligned, better, closed, lk, hitTrig, planR, planPnl };
}
const withD = t => ({ t, d: derive(t) });

function stats(list) {
  const all = list.map(withD), c = all.filter(x => x.d.closed);
  const n = c.length, wins = c.filter(x => x.d.outcome === 'win'), losses = c.filter(x => x.d.outcome === 'loss');
  const sum = (a, f) => a.reduce((s, x) => s + f(x), 0);
  const totR = sum(c, x => x.d.R), net = sum(c, x => x.d.pnl);
  const sc = all.filter(x => x.d.score != null);
  let eq = 0, peak = 0, dd = 0; c.forEach(x => { eq += x.d.R; peak = Math.max(peak, eq); dd = Math.max(dd, peak - eq); });
  return { n, total: all.length, wins: wins.length, losses: losses.length, be: n - wins.length - losses.length,
    winRate: n ? wins.length / n : null, avgR: n ? totR / n : null, totR, net, exp: n ? net / n : null,
    avgWin: wins.length ? sum(wins, x => x.d.R) / wins.length : null, avgLoss: losses.length ? sum(losses, x => x.d.R) / losses.length : null,
    adherence: sc.length ? sum(sc, x => x.d.score) / sc.length : null, dd };
}

/* ---------- formatting ---------- */
const px = x => Number(x).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fR = x => x == null ? '–' : (x >= 0 ? '+' : '−') + Math.abs(x).toFixed(2) + 'R';
const fUsd = x => x == null ? '–' : (x < 0 ? '−' : x > 0 ? '+' : '') + '$' + Math.abs(Math.round(x)).toLocaleString('en-US');
const fPct = x => x == null ? '–' : Math.round(x * 100) + '%';
const sg = x => x == null || Math.abs(x) < 1e-9 ? '' : x > 0 ? 'pos' : 'neg';
const dShort = s => { const [y, m, d] = s.split('-'); return ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][m - 1] + ' ' + (+d) + (y ? '' : ''); };
const dots = d => `<span class="dots" title="${d.checks.filter(c => c.ok).length} of ${d.checks.filter(c => c.ok != null).length} rules followed">${d.checks.map(c => `<i class="${c.ok == null ? '' : c.ok ? 'y' : 'n'}"></i>`).join('')}</span>`;

/* ---------- storage ---------- */
const LS = 'asiaRangeJournal.v1';
const lsLoad = () => { try { return JSON.parse(localStorage.getItem(LS) || '{}') || {}; } catch (e) { return {}; } };
const lsSave = () => { try { localStorage.setItem(LS, JSON.stringify({ trades: S.trades, cases: S.cases, verdicts: S.verdicts, blind: S.blind })); } catch (e) { } };
const num = v => v === '' || v == null || !isFinite(+v) ? null : +v;
function normTrade(t) {
  return { id: String(t.id), date: String(t.date || '').slice(0, 10), time: /^\d\d:\d\d/.test(t.time || '') ? t.time.slice(0, 5) : '', setup: String(t.setup || 'breakout'),
    bias: BIAS[t.bias] ? t.bias : 'unsure', line: t.line === 'bottom' ? 'bottom' : 'top', dir: t.dir === 'short' ? 'short' : 'long',
    rangeHigh: num(t.rangeHigh) ?? 0, rangeLow: num(t.rangeLow) ?? 0, entry: num(t.entry) ?? 0, stop: num(t.stop) ?? 0, target: num(t.target) ?? 0, exit: num(t.exit), mfe: num(t.mfe),
    contracts: Math.max(1, Math.round(num(t.contracts) || 1)), entryQ: clamp(Math.round(num(t.entryQ) || 3), 1, 5),
    mistakes: Array.isArray(t.mistakes) ? t.mistakes.map(String).slice(0, 12) : [], notes: String(t.notes || ''), lesson: String(t.lesson || '') };
}
const normCase = c => ({ id: String(c.id), name: String(c.name || 'Case'), desc: String(c.desc || ''), rules: Array.isArray(c.rules) ? c.rules.map(String) : [] });
const normBlind = v => ({ id: String(v.id), v: v.v === 'take' ? 'take' : 'pass' });
const normVerdict = v => ({ id: String(v.id), v: v.v === 'yes' ? 'yes' : 'no', date: String(v.date || ''), kind: String(v.kind || ''), dir: v.dir < 0 ? -1 : 1, usd: num(v.usd) ?? 0 });
const valid = t => /^\d{4}-\d\d-\d\d$/.test(t.date) && t.entry && t.stop && t.entry !== t.stop;

const dbP = (self.claude && typeof claude.use === 'function') ? claude.use('db').catch(() => null) : Promise.resolve(null);
const newId = p => p + Date.now().toString(36) + Math.floor(Math.random() * 1e6).toString(36);

function put(kind, obj) {                         // kind: 'trades' | 'cases'
  const i = S[kind].findIndex(x => x.id === obj.id);
  if (i >= 0) S[kind][i] = obj; else S[kind].push(obj);
  if (S.mode !== 'cloud') lsSave();
  const { id, ...body } = obj;
  dbP.then(db => db && db.doc(kind + '/' + id).set(body)).catch(saveFailed);
  refresh(true);
}
function del(kind, id) {
  S[kind] = S[kind].filter(x => x.id !== id);
  if (S.mode !== 'cloud') lsSave();
  dbP.then(db => db && db.doc(kind + '/' + id).delete()).catch(saveFailed);
  refresh(true);
}
function saveFailed(e) { S.err = (e && e.code) === 'quota_exceeded' ? 'Storage is full. Delete some trades to save new ones.' : 'A change could not be saved. Check your connection and try again.'; refresh(); }

function boot() {
  const local = lsLoad();
  S.trades = (local.trades || []).map(normTrade).filter(valid);
  S.cases = (local.cases || []).map(normCase);
  S.blind = (local.blind || []).map(normBlind);
  S.verdicts = (local.verdicts || []).map(normVerdict);
  const slow = setTimeout(() => { if (S.mode === 'loading') { S.mode = 'slow'; refresh(); } }, 10000);
  dbP.then(db => {
    if (!db) { clearTimeout(slow); S.mode = 'local'; refresh(); return; }
    const sub = (kind, norm, ok) => {
      let first = true;
      db.collection(kind).onSnapshot(snap => {
        let docs = snap.docs.map(d => norm({ ...d.data(), id: d.id })).filter(ok);
        const ids = new Set(docs.map(d => d.id));
        const extra = S.mode === 'cloud' ? [] : S[kind].filter(x => !ids.has(x.id));   // made before the store answered
        if (!snap.metadata.fromCache && first) {
          first = false; clearTimeout(slow);
          extra.forEach(x => { const { id, ...body } = x; db.doc(kind + '/' + id).set(body).catch(saveFailed); });
          if (kind === 'trades') { try { localStorage.removeItem(LS); } catch (e) { } S.mode = 'cloud'; }
        }
        S[kind] = docs.concat(extra);
        refresh();
      }, () => { clearTimeout(slow); if (S.mode !== 'cloud') S.mode = 'local'; refresh(); });
    };
    sub('cases', normCase, () => true);
    sub('blind', normBlind, () => true);
    sub('verdicts', normVerdict, () => true);
    sub('trades', normTrade, valid);
  });
}

/* ---------- shell: routing, clock, ticker ---------- */
const VIEWS = ['overview', 'playbook', 'journal', 'review', 'patterns', 'lab', 'backtest'];
function go(v) { if (!VIEWS.includes(v)) v = 'overview'; if (location.hash.slice(1) !== v) location.hash = v; else show(v); }
function show(v) {
  view = VIEWS.includes(v) ? v : 'overview';
  $$('.view').forEach(e => e.classList.toggle('on', e.dataset.view === view));
  $$('#nav button').forEach(b => b.classList.toggle('on', b.dataset.go === view));
  labAnim = 0; if (view !== 'lab') $('#labRead').textContent = 'Hover the chart'; $('main').scrollTop = 0; refresh(true);
}
addEventListener('hashchange', () => show(location.hash.slice(1)));

function refresh(force) {
  const a = document.activeElement;
  if (!force && a && a.closest && a.closest('main') && /TEXTAREA|INPUT/.test(a.tagName)) { S.dirty = true; return; }
  S.dirty = false;
const sel = $('#srcSel'); sel.innerHTML = Object.entries(SRC).map(([k, v]) => `<option value="${k}">${v} (${k === 'mine' ? S.trades.length : btJ[k].length})</option>`).join(''); sel.value = srcNow(); sel.hidden = view === 'backtest'; $('.tickw').style.visibility = view === 'backtest' ? 'hidden' : '';
  const chip = $('#saveChip');
  chip.textContent = S.err || { loading: 'Connecting', slow: 'Storage not reached yet', cloud: 'Saved to your account', local: 'Saved in this browser only' }[S.mode];
  chip.style.color = S.err ? '#fff' : S.mode === 'cloud' ? col.win : '';
  $$('[data-t]').forEach(e => { const s = e.dataset.t.split('|')[usingEx() ? 1 : 0]; if (e.textContent !== s) e.textContent = s; });
  renderTicker();
  ({ overview: renderOverview, playbook: renderPlaybook, journal: renderJournal, review: renderReview, patterns: renderPatterns, lab: renderLab, backtest: renderBacktest })[view]();
}

function etNow() {
  const o = {}; new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour12: false, weekday: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(new Date()).forEach(p => o[p.type] = p.value);
  return { wd: o.weekday, h: +o.hour % 24, m: +o.minute, s: +o.second };
}
function tickClock() {
  const n = etNow(), mins = n.h * 60 + n.m, p = x => String(x).padStart(2, '0');
  $('#clock').textContent = `${p(n.h)}:${p(n.m)}:${p(n.s)}`;
  const shut = n.wd === 'Sat' || (n.wd === 'Fri' && mins >= 1020) || (n.wd === 'Sun' && mins < 1080);
  const now = shut ? 'closed' : (mins >= 1080 || mins < 180) ? 'asia' : mins < 480 ? 'london' : mins < 840 ? 'ny' : mins < 1020 ? 'range' : 'break';
  let lbl = shut ? 'Market closed' : 'New York time';
  if (!shut && now !== 'asia') { const left = (1080 - mins + 1440) % 1440 * 60 - n.s; lbl = `Asia opens in ${Math.floor(left / 3600)}h ${p(Math.floor(left % 3600 / 60))}m`; }
  else if (now === 'asia') lbl = 'Asia session live';
  $('#cdLbl').textContent = lbl;
}

function leaks(list) {                             // mistakes ranked by what they cost in R
  const m = new Map();
  list.map(withD).filter(x => x.d.closed).forEach(({ t, d }) => {
    const tags = new Set(t.mistakes); d.checks.forEach(c => { if (c.ok === false) tags.add(c.auto); });
    tags.forEach(k => { const o = m.get(k) || { k, n: 0, R: 0, w: 0 }; o.n++; o.R += d.R; if (d.outcome === 'win') o.w++; m.set(k, o); });
  });
  return [...m.values()].sort((a, b) => a.R - b.R);
}
function renderTicker() {
  const l = shown(), s = stats(l), lk = leaks(l)[0], bits = [];
  bits.push(['TRADES', `${s.n} closed`], ['WIN RATE', fPct(s.winRate)], ['AVG', fR(s.avgR)], ['NET', fUsd(s.net)]);
  if (lk && lk.R < 0) bits.push(['BIGGEST LEAK', `${lk.k} ${fR(lk.R)} over ${lk.n}`]);
  setups().forEach(st => { const x = stats(l.filter(t => t.setup === st.id)); if (x.n) bits.push([st.name.toUpperCase(), `${fPct(x.winRate)} · ${fR(x.avgR)}`]); });
  const lesson = l.filter(t => t.lesson).slice(-1)[0]; if (lesson) bits.push(['LAST LESSON', lesson.lesson.slice(0, 90)]);
  if (usingEx()) bits.push(['SOURCE', 'Backtest on synthetic sample data']);
  const html = bits.map(([a, b]) => `<span><b>${esc(a)}</b>${esc(b)}</span>`).join('');
  if ($('#tick').dataset.h !== html) { $('#tick').dataset.h = html; $('#tick').innerHTML = html + html; }
}

/* ---------- drawing helpers ---------- */
const TAU = Math.PI * 2, DISP = '"IBM Plex Mono",monospace';
const sprites = {};
function glow(g, x, y, r, c, a = 1) {                          // pre-rendered soft light, drawn additively
  let s = sprites[c]; if (!s) { s = sprites[c] = document.createElement('canvas'); s.width = s.height = 64; const k = s.getContext('2d'), gr = k.createRadialGradient(32, 32, 0, 32, 32, 32); gr.addColorStop(0, c); gr.addColorStop(.25, c + '77'); gr.addColorStop(1, c + '00'); k.fillStyle = gr; k.fillRect(0, 0, 64, 64); }
  const o = g.globalCompositeOperation; g.globalCompositeOperation = 'lighter'; g.globalAlpha = a; g.drawImage(s, x - r, y - r, r * 2, r * 2); g.globalAlpha = 1; g.globalCompositeOperation = o;
}
function mark(g, x, y, r, outcome, a = 1) {                    // solid = win, hollow = loss
  const c = col[outcome] || col.mu; glow(g, x, y, r * 3.6, c, a * .55); g.globalAlpha = a;
  g.beginPath(); g.arc(x, y, r, 0, TAU); if (outcome === 'loss') { g.fillStyle = '#02080d'; g.fill(); g.strokeStyle = c; g.lineWidth = 1.5; g.stroke(); } else { g.fillStyle = c; g.fill(); } g.globalAlpha = 1;
}
function gridBg(g, w, h, s = 32) {
  g.strokeStyle = '#14191b'; g.lineWidth = 1; g.beginPath(); for (let x = w % s / 2; x < w; x += s) { g.moveTo(x, 0); g.lineTo(x, h); } for (let y = h % s / 2; y < h; y += s) { g.moveTo(0, y); g.lineTo(w, y); } g.stroke();
}
function arcText(g, s, cx, cy, r, mid) {
  const w = [...s].map(c => g.measureText(c).width + 2), tot = w.reduce((a, b) => a + b, 0); let a = mid - tot / 2 / r; g.textAlign = 'center';
  [...s].forEach((c, i) => { a += w[i] / 2 / r; g.save(); g.translate(cx + Math.cos(a) * r, cy + Math.sin(a) * r); g.rotate(a + Math.PI / 2); g.fillText(c, 0, 0); g.restore(); a += w[i] / 2 / r; }); g.textAlign = 'left';
}
function ctxOf(cv) {
  const dpr = Math.min(devicePixelRatio || 1, 2), w = cv.clientWidth, h = cv.clientHeight;
  if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); }
  const g = cv.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, w, h); return { g, w, h };
}

/* ---------- overview ---------- */
let flowData = null, dial = null, dialHover = null;
function ringSvg(p, c) { const L = TAU * 26; return `<svg viewBox="0 0 62 62" fill="none" aria-hidden="true"><circle cx="31" cy="31" r="26" stroke="#1c2427" stroke-width="5" stroke-dasharray="3 1.8"/><circle cx="31" cy="31" r="26" stroke="${c}" stroke-width="5" stroke-dasharray="${(L * (p || 0)).toFixed(1)} ${L}" transform="rotate(-90 31 31)"/><circle cx="31" cy="31" r="18" stroke="#1d6178"/></svg>`; }
function renderOverview() {
  const l = shown(), s = stats(l);
  const rd = (k, v, sub, cls = '') => `<div class="panel rd"><div class="lbl">${k}</div><div class="v ${cls}">${v}</div><div class="s">${sub}</div></div>`;
  const gg = (k, p, sub, c) => `<div class="panel rd g">${ringSvg(p, c)}<div><div class="lbl">${k}</div><div class="v">${fPct(p)}</div><div class="s">${sub}</div></div></div>`;
  renderWin(l, s);
  $('#hudL').innerHTML = rd('Net result', fUsd(s.net), `${fUsd(s.exp)} per trade`, sg(s.net)) + rd('Average trade', fR(s.avgR), `win ${fR(s.avgWin)}, loss ${fR(s.avgLoss)}`, sg(s.avgR));
  $('#hudR').innerHTML = gg('Hit full target', s.n ? l.map(withD).filter(x => x.d.closed && x.d.rewardPts > 0 && (x.t.exit - x.t.entry) * x.d.sign >= x.d.rewardPts - .5).length / s.n : null, 'of closed trades', col.win) + gg('Rules followed', s.adherence, `worst drawdown ${s.dd.toFixed(1)}R`, col.ac);
  const closed = l.map(withD).filter(x => x.d.closed), by = {};
  closed.forEach(({ t, d }) => { (by[t.setup] ||= { win: 0, loss: 0, be: 0, n: 0 })[d.outcome]++; by[t.setup].n++; });
  const left = setups().filter(st => by[st.id] || BUILTIN.some(b => b.id === st.id)).map(st => ({ id: st.id, name: st.name, ...(by[st.id] || { win: 0, loss: 0, be: 0, n: 0 }) }));
  flowData = { left, tot: { win: s.wins, loss: s.losses, be: s.be }, n: s.n };
  dial = closed.slice(-130).map((x, i, a) => ({ ...x, a: (i + .5) / a.length * TAU - Math.PI / 2, node: Math.floor((i * .7548776662 + .03) % 1 * SPH.length), hr: x.t.time ? (+x.t.time.slice(0, 2) + +x.t.time.slice(3, 5) / 60) : null }));
  const eq = [0]; closed.forEach(x => eq.push(eq[eq.length - 1] + x.d.R)); flowData.eq = eq; $('#eqLbl').textContent = s.n ? `now ${fR(s.totR)}` : '';
  $('#flowL').innerHTML = left.map(x => `<div class="panel fcard" data-setup="${esc(x.id)}" tabindex="0"><div class="lbl">${esc(x.name)}</div><div class="r"><span class="n">${x.n}</span><span class="s">${x.n ? fPct(x.win / x.n) + ' won' : 'none yet'}</span></div></div>`).join('');
  drawFlowRight();
  const top = leaks(l)[0], best = setups().map(st => ({ st, x: stats(l.filter(t => t.setup === st.id)) })).filter(o => o.x.n >= 3).sort((a, b) => b.x.avgR - a.x.avgR)[0];
  const near = stats(l.filter(t => Math.abs(derive(t).fromLine) <= RULES.maxFromLine)), far = stats(l.filter(t => Math.abs(derive(t).fromLine) > RULES.maxFromLine));
  $('#fix').innerHTML = !s.n ? '<div class="mut">Log a few closed trades and the biggest leak will show here.</div>' :
    (top && top.R < 0 ? `<div><div class="lbl">Costliest mistake</div><div class="big">${esc(top.k)}</div><div class="mut">${fR(top.R)} over ${top.n} trades, ${top.w} won</div></div>` : '<div class="mut">No mistake is costing you R yet.</div>') +
    (near.n && far.n ? `<div><div class="lbl">Entry distance</div><div>Within ${RULES.maxFromLine} pts of the line: <b class="num ${sg(near.avgR)}">${fR(near.avgR)}</b> over ${near.n}. Further: <b class="num ${sg(far.avgR)}">${fR(far.avgR)}</b> over ${far.n}.</div></div>` : '') +
    (best ? `<div><div class="lbl">Best average</div><div>${esc(best.st.name)}: <b class="num ${sg(best.x.avgR)}">${fR(best.x.avgR)}</b> over ${best.x.n}.</div></div>` : '');
  $('#recent').innerHTML = l.slice(-6).reverse().map(t => { const d = derive(t); return `<div class="row" data-open="${esc(t.id)}"><span class="num mut">${dShort(t.date)}</span><span>${esc(setupName(t.setup))}, ${t.dir}</span>${dots(d)}<span class="num ${sg(d.R)}">${fR(d.R)}</span></div>`; }).join('') || '<div class="empty">No trades yet.</div>';
}
function wilson(k, n) { if (!n) return [0, 1]; const z = 1.96, p = k / n, d = 1 + z * z / n, c = p + z * z / 2 / n, r = z * Math.sqrt(p * (1 - p) / n + z * z / 4 / n / n); return [(c - r) / d, (c + r) / d]; }
function renderWin(l, s) {
  const x = l.map(withD).filter(q1 => q1.d.closed), full = x.filter(q1 => q1.d.outcome === 'win' && (q1.t.exit - q1.t.entry) * q1.d.sign >= q1.d.rewardPts - .5).length, part = s.wins - full, W = s.wins ? x.filter(q1 => q1.d.outcome === 'win').reduce((a, q1) => a + q1.d.pnl, 0) / s.wins : 0, Lz = s.losses ? -x.filter(q1 => q1.d.outcome === 'loss').reduce((a, q1) => a + q1.d.pnl, 0) / s.losses : 0;
  const [lo, hi] = wilson(s.wins, s.n), be = W + Lz ? Lz / (W + Lz) : null, seg = (n, c, t, hollow) => n ? `<span style="flex:${n};${hollow ? `box-shadow:inset 0 0 0 1px ${c}` : `background:${c}`}" title="${n} ${t}"></span>` : '';
  $('#winBox').innerHTML = !s.n ? `<div class="empty">${usingEx() ? BT.err || 'Loading the backtest trades.' : 'Log a closed trade and your win rate shows here.'}</div>` : `<div class="wbig"><div class="lbl">Win rate</div><b>${fPct(s.winRate)}</b><span>${s.wins} of ${s.n} trades</span></div>
    <div class="wmid"><div class="wbar">${seg(full, col.win, 'hit full target')}${seg(part, '#1b8f84', 'smaller wins')}${seg(s.be, col.be, 'breakeven')}${seg(s.losses, col.loss, 'lost', 1)}</div><div class="wkey"><span><i style="background:${col.win}"></i>${full} hit target</span><span><i style="background:#1b8f84"></i>${part} smaller win${usingEx() ? ', about +$90 each' : ''}</span>${s.be ? `<span><i style="background:${col.be}"></i>${s.be} flat</span>` : ''}<span><i style="box-shadow:inset 0 0 0 1px ${col.loss}"></i>${s.losses} lost</span></div>
      <p>${be == null ? '' : `You need <b>${fPct(be)}</b> to break even with an average win of ${fUsd(W).replace('+', '')} and loss of ${fUsd(Lz).replace('+', '')}. `}With ${s.n} trades, the true rate is likely between <b>${fPct(lo)}</b> and <b>${fPct(hi)}</b>.</p></div>
    <div class="wedge">${edgeHtml()}</div>`;
}
function edgeHtml() {                                         // blind test: setups taken against setups passed
  const a = BT.blind.filter(x => S.blind.some(v => v.id === x.id)); if (!BT.blind.length || a.length < BT.blind.length) return `<div class="lbl">Your take or pass edge</div><p>${a.length} of ${BT.blind.length || 35} blind setups answered. The edge shows once they are all done.</p>`;
  const g = v => { const q1 = a.filter(x => S.blind.find(z => z.id === x.id).v === v); return { n: q1.length, w: q1.length ? q1.filter(x => x.usd > 0).length / q1.length : 0, m: q1.length ? q1.reduce((s, x) => s + x.usd, 0) / q1.length : 0 }; }, t = g('take'), p = g('pass');
  return `<div class="lbl">Your take or pass edge, blind test</div><table class="mini"><tr><th></th><th>Setups</th><th>Won</th><th>Average</th></tr><tr><td>Took</td><td>${t.n}</td><td>${fPct(t.w)}</td><td class="${sg(t.m)}">${fUsd(t.m)}</td></tr><tr><td>Passed</td><td>${p.n}</td><td>${fPct(p.w)}</td><td class="${sg(p.m)}">${fUsd(p.m)}</td></tr></table><p>Edge: <b>${fUsd(t.m - p.m)}</b> a trade. Too few setups to tell from luck.</p>`;
}
function drawFlowRight() {
  if (!flowData) return;
  const f = S.focus && flowData.left.find(x => x.id === S.focus), src = f || flowData.tot, n = f ? f.n : flowData.n;
  $('#flowR').innerHTML = [['win', 'Won'], ['loss', 'Lost'], ['be', 'Breakeven']].map(([k, l]) => `<div class="panel fcard" data-out="${k}" style="--k:${col[k]}"><div class="lbl">${l}</div><div class="r"><span class="n" style="color:${col[k]}">${src[k]}</span><span class="s">${n ? fPct(src[k] / n) : ''}${f ? ' of ' + esc(f.name) : ''}</span></div></div>`).join('');
  $$('#flowL .fcard').forEach(c => c.classList.toggle('on', c.dataset.setup === S.focus));
}

const SPH = (() => { const n = 1700, p = []; for (let i = 0; i < n; i++) { const y = 1 - 2 * (i + .5) / n, r = Math.sqrt(1 - y * y), a = i * 2.399963; p.push([Math.cos(a) * r, y, Math.sin(a) * r]); } return p; })();
const SESS = [['ASIA', 18, 27, 22.5, 1], ['LONDON', 3, 8, 4.5, .42], ['NEW YORK', 8, 14, 10.5, .42], ['RANGE', 14, 17, 16, .8]];
let yaw = 0, pitch = .3, drag = null, geo = null;
function flowLine(g, x0, y0, x1, y1, wd, c, a, ph) {
  const mx = (x0 + x1) / 2, P = t => { const u = 1 - t; return [u * u * u * x0 + 3 * u * u * t * mx + 3 * u * t * t * mx + t * t * t * x1, (u * u * u + 3 * u * u * t) * y0 + (3 * u * t * t + t * t * t) * y1]; };
  for (let k = -1; k <= 1; k++) { g.globalAlpha = a * (k ? .35 : 1); g.strokeStyle = c; g.lineWidth = k ? 1 : wd; g.beginPath(); g.moveTo(x0, y0 + k * 5); g.bezierCurveTo(mx, y0 + k * 5, mx, y1 + k * 2, x1, y1 + k * 2); g.stroke(); }
  for (let k = 0; k < 4; k++) { const t = (T * .15 + ph + k / 4) % 1, [x, y] = P(t); glow(g, x, y, 7 + wd, c, Math.min(1, a * 1.8) * Math.sin(Math.PI * t)); }
  g.globalAlpha = 1;
}
function drawCore() {
  const cv = $('#coreCv'); if (!flowData) return;
  const { g, w, h } = ctxOf(cv), box = cv.getBoundingClientRect(), db = $('#dialbox').getBoundingClientRect();
  const cx = db.left - box.left + db.width / 2, cy = db.top - box.top + db.height / 2, R = Math.min(db.width, db.height) / 2 - 6; if (R < 40) return;
  geo = { cx, cy, R }; const boot = still ? 1 : 1 - Math.pow(1 - clamp((T - (drawCore.t0 ??= T)) / 1.6, 0, 1), 3), small = R < 200;
  if (!drag && !still) yaw += .0028;
  const C = (r, a0 = 0, a1 = TAU) => { g.beginPath(); g.arc(cx, cy, r * R, a0, a1); g.stroke(); };
  const pt = (r, a) => [cx + Math.cos(a) * r * R, cy + Math.sin(a) * r * R], hA = x => x / 24 * TAU - Math.PI / 2;
  // flows in and out
  if (db.width < box.width * .9) {
    const mid = e => { const b = e.getBoundingClientRect(); return { l: b.left - box.left, r: b.right - box.left, y: b.top - box.top + b.height / 2 }; };
    const L = $$('#flowL .fcard'), O = $$('#flowR .fcard'), mx = Math.max(1, ...flowData.left.map(x => x.n));
    L.forEach((e, i) => { const m = mid(e), x = flowData.left[i]; if (!x) return; const [ex, ey] = pt(1.01, Math.PI - .1 - i * .17); flowLine(g, m.r, m.y, ex, ey, .8 + 1.8 * x.n / mx, col.ac, !S.focus || S.focus === x.id ? .55 : .1, i * .37); });
    const f = S.focus && flowData.left.find(x => x.id === S.focus), src = f || flowData.tot, m2 = Math.max(1, src.win, src.loss, src.be);
    O.forEach((e, i) => { const m = mid(e), k = e.dataset.out, [ex, ey] = pt(1.01, .1 + i * .15); flowLine(g, ex, ey, m.l, m.y, .8 + 1.8 * src[k] / m2, col[k], src[k] ? .55 : .1, .5 + i * .29); });
  }
  glow(g, cx, cy, R * .6, '#0b6f8c', .16);
  // 24 hour ring
  const n = etNow(), now = n.h + n.m / 60 + n.s / 3600;
  g.lineWidth = 1;
  for (let i = 0; i < 288; i++) { const big = i % 12 === 0, a = hA(i / 12), [x0, y0] = pt(1, a), [x1, y1] = pt(big ? .97 : .985, a); g.strokeStyle = big ? '#6fc9de' : '#1d6178'; g.beginPath(); g.moveTo(x0, y0); g.lineTo(x1, y1); g.stroke(); }
  SESS.forEach(([name, a, b, m, al]) => {
    const live = now >= a && now < b || now + 24 < b, e = a + (b - a) * boot; g.strokeStyle = name === 'RANGE' ? col.ice : col.ac; g.globalAlpha = live ? 1 : al * .55; g.lineWidth = R * (live ? .024 : .014); C(.945, hA(a) + .012, hA(e) - .012);
    g.globalAlpha = live ? 1 : .75; g.fillStyle = live ? col.ice : col.mu; g.font = `600 ${small ? 9 : 12}px ${DISP}`; arcText(g, name, cx, cy, R * .886, hA(m));
  });
  g.globalAlpha = 1; if (!small) { g.font = `500 11px ${DISP}`; g.fillStyle = '#5d8a98'; g.textAlign = 'center'; for (let i = 0; i < 24; i += 3) { const [x, y] = pt(.893, hA(i)); g.fillText(String(i).padStart(2, '0'), x, y + 4); } g.textAlign = 'left'; }
  dial.forEach(x => { if (x.hr == null) return; const [px0, py0] = pt(.945, hA(x.hr)); g.fillStyle = '#eafcff'; g.globalAlpha = .85; g.beginPath(); g.arc(px0, py0, small ? 1.2 : 1.8, 0, TAU); g.fill(); }); g.globalAlpha = 1;
  // now hand with a radar trail
  const na = hA(now); if (g.createConicGradient) { const gr = g.createConicGradient(na - 1.1, cx, cy); gr.addColorStop(0, 'rgba(47,208,240,0)'); gr.addColorStop(1.1 / TAU, 'rgba(47,208,240,.1)'); gr.addColorStop(1.1 / TAU + .0001, 'rgba(47,208,240,0)'); gr.addColorStop(1, 'rgba(47,208,240,0)'); g.fillStyle = gr; g.beginPath(); g.arc(cx, cy, R * .86, 0, TAU); g.arc(cx, cy, R * .5, 0, TAU, true); g.fill(); }
  { const [x0, y0] = pt(.5, na), [x1, y1] = pt(1.0, na); g.strokeStyle = '#eafcff'; g.lineWidth = 1.4; g.beginPath(); g.moveTo(x0, y0); g.lineTo(x1, y1); g.stroke(); glow(g, x1, y1, 13, '#b9ecfa', .9); }
  // one bar per trade
  g.strokeStyle = '#1d6178'; g.lineWidth = 1; C(.7); g.strokeStyle = '#1c2427'; C(.84); C(.6);
  const wd = clamp(TAU * .7 * R / Math.max(dial.length, 24) * .5, 2, 7);
  dial.forEach((x, i) => {
    const o = x.d.outcome, dim = S.focus && S.focus !== x.t.setup, len = .012 + .13 * Math.sqrt(Math.min(Math.abs(x.d.R), 10) / 10) * (o === 'loss' ? 1.7 : 1) * boot, s = x.d.R >= 0 ? 1 : -1, on = dialHover === x;
    const [x0, y0] = pt(.7 + s * .006, x.a), [x1, y1] = pt(.7 + s * len, x.a); g.globalAlpha = dim ? .13 : 1; g.strokeStyle = on ? '#fff' : col[o]; g.lineWidth = wd + (on ? 2 : 0); g.beginPath(); g.moveTo(x0, y0); g.lineTo(x1, y1); g.stroke(); g.globalAlpha = 1;
    if (!dim) glow(g, x1, y1, wd * 2 + 3, col[o], on ? 1 : .5);
  });
  // counter-rotating bearings
  g.strokeStyle = col.ac; [[.535, 40, .05, 3, .5], [.515, 6, -.09, 1.5, .6], [.86, 90, -.02, 2, .16]].forEach(([r, k, sp, lw, al]) => { g.lineWidth = lw; g.globalAlpha = al; for (let i = 0; i < k; i++) { const a = i / k * TAU + T * sp; C(r, a, a + TAU / k * (k === 6 ? .62 : .4)); } }); g.globalAlpha = 1;
  // particle core
  const cr = R * .33, cyw = Math.cos(yaw), syw = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch), pr = p => {
    const wv = 1 + .022 * Math.sin(p[0] * 6 + T * 1.1) + .022 * Math.sin(p[1] * 7 - T * .9) + .018 * Math.sin(p[2] * 7 + T * .7), x = p[0] * cyw + p[2] * syw, z = -p[0] * syw + p[2] * cyw; return [cx + x * cr * wv, cy + (p[1] * cp - z * sp) * cr * wv, p[1] * sp + z * cp, wv]; };
  glow(g, cx, cy, cr * 1.25, '#1596b8', .2);
  g.globalCompositeOperation = 'lighter';
  const ps = small ? 1 : 1.5; SPH.forEach((p, i) => { if (small && i % 2) return; const q3 = pr(p), d = (q3[2] + 1) / 2; g.globalAlpha = .1 + .75 * d * d; g.fillStyle = q3[3] > 1.025 ? '#d4f8ff' : '#2fb4d6'; const z = ps * (.6 + d); g.fillRect(q3[0] - z / 2, q3[1] - z / 2, z, z); });
  g.globalCompositeOperation = 'source-over';
  const nodes = dial.map(x => pr(SPH[x.node])), from = Math.max(1, dial.length - 14);
  for (let i = from; i < nodes.length; i++) { const a = nodes[i - 1], b = nodes[i], lift = 1.35, mxx = cx + ((a[0] + b[0]) / 2 - cx) * lift, myy = cy + ((a[1] + b[1]) / 2 - cy) * lift; g.globalAlpha = .1 + .3 * ((a[2] + b[2]) / 4 + .5); g.strokeStyle = '#8fe6f7'; g.lineWidth = 1; g.beginPath(); g.moveTo(a[0], a[1]); g.quadraticCurveTo(mxx, myy, b[0], b[1]); g.stroke(); }
  nodes.forEach((p, i) => { const d = (p[2] + 1) / 2, x = dial[i]; mark(g, p[0], p[1], (small ? 1.4 : 2) + d * 1.4 + (dialHover === x ? 3 : 0), x.d.outcome, S.focus && S.focus !== x.t.setup ? .1 : .25 + .75 * d); });
  // atom orbits: the three decisions behind every entry
  [['BIAS', -.55, .46, .5], ['LEVEL', .52, .475, -.42], ['ENTRY', 1.57, .45, .6]].forEach(([name, rot, rr, spd], i) => {
    const E = a => { const x = Math.cos(a) * rr * R, y = Math.sin(a) * rr * R * .3, c = Math.cos(rot), s = Math.sin(rot); return [cx + x * c - y * s, cy + x * s + y * c]; };
    g.strokeStyle = '#5fd9ef'; g.globalAlpha = .4; g.lineWidth = 1; g.beginPath(); g.ellipse(cx, cy, rr * R, rr * R * .3, rot, 0, TAU); g.stroke();
    const a = T * spd + i * 2.1; for (let k = 26; k >= 0; k--) { const [x, y] = E(a - k * .035 * Math.sign(spd)); glow(g, x, y, 8 - k * .25, '#8fe6f7', .5 * (1 - k / 27)); }
    const [x, y] = E(a); g.globalAlpha = 1; g.fillStyle = '#fff'; g.beginPath(); g.arc(x, y, 2.4, 0, TAU); g.fill(); if (!small) { g.font = `600 11px ${DISP}`; g.lineWidth = 3; g.strokeStyle = 'rgba(1,6,10,.8)'; g.strokeText(name, x + 9, y + 4); g.fillStyle = col.ice; g.fillText(name, x + 9, y + 4); }
  });
  g.globalAlpha = 1; drawEq();
}
function drawEq() {
  const { g, w, h } = ctxOf($('#eqCv')), eq = flowData.eq, lo = Math.min(0, ...eq), hi = Math.max(1, ...eq), Y = v => 20 + (hi - v) / (hi - lo) * (h - 44), X = i => 14 + i / Math.max(1, eq.length - 1) * (w - 72);
  gridBg(g, w, h, 26); g.strokeStyle = '#2b7086'; g.setLineDash([2, 4]); g.beginPath(); g.moveTo(0, Y(0)); g.lineTo(w, Y(0)); g.stroke(); g.setLineDash([]);
  g.beginPath(); eq.forEach((v, i) => i ? g.lineTo(X(i), Y(v)) : g.moveTo(X(0), Y(v))); g.strokeStyle = col.ac; g.globalAlpha = .22; g.lineWidth = 8; g.stroke(); g.globalAlpha = 1; g.lineWidth = 2; g.stroke();
  g.lineTo(X(eq.length - 1), Y(0)); g.lineTo(X(0), Y(0)); const gr = g.createLinearGradient(0, 0, 0, h); gr.addColorStop(0, 'rgba(47,208,240,.2)'); gr.addColorStop(1, 'rgba(47,208,240,.03)'); g.fillStyle = gr; g.fill();
  const e = eq.length - 1; if (!still && e) { const u = T * .14 % 1 * e, i = Math.floor(u); glow(g, X(u), Y(eq[i] + (eq[Math.min(e, i + 1)] - eq[i]) * (u - i)), 14, '#b9ecfa', .9); }
  glow(g, X(e), Y(eq[e]), 16, '#b9ecfa', 1); g.fillStyle = '#fff'; g.beginPath(); g.arc(X(e), Y(eq[e]), 3, 0, TAU); g.fill();
  g.font = '500 12px "IBM Plex Mono",monospace'; g.fillStyle = col.mu; g.fillText('0R', w - 48, Y(0) + 4 + (Math.abs(Y(0) - Y(eq[e])) < 14 ? (eq[e] >= 0 ? 14 : -14) : 0)); g.fillStyle = col.ice; g.fillText(fR(eq[e]), w - 50, Y(eq[e]) + 4);
}

/* ---------- playbook ---------- */
const PARTS = [
  { id: 'range', k: '01', name: 'Mark the range', text: 'Before Asia opens, take the last 4H candle of the New York session (2:00 to 5:00 PM ET). Mark its high and its low, wicks included. Those two lines are your key levels for the night.',
    rules: ['Use the final 4H candle before the Asia open, not the whole New York session.', 'Top line = that candle\'s high. Bottom line = its low. Wicks count.', 'Both lines are drawn before 6:00 PM ET and stay fixed all night.'],
    steps: ['Last New York 4H candle prints', 'Mark its high and low', 'Lines stay in place', 'Asia opens'] },
  { id: 'bias', k: '02', name: 'Read the bias', text: 'Look at the 4H and decide what the market is doing before you take anything. The bias tells you which of the two setups to favor.',
    rules: ['Strong, clean trend into the close: expect it to continue. Favor the breakout in that direction.', 'Big New York drop, then a red range candle that closes near its low: bearish. Favor the breakout down.', 'Mixed picture, such as a sweep followed by a reversal and only a partial recovery: favor the consolidation trade, or take breakouts very carefully.', 'Very big range, or a range candle with a big wick: good chance price stays inside the range. Favor the consolidation trade.', 'No clear read? Hold back until the 5m closes and rejections make it clear.', 'Log your bias before Asia opens so you can check later how often it was right.'],
    steps: ['Bullish 4H', 'Bearish 4H', 'Unsure 4H'] },
  { id: 'rejection', k: '03', name: 'Strong rejection', text: 'This is the signal you wait for at a line. A 5m candle\'s wick reaches the line, or comes very close to it, and price pushes back hard. The wick can cross the line. What matters is that the candles keep closing on the side price came from.',
    rules: ['The wick touches the line or gets very close to it. A near miss with a strong rejection still counts.', 'Price rejects strongly, away from the line.', 'The wick needs no set length, though a longer one is slightly stronger.', 'Wicks past the line still count, as long as the candles close back on the original side.', 'If the wick sweeps through the line, enter after the sweep, not during it.', 'The stop goes past the wick, with some room.'],
    steps: ['Wick reaches the line', 'Sweep, then closes back', 'Entry after the sweep', 'Trigger hit, stop moved', 'Run toward target'] },
  { id: 'breakout', k: '04', name: 'Breakout + retest', setup: 'breakout', text: 'On the 5m during Asia, price breaks out through one of your lines. Wait. When price comes back and sweeps or strongly rejects the line, wait for the confirmation candle after it, often after a doji. Enter near that candle\'s close, in the direction of the breakout.',
    rules: ['Never enter on the first break. Wait for the retest of the line.', 'Look for a sweep or strong rejection at the line, such as a doji.', 'Enter close to the close of the confirmation candle that follows, while price is still near the line.', 'Stop: a little room past the line, back inside the range.', 'Target: 1:6 to 1:10.', 'Once open profit reaches your trigger, move the stop to lock in a small win (see Lock in profit).'],
    steps: ['Break of the line', 'Doji rejects the line', 'Confirmation closes, enter', 'Trigger hit, stop moved', 'Run toward target'] },
  { id: 'consolidation', k: '05', name: 'Consolidation', setup: 'consolidation', text: 'Price breaks a line, but then a 5m candle closes back inside the range. Treat the breakout as failed and trade back into the range, entering close to the line. Your bias picks the side: on a very bullish night, a sweep below the range low that closes back inside is a long.',
    rules: ['The trigger is a strong close back inside the range. Price may have swept the line, or closed outside it for a while first.', 'A strong rejection very close to the line also counts, even if the wick never touches it.', 'Expect consolidation when the range is very big or its candle has a big wick, because liquidity is resting there.', 'Take it in the direction of your bias.', 'Let the session play out first, and wait for price to come to the line.', 'Enter close to the line, trading back toward the other side.', 'Stop: a little room outside the line.', 'Target: 1:6 to 1:10.', 'Once open profit reaches your trigger, move the stop to lock in a small win (see Lock in profit).'],
    steps: ['Break of the line', '5m close back inside', 'Entry near the line', 'Trigger hit, stop moved', 'Run toward target'] },
  { id: 'wait', k: '06', name: 'Patience and context', text: 'A night isn\'t either a breakout or a consolidation. It can start as one and turn into the other. Let the market make its noise first. You only enter when price is close to one of your marked lines and the setup is clear. Go early only when the 4H bias is clear.',
    rules: ['Stay open to both setups all session. Price often closes outside the range, then closes strongly back inside, and that is your consolidation entry.', 'You can take a breakout right at the open if the 4H bias clearly points that way. Be careful with it.', 'If it looks ambivalent, wait until about 4:30 PM PST, 30 minutes after Tokyo opens.', 'Around the Tokyo open, only take a very good setup or an entry where the stop fits past the wick.', 'Hold back unless there is a strong directional sweep: a very strong, fat candle closing back inside, or a big liquidity sweep with confirmation.', 'Only enter close to the lines you marked. In the middle of the range, do nothing.'],
    steps: ['Asia open: clear bias only', 'Tokyo open: be careful', 'Clear rejection at the line', 'Trigger hit, stop moved', 'Run toward target'] },
  { id: 'dead', k: '07', name: 'Dead setups and re-entry', text: 'You only trade close to your lines. Once price closes away from the line, the trade you were waiting for is dead. That can also be the start of the opposite trade.',
    rules: ['No trades when price is far from both lines.', 'Waiting for a long back into the range? It is dead once a candle closes away from the line.', 'From there, wait for a close back above the line, or look for shorts if price rejects it.', 'Re-entries and a change of bias are allowed when a rejection gives you one. Still use restraint.', 'Mirror all of this at the range high.'],
    steps: ['Closes away: the long is dead', 'Price returns, rejects the line', 'Bias flips, enter short', 'Trigger hit, stop moved', 'Run toward target'] },
  { id: 'risk', k: '08', name: 'Risk and target', text: 'A small stop is the point of entering close to the line. Size the stop to your dollar band, then set the target at 6 to 10 times the risk.',
    rules: ['Only take entries where the stop fits these amounts. If it doesn\'t fit, skip the trade.', 'The dollar risk is fixed. Being wrong costs little, and being right pays many times the risk.', '1 mini: risk $200 to $400, which is a 10 to 20 point stop.', '2 minis: risk $500 to $700, which is a 12.5 to 17.5 point stop.', 'Target 6 to 10 times the stop distance.'], steps: [] },
  { id: 'lock', k: '09', name: 'Lock in profit', text: 'Once a trade is well in profit, move the stop past your entry so it can no longer lose. From there the trade either stops out for a small win or runs to the target.',
    rules: ['1 mini: when open profit reaches about $500 (25 pts), move the stop to +$100 (5 pts past entry).', '2 minis: when open profit reaches about $700 (17.5 pts), move the stop to +$180 (4.5 pts past entry).', 'After the stop is moved, leave the target at 1:6 to 1:10.', 'Log the highest open profit on every trade so the journal can check this rule.'],
    steps: ['Break of the line', 'Doji rejects the line', 'Confirmation closes, enter', 'Trigger hit, stop moved', 'Run toward target'] },
];
const OPEN_Q = ['One target to test: 1:6, 1:8 or 1:10', 'Consolidation target when the opposite line is closer', 'When to close a trade that is still open', 'How big a strong, fat candle is'];
const REAL = {};   // part id -> [{ src, title, notes }] to show your own chart screenshots
function allParts() { return PARTS.concat(S.cases.map((c, i) => ({ id: c.id, k: String(PARTS.length + 1 + i).padStart(2, '0'), name: c.name, setup: c.id, text: c.desc || 'No description yet.', rules: c.rules, steps: [], custom: true }))); }
function renderPlaybook() {
  const parts = allParts(), l = shown(); if (!parts.some(p => p.id === S.part)) S.part = 'range';
  const p = parts.find(x => x.id === S.part);
  $('#parts').innerHTML = parts.map(x => { const st = x.setup ? stats(l.filter(t => t.setup === x.setup)) : null; return `<button class="part${x.id === S.part ? ' on' : ''}" data-part="${esc(x.id)}"><span class="k">${x.k}</span><span>${esc(x.name)}</span><span class="s">${st && st.n ? fPct(st.winRate) : ''}</span></button>`; }).join('');
  const st = p.setup ? stats(l.filter(t => t.setup === p.setup)) : null;
  let h = '';
  if (p.id === 'risk') h += `<div class="panel"><div class="ph"><span class="lbl">Stop and target calculator</span><span class="chip" id="calcBand"></span></div><div class="pb calc">
      <label class="fld"><span class="lbl">Minis</span><select id="calc-qty"><option value="1">1 mini</option><option value="2">2 minis</option></select></label>
      <label class="fld"><span class="lbl">Stop distance: <span id="calcPtsLbl"></span></span><input type="range" id="calc-pts" min="4" max="40" step="0.25" value="15"></label>
      <div class="kv" id="calcOut" style="grid-column:1/-1"></div></div></div>`;
  else h += `<div class="panel"><div class="ph"><span class="lbl">${p.custom ? 'Diagram not drawn yet' : p.id === 'range' || p.id === 'bias' ? 'What it looks like on the 4H' : 'What it looks like on the 5m'}</span><span class="lbl">Illustration, not real prices</span></div><canvas id="diag"></canvas>${p.steps.length ? `<div class="steps">${p.steps.map((s, i) => `<button class="step" data-step="${i}">${i + 1}. ${esc(s)}</button>`).join('')}<button class="step" data-step="play">Play</button></div>` : ''}</div>`;
  h += `<div class="grid2"><div class="panel"><div class="ph"><span class="lbl">${esc(p.name)}</span>${p.custom ? `<button class="btn" data-delcase="${esc(p.id)}">Remove case</button>` : ''}</div><div class="pb"><p style="margin-top:0;max-width:65ch">${esc(p.text)}</p><ol class="rules">${p.rules.map(r => `<li>${esc(r)}</li>`).join('') || '<li class="mut">No rules written yet.</li>'}</ol></div></div>
    <div class="panel"><div class="ph"><span class="lbl">${st ? 'Your trades of this kind' : 'Still to define'}</span></div><div class="pb">${st
      ? (st.n ? `<div class="kv"><div><span class="lbl">Closed</span><b>${st.n}</b></div><div><span class="lbl">Won</span><b>${fPct(st.winRate)}</b></div><div><span class="lbl">Average</span><b class="${sg(st.avgR)}">${fR(st.avgR)}</b></div><div><span class="lbl">Net</span><b class="${sg(st.net)}">${fUsd(st.net)}</b></div></div>` : '<div class="mut">No closed trades logged with this setup yet.</div>')
      : `<div class="open">${OPEN_Q.map(o => `<span class="chip">${esc(o)}</span>`).join('')}</div><p class="mut" style="margin-bottom:0">The backtest needs a rule for each of these. Bias and distance from the line stay your judgment calls.</p>`}</div></div></div>`;
  const rx = REAL[p.id] || []; if (rx.length > 1) h += '<div class="grid2">'; rx.forEach(x => { h += `<div class="panel"><div class="ph"><span class="lbl">Real example</span><span class="lbl">Your chart</span></div><div class="pb realx"><img src="${x.src}" alt="${esc(x.title)}"><div><b>${esc(x.title)}</b><ul class="rules" style="margin-top:8px">${x.notes.map(n => `<li>${esc(n)}</li>`).join('')}</ul></div></div></div>`; }); if (rx.length > 1) h += '</div>';
  $('#partBody').innerHTML = h; diagStart = T; hold = null;
  if (p.id === 'risk') calc();
}
function calc() {
  const qn = +$('#calc-qty').value, pts = +$('#calc-pts').value, risk = pts * PT * qn, b = RULES.bands[qn], ok = risk >= b[0] && risk <= b[1], lk = RULES.lock[qn];
  $('#calcPtsLbl').textContent = pts.toFixed(2) + ' pts';
  $('#calcBand').textContent = ok ? 'Inside your band' : risk < b[0] ? 'Under your band' : 'Over your band'; $('#calcBand').style.color = ok ? col.win : col.warn;
  $('#calcOut').innerHTML = `<div><span class="lbl">Risk</span><b>$${Math.round(risk)}</b></div><div><span class="lbl">Your band</span><b>$${b[0]} to $${b[1]}</b></div>
    <div><span class="lbl">Target at 1:${RULES.rrMin}</span><b class="pos">$${Math.round(risk * RULES.rrMin)}</b>${(pts * RULES.rrMin).toFixed(2)} pts</div><div><span class="lbl">Target at 1:${RULES.rrMax}</span><b class="pos">$${Math.round(risk * RULES.rrMax)}</b>${(pts * RULES.rrMax).toFixed(2)} pts</div>
    <div><span class="lbl">Move the stop at</span><b>+$${lk.at}</b>${(lk.at / PT / qn).toFixed(2)} pts in profit</div><div><span class="lbl">Stop moves to</span><b>+$${lk.to}</b>${(lk.to / PT / qn).toFixed(2)} pts past entry</div>`;
}
function hline(g, x0, x1, y, c, label, dash, right) {
  if (c === col.ice) { const al = g.globalAlpha; g.globalAlpha = .16; g.strokeStyle = c; g.lineWidth = 7; g.beginPath(); g.moveTo(x0, y); g.lineTo(x1, y); g.stroke(); g.globalAlpha = al; }
  g.strokeStyle = c; g.lineWidth = c === col.ice ? 1.6 : 1; g.setLineDash(dash || []); g.beginPath(); g.moveTo(x0, y); g.lineTo(x1, y); g.stroke(); g.setLineDash([]);
  if (label) { g.fillStyle = c; g.font = '500 12px "IBM Plex Mono",monospace'; g.textAlign = right ? 'right' : 'left'; g.fillText(label, right ? x1 - 6 : x0 + 6, y - 5); g.textAlign = 'left'; }
}
/* Playbook charts. Prices are made up but to scale: a 13 pt stop, 1:6 target, +$500 trigger and +$100 lock on 1 mini.
   way = [candle, close, floor, ceiling, noise]; fix = exact [open, high, low, close] for the candles that matter. */
const NYBARS = 36;                                             // 2:00 to 5:00 PM ET in 5m candles
const NYWAY = [[0, 21458], [5, 21476], [9, 21494], [14, 21470], [18, 21451], [22, 21426], [27, 21447], [31, 21459], [35, 21466]].map(w => [...w, 21422, 21498, 5]);
const PATHS = {
  breakout: { seed: 21, dir: 1, entry: 21506, stop: 21493, target: 21584, trig: 21531, lock: 21511, marks: [66, 75, 76, 84, 117],
    way: [[41, 21473, 21440, 21496, 4], [48, 21481, 21440, 21496, 4], [56, 21461, 21440, 21496, 4], [62, 21484, 21445, 21497, 4], [65, 21494, 21470, 21498.5, 2], [66, 21511, 0, 0, 0], [70, 21519, 21503, 21527, 3], [74, 21503, 21502, 21525, 2], [75, 21503.25, 0, 0, 0], [76, 21506, 0, 0, 0],
      [80, 21514, 21499, 21524, 3], [83, 21522, 21505, 21527, 2], [84, 21533, 0, 0, 0], [89, 21520, 21514, 21538, 3], [96, 21545, 21515, 21552, 4], [101, 21538, 21528, 21554, 4], [108, 21566, 21534, 21572, 4], [112, 21558, 21550, 21573, 3], [116, 21574, 21554, 21579, 3], [117, 21586, 0, 0, 0]],
    fix: { 9: [null, 21500, null, null], 22: [null, null, 21420, null], 66: [null, 21513.5, 21492, null], 75: [null, 21506, 21496.5, null], 76: [null, 21507.25, 21501.5, null], 84: [null, 21535, 21521, null], 117: [null, 21588, 21572, null] } },
  dead: { seed: 63, dir: -1, view: [21326, 21512], entry: 21416, stop: 21429, target: 21338, trig: 21391, lock: 21411, marks: [64, 75, 76, 86, 117],
    way: [[42, 21458, 21440, 21494, 4], [50, 21471, 21440, 21494, 4], [58, 21439, 21426, 21486, 3], [63, 21424, 21421, 21450, 2], [64, 21407, 0, 0, 0], [68, 21399, 21389, 21412, 3], [74, 21414, 21394, 21418, 2], [75, 21418, 0, 0, 0], [76, 21416, 0, 0, 0],
      [80, 21407, 21397, 21424, 2], [85, 21396, 21393, 21413, 2], [86, 21388, 0, 0, 0], [91, 21401, 21383, 21408, 3], [98, 21376, 21367, 21407, 4], [102, 21383, 21370, 21391, 3], [110, 21355, 21347, 21388, 4], [113, 21361, 21350, 21371, 3], [116, 21347, 21342, 21368, 3], [117, 21336, 0, 0, 0]],
    fix: { 9: [null, 21500, null, null], 22: [null, null, 21420, null], 64: [null, 21425.5, 21405, null], 75: [null, 21425, 21411, null], 76: [null, 21420.5, 21412, null], 86: [null, 21398, 21386, null], 117: [null, 21349, 21334, null] } },
  rejection: { seed: 52, dir: -1, entry: 21495, stop: 21508, target: 21417, trig: 21470, lock: 21490, marks: [64, 71, 72, 81, 115],
    way: [[42, 21460, 21440, 21494, 4], [50, 21479, 21440, 21494, 4], [58, 21469, 21450, 21494, 4], [63, 21491, 21460, 21496, 3], [64, 21488, 0, 0, 0], [67, 21482, 21476, 21494, 2], [70, 21494, 21478, 21497, 2], [71, 21491, 0, 0, 0], [72, 21495, 0, 0, 0],
      [76, 21485, 21478, 21500, 2], [80, 21475, 21471, 21493, 2], [81, 21467, 0, 0, 0], [86, 21481, 21462, 21486, 3], [93, 21453, 21444, 21486, 4], [97, 21460, 21446, 21468, 3], [105, 21434, 21426, 21466, 4], [109, 21441, 21428, 21450, 3], [114, 21424, 21419, 21447, 3], [115, 21415, 0, 0, 0]],
    fix: { 9: [null, 21500, null, null], 22: [null, null, 21420, null], 64: [null, 21499.5, 21486, null], 71: [null, 21505, 21489.5, null], 72: [null, 21498, 21490, null], 81: [null, 21477, 21465, null], 115: [null, 21425.5, 21413, null] } },
  wait: { seed: 77, dir: -1, entry: 21495, stop: 21508, target: 21417, trig: 21470, lock: 21490, marks: [40, 52, 72, 81, 115], quiet: [[36, 54]],
    way: [[36, 21479, 21452, 21490, 5], [37, 21461, 21450, 21490, 5], [38, 21482, 21450, 21492, 5], [40, 21465, 21450, 21492, 5], [47, 21472, 21456, 21488, 3], [48, 21494, 0, 0, 0], [49, 21470, 0, 0, 0], [50, 21486, 21456, 21497, 5], [52, 21463, 21450, 21497, 5], [60, 21476, 21456, 21492, 3], [70, 21493, 21468, 21497, 3], [71, 21490, 0, 0, 0], [72, 21495, 0, 0, 0],
      [76, 21485, 21478, 21500, 2], [80, 21475, 21471, 21493, 2], [81, 21467, 0, 0, 0], [86, 21481, 21462, 21486, 3], [93, 21453, 21444, 21486, 4], [97, 21460, 21446, 21468, 3], [105, 21434, 21426, 21466, 4], [109, 21441, 21428, 21450, 3], [114, 21424, 21419, 21447, 3], [115, 21415, 0, 0, 0]],
    fix: { 9: [null, 21500, null, null], 22: [null, null, 21420, null], 48: [null, 21503, 21464, null], 49: [null, 21498, 21461, null], 71: [null, 21504, 21488, null], 72: [null, 21498, 21489, null], 81: [null, 21477, 21465, null], 115: [null, 21425.5, 21413, null] } },
  consolidation: { seed: 34, dir: -1, entry: 21497, stop: 21510, target: 21419, trig: 21472, lock: 21492, marks: [61, 66, 68, 76, 110],
    way: [[42, 21458, 21440, 21494, 4], [49, 21476, 21440, 21494, 4], [54, 21468, 21450, 21494, 4], [60, 21495, 21460, 21498.5, 3], [61, 21507, 0, 0, 0], [64, 21512, 21502, 21517, 2], [65, 21506, 21502, 21516, 1], [66, 21493.5, 0, 0, 0], [67, 21498, 0, 0, 0], [68, 21497, 0, 0, 0],
      [72, 21486, 21476, 21503, 2], [75, 21478, 21474, 21496, 2], [76, 21469, 0, 0, 0], [81, 21483, 21464, 21488, 3], [88, 21455, 21446, 21488, 4], [92, 21462, 21448, 21470, 3], [100, 21436, 21428, 21468, 4], [104, 21443, 21430, 21452, 3], [109, 21426, 21421, 21449, 3], [110, 21417, 0, 0, 0]],
    fix: { 9: [null, 21500, null, null], 22: [null, null, 21420, null], 61: [null, 21509.5, 21493, null], 66: [null, 21507.5, 21491, null], 67: [null, 21499.75, 21492, null], 68: [null, 21503.5, 21495, null], 76: [null, 21479.5, 21467, null], 110: [null, 21427.5, 21415, null] } },
};
function makeBars(way, fix, seed, first, wick) {               // waypoints to OHLC, noise pinned to zero at each waypoint
  const r = rng(seed), out = []; let i0 = way[0][0], c0 = way[0][1], open = first;
  const push = (i, c, lo, hi, k) => {
    c = q(c); const w = () => -Math.log(1 - r() * .93) * wick * (r() < .18 ? 1.9 : .8), f = fix[i] || [], o = open;
    let h = Math.max(o, c) + (k ? w() : 1), l = Math.min(o, c) - (k ? w() : 1); if (hi) h = Math.min(h, Math.max(hi, o, c)); if (lo) l = Math.max(l, Math.min(lo, o, c));
    out.push([o, q(Math.max(f[1] ?? h, o, c)), q(Math.min(f[2] ?? l, o, c)), c]); open = c;
  };
  push(i0, c0, way[0][2], way[0][3], way[0][4]);
  way.slice(1).forEach(([i1, c1, lo, hi, k]) => { let n = 0; for (let i = i0 + 1; i <= i1; i++) { const u = (i - i0) / (i1 - i0); n = n * .55 + (r() - .5) * 2 * k * 1.5; let c = c0 + (c1 - c0) * u + (i === i1 ? 0 : n * Math.sqrt(4 * u * (1 - u) + .15)); if (i !== i1 && lo) c = clamp(c, lo + 1, hi - 1); push(i, c, lo, hi, k); } i0 = i1; c0 = c1; });
  return out;
}
Object.values(PATHS).forEach(P => { P.bars = makeBars(NYWAY.concat(P.way), P.fix, P.seed, 21455, 4.2); });
/* 4H candles, three trading days of six (18, 22, 02, 06, 10, 14 ET). Candle 17 is the last New York candle. */
const H4DATA = {
  range: [[21130, 21178, 21112, 21160], [21160, 21205, 21138, 21192], [21192, 21214, 21120, 21136], [21136, 21230, 21118, 21218], [21218, 21326, 21196, 21308], [21308, 21342, 21270, 21285],
    [21285, 21312, 21240, 21258], [21258, 21300, 21222, 21290], [21290, 21372, 21276, 21358], [21358, 21405, 21316, 21330], [21330, 21472, 21310, 21456], [21456, 21488, 21402, 21418],
    [21418, 21446, 21376, 21392], [21392, 21432, 21364, 21424], [21424, 21470, 21398, 21406], [21406, 21518, 21382, 21494], [21494, 21530, 21414, 21438], [21438, 21500, 21420, 21472], [21472, 21496, 21446, 21488], [21488, 21552, 21476, 21540]],
  up: [[20980, 21012, 20948, 20962], [20962, 21020, 20950, 21006], [21006, 21058, 20990, 21046], [21046, 21064, 21002, 21018], [21018, 21142, 21004, 21128], [21128, 21160, 21098, 21148],
    [21148, 21166, 21106, 21120], [21120, 21178, 21112, 21170], [21170, 21232, 21156, 21220], [21220, 21240, 21168, 21186], [21186, 21318, 21174, 21304], [21304, 21336, 21282, 21326],
    [21326, 21344, 21290, 21302], [21302, 21362, 21294, 21352], [21352, 21408, 21338, 21396], [21396, 21430, 21352, 21418], [21418, 21542, 21406, 21530], [21530, 21590, 21512, 21578]],
  down: [[21498, 21530, 21476, 21518], [21518, 21552, 21504, 21540], [21540, 21556, 21492, 21506], [21506, 21548, 21488, 21536], [21536, 21590, 21522, 21578], [21578, 21604, 21548, 21560],
    [21560, 21582, 21530, 21544], [21544, 21576, 21528, 21563], [21563, 21590, 21559.5, 21578.5], [21578.5, 21686, 21564.5, 21681], [21681, 21704, 21642.5, 21663], [21663, 21713.5, 21660, 21696.75],
    [21715, 21731, 21536.75, 21608.75], [21608.75, 21638, 21589.5, 21624.75], [21624.75, 21715, 21580, 21618.25], [21618.25, 21729.75, 21577, 21697.5], [21697.5, 21699, 21465.5, 21479.5], [21480, 21500, 21420, 21431.75]],
  unsure: [[21040, 21082, 21018, 21066], [21066, 21118, 21050, 21104], [21104, 21142, 21076, 21090], [21090, 21176, 21072, 21160], [21160, 21262, 21140, 21240], [21240, 21276, 21206, 21222],
    [21222, 21258, 21196, 21246], [21246, 21302, 21230, 21290], [21290, 21322, 21244, 21262], [21262, 21352, 21248, 21336], [21336, 21402, 21300, 21388], [21388, 21420, 21352, 21372],
    [21372, 21396, 21340, 21384], [21384, 21436, 21370, 21428], [21428, 21540, 21408, 21426], [21426, 21472, 21132, 21158], [21158, 21236, 21092, 21226], [21226, 21326, 21198, 21290]],
};
const BIASVIEW = [
  { d: 'up', note: 'Bullish: favor the breakout up', proj: [[2, .5], [4, 1.35], [5.2, 1.1], [7, 2.1]], call: [[16, 'Strong closes into the end of New York', 1]] },
  { d: 'down', note: 'Bearish: favor the breakout down', proj: [[1.4, .35], [2.6, -.45], [4, .04], [7, -1.2]], call: [[15, 'Back up to the highs', 1], [16, 'Hard New York drop', 0]] },
  { d: 'unsure', note: 'Unsure: trade the range, careful with breakouts', proj: [[1.6, .95], [3.3, .08], [5, .92], [6.8, .1]], call: [[14, 'London sweeps the top', 1], [16, 'New York drops', 0]] },
];
const HST = [18, 22, 2, 6, 10, 14], DAYS = ['Mon', 'Tue', 'Wed', 'Thu'], h4tm = i => `${DAYS[Math.floor((i + 5) / 6)]} ${p2(HST[i % 6])}:00 ET`;

let diagStart = 0, hold = null, cross = null;
const AX = 74, TM = 24, F12 = '500 12px "IBM Plex Mono",monospace', p2 = x => String(x).padStart(2, '0');
function bar(g, x, b, Y, wd) {                                 // crisp chart candle
  const up = b[3] >= b[0], c = up ? col.win : col.loss, X = Math.round(x) + .5, o = Math.round(Y(b[0])), cl = Math.round(Y(b[3])), W = Math.max(1, Math.round(wd / 2) * 2 - 1);
  g.strokeStyle = g.fillStyle = c; g.lineWidth = 1; g.beginPath(); g.moveTo(X, Y(b[1])); g.lineTo(X, Y(b[2])); g.stroke(); g.fillRect(X - W / 2, Math.min(o, cl), W, Math.max(1, Math.abs(cl - o)));
}
function forming(b, u) {                                       // the candle as it prints: first wick, second wick, close
  const up = b[3] >= b[0], a = up ? b[2] : b[1], z = up ? b[1] : b[2], L = (x, y, t) => x + (y - x) * t, p = u < .3 ? L(b[0], a, u / .3) : u < .75 ? L(a, z, (u - .3) / .45) : L(z, b[3], (u - .75) / .25);
  const seen = [b[0], p, ...(u >= .3 ? [a] : []), ...(u >= .75 ? [z] : [])]; return [b[0], Math.max(...seen), Math.min(...seen), p].map(q);
}
function axes(g, w, h, lo, hi, step, Y) {
  axL = []; const pw = w - AX, ph = h - TM; g.font = F12; g.fillStyle = '#000000'; g.fillRect(pw, 0, AX, h); g.fillRect(0, ph, w, TM);
  g.lineWidth = 1; for (let v = Math.ceil(lo / step) * step; v < hi; v += step) { const y = Math.round(Y(v)) + .5; if (y < 10 || y > ph - 6) continue; g.strokeStyle = '#14191b'; g.beginPath(); g.moveTo(0, y); g.lineTo(pw, y); g.stroke(); axL.push({ v, y }); }
  g.strokeStyle = '#1d6178'; g.beginPath(); g.moveTo(pw + .5, 0); g.lineTo(pw + .5, h); g.moveTo(0, ph + .5); g.lineTo(w, ph + .5); g.stroke();
}
let axL = [];
function axText(g, w, avoid) { g.font = F12; g.fillStyle = col.mu; axL.forEach(l => { if (!avoid.some(y => Math.abs(y - l.y) < 16)) g.fillText(px(l.v), w - AX + 7, l.y + 4); }); }   // axis labels give way to price tags
function tag(g, w, y, v, bg, fg) { g.font = F12; g.fillStyle = bg; g.fillRect(w - AX + 1, y - 9, AX - 1, 18); g.fillStyle = fg; g.fillText(px(v), w - AX + 7, y + 4); }
function crosshair(g, w, h, V, X, bars, n, slot, time, name) {
  const pw = w - AX, ph = h - TM; let i = n - 1;
  if (cross && cross.x < pw && cross.y < ph) {
    const j = Math.round((cross.x - X(0)) / slot); if (j >= 0 && j < n) i = j; const x = Math.round(j >= 0 && j < n ? X(j) : cross.x) + .5, y = Math.round(cross.y) + .5;
    g.strokeStyle = '#8fc7d6'; g.setLineDash([4, 4]); g.beginPath(); g.moveTo(x, 0); g.lineTo(x, ph); g.moveTo(0, y); g.lineTo(pw, y); g.stroke(); g.setLineDash([]); tag(g, w, cross.y, q(V(cross.y)), '#d6f3fa', '#00131a');
    if (j >= 0 && j < n) { const s = time(j), tw = g.measureText(s).width + 14, tx = clamp(x - tw / 2, 0, pw - tw); g.fillStyle = '#d6f3fa'; g.fillRect(tx, ph + 2, tw, 19); g.fillStyle = '#00131a'; g.fillText(s, tx + 7, ph + 16); }
  }
  const b = bars(i); if (!b) return; g.font = F12; let x = 10; const put = (s, c) => { g.fillStyle = c; g.fillText(s, x, 19); x += g.measureText(s).width + 7; };
  g.fillStyle = 'rgba(1,6,10,.72)'; g.fillRect(4, 4, w < 620 ? 74 : 410, 21); put(name, col.ice); if (w >= 620) [['O', 0], ['H', 1], ['L', 2], ['C', 3]].forEach(([k, m]) => { put(k, col.mu); put(px(b[m]), b[3] >= b[0] ? col.win : col.loss); });
}
function vline(g, x, h, s) { g.strokeStyle = '#3d8ba1'; g.lineWidth = 1; g.setLineDash([3, 4]); g.beginPath(); g.moveTo(Math.round(x) + .5, 30); g.lineTo(Math.round(x) + .5, h - TM); g.stroke(); g.setLineDash([]); if (s) { g.font = F12; g.fillStyle = col.mu; g.fillText(s, x + 6, 42); } }
function drawDiagram() {
  const cv = $('#diag'); if (!cv) return; const { g, w, h } = ctxOf(cv), id = S.part === 'lock' ? 'breakout' : S.part, P = PATHS[id], pw = w - AX, ph = h - TM;
  const setStep = n => $$('.step').forEach(e => e.classList.toggle('on', +e.dataset.step <= n)), RL = '#b9ecfa';
  const rl = (x0, y, s) => { g.globalAlpha = .16; g.strokeStyle = RL; g.lineWidth = 6; g.beginPath(); g.moveTo(x0, y); g.lineTo(pw, y); g.stroke(); g.globalAlpha = 1; g.lineWidth = 1.5; g.beginPath(); g.moveTo(x0, y); g.lineTo(pw, y); g.stroke(); if (s) { g.font = F12; g.fillStyle = RL; g.fillText(s, Math.max(8, x0 + 6), y - 6); } };
  const auto = (sec, rest) => hold != null ? hold : still ? 1 : Math.min(1, (T - diagStart) % (sec + rest) / sec);
  if (P) {
    const N = P.bars.length, up = P.dir > 0, lo = P.view ? P.view[0] : up ? 21408 : 21398, hi = P.view ? P.view[1] : up ? 21597 : 21534, Y = v => 30 + (hi - v) / (hi - lo) * (ph - 38), V = y => hi - (y - 30) / (ph - 38) * (hi - lo);
    const s0 = 44, pos = s0 + auto(15, 4) * (N - s0), done = Math.min(N, Math.floor(pos + 1e-6)), n = Math.min(N, done + (pos < N && pos % 1 > .02 ? 1 : 0)), gap = Math.min(170, pw * .3);
    const vis = Math.min(N, Math.floor((pw - gap) / 6.5)), slot = (pw - gap) / vis, off = Math.max(0, pos - vis), X = i => 6 + (i - off + .5) * slot, B = i => i < done ? P.bars[i] : forming(P.bars[i], pos % 1), tm = i => { const m = i < NYBARS ? 840 + i * 5 : 1080 + (i - NYBARS) * 5; return p2(Math.floor(m / 60) % 24) + ':' + p2(m % 60) + ' ET'; };
    g.save(); g.beginPath(); g.rect(0, 0, pw, ph); g.clip(); g.restore(); axes(g, w, h, lo, hi, 20, Y);
    for (let i = 0; i < N; i++) { const s = tm(i); if (!s.includes(':00 ')) continue; const x = X(i); if (x < 20 || x > pw - 24) continue; g.strokeStyle = '#14191b'; g.beginPath(); g.moveTo(Math.round(x) + .5, 0); g.lineTo(Math.round(x) + .5, ph); g.stroke(); g.fillStyle = col.mu; g.textAlign = 'center'; g.fillText(s.slice(0, 5), x, h - 7); g.textAlign = 'left'; }
    g.save(); g.beginPath(); g.rect(0, 0, pw, ph); g.clip();
    const x0 = X(-.5), x1 = X(NYBARS - .5); g.fillStyle = 'rgba(255,255,255,.045)'; g.fillRect(x0, Y(21500), x1 - x0, Y(21420) - Y(21500)); g.strokeStyle = 'rgba(185,236,250,.4)'; g.lineWidth = 1; g.strokeRect(x0 + .5, Y(21500), x1 - x0, Y(21420) - Y(21500));
    if (x1 > 180) { g.fillStyle = col.mu; g.font = F12; g.fillText('2 to 5 PM range', Math.max(8, x0 + 8), Y(21420) - 8); }
    (P.quiet || []).forEach(([a, b], i) => { const qa = X(a - .5), qb = X(b - .5); g.fillStyle = 'rgba(127,134,255,.16)'; g.fillRect(qa, 0, qb - qa, ph); if (qa > 0) { g.font = F12; g.fillStyle = col.loss; g.fillText('Clear bias only, until 4:30 PM PST', qa + 4, ph - 12); } });
    vline(g, x1, h, x1 > -100 && x1 < pw - 90 ? 'Asia open' : ''); rl(x1, Y(21500), 'Range high'); rl(x1, Y(21420), up || P.view ? 'Range low' : '');
    const live = done > P.marks[2], moved = done > P.marks[3], ex = X(P.marks[2] + .5);
    if (live) { g.fillStyle = 'rgba(53,240,220,.075)'; g.fillRect(ex, Math.min(Y(P.entry), Y(P.target)), pw - ex, Math.abs(Y(P.entry) - Y(P.target))); g.fillStyle = `rgba(127,134,255,${moved ? .07 : .2})`; g.fillRect(ex, Math.min(Y(P.entry), Y(P.stop)), pw - ex, Math.abs(Y(P.entry) - Y(P.stop))); }
    for (let i = 0; i < n; i++) if (X(i) > -8) bar(g, X(i), B(i), Y, slot * .72);
    const tags = [];
    if (live) {
      const ln = (v, c, x, d, s) => { g.strokeStyle = c; g.lineWidth = 1; g.setLineDash(d); g.beginPath(); g.moveTo(x, Math.round(Y(v)) + .5); g.lineTo(pw, Math.round(Y(v)) + .5); g.stroke(); g.setLineDash([]); tags.push({ v, c, s, y: Y(v) }); };
      ln(P.target, col.win, ex, [], 'Target 1:6'); ln(P.entry, '#ffffff', ex, [], 'Entry'); if (moved) ln(P.lock, col.ac, X(P.marks[3] + .5), [], 'Stop, +$100'); else { ln(P.stop, col.loss, ex, [], 'Stop'); ln(P.trig, col.mu, ex, [2, 4], '+$500 trigger'); }
    }
    let step = -1; P.marks.forEach((m, k) => { if (done <= m) return; step = k; const b = P.bars[m], above = k === 1 ? !up : k === 2 ? up : k === 0 ? true : up, x = X(m), y = above ? Y(b[1]) - 15 : Y(b[2]) + 15; g.fillStyle = '#000000'; g.strokeStyle = '#fff'; g.lineWidth = 1.2; g.beginPath(); g.arc(x, y, 9, 0, TAU); g.fill(); g.stroke(); g.fillStyle = '#fff'; g.font = '600 12px "IBM Plex Mono",monospace'; g.textAlign = 'center'; g.fillText(k + 1, x, y + 4); g.textAlign = 'left'; });
    g.restore(); setStep(step);
    tags.sort((a, b) => a.y - b.y); for (let i = 1; i < tags.length; i++) tags[i].y = Math.max(tags[i].y, tags[i - 1].y + 19);
    axText(g, w, tags.map(t => t.y).concat(Y(B(n - 1)[3])));
    tags.forEach(t => { tag(g, w, t.y, t.v, t.c, '#00131a'); const tw = g.measureText(t.s).width; g.fillStyle = 'rgba(0,0,0,.85)'; g.fillRect(pw - tw - 14, t.y - 9, tw + 12, 18); g.fillStyle = t.c; g.fillText(t.s, pw - tw - 8, t.y + 4); });
    const last = B(n - 1)[3], ly = Y(last); g.strokeStyle = '#eafcff'; g.globalAlpha = .5; g.setLineDash([1, 3]); g.beginPath(); g.moveTo(X(n - 1), ly); g.lineTo(pw, ly); g.stroke(); g.setLineDash([]); g.globalAlpha = 1; if (!tags.some(t => Math.abs(t.y - ly) < 18)) tag(g, w, ly, last, '#0c3747', '#eafcff'); if (n > done) glow(g, X(n - 1), ly, 12, '#b9ecfa', .8);
    crosshair(g, w, h, V, X, B, n, slot, tm, 'NQ 5m');
  } else if (id === 'range' || id === 'bias') {
    const isR = id === 'range', a = isR ? auto(11, 4) * 4.99 : auto(18, 3) * 2.99, k = Math.floor(a), u = hold != null || still ? 1 : a % 1, view4 = isR ? null : BIASVIEW[Math.min(2, k)], D = H4DATA[isR ? 'range' : view4.d], R = 17;
    if (isR) setStep(k - 1); else $$('.step').forEach(e => e.classList.toggle('on', +e.dataset.step === k));
    const grow = isR ? (k < 1 ? 10 + u * 7 : k === 1 ? R + u : k < 4 ? 18 : 18 + u * 2) : hold != null || still ? 18 : Math.min(18, 6 + u * 1.5 * 12), done = Math.min(D.length, Math.floor(grow + 1e-6)), n = Math.min(D.length, done + (grow - done > .03 ? 1 : 0));
    let lo = Math.min(...D.map(b => b[2])), hi = Math.max(...D.map(b => b[1])); const L = D[R], rg = L[1] - L[2]; if (!isR) { hi = Math.max(hi, L[2] + rg * Math.max(...view4.proj.map(p => p[1]))); lo = Math.min(lo, L[2] + rg * Math.min(...view4.proj.map(p => p[1]))); } const pd = (hi - lo) * .07; lo -= pd; hi += pd;
    const Y = v => 34 + (hi - v) / (hi - lo) * (ph - 46), V = y => hi - (y - 34) / (ph - 46) * (hi - lo), slots = pw < 520 ? 17 : 26, slot = pw / slots, first = pw < 520 ? 8 : 0, X = i => (i - first + .7) * slot, B = i => i < done ? D[i] : forming(D[i], grow % 1);
    axes(g, w, h, lo, hi, 50, Y);
    for (let i = first; i < D.length; i++) { const x = X(i); if (i % 6 === 0) { g.strokeStyle = '#22303a'; g.lineWidth = 1; g.beginPath(); g.moveTo(Math.round(x - slot / 2) + .5, 0); g.lineTo(Math.round(x - slot / 2) + .5, ph); g.stroke(); } g.fillStyle = i === R ? col.ice : col.mu; g.textAlign = 'center'; if (slot > 24 || i % 3 === 2) g.fillText(p2(HST[i % 6]), x, h - 7); g.textAlign = 'left'; }
    g.save(); g.beginPath(); g.rect(0, 0, pw, ph); g.clip();
    const seen = isR ? k >= 1 : done > R, lines = isR ? k >= 2 : done > R, ex = X(R) + slot * .5;
    if (seen) { g.fillStyle = 'rgba(185,236,250,.1)'; g.fillRect(X(R) - slot * .5, 0, slot, ph); }
    if (lines) { const len = isR && k === 2 ? ex + (pw - ex) * u : pw; g.save(); g.beginPath(); g.rect(0, 0, len, ph); g.clip(); g.fillStyle = 'rgba(47,208,240,.06)'; g.fillRect(ex, Y(L[1]), pw - ex, Y(L[2]) - Y(L[1])); rl(X(R), Y(L[1])); rl(X(R), Y(L[2])); g.restore(); g.font = F12; g.fillStyle = RL; g.textAlign = 'right'; g.fillText('Range high', pw - 8, Y(L[1]) - 7); g.fillText('Range low', pw - 8, Y(L[2]) + 16); g.textAlign = 'left'; }
    for (let i = first; i < n; i++) bar(g, X(i), B(i), Y, slot * .74);
    if (seen) { g.font = F12; g.fillStyle = col.ice; g.textAlign = 'right'; g.fillText(isR ? 'Last New York 4H candle, 2 to 5 PM ET' : '2 to 5 PM ET candle', X(R) - slot * .7, ph - 12); g.textAlign = 'left'; }
    if (isR && k >= 4 || !isR && done > R) vline(g, ex, h, 'Asia open');
    if (!isR && done > R) {
      view4.call.forEach(([i, s, top]) => { if (pw < 520 && top) return; const x = X(i), y = top ? Y(D[i][1]) - 12 : Y(D[i][2]) + 20; g.font = F12; g.textAlign = 'right'; const tw = g.measureText(s).width; g.fillStyle = 'rgba(0,0,0,.8)'; g.fillRect(x - tw + slot * .4 - 4, y - 12, tw + 8, 17); g.fillStyle = col.tx; g.fillText(s, x + slot * .4, y); g.textAlign = 'left'; });
      const pts = [[X(R) + slot * .5, Y(L[3])], ...view4.proj.map(p => [X(R) + p[0] * slot, Y(L[2] + rg * p[1])])]; g.strokeStyle = col.ac; g.lineWidth = 2; g.setLineDash([6, 5]); g.lineDashOffset = still ? 0 : -T * 22; g.beginPath(); pts.forEach((p, i) => i ? g.lineTo(...p) : g.moveTo(...p)); g.stroke(); g.setLineDash([]); g.lineDashOffset = 0;
      const e = pts[pts.length - 1], q0 = pts[pts.length - 2], an = Math.atan2(e[1] - q0[1], e[0] - q0[0]); g.fillStyle = col.ac; g.beginPath(); g.moveTo(e[0] + Math.cos(an) * 8, e[1] + Math.sin(an) * 8); g.lineTo(e[0] + Math.cos(an + 2.5) * 8, e[1] + Math.sin(an + 2.5) * 8); g.lineTo(e[0] + Math.cos(an - 2.5) * 8, e[1] + Math.sin(an - 2.5) * 8); g.fill(); glow(g, e[0], e[1], 14, col.ac, .6);
    }
    g.restore(); if (!isR) { g.font = '600 13px "IBM Plex Mono",monospace'; g.fillStyle = 'rgba(0,0,0,.8)'; const nt = pw < 520 ? view4.note.split(':')[0] : view4.note; g.fillRect(6, 28, g.measureText(nt).width + 10, 20); g.fillStyle = col.ice; g.fillText(nt, 11, 43); }
    axText(g, w, lines ? [Y(L[1]), Y(L[2])] : []); if (lines) { tag(g, w, Y(L[1]), L[1], RL, '#00131a'); tag(g, w, Y(L[2]), L[2], RL, '#00131a'); }
    crosshair(g, w, h, V, X, B, n, slot, h4tm, 'NQ 4H');
  } else {
    gridBg(g, w, h); hline(g, 0, w, h * .32, col.ice, 'Range high'); hline(g, 0, w, h * .68, col.ice, 'Range low'); g.fillStyle = col.mu; g.font = '14px "IBM Plex Sans",sans-serif'; g.textAlign = 'center'; g.fillText('This case has rules but no chart yet.', w / 2, h / 2 + 4); g.textAlign = 'left';
  }
}
document.addEventListener('pointermove', e => { if (e.target.id !== 'diag') { cross = null; return; } const b = e.target.getBoundingClientRect(); cross = { x: e.clientX - b.left, y: e.clientY - b.top }; });

/* ---------- journal ---------- */
function renderJournal() {
  const fs = $('#fSetup'), cur = fs.value; fs.innerHTML = '<option value="">All setups</option>' + setups().map(s => `<option value="${esc(s.id)}">${esc(s.name)}</option>`).join(''); fs.value = cur;
  const fo = $('#fOut').value;
  const rows = shown().reverse().map(withD).filter(({ t, d }) => (!fs.value || t.setup === fs.value) && (!fo || d.outcome === fo));
  $('#jBody').innerHTML = rows.map(({ t, d }) => `<tr data-open="${esc(t.id)}"><td class="num">${esc(t.date)} <span class="mut">${esc(t.time)}</span></td><td>${esc(setupName(t.setup))}</td><td>${BIAS[t.bias]}</td><td>${t.dir === 'long' ? 'Long' : 'Short'} · ${t.contracts}</td>
    <td class="r num">${px(t.entry)}</td><td class="r num ">${Math.abs(d.fromLine).toFixed(2)}</td><td class="r num">$${Math.round(d.riskUsd)}</td><td class="r num">1:${d.rr.toFixed(1)}</td>
    <td class="r"><span class="oc ${d.outcome}">${d.outcome === 'be' ? 'flat' : d.outcome}</span> <span class="num ${sg(d.R)}">${fR(d.R)}</span></td><td class="r num ${sg(d.pnl)}">${fUsd(d.pnl)}</td><td>${dots(d)}</td>
    <td>${pickOf(t) ? `<span class="chip" style="margin-right:4px">${pickOf(t) === 'take' ? 'Took it' : 'Passed'}</span>` : ''}${t.mistakes.map(m => `<span class="tag">${esc(m)}</span>`).join('')}</td></tr>`).join('');
  $('#jEmpty').hidden = rows.length > 0;
}

/* ---------- review ---------- */
function selTrade() { const l = shown(); return l.find(t => t.id === S.sel) || l[l.length - 1] || null; }
function renderReview() {
  const t = selTrade(); $('#delBtn').textContent = 'Delete'; delArmed = false;
  if (!t) { $('#revTitle').textContent = 'No trade to review'; $('#revSub').textContent = 'Log a trade first.'; $('#revSide').innerHTML = ''; return; }
  S.sel = t.id; const d = derive(t); $('#revSrc').textContent = t.bt ? 'Synthetic 5m candles' : 'From your logged prices, not a price chart'; $('#revHead').textContent = t.bt ? 'The trade on the chart' : 'Levels to scale'; $('#revLeg').hidden = !!t.bt;
  $('#revTitle').textContent = `${setupName(t.setup)} · ${t.dir} at the range ${t.line === 'top' ? 'high' : 'low'}`;
  $('#revSub').textContent = `${t.date}${t.time ? ' at ' + t.time + ' ET' : ''} · ${t.contracts} mini${t.contracts > 1 ? 's' : ''} · bias ${BIAS[t.bias].toLowerCase()} (${d.aligned === 'with' ? 'trade with bias' : d.aligned === 'against' ? 'trade against bias' : 'no lean'})${t.bt ? ' · backtest trade' : ''}`;
  const auto = d.checks.filter(c => c.ok === false).map(c => c.auto).filter(a => !t.mistakes.includes(a));
  let b = '';
  if (d.better) b = `<div class="better"><div class="lbl" style="color:var(--ac)">A better entry</div><p style="margin:6px 0 0">You entered <b class="num">${d.fromLine.toFixed(2)} pts</b> past the line. With the same stop and target, an entry at the line would have risked <b class="num">$${Math.round(d.better.riskUsd)}</b> instead of $${Math.round(d.riskUsd)} and planned <b class="num">1:${d.better.rr.toFixed(1)}</b> instead of 1:${d.rr.toFixed(1)}.${d.better.R != null ? ` This trade would have closed at <b class="num ${sg(d.better.R)}">${fR(d.better.R)}</b> instead of ${fR(d.R)}.` : ''}</p><p class="mut" style="margin:6px 0 0;font-size:12px">This assumes price came back to the line and filled you. Check the chart.</p></div>`;
  else if (d.fromLine < -1) b = `<div class="better"><div class="lbl" style="color:var(--ac)">Entry</div><p style="margin:6px 0 0">You entered ${Math.abs(d.fromLine).toFixed(2)} pts on the stop side of the line, so price had not cleared the line when you got in.</p></div>`;
  $('#revSide').innerHTML = `<div class="panel"><div class="ph"><span class="lbl">Result</span><span class="oc ${d.outcome}">${d.outcome === 'be' ? 'flat' : d.outcome}</span></div><div class="pb kv">
      <div><span class="lbl">Result</span><b class="${sg(d.R)}">${fR(d.R)}</b></div><div><span class="lbl">P&amp;L</span><b class="${sg(d.pnl)}">${fUsd(d.pnl)}</b></div><div><span class="lbl">Risk</span><b>$${Math.round(d.riskUsd)}</b></div><div><span class="lbl">Stop</span><b>${d.riskPts.toFixed(2)} pts</b></div>${t.mfe != null ? `<div><span class="lbl">Best open profit</span><b>+$${Math.round(t.mfe)}</b></div>` : ''}${d.planR != null && Math.abs(d.planR - d.R) > .05 ? `<div><span class="lbl">By your plan</span><b class="${sg(d.planR)}">${fR(d.planR)}</b></div>` : ''}</div></div>
    ${b}
    <div class="panel"><div class="ph"><span class="lbl">Rule check</span><span class="lbl">${d.score == null ? '' : fPct(d.score) + ' followed'}</span></div><div class="pb rr">${ruleRing(d)}<div class="checks">${d.checks.map(c => `<div class="ck ${c.ok == null ? 'q' : c.ok ? 'y' : 'n'}"><i>${c.ok == null ? '·' : c.ok ? '✓' : '✕'}</i><div>${esc(c.k)}<small>${esc(c.d)}</small></div></div>`).join('')}</div></div></div>
    <div class="panel"><div class="ph"><span class="lbl">Mistakes and lesson</span></div><div class="pb" style="display:flex;flex-direction:column;gap:10px">
      <div>${t.mistakes.map(m => `<span class="tag">${esc(m)}</span>`).join('')}${auto.map(m => `<span class="tag auto" title="Flagged by the rule check">${esc(m)}</span>`).join('') || (t.mistakes.length ? '' : '<span class="mut">None tagged.</span>')}</div>
      ${t.notes ? `<div><div class="lbl">What happened</div><div>${esc(t.notes)}</div></div>` : ''}
      <label class="fld"><span class="lbl">Lesson for next time</span><textarea id="rev-lesson" rows="3" ${t.bt ? 'disabled' : ''} placeholder="${t.bt ? 'Backtest trades can\'t be edited.' : 'What would you do differently?'}">${esc(t.lesson)}</textarea></label></div></div>`;
}
function ruleRing(d) {
  const n = d.checks.length, p = (r, a) => `${(52 + Math.cos(a) * r).toFixed(1)} ${(52 + Math.sin(a) * r).toFixed(1)}`;
  return `<svg viewBox="0 0 104 104" fill="none" role="img" aria-label="${d.checks.filter(c => c.ok).length} rules followed">${d.checks.map((c, i) => { const a = i / n * TAU - Math.PI / 2 + .06, b = (i + 1) / n * TAU - Math.PI / 2 - .06; return `<path d="M${p(42, a)}A42 42 0 0 1 ${p(42, b)}" stroke="${c.ok == null ? '#1c2427' : c.ok ? col.win : col.loss}" stroke-width="${c.ok ? 9 : 3}"/>`; }).join('')}<circle cx="52" cy="52" r="31" stroke="#1d6178" stroke-dasharray="2 4"/><text x="52" y="60" text-anchor="middle" fill="${col.tx}" style="font:500 22px var(--disp)">${d.score == null ? '–' : fPct(d.score)}</text></svg>`;
}
function drawReview() {
  const bt = selTrade(); if (bt && bt.bt) return drawBacktest($('#revCv'), bt.bt, true);
  const cv = $('#revCv'), t = selTrade(); if (!cv || !t) return; const { g, w, h } = ctxOf(cv), d = derive(t); gridBg(g, w, h);
  const vals = [t.rangeHigh, t.rangeLow, t.entry, t.stop, t.target].concat(d.closed ? [t.exit] : []), lo = Math.min(...vals), hi = Math.max(...vals), span = (hi - lo) || 1;
  const Y = v => 26 + (hi - v) / span * (h - 52), x0 = w * .34, x1 = w * .72, lx = w - 8;
  g.fillStyle = 'rgba(47,208,240,.05)'; g.fillRect(0, Y(t.rangeHigh), w, Y(t.rangeLow) - Y(t.rangeHigh));
  hline(g, 0, w, Y(t.rangeHigh), col.ice, 'RANGE HIGH ' + px(t.rangeHigh)); hline(g, 0, w, Y(t.rangeLow), col.ice, 'RANGE LOW ' + px(t.rangeLow));
  g.fillStyle = 'rgba(127,134,255,.16)'; g.fillRect(x0, Math.min(Y(t.entry), Y(t.stop)), x1 - x0, Math.abs(Y(t.entry) - Y(t.stop)));
  g.fillStyle = 'rgba(53,240,220,.11)'; g.fillRect(x0, Math.min(Y(t.entry), Y(t.target)), x1 - x0, Math.abs(Y(t.entry) - Y(t.target)));
  const same = (a, b) => Math.abs(a - b) < span * .004;
  const labels = [{ v: t.target, c: col.win, s: 'TARGET' }, { v: t.entry, c: col.tx, s: 'ENTRY' }, { v: t.stop, c: col.loss, s: 'STOP' }];
  if (d.lk) { const per = PT * t.contracts; labels.push({ v: t.entry + d.sign * d.lk.to / per, c: col.warn, s: 'LOCK +$' + d.lk.to, dash: [5, 3] }, { v: t.entry + d.sign * d.lk.at / per, c: col.mu, s: 'TRIGGER +$' + d.lk.at, dash: [1, 4] }); }
  if (d.closed) { const hit = labels.find(l => same(l.v, t.exit) && l.s !== 'ENTRY'); if (hit) hit.s += ' · EXIT'; else labels.push({ v: t.exit, c: col[d.outcome], s: 'EXIT', dash: [2, 3] }); }
  labels.forEach(l => { g.strokeStyle = l.c; g.lineWidth = 1; g.setLineDash(l.dash || []); g.beginPath(); g.moveTo(x0, Y(l.v)); g.lineTo(x1 + 14, Y(l.v)); g.stroke(); g.setLineDash([]); l.y = Y(l.v) + 3; });
  labels.sort((a, b) => a.y - b.y); for (let i = 1; i < labels.length; i++) if (labels[i].y - labels[i - 1].y < 16) labels[i].y = labels[i - 1].y + 16;
  g.font = '500 12px "IBM Plex Mono",monospace'; g.textAlign = 'right'; labels.forEach(l => { g.fillStyle = l.c; g.fillText(`${l.s} ${px(l.v)}`, lx, l.y); }); g.textAlign = 'left';
  glow(g, x0, Y(t.entry), 26, '#b9ecfa', .8); if (d.closed) { glow(g, x1, Y(t.exit), 26, col[d.outcome], .9); const u = T * .4 % 1; if (!still) glow(g, x0 + (x1 - x0) * u, Y(t.entry) + (Y(t.exit) - Y(t.entry)) * u, 12, '#ffffff', .8); }
  g.strokeStyle = col.tx; g.lineWidth = 1.2; g.beginPath(); g.arc(x0, Y(d.level), 5, 0, 7); g.stroke();                       // entry at the line
  g.fillStyle = col.tx; g.beginPath(); g.arc(x0, Y(t.entry), 4.5 + (still ? 0 : Math.sin(T * 3) * .8), 0, 7); g.fill();          // actual entry
  if (d.closed) { const c = col[d.outcome]; g.strokeStyle = c; g.lineWidth = 1.6; g.setLineDash([6, 5]); g.lineDashOffset = -T * 18; g.beginPath(); g.moveTo(x0, Y(t.entry)); g.lineTo(x1, Y(t.exit)); g.stroke(); g.setLineDash([]); g.fillStyle = c; g.beginPath(); g.arc(x1, Y(t.exit), 4.5, 0, 7); g.fill(); }
  g.fillStyle = col.mu; g.font = '500 12px "IBM Plex Mono",monospace'; g.fillText(`${d.riskPts.toFixed(2)} PTS RISK · 1:${d.rr.toFixed(1)} PLANNED`, x0, h - 8);
}

/* ---------- patterns ---------- */
let stars = [];
function group(list, key) {
  const m = new Map(); list.forEach(x => { const k = key(x); if (k == null) return; (m.get(k) || m.set(k, []).get(k)).push(x.t); });
  return [...m].map(([k, ts]) => ({ k, s: stats(ts) })).filter(r => r.s.n);
}
function renderPatterns() {
  const l = shown().map(withD).filter(x => x.d.closed);
  const tbl = (title, rows) => `<div class="panel"><div class="ph"><span class="lbl">${title}</span><span class="lbl">trades, won, average</span></div><div class="pb brk">${rows.map(r => `<div class="bk"><span>${esc(r.k)}</span><span class="num mut">${r.s.n}</span><span class="t" title="${fPct(r.s.winRate)} won"><i style="width:${Math.round(r.s.winRate * 100)}%"></i></span><span class="num ${sg(r.s.avgR)}" style="text-align:right">${fR(r.s.avgR)}</span></div>`).join('') || '<span class="mut">Not enough closed trades yet.</span>'}</div></div>`;
  const lk = leaks(shown());
  $('#patSide').innerHTML =
    tbl('By setup', group(l, x => setupName(x.t.setup))) +
    tbl('By bias', group(l, x => x.d.aligned === 'with' ? 'With your bias' : x.d.aligned === 'against' ? 'Against your bias' : 'Bias unsure')) +
    tbl('By distance from the line', group(l, x => { const a = Math.abs(x.d.fromLine); return a <= 4 ? '0 to 4 pts' : a <= 8 ? '4 to 8 pts' : a <= 14 ? '8 to 14 pts' : 'Over 14 pts'; }).sort((a, b) => parseFloat(a.k) - parseFloat(b.k) || (a.k[0] === 'O' ? 1 : -1))) +
    tbl('By profit trigger', group(l, x => x.d.hitTrig == null ? null : x.d.hitTrig ? 'Reached the trigger' : 'Stopped before it')) +
    (usingEx() && l.some(x => pickOf(x.t)) ? tbl('By your blind pick', group(l, x => ({ take: 'You took it', pass: 'You passed' })[pickOf(x.t)] || null)) : '') +
    tbl('By line traded', group(l, x => x.t.line === 'top' ? 'Range high' : 'Range low')) +
    tbl('By entry hour (ET)', group(l, x => x.t.time ? x.t.time.slice(0, 2) + ':00' : null).sort((a, b) => ((+a.k.slice(0, 2) + 6) % 24) - ((+b.k.slice(0, 2) + 6) % 24))) +
    `<div class="panel"><div class="ph"><span class="lbl">Mistakes by cost</span><span class="lbl">trades, total R</span></div><div class="pb brk">${lk.map(m => `<div class="bk" style="grid-template-columns:1fr 34px 60px"><span>${esc(m.k)}</span><span class="num mut">${m.n}</span><span class="num ${sg(m.R)}" style="text-align:right">${fR(m.R)}</span></div>`).join('') || '<span class="mut">No mistakes tagged yet.</span>'}</div></div>`;
  // one atom per setup and bias; the shell is the entry's distance from the line
  const m = new Map(); l.forEach(x => { const k = x.t.setup + '|' + x.d.aligned; if (!m.has(k)) m.set(k, []); const f = Math.abs(x.d.fromLine); m.get(k).push({ ...x, sh: f <= 4 ? 0 : f <= 8 ? 1 : f <= 14 ? 2 : 3 }); });
  atoms = [...m.keys()].sort().map(k => { const items = m.get(k), c = [0, 0, 0, 0], tot = [0, 0, 0, 0]; items.forEach(s => tot[s.sh]++); items.forEach(s => { s.ph = c[s.sh]++ / tot[s.sh] * TAU + s.sh * 1.3; }); const [setup, al] = k.split('|'); return { setup, items, s: stats(items.map(x => x.t)), label: `${setupName(setup)}, ${al === 'with' ? 'with bias' : al === 'against' ? 'against bias' : 'bias unsure'}` }; });
  stars = atoms.flatMap(a => a.items);
}
let starHover = null, atoms = [], aT = 0, aLast = 0;
function drawStars() {
  const { g, w, h } = ctxOf($('#starCv')); if (!starHover && !still) aT += Math.min(.05, T - aLast); aLast = T;
  if (!stars.length) { g.fillStyle = col.mu; g.font = `15px ${DISP}`; g.textAlign = 'center'; g.fillText('Closed trades will appear here as electrons.', w / 2, h / 2); g.textAlign = 'left'; return; }
  const cols = w < 520 ? Math.min(2, atoms.length) : Math.ceil(Math.sqrt(atoms.length)), rows = Math.ceil(atoms.length / cols), cw = w / cols, ch = h / rows, A = Math.min(cw * .45, (ch - 46) * .5);
  const pos = atoms.map((a, i) => { const inRow = Math.floor(i / cols) === rows - 1 ? atoms.length - cols * (rows - 1) : cols; return [(i % cols + .5) * cw + (cols - inRow) * cw / 2, Math.floor(i / cols) * ch + (ch - 40) / 2]; });
  // bonds between atoms of the same setup
  atoms.forEach((a, i) => atoms.forEach((b, j) => { if (j <= i || a.setup !== b.setup) return; const [x0, y0] = pos[i], [x1, y1] = pos[j]; g.strokeStyle = '#1d6178'; g.globalAlpha = .7; g.setLineDash([2, 6]); g.beginPath(); g.moveTo(x0, y0); g.lineTo(x1, y1); g.stroke(); g.setLineDash([]); const t = (aT * .12 + i * .3) % 1; glow(g, x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, 7, col.ac, .7 * Math.sin(Math.PI * t)); }));
  g.globalAlpha = 1;
  const SH = [[.42, 0], [.62, .8], [.82, 1.65], [1, 2.4]], RAT = .36;
  atoms.forEach((a, i) => {
    const [cx, cy] = pos[i]; glow(g, cx, cy, A * .5, '#0d7a99', .2);
    SH.forEach(([r, rot], k) => { const used = a.items.some(s => s.sh === k); g.strokeStyle = used ? '#54cfe6' : '#1d6178'; g.globalAlpha = used ? .6 : .45; g.lineWidth = 1; g.beginPath(); g.ellipse(cx, cy, r * A, r * A * RAT, rot, 0, TAU); g.stroke(); });
    g.globalAlpha = 1; const pu = 1 + .08 * Math.sin(aT * 2 + i); glow(g, cx, cy, A * .26 * pu, '#8fe6f7', 1); for (let k = 0; k < 7; k++) { const q1 = k / 7 * TAU + aT * .5; g.fillStyle = k % 2 ? '#b9ecfa' : '#2fb4d6'; g.beginPath(); g.arc(cx + Math.cos(q1) * A * .045, cy + Math.sin(q1) * A * .045, A * .036, 0, TAU); g.fill(); }
    a.items.forEach(s => {
      const [r, rot] = SH[s.sh], q1 = s.ph + aT * (.34 - s.sh * .06) * (s.sh % 2 ? -1 : 1), x = Math.cos(q1) * r * A, y = Math.sin(q1) * r * A * RAT, c = Math.cos(rot), n = Math.sin(rot); s.x = cx + x * c - y * n; s.y = cy + x * n + y * c;
      mark(g, s.x, s.y, 2.6 + Math.sqrt(Math.min(10, Math.abs(s.d.R))) * 1.6, s.d.outcome); if (starHover === s) { g.strokeStyle = '#fff'; g.lineWidth = 1.5; g.beginPath(); g.arc(s.x, s.y, 12, 0, TAU); g.stroke(); }
    });
    g.textAlign = 'center'; g.font = `600 13px ${DISP}`; g.fillStyle = col.tx; g.fillText(a.label, cx, cy + ch / 2 - 7, cw - 10); g.font = `500 12px ${DISP}`; g.fillStyle = col.mu; g.fillText(`${fPct(a.s.winRate)} won of ${a.s.n}, average ${fR(a.s.avgR)}`, cx, cy + ch / 2 + 9, cw - 10); g.textAlign = 'left';
  });
}

/* ---------- lab ---------- */
let lab = null, labAnim = 0, labHover = null;
function renderLab() {
  const Rs = shown().map(withD).filter(x => x.d.closed), plan = $('#labBasis').value === 'plan', rs = Rs.map(x => plan ? x.d.planR : x.d.R), n = +$('#labN').value, r = rng(S.seed), SIMS = 300;
  const avgRisk = Rs.length ? Rs.reduce((s, x) => s + x.d.riskUsd, 0) / Rs.length : 300;
  const eq = [0]; rs.forEach(x => eq.push(eq[eq.length - 1] + x));
  const paths = [], finals = [], dds = []; let streak5 = 0;
  if (rs.length >= 5) for (let s = 0; s < SIMS; s++) { const p = [eq[eq.length - 1]]; let run = 0, mx = 0, peak = p[0], dd = 0;
    for (let i = 0; i < n; i++) { const x = rs[Math.floor(r() * rs.length)]; p.push(p[i] + x); run = x < -.15 ? run + 1 : 0; mx = Math.max(mx, run); peak = Math.max(peak, p[i + 1]); dd = Math.max(dd, peak - p[i + 1]); }
    paths.push(p); finals.push(p[n] - p[0]); dds.push(dd); if (mx >= 5) streak5++; }
  const pct = (a, q0) => { const b = a.slice().sort((x, y) => x - y); return b.length ? b[Math.floor(q0 * (b.length - 1))] : null; };
  const band = []; if (paths.length) for (let i = 0; i <= n; i++) { const c = paths.map(p => p[i]); band.push([pct(c, .05), pct(c, .5), pct(c, .95)]); }
  lab = { eq, paths, band, n, plan }; labAnim = labAnim || T;
  const withMfe = Rs.filter(x => x.t.mfe != null).length, changed = Rs.filter(x => Math.abs(x.d.planR - x.d.R) > .01).length;
  $('#labNote').textContent = plan ? `Re-scored as if you always moved the stop at the trigger and held winners to the target. ${withMfe} of ${Rs.length} trades have a highest open profit logged, and ${changed} of them change. The rest count as traded.` : 'Using each trade exactly as it closed.';
  const tile = (k, v, sub, cls = '') => `<div class="panel tile"><div class="lbl">${k}</div><div class="v ${cls}">${v}</div><div class="s">${sub}</div></div>`;
  $('#labTiles').innerHTML = !paths.length ? tile('Not enough data', rs.length + ' of 5', 'closed trades needed before the fan can be drawn') :
    tile(`Middle outcome, next ${n}`, fR(pct(finals, .5)), `about ${fUsd(pct(finals, .5) * avgRisk)} at $${Math.round(avgRisk)} risk`, sg(pct(finals, .5))) +
    tile('Bad run (1 in 20)', fR(pct(finals, .05)), `about ${fUsd(pct(finals, .05) * avgRisk)}`, sg(pct(finals, .05))) +
    tile('Good run (1 in 20)', fR(pct(finals, .95)), `about ${fUsd(pct(finals, .95) * avgRisk)}`, sg(pct(finals, .95))) +
    tile('Futures that end up', fPct(finals.filter(x => x > 0).length / SIMS), `out of ${SIMS} redraws`) +
    tile('5 losses in a row', fPct(streak5 / SIMS), `chance within ${n} trades`) +
    tile('Typical worst drawdown', pct(dds, .5).toFixed(1) + 'R', `1 in 20 reach ${pct(dds, .95).toFixed(1)}R`);
}
function drawLab() {
  const cv = $('#labCv'); if (!cv || !lab) return; const { g, w, h } = ctxOf(cv), { eq, paths, band, n, plan } = lab; gridBg(g, w, h, 40);
  const padL = 44, padB = 22, split = padL + (w - padL - 8) * (paths.length ? .34 : 1), rm = paths.length ? 78 : 8;
  let lo = Math.min(0, ...eq), hi = Math.max(1, ...eq); band.forEach(b => { lo = Math.min(lo, b[0]); hi = Math.max(hi, b[2]); }); const pd = (hi - lo) * .08; lo -= pd; hi += pd;
  const Y = v => 10 + (hi - v) / (hi - lo) * (h - 10 - padB), XL = i => padL + (eq.length > 1 ? i / (eq.length - 1) : 0) * (split - padL), XR = i => split + i / n * (w - rm - split);
  g.font = '500 12px "IBM Plex Mono",monospace';
  const stepR = Math.max(1, Math.ceil((hi - lo) / 6 / 5) * 5);
  for (let v = Math.ceil(lo / stepR) * stepR; v <= hi; v += stepR) { g.strokeStyle = v === 0 ? '#2b7086' : col.line; g.lineWidth = 1; g.beginPath(); g.moveTo(padL, Y(v)); g.lineTo(w - 8, Y(v)); g.stroke(); g.fillStyle = col.mu; g.textAlign = 'right'; g.fillText((v > 0 ? '+' : '') + v + 'R', padL - 6, Y(v) + 3); }
  g.textAlign = 'left'; g.fillStyle = col.mu; g.fillText(`LOGGED · ${eq.length - 1} TRADES${plan ? ' · BY PLAN' : ''}`, padL + 4, h - 6);
  const prog = still ? 1 : clamp((T - labAnim) / 1.6, 0, 1);
  if (paths.length) {
    g.fillText(`RESAMPLED · NEXT ${n}`, split + 6, h - 6);
    g.strokeStyle = col.mu; g.setLineDash([3, 4]); g.beginPath(); g.moveTo(split, 6); g.lineTo(split, h - padB); g.stroke(); g.setLineDash([]);
    const m = Math.max(1, Math.floor(prog * n)); g.lineWidth = 1; g.globalAlpha = .1; g.globalCompositeOperation = 'lighter';
    paths.forEach(p => { g.strokeStyle = p[n] >= p[0] ? col.win : col.loss; g.beginPath(); g.moveTo(XR(0), Y(p[0])); for (let i = 1; i <= m; i++) g.lineTo(XR(i), Y(p[i])); g.stroke(); });
    g.globalAlpha = 1; g.globalCompositeOperation = 'source-over';
    [[0, col.loss], [2, col.win], [1, col.tx]].forEach(([k, c]) => { g.strokeStyle = c; g.lineWidth = k === 1 ? 2 : 1.2; g.setLineDash(k === 1 ? [] : [5, 4]); g.beginPath(); for (let i = 0; i <= m; i++) i ? g.lineTo(XR(i), Y(band[i][k])) : g.moveTo(XR(0), Y(band[0][k])); g.stroke(); });
    g.setLineDash([]);
    if (prog === 1) {                                         // where the 300 futures finish
      const bins = 34, ct = Array(bins).fill(0); paths.forEach(p => { const i = Math.floor((p[n] - lo) / (hi - lo) * bins); if (i >= 0 && i < bins) ct[i]++; }); const mx = Math.max(...ct), bh = (h - 10 - padB) / bins;
      ct.forEach((c, i) => { const v = lo + (i + .5) / bins * (hi - lo); g.fillStyle = v >= eq[eq.length - 1] ? col.win : col.loss; g.globalAlpha = .75; g.fillRect(w - rm + 8, Y(v) - bh / 2 + 1, c / mx * (rm - 14), bh - 2); }); g.globalAlpha = 1;
    }
    if (prog === 1) { g.textAlign = 'right'; [[2, col.win, '1 IN 20 GOOD'], [1, col.tx, 'MIDDLE'], [0, col.loss, '1 IN 20 BAD']].forEach(([k, c, s]) => { g.fillStyle = c; g.lineWidth = 4; g.strokeStyle = 'rgba(1,6,10,.85)'; g.strokeText(s, w - rm - 6, Y(band[n][k]) - 6); g.fillText(s, w - rm - 6, Y(band[n][k]) - 5); }); g.textAlign = 'left'; }
  }
  g.strokeStyle = col.ac; g.beginPath(); eq.forEach((v, i) => i ? g.lineTo(XL(i), Y(v)) : g.moveTo(XL(0), Y(v))); g.globalAlpha = .22; g.lineWidth = 8; g.stroke(); g.globalAlpha = 1; g.lineWidth = 2; g.stroke(); glow(g, XL(eq.length - 1), Y(eq[eq.length - 1]), 26, '#b9ecfa', 1);
  const gr = g.createLinearGradient(0, 0, 0, h); gr.addColorStop(0, 'rgba(47,208,240,.16)'); gr.addColorStop(1, 'rgba(47,208,240,0)'); g.lineTo(XL(eq.length - 1), Y(lo)); g.lineTo(XL(0), Y(lo)); g.fillStyle = gr; g.fill();
  g.fillStyle = col.ac; g.beginPath(); g.arc(XL(eq.length - 1), Y(eq[eq.length - 1]), 4, 0, 7); g.fill();
  if (labHover != null) {
    const x = clamp(labHover, padL, w - rm); g.strokeStyle = '#6fc9de'; g.beginPath(); g.moveTo(x, 6); g.lineTo(x, h - padB); g.stroke();
    let txt;
    if (x <= split || !paths.length) { const i = clamp(Math.round((x - padL) / Math.max(1, split - padL) * (eq.length - 1)), 0, eq.length - 1); txt = `Trade ${i} · equity ${fR(eq[i])}`; }
    else { const i = clamp(Math.round((x - split) / (w - rm - split) * n), 0, n), b = band[i]; txt = `${i} trades ahead · bad ${fR(b[0])} · middle ${fR(b[1])} · good ${fR(b[2])}`; }
    if ($('#labRead').textContent !== txt) $('#labRead').textContent = txt;
  }
}

/* ---------- dialogs: trade form, cases, import and export ---------- */
const F = id => $('#f-' + id);
function openTrade(t) {
  S.editing = t ? t.id : null; $('#tradeDlgTitle').textContent = t ? 'Edit trade' : 'Log a trade';
  F('setup').innerHTML = setups().map(s => `<option value="${esc(s.id)}">${esc(s.name)}</option>`).join('');
  $('#mistQuick').innerHTML = MISTAKES.map(m => `<button type="button" data-mist="${esc(m)}">${esc(m)}</button>`).join('');
  const n = etNow(), today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
  const v = t || { date: today, time: String(n.h).padStart(2, '0') + ':' + String(n.m).padStart(2, '0'), setup: 'breakout', bias: 'unsure', line: 'top', dir: 'long', rangeHigh: '', rangeLow: '', entry: '', stop: '', target: '', exit: '', mfe: '', contracts: 1, entryQ: 3, mistakes: [], notes: '', lesson: '' };
  F('date').value = v.date; F('time').value = v.time; F('setup').value = v.setup; F('bias').value = v.bias; F('line').value = v.line; F('dir').value = v.dir;
  F('hi').value = v.rangeHigh; F('lo').value = v.rangeLow; F('entry').value = v.entry; F('stop').value = v.stop; F('target').value = v.target; F('exit').value = v.exit ?? ''; F('mfe').value = v.mfe ?? '';
  F('qty').value = v.contracts; F('q').value = v.entryQ; F('mist').value = v.mistakes.join(', '); F('notes').value = v.notes; F('lesson').value = v.lesson;
  formCalc(); $('#tradeDlg').showModal();
}
function readForm() {
  return normTrade({ id: S.editing || newId('t'), date: F('date').value, time: F('time').value, setup: F('setup').value, bias: F('bias').value, line: F('line').value, dir: F('dir').value,
    rangeHigh: F('hi').value, rangeLow: F('lo').value, entry: F('entry').value, stop: F('stop').value, target: F('target').value, exit: F('exit').value, mfe: F('mfe').value, contracts: F('qty').value, entryQ: F('q').value,
    mistakes: F('mist').value.split(',').map(s => s.trim()).filter(Boolean), notes: F('notes').value, lesson: F('lesson').value });
}
function formCalc() {
  const t = readForm(); if (!t.entry || !t.stop) { $('#fCalc').textContent = 'Fill in entry and stop to see the risk.'; return; }
  const d = derive(t); const bd = RULES.bands[t.contracts]; $('#fCalc').textContent = `${bd && (d.riskUsd < bd[0] || d.riskUsd > bd[1]) ? `Outside your $${bd[0]} to $${bd[1]} stop · ` : ''}Risk ${d.riskPts.toFixed(2)} pts · $${Math.round(d.riskUsd)}${t.target ? ' · planned 1:' + d.rr.toFixed(1) : ''}${d.level ? ' · ' + Math.abs(d.fromLine).toFixed(2) + ' pts from the line' : ''}`;
}
function autoDir() { const s = F('setup').value, top = F('line').value === 'top'; if (s === 'breakout') F('dir').value = top ? 'long' : 'short'; else if (s === 'consolidation') F('dir').value = top ? 'short' : 'long'; }
$('#tradeForm').addEventListener('submit', e => {
  e.preventDefault(); const t = readForm();
  if (t.entry === t.stop) { $('#fCalc').textContent = 'Entry and stop can\'t be the same price.'; return; }
  if (t.rangeHigh <= t.rangeLow) { $('#fCalc').textContent = 'Range high must be above range low.'; return; }
  S.src = 'mine'; put('trades', t); S.sel = t.id; e.target.reset(); $('#tradeDlg').close(); go('review');
});
$('#tradeForm').addEventListener('input', e => { if (e.target.id === 'f-setup' || e.target.id === 'f-line') autoDir(); formCalc(); });
$('#caseForm').addEventListener('submit', e => {
  e.preventDefault(); const c = normCase({ id: newId('c'), name: $('#c-name').value.trim(), desc: $('#c-desc').value.trim(), rules: $('#c-rules').value.split('\n').map(s => s.trim()).filter(Boolean) });
  put('cases', c); S.part = c.id; e.target.reset(); $('#caseDlg').close(); go('playbook');
});
function openIO(mode) {
  const ex = mode === 'export'; $('#ioTitle').textContent = ex ? 'Export trades' : 'Import trades';
  $('#ioLbl').textContent = ex ? 'Your trades and cases as JSON' : 'Paste JSON exported from this journal';
  $('#io-text').value = ex ? JSON.stringify({ trades: real(), cases: S.cases }, null, 1) : ''; $('#io-text').readOnly = ex;
  $('#ioCopy').hidden = !ex; $('#ioGo').hidden = ex; $('#ioMsg').textContent = ex ? `${real().length} trades` : 'Trades with an id already in the journal are replaced.';
  $('#ioDlg').showModal();
}
function doImport() {
  let data; try { data = JSON.parse($('#io-text').value); } catch (e) { $('#ioMsg').textContent = 'That isn\'t valid JSON. Paste the full export text.'; return; }
  const ts = (Array.isArray(data) ? data : data.trades || []).map(t => normTrade({ ...t, id: t.id || newId('t') })).filter(valid);
  const cs = (data.cases || []).map(c => normCase({ ...c, id: c.id || newId('c') }));
  if (!ts.length && !cs.length) { $('#ioMsg').textContent = 'No trades found. Each trade needs a date, entry and stop.'; return; }
  cs.forEach(c => put('cases', c)); S.src = 'mine'; ts.forEach(t => put('trades', t)); $('#ioDlg').close(); go('journal');
}

/* ---------- events ---------- */
let delArmed = false;
document.addEventListener('click', e => {
  const el = e.target.closest('[data-go],[data-act],[data-open],[data-part],[data-close],[data-mist],[data-delcase],[data-step]'); if (!el) return;
  if (el.dataset.close != null) return el.closest('dialog').close();
  if (el.dataset.go) return go(el.dataset.go);
  if (el.dataset.open) { S.sel = el.dataset.open; return go('review'); }
  if (el.dataset.part) { S.part = el.dataset.part; return renderPlaybook(); }
  if (el.dataset.delcase) { del('cases', el.dataset.delcase); S.part = 'range'; return; }
  if (el.dataset.step) {
    const k = el.dataset.step; $$('.step').forEach(b => b.classList.toggle('held', b === el && k !== 'play'));
    if (k === 'play') { hold = null; diagStart = T; } else { const P = PATHS[S.part === 'lock' ? 'breakout' : S.part]; hold = P ? (P.marks[+k] + 1 - 44) / (P.bars.length - 44) : S.part === 'range' ? (+k + 1.98) / 4.99 : (+k + .5) / 2.99; }
    return;
  }
  if (el.dataset.mist) { const f = F('mist'), cur = f.value.split(',').map(s => s.trim()).filter(Boolean); if (!cur.includes(el.dataset.mist)) cur.push(el.dataset.mist); f.value = cur.join(', '); return; }
  const a = el.dataset.act, l = shown(), i = l.findIndex(t => t.id === S.sel), t = selTrade();
  if (a === 'add') openTrade(null);
  else if (a === 'case') $('#caseDlg').showModal();
  else if (a === 'export' || a === 'import') openIO(a);
  else if (a === 'doImport') doImport();
  else if (a === 'copy') navigator.clipboard.writeText($('#io-text').value).then(() => $('#ioMsg').textContent = 'Copied.', () => { $('#io-text').select(); $('#ioMsg').textContent = 'Copy was blocked. The text is selected, so press Ctrl or Cmd + C.'; });
  else if (a === 'prev' && i > 0) { S.sel = l[i - 1].id; renderReview(); }
  else if (a === 'next' && i >= 0 && i < l.length - 1) { S.sel = l[i + 1].id; renderReview(); }
  else if (a === 'edit' && t) { if (t.bt) $('#revSub').textContent = 'Backtest trades can\'t be edited. Use the menu at the top to switch to your own trades.'; else openTrade(t); }
  else if (a === 'del' && t) { if (t.bt) { $('#revSub').textContent = 'Backtest trades can\'t be deleted. Use the menu at the top to switch to your own trades.'; return; } if (!delArmed) { delArmed = true; el.textContent = 'Press again to delete'; } else { S.sel = null; del('trades', t.id); } }
  else if (a === 'rr') { const en = +F('entry').value, st = +F('stop').value; if (en && st) { F('target').value = q(en + (en - st) * +el.dataset.rr); formCalc(); } }
  else if (a === 'reshuffle') { S.seed++; labAnim = 0; renderLab(); }
});
document.addEventListener('change', e => {
  if (e.target.id === 'srcSel') { S.src = e.target.value; S.sel = null; labAnim = 0; refresh(true); }
  if (e.target.id === 'fSetup' || e.target.id === 'fOut') renderJournal();
  if (e.target.id === 'labN' || e.target.id === 'labBasis') { labAnim = 0; renderLab(); }
  if (e.target.id === 'rev-lesson') { const t = selTrade(); if (t && !t.bt) put('trades', { ...t, lesson: e.target.value }); }
});
document.addEventListener('input', e => { if (e.target.id === 'calc-pts' || e.target.id === 'calc-qty') calc(); });
document.addEventListener('focusout', () => { if (S.dirty) setTimeout(() => refresh(), 0); });
const focusFlow = e => { const c = e.target.closest && e.target.closest('#flowL .fcard'), id = c ? c.dataset.setup : null; if (id !== S.focus) { S.focus = id; drawFlowRight(); } };
$('#flowL').addEventListener('pointerover', focusFlow); $('#flowL').addEventListener('focusin', focusFlow);
$('#flowL').addEventListener('pointerleave', () => { S.focus = null; drawFlowRight(); }); $('#flowL').addEventListener('focusout', () => { S.focus = null; drawFlowRight(); });
const core = $('#coreCv'), read = $('#dialRead'); let moved = 0;
function pickBar(e) {
  if (!geo || !dial || !dial.length) return null; const b = core.getBoundingClientRect(), x = e.clientX - b.left - geo.cx, y = e.clientY - b.top - geo.cy, r = Math.hypot(x, y) / geo.R; if (r < .5 || r > .87) return null;
  const a = ((Math.atan2(y, x) + Math.PI / 2) % TAU + TAU) % TAU; return dial[Math.min(dial.length - 1, Math.floor(a / TAU * dial.length))];
}
core.addEventListener('pointerdown', e => { drag = { x: e.clientX, y: e.clientY }; moved = 0; core.setPointerCapture(e.pointerId); });
core.addEventListener('pointermove', e => {
  if (drag) { moved += Math.abs(e.clientX - drag.x) + Math.abs(e.clientY - drag.y); yaw += (e.clientX - drag.x) * .008; pitch = clamp(pitch + (e.clientY - drag.y) * .006, -1.2, 1.2); drag = { x: e.clientX, y: e.clientY }; return; }
  dialHover = pickBar(e); core.style.cursor = dialHover ? 'pointer' : 'grab'; read.classList.toggle('on', !!dialHover);
  if (dialHover) read.textContent = `${dShort(dialHover.t.date)}  ${setupName(dialHover.t.setup)}, ${dialHover.t.dir}  ${fR(dialHover.d.R)}`;
});
core.addEventListener('pointerup', e => { drag = null; if (moved < 5) { const x = pickBar(e); if (x) { dialHover = null; read.classList.remove('on'); S.sel = x.t.id; go('review'); } } });
core.addEventListener('pointercancel', () => { drag = null; });
core.addEventListener('pointerleave', () => { dialHover = null; read.classList.remove('on'); });
const starCv = $('#starCv'), tip = $('#starTip');
starCv.addEventListener('pointermove', e => {
  const b = starCv.getBoundingClientRect(), x = e.clientX - b.left, y = e.clientY - b.top; let best = null, bd = 18;
  stars.forEach(s => { const dd = Math.hypot(s.x - x, s.y - y); if (dd < bd) { bd = dd; best = s; } });
  starHover = best; tip.hidden = !best;
  if (best) { tip.innerHTML = `${esc(best.t.date)} · ${esc(setupName(best.t.setup))}<br><span style="color:${col[best.d.outcome]}">${fR(best.d.R)}</span> · ${Math.abs(best.d.fromLine).toFixed(1)} pts from line${best.t.mistakes.length ? '<br>' + esc(best.t.mistakes.join(', ')) : ''}`; tip.style.left = clamp(x + 14, 0, b.width - 210) + 'px'; tip.style.top = clamp(y + 14, 0, b.height - 60) + 'px'; }
});
starCv.addEventListener('pointerleave', () => { starHover = null; tip.hidden = true; });
starCv.addEventListener('click', () => { if (starHover) { S.sel = starHover.t.id; go('review'); } });
const labCv = $('#labCv');
labCv.addEventListener('pointermove', e => { labHover = e.clientX - labCv.getBoundingClientRect().left; });
labCv.addEventListener('pointerleave', () => { labHover = null; $('#labRead').textContent = 'Hover the chart'; });

/* ---------- loop ---------- */
function frame(ts) {
  T = still ? 0 : ts / 1000;
  try { ({ overview: drawCore, playbook: drawDiagram, review: drawReview, patterns: drawStars, lab: drawLab, backtest: drawBacktest }[view] || (() => { }))(); } catch (e) { console.error(e); }
  requestAnimationFrame(frame);
}
boot(); tickClock(); setInterval(tickClock, 1000);
show(location.hash.slice(1) || 'overview');
requestAnimationFrame(frame);
