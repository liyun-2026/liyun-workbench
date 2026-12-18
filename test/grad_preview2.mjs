/**
 * 结业日小惊喜 · 重排版（去掉抽签顺序，固定版式）真机预览（只读注入，不改生产）
 *   node test/grad_preview2.mjs
 * 出图：/tmp/grad2_a.png / /tmp/grad2_b.png / /tmp/grad2_c.png → 拼 /tmp/grad2_compare.png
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
const NAME = '刘恒搏', CLS = '考前05班';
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
  async eval(x) { const r = await this.send('Runtime.evaluate', { expression: x, awaitPromise: true, returnByValue: true, timeout: 180000 });
    if (r.exceptionDetails) throw new Error('页面报错：' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text)); return r.result.value; }
}

/* ── 共用：无分数、无抽签号；只有 姓名 / 班级 ── */
const SERIF = 'var(--serif,"Noto Serif SC","Songti SC","STSong",serif)';

/* ── A · 结业纪念封（全屏，固定版式）── */
const CSS_A = `
#gpa-ov{position:fixed;inset:0;z-index:99999;background:#12110D;display:flex;align-items:center;justify-content:center;padding:26px 22px;box-sizing:border-box;animation:gpa-in .45s ease both}
#gpa-ov::before{content:"";position:absolute;inset:0;background:radial-gradient(120% 55% at 50% 12%,rgba(201,171,124,.16),transparent 62%);pointer-events:none}
@keyframes gpa-in{from{opacity:0}to{opacity:1}}
.gpa-fr{position:relative;width:100%;max-width:344px;height:524px;border:1px solid rgba(201,171,124,.55);padding:36px 26px 28px;text-align:center;color:#E4D2AC;box-sizing:border-box;display:flex;flex-direction:column;align-items:center}
.gpa-fr::before{content:"";position:absolute;inset:5px;border:1px solid rgba(201,171,124,.18);pointer-events:none}
.gpa-fr::after{content:"";position:absolute;left:50%;top:5px;width:1px;height:16px;background:rgba(201,171,124,.4);transform:translateX(-.5px)}
.gpa-hd{font-size:10px;letter-spacing:.34em;color:#9E8A62;text-indent:.34em;line-height:16px}
.gpa-date{font-family:${SERIF};font-size:12px;letter-spacing:.24em;color:#C9AB7C;margin-top:10px;line-height:16px;text-indent:.24em}
.gpa-orn{display:flex;align-items:center;justify-content:center;gap:12px;margin-top:36px;height:20px;color:#C9AB7C;width:100%}
.gpa-orn i{display:block;width:44px;height:1px;background:linear-gradient(90deg,transparent,rgba(201,171,124,.7))}
.gpa-orn i:last-child{background:linear-gradient(90deg,rgba(201,171,124,.7),transparent)}
.gpa-orn b{font-family:${SERIF};font-size:15px;letter-spacing:.42em;text-indent:.42em;font-weight:400;line-height:20px}
.gpa-name{font-family:${SERIF};font-size:40px;letter-spacing:.16em;text-indent:.16em;line-height:52px;height:52px;margin-top:14px;color:#F0E3C6;white-space:nowrap}
.gpa-cls{margin-top:8px;font-size:11.5px;letter-spacing:.22em;text-indent:.22em;color:#9E8A62;line-height:16px;height:16px;white-space:nowrap}
.gpa-hr{width:100%;height:1px;margin:34px 0 30px;background:linear-gradient(90deg,transparent,rgba(201,171,124,.45),transparent);flex:none}
.gpa-wish{font-family:${SERIF};font-size:16px;line-height:34px;letter-spacing:.1em;color:#E8D9B8;height:68px;text-indent:.1em}
.gpa-sign{margin-top:10px;font-size:11px;letter-spacing:.18em;color:#9E8A62;line-height:18px;text-indent:.18em}
.gpa-btn{margin-top:auto;width:100%;height:44px;border:1px solid rgba(201,171,124,.65);background:transparent;color:#E8C989;font-family:${SERIF};font-size:13px;letter-spacing:.24em;text-indent:.24em;cursor:pointer;flex:none}
.gpa-foot{margin-top:14px;font-size:9.5px;letter-spacing:.26em;text-indent:.26em;color:#6E6147;line-height:14px}
`;
const HTML_A = `
<div id="gpa-ov"><div class="gpa-fr">
  <div class="gpa-hd">博艺教育 · 砺蕴教务</div>
  <div class="gpa-date">2026.12.18 · 结业日</div>
  <div class="gpa-orn"><i></i><b>结 业</b><i></i></div>
  <div class="gpa-name">${NAME}</div>
  <div class="gpa-cls">${CLS}</div>
  <div class="gpa-hr"></div>
  <div class="gpa-wish">愿你把熬过的夜，<br>都变成考场上的光。</div>
  <div class="gpa-sign">—— 结业快乐，前程似锦</div>
  <button class="gpa-btn" type="button">收下，继续出发</button>
  <div class="gpa-foot">2027 届考前集训 · 结业纪念</div>
</div></div>`;

/* ── B · 首页金带 + 金屑（固定三行结构）── */
const CSS_B = `
.gpb-ribbon{position:relative;display:block;width:100%;box-sizing:border-box;border-radius:14px;overflow:hidden;background:linear-gradient(135deg,#1E1D19,#2A2519 58%,#1E1D19);border:1px solid rgba(201,171,124,.4);padding:16px 18px 14px;color:#E4D2AC}
.gpb-ribbon::after{content:"";position:absolute;inset:4px;border:1px solid rgba(201,171,124,.16);border-radius:10px;pointer-events:none}
.gpb-top{display:flex;align-items:center;justify-content:space-between;height:16px}
.gpb-eyebrow{font-size:9.5px;letter-spacing:.3em;color:#9E8A62;line-height:16px}
.gpb-tag{font-size:9px;letter-spacing:.16em;color:#C9AB7C;border:1px solid rgba(201,171,124,.4);border-radius:99px;padding:2px 8px;line-height:12px}
.gpb-main{font-family:${SERIF};font-size:21px;letter-spacing:.1em;color:#F0E3C6;margin-top:10px;line-height:28px;height:28px;white-space:nowrap}
.gpb-main b{color:#E8C989;font-weight:600}
.gpb-bot{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-top:8px;height:16px}
.gpb-sub{font-size:10.5px;letter-spacing:.06em;line-height:16px;color:#9E8A62;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.gpb-go{flex:none;font-size:10.5px;letter-spacing:.1em;line-height:16px;color:#C9AB7C;white-space:nowrap}
.gpb-fleck{position:fixed;top:-14px;border-radius:1px;opacity:0;animation-name:gpb-fall;animation-timing-function:linear;animation-fill-mode:both;z-index:99990;pointer-events:none}
@keyframes gpb-fall{0%{transform:translateY(0) rotate(0);opacity:0}8%{opacity:.95}100%{transform:translateY(118vh) rotate(540deg);opacity:0}}
`;
function flecks() {
  let html = '';
  for (let i = 0; i < 24; i++) {
    const left = (i * 37 + 11) % 100, delay = ((i * 9) % 26) / 10, dur = 2.6 + ((i * 7) % 10) / 10;
    const c = ['#E8C989', '#C9AB7C', '#F0E3C6', '#B08A4F'][i % 4];
    html += `<span class="gpb-fleck" style="left:${left}%;background:${c};animation-delay:${delay}s;animation-duration:${dur}s;width:${4 + (i % 3) * 2}px;height:${7 + (i % 3) * 3}px"></span>`;
  }
  return html;
}
const HTML_B = (fh) => `
<div class="gpb-ribbon" role="button" tabindex="0">
  <div class="gpb-top"><span class="gpb-eyebrow">2026.12.18 · 结业日</span><span class="gpb-tag">2027 届考前集训</span></div>
  <div class="gpb-main">${NAME}，<b>结业快乐</b></div>
  <div class="gpb-bot"><span class="gpb-sub">今天是集训的最后一天</span><span class="gpb-go">收下纪念卡 ›</span></div>
</div>${fh}`;

/* ── C · 结业纪念卡（固定版式，去掉抽签/成绩）── */
const CSS_C = `
#gpc-mask{position:fixed;inset:0;z-index:99999;background:rgba(22,21,15,.86);display:flex;flex-direction:column;align-items:center;justify-content:center;padding:22px 20px;box-sizing:border-box;animation:gpc-in .45s ease both}
@keyframes gpc-in{from{opacity:0}to{opacity:1}}
.gpc-card{position:relative;width:100%;max-width:330px;height:484px;background:#F4EEDF;color:#26241f;box-sizing:border-box;padding:32px 26px 26px;text-align:center;border-radius:8px;box-shadow:0 18px 50px rgba(0,0,0,.5);display:flex;flex-direction:column;align-items:center}
.gpc-card::before{content:"";position:absolute;inset:7px;border:1px solid rgba(201,171,124,.75);border-radius:4px;pointer-events:none}
.gpc-card::after{content:"";position:absolute;inset:11px;border:1px dashed rgba(201,171,124,.4);border-radius:2px;pointer-events:none}
.gpc-hd{font-size:9.5px;letter-spacing:.3em;text-indent:.3em;color:#8A7A5A;line-height:14px}
.gpc-title{font-family:${SERIF};font-size:25px;letter-spacing:.32em;text-indent:.32em;color:#1E1D19;margin-top:14px;line-height:34px;height:34px}
.gpc-for{font-size:10.5px;letter-spacing:.26em;text-indent:.26em;color:#8A7A5A;margin-top:22px;line-height:14px}
.gpc-name{font-family:${SERIF};font-size:36px;letter-spacing:.16em;text-indent:.16em;color:#1E1D19;margin-top:10px;line-height:48px;height:48px;white-space:nowrap}
.gpc-cls{font-size:11px;letter-spacing:.2em;text-indent:.2em;color:#8A7A5A;margin-top:6px;line-height:16px;height:16px}
.gpc-ul{width:96px;height:1px;margin-top:16px;background:rgba(194,86,80,.55);flex:none}
.gpc-txt{font-family:${SERIF};font-size:12.5px;line-height:24px;letter-spacing:.06em;color:#4A4438;margin-top:14px;text-indent:.06em}
.gpc-bot{display:flex;justify-content:space-between;align-items:center;width:100%;margin-top:auto}
.gpc-date{font-family:${SERIF};font-size:11.5px;letter-spacing:.14em;color:#4A4438;text-align:left;line-height:16px}
.gpc-logo{display:block;height:30px;width:auto;flex:none;opacity:.92}
.gpc-save{margin-top:18px;border:1px solid rgba(201,171,124,.7);background:transparent;color:#E8C989;font-size:12px;letter-spacing:.2em;text-indent:.2em;padding:10px 26px;border-radius:999px;cursor:pointer}
`;
const HTML_C = `
<div id="gpc-mask">
  <div class="gpc-card">
    <div class="gpc-hd">博艺教育 · 砺蕴教务</div>
    <div class="gpc-title">结业纪念</div>
    <div class="gpc-for">兹 证 明</div>
    <div class="gpc-name">${NAME}</div>
    <div class="gpc-cls">${CLS}</div>
    <div class="gpc-ul"></div>
    <div class="gpc-txt">同学于 2026 年圆满完成<br>博艺 2027 届考前集训全部课程<br>准予结业</div>
    <div class="gpc-bot"><div class="gpc-date">2026 年 12 月 18 日</div><img class="gpc-logo" src="https://liyun2026.top/assets/brand-lock.png" alt="博艺 · 砺蕴"></div>
  </div>
  <button class="gpc-save" type="button">保存纪念卡</button>
</div>`;

let chrome;
try {
  const profile = await mkdtemp(path.join(tmpdir(), 'gp2-'));
  chrome = spawn(CHROME, ['--headless=new', '--no-sandbox', '--disable-gpu', '--hide-scrollbars',
    '--remote-debugging-port=5661', `--user-data-dir=${profile}`, '--no-first-run', '--no-proxy-server', 'about:blank'], { stdio: 'ignore' });
  const t = await waitFor(async () => { const l = await (await jf('http://127.0.0.1:5661/json/list')).json(); return l.find(x => x.type === 'page' && x.webSocketDebuggerUrl); });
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
    await new Promise(r=>setTimeout(r,3000));
    for(let i=0;i<8;i++){ if(document.getElementById('gradRibbon')) break; await new Promise(r=>setTimeout(r,800)); }
    document.querySelectorAll('.mask,.modal,.gate,.picker,#devGate').forEach(e=>{e.classList.remove('on');e.style.display='none';});
    /* 预览期间清掉线上已有的旧版惊喜与本机标记，避免互相干扰 */
    document.querySelectorAll('#gradLetter,#gradRibbon,#gradFlecks,#gradCardMask').forEach(e=>e.remove());
    window.scrollTo(0,0);
    return { name:(Stu.rec()||{}).name||'', cls:Util.clsName(Stu.clsId())||'' };
  })()`);
  console.log('页面：', JSON.stringify(prep));

  const shot = async (out) => { const s = await c.send('Page.captureScreenshot', { format: 'png' }); await writeFile(out, Buffer.from(s.data, 'base64')); console.log('出图：' + out); };
  const inject = async (css, html, where) => {
    await c.eval(`(()=>{
      document.querySelectorAll('style[data-gp2]').forEach(e=>e.remove());
      document.querySelectorAll('#gp2-wrap,#gpa-ov,#gpc-mask,.gpb-fleck').forEach(e=>e.remove());
      const st=document.createElement('style'); st.setAttribute('data-gp2','1'); st.textContent=${JSON.stringify(css)}; document.head.appendChild(st);
      const w=document.createElement('div'); w.id='gp2-wrap'; w.innerHTML=${JSON.stringify(html)};
      ${where === 'page'
        ? `w.style.cssText='display:block;width:100%;grid-column:1/-1;order:2;margin:0 0 6px'; const a=document.getElementById('stuSub'); a.insertAdjacentElement('afterend', w);`
        : `document.body.appendChild(w);`}
      document.querySelectorAll('.mask,.modal,.gate,.picker,#devGate').forEach(e=>{e.classList.remove('on');e.style.display='none';});
      window.scrollTo(0,0);
      return 1;
    })()`);
  };
  const cleanup = async () => { await c.eval(`(()=>{ document.querySelectorAll('style[data-gp2],#gp2-wrap,#gpa-ov,#gpc-mask,.gpb-fleck').forEach(e=>e.remove()); return 1; })()`); };

  await inject(CSS_A, HTML_A, 'body'); await sleep(900); await shot('/tmp/grad2_a.png'); await cleanup();
  await inject(CSS_B, HTML_B(flecks()), 'page'); await sleep(1100);
  await c.eval(`document.querySelectorAll('.mask,.modal,.gate,.picker,#devGate').forEach(e=>{e.classList.remove('on');e.style.display='none';});window.scrollTo(0,0);`);
  await sleep(200); await shot('/tmp/grad2_b.png'); await cleanup();
  await inject(CSS_C, HTML_C, 'body'); await sleep(600); await c.eval(`(async()=>{const im=document.querySelector('.gpc-logo'); if(im && !im.complete) await new Promise(r=>{im.onload=r;im.onerror=r;}); return im?im.naturalWidth:0;})()`); await sleep(400); await shot('/tmp/grad2_c.png'); await cleanup();

  /* 拼三联对照（1800 宽） */
  const b64 = async f => 'data:image/png;base64,' + (await readFile(f)).toString('base64');
  const [ia, ib, ic] = await Promise.all([b64('/tmp/grad2_a.png'), b64('/tmp/grad2_b.png'), b64('/tmp/grad2_c.png')]);
  const mk = (tag, t1, t2, img) => `<div class="col"><div class="cap"><b>${tag}</b><span>${t1}</span><em>${t2}</em></div><img src="${img}"></div>`;
  const comp = `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
    *{box-sizing:border-box} body{margin:0;background:#EDEAE3;font-family:"Noto Serif SC","Songti SC","STSong",serif;padding:28px 28px 24px;width:1800px}
    h1{margin:0 0 4px;font-size:22px;color:#1E1D19;letter-spacing:.04em;font-weight:700}
    h1 small{font-size:13px;color:#6d6350;font-weight:400;letter-spacing:.06em;margin-left:10px}
    .row{display:grid;grid-template-columns:repeat(3,1fr);gap:22px;margin-top:16px}
    .cap{display:flex;align-items:baseline;gap:8px;margin-bottom:9px;height:30px}
    .cap b{font-size:15px;letter-spacing:.02em;background:#1E1D19;color:#E8C989;padding:3px 9px;border-radius:4px;font-family:system-ui,-apple-system,"PingFang SC",sans-serif}
    .cap span{font-size:15px;color:#1E1D19;font-weight:700;font-family:"PingFang SC",system-ui,sans-serif;letter-spacing:.02em}
    .cap em{font-style:normal;font-size:11.5px;color:#7a6f58;margin-left:auto;font-family:"PingFang SC",system-ui,sans-serif}
    img{width:100%;display:block;border-radius:16px;border:1px solid #D8D2C4;box-shadow:0 6px 22px rgba(30,29,25,.12)}
    .ft{margin-top:14px;font-size:11.5px;color:#6d6350;letter-spacing:.03em}
  </style></head><body>
  <h1>结业日小惊喜 · 重排版 <small>真机 390×844 渲染 · 已去掉抽签顺序 · 固定版式 · 学生 刘恒搏（考前05班）</small></h1>
  <div class="row">
    ${mk('A', '结业纪念封', '全屏 · 打开一次', ia)}
    ${mk('B', '首页金带 + 金屑', '不弹层 · 今日一次', ib)}
    ${mk('C', '结业纪念卡', '点金带打开 · 可保存', ic)}
  </div>
  <div class="ft">三版统一去掉抽签号与成绩，只留姓名 + 班级；版式尺寸写死（纪念封 344×524、卡 330×484、金带三行定高），2~4 字姓名不跳行。</div>
  </body></html>`;
  await writeFile('/tmp/grad2_compare.html', comp);
  await c.send('Target.createTarget', { url: 'file:///tmp/grad2_compare.html' });
  const l = await (await jf('http://127.0.0.1:5661/json/list')).json();
  const pg = l.find(x => x.url.indexOf('grad2_compare') >= 0) || l.find(x => x.type === 'page');
  const c2 = await Cdp.conn(pg.webSocketDebuggerUrl);
  await c2.send('Page.enable');
  await c2.send('Emulation.setDeviceMetricsOverride', { width: 1800, height: 1100, deviceScaleFactor: 1, mobile: false });
  await sleep(1500);
  const dim = await c2.eval(`({w:1800,h:document.documentElement.scrollHeight})`);
  const s = await c2.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip: { x: 0, y: 0, width: 1800, height: dim.h, scale: 1 } });
  await writeFile('/tmp/grad2_compare.png', Buffer.from(s.data, 'base64'));
  console.log('✅ 对照图：/tmp/grad2_compare.png ' + dim.w + 'x' + dim.h);
} finally { try { chrome && chrome.kill(); } catch { } }
