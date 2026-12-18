/**
 * 结业日（2026-12-18）学生端「小巧思」三版方向 · 真机预览（只读注入，不改生产）
 *   node test/grad_preview.mjs
 * 登录 kq05-19（刘恒搏 / 考前05班 / 三模 224 / 抽签 No.35）→ 390×844@2x 逐版截图 → 拼 3 联对照图。
 * 出参：/tmp/grad_a.png /tmp/grad_b.png /tmp/grad_c.png /tmp/grad_compare.png
 */
import { spawn } from 'node:child_process';
import { mkdtemp, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

for (const k of ['HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy', 'ALL_PROXY', 'all_proxy']) delete process.env[k];
process.env.NO_PROXY = '*';
const BASE = 'https://liyun2026.top';
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const USER = 'kq05-19', PASS = 'by611017';
const VW = 390, VH = 844;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const jf = u => fetch(u, { signal: AbortSignal.timeout(20000) });
async function waitFor(fn, t = 60) { for (let i = 0; i < t; i++) { try { const v = await fn(); if (v) return v; } catch { } await sleep(500); } throw new Error('no chrome'); }
class Cdp {
  constructor(ws) { this.ws = ws; this.id = 0; this.w = {}; this.e = {}; }
  static async conn(u) {
    const ws = new WebSocket(u); await new Promise((r, j) => { ws.onopen = r; ws.onerror = () => j(new Error('x')); });
    const c = new Cdp(ws); ws.onmessage = ev => { const m = JSON.parse(ev.data);
      if (m.id && c.w[m.id]) { const { res, rej } = c.w[m.id]; delete c.w[m.id]; m.error ? rej(new Error(m.error.message)) : res(m.result); }
      else if (m.method && c.e[m.method]) c.e[m.method].forEach(f => f(m.params)); };
    return c;
  }
  send(m, p = {}) { const id = ++this.id; this.ws.send(JSON.stringify({ id, method: m, params: p })); return new Promise((res, rej) => this.w[id] = { res, rej }); }
  once(m) { return new Promise(res => { const s = this.e[m] || new Set(); const fn = p => { s.delete(fn); res(p); }; s.add(fn); this.e[m] = s; }); }
  async eval(x) {
    const r = await this.send('Runtime.evaluate', { expression: x, awaitPromise: true, returnByValue: true, timeout: 180000 });
    if (r.exceptionDetails) throw new Error('页面报错：' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text));
    return r.result.value;
  }
}

/* ── 共用：真实数据（与 kq05-19 生产一致） ── */
const NAME = '刘恒搏', CLS = '考前05班', SCORE = 224, NO = 35;

/* ── 方案 A · 结业纪念封（全屏弹层，打开即见一次）── */
const CSS_A = `
#gpa-ov{position:fixed;inset:0;z-index:99999;background:#12110D;display:flex;align-items:center;justify-content:center;padding:26px 22px;box-sizing:border-box;animation:gpa-in .5s ease both}
#gpa-ov::before{content:"";position:absolute;inset:0;background:radial-gradient(120% 55% at 50% 12%,rgba(201,171,124,.16),transparent 62%);pointer-events:none}
@keyframes gpa-in{from{opacity:0}to{opacity:1}}
.gpa-fr{position:relative;width:100%;max-width:344px;border:1px solid rgba(201,171,124,.55);padding:34px 24px 26px;text-align:center;color:#E4D2AC;box-sizing:border-box}
.gpa-fr::before{content:"";position:absolute;inset:5px;border:1px solid rgba(201,171,124,.18);pointer-events:none}
.gpa-eyebrow{font-size:10px;letter-spacing:.34em;color:#9E8A62}
.gpa-date{font-family:var(--serif);font-size:12px;letter-spacing:.22em;color:#C9AB7C;margin-top:8px}
.gpa-orn{display:flex;align-items:center;justify-content:center;gap:10px;margin:20px 0 14px;color:#C9AB7C}
.gpa-orn i{display:block;width:52px;height:1px;background:linear-gradient(90deg,transparent,rgba(201,171,124,.7))}
.gpa-orn i:last-child{background:linear-gradient(90deg,rgba(201,171,124,.7),transparent)}
.gpa-orn b{font-size:11px;letter-spacing:.3em;font-weight:400}
.gpa-name{font-family:var(--serif);font-size:42px;letter-spacing:.14em;line-height:1.05;color:#F0E3C6;text-indent:.14em}
.gpa-cls{margin-top:10px;font-size:11.5px;letter-spacing:.16em;color:#9E8A62}
.gpa-hr{height:1px;margin:24px 0 20px;background:linear-gradient(90deg,transparent,rgba(201,171,124,.45),transparent)}
.gpa-wish{font-family:var(--serif);font-size:15px;line-height:1.9;letter-spacing:.08em;color:#E8D9B8}
.gpa-wish small{display:block;margin-top:6px;font-size:11.5px;letter-spacing:.14em;color:#9E8A62;font-family:inherit}
.gpa-stat{display:flex;justify-content:center;gap:18px;margin-top:22px;font-size:11px;letter-spacing:.12em;color:#9E8A62}
.gpa-stat b{font-family:var(--serif);font-size:17px;color:#E8C989;font-weight:600;letter-spacing:.04em;margin:0 2px}
.gpa-btn{margin-top:26px;width:100%;height:44px;border:1px solid rgba(201,171,124,.65);background:transparent;color:#E8C989;font-family:var(--serif);font-size:13px;letter-spacing:.22em;cursor:pointer}
.gpa-foot{margin-top:16px;font-size:9.5px;letter-spacing:.28em;color:#6E6147}
`;
const HTML_A = `
<div id="gpa-ov"><div class="gpa-fr">
  <div class="gpa-eyebrow">博艺教育 · 2027 届考前集训</div>
  <div class="gpa-date">2026.12.18 · 结业日</div>
  <div class="gpa-orn"><i></i><b>结 业</b><i></i></div>
  <div class="gpa-name">${NAME}</div>
  <div class="gpa-cls">${CLS} · 抽签第 ${NO} 位</div>
  <div class="gpa-hr"></div>
  <div class="gpa-wish">愿你把熬过的夜，都变成考场上的光。<small>—— 结业快乐，前程似锦</small></div>
  <div class="gpa-stat"><span>三模<b>${SCORE}</b>/ 300</span><span>抽签<b>No.${NO}</b></span></div>
  <button class="gpa-btn">收下，继续出发</button>
  <div class="gpa-foot">博艺 · 砺蕴教务</div>
</div></div>`;

/* ── 方案 B · 首页金带 + 金屑（不弹层，轻量）── */
const CSS_B = `
.gpb-ribbon{position:relative;display:block;width:100%;max-width:100%;margin:10px 0 6px;border-radius:14px;overflow:hidden;background:linear-gradient(135deg,#1E1D19,#2A2519 58%,#1E1D19);border:1px solid rgba(201,171,124,.4);padding:15px 16px 14px;color:#E4D2AC;box-sizing:border-box}
.gpb-ribbon::after{content:"";position:absolute;inset:4px;border:1px solid rgba(201,171,124,.16);border-radius:10px;pointer-events:none}
.gpb-eyebrow{font-size:9.5px;letter-spacing:.3em;color:#9E8A62}
.gpb-main{font-family:var(--serif);font-size:21px;letter-spacing:.1em;color:#F0E3C6;margin-top:7px;line-height:1.25}
.gpb-main b{color:#E8C989;font-weight:600}
.gpb-sub{margin-top:6px;font-size:10.5px;letter-spacing:.06em;line-height:1.6;color:#9E8A62}
.gpb-go{position:absolute;right:14px;bottom:13px;font-size:10.5px;letter-spacing:.1em;color:#C9AB7C;white-space:nowrap}
.gpb-fleck{position:fixed;top:-14px;width:6px;height:10px;background:#E8C989;opacity:.9;z-index:99990;pointer-events:none;border-radius:1px;animation:gpb-fall 3.6s linear forwards}
@keyframes gpb-fall{0%{transform:translateY(0) rotate(0);opacity:0}8%{opacity:.95}100%{transform:translateY(118vh) rotate(540deg);opacity:0}}
`;
function flecks() {
  let html = '';
  for (let i = 0; i < 26; i++) {
    const left = (i * 37 + 11) % 100, delay = (i * 0.09) % 2.6, dur = 2.8 + ((i * 7) % 10) / 10;
    const c = ['#E8C989', '#C9AB7C', '#F0E3C6', '#B08A4F'][i % 4];
    html += `<span class="gpb-fleck" style="left:${left}%;background:${c};animation-delay:${delay}s;animation-duration:${dur}s;opacity:0;animation-fill-mode:both;width:${4 + (i % 3) * 2}px;height:${7 + (i % 3) * 3}px"></span>`;
  }
  return html;
}
const HTML_B = (fh) => `
<div class="gpb-ribbon">
  <div class="gpb-eyebrow">2026.12.18 · 结业日</div>
  <div class="gpb-main">${NAME}，<b>结业快乐</b></div>
  <div class="gpb-sub">博艺 2027 届考前集训 · 今天是集训的最后一天</div>
  <div class="gpb-go">收下纪念卡 ›</div>
</div>${fh}`;

/* ── 方案 C · 「我的结业纪念卡」（可保存的竖版卡）── */
const CSS_C = `
#gpc-mask{position:fixed;inset:0;z-index:99999;background:rgba(22,21,15,.86);display:flex;flex-direction:column;align-items:center;justify-content:center;padding:22px 20px;box-sizing:border-box;animation:gpc-in .45s ease both}
@keyframes gpc-in{from{opacity:0}to{opacity:1}}
.gpc-card{position:relative;width:100%;max-width:330px;background:#F4EEDF;color:#26241f;box-sizing:border-box;padding:30px 26px 24px;text-align:center;border-radius:8px;box-shadow:0 18px 50px rgba(0,0,0,.5)}
.gpc-card::before{content:"";position:absolute;inset:7px;border:1px solid rgba(201,171,124,.75);border-radius:4px;pointer-events:none}
.gpc-card::after{content:"";position:absolute;inset:11px;border:1px dashed rgba(201,171,124,.4);border-radius:2px;pointer-events:none}
.gpc-hd{font-size:9.5px;letter-spacing:.3em;color:#8A7A5A;margin-top:2px}
.gpc-title{font-family:var(--serif);font-size:25px;letter-spacing:.3em;color:#1E1D19;margin-top:16px;text-indent:.3em}
.gpc-for{font-size:10.5px;letter-spacing:.24em;color:#8A7A5A;margin-top:22px}
.gpc-name{font-family:var(--serif);font-size:36px;letter-spacing:.12em;color:#1E1D19;margin-top:11px;text-indent:.12em}
.gpc-ul{width:96px;height:1px;margin:14px auto 0;background:rgba(194,86,80,.55)}
.gpc-txt{font-family:var(--serif);font-size:12.5px;line-height:2;letter-spacing:.06em;color:#4A4438;margin-top:12px}
.gpc-meta{display:flex;justify-content:center;gap:14px;margin-top:16px;font-size:10.5px;letter-spacing:.08em;color:#8A7A5A}
.gpc-meta b{color:#26241f;font-weight:600}
.gpc-bot{display:flex;justify-content:space-between;align-items:flex-end;margin-top:24px}
.gpc-date{font-family:var(--serif);font-size:11.5px;letter-spacing:.12em;color:#4A4438;text-align:left}
.gpc-seal{width:38px;height:38px;border:1.5px solid rgba(194,86,80,.75);border-radius:4px;display:flex;align-items:center;justify-content:center;font-family:var(--serif);font-size:16px;color:#C25650;letter-spacing:0;line-height:1.05;writing-mode:vertical-rl;padding:2px 0;box-sizing:border-box}
.gpc-save{margin-top:18px;border:1px solid rgba(201,171,124,.7);background:transparent;color:#E8C989;font-size:12px;letter-spacing:.2em;padding:10px 26px;border-radius:999px;cursor:pointer}
`;
const HTML_C = `
<div id="gpc-mask">
  <div class="gpc-card">
    <div class="gpc-hd">博艺教育 · 砺蕴教务</div>
    <div class="gpc-title">结业纪念</div>
    <div class="gpc-for">兹 证 明</div>
    <div class="gpc-name">${NAME}</div>
    <div class="gpc-ul"></div>
    <div class="gpc-txt">同学于 2026 年圆满完成博艺<br>2027 届考前集训全部课程，<br>准予结业。</div>
    <div class="gpc-meta"><span>${CLS}</span><span>三模 <b>${SCORE}</b>/300</span><span>No.<b>${NO}</b></span></div>
    <div class="gpc-bot"><div class="gpc-date">2026 年 12 月 18 日</div><div class="gpc-seal">砺蕴</div></div>
  </div>
  <button class="gpc-save">保存纪念卡</button>
</div>`;

let chrome;
try {
  const profile = await mkdtemp(path.join(tmpdir(), 'gp-'));
  chrome = spawn(CHROME, ['--headless=new', '--no-sandbox', '--disable-gpu', '--hide-scrollbars',
    '--remote-debugging-port=5641', `--user-data-dir=${profile}`, '--no-first-run', '--no-proxy-server', 'about:blank'], { stdio: 'ignore' });
  const t = await waitFor(async () => { const l = await (await jf('http://127.0.0.1:5641/json/list')).json(); return l.find(x => x.type === 'page' && x.webSocketDebuggerUrl); });
  const c = await Cdp.conn(t.webSocketDebuggerUrl);
  await c.send('Runtime.enable'); await c.send('Page.enable');
  await c.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
  await c.send('Emulation.setDeviceMetricsOverride', { width: VW, height: VH, deviceScaleFactor: 2, mobile: true });
  const ld = c.once('Page.loadEventFired');
  await c.send('Page.navigate', { url: BASE + '/?nosw=1' }); await ld; await sleep(2500);

  const login = await c.eval(`(async()=>{
    if(!Auth.mode) await Auth.probe();
    document.getElementById('gUser').value=${JSON.stringify(USER)};
    document.getElementById('gPass').value=${JSON.stringify(PASS)};
    await Auth.submit();
    await new Promise(r=>setTimeout(r,5500));
    return { role:Auth.role()||'', sid:Auth.studentId()||'' };
  })()`);
  console.log('登录：', JSON.stringify(login));
  if (!login.sid) throw new Error('没登上学生账号');

  const prep = await c.eval(`(async()=>{
    if(window.App && App.go) App.go('stuHome');
    await new Promise(r=>setTimeout(r,1600));
    document.querySelectorAll('.mask,.modal,.gate,.picker,#devGate').forEach(e=>{e.classList.remove('on');e.style.display='none';});
    window.scrollTo(0,0);
    const rec = (window.Stu && Stu.rec && Stu.rec()) || {};
    return { name: rec.name || '', cls: (window.Util && Util.clsName && Util.clsName(Stu.clsId && Stu.clsId())) || '' };
  })()`);
  console.log('页面：', JSON.stringify(prep));

  const shot = async (out) => {
    const s = await c.send('Page.captureScreenshot', { format: 'png' });
    await writeFile(out, Buffer.from(s.data, 'base64'));
    console.log('出图：' + out);
  };
  const inject = async (css, html, target) => {
    await c.eval(`(async()=>{
      document.querySelectorAll('style[data-gp]').forEach(e=>e.remove());
      document.querySelectorAll('.gpb-ribbon,.gpb-fleck,#gpa-ov,#gpc-mask').forEach(e=>e.remove());
      const st=document.createElement('style'); st.setAttribute('data-gp','1'); st.textContent=${JSON.stringify(css)}; document.head.appendChild(st);
      const box=document.createElement('div'); box.id='gp-x'; box.innerHTML=${JSON.stringify('')}; document.body.appendChild(box);
      return 1;
    })()`);
    // 用 DOM 插入（避免 innerHTML 里 onclick 等）
    if (target === 'page') {
      await c.eval(`(()=>{
        const anchor=document.getElementById('stuSub')||document.getElementById('page-stuHome');
        const wrap=document.createElement('div'); wrap.id='gp-wrap'; wrap.style.cssText='display:block;width:100%;flex:0 0 100%;order:2;margin:0 0 4px'; wrap.innerHTML=${JSON.stringify(html)};
        anchor.insertAdjacentElement('afterend', wrap);
        document.querySelectorAll('.mask,.modal,.gate,.picker,#devGate').forEach(e=>{e.classList.remove('on');e.style.display='none';});
        window.scrollTo(0,0); return 1;
      })()`);
    } else {
      await c.eval(`(()=>{
        const wrap=document.createElement('div'); wrap.id='gp-wrap'; wrap.innerHTML=${JSON.stringify(html)};
        document.body.appendChild(wrap); return 1;
      })()`);
    }
  };
  const cleanup = async () => {
    await c.eval(`(()=>{ document.querySelectorAll('style[data-gp],#gp-wrap,#gp-x,.gpb-ribbon,.gpb-fleck').forEach(e=>e.remove()); return 1; })()`);
  };

  /* A */
  await inject(CSS_A, HTML_A, 'body');
  await sleep(900);
  await shot('/tmp/grad_a.png');
  await cleanup();

  /* B：金带 + 金屑（截到刚落下的状态） */
  await inject(CSS_B, HTML_B(flecks()), 'page');
  await sleep(1100);
  await c.eval(`document.querySelectorAll('.mask,.modal,.gate,.picker,#devGate').forEach(e=>{e.classList.remove('on');e.style.display='none';});window.scrollTo(0,0);`);
  await sleep(200);
  await shot('/tmp/grad_b.png');
  await cleanup();

  /* C */
  await inject(CSS_C, HTML_C, 'body');
  await sleep(900);
  await shot('/tmp/grad_c.png');
  await cleanup();

  /* 拼三联对照图（HTML 真渲染文字） */
  const b64 = async f => 'data:image/png;base64,' + (await readFile(f)).toString('base64');
  const [ia, ib, ic] = await Promise.all([b64('/tmp/grad_a.png'), b64('/tmp/grad_b.png'), b64('/tmp/grad_c.png')]);
  const mk = (tag, t1, t2, img) => `<div class="col"><div class="cap"><b>${tag}</b><span>${t1}</span><em>${t2}</em></div><img src="${img}"></div>`;
  const comp = `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
    *{box-sizing:border-box} body{margin:0;background:#EDEAE3;font-family:"Noto Serif SC","Songti SC","STSong",serif;padding:28px 28px 24px;width:1800px}
    h1{margin:0 0 4px;font-size:22px;color:#1E1D19;letter-spacing:.04em;font-weight:700}
    h1 small{font-size:13px;color:#6d6350;font-weight:400;letter-spacing:.06em;margin-left:10px}
    .row{display:grid;grid-template-columns:repeat(3,1fr);gap:22px;margin-top:16px}
    .cap{display:flex;align-items:baseline;gap:8px;margin-bottom:9px;height:30px}
    .cap b{font-size:15px;color:#1E1D19;letter-spacing:.02em;background:#1E1D19;color:#E8C989;padding:3px 9px;border-radius:4px;font-family:system-ui,-apple-system,"PingFang SC",sans-serif}
    .cap span{font-size:15px;color:#1E1D19;font-weight:700;font-family:"PingFang SC",system-ui,sans-serif;letter-spacing:.02em}
    .cap em{font-style:normal;font-size:11.5px;color:#7a6f58;margin-left:auto;font-family:"PingFang SC",system-ui,sans-serif}
    img{width:100%;display:block;border-radius:16px;border:1px solid #D8D2C4;box-shadow:0 6px 22px rgba(30,29,25,.12)}
    .ft{margin-top:14px;font-size:11.5px;color:#6d6350;letter-spacing:.03em}
  </style></head><body>
  <h1>结业日 · 学生端三版小惊喜 <small>真机 390×844 渲染 · 学生 刘恒搏（考前05班 · 三模 224 · 抽签 No.35）</small></h1>
  <div class="row">
    ${mk('A', '结业纪念封', '打开系统即见一次（全屏）', ia)}
    ${mk('B', '首页金带 + 金屑', '不弹层，轻量 · 今日内出现一次', ib)}
    ${mk('C', '我的结业纪念卡', '可保存竖版卡（弹层 / 我的页）', ic)}
  </div>
  <div class="ft">文案与数字为样张示意（姓名/班级/三模/抽签为生产真数据），寄语可按主理人意思替换；三版可任选、也可组合。</div>
  </body></html>`;
  await writeFile('/tmp/grad_compare.html', comp);
  const t2 = await c.send('Target.createTarget', { url: 'file:///tmp/grad_compare.html' });
  const l = await (await jf('http://127.0.0.1:5641/json/list')).json();
  const pg = l.find(x => x.url.indexOf('grad_compare') >= 0) || l.find(x => x.type === 'page');
  const c2 = await Cdp.conn(pg.webSocketDebuggerUrl);
  await c2.send('Page.enable');
  await c2.send('Emulation.setDeviceMetricsOverride', { width: 1800, height: 1100, deviceScaleFactor: 1, mobile: false });
  await sleep(1500);
  const dim = await c2.eval(`({w:1800,h:document.documentElement.scrollHeight})`);
  const s = await c2.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip: { x: 0, y: 0, width: 1800, height: dim.h, scale: 1 } });
  await writeFile('/tmp/grad_compare.png', Buffer.from(s.data, 'base64'));
  console.log('✅ 对照图：/tmp/grad_compare.png ' + dim.w + 'x' + dim.h);
} finally { try { chrome && chrome.kill(); } catch { } }
