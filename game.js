/* Dominoes by PewPlay — original PewPlay game, revised.
   Rules, targets (play to 50/100/150), computer levels and the chain
   layout are kept from the original: draw dominoes with a double-six
   set, seven tiles each, the highest double (or heaviest tile) opens,
   match either open end, doubles sit crosswise and the line winds back
   and forth across the cloth, draw from the boneyard when nothing
   fits, pass when the boneyard is empty, the round winner scores the
   pips left in the other hand and a blocked round goes to the lighter
   hand for the difference.
   Shell rebuilt on the common PewPlay UI: vs Computer (Easy/Normal/
   Hard), 2 players on one device (pass-the-device, hands hidden) and
   Online (common lobby, host arbitrates). Dominoes is turn-based, so
   there is no pewplay-net.js / latency rule 4a and no lag-test: the
   host holds the boneyard and both hands, the guest sends only
   intentions (play this tile on this end / draw / pass) and the host
   broadcasts the table with the guest's own hand and the rival's tile
   count only — the host's hand and the boneyard order are never sent
   to the guest before the round is over. */
(function () {
  'use strict';
  var GAME_ID = 'dominoes';
  var TARGETS = [50, 100, 150];
  var LEVELS = ['Easy', 'Normal', 'Hard'];
  var MARKS = ['●', '■'];   // shape per player, besides colour
  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
  /* old save keys/formats kept: dominoes:target, :level, :played,
     :wins, :muted (JSON). */
  function store(k, v) {
    try {
      if (v === undefined) {
        var raw = localStorage.getItem(GAME_ID + ':' + k);
        return raw === null ? null : JSON.parse(raw);
      }
      localStorage.setItem(GAME_ID + ':' + k, JSON.stringify(v));
    } catch (e) { return null; }
  }
  var reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  /* ---------- sound (WebAudio, from code) ---------- */
  var muted = store('muted') === true;
  var AC = null;
  function audio() {
    if (!AC) { try { AC = new (window.AudioContext || window.webkitAudioContext)(); } catch (e) { AC = null; } }
    if (AC && AC.state === 'suspended') AC.resume();
    return AC;
  }
  function tone(freq, dur, type, vol, slide) {
    if (muted) return;
    var ac = audio(); if (!ac) return;
    var o = ac.createOscillator(), g = ac.createGain(), t = ac.currentTime;
    o.type = type || 'sine'; o.frequency.setValueAtTime(freq, t);
    if (slide) o.frequency.exponentialRampToValueAtTime(Math.max(30, slide), t + dur);
    g.gain.setValueAtTime(vol || 0.05, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g); g.connect(ac.destination); o.start(t); o.stop(t + dur);
  }
  function noise(dur, vol, freq) {
    if (muted) return;
    var ac = audio(); if (!ac) return;
    var n = Math.floor(ac.sampleRate * dur), buf = ac.createBuffer(1, n, ac.sampleRate), d = buf.getChannelData(0);
    for (var i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / n);
    var src = ac.createBufferSource(); src.buffer = buf;
    var f = ac.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = freq || 2000;
    var g = ac.createGain(); g.gain.value = vol || 0.05;
    src.connect(f); f.connect(g); g.connect(ac.destination); src.start();
  }
  function sClick() { tone(660, 0.07, 'triangle', 0.04); }
  function sTile() { noise(0.06, 0.1, 1600); tone(220, 0.06, 'sine', 0.09); }
  function sDraw() { noise(0.05, 0.05, 2600); tone(330, 0.05, 'triangle', 0.05); }
  function sBad() { tone(170, 0.08, 'square', 0.04); }
  function sWin() { [392, 523, 659, 784, 1046].forEach(function (f, i) { setTimeout(function () { tone(f, 0.2, 'triangle', 0.07); }, i * 110); }); }
  function sLose() { tone(330, 0.28, 'triangle', 0.06, 196); }

  /* ---------- DOM ---------- */
  function $(id) { return document.getElementById(id); }
  var startEl = $('start'), stageEl = $('stage');
  var hudModeEl = $('hud-mode'), scoreboardEl = $('scoreboard'), pingEl = $('ping'), pingMsEl = $('ping-ms');
  var sbNameL = $('sb-name-l'), sbNameR = $('sb-name-r'), sbScoreL = $('sb-score-l'), sbScoreR = $('sb-score-r');
  var sbLeft = $('sb-left'), sbRight = $('sb-right'), hudModeName = $('hud-mode-name');
  var overlayEl = $('overlay'), passEl = $('pass');
  var resultEl = $('result'), hintEl = $('hint'), recordEl = $('record');
  var hudTurn = $('hud-turn'), hudScore = $('hud-score'), hudEnds = $('hud-ends');
  var opponentEl = $('opponent'), handEl = $('hand'), handLabel = $('hand-label');
  var boardEl = $('board'), boneEl = $('boneyard'), boneN = $('bone-n');
  var leftBtn = $('btn-left'), rightBtn = $('btn-right'), passBtn = $('btn-pass');

  /* ---------- state ---------- */
  var mode = 'cpu';                 // cpu | duo | online
  var target = clamp(store('target') === null ? 1 : store('target'), 0, 2);
  var level = clamp(store('level') === null ? 1 : store('level'), 0, 2);
  var playing = false, paused = false, panelOpen = false, passOpen = false, counted = false;
  var viewer = 0, sessionFirst = 0, sel = null;
  var room = null, mySlot = 0;
  var stateSeq = 0, appliedSeq = 0, localLock = false;
  var againMe = false, againPeer = false;
  var lastPeerSeen = 0, lastPeerBeat = 0, beatTimer = 0, waitingShown = false, hiddenSince = 0;
  var timers = [];
  function after(sec, fn) { timers.push({ t: sec, fn: fn }); }

  var S = null;   // authoritative state (cpu / duo / online host)
  var G = null;   // guest snapshot view (online guest)

  function shuffle(a) {
    for (var i = a.length - 1; i > 0; i--) {
      var j = (Math.random() * (i + 1)) | 0, t = a[i]; a[i] = a[j]; a[j] = t;
    }
    return a;
  }
  function sortHand(h) { h.sort(function (a, b) { return a[0] - b[0] || a[1] - b[1]; }); }
  function pipsOf(h) { return h.reduce(function (s, t) { return s + t[0] + t[1]; }, 0); }
  function names() {
    if (mode === 'cpu') return ['You', 'CPU'];
    if (mode === 'duo') return ['Player 1', 'Player 2'];
    return mySlot === 0 ? ['You', 'Rival'] : ['Rival', 'You'];
  }
  function isYou(p) { return mode !== 'duo' && p === (mode === 'cpu' ? 0 : mySlot); }
  function verb(p, third, second) { return isYou(p) ? second : third; }
  function tileName(t) { return t[0] + '-' + t[1]; }

  function resetMatch(first) {
    S = {
      hands: [[], []], bone: [], chain: null, left: [], right: [], ends: null,
      turn: first, passes: 0, scores: [0, 0], roundNo: 0, phase: 'play',
      roundEnd: null, matchOver: false, matchWinner: -1, last: null, tieFirst: first
    };
    dealRound();
  }
  function dealRound() {
    var set = [];
    for (var a = 0; a <= 6; a++) for (var b = a; b <= 6; b++) set.push([a, b]);
    shuffle(set);
    S.hands = [set.splice(0, 7), set.splice(0, 7)];
    S.bone = set;
    S.chain = null; S.left = []; S.right = []; S.ends = null;
    S.passes = 0; S.phase = 'play'; S.roundEnd = null; S.matchOver = false; S.matchWinner = -1;
    /* the highest double (or heaviest tile) opens, as the original;
       an exact tie goes to tieFirst, which swaps on a rematch */
    function best(who) {
      return S.hands[who].reduce(function (bb, t) {
        var v = (t[0] === t[1] ? 100 : 0) + t[0] + t[1];
        return v > bb ? v : bb;
      }, -1);
    }
    S.turn = best(0) > best(1) ? 0 : best(1) > best(0) ? 1 : S.tieFirst;
    S.last = { kind: 'open', p: S.turn };
    sortHand(S.hands[0]); sortHand(S.hands[1]);
  }
  function sidesFor(t, ends) {
    if (!ends) return ['first'];
    var s = [];
    if (t[0] === ends[0] || t[1] === ends[0]) s.push('L');
    if (t[0] === ends[1] || t[1] === ends[1]) s.push('R');
    return s;
  }
  function canPlayHand(hand, ends) {
    return hand.some(function (t) { return sidesFor(t, ends).length; });
  }

  function view() {
    if (mode === 'online' && mySlot === 1) {
      if (!G) return null;
      return {
        viewer: 1, hand: G.guestHand, counts: G.counts, boneN: G.boneN,
        chain: G.chain, left: G.left, right: G.right, ends: G.ends,
        turn: G.turn, scores: G.scores, roundNo: G.roundNo, phase: G.phase,
        roundEnd: G.roundEnd, matchOver: G.matchOver, matchWinner: G.matchWinner,
        last: G.last, reveal: G.reveal, targetIdx: G.targetIdx
      };
    }
    if (!S) return null;
    return {
      viewer: viewer, hand: S.hands[viewer],
      counts: S.hands.map(function (h) { return h.length; }),
      boneN: S.bone.length, chain: S.chain, left: S.left, right: S.right,
      ends: S.ends, turn: S.turn, scores: S.scores, roundNo: S.roundNo,
      phase: S.phase, roundEnd: S.roundEnd, matchOver: S.matchOver,
      matchWinner: S.matchWinner, last: S.last,
      reveal: S.phase === 'end' ? S.hands : null, targetIdx: target
    };
  }
  function myTurn() {
    var v = view();
    if (!playing || !v || v.phase !== 'play' || panelOpen || passOpen || localLock) return false;
    if (mode === 'duo') return v.turn === viewer;
    if (mode === 'cpu') return v.turn === 0;
    return v.turn === mySlot;
  }

  /* ---------- computer player (original logic) ----------
     Easy plays any tile that fits. Normal sheds heavy tiles and
     doubles first. Hard also prefers leaving an end it can match
     again itself. */
  function aiPick(hand, ends, lvl) {
    var opts = [];
    hand.forEach(function (t) {
      sidesFor(t, ends).forEach(function (s) { opts.push({ t: t, s: s }); });
    });
    if (!opts.length) return null;
    if (lvl === 0) return opts[(Math.random() * opts.length) | 0];
    function score(o) {
      var v = o.t[0] + o.t[1] + (o.t[0] === o.t[1] ? 4 : 0);
      if (lvl === 2 && ends) {
        var e = o.s === 'L' ? ends[0] : ends[1];
        var out = o.t[0] === e ? o.t[1] : o.t[0];
        v += hand.filter(function (x) { return x !== o.t && (x[0] === out || x[1] === out); }).length * 3;
      }
      return v + Math.random() * 0.5;
    }
    return opts.sort(function (x, y) { return score(y) - score(x); })[0];
  }
  function maybeCpu() {
    if (mode !== 'cpu' || !playing || !S || S.phase !== 'play' || S.turn === 0) return;
    after(reduced ? 0.3 : 0.85, function () {
      if (mode !== 'cpu' || !playing || !S || S.phase !== 'play' || S.turn === 0) return;
      var pick = aiPick(S.hands[1], S.ends, level);
      if (pick) applyPlay(1, pick.t, pick.s);
      else if (S.bone.length) { applyDraw(1); maybeCpu(); }
      else applyPass(1);
    });
  }

  /* ---------- authoritative actions ---------- */
  function applyPlay(p, tile, side) {
    if (!S || S.phase !== 'play' || S.turn !== p || !tile) return false;
    var idx = S.hands[p].findIndex(function (t) { return t[0] === tile[0] && t[1] === tile[1]; });
    if (idx < 0) return false;
    var t = S.hands[p][idx];
    var s = sidesFor(t, S.ends);
    if (!s.length) return false;
    if (!S.ends) side = 'first';
    else if (s.indexOf(side) < 0) return false;
    S.hands[p].splice(idx, 1);
    if (!S.ends) {
      S.chain = { inner: t[0], outer: t[1], dbl: t[0] === t[1] };
      S.ends = [t[0], t[1]];
    } else {
      var e = side === 'L' ? S.ends[0] : S.ends[1];
      var outer = t[0] === e ? t[1] : t[0];
      (side === 'L' ? S.left : S.right).push({ inner: e, outer: outer, dbl: t[0] === t[1] });
      S.ends[side === 'L' ? 0 : 1] = outer;
    }
    S.passes = 0;
    S.last = { kind: 'play', p: p, tile: t, side: side, left: S.hands[p].length };
    sTile();
    if (!S.hands[p].length) { endRound(p, false); return true; }
    S.turn = 1 - p;
    afterAction();
    return true;
  }
  function applyDraw(p) {
    if (!S || S.phase !== 'play' || S.turn !== p) return false;
    if (canPlayHand(S.hands[p], S.ends)) return false;   // must play if you can
    if (!S.bone.length) return false;
    var t = S.bone.pop();
    S.hands[p].push(t); sortHand(S.hands[p]);
    S.last = { kind: 'draw', p: p, tile: t, boneN: S.bone.length };
    sDraw();
    afterAction(true);
    return true;
  }
  function applyPass(p) {
    if (!S || S.phase !== 'play' || S.turn !== p) return false;
    if (canPlayHand(S.hands[p], S.ends) || S.bone.length) return false;
    S.passes++;
    S.last = { kind: 'pass', p: p };
    if (S.passes >= 2) { endRound(-1, true); return true; }
    S.turn = 1 - p;
    afterAction();
    return true;
  }
  function endRound(winner, blocked) {
    var p = [pipsOf(S.hands[0]), pipsOf(S.hands[1])];
    var w = winner, pts;
    if (blocked) {
      w = p[0] < p[1] ? 0 : p[1] < p[0] ? 1 : -1;
      pts = w < 0 ? 0 : Math.abs(p[0] - p[1]);
    } else pts = p[1 - w];
    if (w >= 0) S.scores[w] += pts;
    S.phase = 'end';
    S.roundEnd = { w: w, pts: pts, blocked: blocked, p: p };
    S.matchOver = S.scores[0] >= TARGETS[target] || S.scores[1] >= TARGETS[target];
    S.matchWinner = S.matchOver ? (S.scores[0] > S.scores[1] ? 0 : 1) : -1;
    if (mode === 'online') broadcast();
    render();
    after(reduced ? 0.4 : 1.05, roundOverPanel);
  }
  function afterAction(stay) {
    sel = null;
    if (mode === 'online') broadcast();
    render();
    if (!S || S.phase !== 'play') return;
    if (mode === 'cpu') maybeCpu();
    else if (mode === 'duo' && !stay && S.turn !== viewer) {
      var p = S.turn;
      after(reduced ? 0.15 : 0.55, function () {
        if (playing && mode === 'duo' && S && S.phase === 'play' && S.turn === p && p !== viewer) {
          passTo(p, lastText() + ' ' + names()[p] + ', your turn.');
        }
      });
    }
  }
  function nextRound() {
    if (!S || S.phase !== 'end' || S.matchOver) return;
    S.roundNo++;
    dealRound();
    viewer = mode === 'duo' ? S.turn : viewer;
    if (mode === 'online') broadcast();
    hidePanel(); render();
    resultEl.textContent = 'Round ' + (S.roundNo + 1) + ' — ' + lastText();
    if (mode === 'cpu') maybeCpu();
    else if (mode === 'duo') passTo(S.turn, resultEl.textContent);
  }

  /* ---------- text for the last action ---------- */
  function lastText() {
    var v = view(); if (!v || !v.last) return '';
    var n = names(), L = v.last;
    if (L.kind === 'open') {
      return n[L.p] + verb(L.p, ' opens', ' open') + ' the round — highest double leads.';
    }
    if (L.kind === 'draw') {
      var t = n[L.p] + verb(L.p, ' draws', ' draw') + ' from the boneyard';
      if (L.tile && isYou(L.p)) t += ' and get' + (isYou(L.p) ? '' : 's') + ' the ' + tileName(L.tile);
      else if (mode === 'duo' && L.p === v.viewer && L.tile) t += ' and gets the ' + tileName(L.tile);
      return t + ' (' + v.boneN + ' left).';
    }
    if (L.kind === 'pass') return n[L.p] + verb(L.p, ' passes — no tile fits.', ' pass — no tile fits.');
    if (L.kind === 'play') {
      var s = n[L.p] + verb(L.p, ' plays the ', ' play the ') + tileName(L.tile) +
        (L.side === 'first' ? ' to open.' : ' on the ' + (L.side === 'L' ? 'left' : 'right') + ' end.');
      if (L.left === 1) s += ' ' + n[L.p] + verb(L.p, ' has', ' have') + ' one tile left!';
      if (L.left === 0) s += ' Domino!';
      return s;
    }
    return '';
  }

  /* ---------- tile drawing (from code, original ivory look) ---------- */
  var PIPS = {
    0: [], 1: [[0, 0]], 2: [[-1, -1], [1, 1]], 3: [[-1, -1], [0, 0], [1, 1]],
    4: [[-1, -1], [1, -1], [-1, 1], [1, 1]],
    5: [[-1, -1], [1, -1], [0, 0], [-1, 1], [1, 1]],
    6: [[-1, -1], [1, -1], [-1, 0], [1, 0], [-1, 1], [1, 1]]
  };
  function drawTileFace(ctx, a, b, x, y, w, h) {
    /* horizontal tile: a on the left half, b on the right */
    var r = Math.min(w, h) * 0.16;
    ctx.save();
    ctx.fillStyle = 'rgba(0,0,0,.35)';
    ctx.beginPath(); ctx.roundRect(x + 2, y + 3, w - 3, h - 3, r); ctx.fill();
    var g = ctx.createLinearGradient(x, y, x, y + h);
    g.addColorStop(0, '#fffaf0'); g.addColorStop(0.7, '#efe6d2'); g.addColorStop(1, '#cfc2a4');
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.roundRect(x + 1, y + 1, w - 4, h - 4, r); ctx.fill();
    ctx.strokeStyle = 'rgba(90,70,40,.45)'; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.roundRect(x + 1.5, y + 1.5, w - 5, h - 5, r * 0.9); ctx.stroke();
    var mid = x + (w - 3) / 2;
    ctx.strokeStyle = 'rgba(60,45,30,.55)'; ctx.lineWidth = Math.max(1, h * 0.03);
    ctx.beginPath(); ctx.moveTo(mid, y + h * 0.14); ctx.lineTo(mid, y + h * 0.82); ctx.stroke();
    var pg = ctx.createRadialGradient(mid - 1, y + h * 0.46, 0, mid, y + h * 0.48, h * 0.08);
    pg.addColorStop(0, '#fff2c0'); pg.addColorStop(1, '#9a7a32');
    ctx.fillStyle = pg;
    ctx.beginPath(); ctx.arc(mid, y + h * 0.48, h * 0.065, 0, 7); ctx.fill();
    [a, b].forEach(function (val, half) {
      var ox = x + half * (w - 3) / 2, hw = (w - 3) / 2, s = h * 0.26;
      PIPS[val].forEach(function (pp) {
        var px = ox + hw / 2 + pp[0] * s, py = y + h / 2 + pp[1] * s;
        ctx.fillStyle = 'rgba(255,255,255,.7)';
        ctx.beginPath(); ctx.arc(px + 0.6, py + 0.8, h * 0.075, 0, 7); ctx.fill();
        ctx.fillStyle = '#1a1512';
        ctx.beginPath(); ctx.arc(px, py, h * 0.068, 0, 7); ctx.fill();
      });
    });
    ctx.restore();
  }
  function drawTileBack(ctx, x, y, w, h) {
    var r = Math.min(w, h) * 0.16;
    ctx.save();
    ctx.fillStyle = 'rgba(0,0,0,.35)';
    ctx.beginPath(); ctx.roundRect(x + 2, y + 3, w - 3, h - 3, r); ctx.fill();
    var g = ctx.createLinearGradient(x, y, x + w, y);
    g.addColorStop(0, '#2c5f43'); g.addColorStop(0.5, '#1f4a34'); g.addColorStop(1, '#143322');
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.roundRect(x + 1, y + 1, w - 4, h - 4, r); ctx.fill();
    ctx.strokeStyle = 'rgba(232,194,122,.5)'; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.roundRect(x + 4.5, y + 4.5, w - 10, h - 10, r * 0.7); ctx.stroke();
    ctx.strokeStyle = 'rgba(232,194,122,.65)'; ctx.lineWidth = 1.4;
    var cxb = x + w / 2, cyb = y + h / 2, db = Math.min(w, h) * 0.3;
    ctx.beginPath(); ctx.moveTo(cxb, cyb - db); ctx.lineTo(cxb + db * 0.62, cyb); ctx.lineTo(cxb, cyb + db); ctx.lineTo(cxb - db * 0.62, cyb); ctx.closePath(); ctx.stroke();
    ctx.fillStyle = '#e8c27a';
    ctx.beginPath(); ctx.arc(cxb, cyb, Math.min(w, h) * 0.07, 0, 7); ctx.fill();
    ctx.restore();
  }
  function tileCanvas(tile, back) {
    var cv = document.createElement('canvas');
    if (back) { cv.width = 88; cv.height = 144; drawTileBack(cv.getContext('2d'), 2, 2, 84, 140); }
    else { cv.width = 236; cv.height = 118; drawTileFace(cv.getContext('2d'), tile[0], tile[1], 2, 2, 232, 114); }
    return cv;
  }

  /* ---------- chain layout on the cloth (original serpentine) ---------- */
  var endZones = [];
  function armRects(list, dirX, dirY, start, geo) {
    var u = geo.u, out = [], minX = geo.x + u * 0.5, maxX = geo.x + geo.w - u * 0.5;
    var x = start.x, y = start.y, dx = dirX;
    list.forEach(function (c) {
      var len = c.dbl ? u : u * 2;
      if ((dx > 0 && x + len > maxX) || (dx < 0 && x - len < minX)) {
        out.push({ c: c, cx: x + dx * u * 0.5, cy: y + dirY * u * 0.5, rot: !c.dbl, flip: dirY < 0 });
        x += dx * u; y += dirY * u * 2; dx = -dx;
        return;
      }
      out.push({ c: c, cx: x + dx * len / 2, cy: y, rot: c.dbl, flip: dx < 0 });
      x += dx * len;
    });
    return { rects: out, end: { x: x, y: y, dx: dx } };
  }
  function drawBoard(v) {
    var wrap = boardEl.parentElement;
    var W = wrap.clientWidth, H = wrap.clientHeight;
    if (!W || !H) return;
    var dpr = Math.min(2, window.devicePixelRatio || 1);
    if (boardEl.width !== Math.round(W * dpr) || boardEl.height !== Math.round(H * dpr)) {
      boardEl.width = Math.round(W * dpr); boardEl.height = Math.round(H * dpr);
    }
    var ctx = boardEl.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    /* baize: vignette, cloth speckle, brass inlay ring */
    var bg = ctx.createRadialGradient(W / 2, H / 2, 40, W / 2, H / 2, Math.max(W, H) * 0.72);
    bg.addColorStop(0, 'rgba(255,255,255,.07)'); bg.addColorStop(0.65, 'rgba(0,0,0,0)'); bg.addColorStop(1, 'rgba(0,0,0,.3)');
    ctx.fillStyle = bg; ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = 'rgba(255,240,210,.05)';
    for (var si = 0; si < 260; si++) {
      var sx = (si * 197.3) % W, sy = (si * 113.7) % H;
      ctx.fillRect(sx, sy, 1.6, 1.6);
    }
    ctx.strokeStyle = 'rgba(232,194,122,.22)'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.ellipse(W / 2, H / 2, W * 0.44, H * 0.4, 0, 0, 7); ctx.stroke();
    ctx.strokeStyle = 'rgba(232,194,122,.1)'; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.ellipse(W / 2, H / 2, W * 0.44 - 7, H * 0.4 - 7, 0, 0, 7); ctx.stroke();
    endZones = [];
    if (!v || !v.chain) {
      ctx.fillStyle = 'rgba(255,240,210,.75)';
      ctx.font = '800 15px system-ui,sans-serif';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.strokeStyle = 'rgba(255,240,210,.4)'; ctx.lineWidth = 2; ctx.setLineDash([7, 6]);
      ctx.beginPath(); ctx.roundRect(W / 2 - 52, H / 2 - 52, 104, 52, 8); ctx.stroke(); ctx.setLineDash([]);
      ctx.fillText('The first tile opens the line', W / 2, H / 2 + 34);
      return;
    }
    var u = Math.min(W / 13, H / 6, 42);
    var geo = { u: u, x: 14, w: W - 28 };
    var cx = W / 2, cy = H / 2;
    var c0 = v.chain, len0 = c0.dbl ? u : u * 2;
    var R = armRects(v.right, 1, 1, { x: cx + len0 / 2, y: cy }, geo);
    var L = armRects(v.left, -1, -1, { x: cx - len0 / 2, y: cy }, geo);
    var all = [{ c: c0, cx: cx, cy: cy, rot: c0.dbl, flip: false }].concat(L.rects, R.rects);
    all.forEach(function (r) {
      var a = r.c.inner, b = r.c.outer;
      if (r.flip) { var t = a; a = b; b = t; }
      ctx.save();
      ctx.translate(r.cx, r.cy);
      if (r.rot) ctx.rotate(Math.PI / 2);
      drawTileFace(ctx, a, b, -u, -u / 2, u * 2, u);
      ctx.restore();
    });
    /* glowing targets when the chosen tile fits both ends */
    if (sel && v.ends && myTurn()) {
      sidesFor(sel, v.ends).forEach(function (s) {
        var e = s === 'L' ? L.end : R.end;
        var x = e.x + e.dx * u, y = e.y;
        endZones.push({ s: s, x: x, y: y, r: u * 1.5 });
        var pulse = reduced ? 0.85 : 0.7 + Math.sin(performance.now() / 180) * 0.3;
        ctx.save();
        ctx.globalAlpha = pulse;
        ctx.strokeStyle = '#e8c27a'; ctx.lineWidth = 3; ctx.setLineDash([6, 5]);
        ctx.beginPath(); ctx.roundRect(x - u, y - u / 2 - 2, u * 2, u + 4, 7); ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = '#e8c27a';
        ctx.font = '900 ' + Math.max(12, u * 0.55) + 'px system-ui,sans-serif';
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText(String(s === 'L' ? v.ends[0] : v.ends[1]), x, y);
        ctx.restore();
      });
    }
    boardEl.setAttribute('aria-label', 'Domino chain, open ends ' + v.ends[0] + ' and ' + v.ends[1] +
      ', ' + (1 + v.left.length + v.right.length) + ' tiles on the table');
  }
  boardEl.addEventListener('click', function (e) {
    if (!sel || !myTurn()) return;
    var rect = boardEl.getBoundingClientRect();
    var x = e.clientX - rect.left, y = e.clientY - rect.top;
    for (var i = 0; i < endZones.length; i++) {
      var z = endZones[i];
      if (Math.hypot(x - z.x, y - z.y) < z.r) { playSelected(z.s); return; }
    }
  });

  /* ---------- rendering ---------- */
  function render() {
    var v = view(); if (!v) return;
    var n = names(), opp = 1 - v.viewer;
    /* opponent seat (backs only, faces revealed at round end) */
    opponentEl.innerHTML = '';
    var seat = document.createElement('div');
    seat.className = 'seat' + (v.turn === opp && v.phase === 'play' ? ' on' : '');
    seat.innerHTML = '<span class="who">' + MARKS[opp] + ' ' + n[opp] + ' · ' +
      v.counts[opp] + (v.counts[opp] === 1 ? ' tile' : ' tiles') + '</span>' +
      '<span class="backs"></span>' +
      (v.counts[opp] === 1 && v.phase === 'play' ? '<span class="last">LAST TILE</span>' : '');
    var backsEl = seat.querySelector('.backs');
    var shown = Math.min(v.counts[opp], 9);
    for (var k = 0; k < shown; k++) backsEl.appendChild(tileCanvas(null, true));
    opponentEl.appendChild(seat);

    drawBoard(v);

    /* boneyard */
    var turn = myTurn();
    var canDraw = turn && !canPlayHand(v.hand, v.ends) && v.boneN > 0;
    boneEl.disabled = v.boneN === 0;
    boneEl.classList.toggle('can-draw', !!canDraw);
    boneN.textContent = v.boneN + ' in boneyard';
    boneEl.setAttribute('aria-label', canDraw
      ? 'Draw a tile from the boneyard (' + v.boneN + ' left)'
      : 'Boneyard, ' + v.boneN + ' tiles. You can draw only with no playable tile.');

    /* hand */
    handEl.innerHTML = '';
    var hand = passOpen ? [] : v.hand;
    var count = passOpen ? v.counts[v.viewer] : hand.length;
    for (var i = 0; i < count; i++) {
      var btn = document.createElement('button');
      btn.type = 'button'; btn.className = 'tile'; btn.style.zIndex = i + 1;
      if (passOpen) {
        btn.appendChild(tileCanvas(null, true));
        btn.disabled = true;
        btn.setAttribute('aria-label', 'Hidden tile');
      } else {
        var t = hand[i], s = sidesFor(t, v.ends), ok = s.length > 0;
        btn.appendChild(tileCanvas(t, false));
        btn.dataset.a = t[0]; btn.dataset.b = t[1];
        if (turn && ok) btn.classList.add('playable');
        if (turn && !ok) btn.classList.add('dim');
        if (sel && sel[0] === t[0] && sel[1] === t[1]) btn.classList.add('selected');
        btn.setAttribute('aria-label', 'Tile ' + t[0] + ' and ' + t[1] +
          (t[0] === t[1] ? ', double' : '') +
          (turn ? (ok
            ? (s[0] === 'first' ? ', playable to open'
              : ', playable on the ' + s.map(function (x) { return x === 'L' ? 'left' : 'right'; }).join(' and ') + ' end')
            : ', does not fit') : ''));
        btn.addEventListener('click', (function (tile) {
          return function (e) { e.currentTarget.blur(); humanPlay(tile); };
        })(t));
      }
      handEl.appendChild(btn);
    }
    requestAnimationFrame(function () {
      var w = handEl.clientWidth, tw = handEl.firstChild ? handEl.firstChild.offsetWidth : 90;
      if (count > 1 && w) {
        var step = Math.min(tw - 8, Math.max(16, (w - tw - 4) / (count - 1)));
        handEl.style.setProperty('--overlap', (step - tw) + 'px');
      } else handEl.style.setProperty('--overlap', '0px');
    });
    handLabel.textContent = passOpen ? '' :
      MARKS[v.viewer] + ' ' + n[v.viewer] + ' · ' + v.counts[v.viewer] +
      (v.counts[v.viewer] === 1 ? ' tile' : ' tiles') + ' · ' + v.scores[v.viewer] + ' points';

    /* HUD, controls, hint */
    hudModeName.textContent = mode === 'cpu' ? 'vs Computer · ' + LEVELS[level]
      : mode === 'duo' ? '2 Players' : 'Online';
    hudTurn.textContent = v.phase !== 'play' ? (v.matchOver ? 'Match over' : 'Round over')
      : MARKS[v.turn] + ' ' + n[v.turn] + (turn ? ' — your turn' : ' to play');
    sbNameL.textContent = MARKS[v.viewer] + ' ' + n[v.viewer];
    sbNameR.textContent = MARKS[opp] + ' ' + n[opp];
    sbScoreL.textContent = v.scores[v.viewer];
    sbScoreR.textContent = v.scores[opp];
    sbLeft.classList.toggle('on', v.phase === 'play' && v.turn === v.viewer);
    sbRight.classList.toggle('on', v.phase === 'play' && v.turn === opp);
    hudScore.textContent = 'Round ' + (v.roundNo + 1) + ' · first to ' + TARGETS[v.targetIdx];
    hudEnds.textContent = v.ends ? 'Ends ' + v.ends[0] + ' · ' + v.ends[1] : 'No tile yet';
    var choosing = !!(sel && turn && v.ends);
    leftBtn.classList.toggle('hidden', !choosing);
    rightBtn.classList.toggle('hidden', !choosing);
    if (choosing) {
      leftBtn.textContent = '◀ Left end ' + v.ends[0];
      rightBtn.textContent = 'Right end ' + v.ends[1] + ' ▶';
    }
    var canPass = turn && !canPlayHand(v.hand, v.ends) && v.boneN === 0;
    passBtn.classList.toggle('hidden', !canPass);
    hintEl.textContent = v.phase !== 'play' ? ''
      : passOpen ? 'Hands stay hidden until the next player is ready'
      : choosing ? 'Tile ' + tileName(sel) + ' fits both ends — choose one'
      : turn ? (canPlayHand(v.hand, v.ends)
          ? (v.ends ? 'Tap a raised tile to play it' : 'Tap a tile to open the line')
          : v.boneN ? 'Nothing fits — tap the boneyard to draw' : 'Nothing fits and the boneyard is empty — pass')
      : mode === 'cpu' ? 'CPU is playing…'
      : mode === 'online' ? 'Waiting for your rival…'
      : 'Pass the device';
    if (v.last) resultEl.textContent = lastText();
  }

  /* ---------- human input ---------- */
  function humanPlay(tile) {
    if (!myTurn()) return;
    var v = view();
    var s = sidesFor(tile, v.ends);
    if (!s.length) {
      resultEl.textContent = 'That tile doesn’t fit — the ends are ' + v.ends[0] + ' and ' + v.ends[1] + '.';
      sBad(); return;
    }
    if (s[0] === 'first') { sendAction({ k: 'play', tile: tile, side: 'first' }); return; }
    if (s.length === 1 || v.ends[0] === v.ends[1]) { sendAction({ k: 'play', tile: tile, side: s[0] }); return; }
    sel = (sel && sel[0] === tile[0] && sel[1] === tile[1]) ? null : tile;
    render();
  }
  function playSelected(side) {
    if (!sel) return;
    var tile = sel; sel = null;
    sendAction({ k: 'play', tile: tile, side: side });
  }
  function sendAction(m) {
    if (mode === 'online' && mySlot === 1) {
      localLock = true; sel = null; render();
      if (!room.sendDirect(m, { reliable: true })) room.send(m.k, m);
      return;
    }
    var p = mode === 'duo' ? viewer : mySlot;
    if (m.k === 'play') applyPlay(p, m.tile, m.side);
    else if (m.k === 'draw') applyDraw(p);
    else if (m.k === 'pass') applyPass(p);
  }
  leftBtn.addEventListener('click', function (e) { e.currentTarget.blur(); playSelected('L'); });
  rightBtn.addEventListener('click', function (e) { e.currentTarget.blur(); playSelected('R'); });
  boneEl.addEventListener('click', function (e) {
    e.currentTarget.blur();
    if (!myTurn()) return;
    var v = view();
    if (canPlayHand(v.hand, v.ends)) {
      resultEl.textContent = 'You have a tile to play — raised tiles fit.';
      sBad(); return;
    }
    if (!v.boneN) { resultEl.textContent = 'The boneyard is empty — pass your turn.'; sBad(); return; }
    sendAction({ k: 'draw' });
  });
  passBtn.addEventListener('click', function (e) {
    e.currentTarget.blur();
    if (myTurn()) sendAction({ k: 'pass' });
  });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && fsElement()) return; // Esc esce dal fullscreen, niente pausa
    if (e.key === 'Escape' || e.key === 'p' || e.key === 'P') {
      if (panelOpen && paused) { hidePanel(); e.preventDefault(); return; }
      if (playing && !panelOpen && !passOpen) { pauseGame(); e.preventDefault(); }
      return;
    }
    if (!myTurn()) return;
    if (e.code === 'KeyD') { e.preventDefault(); boneEl.click(); return; }
    if (/^Digit[1-9]$/.test(e.code)) {
      var v = view(), t = v.hand[+e.code.slice(5) - 1];
      if (t) { e.preventDefault(); humanPlay(t); }
      return;
    }
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      var tiles = Array.prototype.slice.call(handEl.querySelectorAll('.tile:not([disabled])'));
      if (!tiles.length) return;
      var idx = tiles.indexOf(document.activeElement);
      idx = idx < 0 ? 0 : clamp(idx + (e.key === 'ArrowRight' ? 1 : -1), 0, tiles.length - 1);
      tiles[idx].focus(); e.preventDefault();
    }
  });

  /* ---------- panels / round over ---------- */
  var primaryFn = null, secondaryFn = null;
  function showPanel(eyebrow, title, text, primary, pf, secondary, sf) {
    $('ov-title').textContent = eyebrow;
    $('ov-name').textContent = title;
    $('ov-text').textContent = text;
    var p = $('ov-primary'), s = $('ov-secondary');
    p.textContent = primary; s.textContent = secondary;
    primaryFn = pf; secondaryFn = sf;
    /* pp-sec-dup: niente secondo pulsante uguale al primo */
    document.getElementById('ov-secondary').style.display = (!secondary || secondary === primary) ? 'none' : '';
    overlayEl.classList.remove('hidden'); panelOpen = true;
    p.focus();
  }
  function hidePanel() { overlayEl.classList.add('hidden'); panelOpen = false; paused = false; }
  $('ov-primary').addEventListener('click', function (e) { e.currentTarget.blur(); sClick(); if (primaryFn) primaryFn(); });
  $('ov-secondary').addEventListener('click', function (e) { e.currentTarget.blur(); sClick(); if (secondaryFn) secondaryFn(); });

  function roundOverPanel() {
    var v = view();
    if (!v || v.phase !== 'end' || panelOpen) return;
    var n = names(), e = v.roundEnd;
    if (!v.matchOver) {
      if (e.w >= 0 && isYou(e.w)) sWin(); else if (mode !== 'duo' && e.w >= 0) sLose();
      showPanel('Round ' + (v.roundNo + 1) + ' over',
        e.w < 0 ? 'Blocked: a tie, no points'
          : (e.blocked ? 'Blocked! ' : 'Domino! ') + n[e.w] + verb(e.w, ' scores ', ' score ') + e.pts,
        'Pips left: ' + n[0] + ' ' + e.p[0] + ' · ' + n[1] + ' ' + e.p[1] + '.\n' +
          n.map(function (nm, p) { return nm + ' ' + v.scores[p]; }).join(' · ') +
          ' — first to ' + TARGETS[v.targetIdx] + '.',
        'Next round', function () {
          hidePanel();
          if (mode === 'online' && mySlot === 1) {
            if (!room.sendDirect({ k: 'next' }, { reliable: true })) room.send('next', { k: 'next' });
            showPanel('First to ' + TARGETS[v.targetIdx], 'Next round…', 'Waiting for the next deal.',
              'Waiting…', function () {}, 'Leave match', openMenu);
          } else nextRound();
        },
        'Main menu', openMenu);
      return;
    }
    var mw = v.matchWinner;
    var youWon = mode === 'duo' ? null : isYou(mw);
    if (mode === 'cpu' && !counted) {
      counted = true;
      if (mw === 0) store('wins', (store('wins') || 0) + 1);
      updateRecord();
    }
    if (youWon) sWin(); else if (youWon === false) sLose();
    showPanel('Match over',
      mode === 'duo' ? n[mw] + ' wins the match!'
        : youWon ? 'You win the match!' : n[mw] + ' wins the match',
      'Final score ' + v.scores[0] + '–' + v.scores[1] + ' in ' + (v.roundNo + 1) +
        (v.roundNo === 0 ? ' round.' : ' rounds.') +
        (mode === 'online' ? '\nPlay again if your rival agrees too.' : ''),
      'Play again', function () {
        hidePanel();
        if (mode === 'online') requestRematch();
        else startLocal(mode, true);
      },
      'Main menu', openMenu);
  }

  /* ---------- pass the device (duo) ---------- */
  var passPlayer = 0;
  function passTo(p, text) {
    passPlayer = p; passOpen = true; sel = null;
    $('pass-name').textContent = names()[p];
    $('pass-text').textContent = text;
    passEl.classList.remove('hidden');
    render();
    $('pass-ready').focus();
  }
  $('pass-ready').addEventListener('click', function (e) {
    e.currentTarget.blur(); sClick();
    passOpen = false; viewer = passPlayer;
    passEl.classList.add('hidden');
    render();
  });
  $('pass-menu').addEventListener('click', function (e) {
    e.currentTarget.blur(); sClick(); openMenu();
  });

  /* ---------- online: host arbitrates (turn-based) ---------- */
  function snapshot() {
    return {
      seq: ++stateSeq,
      counts: S.hands.map(function (h) { return h.length; }),
      guestHand: S.hands[1], boneN: S.bone.length,
      chain: S.chain, left: S.left, right: S.right, ends: S.ends,
      turn: S.turn, scores: S.scores, roundNo: S.roundNo, phase: S.phase,
      roundEnd: S.roundEnd, matchOver: S.matchOver, matchWinner: S.matchWinner,
      /* the drawn tile is only for the player who drew it; both hands
         are revealed only once the round is over */
      last: S.last && S.last.kind === 'draw' && S.last.p !== 1
        ? { kind: 'draw', p: S.last.p, boneN: S.bone.length } : S.last,
      reveal: S.phase === 'end' ? S.hands : null, targetIdx: target
    };
  }
  function broadcast() { if (room) room.replaceState(snapshot()); }
  /* Firebase RTDB drops null and empty arrays/objects and stores arrays
     as numeric-keyed objects: normalize everything received in relay
     (left/right start empty, an emptied hand vanishes, reveal/ends are
     null) before rendering, or the guest crashes on the first tile. */
  function asArray(v) {
    if (Array.isArray(v)) return v;
    var out = [];
    if (v && typeof v === 'object') {
      Object.keys(v).forEach(function (k) {
        if (/^\d+$/.test(k)) out[Number(k)] = v[k];
      });
    }
    return out;
  }
  function asTiles(v) {
    return asArray(v).filter(function (t) { return t; }).map(function (t) {
      var a = asArray(t);
      return [a[0] | 0, a[1] | 0];
    });
  }
  function asArm(v) {
    return asArray(v).filter(function (c) { return c; }).map(function (c) {
      return { inner: c.inner | 0, outer: c.outer | 0, dbl: !!c.dbl };
    });
  }
  function asPair(v, dflt) {
    var a = asArray(v);
    return [typeof a[0] === 'number' ? a[0] : dflt, typeof a[1] === 'number' ? a[1] : dflt];
  }
  function normalizeSnapshot(snap) {
    var last = snap.last && typeof snap.last === 'object' ? snap.last : null;
    if (last && last.tile) last.tile = asTiles([last.tile])[0];
    var reveal = null;
    if (snap.reveal) {
      var r = asArray(snap.reveal);
      reveal = [asTiles(r[0]), asTiles(r[1])];
    }
    return {
      seq: snap.seq | 0,
      counts: asPair(snap.counts, 0),
      guestHand: asTiles(snap.guestHand),
      boneN: snap.boneN | 0,
      chain: snap.chain && typeof snap.chain === 'object'
        ? { inner: snap.chain.inner | 0, outer: snap.chain.outer | 0, dbl: !!snap.chain.dbl } : null,
      left: asArm(snap.left), right: asArm(snap.right),
      ends: snap.ends ? asPair(snap.ends, 0) : null,
      turn: snap.turn === 1 ? 1 : 0,
      scores: asPair(snap.scores, 0),
      roundNo: snap.roundNo | 0,
      phase: snap.phase === 'end' ? 'end' : 'play',
      roundEnd: snap.roundEnd && typeof snap.roundEnd === 'object'
        ? { w: typeof snap.roundEnd.w === 'number' ? snap.roundEnd.w : -1,
            pts: snap.roundEnd.pts | 0, blocked: !!snap.roundEnd.blocked,
            p: asPair(snap.roundEnd.p, 0) } : null,
      matchOver: !!snap.matchOver,
      matchWinner: typeof snap.matchWinner === 'number' ? snap.matchWinner : -1,
      last: last, reveal: reveal,
      targetIdx: typeof snap.targetIdx === 'number' ? snap.targetIdx : 0
    };
  }
  function hostReceive(m) {
    if (!room || !room.isHost || !S) return;
    if (m.k === 'play') applyPlay(1, asTiles([m.tile])[0], m.side);   // validates turn/tile/end
    else if (m.k === 'draw') applyDraw(1);
    else if (m.k === 'pass') applyPass(1);
    else if (m.k === 'next') { hidePanel(); nextRound(); }
    else if (m.k === 'again') { againPeer = true; checkRematch(); }
  }
  function applySnapshot(snap) {
    if (!snap || snap.seq <= appliedSeq) return;
    if (room && room.isHost) { appliedSeq = snap.seq; return; }  // host is authoritative
    snap = normalizeSnapshot(snap);
    var wasEnd = G && G.phase === 'end', wasMatch = G && G.matchOver;
    appliedSeq = snap.seq; G = snap; localLock = false; sel = null;
    if (snap.last && snap.last.kind === 'play') sTile();
    else if (snap.last && snap.last.kind === 'draw') sDraw();
    if (snap.phase === 'play' && panelOpen) hidePanel();   // next round / rematch started
    if (snap.phase === 'play') { againMe = false; againPeer = false; }
    render();
    if (snap.phase === 'end' && (!wasEnd || (snap.matchOver && !wasMatch))) {
      after(reduced ? 0.4 : 1.05, roundOverPanel);
    }
  }
  function requestRematch() {
    againMe = true;
    if (room) { if (!room.sendDirect({ k: 'again' }, { reliable: true })) room.send('again', { k: 'again' }); }
    showPanel('Match over', 'Rematch?', 'Waiting for your rival to accept the rematch…',
      'Waiting…', function () {}, 'Leave match', openMenu);
    checkRematch();
  }
  function checkRematch() {
    if (!room || !room.isHost || !againMe || !againPeer) return;
    againMe = false; againPeer = false;
    hidePanel(); counted = false; timers = []; sel = null;
    sessionFirst = 1 - sessionFirst;
    viewer = 0;
    resetMatch(sessionFirst);
    broadcast(); render();
    resultEl.textContent = 'New match — ' + lastText();
  }
  function startOnline(r) {
    room = r; mode = 'online'; mySlot = r.isHost ? 0 : 1; viewer = mySlot;
    playing = true; paused = false; counted = false; passOpen = false;
    localLock = false; sel = null;
    againMe = false; againPeer = false; timers = [];
    stateSeq = 0; appliedSeq = 0; G = null; waitingShown = false;
    sessionFirst = 0;
    lastPeerSeen = performance.now(); lastPeerBeat = 0; beatTimer = 0;
    store('played', (store('played') || 0) + 1);
    startEl.classList.add('hidden'); passEl.classList.add('hidden');
    stageEl.classList.remove('hidden'); hudModeEl.classList.remove('hidden'); scoreboardEl.classList.remove('hidden'); $('btn-pause').classList.remove('hidden');
    hidePanel();
    if (r.isHost) {
      resetMatch(0);
      broadcast(); render();
      resultEl.textContent = lastText();
    } else {
      resultEl.textContent = 'Shuffling the tiles…';
    }
    r.on('state', function (s) { lastPeerSeen = performance.now(); if (s) applySnapshot(s); });
    function onMsg(m) {
      if (!m || m.mine) return;
      lastPeerSeen = performance.now();
      var d = m.d || m;
      if (!d.k && m.type) d = { k: m.type, tile: d.tile, side: d.side };
      hostReceive(d);
    }
    r.on('event', onMsg);
    r.on('direct-message', onMsg);
    r.on('players-data', function (all) {
      Object.keys(all || {}).forEach(function (uid) {
        if (uid !== r.uid && all[uid] && all[uid].t && all[uid].t !== lastPeerBeat) {
          lastPeerBeat = all[uid].t; lastPeerSeen = performance.now();
        }
      });
    });
    r.on('player-left', function () { leftAlone('Your rival left the game.'); });
    r.on('closed', function (ev) { if (ev && ev.reason !== 'left') leftAlone('The game was closed.'); });
  }
  function leftAlone(text) {
    if (!playing || mode !== 'online') return;
    showPanel('Online', 'Game over', text, 'Main menu', openMenu, 'Main menu', openMenu);
  }
  function leaveOnline() {
    if (room) { var r = room; room = null; try { r.leave(); } catch (e) {} }
  }

  /* ---------- screens ---------- */
  function startLocal(m, swapFirst) {
    leaveOnline();
    mode = m; playing = true; paused = false; counted = false; timers = [];
    passOpen = false; sel = null;
    sessionFirst = swapFirst ? 1 - sessionFirst : 0;
    store('played', (store('played') || 0) + 1);
    startEl.classList.add('hidden'); passEl.classList.add('hidden');
    stageEl.classList.remove('hidden'); hudModeEl.classList.remove('hidden'); scoreboardEl.classList.remove('hidden'); $('btn-pause').classList.remove('hidden');
    hidePanel();
    resetMatch(sessionFirst);
    viewer = m === 'duo' ? S.turn : 0;
    render();
    resultEl.textContent = lastText();
    if (m === 'duo') passTo(S.turn, resultEl.textContent);
    else maybeCpu();
  }
  function openMenu() {
    leaveOnline();
    playing = false; paused = false; passOpen = false; sel = null; timers = [];
    hidePanel(); passEl.classList.add('hidden');
    stageEl.classList.add('hidden'); hudModeEl.classList.add('hidden'); scoreboardEl.classList.add('hidden'); pingEl.classList.add('hidden'); $('btn-pause').classList.add('hidden');
    startEl.classList.remove('hidden');
    updateRecord();
  }
  function pauseGame() {
    if (!playing || panelOpen || passOpen) return;
    var v = view(); if (!v || v.phase !== 'play') return;
    if (mode === 'online') {
      showPanel('Paused', 'Dominoes', 'Online games keep going — your rival can still play.',
        'Resume', hidePanel, 'Leave game', openMenu);
    } else {
      paused = true;
      showPanel('Paused', 'Dominoes', names().map(function (nm, p) { return nm + ' ' + v.scores[p]; }).join(' · ') + ' — ' + hudScore.textContent.toLowerCase() + (v.ends ? ' · ends ' + v.ends[0] + ' · ' + v.ends[1] : '') + '.',
        'Resume', hidePanel, 'Main menu', openMenu);
    }
  }
  function updateRecord() {
    var wins = store('wins') || 0, played = store('played') || 0;
    recordEl.textContent = played
      ? 'Matches played ' + played + ' · won vs Computer ' + wins
      : '';
  }

  /* fullscreen: red button inside the game, also in the menu.
     iPhone Safari has no element fullscreen: button hidden there,
     and hidden again if a request is refused (iframe). */
  var btnFs = $('btn-fullscreen');
  function fsElement() { return document.fullscreenElement || document.webkitFullscreenElement || null; }
  function fsSupported() {
    var el = document.documentElement;
    return !!((document.fullscreenEnabled || document.webkitFullscreenEnabled) &&
              (el.requestFullscreen || el.webkitRequestFullscreen));
  }
  function syncFs() { btnFs.setAttribute('aria-label', fsElement() ? 'Exit fullscreen' : 'Enter fullscreen'); }
  if (!fsSupported()) btnFs.classList.add('hidden');
  document.addEventListener('fullscreenchange', syncFs);
  document.addEventListener('webkitfullscreenchange', syncFs);
  btnFs.addEventListener('click', function (e) {
    e.currentTarget.blur(); sClick();
    try {
      var pr;
      if (fsElement()) pr = document.exitFullscreen ? document.exitFullscreen() : document.webkitExitFullscreen();
      else {
        var el = document.documentElement;
        pr = el.requestFullscreen ? el.requestFullscreen() : el.webkitRequestFullscreen();
      }
      if (pr && pr.catch) pr.catch(function () { btnFs.classList.add('hidden'); });
    } catch (err) { btnFs.classList.add('hidden'); }
  });
  /* mini ping bottom-left, online only, real direct-link RTT only
     (turn-based relay has no honest measure, so it stays hidden) */
  var pingTimer = 0;
  function pollPing(dt) {
    if (mode !== 'online' || !room || !playing) { pingEl.classList.add('hidden'); return; }
    pingTimer -= dt;
    if (pingTimer > 0) return;
    pingTimer = 2;
    if (!room.netStats) return;
    room.netStats().then(function (s) {
      if (mode !== 'online' || !playing || !s || s.rtt == null) { pingEl.classList.add('hidden'); return; }
      pingMsEl.textContent = s.rtt + ' ms';
      pingEl.className = s.rtt <= 100 ? '' : s.rtt <= 200 ? 'warn' : 'bad';
    }).catch(function () { pingEl.classList.add('hidden'); });
  }

  function segGroup(selector, attr, current, apply) {
    document.querySelectorAll(selector).forEach(function (b) {
      var val = +b.dataset[attr];
      b.setAttribute('aria-pressed', String(val === current));
      b.classList.toggle('on', val === current);
      b.addEventListener('click', function () {
        apply(val); sClick();
        document.querySelectorAll(selector).forEach(function (x) {
          var xv = +x.dataset[attr];
          x.classList.toggle('on', xv === val);
          x.setAttribute('aria-pressed', String(xv === val));
        });
        b.blur();
      });
    });
  }
  segGroup('.seg-btn.lvl', 'level', level, function (v) { level = v; store('level', v); });
  segGroup('.seg-btn.tgt', 'target', target, function (v) { target = v; store('target', v); });
  $('btn-cpu').addEventListener('click', function (e) { e.currentTarget.blur(); sClick(); startLocal('cpu'); });
  $('btn-duo').addEventListener('click', function (e) { e.currentTarget.blur(); sClick(); startLocal('duo'); });
  $('btn-online').addEventListener('click', function (e) {
    e.currentTarget.blur(); sClick();
    if (!window.PewPlayLobby) return;
    window.PewPlayLobby.open({ game: GAME_ID, max: 2, title: 'Play online', gameTitle: 'Dominoes', onReady: startOnline, onCancel: openMenu });
  });
  $('btn-pause').addEventListener('click', function (e) { e.currentTarget.blur(); pauseGame(); });
  var soundBtn = $('btn-sound');
  function syncSound() {
    soundBtn.setAttribute('aria-pressed', String(!muted));
    soundBtn.setAttribute('aria-label', muted ? 'Sound off' : 'Sound on');
  }
  soundBtn.addEventListener('click', function (e) {
    e.currentTarget.blur(); muted = !muted; store('muted', muted); syncSound();
    if (!muted) sClick();
  });
  syncSound(); updateRecord();
  $('btn-pause').classList.add('hidden');
  window.addEventListener('resize', function () { if (playing) render(); });

  document.addEventListener('visibilitychange', function () {
    if (document.hidden) {
      hiddenSince = performance.now();
      if (playing && mode !== 'online' && !panelOpen && !passOpen) pauseGame();
    } else hiddenSince = 0;
  });
  window.addEventListener('pagehide', leaveOnline);

  /* ---------- main loop: timers + online heartbeat ---------- */
  var last = performance.now();
  function frame(now) {
    requestAnimationFrame(frame);
    var dt = Math.min(0.1, (now - last) / 1000); last = now;
    if (playing && (!paused || mode === 'online')) {
      for (var i = timers.length - 1; i >= 0; i--) {
        timers[i].t -= dt;
        if (timers[i].t <= 0) { var fn = timers[i].fn; timers.splice(i, 1); fn(); }
      }
    }
    if (playing && sel && !reduced) drawBoard(view());
    pollPing(dt);
    if (mode === 'online' && room && playing) {
      beatTimer -= dt;
      if (beatTimer <= 0) { beatTimer = 2; try { room.setMine({ t: Date.now() }); } catch (e) {} }
      var v = view();
      var silent = (now - lastPeerSeen) / 1000;
      if (silent > 30 && v && v.phase === 'play') { leftAlone('Your rival lost the connection or closed the game.'); lastPeerSeen = now; }
      else if (silent > 9 && !panelOpen && v && v.phase === 'play' && !waitingShown) {
        waitingShown = true;
        showPanel('Online', 'Waiting…', 'Waiting for your rival…', 'Keep waiting', hidePanel, 'Leave game', openMenu);
      }
      if (silent <= 9) waitingShown = false;
      if (hiddenSince && now - hiddenSince > 15000) openMenu();
    }
  }
  resetMatch(0);
  playing = false;
  requestAnimationFrame(frame);
})();
