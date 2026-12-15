/**
 * 给三模抽签记录补 ids（= order）
 *   node test/draw3_patch_ids.mjs            dry-run（默认）
 *   node test/draw3_patch_ids.mjs --go       真写：整包回读 → upsert(ids=order) → push → 等 6s → 回读核对
 *
 * 为什么：三模抽签 `edraw20261212` 是脚本导入的，只写了 `order`（36 人）、没有 `ids`；
 * 而学生端「考试与抽签」页的「我的出场序号」按 `x.ids.indexOf(sid)` 过滤 → 对所有人都不显示三模
 * （显示成「教务还没有开抽」）。抽签卡与 No. 走 Draw.list(order) 不受影响。
 * 补上 ids 后该页即可显示；不改任何顺序。
 */
import { spawn } from 'node:child_process';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

for (const k of ['HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy', 'ALL_PROXY', 'all_proxy']) delete process.env[k];
process.env.NO_PROXY = '*';
const BASE = 'https://liyun2026.top';
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const GO = process.argv.includes('--go');
const ID = 'edraw20261212';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const jf = u => fetch(u, { signal: AbortSignal.timeout(20000) });
async function waitFor(fn, t = 60) { for (let i = 0; i < t; i++) { try { const v = await fn(); if (v) return v; } catch { } await sleep(500); } throw new Error('no chrome'); }
class Cdp {
  constructor(ws) { this.ws = ws; this.id = 0; this.w = {}; this.e = {}; }
  static async conn(u) { const ws = new WebSocket(u); await new Promise((r, j) => { ws.onopen = r; ws.onerror = () => j(new Error('ws')); });
    const c = new Cdp(ws); ws.onmessage = ev => { const m = JSON.parse(ev.data);
      if (m.id && c.w[m.id]) { const { res, rej } = c.w[m.id]; delete c.w[m.id]; m.error ? rej(new Error(m.error.message)) : res(m.result); }
      else if (m.method && c.e[m.method]) c.e[m.method].forEach(f => f(m.params)); }; return c; }
  send(m, p = {}) { const id = ++this.id; this.ws.send(JSON.stringify({ id, method: m, params: p })); return new Promise((res, rej) => this.w[id] = { res, rej }); }
  once(m) { return new Promise(res => { const s = this.e[m] || new Set(); const fn = p => { s.delete(fn); res(p); }; s.add(fn); this.e[m] = s; }); }
  async eval(x) { const r = await this.send('Runtime.evaluate', { expression: x, awaitPromise: true, returnByValue: true, timeout: 240000 });
    if (r.exceptionDetails) throw new Error('页面报错：' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text)); return r.result.value; }
}

let chrome;
try {
  const profile = await mkdtemp(path.join(tmpdir(), 'dp3-'));
  chrome = spawn(CHROME, ['--headless=new', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage',
    '--remote-debugging-port=5631', `--user-data-dir=${profile}`, '--no-first-run', '--no-proxy-server', 'about:blank'], { stdio: 'ignore' });
  const t = await waitFor(async () => { const l = await (await jf('http://127.0.0.1:5631/json/list')).json(); return l.find(x => x.type === 'page' && x.webSocketDebuggerUrl); });
  const c = await Cdp.conn(t.webSocketDebuggerUrl);
  await c.send('Runtime.enable'); await c.send('Page.enable');
  const ld = c.once('Page.loadEventFired');
  await c.send('Page.navigate', { url: BASE + '/?nosw=1' }); await ld; await sleep(2600);
  const login = await c.eval(`(async()=>{
    if(!Auth.mode) await Auth.probe();
    document.getElementById('gUser').value='谢一鸣';
    document.getElementById('gPass').value='xym200627';
    await Auth.submit();
    for(let i=0;i<40;i++){ await new Promise(r=>setTimeout(r,300)); if(Auth.role&&Auth.role()==='super') break; }
    return { role:Auth.role&&Auth.role() };
  })()`);
  if (login.role !== 'super') throw new Error('没登上 super：' + JSON.stringify(login));

  const pre = await c.eval(`(async()=>{
    const k = await Auth.call('pull',{since:''},0,{timeout:60000});
    const S = k.shared || {};
    const d = (S.exam_draws||[]).find(x => x && x.id === ${JSON.stringify(ID)} && !x._d);
    if (!d) return { err:'找不到抽签记录' };
    return { ver:k.ver||'', keys:Object.keys(d), idN:(d.ids||[]).length, orderN:(d.order||[]).length,
             u:d._u||0, now:Date.now(), serverNow:k.serverNow||0,
             same: JSON.stringify(d.ids||[]) === JSON.stringify(d.order||[]) };
  })()`);
  console.log('写前：', JSON.stringify(pre));
  if (pre.err) throw new Error(pre.err);
  if (!pre.orderN) throw new Error('这条记录没有 order，先人工看');
  if (pre.idN && pre.same) { console.log('ids 已经等于 order，无需改。'); process.exit(0); }
  if (!GO) { console.log('\n[dry-run] 没写。加 --go 才动手。'); process.exit(0); }

  const act = await c.eval(`(async()=>{
    const k = await Auth.call('pull',{since:''},0,{timeout:60000});
    const S = k.shared || {};
    const d = (S.exam_draws||[]).find(x => x && x.id === ${JSON.stringify(ID)} && !x._d);
    const up = Store.upsert('exam_draws', Object.assign({}, d, { ids: d.order.slice() }));
    const loc = (Store.get('exam_draws', []) || []).find(x => x && x.id === ${JSON.stringify(ID)});
    const dk0 = Store.dirtyKeys();
    for(let i=0;i<60;i++){ if(!Sync._busy) break; await new Promise(r=>setTimeout(r,300)); }
    let pr = null, err = '';
    try{ pr = await Sync.push(); }catch(e){ err = String(e && e.message || e); }
    const dk1 = Store.dirtyKeys();
    return { localIds: ((loc && loc.ids) || []).length, localU: (loc && loc._u) || 0, upU: up._u,
             dirty0: dk0.length, hasDrawDirty: dk0.indexOf('exam_draws') >= 0, dirty1: dk1.length,
             push: pr, err, syncVer: Store.get('_syncVer') || '' };
  })()`);
  console.log('写动作：', JSON.stringify(act));

  let ok = false, last = null;
  for (let i = 0; i < 6 && !ok; i++) {
    await sleep(6000);
    last = await c.eval(`(async()=>{
      const k = await Auth.call('pull',{since:''},0,{timeout:60000});
      const S = k.shared || {};
      const d = (S.exam_draws||[]).find(x => x && x.id === ${JSON.stringify(ID)} && !x._d);
      return { ver:k.ver||'', idN:(d.ids||[]).length, orderN:(d.order||[]).length,
               same: JSON.stringify(d.ids||[]) === JSON.stringify(d.order||[]),
               zjy:(d.ids||[]).indexOf('mxfifm8uq9dm3')>=0 };
    })()`);
    ok = last.idN === 36 && last.same && last.zjy;
    console.log('回读：' + last.ver + ' ids=' + last.idN + ' 与 order 一致=' + last.same + ' 含张婧奕=' + last.zjy);
    if (!ok) await c.eval(`(async()=>{ if(!Sync._busy) await Sync.push(); return 1 })()`);
  }
  if (!ok) throw new Error('没落地');
  console.log('✅ 已补 ids：' + ID);
} finally { try { chrome && chrome.kill(); } catch { } }
