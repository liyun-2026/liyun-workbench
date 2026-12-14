/**
 * 第四周课表导入（2026-12-14 ~ 12-20）
 *   node test/week4_import.mjs            dry-run（默认，只打印拆解结果）
 *   node test/week4_import.mjs --go       真写：整包回读 → 查重 → upsert → push → 等6s → 回读核对
 *
 * 源：.sheet-materials/20261214_092049/week4.json（表格引擎读出的 A3:H6 原文，经上下文转写）
 * 口径（与第三周生产一致）：
 *   · 班 A3/A3 上下两块 = 上午 / 下午；B~H = 12/14~12/20
 *   · 一个时段一条记录：{date, periodId, time:'', title, cls, teacherId:'', _tname, kind:'big'}
 *   · 下午原文写 12 小时制（02:30-02:50）→ **+12 小时转 24 小时制**，再按起始时间对节次
 *   · 大课间 → title「大课间」；末尾 [每日笔记检查+每日体重检测] 并进上一条 title
 *   · 周末整块合并 → 一条记录（pid 空），多行用「 · 」连
 */
import { spawn } from 'node:child_process';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

for (const k of ['HTTP_PROXY','HTTPS_PROXY','http_proxy','https_proxy','ALL_PROXY','all_proxy']) delete process.env[k];
process.env.NO_PROXY = '*';

const BASE = 'https://liyun2026.top';
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const SRC = '/Users/xielihui/Desktop/砺蕴教务系统/砺蕴工作台/.sheet-materials/20261214_092049/week4.json';
const GO = process.argv.includes('--go');
const DATES = ['2026-12-14','2026-12-15','2026-12-16','2026-12-17','2026-12-18','2026-12-19','2026-12-20'];
const COLS = ['B','C','D','E','F','G','H'];
const CLS = { 3: '考前05班', 4: '考前05班', 5: '考前06班', 6: '考前06班' };

const J = JSON.parse(await readFile(SRC, 'utf8'));
const cell = k => String(J.cells[k] == null ? '' : J.cells[k]);

/* ── 1. 拆解 ───────────────────────────────────────────── */
const perStart = { '07:50':'第一节', '08:40':'第二节', '09:30':'第三节', '10:10':'大课间',
                   '10:30':'第四节', '11:20':'第五节', '14:30':'科学发声', '14:50':'下午第一节',
                   '15:40':'下午第二节', '16:30':'下午第三节', '17:10':'每日检查', '17:20':'下午第四节' };
const to24 = hm => {                       // 下午 12 小时制 → 24 小时制
  const m = /^(\d{1,2}):(\d{2})$/.exec(hm);
  if (!m) return hm;
  let h = +m[1];
  if (h < 12) h += 12;                     // 02:30 → 14:30；05:20 → 17:20（06:00 → 18:00）
  return String(h).padStart(2, '0') + ':' + m[2];
};
const splitTitle = rest => {
  rest = String(rest || '').trim();
  if (!rest) return { t: '', title: '' };
  const m = /^(\S{1,6}?老师)\s*(.+)$/.exec(rest);   // 「余老师 文稿朗诵」/「余老师  上镜问题分析」
  if (m) return { t: m[1], title: m[2].trim() };
  return { t: '', title: rest };
};

const recs = [];
const issues = [];
for (let ci = 0; ci < COLS.length; ci++){
  const col = COLS[ci], date = DATES[ci];
  const weekend = (col === 'G' || col === 'H');
  for (const row of [3,4,5,6]){
    if (!CLS[row]) continue;
    const cls = CLS[row];
    if (row === 4 || row === 6){
      if (!cell(col + row)) continue;
    }
    const lines = cell(col + row).split('\n').map(s => s.replace(/\s+$/,'')).filter(Boolean);
    if (!lines.length) continue;

    if (weekend){
      recs.push({ date, periodId:'', title: lines.map(s=>s.trim()).join(' · '), cls, teacherId:'', _tname:'', kind:'big' });
      continue;
    }

    let last = null;
    const afternoon = (row === 4 || row === 6);
    for (const raw of lines){
      const line = raw.trim();
      if (/^\[/.test(line)){                       // [每日笔记检查+每日体重检测] → 并进上一条
        const note = line.replace(/^\[|\]$/g,'').replace('+','/');
        if (last) last.title = last.title + ' · ' + note;
        else issues.push(`${date} ${cls}：备注行没有上一条可挂`);
        continue;
      }
      const m = /^(\d{1,2}:\d{2})\s*[-–—~]\s*(\d{1,2}:\d{2})\s*(.*)$/.exec(line);
      if (!m){
        /* 没有时间的一行（如「毕业总结」）：放进下午最后一个未用节次 */
        const pid = '下午第四节';
        recs.push({ date, periodId: perStart['17:20'], title: line, cls, teacherId:'', _tname:'', kind:'big' });
        last = recs[recs.length-1];
        issues.push(`${date} ${cls}：无时间行「${line}」→ 下午第四节`);
        continue;
      }
      const startRaw = m[1], endRaw = m[2];
      const start = afternoon ? to24(startRaw) : startRaw;
      const end = afternoon ? to24(endRaw) : endRaw;
      const { t, title } = splitTitle(m[3].replace(/^（大课间）$/, '大课间'));
      const pname = perStart[start];
      if (!pname){ issues.push(`${date} ${cls}：起始时间 ${start} 对不上任何节次（原 ${startRaw}-${endRaw}）`); continue; }
      recs.push({ date, periodId: '__' + pname, title, cls, teacherId:'', _tname:t, kind:'big', _t: start + '-' + end });
      last = recs[recs.length-1];
    }
  }
}

/* 预览 */
const byDate = {};
recs.forEach(r => { (byDate[r.date] = byDate[r.date] || []).push(r); });
console.log('拆解结果：' + recs.length + ' 条\n');
for (const d of DATES){
  const list = byDate[d] || [];
  console.log(`== ${d}（${list.length} 条）`);
  for (const r of list) console.log(`   ${r.cls}  ${String(r.periodId).replace('__','').padEnd(6)} ${String(r._t||'').padEnd(11)} ${r.title}${r._tname ? '  [' + r._tname + ']' : ''}`);
}
if (issues.length){ console.log('\n⚠️ 需要留意的：'); issues.forEach(x => console.log('  · ' + x)); }
const bad = recs.filter(r => !r.title || /__/.test(r.periodId) && false);
console.log('\n合计 ' + recs.length + ' 条；每周应有 110 + 周末 4 = 114');

/* ── 2. 写生产 ─────────────────────────────────────────── */
if (!GO){ console.log('\n[dry-run] 没写。加 --go 才动手。'); process.exit(0); }

const sleep = ms => new Promise(r => setTimeout(r, ms));
const jf = u => fetch(u, { signal: AbortSignal.timeout(20000) });
async function waitFor(fn, t = 60){ for (let i = 0; i < t; i++){ try { const v = await fn(); if (v) return v; } catch {} await sleep(500); } throw new Error('no chrome'); }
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
  const profile = await mkdtemp(path.join(tmpdir(), 'w4-'));
  chrome = spawn(CHROME, ['--headless=new','--no-sandbox','--disable-gpu','--disable-dev-shm-usage',
    '--remote-debugging-port=5615', `--user-data-dir=${profile}`, '--no-first-run', '--no-proxy-server', 'about:blank'], { stdio: 'ignore' });
  const t = await waitFor(async () => { const l = await (await jf('http://127.0.0.1:5615/json/list')).json(); return l.find(x => x.type === 'page' && x.webSocketDebuggerUrl); });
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
    return { role:Auth.role&&Auth.role() };
  })()`);
  console.log('登录：', JSON.stringify(login));
  if (login.role !== 'super') throw new Error('没登上超级教务，停手');

  const payload = JSON.stringify(recs.map(r => ({ date:r.date, pname:r.periodId.replace('__',''), title:r.title, cls:r.cls, _tname:r._tname })));
  const pre = await c.eval(`(async()=>{
    const k = await Auth.call('pull',{since:''},0,{timeout:60000});
    const S = k.shared || {};
    Store.mergeRemote({ schedule:S.schedule||[], periods:S.periods||[] });
    const all = (S.schedule||[]).filter(x=>x&&!x._d);
    const dates = ${JSON.stringify(DATES)};
    const exist = all.filter(x=>dates.includes(String(x.date)));
    const per = {}; (S.periods||[]).filter(x=>!x._d).forEach(p=>per[p.name]=p);
    return { total:all.length, exist:exist.length, per:Object.keys(per),
             miss:['第一节','第二节','第三节','大课间','第四节','第五节','科学发声','下午第一节','下午第二节','下午第三节','下午第四节','每日检查'].filter(n=>!per[n]),
             ver:k.ver||'' };
  })()`);
  console.log('写前：课表 ' + pre.total + ' 条，本周目标日期已存在 ' + pre.exist + ' 条；缺节次 ' + (pre.miss.join('、') || '无'));
  if (pre.exist) throw new Error('目标日期已有 ' + pre.exist + ' 条记录，不覆盖，先人工确认');
  if (pre.miss.length) throw new Error('缺节次：' + pre.miss.join('、'));

  const act = await c.eval(`(async()=>{
    const list = ${payload};
    const per = {}; Store.list('periods').forEach(p=>per[p.name]=p.id);
    let n = 0;
    for (const r of list){
      const pid = r.pname ? per[r.pname] : '';      /* 周末整块：没有节次 */
      if (r.pname && !pid) throw new Error('没有这个节次：' + r.pname);
      Store.upsert('schedule', { date:r.date, periodId:pid, time:'', title:r.title, cls:r.cls,
                                 teacherId:'', _tname:r._tname||'', kind:'big' });
      n++;
    }
    for(let i=0;i<60;i++){ if(!Sync._busy) break; await new Promise(r=>setTimeout(r,300)); }
    await Sync.push();
    return { n, dirty: Store.dirtyKeys ? Store.dirtyKeys().slice(0,5) : null };
  })()`);
  console.log('已写入并推送：' + act.n + ' 条');

  let ok = false, rounds = 0, last = null;
  for (let i = 0; i < 6 && !ok; i++){
    rounds++; await sleep(6000);
    last = await c.eval(`(async()=>{
      const k = await Auth.call('pull',{since:''},0,{timeout:60000});
      const S = k.shared || {}; const dates = ${JSON.stringify(DATES)};
      const rows = (S.schedule||[]).filter(x=>x&&!x._d&&dates.includes(String(x.date)));
      const per = {}; (S.periods||[]).forEach(p=>per[p.id]=p.name);
      const days = {}; rows.forEach(x=>days[x.date]=(days[x.date]||0)+1);
      const sample = rows.filter(x=>x.date==='2026-12-14').sort((a,b)=>String(per[a.periodId]).localeCompare(String(per[b.periodId]))).slice(0,3)
        .map(x=>per[x.periodId]+' '+x.title+(x._tname?'/'+x._tname:''));
      return { ver:k.ver||'', n:rows.length, days, sample, titles:[...new Set(rows.map(x=>x.title))].length };
    })()`);
    ok = last.n === recs.length;
    console.log('回读第 ' + rounds + ' 轮：' + last.ver + ' · 本周 ' + last.n + ' 条 ' + JSON.stringify(last.days));
    if (!ok) await c.eval(`(async()=>{ if(!Sync._busy) await Sync.push(); return 1 })()`);
  }
  console.log('样例：', JSON.stringify(last.sample));
  if (!ok) throw new Error('服务端条数不对（' + last.n + '/' + recs.length + '），已重推 ' + rounds + ' 轮，停手');
  console.log('\n✅ 第四周课表已落地：' + last.n + ' 条');
} finally { try { chrome && chrome.kill(); } catch {} }
