/**
 * 审计：06 班所有量化流水（谁扣的 / 因为什么）+ 班分三方复算
 *   node test/audit_06_quant.mjs
 * 输出：/tmp/audit06.json  （原始明细）+ 控制台摘要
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
const jfetch = (u, o = {}) => fetch(u, { ...o, signal: AbortSignal.timeout(20000) });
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

const CLS = process.argv[2] || 'mwrk1xw3xkggj';   // 考前06班

let chrome;
try {
  const profile = await mkdtemp(path.join(tmpdir(), 'au6-chrome-'));
  chrome = spawn(CHROME, ['--headless=new', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage',
    '--remote-debugging-port=5476', `--user-data-dir=${profile}`, '--no-first-run',
    '--no-default-browser-check', '--disable-extensions', '--no-proxy-server', 'about:blank'], { stdio: 'ignore' });
  const target = await waitFor(async () => { const l = await (await jfetch('http://127.0.0.1:5476/json/list')).json(); return l.find(t => t.type === 'page' && t.webSocketDebuggerUrl); }, { what: 'Chrome', tries: 40 });
  const cdp = await Cdp.connect(target.webSocketDebuggerUrl);
  await cdp.send('Runtime.enable'); await cdp.send('Page.enable');
  const loaded = cdp.once('Page.loadEventFired');
  await cdp.send('Page.navigate', { url: `${BASE}/?nosw=1` }); await loaded;
  await sleep(2600);
  await cdp.eval(`(async () => {
    if (!Auth.mode) await Auth.probe();
    document.getElementById('gUser').value = '谢一鸣';
    document.getElementById('gPass').value = 'xym200627';
    await Auth.submit();
    await new Promise(r => setTimeout(r, 3000));
  })()`);
  // 连拉三次拿最新
  await cdp.eval(`(async () => { for (let i=0;i<3;i++){ try{ await Sync.pull(true);}catch(e){} await new Promise(r=>setTimeout(r,1500)); } })()`);

  const out = await cdp.eval(`(() => {
    const CLS = ${JSON.stringify(CLS)};
    const swv = (window.SWVERSION || (document.querySelector('meta[name=swver]')||{}).content || '') + '';
    const all = Store.list('quant_log');
    const mine = all.filter(x => x && x.clsId === CLS);
    // 班级对象
    const cls = Store.list('classes').find(c => c && c.id === CLS) || null;
    // 学生
    const stus = Store.list('students').filter(s => s && s.clsId === CLS && !s._d);
    const nameOf = {}; Store.list('students').forEach(s => { if (s) nameOf[s.id] = s.name; });
    // 考勤记录，用于把 att 扣分还原到人
    const att = {}; Store.list('attendance').forEach(a => { if (a && a.clsId === CLS) att[a.date + '|' + a.studentId] = a; });

    const rows = mine.filter(x => !x._d).map(x => {
      let who = '';
      const qsid = (typeof Quant !== 'undefined' && Quant.attQidOf) ? Quant.attQidOf(x) : '';
      const sid = qsid || x.studentId || '';
      if (sid) who = nameOf[sid] || sid;
      const a = sid ? att[(x.date||'') + '|' + sid] : null;
      return {
        id: x.id, date: x.date, label: x.label, delta: x.delta,
        src: x._src || '', who, studentId: sid || '',
        by: x.byName || x.by || '', byId: x.byId || '',
        u: x._u || 0,
        attState: a ? a.state : '', attNote: a ? (a.note||'') : '',
        canon: x.id === ('q' + CLS + (x.date||'') + sid)
      };
    }).sort((p,q) => String(p.date).localeCompare(String(q.date)) || String(p.label).localeCompare(String(q.label)));

    // 墓碑
    const tombs = mine.filter(x => x._d).length;

    // 三种算法复算：原样 / uniq 后 / 只算本周
    const rawSum = mine.filter(x => !x._d).reduce((n,x) => n + (Number(x.delta)||0), 0);
    const uniqAll = (typeof Quant !== 'undefined' && Quant.uniq) ? Quant.uniq(all) : all;
    const uniqMine = uniqAll.filter(x => x && x.clsId === CLS && !x._d);
    const uniqSum = uniqMine.reduce((n,x) => n + (Number(x.delta)||0), 0);
    const score = Quant.score(CLS);
    // 本周（周一 12-07 起）
    const mon = Util.weekStart ? Util.weekStart(new Date()) : '';
    return { swv, cls, score, rawSum, uniqSum, tombs, weekStart: mon,
             weekScore: Quant.score(CLS, mon), rows,
             stuCount: stus.length };
  })()`);
  await writeFile('/tmp/audit06.json', JSON.stringify(out, null, 1), 'utf8');
  console.log('score=', out.score, ' rawSum=', out.rawSum, ' uniqSum=', out.uniqSum, ' weekScore=', out.weekScore, ' tombs=', out.tombs);
  console.log('rows=', out.rows.length, ' students=', out.stuCount);
  for (const r of out.rows) console.log([r.date, String(r.delta).padStart(4), r.label, '| 人:', r.who || '-', '| src:', r.src, '| by:', r.by || '-', '| canon:', r.canon].join(' '));
} finally { try { chrome && chrome.kill(); } catch {} }
