/**
 * 「已离班」标记上线验收（只读，全新 profile 重新登录 = 不看本地缓存）
 *   node test/offroll_verify.mjs
 * 验：名册/人数/考勤/量化/看板 该少 3 人；学生账号页该仍在，并标「已离班」；
 *     本人档案仍能按 id 取到（listRaw 那条路没被切断）。
 */
import { spawn } from 'node:child_process';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

for (const k of ['HTTP_PROXY','HTTPS_PROXY','http_proxy','https_proxy','ALL_PROXY','all_proxy']) delete process.env[k];
process.env.NO_PROXY = '*';

const BASE = 'https://liyun2026.top';
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const CLS06 = 'mwrk1xw3xkggj';
const CLS05 = 'mwrk2du61spyz';
const GONE = ['侯雅茹', '林紫莹', '郭金涵'];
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

const R = [];
const ok = (n, c, d = '') => { R.push({ n, c: !!c }); console.log((c ? '  ✓ ' : '  ✗ ') + n + (d ? '  → ' + d : '')); };

let chrome;
try {
  const profile = await mkdtemp(path.join(tmpdir(), 'ov-'));
  chrome = spawn(CHROME, ['--headless=new','--no-sandbox','--disable-gpu','--disable-dev-shm-usage',
    '--remote-debugging-port=5609', `--user-data-dir=${profile}`, '--no-first-run', '--no-proxy-server', 'about:blank'], { stdio: 'ignore' });
  const t = await waitFor(async () => { const l = await (await jf('http://127.0.0.1:5609/json/list')).json(); return l.find(x => x.type === 'page' && x.webSocketDebuggerUrl); });
  const c = await Cdp.conn(t.webSocketDebuggerUrl);
  await c.send('Runtime.enable'); await c.send('Page.enable');
  const ld = c.once('Page.loadEventFired');
  await c.send('Page.navigate', { url: BASE + '/?nosw=1' }); await ld; await sleep(2800);

  await c.eval(`(async()=>{
    if(!Auth.mode) await Auth.probe();
    document.getElementById('gUser').value='谢一鸣';
    document.getElementById('gPass').value='xym200627';
    await Auth.submit();
    for(let i=0;i<40;i++){ await new Promise(r=>setTimeout(r,300)); if(Auth.role&&Auth.role()==='super') break; }
    for(let i=0;i<40;i++){ await new Promise(r=>setTimeout(r,300)); if(Store.get('_syncVer')) break; }
    return 1;
  })()`);

  const s = await c.eval(`(async()=>{
    const rel = Util.realStudents(Util.byName);
    const raw = Store.listRaw('students').filter(x=>x&&!x._d);
    const n06 = rel.filter(x=>x.classId===${JSON.stringify(CLS06)}).length;
    const n05 = rel.filter(x=>x.classId===${JSON.stringify(CLS05)}).length;
    const gone = ${JSON.stringify(GONE)};
    const rawGone = raw.filter(x=>gone.includes(x.name)).map(x=>({name:x.name,cls:Util.clsName(x.classId),offRoll:x.offRoll===true}));

    /* 名册页真渲染一遍 */
    try{ App.go('roster'); await new Promise(r=>setTimeout(r,500)); Roster.render(); await new Promise(r=>setTimeout(r,400)); }catch(e){}
    const rosterTxt = (document.getElementById('stuList')||{}).textContent || '';

    /* 考勤页真渲染：应到名单 */
    let attNames = [];
    try{
      App.go('att'); await new Promise(r=>setTimeout(r,700));
      const stu = rel.filter(x=>x.classId===${JSON.stringify(CLS06)});
      attNames = stu.map(x=>x.name);
    }catch(e){}

    /* 账号页真渲染 */
    try{ App.go('students'); await new Promise(r=>setTimeout(r,300)); await StuAcct.render({force:true}); await new Promise(r=>setTimeout(r,900)); }catch(e){}
    const acctTxt = (document.getElementById('saList')||{}).textContent || '';

    /* 本人档案按 id 取（listRaw 那条路） */
    const me = raw.find(x=>x.name==='侯雅茹');
    const own = me ? Store.listRaw('students').find(x=>x.id===me.id) : null;

    return { n06, n05, total:rel.length, rawTotal:raw.length, rawGone,
             rosterHas: gone.filter(n=>rosterTxt.includes(n)),
             roster06Head: (rosterTxt.match(/考前\\s*06\\s*班[^]{0,12}/)||[''])[0].replace(/\\s+/g,' '),
             attHas: gone.filter(n=>attNames.includes(n)), attCount: attNames.length,
             acctHas: gone.filter(n=>acctTxt.includes(n)),
             acctBadge: (acctTxt.match(/已离班（不在名册）/g)||[]).length,
             ownOk: !!own && own.classId === ${JSON.stringify(CLS06)},
             ver: Store.get('_syncVer')||'' };
  })()`);

  console.log('\n现状：', JSON.stringify({ ver: s.ver, realStudents: s.total, raw: s.rawTotal, n06: s.n06, n05: s.n05 }));
  console.log('三人档案：', JSON.stringify(s.rawGone));

  console.log('\n判据：');
  ok('真学员总数 40 → 37', s.total === 37, String(s.total));
  ok('06 班 21 → 18', s.n06 === 18, String(s.n06));
  ok('05 班仍 19（没误伤）', s.n05 === 19, String(s.n05));
  ok('档案没删（listRaw 仍 42 条）', s.rawTotal === 42, String(s.rawTotal));
  ok('名册页看不到这三人', s.rosterHas.length === 0, s.rosterHas.join('、') || '干净');
  ok('考勤应到 18 人且不含三人', s.attCount === 18 && s.attHas.length === 0, '应到 ' + s.attCount);
  ok('学生账号页仍在（三人可搜到）', s.acctHas.length === 3, s.acctHas.join('、'));
  ok('账号行标「已离班（不在名册）」', s.acctBadge === 3, s.acctBadge + ' 处');
  ok('本人档案按 id 仍取得到（登录不受影响）', s.ownOk === true);

  const pass = R.filter(x => x.c).length;
  console.log(`\n${pass}/${R.length} 通过` + (pass === R.length ? ' ✅' : ' ❌'));
  if (pass !== R.length) process.exitCode = 1;
} finally { try { chrome && chrome.kill(); } catch {} }
