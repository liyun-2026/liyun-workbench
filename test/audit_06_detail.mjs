/**
 * 06 班级量化全量审计（v2）
 *   node test/audit_06_detail.mjs [clsId] [from] [to]
 * 输出 /tmp/audit06b.json + 控制台摘要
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

const CLS = process.argv[2] || 'mwrk1xw3xkggj';
const FROM = process.argv[3] || '2026-12-07';
const TO = process.argv[4] || '2026-12-08';

let chrome;
try {
  const profile = await mkdtemp(path.join(tmpdir(), 'au6b-chrome-'));
  chrome = spawn(CHROME, ['--headless=new', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage',
    '--remote-debugging-port=5477', `--user-data-dir=${profile}`, '--no-first-run',
    '--no-default-browser-check', '--disable-extensions', '--no-proxy-server', 'about:blank'], { stdio: 'ignore' });
  const target = await waitFor(async () => { const l = await (await jfetch('http://127.0.0.1:5477/json/list')).json(); return l.find(t => t.type === 'page' && t.webSocketDebuggerUrl); }, { what: 'Chrome', tries: 40 });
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
  await cdp.eval(`(async () => { for (let i=0;i<3;i++){ try{ await Sync.pull(true);}catch(e){} await new Promise(r=>setTimeout(r,1500)); } })()`);

  const out = await cdp.eval(`(() => {
    const CLS = ${JSON.stringify(CLS)}, FROM = ${JSON.stringify(FROM)}, TO = ${JSON.stringify(TO)};
    const fmt = u => u ? new Date(u).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false}) : '';
    const stus = Store.list('students').filter(s => s && s.classId === CLS && !s._d);
    const nameOf = {}; Store.list('students').forEach(s => { if (s) nameOf[s.id] = s.name; });
    const idxOf = {}; stus.forEach((s,i) => idxOf[s.id] = i+1);
    /* 考勤：键 att:{date}，记录无 clsId，靠 studentId → classId */
    const attAll = [];
    Object.keys(Store.dump()).filter(k => k.indexOf('att:') === 0).forEach(k => {
      const d = k.slice(4);
      Store.list(k).forEach(r => {
        if (!r || r._d) return;
        const st = Store.list('students').find(s => s.id === r.studentId);
        if (!st || st.classId !== CLS) return;
        attAll.push({ date: d, sid: r.studentId, name: st.name, status: r.status || '', note: r.note || '',
                      pid: r.periodId || r.pid || '', by: r.byName || r.by || '', u: r._u || 0 });
      });
    });
    /* 量化流水 */
    const logs = Store.list('quant_log').filter(x => x && x.clsId === CLS);
    const rows = logs.filter(x => !x._d).map(x => {
      const qsid = (typeof Quant.attQidOf === 'function') ? Quant.attQidOf(x) : '';
      const sid = qsid || x.studentId || '';
      return { id: x.id, date: x.date || '', label: x.label || '', delta: Number(x.delta)||0,
               src: x._src || '', sid, who: nameOf[sid] || '', by: x.byName || '', u: x._u || 0, t: fmt(x._u) };
    });
    /* 重复检测：同一天 + 同 label + 同 delta 多于 1 条 */
    const dupMap = {};
    rows.forEach(r => { const k = r.date + '|' + r.label + '|' + r.delta; (dupMap[k] = dupMap[k] || []).push(r); });
    const dups = Object.keys(dupMap).filter(k => dupMap[k].length > 1).map(k => ({ key: k, items: dupMap[k] }));

    const inRange = rows.filter(r => r.date >= FROM && r.date <= TO);
    const daySum = {}; inRange.forEach(r => { daySum[r.date] = (daySum[r.date]||0) + r.delta; });
    const wr = Quant.weekRange(FROM);
    const weekRows = rows.filter(r => r.date >= wr.from && r.date <= wr.to);
    return {
      clsName: (Store.list('classes').find(c => c && c.id === CLS) || {}).name || '',
      stuCount: stus.length, students: stus.map(s => s.name),
      score: Quant.score(CLS), weekRange: wr,
      weekSum: weekRows.reduce((n,x)=>n+x.delta,0),
      weekRows, inRange, daySum, dups, attAll: attAll.filter(a => a.date >= FROM && a.date <= TO),
      totalRows: rows.length, tombs: logs.filter(x=>x._d).length
    };
  })()`);
  await writeFile('/tmp/audit06b.json', JSON.stringify(out, null, 1), 'utf8');
  console.log('班级=' + out.clsName + ' 学生=' + out.stuCount + ' 班分=' + out.score + ' 本周(' + out.weekRange.from + '~' + out.weekRange.to + ')流水合计=' + out.weekSum);
  console.log('--- 两日流水 ' + FROM + ' ~ ' + TO + ' ---');
  out.inRange.forEach(r => console.log([r.date, String(r.delta).padStart(4), r.label, '|被扣:', r.who||'-', '|src:', r.src||'-', '|操作人:', r.by||'(未记录)', '|时间:', r.t].join(' ')));
  console.log('--- 两日考勤 ---');
  out.attAll.forEach(a => console.log([a.date, a.name, a.status, a.note, '|by:', a.by||'-'].join(' ')));
  console.log('--- 全量重复（同天同名目同分值） ---');
  out.dups.forEach(g => console.log(g.key + '  ×' + g.items.length + '  ' + g.items.map(i=>i.t).join(' , ')));
} finally { try { chrome && chrome.kill(); } catch {} }
