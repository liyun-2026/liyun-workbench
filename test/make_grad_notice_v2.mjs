/**
 * 结业小惊喜 · 给学生的通知卡（不剧透 + 带打开方式）两版方向真渲染
 *   node test/make_grad_notice_v2.mjs
 * 出图：/tmp/notice_v2_light.png（暖笺）/ /tmp/notice_v2_night.png（夜蓝）/ 拼图 /tmp/notice_v2_compare.png
 * 1080×1440 CSS，按 2x 出 2160×2880。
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

const b64 = async f => 'data:image/png;base64,' + (await readFile(f)).toString('base64');
const plate = await b64(path.join(ASSETS, 'brand-plate@3x.png'));
const qr = await b64('/tmp/qr_site.png');
const SERIF = '"Noto Serif SC","Songti SC","STSong",serif';

/* ── 方案 1 · 暖笺（纸面暖金 · 左对齐信笺）── */
const LIGHT = `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
  *{box-sizing:border-box;margin:0;padding:0}
  html,body{width:1080px;height:1440px}
  body{background:#F6F1E4;font-family:"PingFang SC","Noto Sans SC",system-ui,sans-serif;-webkit-font-smoothing:antialiased}
  .card{position:relative;width:1080px;height:1440px;padding:92px 96px 72px;display:flex;flex-direction:column;color:#26241f;background:#F6F1E4;overflow:hidden}
  .card::before{content:"";position:absolute;inset:34px;border:1px solid rgba(140,112,62,.42);pointer-events:none}
  .card::after{content:"";position:absolute;inset:44px;border:1px solid rgba(140,112,62,.14);pointer-events:none}
  .top{display:flex;justify-content:space-between;align-items:center;font-size:20px;letter-spacing:.28em;color:#7A6C52;line-height:24px;padding:0 26px}
  .eyebrow{margin-top:96px;font-size:22px;letter-spacing:.32em;color:#A25A45;line-height:28px;padding-left:26px}
  h1{margin-top:26px;font-family:${SERIF};font-size:102px;line-height:132px;font-weight:600;letter-spacing:.06em;color:#1E1D19;padding-left:22px}
  .rule{width:104px;height:3px;background:#B2834A;margin:44px 0 40px 26px}
  .body{font-family:${SERIF};font-size:35px;line-height:62px;letter-spacing:.04em;color:#4A4438;padding-left:26px}
  .open{margin-top:56px;margin-left:0;display:flex;align-items:center;gap:32px;padding:28px 32px;background:#FFFDF8;border:1px solid rgba(140,112,62,.38);border-radius:14px}
  .qr{flex:none;width:168px;height:168px;padding:8px;background:#fff;border:1px solid rgba(30,29,25,.14);border-radius:8px}
  .qr img{display:block;width:100%;height:100%}
  .otxt{display:flex;flex-direction:column;gap:5px}
  .ok{font-size:16px;letter-spacing:.34em;color:#A25A45;line-height:22px}
  .o1{margin-top:6px;font-size:28px;letter-spacing:.04em;color:#26241f;line-height:38px}
  .o2{font-family:${SERIF};font-size:34px;font-weight:600;letter-spacing:.02em;color:#1E1D19;line-height:44px}
  .o3{margin-top:4px;font-size:18px;letter-spacing:.06em;color:#7A6C52;line-height:26px}
  .wish{margin-top:auto;font-family:${SERIF};font-size:29px;letter-spacing:.1em;color:#6F6350;text-align:center;line-height:38px;text-indent:.1em}
  .foot{margin-top:22px;display:flex;align-items:center;justify-content:center;gap:20px}
  .foot img{height:60px;width:auto;display:block}
  .foot small{font-size:15px;letter-spacing:.26em;color:#8A7C62;line-height:18px}
</style></head><body>
<div class="card">
  <div class="top"><b style="font-weight:400">博艺教育 · 砺蕴教务</b><span>2026.12.18</span></div>
  <div class="eyebrow">结 业 日 · 致 2027 届</div>
  <h1>集训最后一天<br>有份惊喜只给你</h1>
  <div class="rule"></div>
  <p class="body">打开「砺蕴教务系统」，<br>有一份只属于你的结业小惊喜——<br>先不剧透，打开就知道。</p>
  <div class="open">
    <div class="qr"><img src="${qr}" alt="扫码打开"></div>
    <div class="otxt">
      <div class="ok">打 开 方 式</div>
      <div class="o1">微信扫码 / 浏览器打开</div>
      <div class="o2">liyun2026.top</div>
      <div class="o3">用本人学生账号登录 · 惊喜在首页</div>
    </div>
  </div>
  <div class="wish">愿你把熬过的夜，都变成考场上的光。</div>
  <div class="foot"><img src="${plate}" alt="博艺 · 砺蕴"><small>2027 届考前集训 · 结业纪念</small></div>
</div></body></html>`;

/* ── 方案 2 · 夜蓝（学府蓝夜 · 居中海报）── */
const NIGHT = `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
  *{box-sizing:border-box;margin:0;padding:0}
  html,body{width:1080px;height:1440px}
  body{background:#14213A;font-family:"PingFang SC","Noto Sans SC",system-ui,sans-serif;-webkit-font-smoothing:antialiased}
  .card{position:relative;width:1080px;height:1440px;padding:94px 96px 72px;display:flex;flex-direction:column;align-items:center;color:#DCE5F2;
        background:radial-gradient(110% 52% at 50% 6%,rgba(232,201,137,.18),transparent 62%),linear-gradient(180deg,#14213A 0%,#1B3157 58%,#14213A 100%);overflow:hidden}
  .card::before{content:"";position:absolute;inset:36px;border:1px solid rgba(226,194,127,.5);pointer-events:none}
  .card::after{content:"";position:absolute;inset:46px;border:1px solid rgba(226,194,127,.16);pointer-events:none}
  .top{width:100%;display:flex;justify-content:space-between;align-items:center;font-size:20px;letter-spacing:.28em;color:#9FB2CF;line-height:24px;padding:0 26px}
  .orn{margin-top:74px;display:flex;align-items:center;gap:22px;color:#E2C27F;height:30px}
  .orn i{display:block;width:88px;height:1px;background:linear-gradient(90deg,transparent,rgba(226,194,127,.75))}
  .orn i:last-child{background:linear-gradient(90deg,rgba(226,194,127,.75),transparent)}
  .orn b{font-family:${SERIF};font-size:23px;letter-spacing:.44em;text-indent:.44em;font-weight:400;line-height:30px}
  h1{margin-top:34px;font-family:${SERIF};font-size:98px;line-height:128px;font-weight:600;letter-spacing:.07em;text-align:center;color:#F4EAD3;white-space:nowrap}
  h1 em{font-style:normal;color:#E9C98D}
  .rule{width:120px;height:1px;margin:42px 0 40px;background:linear-gradient(90deg,transparent,#E2C27F,transparent)}
  .body{font-family:${SERIF};font-size:33px;line-height:60px;letter-spacing:.05em;color:#CBD8EA;text-align:center}
  .open{margin-top:52px;display:flex;align-items:center;gap:30px;padding:24px 34px;background:rgba(255,255,255,.06);border:1px solid rgba(226,194,127,.4);border-radius:16px}
  .qr{flex:none;width:160px;height:160px;padding:8px;background:#fff;border-radius:8px}
  .qr img{display:block;width:100%;height:100%}
  .otxt{display:flex;flex-direction:column;gap:4px}
  .ok{font-size:15px;letter-spacing:.34em;color:#E2C27F;line-height:22px}
  .o2{margin-top:6px;font-family:${SERIF};font-size:33px;font-weight:600;letter-spacing:.02em;color:#F4EAD3;line-height:42px}
  .o1{font-size:24px;letter-spacing:.04em;color:#CBD8EA;line-height:34px}
  .o3{font-size:17px;letter-spacing:.06em;color:#93A7C6;line-height:26px}
  .wish{margin-top:auto;font-family:${SERIF};font-size:27px;letter-spacing:.12em;color:#A7B8D2;text-align:center;line-height:36px;text-indent:.12em}
  .foot{margin-top:22px;display:flex;align-items:center;justify-content:center;gap:20px}
  .foot img{height:60px;width:auto;display:block}
  .foot small{font-size:15px;letter-spacing:.26em;color:#8EA0BC;line-height:18px}
</style></head><body>
<div class="card">
  <div class="top"><b style="font-weight:400">博艺教育 · 砺蕴教务</b><span>2026.12.18</span></div>
  <div class="orn"><i></i><b>结 业 日</b><i></i></div>
  <h1>集训最后一天<br><em>有份惊喜只给你</em></h1>
  <div class="rule"></div>
  <p class="body">打开「砺蕴教务系统」，有一份只属于你的<br>结业小惊喜——先不剧透，打开就知道。</p>
  <div class="open">
    <div class="qr"><img src="${qr}" alt="扫码打开"></div>
    <div class="otxt">
      <div class="ok">打 开 方 式</div>
      <div class="o2">liyun2026.top</div>
      <div class="o1">微信扫码 / 浏览器打开</div>
      <div class="o3">用本人学生账号登录 · 惊喜在首页</div>
    </div>
  </div>
  <div class="wish">愿你把熬过的夜，都变成考场上的光。</div>
  <div class="foot"><img src="${plate}" alt="博艺 · 砺蕴"><small>2027 届考前集训 · 结业纪念</small></div>
</div></body></html>`;

await writeFile('/tmp/notice_v2_light.html', LIGHT);
await writeFile('/tmp/notice_v2_night.html', NIGHT);

let chrome;
try {
  const profile = await mkdtemp(path.join(tmpdir(), 'nv2-'));
  chrome = spawn(CHROME, ['--headless=new', '--no-sandbox', '--disable-gpu', '--hide-scrollbars',
    '--remote-debugging-port=5681', `--user-data-dir=${profile}`, '--no-first-run', '--no-proxy-server', 'about:blank'], { stdio: 'ignore' });
  const t = await waitFor(async () => { const l = await (await jf('http://127.0.0.1:5681/json/list')).json(); return l.find(x => x.type === 'page' && x.webSocketDebuggerUrl); });
  const c = await Cdp.conn(t.webSocketDebuggerUrl);
  await c.send('Runtime.enable'); await c.send('Page.enable');

  const render = async (file, out) => {
    await c.send('Emulation.setDeviceMetricsOverride', { width: 1080, height: 1440, deviceScaleFactor: 2, mobile: false });
    const ld = c.once('Page.loadEventFired');
    await c.send('Page.navigate', { url: 'file://' + file }); await ld; await sleep(700);
    const chk = await c.eval(`(async()=>{
      await document.fonts.ready;
      for (const im of document.images){ if (!im.complete) await new Promise(r=>{im.onload=r;im.onerror=r;}); }
      return { scrollH: document.documentElement.scrollHeight, overflow: document.documentElement.scrollWidth > 1080 };
    })()`);
    if (chk.scrollH > 1440 || chk.overflow) console.warn('⚠ 溢出 ' + path.basename(file), JSON.stringify(chk));
    const s = await c.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false, clip: { x: 0, y: 0, width: 1080, height: 1440, scale: 1 } });
    await writeFile(out, Buffer.from(s.data, 'base64'));
    console.log('出图 ' + out, JSON.stringify(chk));
  };
  await render('/tmp/notice_v2_light.html', '/tmp/notice_v2_light.png');
  await render('/tmp/notice_v2_night.html', '/tmp/notice_v2_night.png');

  /* 两版并排对照（各 820 宽） */
  const [il, in_] = await Promise.all([b64('/tmp/notice_v2_light.png'), b64('/tmp/notice_v2_night.png')]);
  const comp = `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
    *{box-sizing:border-box} body{margin:0;background:#E9E5DC;padding:26px 26px 22px;width:1760px;font-family:"PingFang SC",system-ui,sans-serif}
    h1{margin:0 0 14px;font-size:20px;color:#1E1D19}
    h1 small{font-size:13px;color:#6d6350;font-weight:400;margin-left:10px}
    .row{display:grid;grid-template-columns:1fr 1fr;gap:22px}
    .cap{display:flex;align-items:center;gap:8px;margin-bottom:8px}
    .cap b{font-size:14px;background:#1E1D19;color:#E8C989;padding:3px 9px;border-radius:4px}
    .cap span{font-size:15px;font-weight:700;color:#1E1D19}
    img{width:100%;display:block;border-radius:12px;box-shadow:0 6px 22px rgba(30,29,25,.16)}
  </style></head><body>
  <h1>结业小惊喜 · 通知卡（不剧透 + 带打开方式）<small>真渲染 1080×1440 · 两版同文案，选颜色/版式</small></h1>
  <div class="row">
    <div><div class="cap"><b>方案一</b><span>暖笺</span></div><img src="${il}"></div>
    <div><div class="cap"><b>方案二</b><span>夜蓝</span></div><img src="${in_}"></div>
  </div></body></html>`;
  await writeFile('/tmp/notice_v2_compare.html', comp);
  await c.send('Target.createTarget', { url: 'file:///tmp/notice_v2_compare.html' });
  const l = await (await jf('http://127.0.0.1:5681/json/list')).json();
  const pg = l.find(x => x.url.indexOf('notice_v2_compare') >= 0) || l.find(x => x.type === 'page');
  const c2 = await Cdp.conn(pg.webSocketDebuggerUrl);
  await c2.send('Page.enable');
  await c2.send('Emulation.setDeviceMetricsOverride', { width: 1760, height: 1200, deviceScaleFactor: 1, mobile: false });
  await sleep(1200);
  const dim = await c2.eval(`({w:1760,h:document.documentElement.scrollHeight})`);
  const s = await c2.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip: { x: 0, y: 0, width: 1760, height: dim.h, scale: 1 } });
  await writeFile('/tmp/notice_v2_compare.png', Buffer.from(s.data, 'base64'));
  console.log('✅ 对照图 /tmp/notice_v2_compare.png ' + dim.w + 'x' + dim.h);
} finally { try { chrome && chrome.kill(); } catch { } }
