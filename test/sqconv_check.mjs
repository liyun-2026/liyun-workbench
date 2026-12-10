/**
 * 个人分 → 班分「手动兑换 + 记账」回归
 *   node test/sqconv_check.mjs [port]
 * 口径（主理人 2026-12-10 第二次说清，为准）：
 *   · 每次由教务自己填「用掉多少个人分 / 给班级加多少分」
 *   · 每班每周最多 16 笔、班分累计 ≤50
 *   · 个人分一分数不扣，只记「已兑换多少」
 */
import { spawn } from 'node:child_process';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
for (const k of ['HTTP_PROXY','HTTPS_PROXY','http_proxy','https_proxy','ALL_PROXY','all_proxy']) delete process.env[k];
process.env.NO_PROXY='*';
const CHROME='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PORT=process.argv[2]||'5291';
const BASE='http://127.0.0.1:'+PORT;
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const jf=u=>fetch(u,{signal:AbortSignal.timeout(20000)});
async function waitFor(fn,t=50){for(let i=0;i<t;i++){try{const v=await fn();if(v)return v}catch{}await sleep(400)}throw new Error('等不到')}
class Cdp{
  constructor(ws){this.ws=ws;this.id=0;this.w={};this.e={}}
  static async conn(u){const ws=new WebSocket(u);await new Promise((r,j)=>{ws.onopen=r;ws.onerror=()=>j(new Error('ws'))});
    const c=new Cdp(ws);ws.onmessage=ev=>{const m=JSON.parse(ev.data);
      if(m.id&&c.w[m.id]){const{res,rej}=c.w[m.id];delete c.w[m.id];m.error?rej(new Error(m.error.message)):res(m.result)}
      else if(m.method&&c.e[m.method])c.e[m.method].forEach(f=>f(m.params))};return c}
  send(m,p={}){const id=++this.id;this.ws.send(JSON.stringify({id,method:m,params:p}));return new Promise((res,rej)=>this.w[id]={res,rej})}
  once(m){return new Promise(res=>{const s=this.e[m]||new Set();const fn=p=>{s.delete(fn);res(p)};s.add(fn);this.e[m]=s})}
  async eval(x){const r=await this.send('Runtime.evaluate',{expression:x,awaitPromise:true,returnByValue:true,timeout:120000});
    if(r.exceptionDetails)throw new Error('页面报错：'+(r.exceptionDetails.exception?.description||r.exceptionDetails.text));return r.result.value}
}
let srv,chrome,pass=0,fail=0;
const ok=(n,c,x='')=>{ if(c){pass++;console.log('  ✓ '+n);} else {fail++;console.log('  ✗ '+n+(x?'  → '+x:''));} };
try{
  srv=spawn('node',['test/dev-server.mjs',PORT],{stdio:'ignore'});
  await waitFor(async()=>{const r=await jf(BASE+'/');return r.ok},40);
  const profile=await mkdtemp(path.join(tmpdir(),'sq-'));
  chrome=spawn(CHROME,['--headless=new','--no-sandbox','--disable-gpu','--disable-dev-shm-usage','--remote-debugging-port=5513',`--user-data-dir=${profile}`,'--no-first-run','--no-proxy-server','about:blank'],{stdio:'ignore'});
  const t=await waitFor(async()=>{const l=await(await jf('http://127.0.0.1:5513/json/list')).json();return l.find(x=>x.type==='page'&&x.webSocketDebuggerUrl)});
  const c=await Cdp.conn(t.webSocketDebuggerUrl);
  await c.send('Runtime.enable');await c.send('Page.enable');
  const ld=c.once('Page.loadEventFired');
  await c.send('Page.navigate',{url:BASE+'/?nosw=1'});await ld;await sleep(2200);

  const seed = await c.eval(`(async()=>{
    if(!Auth.mode) await Auth.probe();
    document.getElementById('gUser').value='看板测试教务';
    document.getElementById('gPass').value='boardpass123';
    await Auth.submit();
    await new Promise(r=>setTimeout(r,1800));
    Auth.canEdit = () => true;
    const cls = Store.upsert('classes',{id:'tclsR2', name:'兑换测试班'});
    const A = Store.upsert('students',{id:'trA', name:'甲同学', classId:cls.id, ord:1});
    const B = Store.upsert('students',{id:'trB', name:'乙同学', classId:cls.id, ord:2});
    Store.upsert('stu_quant',{id:'sqa1', studentId:A.id, label:'课堂积极', delta:20, date:Util.today()});
    Store.upsert('stu_quant',{id:'sqa2', studentId:A.id, label:'表现进步', delta:5, date:Util.today()});
    Store.upsert('stu_quant',{id:'sqb1', studentId:B.id, label:'课堂积极', delta:12, date:Util.today()});
    /* 临时输入框：redeem 从 DOM 读两个数 */
    const mk=(id)=>{const el=document.createElement('input'); el.id=id; document.body.appendChild(el); return el;};
    mk('sqUse'); mk('sqGive');
    return { clsId:cls.id, A:A.id, B:B.id, sumA: StuQ.sum(A.id), sumB: StuQ.sum(B.id), week: Quant.weekRange().from };
  })()`);
  console.log('种子：甲', seed.sumA, '分 / 乙', seed.sumB, '分 · 本周', seed.week);

  const R = (use, give, sid) => c.eval(`(()=>{
    document.getElementById('sqUse').value='${use}';
    document.getElementById('sqGive').value='${give}';
    SqConv.redeem('${sid || seed.A}');
    const cls='${seed.clsId}';
    const st=SqConv.stats(cls);
    return { score: Quant.score(cls), times: st.times, given: st.given, leftTimes: st.leftTimes, leftPts: st.leftPts,
             usedA: SqConv.usedOf('${seed.A}'), usedB: SqConv.usedOf('${seed.B}'),
             sumA: StuQ.sum('${seed.A}'), sumB: StuQ.sum('${seed.B}'),
             n: Store.list('quant_log').filter(x=>x&&!x._d&&x._src==='sq').length };
  })()`);

  console.log('\n① 甲：用 10 分 → 班 +5');
  const r1 = await R(10, 5);
  ok('班分 100 → 105', r1.score === 105, String(r1.score));
  ok('本周记 1 笔', r1.times === 1, String(r1.times));
  ok('本周已给 5 分', r1.given === 5, String(r1.given));
  ok('甲已兑换记 10 分', r1.usedA === 10, String(r1.usedA));
  ok('🔴 个人分一分数没扣（仍 ' + r1.sumA + '）', r1.sumA === seed.sumA, r1.sumA + ' vs ' + seed.sumA);
  ok('剩余额度 15 笔 / 45 分', r1.leftTimes === 15 && r1.leftPts === 45, r1.leftTimes + '/' + r1.leftPts);

  console.log('\n② 超额校验');
  const r2 = await c.eval(`(()=>{
    const before = Store.list('quant_log').filter(x=>x&&!x._d&&x._src==='sq').length;
    document.getElementById('sqUse').value='999'; document.getElementById('sqGive').value='5';
    SqConv.redeem('${seed.A}');
    const after = Store.list('quant_log').filter(x=>x&&!x._d&&x._src==='sq').length;
    return { before, after, msg: (document.getElementById('toast')||{}).textContent||'' };
  })()`);
  ok('个人分不够 → 拒绝写入（笔数没变）', r2.before === r2.after, r2.before + '→' + r2.after);
  ok('提示说清还剩多少可换', /只剩|可换/.test(r2.msg || ''), r2.msg);

  console.log('\n③ 乙：用 12 分 → 班 +8（累计 13 分）');
  const r3 = await R(12, 8, seed.B);
  ok('班分 105 → 113', r3.score === 113, String(r3.score));
  ok('本周 2 笔 / 已给 13 分', r3.times === 2 && r3.given === 13, r3.times + '/' + r3.given);
  ok('乙已兑换 12 分', r3.usedB === 12, String(r3.usedB));

  console.log('\n④ 班分 50 上限');
  const r4 = await c.eval(`(()=>{
    /* 再加 40 分 → 13+40=53 超 50，应被拒；加 37 → 正好 50 通过 */
    document.getElementById('sqUse').value='1'; document.getElementById('sqGive').value='40';
    SqConv.redeem('${seed.A}');
    const over = SqConv.stats('${seed.clsId}');
    document.getElementById('sqUse').value='1'; document.getElementById('sqGive').value='37';
    SqConv.redeem('${seed.A}');
    const now = SqConv.stats('${seed.clsId}');
    document.getElementById('sqUse').value='1'; document.getElementById('sqGive').value='1';
    SqConv.redeem('${seed.A}');
    const after = SqConv.stats('${seed.clsId}');
    return { overGiven: over.given, overTimes: over.times, given: now.given, leftPts: now.leftPts,
             afterGiven: after.given, afterTimes: after.times };
  })()`);
  ok('想加到 53 分被拒（仍是 13）', r4.overGiven === 13, String(r4.overGiven));
  ok('加到正好 50 分通过', r4.given === 50 && r4.leftPts === 0, r4.given + '/' + r4.leftPts);
  ok('已满 50 后再换被拒', r4.afterGiven === 50, String(r4.afterGiven));

  console.log('\n⑤ 16 笔上限');
  const r5 = await c.eval(`(()=>{
    let lastToast='';
    for (let i=0;i<20;i++){
      document.getElementById('sqUse').value='1'; document.getElementById('sqGive').value='0';
      /* give=0 会被"填分值"挡住，所以这里直接塞记录来压次数 */
      Store.upsert('quant_log',{id:'sqfill'+i, clsId:'${seed.clsId}', studentId:'${seed.A}', date:Util.today(),
        label:'压次数', delta:0, _src:'sq', _week:Quant.weekRange().from, _use:0});
    }
    document.getElementById('sqUse').value='1'; document.getElementById('sqGive').value='1';
    SqConv.redeem('${seed.A}');
    const st = SqConv.stats('${seed.clsId}');
    return { times: st.times, leftTimes: st.leftTimes, full: st.full };
  })()`);
  ok('笔数已满 16（当前 ' + r5.times + '）', r5.times >= 16, String(r5.times));
  ok('剩余次数归零 / 标为已满', r5.leftTimes === 0 && r5.full === true, r5.leftTimes + '/' + r5.full);

  console.log('\n⑥ 撤销一笔 → 额度与已兑换自动退回');
  const r6 = await c.eval(`(()=>{
    const one = Store.list('quant_log').filter(x=>x&&!x._d&&x._src==='sq'&&x.studentId==='${seed.B}')[0];
    const beforeUsed = SqConv.usedOf('${seed.B}');
    const beforeTimes = SqConv.stats('${seed.clsId}').times;
    Store.softDelete('quant_log', one.id);
    const st = SqConv.stats('${seed.clsId}');
    return { beforeUsed, afterUsed: SqConv.usedOf('${seed.B}'), beforeTimes, times: st.times, given: st.given };
  })()`);
  ok('乙的已兑换从 12 退回 0', r6.beforeUsed === 12 && r6.afterUsed === 0, r6.beforeUsed + '→' + r6.afterUsed);
  ok('班已给分数同步减 8（50 → 42）', r6.given === 42, String(r6.given));
  ok('笔数退回 1 笔（' + r6.beforeTimes + ' → ' + r6.times + '）', r6.times === r6.beforeTimes - 1, r6.beforeTimes + '→' + r6.times);

  console.log('\n⑦ 界面渲染');
  const r7 = await c.eval(`(()=>{
    Store.set('_qCls','${seed.clsId}'); App.go('quant'); Quant.render(); SqConv.render();
    const q = document.getElementById('qConvBody');
    const panel = SqConv.panel('${seed.A}');
    return { q: q?q.textContent.replace(/\\s+/g,' ').trim().slice(0,180):'(空)',
             panel: panel.replace(/<[^>]+>/g,' ').replace(/\\s+/g,' ').trim().slice(0,200),
             hasBtn: /兑换/.test(panel), hasUsed: /已兑换/.test(panel) };
  })()`);
  console.log('  量化页：', r7.q);
  console.log('  档案面板：', r7.panel);
  ok('量化页报出「笔 / 已给分 / 还剩」', /笔/.test(r7.q) && /已给/.test(r7.q), r7.q);
  ok('档案面板有兑换按钮和「已兑换」记账', r7.hasBtn && r7.hasUsed, r7.panel);

  console.log('\n────────────');
  console.log((fail?'✗ ':'')+'通过 '+pass+' 项，失败 '+fail+' 项');
}finally{
  try{chrome&&chrome.kill()}catch{}
  try{srv&&srv.kill()}catch{}
}
process.exit(fail?1:0);
