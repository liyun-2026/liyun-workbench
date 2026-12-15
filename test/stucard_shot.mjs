/**
 * 学生端首页「我的成绩」卡（纪念版）真机验收截图
 *   node test/stucard_shot.mjs [user] [pass] [outPng]
 * 只读：真登录学生账号 → 学生端首页 → 截 #stuScoreCard（390 宽 × dSF 2）。
 */
import { spawn } from 'node:child_process';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
for (const k of ['HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy', 'ALL_PROXY', 'all_proxy']) delete process.env[k];
process.env.NO_PROXY = '*';
const BASE = 'https://liyun2026.top';
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const USER = process.argv[2] || 'kq05-19', PASS = process.argv[3] || 'by611017';
const OUT = process.argv[4] || '/tmp/stucard.png';
const VW = +(process.env.VW || 390), VH = +(process.env.VH || 1600);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const jf = u => fetch(u, { signal: AbortSignal.timeout(20000) });
async function waitFor(fn, t = 60) { for (let i = 0; i < t; i++) { try { const v = await fn(); if (v) return v; } catch { } await sleep(500); } throw new Error('no chrome'); }
class Cdp {
  constructor(ws) { this.ws = ws; this.id = 0; this.w = {}; this.e = {}; }
  static async conn(u) { const ws = new WebSocket(u); await new Promise((r, j) => { ws.onopen = r; ws.onerror = () => j(new Error('x')); });
    const c = new Cdp(ws); ws.onmessage = ev => { const m = JSON.parse(ev.data);
      if (m.id && c.w[m.id]) { const { res, rej } = c.w[m.id]; delete c.w[m.id]; m.error ? rej(new Error(m.error.message)) : res(m.result); }
      else if (m.method && c.e[m.method]) c.e[m.method].forEach(f => f(m.params)); }; return c; }
  send(m, p = {}) { const id = ++this.id; this.ws.send(JSON.stringify({ id, method: m, params: p })); return new Promise((res, rej) => this.w[id] = { res, rej }); }
  once(m) { return new Promise(res => { const s = this.e[m] || new Set(); const fn = p => { s.delete(fn); res(p); }; s.add(fn); this.e[m] = s; }); }
  async eval(x) { const r = await this.send('Runtime.evaluate', { expression: x, awaitPromise: true, returnByValue: true, timeout: 180000 });
    if (r.exceptionDetails) throw new Error('页面报错：' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text)); return r.result.value; }
}
let chrome;
try {
  const profile = await mkdtemp(path.join(tmpdir(), 'sc-'));
  chrome = spawn(CHROME, ['--headless=new', '--no-sandbox', '--disable-gpu', '--hide-scrollbars', '--remote-debugging-port=5581', `--user-data-dir=${profile}`, '--no-first-run', '--no-proxy-server', 'about:blank'], { stdio: 'ignore' });
  const t = await waitFor(async () => { const l = await (await jf('http://127.0.0.1:5581/json/list')).json(); return l.find(x => x.type === 'page' && x.webSocketDebuggerUrl); });
  const c = await Cdp.conn(t.webSocketDebuggerUrl);
  await c.send('Runtime.enable'); await c.send('Page.enable');
  await c.send('Emulation.setDeviceMetricsOverride', { width: VW, height: VH, deviceScaleFactor: 2, mobile: VW < 700 });
  const ld = c.once('Page.loadEventFired');
  await c.send('Page.navigate', { url: BASE + '/?nosw=1' }); await ld; await sleep(2500);

  const login = await c.eval(`(async()=>{
    if(!Auth.mode) await Auth.probe();
    document.getElementById('gUser').value=${JSON.stringify(USER)};
    document.getElementById('gPass').value=${JSON.stringify(PASS)};
    await Auth.submit();
    await new Promise(r=>setTimeout(r,5500));
    return { mode:Auth.mode, sid:Auth.studentId()||'', role:Auth.role()||'' };
  })()`);
  console.log('登录：', login);
  if (!login.sid) throw new Error('没登上学生账号');

  const info = await c.eval(`(async()=>{
    if (window.App && App.go) App.go('stuHome');
    await new Promise(r=>setTimeout(r,1500));
    /* 遮罩会压暗并挡住卡 —— 截图一律先收干净 */
    document.querySelectorAll('.mask,.modal,.gate,.picker,#devGate').forEach(e=>{e.classList.remove('on');e.style.display='none';});
    const card = document.getElementById('stuScoreCard');
    const r = card ? card.getBoundingClientRect() : null;
    return { shown: card ? getComputedStyle(card).display : 'no-card',
      x: r ? Math.round(r.left+scrollX) : 0, y: r ? Math.round(r.top+scrollY) : 0,
      w: r ? Math.round(r.width) : 0, h: r ? Math.round(r.height) : 0,
      txt: card ? card.innerText.replace(/\\s+/g,' ').trim() : '' };
  })()`);
  console.log('卡片：', JSON.stringify(info));
  if (!info.w) throw new Error('学生端没有成绩卡（这场没分？）');

  /* 视口高度撑到 1600 再截：captureBeyondViewport 在移动模拟下会把视口外渲染成空白 */
  await c.send('Emulation.setDeviceMetricsOverride', { width: VW, height: VH, deviceScaleFactor: 2, mobile: VW < 700 });
  await sleep(700);
  /* 改视口后设备门（.gate/.mask）可能又弹回来 → 再收一次 */
  await c.eval(`document.querySelectorAll('.mask,.modal,.gate,.picker,#devGate').forEach(e=>{e.classList.remove('on');e.style.display='none';});`);
  /* clip 用的是**文档坐标**：别滚动页面，直接把 scrollY 加回去（否则会被视口裁掉一半） */
  const rect = await c.eval(`(()=>{const r=document.getElementById('stuScoreCard').getBoundingClientRect();
    return {x:Math.max(0,Math.round(r.left+scrollX-12)),y:Math.max(0,Math.round(r.top+scrollY-12)),
      width:Math.round(r.width+24),height:Math.round(r.height+24)};})()`);
  const shot = await c.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip: { ...rect, scale: 1 } });
  await writeFile(OUT, Buffer.from(shot.data, 'base64'));
  console.log('✅ 出图：' + OUT);
} finally { try { chrome && chrome.kill(); } catch { } }
