/**
 * 结业日小惊喜（v216）线上验收
 *   node test/grad_verify.mjs            ← 学生 kq05-19 全流程 + 超管不出现
 * 只读（只在浏览器本地 localStorage 留标记，不写云端）。
 */
import { spawn } from 'node:child_process';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
for (const k of ['HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy', 'ALL_PROXY', 'all_proxy']) delete process.env[k];
process.env.NO_PROXY = '*';
const BASE = 'https://liyun2026.top';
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
  async eval(x) { const r = await this.send('Runtime.evaluate', { expression: x, awaitPromise: true, returnByValue: true, timeout: 180000 });
    if (r.exceptionDetails) throw new Error('页面报错：' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text)); return r.result.value; }
}

let pass = 0, fail = 0;
const ck = (ok, msg, extra) => { if (ok) { pass++; console.log('  ✅ ' + msg); } else { fail++; console.log('  ❌ ' + msg + (extra ? ' — ' + extra : '')); } };

async function boot(user, pass, port) {
  const profile = await mkdtemp(path.join(tmpdir(), 'gv-'));
  const chrome = spawn(CHROME, ['--headless=new', '--no-sandbox', '--disable-gpu', '--hide-scrollbars',
    `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, '--no-first-run', '--no-proxy-server', 'about:blank'], { stdio: 'ignore' });
  const t = await waitFor(async () => { const l = await (await jf(`http://127.0.0.1:${port}/json/list`)).json(); return l.find(x => x.type === 'page' && x.webSocketDebuggerUrl); });
  const c = await Cdp.conn(t.webSocketDebuggerUrl);
  await c.send('Runtime.enable'); await c.send('Page.enable');
  await c.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
  await c.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  const ld = c.once('Page.loadEventFired');
  await c.send('Page.navigate', { url: BASE + '/?nosw=1' }); await ld; await sleep(2400);
  const login = await c.eval(`(async()=>{
    if(!Auth.mode) await Auth.probe();
    document.getElementById('gUser').value=${JSON.stringify(user)};
    document.getElementById('gPass').value=${JSON.stringify(pass)};
    await Auth.submit();
    await new Promise(r=>setTimeout(r,5500));
    return { role:Auth.role()||'ok', sid:Auth.studentId()||'' };
  })()`);
  return { chrome, c, login };
}

try {
  /* ── ① 学生 kq05-19 ── */
  const st = await boot('kq05-19', 'by611017', 5651);
  console.log('① 学生登录：', JSON.stringify(st.login));
  const s1 = await st.c.eval(`(async()=>{
    if (window.App && App.go) App.go('stuHome');
    await new Promise(r=>setTimeout(r,1800));
    document.querySelectorAll('.mask,.modal,.gate,.picker,#devGate').forEach(e=>{e.classList.remove('on');e.style.display='none';});
    const L=document.getElementById('gradLetter'), R=document.getElementById('gradRibbon');
    const F=document.getElementById('gradFlecks');
    return { role:Auth.role(), letter:!!L, letterTxt:L?L.innerText.replace(/\\s+/g,' ').trim():'',
             ribbon:!!R, ribbonTxt:R?R.innerText.replace(/\\s+/g,' ').trim():'',
             flecks:F?F.querySelectorAll('.gxf').length:0, fleckFlag:localStorage.getItem('grad2027_fleck')||'0',
             lsSlot:localStorage.getItem('grad2027_letter')||'0' };
  })()`);
  console.log('  首屏：', JSON.stringify(s1));
  ck(st.login.role === 'student', '真学生登录 kq05-19');
  ck(s1.letter, 'A 结业纪念封出现');
  ck(/刘恒搏/.test(s1.letterTxt) && /考前05班/.test(s1.letterTxt) && /结业日/.test(s1.letterTxt), '纪念封含 姓名/班级/结业日');
  ck(!/224|300|三模|成绩|分数/.test(s1.letterTxt), '纪念封不出现成绩', s1.letterTxt);
  ck(s1.ribbon, 'B 首页金带出现');
  ck(/刘恒搏/.test(s1.ribbonTxt) && /结业快乐/.test(s1.ribbonTxt), '金带文案正确');
  ck(!/224|300|三模|成绩|分数/.test(s1.ribbonTxt), '金带不出现成绩');
  ck(!/抽签|No\.|35/.test(s1.letterTxt + ' ' + s1.ribbonTxt), '纪念封/金带不出现抽签顺序');
  ck(s1.fleckFlag === '1', '金屑已触发（每设备一次）');

  const shot = async (c, out) => { const s = await c.send('Page.captureScreenshot', { format: 'png' }); await writeFile(out, Buffer.from(s.data, 'base64')); console.log('  出图：' + out); };
  await shot(st.c, '/tmp/grad_v_letter.png');

  /* 关掉纪念封 → 再刷新不应再弹 */
  const s2 = await st.c.eval(`(async()=>{
    document.querySelector('.gxa-btn').click();
    await new Promise(r=>setTimeout(r,300));
    return { letter:!!document.getElementById('gradLetter'), ls:localStorage.getItem('grad2027_letter')||'0' };
  })()`);
  ck(!s2.letter && s2.ls === '1', '点「收下，继续出发」后关闭并记标记');

  const ld = st.c.once('Page.loadEventFired');
  await st.c.send('Page.reload'); await ld; await sleep(5200);
  const s3 = await st.c.eval(`(async()=>{
    if (window.App && App.go) App.go('stuHome');
    await new Promise(r=>setTimeout(r,1800));
    document.querySelectorAll('.mask,.modal,.gate,.picker,#devGate').forEach(e=>{e.classList.remove('on');e.style.display='none';});
    const R=document.getElementById('gradRibbon');
    return { letter:!!document.getElementById('gradLetter'), ribbon:!!R, ribbonTxt:R?R.innerText.replace(/\\s+/g,' ').trim():'' };
  })()`);
  ck(!s3.letter, '刷新后纪念封不再弹（每设备一次）');
  ck(s3.ribbon, '刷新后金带仍在');
  await shot(st.c, '/tmp/grad_v_ribbon.png');

  /* 点金带 → C 纪念卡 */
  const s4 = await st.c.eval(`(async()=>{
    document.querySelector('.gxb-ribbon').click();
    await new Promise(r=>setTimeout(r,500));
    const M=document.getElementById('gradCardMask');
    const im=M?M.querySelector('.gxc-logo'):null;
    return { card:!!M, cardTxt:M?M.innerText.replace(/\\s+/g,' ').trim():'',
             logo:im?{ok:im.complete&&im.naturalWidth>0,nw:im.naturalWidth,nh:im.naturalHeight,src:im.getAttribute('src'),h:Math.round(im.getBoundingClientRect().height)}:null };
  })()`);
  console.log('  纪念卡：', s4.cardTxt);
  ck(s4.card, 'C 结业纪念卡弹出');
  ck(/刘恒搏/.test(s4.cardTxt) && /结业纪念/.test(s4.cardTxt) && /2026 年 12 月 18 日/.test(s4.cardTxt), '纪念卡含 姓名/标题/日期');
  ck(!/224|300|三模|成绩|分数/.test(s4.cardTxt), '纪念卡不出现成绩');
  ck(!/抽签|No\.|35/.test(s4.cardTxt), '纪念卡不出现抽签顺序');
  ck(!!(s4.logo && s4.logo.ok && s4.logo.h === 30), '纪念卡右下角博艺+砺蕴 logo 已加载（高 30px）', JSON.stringify(s4.logo));
  await shot(st.c, '/tmp/grad_v_card.png');
  const s5 = await st.c.eval(`(async()=>{
    document.querySelector('.gxc-save').click();
    await new Promise(r=>setTimeout(r,300));
    return { card:!!document.getElementById('gradCardMask'), toast:(document.body.innerText.indexOf('截图')>=0) };
  })()`);
  ck(!s5.card, '点「保存纪念卡」关闭并提示截图保存');
  st.chrome.kill();

  /* ── ② 非学生（教务 super）不该出现 ── */
  const tc = await boot('谢一鸣', 'xym200627', 5652);
  console.log('② 教务登录：', JSON.stringify(tc.login));
  const t1 = await tc.c.eval(`(async()=>{
    await new Promise(r=>setTimeout(r,2500));
    return { letter:!!document.getElementById('gradLetter'), ribbon:!!document.getElementById('gradRibbon'),
             flecks:!!document.getElementById('gradFlecks') };
  })()`);
  ck(!t1.letter && !t1.ribbon && !t1.flecks, '教务端不出现结业小惊喜');
  tc.chrome.kill();

  console.log('\n结果：' + (fail ? '❌ ' + fail + ' 项没过（过 ' + pass + '）' : '✅ 全部通过（' + pass + ' 项）'));
  process.exit(fail ? 1 : 0);
} catch (e) {
  console.error('✗ 异常：' + e.message);
  process.exit(1);
}
