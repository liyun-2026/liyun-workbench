/**
 * 考勤扣分「一天一人一条」回归（VoxOS 10.23）
 *   node test/att_quant_dup_check.mjs [端口]
 * 断言：
 *   ① syncAtt 两次 → 记录数不变、id 不变（幂等）
 *   ② id 规格 = q{班}{日期}{学号}，与服务端 syncAttQuant 一字不差
 *   ③ 旧随机 id 副本不再让人扣两次（读这一层兜住），且 syncAtt 会把它清掉
 *   ④ 同一天两个人都病假 → 两条都留（不会误合并）
 */
import { spawn } from 'node:child_process';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

for (const k of ['HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy', 'ALL_PROXY', 'all_proxy']) delete process.env[k];
process.env.NO_PROXY = '*';

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.argv[2] || 5411);
const BASE = `http://127.0.0.1:${PORT}`;
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

const sleep = ms => new Promise(r => setTimeout(r, ms));
const jfetch = (u, o = {}) => fetch(u, { ...o, signal: AbortSignal.timeout(8000) });
async function waitFor(fn, { tries = 60, gap = 400, what = '目标' } = {}) {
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

let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond){ pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra ? ' → ' + extra : '')); }
};

const server = spawn(process.execPath, [path.join(dir, 'test', 'dev-server.mjs'), String(PORT)], { cwd: dir, stdio: 'ignore' });
let chrome;
try {
  await waitFor(async () => (await jfetch(`${BASE}/api/sync`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"action":"hello"}' })).ok, { what: '预览服务', tries: 40 });
  try { await jfetch(`${BASE}/api/dev-reset`, { method: 'POST' }); } catch {}

  const profile = await mkdtemp(path.join(tmpdir(), 'attq-chrome-'));
  chrome = spawn(CHROME, ['--headless=new', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage',
    '--remote-debugging-port=5412', `--user-data-dir=${profile}`, '--no-first-run',
    '--no-default-browser-check', '--disable-extensions', '--no-proxy-server', 'about:blank'], { stdio: 'ignore' });
  const target = await waitFor(async () => { const l = await (await jfetch('http://127.0.0.1:5412/json/list')).json(); return l.find(t => t.type === 'page' && t.webSocketDebuggerUrl); }, { what: 'Chrome 调试端口', tries: 40 });
  const cdp = await Cdp.connect(target.webSocketDebuggerUrl);
  await cdp.send('Runtime.enable'); await cdp.send('Page.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  const loaded = cdp.once('Page.loadEventFired');
  await cdp.send('Page.navigate', { url: `${BASE}/?nosw=1` }); await loaded;
  await sleep(2000);

  await cdp.eval(`(async () => {
    if (!Auth.mode) await Auth.probe();
    document.getElementById('gUser').value = '李老师';
    document.getElementById('gPass').value = 'liyun2026';
    await Auth.submit();
    await new Promise(r => setTimeout(r, 1500));
  })()`);

  const r = await cdp.eval(`(() => {
    const out = {};
    const today = Util.today();
    const cls = Store.upsert('classes', { name: '回归班' });
    const A = Store.upsert('students', { classId: cls.id, name: '甲' });
    const B = Store.upsert('students', { classId: cls.id, name: '乙' });
    const C = Store.upsert('students', { classId: cls.id, name: '丙' });
    /* 细则：病假 -1、迟到按分钟（10 分钟内 2 分/分钟） */
    Store.upsert('quant_rules', { key: 'att:病假', label: '病假', delta: -1 });
    Store.upsert('quant_rules', { key: 'att:事假', label: '事假', delta: -2 });
    Store.upsert('quant_rules', { key: 'att:迟到', label: '迟到', delta: -2 });
    /* 考勤：甲病假，乙正常，丙迟到 5 分钟 */
    Store.upsert('att:' + today, { studentId: A.id, status: '病假' });
    Store.upsert('att:' + today, { studentId: B.id, status: '正常' });
    Store.upsert('att:' + today, { studentId: C.id, status: '迟到', lateMin: 5 });

    const snap = () => Store.list('quant_log').filter(x => x._src === 'att' && x.clsId === cls.id && x.date === today)
      .map(x => ({ id: x.id, sid: x.studentId, d: x.delta, lab: x.label }));

    Quant.syncAtt(cls.id, today);
    const s1 = snap();
    Quant.syncAtt(cls.id, today);
    const s2 = snap();
    out.s1 = s1; out.s2 = s2;
    out.idOk = s1.every(x => x.id === ('q' + cls.id + today + x.sid));
    out.score1 = Quant.score(cls.id, today);

    /* 名下再塞一条旧随机 id 的副本（模拟还没更新的端写进来的） */
    Store.upsert('quant_log', { clsId: cls.id, date: today, label: '病假', delta: -1, _src: 'att' });
    out.afterDupCount = Store.list('quant_log').filter(x => x._src === 'att' && x.date === today && !x._d).length;
    out.scoreDup = Quant.score(cls.id, today);      // 读这一层兜住 → 应与 score1 相同
    Quant.syncAtt(cls.id, today);                    // 重算应把副本清掉
    out.afterFixCount = Store.list('quant_log').filter(x => x._src === 'att' && x.date === today && !x._d).length;
    out.scoreFix = Quant.score(cls.id, today);

    /* 乙也病假：两个人同一天同状态 → 两条都要留 */
    Store.upsert('att:' + today, { id: 'att-b-' + today, studentId: B.id, status: '病假' });
    Quant.syncAtt(cls.id, today);
    out.twoSick = Store.list('quant_log').filter(x => x._src === 'att' && x.date === today && !x._d).map(x => x.delta);
    out.scoreTwo = Quant.score(cls.id, today);
    out.cls = cls.id;
    return out;
  })()`);

  console.log('\n── ① 幂等 / id 规格 ──');
  ok('首次 syncAtt 记 2 条（甲病假、丙迟到）', r.s1.length === 2, JSON.stringify(r.s1));
  ok('第二次 syncAtt 条数不变', r.s2.length === r.s1.length, r.s1.length + ' → ' + r.s2.length);
  ok('id 与集合都不变（不重发新 id）', JSON.stringify(r.s1.map(x => x.id).sort()) === JSON.stringify(r.s2.map(x => x.id).sort()));
  ok('id 规格 = q{班}{日期}{学号}', r.idOk);
  ok('班分 = 100 −1 −10 = 89', r.score1 === 89, String(r.score1));

  console.log('\n── ② 旧随机 id 副本不再多扣 ──');
  ok('名下确实多出一条（3 条）', r.afterDupCount === 3, String(r.afterDupCount));
  ok('读这一层兜住：班分仍是 89', r.scoreDup === 89, String(r.scoreDup));
  ok('syncAtt 重算把它清掉（回到 2 条）', r.afterFixCount === 2, String(r.afterFixCount));
  ok('清掉后班分仍 89', r.scoreFix === 89, String(r.scoreFix));

  console.log('\n── ③ 同一天两人病假不该合并 ──');
  ok('两条病假都在（含迟到共 3 条）', r.twoSick.length === 3, JSON.stringify(r.twoSick));
  ok('班分 = 100 −1 −1 −10 = 88', r.scoreTwo === 88, String(r.scoreTwo));

  console.log(`\n────────────\n通过 ${pass} 项，失败 ${fail} 项`);
} finally {
  try { chrome && chrome.kill(); } catch {}
  try { server && server.kill(); } catch {}
}
process.exit(fail ? 1 : 0);
