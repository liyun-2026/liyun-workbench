/**
 * 实测看板端渲染出的班分（与教务端 Quant.score 对照）
 *   node test/board_score_probe.mjs [clsName]
 */
import { spawn } from 'node:child_process';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

for (const k of ['HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy', 'ALL_PROXY', 'all_proxy']) delete process.env[k];
process.env.NO_PROXY = '*';
const BASE = 'https://liyun2026.top';
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const jfetch = (u, o = {}) => fetch(u, { ...o, signal: AbortSignal.timeout(20000) });
async function waitFor(fn, { tries = 60, gap = 500, what = '目标' } = {}) {
  for (let i = 0; i < tries; i++) { try { const v = await fn(); if (v) return v; } catch {} await sleep(gap); }
  throw new Error('等不到' + what);
}
class Cdp {
  constructor(ws){ this.ws = ws; this.id = 0; this.waiting = new Map(); this.events = new Map(); }
  static async connect(url){
    const ws = new WebSocket(url);
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('CDP 连不上')); });
    const c = new Cdp(ws);
    ws.onmessage = ev => { const m = JSON.parse(ev.data);
      if (m.id && c.waiting.has(m.id)) { const { res, rej } = c.waiting.get(m.id); c.waiting.delete(m.id); m.error ? rej(new Error(m.error.message)) : res(m.result); }
      else if (m.method && c.events.has(m.method)) c.events.get(m.method).forEach(f => f(m.params)); };
    return c;
  }
  send(method, params = {}){ const id = ++this.id; this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((res, rej) => this.waiting.set(id, { res, rej })); }
  once(method){ return new Promise(res => { const set = this.events.get(method) || new Set(); const fn = p => { set.delete(fn); res(p); }; set.add(fn); this.events.set(method, set); }); }
  async eval(expr, timeout = 120000){ const r = await this.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true, timeout });
    if (r.exceptionDetails) throw new Error('页面报错：' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text)); return r.result.value; }
}

let chrome;
try {
  const profile = await mkdtemp(path.join(tmpdir(), 'bsp-chrome-'));
  chrome = spawn(CHROME, ['--headless=new', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage',
    '--remote-debugging-port=5478', '--window-size=1920,1080', `--user-data-dir=${profile}`, '--no-first-run',
    '--no-default-browser-check', '--disable-extensions', '--no-proxy-server', 'about:blank'], { stdio: 'ignore' });
  const target = await waitFor(async () => { const l = await (await jfetch('http://127.0.0.1:5478/json/list')).json(); return l.find(t => t.type === 'page' && t.webSocketDebuggerUrl); }, { what: 'Chrome', tries: 40 });
  const cdp = await Cdp.connect(target.webSocketDebuggerUrl);
  await cdp.send('Runtime.enable'); await cdp.send('Page.enable');
  const loaded = cdp.once('Page.loadEventFired');
  await cdp.send('Page.navigate', { url: `${BASE}/?nosw=1` }); await loaded;
  await sleep(2600);
  await cdp.eval(`(async () => {
    if (!Auth.mode) await Auth.probe();
    document.getElementById('gUser').value = '谢一鸣';
    document.getElementById('gPass').value = 'xym200627';
    await Auth.submit();
    await new Promise(r => setTimeout(r, 3000));
  })()`);
  await cdp.eval(`(async () => { for (let i=0;i<3;i++){ try{ await Sync.pull(true);}catch(e){} await new Promise(r=>setTimeout(r,1500)); } })()`);

  const sys = await cdp.eval(`Util.realClasses().map(c => ({ id: c.id, name: c.name, score: Quant.score(c.id), all: Quant.scoreAll(c.id) }))`);
  /* 真实走一遍看板屏 */
  const lb = cdp.once('Page.loadEventFired');
  await cdp.send('Page.navigate', { url: `${BASE}/?board=1&bmode=dash&nosw=1` }); await lb;
  await sleep(4000);
  const r = await cdp.eval(`(async () => {
    await new Promise(r => setTimeout(r, 1500));
    const dom = [];
    document.querySelectorAll('.bd-q').forEach(el => {
      const n = el.querySelector('.bd-q-n'), v = el.querySelector('.bd-q-v');
      if (n && v) dom.push({ name: (n.textContent||'').trim(), v: (v.textContent||'').trim(),
                             rest: (el.querySelector('.bd-q-rest') || {}).textContent || '',
                             why: (el.querySelector('.bd-q-w2') || {}).textContent || '' });
    });
    return { dom, hasBoard: !!document.querySelector('.bd-q'), mode: (document.body.dataset.bmode||''),
             swv: (Store.get('_swv')||''), html: document.querySelector('.bd-q') ? '' : document.body.innerText.slice(0,200) };
  })()`);
  r.sys = sys;
  console.log('教务/系统侧 (Quant.score)：');
  r.sys.forEach(s => console.log('  ' + s.name + '  本周=' + s.score + '   全期=' + s.all));
  console.log('看板 DOM 实测：' + (r.dom.length ? '' : '（没抓到 .bd-q，看板未渲染）'));
  r.dom.forEach(d => console.log('  ' + d.name + '  ' + d.v + '    ' + (d.rest || '').replace(/\s+/g, ' ').trim()));
} finally { try { chrome && chrome.kill(); } catch {} }
