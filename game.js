// ================================================================
//  DOMINOES — PewPlay
//  @bg #2a1c12
//  @accent #e8c27a
//  @files art.js
//  Domino "draw" doppio sei contro la CPU: si attacca una tessera a
//  una delle due estremità, se non si può si pesca dal mucchio. Chi
//  chiude la mano prende i punti delle tessere rimaste all'avversario.
//  La catena gira a serpentina sul tavolo; i doppi stanno di traverso.
// ================================================================
(function () {
  'use strict';
  const { clamp, sfx, store, lerp, rand } = PP;
  const A = PP.art;
  const GAME_ID = 'dominoes';
  const TARGETS = [50, 100, 150];
  const LEVELS = ['Easy', 'Normal', 'Hard'];

  let target = 1, level = 1, frozen = false;
  let G = null, geo = {}, BTN = [], handRects = [], endTargets = [];

  const pipsOf = h => h.reduce((s, t) => s + t[0] + t[1], 0);
  function newRound() {
    const set = []; for (let a = 0; a <= 6; a++) for (let b = a; b <= 6; b++) set.push([a, b]);
    PP.shuffle(set);
    G.hands = [set.splice(0, 7), set.splice(0, 7)]; G.bone = set;
    G.chain = null; G.left = []; G.right = []; G.ends = null; G.passes = 0; G.phase = 'play'; G.sel = null; G.roundEnd = null;
    // apre chi ha il doppio più alto (o la tessera più pesante)
    const best = who => G.hands[who].reduce((b, t) => { const v = (t[0] === t[1] ? 100 : 0) + t[0] + t[1]; return v > b ? v : b; }, -1);
    G.turn = best(0) >= best(1) ? 0 : 1; G.cpuT = 1.2; sortHand();
  }
  function newGame() { G = { score: [0, 0], rounds: 0, msg: '', msgT: 0 }; newRound(); }
  function prep() { newGame(); }
  function start() { prep(); store.set('played', store.get('played', 0) + 1); }
  function say(t, c = '#fff', d = 1.4) { G.msg = t; G.msgT = d; G.msgCol = c; }
  function sortHand() { G.hands[0].sort((a, b) => a[0] - b[0] || a[1] - b[1]); }

  function sides(t) { if (!G.ends) return ['first']; const s = []; if (t[0] === G.ends[0] || t[1] === G.ends[0]) s.push('L'); if (t[0] === G.ends[1] || t[1] === G.ends[1]) s.push('R'); return s; }
  const canPlay = who => G.hands[who].some(t => sides(t).length);
  function place(who, t, side) {
    const h = G.hands[who]; h.splice(h.indexOf(t), 1);
    if (!G.ends) { G.chain = { inner: t[0], outer: t[1], dbl: t[0] === t[1], t: 0 }; G.ends = [t[0], t[1]]; }
    else {
      const e = side === 'L' ? G.ends[0] : G.ends[1], inner = e, outer = t[0] === e ? t[1] : t[0];
      (side === 'L' ? G.left : G.right).push({ inner, outer, dbl: t[0] === t[1], t: 0 });
      G.ends[side === 'L' ? 0 : 1] = outer;
    }
    G.passes = 0; G.sel = null;
    sfx.noise(0.06, 0.12, 1600); sfx.tone(220, 0.05, 'sine', 0.1);
    if (!h.length) return endRound(who, false);
    G.turn = 1 - who; G.cpuT = 1.0;
  }
  function drawBone(who) {
    if (!G.bone.length) return false;
    G.hands[who].push(G.bone.pop()); if (who === 0) sortHand(); sfx.noise(0.04, 0.05, 2600); return true;
  }
  function pass(who) {
    G.passes++; say(`${who === 0 ? 'You pass' : 'CPU passes'}`, '#ffe0b0');
    if (G.passes >= 2) return endRound(-1, true);
    G.turn = 1 - who; G.cpuT = 1.0;
  }
  function endRound(winner, blocked) {
    const p = [pipsOf(G.hands[0]), pipsOf(G.hands[1])];
    let w = winner, pts;
    if (blocked) { w = p[0] < p[1] ? 0 : p[1] < p[0] ? 1 : -1; pts = w < 0 ? 0 : Math.abs(p[0] - p[1]); }
    else pts = p[1 - w];
    if (w >= 0) G.score[w] += pts;
    G.rounds++; G.phase = 'end'; G.roundEnd = { w, pts, blocked, p };
    w === 0 ? sfx.win() : w === 1 ? sfx.lose() : sfx.tone(300, 0.2, 'triangle', 0.08);
  }
  function nextRound() { if (G.score[0] >= TARGETS[target] || G.score[1] >= TARGETS[target]) return finish(); newRound(); }
  function finish() {
    G.over = true; const won = G.score[0] > G.score[1];
    if (won) store.set('wins', store.get('wins', 0) + 1);
    PP.game.overDelay = 200;
    PP.result({ title: won ? 'You win the match!' : 'The CPU wins the match', score: `${G.score[0]}–${G.score[1]}`, label: 'final score', record: false, stats: [{ label: 'Rounds', value: G.rounds }, { label: 'Target', value: TARGETS[target] }] });
  }

  // ── CPU ─────────────────────────────────────────
  function cpuTurn() {
    const h = G.hands[1], opts = [];
    for (const t of h) for (const s of sides(t)) opts.push({ t, s });
    if (!opts.length) { if (drawBone(1)) { G.cpuT = 0.45; return; } return pass(1); }
    let pick;
    if (level === 0) pick = PP.pick(opts);
    else {
      // punteggio: liberarsi dei punti pesanti, dei doppi, e (Hard) lasciare estremità che l'avversario probabilmente non ha
      const score = o => { let v = o.t[0] + o.t[1] + (o.t[0] === o.t[1] ? 4 : 0); if (level === 2 && G.ends) { const out = o.t[0] === (o.s === 'L' ? G.ends[0] : G.ends[1]) ? o.t[1] : o.t[0]; v += h.filter(x => x !== o.t && (x[0] === out || x[1] === out)).length * 3; } return v + Math.random() * 0.5; };
      pick = opts.sort((a, b) => score(b) - score(a))[0];
    }
    place(1, pick.t, pick.s === 'first' ? null : pick.s);
  }
  function update(dt) {
    if (!G) return;
    G.msgT -= dt;
    for (const c of [G.chain, ...(G.left || []), ...(G.right || [])]) if (c) c.t = Math.min(1, c.t + dt * 5);
    if (frozen || G.over || G.phase !== 'play') return;
    if (G.turn === 1) { G.cpuT -= dt; if (G.cpuT <= 0) cpuTurn(); }
    else if (!canPlay(0) && !G.bone.length) { G.autoPass = (G.autoPass || 0) + dt; if (G.autoPass > 0.8) { G.autoPass = 0; pass(0); } }
  }

  // ── LAYOUT DELLA CATENA ─────────────────────────
  function layout() {
    const W = PP.W, H = PP.H, port = H > W;
    const hand = Math.min(port ? W / 4.2 : H * 0.16, 96);
    const u = Math.min(W / 21, (H - hand * 1.2 - 110) / 8, 40);
    geo = { W, H, port, u, hand, area: { x: 20, y: 70, w: W - 40, h: H - hand * 1.15 - 110 } };
    geo.cx = W / 2; geo.cy = geo.area.y + geo.area.h / 2;
  }
  // restituisce i rettangoli (centro, orientamento) di un braccio della catena
  function armRects(list, dirX, dirY, start) {
    const u = geo.u, out = [], minX = geo.area.x + u * 0.5, maxX = geo.area.x + geo.area.w - u * 0.5;
    let x = start.x, y = start.y, dx = dirX;
    for (const c of list) {
      const len = c.dbl ? u : u * 2;
      if ((dx > 0 && x + len > maxX) || (dx < 0 && x - len < minX)) {
        // tessera di svolta in verticale accanto all'estremità, poi si torna indietro una riga sotto (o sopra)
        out.push({ c, cx: x + dx * u * 0.5, cy: y + dirY * u * 0.5, rot: !c.dbl, flip: dirY < 0 });
        x += dx * u; y += dirY * u * 2; dx = -dx; continue;
      }
      out.push({ c, cx: x + dx * len / 2, cy: y, rot: c.dbl, flip: dx < 0 });
      x += dx * len;
    }
    return { rects: out, end: { x, y, dx } };
  }
  function chainRects() {
    if (!G.chain) return { all: [], L: null, R: null };
    const u = geo.u, c0 = G.chain, len0 = c0.dbl ? u : u * 2;
    const first = { c: c0, cx: geo.cx, cy: geo.cy, rot: c0.dbl, flip: false };
    const R = armRects(G.right, 1, 1, { x: geo.cx + len0 / 2, y: geo.cy });
    const L = armRects(G.left, -1, -1, { x: geo.cx - len0 / 2, y: geo.cy });
    return { all: [first, ...L.rects, ...R.rects], L: L.end, R: R.end };
  }

  // ── DISEGNO ─────────────────────────────────────
  const PIPS = { 0: [], 1: [[0, 0]], 2: [[-1, -1], [1, 1]], 3: [[-1, -1], [0, 0], [1, 1]], 4: [[-1, -1], [1, -1], [-1, 1], [1, 1]], 5: [[-1, -1], [1, -1], [0, 0], [-1, 1], [1, 1]], 6: [[-1, -1], [1, -1], [-1, 0], [1, 0], [-1, 1], [1, 1]] };
  function tileSprite(a, b) {
    return (c, w, h) => {
      // tessera orizzontale: a a sinistra, b a destra
      const r = h * 0.14;
      c.fillStyle = 'rgba(0,0,0,.35)'; c.beginPath(); c.roundRect(2, 4, w - 3, h - 5, r); c.fill();
      const g = c.createLinearGradient(0, 0, 0, h); g.addColorStop(0, '#fffaf0'); g.addColorStop(0.7, '#efe6d2'); g.addColorStop(1, '#cfc2a4');
      c.fillStyle = g; c.beginPath(); c.roundRect(1, 1, w - 4, h - 5, r); c.fill();
      c.fillStyle = A.pat(c, 'grain', { color: '#f2ead8', scale: 0.4 }); c.globalAlpha = 0.25; c.beginPath(); c.roundRect(1, 1, w - 4, h - 5, r); c.fill(); c.globalAlpha = 1;
      c.strokeStyle = 'rgba(255,255,255,.7)'; c.lineWidth = 1; c.beginPath(); c.roundRect(2.5, 2.5, w - 7, h - 8, r * 0.8); c.stroke();
      const mid = (w - 3) / 2;
      c.strokeStyle = 'rgba(60,45,30,.55)'; c.lineWidth = Math.max(1, h * 0.03); c.beginPath(); c.moveTo(mid, h * 0.14); c.lineTo(mid, h * 0.8); c.stroke();
      const pg = c.createRadialGradient(mid - 1, h * 0.44, 0, mid, h * 0.46, h * 0.07); pg.addColorStop(0, '#fff2c0'); pg.addColorStop(1, '#9a7a32'); c.fillStyle = pg; c.beginPath(); c.arc(mid, h * 0.46, h * 0.06, 0, 7); c.fill();
      const half = (v, ox) => { const s = (h - 5) * 0.26; for (const [px, py] of PIPS[v]) { const x = ox + mid / 2 + px * s, y = (h - 5) / 2 + 1 + py * s; c.fillStyle = 'rgba(255,255,255,.7)'; c.beginPath(); c.arc(x + 0.6, y + 0.8, h * 0.075, 0, 7); c.fill(); c.fillStyle = '#1a1512'; c.beginPath(); c.arc(x, y, h * 0.068, 0, 7); c.fill(); } };
      half(a, 0); half(b, mid);
    };
  }
  function drawTile(ctx, a, b, cx, cy, long, vertical, alpha = 1, lift = 0) {
    const w = Math.round(long), h = Math.round(long / 2);
    ctx.save(); ctx.globalAlpha = alpha; ctx.translate(cx, cy - lift); if (vertical) ctx.rotate(Math.PI / 2);
    ctx.drawImage(A.sprite(`dom${a}${b}_${w}`, w + 3, h + 5, tileSprite(a, b)), -w / 2, -h / 2, w + 3, h + 5);
    ctx.restore();
  }
  function table(ctx) {
    const { W, H } = geo;
    ctx.fillStyle = '#2a1c12'; ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = A.pat(ctx, 'wood', { color: '#4a3020', scale: 1.1, rings: 0.3, warp: 0.4 }); ctx.fillRect(0, 0, W, H);
    // panno verde scuro al centro come nei caffè
    const a = geo.area; ctx.save(); ctx.shadowColor = 'rgba(0,0,0,.5)'; ctx.shadowBlur = 18; ctx.fillStyle = '#1f4a34'; ctx.beginPath(); ctx.roundRect(a.x - 6, a.y - 6, a.w + 12, a.h + 12, 18); ctx.fill(); ctx.restore();
    ctx.fillStyle = A.pat(ctx, 'felt', { color: '#21503a', scale: 0.7 }); ctx.beginPath(); ctx.roundRect(a.x - 6, a.y - 6, a.w + 12, a.h + 12, 18); ctx.fill();
    A.vignette(ctx, W, H, 0.5);
  }
  function draw(ctx, W, H) {
    if (!G) prep();
    layout(); table(ctx);
    const u = geo.u, cr = chainRects();
    for (const r of cr.all) {
      const c = r.c, e = PP.easeOut(c.t);
      // a=lato interno, b=esterno secondo il verso; il primo pezzo usa l'ordine naturale
      let a = c.inner, b = c.outer; if (r.flip) [a, b] = [b, a];
      drawTile(ctx, a, b, r.cx, r.cy - (1 - e) * 30, u * 2, r.rot, e);
    }
    // bersagli per scegliere l'estremità
    endTargets = [];
    if (G.sel && G.ends && G.turn === 0) {
      const opts = sides(G.sel);
      for (const s of opts) { const e = cr[s]; if (!e) continue; const x = e.x + e.dx * u, y = e.y; endTargets.push({ s, x, y }); ctx.strokeStyle = '#e8c27a'; ctx.lineWidth = 3; ctx.setLineDash([6, 5]); ctx.beginPath(); ctx.roundRect(x - u, y - u / 2 - 2, u * 2, u + 4, 6); ctx.stroke(); ctx.setLineDash([]); A.glow(ctx, x, y, u * 1.5, '#e8c27a', 0.25 + Math.sin(PP.time * 6) * 0.1); }
    }
    // mano CPU (dorsi) e mucchio
    const hs = geo.hand, n1 = G.hands[1].length, s1 = Math.min(hs * 0.32, (W - 220) / Math.max(1, n1));
    for (let i = 0; i < n1; i++) { const x = W / 2 - (n1 - 1) * s1 / 2 + i * s1; ctx.save(); ctx.translate(x, 34); ctx.fillStyle = 'rgba(0,0,0,.35)'; ctx.beginPath(); ctx.roundRect(-hs * 0.14 + 2, -hs * 0.26 + 3, hs * 0.28, hs * 0.52, 4); ctx.fill(); const g = ctx.createLinearGradient(-hs * 0.14, 0, hs * 0.14, 0); g.addColorStop(0, '#2a2622'); g.addColorStop(0.5, '#4a443e'); g.addColorStop(1, '#1e1a16'); ctx.fillStyle = g; ctx.beginPath(); ctx.roundRect(-hs * 0.14, -hs * 0.26, hs * 0.28, hs * 0.52, 4); ctx.fill(); ctx.restore(); }
    const bx = geo.area.x + 44, by = geo.area.y + 34;
    if (G.bone.length) { for (let k = 0; k < Math.min(4, G.bone.length); k++) { ctx.fillStyle = '#3a342e'; ctx.beginPath(); ctx.roundRect(bx - 22 + k * 3, by - 14 - k * 2, 44, 24, 4); ctx.fill(); ctx.strokeStyle = 'rgba(255,255,255,.15)'; ctx.stroke(); } PP.text(`${G.bone.length}`, bx + 4, by + 22, 11, 'rgba(255,240,210,.7)', 'center', 800); }
    G.boneRect = { x: bx - 30, y: by - 26, w: 70, h: 56 };
    const mustDraw = G.turn === 0 && G.phase === 'play' && !canPlay(0) && G.bone.length;
    if (mustDraw) { ctx.strokeStyle = '#e8c27a'; ctx.lineWidth = 2.5; ctx.beginPath(); ctx.roundRect(bx - 30, by - 26, 70, 52, 10); ctx.stroke(); }
    // mano del giocatore
    const h = G.hands[0], n = h.length, tw = Math.min(hs, (W - 30) / Math.max(4, n) * 0.95), step = Math.min(tw * 1.08, (W - 30 - tw) / Math.max(1, n - 1)), x0 = W / 2 - ((n - 1) * step) / 2, hy = H - tw * 0.55 - 14;
    handRects = [];
    h.forEach((t, i) => {
      const ok = G.turn === 0 && G.phase === 'play' && sides(t).length, sel = G.sel === t;
      const x = x0 + i * step, y = hy;
      drawTile(ctx, t[0], t[1], x, y, tw, false, ok || G.turn !== 0 || G.phase !== 'play' ? 1 : 0.5, sel ? 14 : ok ? 4 : 0);
      if (sel) { ctx.strokeStyle = '#e8c27a'; ctx.lineWidth = 3; ctx.beginPath(); ctx.roundRect(x - tw / 2 - 3, y - tw / 4 - 17, tw + 6, tw / 2 + 6, 8); ctx.stroke(); }
      handRects.push({ t, x: x - tw / 2, y: y - tw / 4 - 14, w: tw, h: tw / 2 + 14 });
    });
    // punteggi e messaggi
    PP.text(`You ${G.score[0]} · CPU ${G.score[1]}`, 14, 26, 14, '#ffe8c0', 'left', 900); PP.text(`to ${TARGETS[target]}`, 14, 44, 11, 'rgba(255,240,210,.55)', 'left', 700);
    if (G.ends) PP.text(`Ends: ${G.ends[0]} · ${G.ends[1]}`, 14, 62, 11, 'rgba(255,240,210,.55)', 'left', 700);
    const info = G.phase !== 'play' ? '' : G.turn === 1 ? 'CPU is thinking…' : mustDraw ? 'No tile fits: draw from the boneyard' : G.sel ? 'Choose which end' : 'Tap a tile to play it';
    PP.text(info, W / 2, hy - tw * 0.42 - 10, 13, 'rgba(255,240,210,.9)', 'center', 800);
    BTN = [];
    if (G.phase === 'end') {
      const e = G.roundEnd, bx2 = W / 2, by2 = geo.cy;
      A.panel(ctx, bx2 - 170, by2 - 60, 340, 120, 16, '#1a120c', { depth: 4 });
      PP.text(e.w < 0 ? 'Blocked: a tie, no points' : `${e.blocked ? 'Blocked! ' : 'Domino! '}${e.w === 0 ? 'You score' : 'CPU scores'} ${e.pts}`, bx2, by2 - 30, 19, e.w === 0 ? '#ffe08a' : '#ffb8a0', 'center', 900);
      PP.text(`Pips left: you ${e.p[0]} · CPU ${e.p[1]}`, bx2, by2 - 6, 12, 'rgba(255,240,210,.7)', 'center', 700);
      if (!frozen) { const r = A.button(ctx, bx2 - 70, by2 + 14, 140, 40, 'Next round', { primary: true, color: '#e8c27a' }); BTN.push({ ...r, a: 'next' }); }
    }
    if (G.msgT > 0) { ctx.globalAlpha = clamp(G.msgT * 2, 0, 1); PP.text(G.msg, W / 2, geo.area.y + 18, 15, G.msgCol, 'center', 900); ctx.globalAlpha = 1; }
  }

  // ── INPUT ───────────────────────────────────────
  const inside = (p, r) => p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h;
  function pointerDown(p) {
    if (!G || G.over || frozen) return;
    for (const b of BTN) if (A.hit(p, b)) return nextRound();
    if (G.turn !== 0 || G.phase !== 'play') return;
    if (inside(p, G.boneRect) && !canPlay(0)) { drawBone(0); return; }
    for (const e of endTargets) if (Math.hypot(p.x - e.x, p.y - e.y) < geo.u * 1.4) return place(0, G.sel, e.s);
    for (const r of handRects) if (inside(p, r)) {
      const s = sides(r.t);
      if (!s.length) { say('That tile doesn’t fit', '#ffd0a0'); sfx.tone(160, 0.06, 'square', 0.04); return; }
      if (s[0] === 'first') return place(0, r.t, null);
      if (s.length === 1 || G.ends[0] === G.ends[1]) return place(0, r.t, s[0]);
      G.sel = G.sel === r.t ? null : r.t; return;
    }
    G.sel = null;
  }
  function keyDown(code) {
    if (!G) return;
    if ((code === 'Enter' || code === 'Space') && G.phase === 'end') nextRound();
    if (code === 'KeyD' && G.turn === 0 && !canPlay(0)) drawBone(0);
    if (/^Digit[1-9]$/.test(code) && G.turn === 0 && G.phase === 'play') { const t = G.hands[0][+code.slice(5) - 1]; if (t) { const s = sides(t); if (s.length) place(0, t, s[0] === 'first' ? null : s[s.length - 1]); } }
  }

  function demo(n) {
    start(); frozen = true; layout();
    // costruisce una catena giocando alternativamente tessere a caso
    const steps = [0, 9, 16, 22][n];
    G.hands = [[], []]; const set = []; for (let a = 0; a <= 6; a++) for (let b = a; b <= 6; b++) set.push([a, b]); PP.shuffle(set);
    G.bone = set; G.chain = null; G.left = []; G.right = []; G.ends = null;
    const first = set.findIndex(t => t[0] === 6 && t[1] === 6); G.hands[1].push(set.splice(first, 1)[0]); place(1, G.hands[1][0], null);
    for (let k = 0; k < steps; k++) { const i = set.findIndex(t => sides(t).length); if (i < 0) break; const t = set.splice(i, 1)[0]; G.hands[k % 2].push(t); const s = sides(t); place(k % 2, t, s[k % s.length]); }
    G.hands = [set.splice(0, n === 3 ? 2 : 6), set.splice(0, n === 3 ? 1 : 5)]; G.bone = set.splice(0, n === 1 ? 8 : 2); sortHand();
    G.turn = 0; G.phase = 'play'; G.score = [[0, 0], [35, 20], [62, 71], [88, 64]][n];
    for (const c of [G.chain, ...G.left, ...G.right]) c.t = 1;
    if (n === 2) { const t = G.hands[0].find(t => sides(t).length === 2); if (t) G.sel = t; }
    if (n === 3) endRound(0, false);
  }
  function icon(c, S) {
    c.fillStyle = '#21503a'; c.fillRect(0, 0, S, S); c.fillStyle = A.pat(c, 'felt', { color: '#21503a', scale: 0.7 }); c.fillRect(0, 0, S, S);
    const g2 = geo; geo = { u: S / 8 };
    drawTile(c, 6, 6, S * 0.3, S * 0.45, S * 0.6, true); drawTile(c, 6, 3, S * 0.68, S * 0.45, S * 0.6, false); drawTile(c, 5, 2, S * 0.62, S * 0.78, S * 0.55, false);
    geo = g2;
  }

  PP.run({
    id: GAME_ID,
    title: 'Dominoes',
    intro: 'Match the numbers at the ends of the line and empty your hand before the CPU.\nWhen nothing fits, draw from the boneyard.',
    stats: () => [{ label: 'Wins', value: store.get('wins', 0), hi: true }, { label: 'Matches', value: store.get('played', 0) }],
    choices: () => [
      { label: 'Play to', style: 'cards', value: target, onChange: i => { target = i; PP.showMain(); }, options: [{ label: '50 points', desc: 'A quick match' }, { label: '100 points', desc: 'The classic match' }, { label: '150 points', desc: 'A long match' }] },
      { label: 'CPU', options: LEVELS, value: level, onChange: i => { level = i; PP.showMain(); }, descs: ['Plays any tile that fits', 'Gets rid of heavy tiles first', 'Plans which ends to leave you'] },
    ],
    playLabel: 'Shuffle the tiles',
    pauseText: () => `You ${G.score[0]} · CPU ${G.score[1]}`,
    init() { target = store.get('target', 1); level = store.get('level', 1); },
    start() { frozen = false; store.set('target', target); store.set('level', level); start(); },
    update, draw, pointerDown, keyDown, demo, icon,
  });
})();
