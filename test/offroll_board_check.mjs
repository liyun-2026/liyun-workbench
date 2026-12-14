/**
 * 看板端「不再出现这三人」验收（只读）
 *   node test/offroll_board_check.mjs
 * 走真机路径 ?board=1&bmode=…，把 dash / night / exam 三块屏各渲染一遍，
 * 在整块看板 DOM 的可见文字里找这三个名字。
 */
import { spawn } from 'node:child_process';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

for (const k of ['HTTP_PROXY','HTTPS_PROXY','http_proxy','https_proxy','ALL_PROXY','all_proxy']) delete process.env[k];
process.env.NO_PROXY = '*';

const BASE = 'https://liyun2026.top';
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const GONE = ['侯雅茹', '林紫莹', '郭金涵'];
const sleep = ms => new Promise(r => setTimeout(r, ms));
const jf = u => fetch(u, { signal: AbortSignal.timeout(20000) });
async function waitFor(fn, t = 60) { for (let i = 0; i < t; i++) { try { const v = await fn(); if (v) return v; } catch {} await sleep(500); } throw new Error('no chrome'); }

class Cdp {
  constructor(ws){ this.ws = ws; this.id = 0; this.w = {}; this.e = {}; }
  static async conn(u){
    const ws = new WebSocket(u);
    await new Promise((r, j) => { ws.onopen = r; ws.onerror = () => j(new Error('ws')); });
    const c = new Cdp(ws);
    ws.onmessage = ev => { const m = JSON.parse(ev.data);
      if (m.id && c.w[m.id]) { const { res, rej } = c.w[m.id]; delete c.w[m.id]; m.error ? rej(new Error(m.error.message)) : res(m.result); }
      else if (m.method && c.e[m.method]) c.e[m.method].forEach(f => f(m.params)); };
    return c;
  }
  send(m, p = {}){ const id = ++this.id; this.ws.send(JSON.stringify({ id, method: m, params: p })); return new Promise((res, rej) => this.w[id] = { res, rej }); }
  once(m){ return new Promise(res => { const s = this.e[m] || new Set(); const fn = p => { s.delete(fn); res(p); }; s.add(fn); this.e[m] = s; }); }
  async eval(x){
    const r = await this.send('Runtime.evaluate', { expression: x, awaitPromise: true, returnByValue: true, timeout: 240000 });
    if (r.exceptionDetails) throw new Error('页面报错：' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text));
    return r.result.value;
  }
}

let chrome;
try {
  const profile = await mkdtemp(path.join(tmpdir(), 'ob-'));
  chrome = spawn(CHROME, ['--headless=new','--no-sandbox','--disable-gpu','--disable-dev-shm-usage',
    '--remote-debugging-port=5611', `--user-data-dir=${profile}`, '--no-first-run', '--no-proxy-server', 'about:blank'], { stdio: 'ignore' });
  const t = await waitFor(async () => { const l = await (await jf('http://127.0.0.1:5611/json/list')).json(); return l.find(x => x.type === 'page' && x.webSocketDebuggerUrl); });
  const c = await Cdp.conn(t.webSocketDebuggerUrl);
  await c.send('Runtime.enable'); await c.send('Page.enable');
  await c.send('Emulation.setDeviceMetricsOverride', { width: 1920, height: 1080, deviceScaleFactor: 1, mobile: false });

  const ld = c.once('Page.loadEventFired');
  await c.send('Page.navigate', { url: BASE + '/?nosw=1' }); await ld; await sleep(2800);
  await c.eval(`(async()=>{
    if(!Auth.mode) await Auth.probe();
    document.getElementById('gUser').value='谢一鸣';
    document.getElementById('gPass').value='xym200627';
    await Auth.submit();
    for(let i=0;i<40;i++){ await new Promise(r=>setTimeout(r,300)); if(Auth.role&&Auth.role()==='super') break; }
    return 1;
  })()`);

  const out = await c.eval(`(async()=>{
    const gone = ${JSON.stringify(GONE)};
    Board.enter();
    await new Promise(r=>setTimeout(r,1500));
    const res = {};
    for (const m of ['dash','night','exam']){
      Board.setMode(m);
      await new Promise(r=>setTimeout(r,1500));
      try{ if(m==='dash'&&Board.paintDash) Board.paintDash(true); }catch(e){}
      const txt = (document.getElementById('page-board')||document.body).textContent || '';
      res[m] = { has: gone.filter(n=>txt.includes(n)), len: txt.length,
                 head: txt.replace(/\\s+/g,' ').trim().slice(0, 60) };
    }
    res.realStu = Util.realStudents().length;
    res.mode = Board.mode();
    return res;
  })()`);

  console.log('真学员：', out.realStu, '| 当前看板模式：', out.mode);
  let bad = 0;
  for (const m of ['dash','night','exam']) {
    const r = out[m];
    const pass = r.has.length === 0;
    if (!pass) bad++;
    console.log((pass ? '  ✓ ' : '  ✗ ') + m.padEnd(5) + ' 屏不含三人' + (pass ? '' : ' → 出现：' + r.has.join('、')) + '   [' + r.head + ']');
  }
  console.log(`\n${3 - bad}/3 通过` + (bad ? ' ❌' : ' ✅'));
  if (bad) process.exitCode = 1;
} finally { try { chrome && chrome.kill(); } catch {} }
