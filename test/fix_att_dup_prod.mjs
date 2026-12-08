/**
 * 生产：清掉「考勤扣分」历史上的重复副本（VoxOS 10.23 一次性）
 *   node test/fix_att_dup_prod.mjs            # 只体检，不写
 *   node test/fix_att_dup_prod.mjs --go       # 真删（软删墓碑，各端一拉就消失）
 *
 * 判定（三重保险，任一不成立就不删）：
 *   ① 组 = 同班 + 同日期 + 同名目 + 同分值
 *   ② 组内既有规范记录（id = q{班}{日期}{学号}）又有随机 id 副本
 *   ③ 规范记录条数 == 该班那天该状态的真实人数（用 att:{日期} 按「最重状态」重算）
 * 只删随机副本，规范记录一条不动；删完班分立刻回正。
 */
import { spawn } from 'node:child_process';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

for (const k of ['HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy', 'ALL_PROXY', 'all_proxy']) delete process.env[k];
process.env.NO_PROXY = '*';

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const GO = process.argv.includes('--go');
const BASE = 'https://liyun2026.top';
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const USER = process.env.LY_USER || '谢一鸣';
const PASS = process.env.LY_PASS || 'xym200627';

const sleep = ms => new Promise(r => setTimeout(r, ms));
const jfetch = (u, o = {}) => fetch(u, { ...o, signal: AbortSignal.timeout(15000) });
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
  const profile = await mkdtemp(path.join(tmpdir(), 'attfix-chrome-'));
  chrome = spawn(CHROME, ['--headless=new', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage',
    '--remote-debugging-port=5422', `--user-data-dir=${profile}`, '--no-first-run',
    '--no-default-browser-check', '--disable-extensions', '--no-proxy-server', 'about:blank'], { stdio: 'ignore' });
  const target = await waitFor(async () => { const l = await (await jfetch('http://127.0.0.1:5422/json/list')).json(); return l.find(t => t.type === 'page' && t.webSocketDebuggerUrl); }, { what: 'Chrome 调试端口', tries: 40 });
  const cdp = await Cdp.connect(target.webSocketDebuggerUrl);
  await cdp.send('Runtime.enable'); await cdp.send('Page.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  const loaded = cdp.once('Page.loadEventFired');
  await cdp.send('Page.navigate', { url: `${BASE}/?nosw=1` }); await loaded;
  await sleep(2600);

  const lg = await cdp.eval(`(async () => {
    if (!Auth.mode) await Auth.probe();
    document.getElementById('gUser').value = ${JSON.stringify(USER)};
    document.getElementById('gPass').value = ${JSON.stringify(PASS)};
    await Auth.submit();
    await new Promise(r => setTimeout(r, 2500));
    return { ok: !document.getElementById('gate').classList.contains('on'), role: Auth.role && Auth.role() };
  })()`);
  if (!lg.ok) throw new Error('登录失败');
  console.log('已登录：' + lg.role);

  /* 拉全量（多读几次，避开 Blob 写完读不到的窗口） */
  await cdp.eval(`(async () => { for (let i = 0; i < 3; i++){ try { await Sync.pull(true); } catch(e){} await new Promise(r => setTimeout(r, 1500)); } })()`);
  console.log('本地 quant_log 活记录：' + await cdp.eval(`Store.list('quant_log').length`));

  const plan = await cdp.eval(`(() => {
    const RANK = { '正常': 0, '病假': 1, '事假': 3, '未到': 4, '迟到': 5 };
    const all = Store.list('quant_log').filter(x => x._src === 'att');
    const stu = Store.list('students');
    const clsOf = {}; stu.forEach(s => { clsOf[s.id] = s.classId; });
    const truth = (clsId, date, lab) => {
      const go = new Set(stu.filter(s => s.classId === clsId).map(s => s.id));
      const worst = {};
      Store.list('att:' + date).forEach(r => {
        if (!r || !go.has(r.studentId)) return;
        const a = worst[r.studentId];
        if (a === undefined || (RANK[r.status] || 0) > (RANK[a] || 0)) worst[r.studentId] = r.status;
      });
      return Object.values(worst).filter(st => {
        if (st === '正常') return false;
        return lab === ('考勤·迟到 ' + 'x') ? false : lab.indexOf(st) >= 0 || st === lab;
      }).length;
    };
    const g = {};
    all.forEach(x => {
      const k = [x.clsId, x.date, x.label, x.delta].join('|');
      (g[k] = g[k] || { c: [], r: [] })[/^q/.test(x.id) && x.id === ('q' + x.clsId + x.date + (x.id.slice(('q' + x.clsId + x.date).length))) ? 'c' : 'r'].push(x);
    });
    const rows = [], skip = [];
    Object.keys(g).forEach(k => {
      const { c, r } = g[k];
      if (!c.length || !r.length){ return; }
      const [clsId, date, label, delta] = k.split('|');
      const t = truth(clsId, date, label);
      const keepR = Math.max(0, r.length - c.length);
      const del = r.slice(keepR);
      if (c.length !== t){ skip.push({ k, c: c.length, r: r.length, t, why: '规范条数与真实人数不符' }); return; }
      if (!del.length) return;
      rows.push({ clsId, date, label, delta: Number(delta), c: c.length, r: r.length, t, del: del.map(x => x.id) });
    });
    return { rows, skip };
  })()`);

  console.log('\n── 待清理 ──');
  plan.rows.forEach(r => console.log(`  ${r.date} ${r.clsId.slice(-6)} ${r.label} ${r.delta}  规范${r.c}/真实${r.t}/副本${r.r} → 删 ${r.del.join(',')}`));
  plan.skip.forEach(s => console.log(`  ⏭ 跳过 ${s.k}（${s.why}）`));
  const n = plan.rows.reduce((a, r) => a + r.del.length, 0);
  console.log(`\n合计待删 ${n} 条（${plan.rows.length} 组）`);

  if (!GO){ console.log('\n（dry-run，未写入。加 --go 才真删）'); }
  else if (n){
    const res = await cdp.eval(`(async () => {
      const ids = ${JSON.stringify(plan.rows.flatMap(r => r.del))};
      ids.forEach(id => Store.softDelete('quant_log', id));
      /* 等 Push 不忙，再推（否则只会排一次队就返回，改动留在本地） */
      await new Promise(async done => {
        for (let i = 0; i < 80; i++){ if (!Sync._busy) break; await new Promise(r => setTimeout(r, 250)); }
        Sync.push();
        for (let i = 0; i < 80; i++){ if (!Sync._busy) break; await new Promise(r => setTimeout(r, 250)); }
        done();
      });
      return { alive: Store.list('quant_log').length, ver: Store.get('_syncVer') };
    })()`);
    console.log('已写：', JSON.stringify(res));
  }
} finally {
  try { chrome && chrome.kill(); } catch {}
}
