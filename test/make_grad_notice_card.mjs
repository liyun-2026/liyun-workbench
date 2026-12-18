/**
 * 结业日小惊喜 · 发给学生的通知卡（1080×1440 → 2x 出图 2160×2880）
 *   node test/make_grad_notice_card.mjs [outPng = /tmp/grad_notice.png]
 * 只读生成一张 PNG；文案为 v217 三版惊喜（纪念封 / 首页金带 / 纪念卡），不含成绩与抽签号。
 */
import { spawn } from 'node:child_process';
import { mkdtemp, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

for (const k of ['HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy', 'ALL_PROXY', 'all_proxy']) delete process.env[k];
process.env.NO_PROXY = '*';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ASSETS = path.join(HERE, '..', 'assets');
const OUT = process.argv[2] || '/tmp/grad_notice.png';
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const jf = u => fetch(u, { signal: AbortSignal.timeout(20000) });
async function waitFor(fn, t = 60) { for (let i = 0; i < t; i++) { try { const v = await fn(); if (v) return v; } catch { } await sleep(500); } throw new Error('no chrome'); }
class Cdp {
  constructor(ws) { this.ws = ws; this.id = 0; this.w = {}; this.e = {}; }
  static async conn(u) { const ws = new WebSocket(u); await new Promise((r, j) => { ws.onopen = r; ws.onerror = () => j(new Error('x')); });
    const c = new Cdp(ws); ws.onmessage = ev => { const m = JSON.parse(ev.data);
      if (m.id && c.w[m.id]) { const { res, rej } = c.w[m.id]; delete c.w[m.id]; m.error ? rej(new Error(m.error.message)) : res(m.result); }
      else if (m.method && c.e[m.method]) c.e[m.method].forEach(f => f(m.params)); };
    return c; }
  send(m, p = {}) { const id = ++this.id; this.ws.send(JSON.stringify({ id, method: m, params: p })); return new Promise((res, rej) => this.w[id] = { res, rej }); }
  once(m) { return new Promise(res => { const s = this.e[m] || new Set(); const fn = p => { s.delete(fn); res(p); }; s.add(fn); this.e[m] = s; }); }
  async eval(x) { const r = await this.send('Runtime.evaluate', { expression: x, awaitPromise: true, returnByValue: true, timeout: 60000 });
    if (r.exceptionDetails) throw new Error('页面报错：' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text)); return r.result.value; }
}

const plate = 'data:image/png;base64,' + (await readFile(path.join(ASSETS, 'brand-plate@3x.png'))).toString('base64');
const SERIF = '"Noto Serif SC","Songti SC","STSong",serif';

const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
  *{box-sizing:border-box;margin:0;padding:0}
  html,body{width:1080px;height:1440px}
  body{background:#12110D;font-family:"PingFang SC","Noto Sans SC",system-ui,sans-serif;-webkit-font-smoothing:antialiased}
  .card{position:relative;width:1080px;height:1440px;padding:96px 104px 74px;display:flex;flex-direction:column;align-items:center;color:#E4D2AC;
        background:radial-gradient(120% 56% at 50% 8%,rgba(201,171,124,.20),rgba(201,171,124,.05) 44%,transparent 64%),#12110D;overflow:hidden}
  .card::before{content:"";position:absolute;inset:36px;border:1px solid rgba(201,171,124,.55);border-radius:2px;pointer-events:none}
  .card::after{content:"";position:absolute;inset:46px;border:1px solid rgba(201,171,124,.18);border-radius:1px;pointer-events:none}
  .top{width:100%;display:flex;justify-content:space-between;align-items:center;font-size:21px;letter-spacing:.30em;color:#9E8A62;line-height:26px}
  .top b{font-weight:400}
  .mid{margin-top:92px;display:flex;flex-direction:column;align-items:center;text-align:center}
  .orn{display:flex;align-items:center;gap:22px;color:#C9AB7C;height:32px}
  .orn i{display:block;width:92px;height:1px;background:linear-gradient(90deg,transparent,rgba(201,171,124,.75))}
  .orn i:last-child{background:linear-gradient(90deg,rgba(201,171,124,.75),transparent)}
  .orn b{font-family:${SERIF};font-size:24px;letter-spacing:.44em;text-indent:.44em;font-weight:400;line-height:32px}
  h1{font-family:${SERIF};font-size:140px;line-height:170px;font-weight:600;letter-spacing:.18em;text-indent:.18em;margin-top:26px;
     color:#F0E3C6;white-space:nowrap}
  .sub{margin-top:18px;font-size:25px;letter-spacing:.14em;color:#9E8A62;line-height:34px}
  .hr{width:620px;height:1px;margin:58px 0 44px;background:linear-gradient(90deg,transparent,rgba(201,171,124,.5),transparent);flex:none}
  .lead{font-family:${SERIF};font-size:37px;line-height:66px;letter-spacing:.08em;color:#E8D9B8;text-align:center;text-indent:.08em}
  .steps{width:100%;margin-top:44px;display:flex;flex-direction:column;gap:20px}
  .step{display:flex;align-items:center;gap:24px;padding:20px 30px;border:1px solid rgba(201,171,124,.22);border-radius:12px;
        background:rgba(201,171,124,.045)}
  .step b{flex:none;font-family:${SERIF};font-size:24px;font-weight:600;letter-spacing:.04em;color:#C9AB7C;width:46px;line-height:30px}
  .step span{font-size:27px;letter-spacing:.05em;color:#E4D2AC;line-height:34px}
  .step em{font-style:normal;color:#E8C989}
  .wish{margin-top:auto;font-family:${SERIF};font-size:28px;letter-spacing:.12em;color:#9E8A62;text-align:center;line-height:38px;text-indent:.12em}
  .foot{margin-top:30px;display:flex;flex-direction:column;align-items:center;gap:14px}
  .foot img{height:88px;width:auto;display:block;opacity:.96}
  .foot small{font-size:15px;letter-spacing:.3em;color:#6E6147;line-height:18px;text-indent:.3em}
</style></head><body>
<div class="card">
  <div class="top"><b>博艺教育 · 砺蕴教务</b><span>2026.12.18</span></div>
  <div class="mid">
    <div class="orn"><i></i><b>结 业 日</b><i></i></div>
    <h1>结业快乐</h1>
    <div class="sub">博艺 2027 届考前集训 · 今天是集训的最后一天</div>
  </div>
  <div class="hr"></div>
  <div class="lead">今天打开「砺蕴教务系统」，<br>有一份小小的结业惊喜在等你。</div>
  <div class="steps">
    <div class="step"><b>01</b><span>打开系统，先收下一封<em>「结业纪念封」</em></span></div>
    <div class="step"><b>02</b><span>首页的金色横幅上，写着<em>你的名字</em></span></div>
    <div class="step"><b>03</b><span>点开横幅，领走可保存的<em>「结业纪念卡」</em></span></div>
  </div>
  <div class="wish">愿你把熬过的夜，都变成考场上的光。</div>
  <div class="foot">
    <img src="${plate}" alt="博艺教育 · 砺蕴">
    <small>2027 届考前集训 · 结业纪念</small>
  </div>
</div></body></html>`;

await writeFile('/tmp/grad_notice.html', html);
let chrome;
try {
  const profile = await mkdtemp(path.join(tmpdir(), 'gn-'));
  chrome = spawn(CHROME, ['--headless=new', '--no-sandbox', '--disable-gpu', '--hide-scrollbars',
    '--remote-debugging-port=5671', `--user-data-dir=${profile}`, '--no-first-run', '--no-proxy-server', 'about:blank'], { stdio: 'ignore' });
  const t = await waitFor(async () => { const l = await (await jf('http://127.0.0.1:5671/json/list')).json(); return l.find(x => x.type === 'page' && x.webSocketDebuggerUrl); });
  const c = await Cdp.conn(t.webSocketDebuggerUrl);
  await c.send('Runtime.enable'); await c.send('Page.enable');
  await c.send('Emulation.setDeviceMetricsOverride', { width: 1080, height: 1440, deviceScaleFactor: 2, mobile: false });
  const ld = c.once('Page.loadEventFired');
  await c.send('Page.navigate', { url: 'file:///tmp/grad_notice.html' }); await ld;
  await sleep(900);
  const chk = await c.eval(`(async()=>{
    await document.fonts.ready;
    const im=document.querySelector('.foot img');
    if (im && !im.complete) await new Promise(r=>{im.onload=r;im.onerror=r;});
    const de=document.documentElement;
    return { scrollH: de.scrollHeight, imgW: im ? im.naturalWidth : 0, imgH: im ? im.naturalHeight : 0,
             h1: (document.querySelector('h1')||{}).innerText||'' };
  })()`);
  console.log('检查：', JSON.stringify(chk));
  if (chk.scrollH > 1440) console.warn('⚠ 内容超高（' + chk.scrollH + '）');
  const s = await c.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false, clip: { x: 0, y: 0, width: 1080, height: 1440, scale: 1 } });
  await writeFile(OUT, Buffer.from(s.data, 'base64'));
  console.log('✅ 出图：' + OUT);
} finally { try { chrome && chrome.kill(); } catch { } }
