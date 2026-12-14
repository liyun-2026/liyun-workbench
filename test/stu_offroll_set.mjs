/**
 * 学员「已离班」标记 offRoll（生产，可逆）
 *   node test/stu_offroll_set.mjs <姓名...> [--off] [--go]
 *   --off  撤销标记（人回名册）   --go  真写（默认 dry-run，只预览）
 *
 * 规矩：先整包回读确认名册齐全 → 只改这三条 → push → 等 6 秒 → 整包回读核对 → 没落地重推（≤6 轮）
 * 判据只认服务端返回的 shared，本地 Store 写了不算数。
 */
import { spawn } from 'node:child_process';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

for (const k of ['HTTP_PROXY','HTTPS_PROXY','http_proxy','https_proxy','ALL_PROXY','all_proxy']) delete process.env[k];
process.env.NO_PROXY = '*';

const BASE = 'https://liyun2026.top';
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const argv = process.argv.slice(2);
const OFF = argv.includes('--off');
const GO = argv.includes('--go');
const NAMES = argv.filter(a => !a.startsWith('--'));
if (!NAMES.length) { console.error('用法：node test/stu_offroll_set.mjs <姓名...> [--off] [--go]'); process.exit(1); }

const sleep = ms => new Promise(r => setTimeout(r, ms));
const jf = u => fetch(u, { signal: AbortSignal.timeout(20000) });
async function waitFor(fn, t = 60) { for (let i = 0; i < t; i++) { try { const v = await fn(); if (v) return v; } catch {} await sleep(500); } throw new Error('no chrome'); }

class Cdp {
  constructor(ws){ this.ws = ws; this.id = 0; this.w = {}; this.e = {}; }
  static async conn(u){
    const ws = new WebSocket(u);
    await new Promise((r, j) => { ws.onopen = r; ws.onerror = () => j(new Error('ws')); });
    const c = new Cdp(ws);
    ws.onmessage = ev => { const m = JSON.parse(ev.data);
      if (m.id && c.w[m.id]) { const { res, rej } = c.w[m.id]; delete c.w[m.id]; m.error ? rej(new Error(m.error.message)) : res(m.result); }
      else if (m.method && c.e[m.method]) c.e[m.method].forEach(f => f(m.params)); };
    return c;
  }
  send(m, p = {}){ const id = ++this.id; this.ws.send(JSON.stringify({ id, method: m, params: p })); return new Promise((res, rej) => this.w[id] = { res, rej }); }
  once(m){ return new Promise(res => { const s = this.e[m] || new Set(); const fn = p => { s.delete(fn); res(p); }; s.add(fn); this.e[m] = s; }); }
  async eval(x){
    const r = await this.send('Runtime.evaluate', { expression: x, awaitPromise: true, returnByValue: true, timeout: 240000 });
    if (r.exceptionDetails) throw new Error('页面报错：' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text));
    return r.result.value;
  }
}

let chrome;
try {
  const profile = await mkdtemp(path.join(tmpdir(), 'or-'));
  chrome = spawn(CHROME, ['--headless=new','--no-sandbox','--disable-gpu','--disable-dev-shm-usage',
    '--remote-debugging-port=5607', `--user-data-dir=${profile}`, '--no-first-run', '--no-proxy-server', 'about:blank'], { stdio: 'ignore' });
  const t = await waitFor(async () => { const l = await (await jf('http://127.0.0.1:5607/json/list')).json(); return l.find(x => x.type === 'page' && x.webSocketDebuggerUrl); });
  const c = await Cdp.conn(t.webSocketDebuggerUrl);
  await c.send('Runtime.enable'); await c.send('Page.enable');
  const ld = c.once('Page.loadEventFired');
  await c.send('Page.navigate', { url: BASE + '/?nosw=1' }); await ld; await sleep(2800);

  const login = await c.eval(`(async()=>{
    if(!Auth.mode) await Auth.probe();
    document.getElementById('gUser').value='谢一鸣';
    document.getElementById('gPass').value='xym200627';
    await Auth.submit();
    for(let i=0;i<40;i++){ await new Promise(r=>setTimeout(r,300)); if(Auth.role&&Auth.role()==='super') break; }
    return { role:Auth.role&&Auth.role(), name:Auth.name&&Auth.name() };
  })()`);
  console.log('登录：', JSON.stringify(login));
  if (login.role !== 'super') throw new Error('没登上超级教务，停手');

  const plan = await c.eval(`(async()=>{
    const k = await Auth.call('pull',{since:''},0,{timeout:60000});
    const S = k.shared || {};
    Store.mergeRemote({ students: S.students || [], classes: S.classes || [] });
    const raw = Store.listRaw('students').filter(s=>s && !s._d);
    const want = ${JSON.stringify(NAMES)};
    const hit = want.map(n => raw.find(s => s.name === n));
    const missing = want.filter((n,i)=>!hit[i]);
    const cls = {}; (S.classes||[]).forEach(c=>cls[c.id]=c.name);
    return { ver:k.ver||'', total:raw.length, missing,
             rows:hit.filter(Boolean).map(s=>({ id:s.id, name:s.name, no:s.no, cls:cls[s.classId]||'',
                                                classId:s.classId, offRoll:s.offRoll===true })),
             byCls: (()=>{ const m={}; raw.forEach(s=>{ const n=cls[s.classId]||'(无班)'; m[n]=(m[n]||0)+1; }); return m; })() };
  })()`);

  console.log('服务端版本戳：', plan.ver, '| 在册人数：', plan.total, JSON.stringify(plan.byCls));
  console.log('命中：'); plan.rows.forEach(r => console.log(`   ${r.name}  ${r.cls}  ${r.no}号  ${r.id}  当前 offRoll=${r.offRoll}`));
  if (plan.missing.length) throw new Error('这些名字名册里没有：' + plan.missing.join('、'));
  if (plan.total < 40) throw new Error('整包只剩 ' + plan.total + ' 人，不可信，停手');

  if (!GO) { console.log('\n[dry-run] 没写。加 --go 才动手。'); process.exit(0); }

  const act = await c.eval(`(async()=>{
    const ids = ${JSON.stringify(plan.rows.map(r => r.id))};
    const raw = Store.listRaw('students').filter(s=>s && !s._d);
    const before = raw.filter(s=>ids.includes(s.id)).map(s=>({id:s.id,name:s.name,u:s._u||0}));
    for (const id of ids){
      const s = raw.find(x=>x.id===id);
      if (!s) continue;
      if (${OFF ? 'true' : 'false'}) Store.upsert('students', { id, offRoll: undefined, offRollAt: undefined, offRollBy: undefined });
      else Store.upsert('students', { id, offRoll: true, offRollAt: Date.now(), offRollBy: '谢一鸣' });
    }
    for(let i=0;i<60;i++){ if(!Sync._busy) break; await new Promise(r=>setTimeout(r,300)); }
    await Sync.push();
    return { before, dirty: Store.dirtyKeys ? Store.dirtyKeys() : null };
  })()`);
  console.log('已标记并推送一轮：', JSON.stringify(act).slice(0, 200));

  let okAll = false, rounds = 0, last = null;
  for (let i = 0; i < 6 && !okAll; i++) {
    rounds++;
    await sleep(6000);
    last = await c.eval(`(async()=>{
      const k = await Auth.call('pull',{since:''},0,{timeout:60000});
      const S = k.shared || {};
      const raw = (S.students||[]).filter(s=>s && !s._d);
      const ids = ${JSON.stringify(plan.rows.map(r => r.id))};
      const mine = raw.filter(s=>ids.includes(s.id)).map(s=>({name:s.name, offRoll:s.offRoll===true}));
      return { ver:k.ver||'', total:raw.length, mine };
    })()`);
    okAll = last.mine.length === plan.rows.length && last.mine.every(x => x.offRoll === !OFF);
    console.log(`回读第 ${rounds} 轮：版本 ${last.ver} · 名册 ${last.total} 人 · ` +
      last.mine.map(x => `${x.name}${x.offRoll ? '✓已离班' : '✗仍在册'}`).join(' '));
    if (!okAll) {
      await c.eval(`(async()=>{ if(!Sync._busy) await Sync.push(); return 1 })()`);
    }
  }
  if (!okAll) throw new Error('服务端没落地，已重推 ' + rounds + ' 轮，停手不硬来');
  console.log('\n✅ 服务端已确认');
} finally { try { chrome && chrome.kill(); } catch {} }
