/* ---------- backtest results exported by the Python package ---------- */
const BT = { ready: false, err: '', mode: 'blind', h4: new Map(), blind: [], tf: '5m', sel: 0, zoom: true, nights: new Map(), trades: [], caps: [], cross: null };
const BTM = {
  all: ['Take every setup', 'Enter every setup at the confirmation close with a 20 pt stop, up to 7 a night. This is the version behind the Overview, Journal and Patterns tabs.'],
  limit: ['Wait for a good price', 'After the confirmation candle, wait up to 30 minutes for a price where a 20 pt stop sits past the wick. If it never comes, no trade.'],
  fixed: ['Enter at the close, 20 pt stop', 'Enter as soon as the confirmation candle closes, with a 20 pt stop even when the wick is further away.'],
  fits: ['Strict: skip if it doesn\'t fit', 'Enter at the confirmation close, but only if a 20 pt stop or less already sits past the wick.'],
};
Promise.all(['bt-nights.json', 'bt-trades.json', 'bt-caps.json', 'bt-blind.json', 'bt-h4.json'].map(f => fetch(f).then(r => { if (!r.ok) throw 0; return r.json(); }))).then(([n, t, c, bl, h4]) => {
  BT.blind = bl; h4.forEach(x => BT.h4.set(x.date, x));
  n.forEach(x => BT.nights.set(x.date, x)); BT.trades = t; BT.caps = c; BT.ready = true;
  for (const k of ['all', 'limit']) btJ[k] = t.filter(x => x.mode === k).sort((p, r) => p.t - r.t).map(x => { const N = BT.nights.get(x.date), line = (x.kind === 'breakout') === (x.dir > 0) ? 'top' : 'bottom'; return { id: x.id, bt: x, date: x.date, time: etT(x.t), setup: x.kind, bias: x.bias > 0 ? 'bull' : x.bias < 0 ? 'bear' : 'unsure', line, dir: x.dir > 0 ? 'long' : 'short', rangeHigh: N.hi, rangeLow: N.lo, entry: x.entry, stop: x.entry - x.dir * x.risk, target: x.target, exit: x.exit, mfe: x.mfe, contracts: 1, entryQ: 3, fee: 4.5, mistakes: [], notes: '', lesson: '' }; });
  refresh(true);
}).catch(() => { BT.err = 'The backtest results could not be loaded. Refresh the page to try again.'; refresh(true); });
const btList = () => BT.trades.filter(t => t.mode === BT.mode);
const etF = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit', hour12: false }), etT = s => etF.format(new Date(s * 1000)).replace(/^24/, '00');
function renderBacktest() {
  const box = $('#btBody'); if (!BT.ready) { box.innerHTML = `<div class="panel empty">${BT.err || 'Loading the backtest.'}</div>`; return; }
  const tabs = `<div class="bar" role="group" aria-label="Backtest view"><button class="step${BT.mode === 'blind' ? ' held' : ''}" data-btmode="blind">Blind test</button>${Object.entries(BTM).map(([k, v]) => `<button class="step${k === BT.mode ? ' held' : ''}" data-btmode="${k}">${v[0]}</button>`).join('')}</div>`;
  if (BT.mode === 'blind') return renderBlind(box, tabs);
  const l = btList(), n = l.length, sum = f => l.reduce((a, x) => a + f(x), 0), win = l.filter(x => x.usd > 0).length; BT.sel = clamp(BT.sel, 0, n - 1);
  let eq = 0, pk = 0, dd = 0, st = 0, ms = 0; l.forEach(x => { eq += x.usd; pk = Math.max(pk, eq); dd = Math.max(dd, pk - eq); st = x.usd < 0 ? st + 1 : 0; ms = Math.max(ms, st); });
  const cnt = w => l.filter(x => x.why === w).length, tile = (k, v, s, c = '') => `<div class="panel tile"><div class="lbl">${k}</div><div class="v ${c}">${v}</div><div class="s">${s}</div></div>`;
  const grp = (nm, f) => { const a = l.filter(f), r = a.reduce((s, x) => s + x.usd, 0); return a.length ? `<div class="bk"><span>${nm}</span><span class="num mut">${a.length}</span><span class="t"><i style="width:${Math.round(a.filter(x => x.usd > 0).length / a.length * 100)}%"></i></span><span class="num ${sg(r)}" style="text-align:right">${fUsd(r)}</span></div>` : ''; };
  const top3 = sum(x => x.usd) - l.map(x => x.usd).sort((a, b) => b - a).slice(0, 3).reduce((a, b) => a + b, 0), jd = l.filter(x => S.verdicts.some(v => v.id === x.id)).length, yes = l.filter(x => S.verdicts.some(v => v.id === x.id && v.v === 'yes'));
  box.innerHTML = `${tabs}
   <p class="mut" style="margin:0;max-width:85ch">${BTM[BT.mode][1]} 1 mini, 1:6 target, stop to +$100 at +$500, ${BT.mode === 'all' ? '' : 'up to 3 trades a night, '}fees and slippage included.</p>
   <div class="tiles">${tile('Trades', n, `over ${BT.nights.size} nights`) + tile('Won', fPct(win / n), `${cnt('target')} hit target, ${cnt('lock')} locked +$100`) + tile('Net', fUsd(eq), '1 mini', sg(eq)) + tile('Net without its best 3', fUsd(top3), 'how much rests on a few trades', sg(top3)) + tile('Worst drawdown', '$' + Math.round(dd).toLocaleString('en-US'), 'peak to low, closed trades') + tile('Losses in a row', ms, 'longest streak')}</div>
   <div class="panel" id="btPanel"><div class="ph"><span class="lbl" id="btTitle"></span><div class="bar"><button class="btn" data-act="btprev">Previous</button><button class="btn" data-act="btnext">Next</button><button class="btn" data-act="btzoom" id="btZoom"></button></div></div><canvas id="btCv"></canvas>
     <div class="leg" style="align-items:center"><span id="btInfo" style="flex:1;min-width:220px"></span></div></div>
   <div class="grid2"><div class="panel"><div class="ph"><span class="lbl">Breakdown</span><span class="lbl">trades, won, net</span></div><div class="pb brk">
      ${grp('Consolidation', x => x.kind === 'consolidation') + grp('Breakout', x => x.kind === 'breakout') + grp('With the 4H trend', x => x.bias === x.dir) + grp('Against the 4H trend', x => x.bias && x.bias !== x.dir) + grp('4H trend unclear', x => !x.bias) + grp('Longs', x => x.dir > 0) + grp('Shorts', x => x.dir < 0)}</div></div>
     <div class="panel"><div class="ph"><span class="lbl">Trades allowed per night</span><span class="lbl">trades, won, net</span></div><div class="pb brk">${BT.caps.filter(c => c.mode === (BT.mode === 'all' ? 'fixed' : BT.mode)).map(c => `<div class="bk"><span>Up to ${c.max}</span><span class="num mut">${c.n}</span><span class="t"><i style="width:${c.win}%"></i></span><span class="num ${sg(c.usd)}" style="text-align:right">${fUsd(c.usd)}</span></div>`).join('')}</div></div>
     <div class="panel"><div class="ph"><span class="lbl">Your marks, result visible</span><span class="lbl">${jd} of ${n} marked</span></div><div class="pb">${jd ? `<div class="kv"><div><span class="lbl">You'd take</span><b>${yes.length}</b></div><div><span class="lbl">Those won</span><b>${yes.length ? fPct(yes.filter(x => x.usd > 0).length / yes.length) : '–'}</b></div><div><span class="lbl">Those made</span><b class="${sg(yes.reduce((a, x) => a + x.usd, 0))}">${fUsd(yes.reduce((a, x) => a + x.usd, 0))}</b></div></div>` : '<span class="mut">No marks on this version.</span>'}<p class="mut" style="margin:12px 0 0">These were marked with the outcome on screen, so they can't show whether your read works. The blind test can.</p></div></div></div>
   <div class="panel tw" style="max-height:460px;overflow:auto"><table><thead><tr><th>Night</th><th>Entry (ET)</th><th>Setup</th><th>Side</th><th class="r">Entry</th><th class="r">Exit</th><th>How it ended</th><th class="r">Best open</th><th class="r">Result</th><th>You</th></tr></thead><tbody>${l.map((x, i) => `<tr data-bt="${i}"><td class="num">${x.date}</td><td class="num">${etT(x.t)}</td><td>${x.kind === 'breakout' ? 'Breakout' : 'Consolidation'}</td><td>${x.dir > 0 ? 'Long' : 'Short'}</td><td class="r num">${px(x.entry)}</td><td class="r num">${px(x.exit)}</td><td>${{ stop: 'Stopped out', lock: 'Locked profit', target: 'Hit target', time: 'Closed on time' }[x.why]}</td><td class="r num">$${x.mfe}</td><td class="r num ${sg(x.usd)}">${fUsd(x.usd)}</td><td data-vc="${esc(x.id)}"></td></tr>`).join('')}</tbody></table></div>`;
  btPick(BT.sel);
}
function btPick(i) {
  const l = btList(); BT.sel = clamp(i, 0, l.length - 1); const x = l[BT.sel]; if (!x) return;
  $('#btTitle').textContent = `${x.date}, trade ${BT.sel + 1} of ${l.length}`; $('#btZoom').textContent = BT.zoom ? 'Show the whole night' : 'Zoom to the trade';
  $('#btInfo').textContent = `${x.kind === 'breakout' ? 'Breakout' : 'Consolidation'} ${x.dir > 0 ? 'long' : 'short'} at ${etT(x.t)} ET, ${fUsd(x.usd)} (${fR(x.R)})`;
  $$('[data-bt]').forEach(r => r.style.background = +r.dataset.bt === BT.sel ? '#12171a' : ''); $$('[data-vc]').forEach(c => { const q1 = S.verdicts.find(z => z.id === c.dataset.vc); c.textContent = q1 ? q1.v === 'yes' ? 'Yes' : 'No' : ''; });
}
function renderBlind(box, tabs) {
  const ans = new Map(S.blind.map(x => [x.id, x.v])), done = BT.blind.filter(x => ans.has(x.id)).length, n = BT.blind.length, cur = BT.blind.find(x => !ans.has(x.id));
  BT.cur = cur || null;
  if (cur) {
    box.innerHTML = `${tabs}<p class="mut" style="margin:0;max-width:85ch">The chart stops at the moment of entry. Decide as you would live. Dates and prices are hidden, and results show only after all ${n}, so later answers stay honest.</p>
     <div class="panel"><div class="ph"><span class="lbl">Setup ${done + 1} of ${n}</span><div class="bar"><button class="step${BT.tf === '5m' ? ' held' : ''}" data-tf="5m">5m tonight</button><button class="step${BT.tf === '4h' ? ' held' : ''}" data-tf="4h">4H before Asia</button></div></div><canvas id="btCv"></canvas>
     <div class="leg" style="align-items:center"><span style="flex:1;min-width:220px;font-size:14px;color:var(--tx)">${cur.kind === 'breakout' ? 'Breakout' : 'Consolidation'} ${cur.dir > 0 ? 'long' : 'short'} at ${etT(cur.t)} ET, 20 pt stop, 1 mini</span><button class="btn" data-blind="pass">Pass</button><button class="btn pri" data-blind="take">Take it</button></div></div>
     <div style="height:6px;background:var(--line)"><div style="height:100%;width:${done / n * 100}%;background:var(--ac)"></div></div>`; return;
  }
  const st1 = v => { const a = BT.blind.filter(x => ans.get(x.id) === v), r = a.reduce((s, x) => s + x.usd, 0); return { n: a.length, w: a.filter(x => x.usd > 0).length, r, avg: a.length ? r / a.length : 0 }; }, T1 = st1('take'), P1 = st1('pass'), all = BT.blind;
  let beat = 0; const r = rng(99), M = 4000; for (let s = 0; s < M; s++) { const p = all.map(x => x.usd); let q1 = 0; for (let i = 0; i < T1.n; i++) { const k = i + Math.floor(r() * (p.length - i)); [p[i], p[k]] = [p[k], p[i]]; q1 += p[i]; } if (q1 >= T1.r) beat++; }
  const tile = (k, v, s, c = '') => `<div class="panel tile"><div class="lbl">${k}</div><div class="v ${c}">${v}</div><div class="s">${s}</div></div>`, luck = beat / M;
  box.innerHTML = `${tabs}<div class="note"><b>${!T1.n || !P1.n ? 'You gave every setup the same answer, so there is nothing to compare.' : luck < .05 ? 'Your picks beat chance.' : luck < .2 ? 'Your picks did a little better than chance, but not clearly.' : 'Your picks did not clearly beat chance.'}</b> <span class="mut">Picking ${T1.n} of these setups at random would do as well ${Math.round(luck * 100)} times in 100.</span></div>
   <div class="tiles">${tile('You took', T1.n, `${T1.n ? fPct(T1.w / T1.n) : '–'} won`) + tile('Average when taken', fUsd(T1.avg), `${fUsd(T1.r)} in total`, sg(T1.avg)) + tile('You passed', P1.n, `${P1.n ? fPct(P1.w / P1.n) : '–'} would have won`) + tile('Average when passed', fUsd(P1.avg), `${fUsd(P1.r)} in total`, sg(P1.avg))}</div>`;
}
function drawBlind() {
  const cv = $('#btCv'), x = BT.cur; if (!cv || !x) return; const { g, w, h } = ctxOf(cv), N = BT.nights.get(x.date), pw = w - AX, ph = h - TM, base = N.lo, H4 = BT.h4.get(x.date), is4 = BT.tf === '4h';
  let bars, tm; if (is4) { bars = H4.b; tm = i => p2(HST[H4.q[i]]) + ':00 ET'; } else { const k = N.t0.findIndex(s => s >= x.t), z = k < 0 ? N.b.length : k, a = Math.max(0, z - Math.floor(pw * .84 / 5)); bars = N.b.slice(a, z); BT.a0 = a; tm = i => etT(N.t0[a + i]) + ' ET'; }
  bars = bars.map(b => b.map(v => v - base)); const e = x.entry - base, s = e - x.risk * x.dir, top = N.hi - base;
  let hi = Math.max(top, ...bars.map(b => b[1]), is4 ? 0 : Math.max(e, s)), lo = Math.min(0, ...bars.map(b => b[2]), is4 ? 0 : Math.min(e, s)); const pd = (hi - lo) * .07; hi += pd; lo -= pd;
  const Y = v => 34 + (hi - v) / (hi - lo) * (ph - 46), V = y => hi - (y - 34) / (ph - 46) * (hi - lo), slot = is4 ? Math.min(pw * .8 / bars.length, 56) : pw * .84 / Math.max(bars.length, 60), X = i => 5 + (i + .5) * slot, sp = hi - lo, step = [10, 20, 25, 50, 100, 200, 250, 500].find(q1 => sp / q1 < 11) || 1000;
  axes(g, w, h, lo, hi, step, Y);
  g.font = F12; g.fillStyle = col.mu; g.textAlign = 'center'; bars.forEach((b, i) => { const q1 = tm(i).slice(0, 5); if (is4 ? slot > 26 : q1.endsWith(':00') && slot * 12 > 44) { const c = X(i); if (c > 20 && c < pw - 20) g.fillText(q1.slice(0, is4 ? 2 : 5), c, h - 7); } }); g.textAlign = 'left';
  g.save(); g.beginPath(); g.rect(0, 0, pw, ph); g.clip(); const ox = is4 ? X(bars.length - 1) - slot / 2 : X(36 - BT.a0 - .5);
  if (is4) { g.fillStyle = 'rgba(185,236,250,.1)'; g.fillRect(ox, 0, slot, ph); } else if (ox > 0) { g.fillStyle = 'rgba(255,255,255,.045)'; g.fillRect(X(-BT.a0 - .5), Y(top), ox - X(-BT.a0 - .5), Y(0) - Y(top)); vline(g, ox, h, 'Asia open'); }
  [[top, 'Range high'], [0, 'Range low']].forEach(([v, q1]) => { g.strokeStyle = '#b9ecfa'; g.lineWidth = 1.5; g.beginPath(); g.moveTo(Math.max(0, ox), Y(v)); g.lineTo(pw, Y(v)); g.stroke(); g.font = F12; g.fillStyle = '#b9ecfa'; g.textAlign = 'right'; g.fillText(q1, pw - 8, v ? Y(v) - 7 : Y(v) + 16); g.textAlign = 'left'; });
  bars.forEach((b, i) => bar(g, X(i), b, Y, slot * .72));
  const tags = is4 ? [] : [{ v: e, c: '#ffffff', s: 'Entry', y: Y(e) }, { v: s, c: col.loss, s: 'Stop', y: Y(s) }].sort((p, q1) => p.y - q1.y);
  if (!is4) { const ex = X(bars.length - .5); g.fillStyle = 'rgba(127,134,255,.22)'; g.fillRect(ex, Math.min(Y(e), Y(s)), pw - ex, Math.abs(Y(e) - Y(s))); tags.forEach(q1 => { g.strokeStyle = q1.c; g.lineWidth = 1; g.beginPath(); g.moveTo(ex, Math.round(Y(q1.v)) + .5); g.lineTo(pw, Math.round(Y(q1.v)) + .5); g.stroke(); }); if (tags[1].y - tags[0].y < 19) tags[1].y = tags[0].y + 19; }
  g.restore(); axText(g, w, tags.map(q1 => q1.y)); tags.forEach(q1 => { tag(g, w, q1.y, q1.v, q1.c, '#00131a'); });
  const keep = cross; cross = BT.cross; crosshair(g, w, h, V, X, i => bars[i], bars.length, slot, tm, is4 ? 'NQ 4H' : 'NQ 5m'); cross = keep;
}
function drawBacktest(cv0, x0) {
  if (!x0 && BT.mode === 'blind') return drawBlind();
  const cv = x0 ? cv0 : $('#btCv'), x = x0 || btList()[BT.sel], zoom = x0 ? true : BT.zoom; if (!cv || !x) return; const { g, w, h } = ctxOf(cv), N = BT.nights.get(x.date), pw = w - AX, ph = h - TM, ts = N.t0;
  const ei = Math.max(0, ts.findIndex(s => s >= x.t) < 0 ? ts.length - 1 : ts.findIndex(s => s >= x.t)), xi = Math.max(ei, ts.indexOf(x.xt));
  let a = 0, z = ts.length; if (zoom) { a = Math.max(0, ei - 26); z = Math.min(ts.length, Math.max(xi + 8, ei + 14)); } const mx = Math.floor(pw / 5); if (z - a > mx) { a = Math.max(a, Math.min(ei - 8, z - mx)); z = Math.min(z, a + mx); }
  const vis = N.b.slice(a, z), risk = x.risk * x.dir; let hi = Math.max(...vis.map(b => b[1]), x.entry - risk, x.entry), lo = Math.min(...vis.map(b => b[2]), x.entry - risk, x.entry); if (!zoom) { hi = Math.max(hi, N.hi); lo = Math.min(lo, N.lo); } else { [N.hi, N.lo].forEach(v => { if (v > lo - 60 && v < hi + 60) { hi = Math.max(hi, v); lo = Math.min(lo, v); } }); } const pd = (hi - lo) * .07; hi += pd; lo -= pd;
  const Y = v => 34 + (hi - v) / (hi - lo) * (ph - 46), V = y => hi - (y - 34) / (ph - 46) * (hi - lo), slot = (pw - 10) / (z - a), X = i => 5 + (i + .5) * slot, sp = hi - lo, step = [10, 20, 25, 50, 100, 200].find(s => sp / s < 11) || 250, tm = i => etT(ts[a + i]) + ' ET', ry = v => Math.round(Y(v)) + .5;
  axes(g, w, h, lo, hi, step, Y);
  for (let i = 0; i < vis.length; i++) { const s = etT(ts[a + i]); if (s.slice(3) !== '00' && !(slot > 16 && s.slice(3) === '30')) continue; const q1 = X(i); if (q1 < 22 || q1 > pw - 22) continue; g.strokeStyle = '#14191b'; g.lineWidth = 1; g.beginPath(); g.moveTo(Math.round(q1) + .5, 0); g.lineTo(Math.round(q1) + .5, ph); g.stroke(); g.fillStyle = col.mu; g.textAlign = 'center'; if (slot * (s.slice(3) === '00' ? 12 : 6) > 44) g.fillText(s, q1, h - 7); g.textAlign = 'left'; }
  g.save(); g.beginPath(); g.rect(0, 0, pw, ph); g.clip();
  const rx = X(36 - a - .5); if (rx > 0) { g.fillStyle = 'rgba(255,255,255,.045)'; g.fillRect(X(-a - .5), Y(N.hi), rx - X(-a - .5), Y(N.lo) - Y(N.hi)); vline(g, rx, h, 'Asia open'); }
  [[N.hi, 'Range high'], [N.lo, 'Range low']].forEach(([v, s]) => { g.globalAlpha = .16; g.strokeStyle = '#b9ecfa'; g.lineWidth = 6; g.beginPath(); g.moveTo(Math.max(0, rx), Y(v)); g.lineTo(pw, Y(v)); g.stroke(); g.globalAlpha = 1; g.lineWidth = 1.5; g.beginPath(); g.moveTo(Math.max(0, rx), Y(v)); g.lineTo(pw, Y(v)); g.stroke(); g.font = F12; g.fillStyle = '#b9ecfa'; g.fillText(s, Math.max(8, rx + 6), Y(v) - 6); });
  const ex = X(ei - a - .5), xx = X(xi - a + .5), c2 = x.usd > 0 ? col.win : col.loss, tg = clamp(Y(x.target), 0, ph);
  g.fillStyle = 'rgba(53,240,220,.09)'; g.fillRect(ex, Math.min(Y(x.entry), tg), xx - ex, Math.abs(Y(x.entry) - tg)); g.fillStyle = 'rgba(127,134,255,.22)'; g.fillRect(ex, Math.min(Y(x.entry), Y(x.entry - risk)), xx - ex, Math.abs(Y(risk) - Y(0)));
  vis.forEach((b, i) => bar(g, X(i), b, Y, slot * .72));
  [[x.entry, '#ffffff'], [x.entry - risk, col.loss], [x.target, col.win]].forEach(([v, c]) => { g.strokeStyle = c; g.lineWidth = 1; g.beginPath(); g.moveTo(ex, ry(v)); g.lineTo(pw, ry(v)); g.stroke(); });
  g.strokeStyle = c2; g.lineWidth = 1.6; g.setLineDash([6, 5]); g.beginPath(); g.moveTo(ex, Y(x.entry)); g.lineTo(X(xi - a), Y(x.exit)); g.stroke(); g.setLineDash([]); mark(g, ex, Y(x.entry), 5, 'be'); mark(g, X(xi - a), Y(x.exit), 5, x.usd > 0 ? 'win' : 'loss'); g.restore();
  const tags = [[x.target, col.win, 'Target 1:6'], [x.entry, '#ffffff', 'Entry'], [x.entry - risk, col.loss, 'Stop'], [x.exit, c2, 'Exit']].filter(q1 => q1[0] > lo && q1[0] < hi && !(q1[2] === 'Exit' && (Math.abs(x.exit - x.target) < 1 || Math.abs(x.exit - x.entry + risk) < 1))).map(([v, c, s]) => ({ v, c, s, y: Y(v) })).sort((p, r) => p.y - r.y); for (let i = 1; i < tags.length; i++) tags[i].y = Math.max(tags[i].y, tags[i - 1].y + 19);
  axText(g, w, tags.map(q1 => q1.y)); tags.forEach(q1 => { tag(g, w, q1.y, q1.v, q1.c, '#00131a'); const tw = g.measureText(q1.s).width; g.fillStyle = 'rgba(0,0,0,.85)'; g.fillRect(pw - tw - 14, q1.y - 9, tw + 12, 18); g.fillStyle = q1.c; g.fillText(q1.s, pw - tw - 8, q1.y + 4); });
  const keep = cross; cross = BT.cross; crosshair(g, w, h, V, X, i => vis[i], vis.length, slot, tm, 'NQ 5m'); cross = keep;
}
document.addEventListener('pointermove', e => { if (e.target.id !== 'btCv' && e.target.id !== 'revCv') { BT.cross = null; return; } const b = e.target.getBoundingClientRect(); BT.cross = { x: e.clientX - b.left, y: e.clientY - b.top }; });
document.addEventListener('click', e => {
  const el = e.target.closest('[data-btmode],[data-bt],[data-blind],[data-tf],[data-act="btprev"],[data-act="btnext"],[data-act="btzoom"]'); if (!el) return;
  if (el.dataset.btmode) { BT.mode = el.dataset.btmode; BT.sel = 0; renderBacktest(); }
  else if (el.dataset.bt) { btPick(+el.dataset.bt); $('#btPanel').scrollIntoView({ block: 'nearest' }); }
  else if (el.dataset.act === 'btprev') btPick(BT.sel - 1); else if (el.dataset.act === 'btnext') btPick(BT.sel + 1);
  else if (el.dataset.act === 'btzoom') { BT.zoom = !BT.zoom; btPick(BT.sel); }
  else if (el.dataset.tf) { BT.tf = el.dataset.tf; renderBacktest(); }
  else if (el.dataset.blind && BT.cur) { const st = $('main').scrollTop; BT.tf = '5m'; put('blind', { id: BT.cur.id, v: el.dataset.blind }); $('main').scrollTop = st; }
});
