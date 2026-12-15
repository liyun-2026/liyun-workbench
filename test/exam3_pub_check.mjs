/**
 * 三模成绩「是否真的公布给学生」独立复核（2026-12-15）
 *   node test/exam3_pub_check.mjs
 * 做三件事：
 *   ① 全新 profile 登录教务（super）→ 整包回读 → 逐人算「学生端最近一场有分的场次」是不是三模（36/37 应然；
 *      赵唯婷三次都没考 → 一张卡都不该出）；
 *   ② 全新 profile 登录真学生 kq05-19 / kq05-20 → 看首页「我的成绩」卡是不是三模、点进「我的模考成绩」页能否看到；
 *   ③ 打印每步判定，任一不满足就退出码 1。
 * 只读，不写任何数据。
 */
import { spawn } from 'node:child_process';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

for (const k of ['HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy', 'ALL_PROXY', 'all_proxy']) delete process.env[k];
process.env.NO_PROXY = '*';
const BASE = 'https://liyun2026.top';
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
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

let seq = 0;
async function session(user, pass, fn) {
  const port = 5640 + (seq++);
  const profile = await mkdtemp(path.join(tmpdir(), 'pubchk-'));
  const chrome = spawn(CHROME, ['--headless=new', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage', '--hide-scrollbars',
    `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, '--no-first-run', '--no-proxy-server', 'about:blank'], { stdio: 'ignore' });
  try {
    const t = await waitFor(async () => { const l = await (await jf(`http://127.0.0.1:${port}/json/list`)).json(); return l.find(x => x.type === 'page' && x.webSocketDebuggerUrl); });
    const c = await Cdp.conn(t.webSocketDebuggerUrl);
    await c.send('Runtime.enable'); await c.send('Page.enable');
    await c.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 1600, deviceScaleFactor: 2, mobile: true });
    const ld = c.once('Page.loadEventFired');
    await c.send('Page.navigate', { url: BASE + '/?nosw=1' }); await ld; await sleep(2600);
    const login = await c.eval(`(async()=>{
      if(!Auth.mode) await Auth.probe();
      document.getElementById('gUser').value=${JSON.stringify(user)};
      document.getElementById('gPass').value=${JSON.stringify(pass)};
      await Auth.submit();
      for(let i=0;i<40;i++){ await new Promise(r=>setTimeout(r,300)); if(Auth.role&&Auth.role()) break; }
      await new Promise(r=>setTimeout(r,1500));
      return { role:Auth.role()||'', mode:Auth.mode||'' };
    })()`);
    const out = await fn(c, login);
    return { login, out };
  } finally { try { chrome.kill(); } catch { } }
}

let fails = 0;
const ok = (cond, msg) => { console.log((cond ? '  ✅ ' : '  ✗ ') + msg); if (!cond) fails++; };

/* ── ① 教务侧：逐人算「学生端最近一场有分的场次」 ── */
console.log('① 教务整包回读：逐人判定学生端会不会看到三模');
const admin = await session('谢一鸣', 'xym200627', async (c) => {
  return await c.eval(`(async()=>{
  const k = await Auth.call('pull',{since:''},0,{timeout:60000});
  const S = k.shared || {};
  const cls = (S.classes||[]).filter(x=>x&&!x._d);
  const cname = {}; cls.forEach(x=>cname[x.id]=x.name);
  const stus = (S.students||[]).filter(x=>x&&!x._d);
  const sheets = (S.exam_sheets||[]).filter(x=>x&&!x._d);
  const scores = (S.exam_scores||[]).filter(x=>x&&!x._d);
  const s3 = sheets.find(x=>String(x.date)==='2026-12-12');
  const s3all = sheets.filter(x=>String(x.date)==='2026-12-12').map(x=>({id:x.id,cls:cname[x.clsId],name:x.name,mode:x.mode,max:x.max,n:scores.filter(y=>y.sheetId===x.id).length}));
  /* 学生端逻辑：本班场次按日期倒序，取第一条本人有分的 */
  const res = [];
  for (const s of stus){
    const myClsSheets = sheets.filter(x=>x.clsId===s.classId).sort((a,b)=>String(a.date)<String(b.date)?1:-1);
    let hit = null;
    for (const sh of myClsSheets){ const r = scores.find(y=>y.sheetId===sh.id && y.studentId===s.id); if (r) { hit = { sh, r }; break; } }
    res.push({ name:s.name, cls:cname[s.classId], off:!!s.offRoll, hit: hit ? hit.sh.name : null, date: hit ? hit.sh.date : null,
               score: hit && hit.r.score !== undefined ? hit.r.score : null });
  }
  const dr = (S.exam_draws||[]).filter(x=>x&&!x._d&&String(x.date)==='2026-12-12').map(x=>({
    id:x.id, keys:Object.keys(x), idsN:(x.ids||[]).length, orderN:(x.order||[]).length,
    zjyInIds:(x.ids||[]).indexOf('mxfifm8uq9dm3')>=0, zjyInOrder:(x.order||[]).indexOf('mxfifm8uq9dm3')>=0
  }));
  return { ver:k.ver||'', s3all, res, dr };
})()`);
});
console.log('   版本 ' + admin.out.ver);
console.log('   12-12 抽签记录：' + JSON.stringify(admin.out.dr));
admin.out.s3all.forEach(s => console.log(`   12-12 场次：${s.cls} 「${s.name}」 mode=${s.mode} max=${s.max} 条数=${s.n} id=${s.id}`));
const ins = admin.out.res.filter(r => !r.off && r.name !== '演示学员' && r.name !== '巡检学员');
const see3 = ins.filter(r => r.date === '2026-12-12');
console.log(`   在册学员 ${ins.length} 人 → 学生端首卡命中三模 ${see3.length} 人；末场不是三模的：` + (ins.filter(r => r.date !== '2026-12-12').map(r => `${r.cls} ${r.name}（${r.date || '无成绩'}）`).join('、') || '无'));
ok(admin.out.s3all.length === 2, '12-12 有 2 个场次（06/05）');
ok(admin.out.s3all.every(s => s.n === 18), '两场各 18 条成绩');
ok(see3.length === 36, '在册 37 人里 36 人的首卡 = 三模');
const zhao = ins.filter(r => !r.date).map(r => r.name);
ok(zhao.length === 1 && zhao[0] === '赵唯婷', '唯一无成绩的是赵唯婷（三次都没考，不出卡）');

/* ── ② 学生真机：两个新 profile ── */
for (const [u, p, expect] of [['kq05-19', 'by611017', { score: 224, no: 35 }], ['kq05-20', 'by307500', { score: 233, no: 36 }]]) {
  console.log(`\n② 真学生 ${u}（全新 profile 重登）`);
  const r = await session(u, p, async (c) => {
    const card = await c.eval(`(async()=>{
      document.querySelectorAll('.mask,.modal,.gate,.picker,#devGate').forEach(e=>{e.classList.remove('on');e.style.display='none';});
      if (window.App && App.go) App.go('stuHome');
      await new Promise(r=>setTimeout(r,1200));
      document.querySelectorAll('.mask,.modal,.gate,.picker,#devGate').forEach(e=>{e.classList.remove('on');e.style.display='none';});
      const el = document.getElementById('stuScoreCard');
      const vis = el && getComputedStyle(el).display !== 'none';
      return { vis: !!vis, txt: el ? el.innerText.replace(/\\s+/g,' ').trim() : '' };
    })()`);
    const page = await c.eval(`(async()=>{
      const tried = [];
      let pgEl = document.getElementById('page-stuExam');
      if (!pgEl.classList.contains('on')){
        try { App.go('stuExam'); tried.push('go'); } catch(e){ tried.push('go:' + e.message); }
        await new Promise(r=>setTimeout(r,900));
      }
      if (!document.getElementById('page-stuExam').classList.contains('on')){
        const b = document.querySelector('#tabs button[data-id="stuExam"], #nav button[data-id="stuExam"], #dgrid button[data-id="stuExam"]');
        if (b){ b.click(); tried.push('click'); await new Promise(r=>setTimeout(r,900)); }
      }
      await new Promise(r=>setTimeout(r,900));
      document.querySelectorAll('.mask,.modal,.gate,.picker,#devGate').forEach(e=>{e.classList.remove('on');e.style.display='none';});
      const pg = document.getElementById('page-stuExam');
      const sb = document.getElementById('stuScores');
      return { tried, can: (typeof App!=='undefined' && App.can) ? !!App.can('stuExam') : null, on: !!(pg && pg.classList.contains('on')), sbLen: sb ? sb.innerHTML.length : -1,
               sb: sb ? sb.innerHTML.slice(0, 300) : '',
               text: pg ? pg.innerText.replace(/\\s+/g,' ').trim().slice(0,600) : '(没有 stuExam 页)' };
    })()`);
    return { card, page };
  });
  console.log('   登录：' + JSON.stringify(r.login));
  console.log('   我的成绩卡：' + r.out.card.txt);
  ok(r.out.card.vis, '首页「我的成绩」卡有显示');
  ok(/第三次模拟考试/.test(r.out.card.txt), '卡上是「第三次模拟考试」');
  ok(new RegExp(String(expect.score) + '\\s*/\\s*300').test(r.out.card.txt), `分数 ${expect.score} / 300`);
  ok(/2026\.12\.12/.test(r.out.card.txt), '日期 2026.12.12');
  ok(/考前\s*三模/.test(r.out.card.txt), '票根「考前 三模」');
  ok(new RegExp('No\\.' + expect.no).test(r.out.card.txt), `抽签序号 No.${expect.no}`);
  console.log('   模考成绩页：tried=' + JSON.stringify(r.out.page.tried) + ' can=' + r.out.page.can + ' on=' + r.out.page.on + ' #stuScores 长度=' + r.out.page.sbLen + ' 文本=' + r.out.page.text.slice(0, 400));
  if (r.out.page.sbLen <= 0) console.log('   ⚠️ #stuScores 空，html=' + r.out.page.sb);
  ok(/第三次模拟考试/.test(r.out.page.text), '模考成绩页出现「第三次模拟考试」');
  ok(new RegExp(String(expect.score)).test(r.out.page.text), '模考成绩页出现分数 ' + expect.score);
}

console.log('\n结果：' + (fails ? '✗ 有 ' + fails + ' 项没过' : '✅ 全部通过——三模成绩学生端已可见'));
process.exit(fails ? 1 : 0);
