/**
 * 「个人加扣分」定稿预览：教务端（乙 摘要通栏）+ 学生端只读
 *   node test/stuq_final.mjs [端口] [输出目录]
 * 输出：<out>/staff.png <out>/student.png（均 @2x，本地 dev 库现造数据）
 */
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

for (const k of ['HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy', 'ALL_PROXY', 'all_proxy']) delete process.env[k];
process.env.NO_PROXY = '*';

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.argv[2] || 5401);
const BASE = `http://127.0.0.1:${PORT}`;
const OUT = process.argv[3] || path.join(dir, 'test', '.shots', 'stuq');
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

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
  send(method, params = {}){ const id = ++this.id; this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((res, rej) => this.waiting.set(id, { res, rej })); }
  once(method){ return new Promise(res => { const set = this.events.get(method) || new Set(); const fn = p => { set.delete(fn); res(p); }; set.add(fn); this.events.set(method, set); }); }
  async eval(expr, timeout = 90000){ const r = await this.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true, timeout });
    if (r.exceptionDetails) throw new Error('页面报错：' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text)); return r.result.value; }
}
async function clip(cdp, sel, name, pad = 14){
  const rect = await cdp.eval(`(() => {
    const el = document.querySelector(${JSON.stringify(sel)});
    if (!el) return null;
    el.scrollIntoView({ block: 'start' });
    const r = el.getBoundingClientRect();
    return { x: r.x, y: r.y, w: r.width, h: r.height };
  })()`);
  await sleep(420);
  const rect2 = await cdp.eval(`(() => {
    const r = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect();
    return { x: r.x, y: r.y, w: r.width, h: r.height };
  })()`);
  const r = await cdp.send('Page.captureScreenshot', {
    format: 'png', captureBeyondViewport: true,
    clip: { x: Math.max(0, Math.round(rect2.x - pad)), y: Math.max(0, Math.round(rect2.y - pad)),
      width: Math.round(rect2.w + pad * 2), height: Math.round(rect2.h + pad * 2), scale: 2 },
  });
  await writeFile(path.join(OUT, name), Buffer.from(r.data, 'base64'));
  console.log('📸 ' + name, JSON.stringify(rect2));
}

const server = spawn(process.execPath, [path.join(dir, 'test', 'dev-server.mjs'), String(PORT)], { cwd: dir, stdio: 'ignore' });
let chrome;
try {
  await mkdir(OUT, { recursive: true });
  await waitFor(async () => (await jfetch(`${BASE}/api/sync`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"action":"hello"}' })).ok, { what: '预览服务', tries: 40 });
  try { await jfetch(`${BASE}/api/dev-reset`, { method: 'POST' }); } catch {}

  const profile = await mkdtemp(path.join(tmpdir(), 'stuqf-chrome-'));
  chrome = spawn(CHROME, ['--headless=new', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage',
    '--remote-debugging-port=5402', `--user-data-dir=${profile}`, '--no-first-run',
    '--no-default-browser-check', '--disable-extensions', '--no-proxy-server', 'about:blank'], { stdio: 'ignore' });
  const target = await waitFor(async () => { const l = await (await jfetch('http://127.0.0.1:5402/json/list')).json(); return l.find(t => t.type === 'page' && t.webSocketDebuggerUrl); }, { what: 'Chrome 调试端口', tries: 40 });
  const cdp = await Cdp.connect(target.webSocketDebuggerUrl);
  await cdp.send('Runtime.enable'); await cdp.send('Page.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 2, mobile: false });
  const loaded = cdp.once('Page.loadEventFired');
  await cdp.send('Page.navigate', { url: `${BASE}/?nosw=1` }); await loaded;
  await sleep(2200);

  await cdp.eval(`(async () => {
    if (!Auth.mode) await Auth.probe();
    document.getElementById('gUser').value = '李老师';
    document.getElementById('gPass').value = 'liyun2026';
    await Auth.submit();
    await new Promise(r => setTimeout(r, 1600));
  })()`);

  const seeded = await cdp.eval(`(async () => {
    const today = Util.today();
    const back = n => { const d = new Date(today + 'T00:00:00'); d.setDate(d.getDate() - n); return Util.dateOf(d); };
    const cls = Store.upsert('classes', { name: '考前05班' });
    const names = ['刘恒搏','王梓涵','李思远','张予诺','陈可儿','刘浩然','赵一诺','孙嘉禾'];
    const stu = names.map((n, i) => Store.upsert('students', { classId: cls.id, name: n, no: String(i + 1) }));
    [1, 2].forEach(k => stu.forEach(s => Store.upsert('att:' + back(k), { studentId: s.id, status: '正常' })));
    stu.forEach((s, i) => Store.upsert('att:' + today, { studentId: s.id, status: i === 2 ? '迟到' : (i === 5 ? '事假' : '正常') }));
    const hw = Store.upsert('homework', { clsId: cls.id, date: back(1), text: '气息与绕口令练习' });
    stu.forEach((s, i) => Store.upsert('hw:' + hw.id, { studentId: s.id, done: i !== 4 }));
    const me = stu[0];
    [{ k: 3, label: '主持任务完成', delta: 3 }, { k: 2, label: '课堂积极', delta: 2 },
     { k: 1, label: '作业未交', delta: -2 }, { k: 0, label: '课堂违纪·讲话', delta: -2 }]
      .forEach(x => Store.upsert('stu_quant', { studentId: me.id, classId: cls.id, date: back(x.k),
        label: x.label, delta: x.delta, byName: '谢一鸣' }));
    window.__qd = { clsId: cls.id, sid: me.id, name: me.name };
    Store.set('_pfCls', cls.id); Store.set('_pfStu', me.id);
    App.go('profile'); Student.pickStu(me.id);
    await new Promise(r => setTimeout(r, 500));
    return { sid: me.id, n: Store.list('stu_quant').length, sum: StuQ.sum(me.id) };
  })()`);
  console.log('教务端：', JSON.stringify(seeded));
  await clip(cdp, '#pfBody', 'staff.png');

  /* 学生端：借同一个页面冒充本人（学生号只拿得到自己那几条，这里直接喂本人档案） */
  const ok = await cdp.eval(`(async () => {
    const q = window.__qd;
    const s = Store.list('students').find(x => x.id === q.sid);
    Stu.rec = () => s;
    document.querySelectorAll('.page').forEach(p => p.classList.remove('on'));
    document.getElementById('page-stuProfile').classList.add('on');
    StuProfile.render();
    await new Promise(r => setTimeout(r, 400));
    return !!(document.querySelector('#stuPfBody .pq-list'));
  })()`);
  console.log('学生端渲染：', ok);
  await clip(cdp, '#page-stuProfile', 'student.png');
  console.log('OUT=' + OUT);
} finally {
  try { chrome && chrome.kill(); } catch {}
  try { server && server.kill(); } catch {}
}
