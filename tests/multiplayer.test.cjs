// Automated multiplayer test (two simulated remote users, relay path).
// Run: node tests/multiplayer.test.cjs [--delay ms] [--jitter ms] [--duplicate 0..1] [--seed n]
// See tests/README.md.
// dominoes online relay, finto Firebase semantica RTDB vera, diretto off.
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path'), http = require('http');
const root = path.join(__dirname, '..');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.json': 'application/json' };
const server = http.createServer((req, res) => {
  let p = decodeURIComponent(req.url.split('?')[0]); if (p === '/') p = '/index.html';
  fs.readFile(path.join(root, p), (e, d) => { if (e) { res.writeHead(404); res.end(); } else { res.writeHead(200, { 'Content-Type': types[path.extname(p)] || 'text/plain' }); res.end(d); } });
});
const sleep = ms => new Promise(r => setTimeout(r, ms));
const logs = [];
(async () => {
  await new Promise(r => server.listen(0, r));
  const url = 'http://127.0.0.1:' + server.address().port + '/index.html';
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 900, height: 650 }, reducedMotion: 'reduce' });
  const fake = fs.readFileSync(path.join(__dirname, 'fake-firebase.js'), 'utf8');
  await ctx.addInitScript(() => {
    delete window.RTCPeerConnection;
    window.requestAnimationFrame = cb => setTimeout(() => cb(performance.now()), 100);
    window.__msgs = [];
    try { const bc = new BroadcastChannel('fakefb'); bc.onmessage = m => { try { const s = JSON.stringify(m.data); if (s.includes('"guestHand"') || s.includes('"counts"')) window.__msgs.push(s); } catch (e) {} }; } catch (e) {}
    try { localStorage.setItem('dominoes:muted', 'true'); localStorage.setItem('dominoes:target', '0'); } catch (e) {}
  });
  const __arg=(n,d)=>{const i=process.argv.indexOf('--'+n);return i>=0?+process.argv[i+1]:d;};
  await ctx.addInitScript(o=>{window.__FAKE_FB__=o;},{delay:__arg('delay',0),jitter:__arg('jitter',0),duplicate:__arg('duplicate',0),seed:__arg('seed',12345)});
  await ctx.route('https://www.gstatic.com/firebasejs/**', r => r.fulfill({ status: 200, contentType: 'text/javascript', headers: { 'Access-Control-Allow-Origin': '*' }, body: fake }));
  async function mkPage(name) {
    const p = await ctx.newPage();
    p.on('console', m => { if ((m.type() === 'error' || m.type() === 'warning') && !/AudioContext/.test(m.text())) logs.push(name + ' console.' + m.type() + ': ' + m.text()); });
    p.on('pageerror', e => logs.push(name + ' PAGEERROR: ' + e.message + (e.stack ? ' | ' + e.stack.split('\n').slice(0, 3).join(' ') : '')));
    await p.goto(url);
    return p;
  }
  const host = await mkPage('HOST'), guest = await mkPage('GUEST');
  const pages = [host, guest];
  await sleep(500);
  await host.click('#btn-online');
  await host.waitForSelector('.ppl-btn.primary', { timeout: 20000 });
  await host.click('.ppl-btn.primary');
  await host.waitForSelector('.ppl-code', { timeout: 30000 });
  const code = (await host.$eval('.ppl-code', e => e.textContent)).trim();
  console.log('CODE', code);
  await guest.click('#btn-online');
  await guest.waitForSelector('.ppl-box .ppl-btn', { timeout: 20000 });
  const btns = await guest.$$('.ppl-box .ppl-btn');
  await btns[1].click();
  await guest.fill('.ppl-input', code);
  await guest.keyboard.press('Enter');
  await sleep(3500);
  const info = async p => p.evaluate(() => ({
    result: document.getElementById('result').textContent,
    hud: document.getElementById('hud-score').textContent,
    turn: document.getElementById('hud-turn').textContent,
    ends: document.getElementById('hud-ends').textContent,
    hint: document.getElementById('hint').textContent,
    hand: document.querySelectorAll('#hand .tile').length,
    playable: document.querySelectorAll('#hand .tile.playable').length,
    aria: document.getElementById('board').getAttribute('aria-label'),
    panel: !document.getElementById('overlay').classList.contains('hidden'),
    title: document.getElementById('ov-title').textContent,
    name: document.getElementById('ov-name').textContent,
    primary: document.getElementById('ov-primary').textContent,
    msgs: (window.__msgs || []).length,
  }));
  const show = async label => console.log(label, 'HOST', JSON.stringify(await info(host)), 'GUEST', JSON.stringify(await info(guest)));
  await show('join');

  async function privacyCheck(label) {
    const res = await guest.evaluate(() => {
      let snaps = 0, leak = 0;
      for (const raw of window.__msgs) {
        let m; try { m = JSON.parse(raw); } catch (e) { continue; }
        const v = m && m.v;
        if (v && typeof v === 'object' && 'counts' in v && 'seq' in v) {
          snaps++;
          if ('hands' in v || 'bone' in v) leak++;
          if ('reveal' in v && v.phase !== 'end') leak++;
          if (v.last && v.last.kind === 'draw' && v.last.p === 0 && 'tile' in v.last) leak++;
        }
      }
      return { snaps, leak };
    });
    console.log('PRIVACY', label, JSON.stringify(res));
    return res;
  }
  async function latestSnap() {
    return guest.evaluate(() => {
      for (let i = window.__msgs.length - 1; i >= 0; i--) {
        try { const m = JSON.parse(window.__msgs[i]); const v = m && m.v;
          if (v && typeof v === 'object' && 'counts' in v && 'seq' in v)
            return { seq: v.seq, phase: v.phase, turn: v.turn, matchOver: !!v.matchOver,
              scores: v.scores, counts: v.counts, boneN: v.boneN, roundNo: v.roundNo,
              hasGuestHand: 'guestHand' in v, hasLeft: 'left' in v, hasRight: 'right' in v,
              hasChain: 'chain' in v, hasEnds: 'ends' in v, hasReveal: 'reveal' in v };
        } catch (e) {}
      }
      return null;
    });
  }
  // one bot action on the actor page: choose end > play tile > draw > pass
  async function act(page) {
    return page.evaluate(() => {
      const vis = id => { const e = document.getElementById(id); return e && !e.classList.contains('hidden'); };
      if (vis('btn-left')) { document.getElementById('btn-left').click(); return 'choose-left'; }
      const t = document.querySelector('#hand .tile.playable');
      if (t) { t.click(); return 'play ' + t.getAttribute('aria-label'); }
      if (vis('btn-pass')) { document.getElementById('btn-pass').click(); return 'pass'; }
      const bone = document.getElementById('boneyard');
      if (bone && !bone.disabled) { bone.click(); return 'draw'; }
      return null;
    });
  }
  async function playMatch(label) {
    let actions = 0, lastSeq = -1, lastProgress = Date.now(), rounds = 0;
    for (let step = 0; step < 900; step++) {
      const snap = await latestSnap();
      if (!snap) { await sleep(400); continue; }
      if (snap.seq !== lastSeq) { lastSeq = snap.seq; lastProgress = Date.now(); }
      if (snap.phase === 'end') {
        const h = await info(host), g = await info(guest);
        if (snap.matchOver) {
          if (h.panel && g.panel && /Play again/.test(h.primary) && /Play again/.test(g.primary)) {
            await show(label + ' over');
            console.log(label, 'match over, actions', actions, 'snap', JSON.stringify(snap));
            return { ok: true, matchOver: true, scores: snap.scores };
          }
        } else if (h.panel && /Next round/.test(h.primary)) {
          rounds++; console.log(label, 'round end -> next, snap', JSON.stringify(snap));
          await host.click('#ov-primary'); actions++;
          await sleep(600); continue;
        }
        await sleep(400);
      } else {
        const clicked = await act(pages[snap.turn]);
        if (clicked) { actions++; if (actions % 25 === 0) console.log(label, 'actions', actions, clicked, 'snap', JSON.stringify(snap)); }
        await sleep(300);
      }
      if (Date.now() - lastProgress > 30000) {
        await guest.screenshot({ path: 'dominoes-stuck-guest.png' }); await host.screenshot({ path: 'dominoes-stuck-host.png' });
        await show(label + ' STUCK'); console.log(label, 'snap', JSON.stringify(snap), 'actions', actions);
        return { ok: false };
      }
    }
    await show(label + ' end-loop');
    return { ok: false };
  }

  const r1 = await playMatch('match1');
  console.log('match1', JSON.stringify(r1));
  const priv1 = await privacyCheck('after-match1');
  let r2 = { ok: false };
  if (r1.ok && r1.matchOver) {
    await host.click('#ov-primary'); await sleep(800);
    await guest.click('#ov-primary'); await sleep(2500);
    await show('rematch');
    r2 = await playMatch('match2-rematch');
    console.log('match2', JSON.stringify(r2));
  }
  const priv2 = await privacyCheck('final');
  console.log('--- ERROR LOGS (' + logs.length + ') ---');
  logs.slice(0, 15).forEach(l => console.log(l));
  await browser.close(); server.close();
  process.exit(logs.length || !r1.ok || !r2.ok || priv1.leak || priv2.leak || !priv2.snaps ? 2 : 0);
})().catch(e => { console.error('SCRIPT FAIL', e.message); logs.slice(0, 15).forEach(l => console.log(l)); process.exit(1); });
