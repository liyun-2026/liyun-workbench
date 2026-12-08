/**
 * 增量推送回归（VoxOS 10.24）
 *   node test/push_delta_check.mjs [端口]
 * 断言：
 *   ① 布置一条作业 → push 只发 homework 一个键，包体 < 4KB（以前是整包 700KB+）
 *   ② 推成功后脏键表清空；没有改动时不发请求（不再每 4 秒重发整包）
 *   ③ 推失败 → 脏键保留，下次还会补推（改动不丢）
 *   ④ 单批超过 CHUNK 会自动分批（服务端 mergeAll 按键合并，拆开等价）
 */
import { spawn } from 'node:child_process';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

for (const k of ['HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy', 'ALL_PROXY', 'all_proxy']) delete process.env[k];
process.env.NO_PROXY = '*';

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.argv[2] || 5441);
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
const ok = (n, c, extra = '') => { c ? (pass++, console.log('  ✓ ' + n)) : (fail++, console.log('  ✗ ' + n + (extra ? ' → ' + extra : ''))); };

const server = spawn(process.execPath, [path.join(dir, 'test', 'dev-server.mjs'), String(PORT)], { cwd: dir, stdio: 'ignore' });
let chrome;
try {
  await waitFor(async () => (await jfetch(`${BASE}/api/sync`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"action":"hello"}' })).ok, { what: '预览服务', tries: 40 });
  try { await jfetch(`${BASE}/api/dev-reset`, { method: 'POST' }); } catch {}
  const profile = await mkdtemp(path.join(tmpdir(), 'delta-chrome-'));
  chrome = spawn(CHROME, ['--headless=new', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage',
    '--remote-debugging-port=5442', `--user-data-dir=${profile}`, '--no-first-run',
    '--no-default-browser-check', '--disable-extensions', '--no-proxy-server', 'about:blank'], { stdio: 'ignore' });
  const target = await waitFor(async () => { const l = await (await jfetch('http://127.0.0.1:5442/json/list')).json(); return l.find(t => t.type === 'page' && t.webSocketDebuggerUrl); }, { what: 'Chrome', tries: 40 });
  const cdp = await Cdp.connect(target.webSocketDebuggerUrl);
  await cdp.send('Runtime.enable'); await cdp.send('Page.enable');
  const loaded = cdp.once('Page.loadEventFired');
  await cdp.send('Page.navigate', { url: `${BASE}/?nosw=1` }); await loaded;
  await sleep(2000);
  await cdp.eval(`(async () => {
    if (!Auth.mode) await Auth.probe();
    document.getElementById('gUser').value = '李老师';
    document.getElementById('gPass').value = 'liyun2026';
    await Auth.submit();
    await new Promise(r => setTimeout(r, 1800));
  })()`);

  const r = await cdp.eval(`(async () => {
    const out = {};
    /* 记录每次 push 的键与体积 */
    const orig = Auth.call.bind(Auth);
    window.__calls = [];
    Auth.call = (a, ex) => { if (a === 'push') window.__calls.push({ keys: Object.keys(ex.shared || {}), size: JSON.stringify(ex.shared || {}).length }); return orig(a, ex); };
    const wait = async () => { for (let i = 0; i < 40; i++){ if (!Sync._busy) break; await new Promise(r => setTimeout(r, 100)); } };
    const push = async () => { await wait(); const p = Sync.push(); await p; await wait(); };

    /* 清空脏键基线 */
    Store.clearDirty();
    const cls = Store.upsert('classes', { name: '推送班' });
    Store.clearDirty();                       // 建班那次先不测
    window.__calls = [];

    /* ① 布置一条作业 */
    Store.upsert('homework', { clsId: cls.id, date: Util.today(), text: '完成今日一镜到底' });
    out.dirtyBefore = Store.dirtyKeys();
    await push();
    out.call1 = window.__calls.slice();
    out.dirtyAfter = Store.dirtyKeys();

    /* ② 没有任何改动 → 不发请求 */
    window.__calls = [];
    await push();
    out.callIdle = window.__calls.length;

    /* ③ 推失败时脏键保留 */
    window.__calls = [];
    const saved = Auth.call;
    Auth.call = (a, ex) => { if (a === 'push') return Promise.reject(Object.assign(new Error('模拟断网'), { code: 'NET' })); return saved(a, ex); };
    Store.upsert('homework', { clsId: cls.id, date: Util.today(), text: '第二条' });
    await push();
    out.dirtyAfterFail = Store.dirtyKeys().includes('homework');
    Auth.call = saved;
    await push();                              // 恢复后再推一次
    out.dirtyAfterRetry = Store.dirtyKeys().length;

    /* ④ 分批：把 CHUNK 调小，写两个大键 */
    window.__calls = [];
    const oldChunk = Sync.CHUNK;
    Sync.CHUNK = 60;
    Store.upsert('notices', [{ id: 'n1', text: 'x'.repeat(40) }].map(x => x)); // 单值
    Store.set('notices', [{ id: 'n1', text: 'x'.repeat(40) }, { id: 'n2', text: 'y'.repeat(40) }]);
    Store.set('rooms', [{ id: 'r1', name: 'z'.repeat(40) }]);
    await push();
    out.batchCalls = window.__calls.length;
    Sync.CHUNK = oldChunk;
    return out;
  })()`);

  console.log('\n── ① 只推脏键 ──');
  ok('布置作业后脏键表 = [homework]', JSON.stringify(r.dirtyBefore) === JSON.stringify(['homework']), JSON.stringify(r.dirtyBefore));
  ok('push 只发了 homework 一个键', r.call1.length === 1 && r.call1[0].keys.length === 1 && r.call1[0].keys[0] === 'homework', JSON.stringify(r.call1));
  ok('包体 < 4KB（以前是整包 700KB+）', r.call1[0] && r.call1[0].size < 4096, r.call1[0] && String(r.call1[0].size));
  ok('推成功后脏键表清空', r.dirtyAfter.length === 0, JSON.stringify(r.dirtyAfter));

  console.log('\n── ② 无改动不发请求 ──');
  ok('没有脏键时不发 push', r.callIdle === 0, String(r.callIdle));

  console.log('\n── ③ 失败不丢改动 ──');
  ok('推失败后 homework 仍在脏键表', r.dirtyAfterFail === true);
  ok('恢复后重推一次清空', r.dirtyAfterRetry === 0, String(r.dirtyAfterRetry));

  console.log('\n── ④ 超 CHUNK 自动分批 ──');
  ok('两个键 + CHUNK=60 → 分 2 批', r.batchCalls === 2, String(r.batchCalls));

  console.log(`\n────────────\n通过 ${pass} 项，失败 ${fail} 项`);
} finally {
  try { chrome && chrome.kill(); } catch {}
  try { server && server.kill(); } catch {}
}
process.exit(fail ? 1 : 0);
