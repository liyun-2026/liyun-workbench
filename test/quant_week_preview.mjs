/** 量化改周结 · 真渲染三屏预览（教务量化页 / 看板量化块 / 学生端量化页）
 *   node test/quant_week_preview.mjs [端口]
 * 只为出图给人看：造「本周 3 笔 + 上周 2 笔」，本周班分和累计分不一样，肉眼能分辨。
 */
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

for (const k of ['HTTP_PROXY','HTTPS_PROXY','http_proxy','https_proxy','ALL_PROXY','all_proxy']) delete process.env[k];
process.env.NO_PROXY = '*';
const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.argv[2] || 5471);
const BASE = `http://127.0.0.1:${PORT}`;
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const OUT = path.join(dir, 'test', '.shots', 'quant');

const sleep = ms => new Promise(r => setTimeout(r, ms));
const jfetch = (u, o = {}) => fetch(u, { ...o, signal: AbortSignal.timeout(8000) });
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
  send(m, p = {}){ const id = ++this.id; this.ws.send(JSON.stringify({ id, method: m, params: p }));
    return new Promise((res, rej) => this.waiting.set(id, { res, rej })); }
  once(m){ return new Promise(res => { const set = this.events.get(m) || new Set(); const fn = p => { set.delete(fn); res(p); }; set.add(fn); this.events.set(m, set); }); }
  async eval(e, t = 90000){ const r = await this.send('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true, timeout: t });
    if (r.exceptionDetails) throw new Error('页面报错：' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text)); return r.result.value; }
}

const server = spawn(process.execPath, [path.join(dir, 'test', 'dev-server.mjs'), String(PORT)], { cwd: dir, stdio: 'ignore' });
let chrome;
try {
  await mkdir(OUT, { recursive: true });
  await waitFor(async () => (await jfetch(`${BASE}/api/sync`, { method:'POST', headers:{'content-type':'application/json'}, body:'{"action":"hello"}' })).ok, { what:'预览服务', tries: 40 });
  try { await jfetch(`${BASE}/api/dev-reset`, { method:'POST' }); } catch {}

  const profile = await mkdtemp(path.join(tmpdir(), 'qw-'));
  chrome = spawn(CHROME, ['--headless=new','--no-sandbox','--disable-gpu','--disable-dev-shm-usage',
    '--remote-debugging-port=5472',`--user-data-dir=${profile}`,'--no-first-run','--no-default-browser-check',
    '--disable-extensions','--no-proxy-server','--force-device-scale-factor=2','about:blank'], { stdio:'ignore' });
  const target = await waitFor(async () => {
    const list = await (await jfetch('http://127.0.0.1:5472/json/list')).json();
    return list.find(p => p.type === 'page' && p.webSocketDebuggerUrl);
  }, { what:'调试端口' });
  const cdp = await Cdp.connect(target.webSocketDebuggerUrl);
  await cdp.send('Runtime.enable'); await cdp.send('Page.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 1000, deviceScaleFactor: 2, mobile: false });
  const loaded = cdp.once('Page.loadEventFired');
  await cdp.send('Page.navigate', { url: `${BASE}/` }); await loaded;
  await sleep(2200);
  await cdp.eval(`(() => { const s = document.getElementById('splash'); if (s) { s.style.opacity='0'; s.style.display='none'; } })()`);

  /* 登录 */
  const lg = await cdp.eval(`(async () => {
    if (!Auth.mode) await Auth.probe();
    document.getElementById('gUser').value = '李老师';
    document.getElementById('gPass').value = 'liyun2026';
    await Auth.submit();
    await new Promise(r => setTimeout(r, 1600));
    return { ok: !document.getElementById('gate').classList.contains('on') };
  })()`);
  if (!lg.ok) throw new Error('登录失败');

  /* 造数：本周 3 笔（+30 +10 −5）→ 135，上周 2 笔（+10 −20）→ 累计 125 */
  const info = await cdp.eval(`(async () => {
    const c = Store.upsert('classes', { name: '考前06班' });
    ['谢一鸣','徐显锋','李思远','张予诺','王子涵'].forEach(n => Store.upsert('students', { classId: c.id, name: n }));
    const today = Util.today();
    const ws = Quant.weekStart(today);
    const d = (from, n) => Util.dateOf(new Date(new Date(from + 'T00:00:00').getTime() + n * 86400000));
    const pv = d(ws, -1);                       // 上周日
    let u = Date.now();
    const add = (date, label, delta) => Store.upsert('quant_log', { id: Util.uid(), clsId: c.id, date, label, delta, _u: (u += 1000) });
    add(today, '全勤（本周）', 30);
    add(today, '教室卫生与安全排查 合格', 10);
    add(d(ws, 1), '上课玩手机或做与学习无关的事', -5);
    add(pv, '全勤（上周）', 10);
    add(d(pv, -1), '教室卫生 不合格', -20);
    Store.upsert('notices', { text: '本周六上午 9 点统考模拟，全体学员务必到场', date: today });
    Store.set('_qCls', c.id);
    App.go('quant');
    await new Promise(r => setTimeout(r, 900));
    Quant.render();
    await new Promise(r => setTimeout(r, 500));
    return { cid: c.id, today, ws, week: Quant.weekRange(), no: Quant.weekNo(), score: Quant.score(c.id), all: Quant.scoreAll(c.id) };
  })()`);
  console.log('  数据：', JSON.stringify(info));

  const clip = async (sel, name, extra = 0) => {
    const b = await cdp.eval(`(() => { const e = document.querySelector(${JSON.stringify(sel)});
      if (!e) return null; const r = e.getBoundingClientRect();
      return { x: r.x + window.scrollX, y: r.y + window.scrollY, w: r.width, h: r.height }; })()`);
    if (!b) throw new Error('找不到 ' + sel);
    const r = await cdp.send('Page.captureScreenshot', { format:'png', captureBeyondViewport:true, fromSurface:true,
      clip: { x: Math.max(0, b.x - 4), y: Math.max(0, b.y - 4), width: b.w + 8, height: b.h + 8 + extra, scale: 1 } });
    await writeFile(path.join(OUT, name), Buffer.from(r.data, 'base64'));
    console.log('  📸 ' + name + ' ' + Math.round(b.w) + '×' + Math.round(b.h + extra));
  };

  /* ① 教务「量化」页 */
  await clip('#page-quant', 'wk_teach.png');

  /* ② 看板量化块 */
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 900, deviceScaleFactor: 2, mobile: false });
  await sleep(600);
  await cdp.eval(`(async () => { Board.setMode('dash'); Board.enter(); await new Promise(r => setTimeout(r, 1400)); Board.paintQuant(); await new Promise(r => setTimeout(r, 400)); })()`);
  await clip('#bdQuant', 'wk_board.png');

  /* ③ 学生端量化页（借用假身份点亮） */
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true, screenWidth: 390, screenHeight: 844 });
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  await sleep(700);
  await cdp.eval(`(async () => {
    const cid = Store.list('classes').find(c => c.name === '考前06班').id;
    const stu = Store.list('students').find(s => s.classId === cid && s.name === '谢一鸣');
    const sid = stu ? stu.id : '';
    /* 给「我的加扣分」也造两笔本周的（今日作业已交 +1、晚自习过关 +1），别让预览看着像坏了 */
    const _t = Util.today();
    Store.upsert('hwchk:' + _t, { id: 'pv_hw1', classId: cid, studentId: sid, done: true, date: _t, _u: Date.now() });
    Store.upsert('night:' + _t, { id: 'pv_nt1', classId: cid, studentId: sid, st: '过', date: _t, _u: Date.now() + 1 });
    Store.upsert('quant_rules', { id:'r_cls:fullAtt', key:'cls:fullAtt', label:'全勤（无请假 / 迟到 / 早退 / 旷课，班级）', delta:30 });
    Store.upsert('quant_rules', { id:'r_cls:cleanOk', key:'cls:cleanOk', label:'教室卫生与安全排查 合格', delta:10 });
    Store.upsert('quant_rules', { id:'r_cls:phone', key:'cls:phone', label:'上课玩手机或做与学习无关的事（每人次）', delta:-5 });
    const _c = Stu.clsId, _r = Stu.rec, _i = Stu.sid, _o = StuQuant.isOfficer;
    Stu.clsId = () => cid;
    Stu.rec = () => ({ id: sid, name: '谢一鸣', classId: cid });
    Stu.sid = () => sid;
    StuQuant.isOfficer = () => false;
    document.querySelectorAll('.page').forEach(p => p.classList.remove('on'));
    document.getElementById('page-stuQuant').classList.add('on');
    StuQuant.render();
    await new Promise(r => setTimeout(r, 500));
    Stu.clsId = _c; Stu.rec = _r; Stu.sid = _i; StuQuant.isOfficer = _o;
  })()`);
  const h = await cdp.eval(`(() => { const m = document.getElementById('main'); if (m) m.scrollTop = 0;
    const e = document.getElementById('page-stuQuant'); return Math.ceil(e.getBoundingClientRect().height); })()`);
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: Math.max(900, h + 240), deviceScaleFactor: 2, mobile: true, screenWidth: 390, screenHeight: Math.max(900, h + 240) });
  await sleep(900);
  const b3 = await cdp.eval(`(() => { const m = document.getElementById('main'); if (m) m.scrollTop = 0; window.scrollTo(0,0);
    const e = document.getElementById('page-stuQuant'); const r = e.getBoundingClientRect();
    const head = document.querySelector('#page-stuQuant .page-title');
    const top = head ? Math.min(r.y, head.getBoundingClientRect().y) - 8 : r.y - 8;
    return { x: r.x + window.scrollX, y: top + window.scrollY, w: r.width, h: Math.min(r.height + (r.y - top), 1240) }; })()`);
  const r3 = await cdp.send('Page.captureScreenshot', { format:'png', captureBeyondViewport:true, fromSurface:true,
    clip: { x: Math.max(0, b3.x), y: Math.max(0, b3.y), width: b3.w, height: b3.h, scale: 1 } });
  await writeFile(path.join(OUT, 'wk_stu.png'), Buffer.from(r3.data, 'base64'));
  console.log('  📸 wk_stu.png ' + Math.round(b3.w) + '×' + Math.round(b3.h));
} finally {
  try { chrome && chrome.kill('SIGKILL'); } catch {}
  try { server.kill('SIGKILL'); } catch {}
}
