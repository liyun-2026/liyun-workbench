/**
 * 个人分 → 班分 换算回归（水位线 / 双上限 / 只折正分 / 幂等）
 *   node test/sqconv_check.mjs [port]
 */
import { spawn } from 'node:child_process';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
for (const k of ['HTTP_PROXY','HTTPS_PROXY','http_proxy','https_proxy','ALL_PROXY','all_proxy']) delete process.env[k];
process.env.NO_PROXY='*';
const CHROME='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PORT=process.argv[2]||'5251';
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
  chrome=spawn(CHROME,['--headless=new','--no-sandbox','--disable-gpu','--disable-dev-shm-usage','--remote-debugging-port=5511',`--user-data-dir=${profile}`,'--no-first-run','--no-proxy-server','about:blank'],{stdio:'ignore'});
  const t=await waitFor(async()=>{const l=await(await jf('http://127.0.0.1:5511/json/list')).json();return l.find(x=>x.type==='page'&&x.webSocketDebuggerUrl)});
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
    if(!Sync.on()) {}                       // dev 本机模式，不推
    const cls = Store.upsert('classes',{id:'tclsSq', name:'换算测试班'});
    const mk = n => Store.upsert('students',{id:'tsq'+n, name:'测试'+n, classId:cls.id, ord:n});
    const A=mk(1), B=mk(2), C=mk(3), D=mk(4);
    return { clsId: cls.id, ids:{A:A.id,B:B.id,C:C.id,D:D.id}, today: Util.today(), week: Quant.weekRange() };
  })()`);
  console.log('种子：', JSON.stringify(seed.ids), '· 本周', seed.week.from, '~', seed.week.to);

  /* 给个人分：A=8（不够一档）B=25（两档）C=-10（全负）D=40（四档给到单人上限） */
  const add = await c.eval(`(()=>{
    const d=Util.today(), put=(sid,n)=>Store.upsert('stu_quant',{id:'stq'+sid, studentId:sid, label:'测试加'+n, delta:n, date:d});
    put(${JSON.stringify(seed.ids.A)},8);
    put(${JSON.stringify(seed.ids.B)},25);
    put(${JSON.stringify(seed.ids.C)},-10);
    put(${JSON.stringify(seed.ids.D)},40);
    return Store.list('stu_quant').length;
  })()`);
  ok('造了 4 条个人分', add === 4, String(add));

  const p1 = await c.eval(`(()=>{
    const p = SqConv.plan('${seed.clsId}');
    return { rows: p.rows.map(r=>({name:r.name,P:r.P,water:r.water,Wp:r.Wp,give:r.give,need:r.need,capped:r.capped})), left:p.left, clsGiven:p.clsGiven, n:p.rows.length };
  })()`);
  const by = n => p1.rows.find(r=>r.name===n) || {};
  console.log('\n① 首轮应给：', JSON.stringify(p1.rows));

  ok('A 个人 8 分不够一档 → 不出现在清单', !by('测试1').name);
  ok('C 个人 -10 分只算正分 → 不出现在清单', !by('测试3').name);
  ok('B 25 分 → 水位 0、目标 20、应给 10', by('测试2').give === 10 && by('测试2').Wp === 20, JSON.stringify(by('测试2')));
  ok('D 40 分 → 理论 20 但单人上限 15', by('测试4').give === 15 && by('测试4').capped === '单人已到上限', JSON.stringify(by('测试4')));

  /* 确认 B */
  const c1 = await c.eval(`(()=>{
    SqConv.confirm('${seed.clsId}','${seed.ids.B}');
    const logs = Store.list('quant_log').filter(x=>x && x._src==='sq');
    return { n: logs.length, logs: logs.map(x=>({id:x.id,label:x.label,delta:x.delta,lv:x._lv,week:x._week})), score: Quant.score('${seed.clsId}') };
  })()`);
  console.log('\n② 确认 B 后：', JSON.stringify(c1.logs), '· 班分', c1.score);
  ok('只写 1 条折算记录', c1.n === 1, String(c1.n));
  ok('折算 +10 进班分（100 → 110）', c1.score === 110, String(c1.score));
  ok('id 是确定性的（sq+班+周+学号+L水位）', /^sq.*L20$/.test(c1.logs[0].id||''), c1.logs[0].id);
  ok('名目写清是谁多少分', /折算/.test(c1.logs[0].label||'') && /25 分/.test(c1.logs[0].label||''), c1.logs[0].label);

  /* 再算一次：B 水位已到 20，只剩 5 分不足一档 → 不该再给 */
  const p2 = await c.eval(`(()=>{
    const p = SqConv.plan('${seed.clsId}');
    const b = p.rows.find(r=>r.name==='测试2');
    return { hasB: !!b, rows: p.rows.map(r=>({name:r.name,give:r.give,water:r.water,Wp:r.Wp})) };
  })()`);
  ok('确认过的人不再重复出现（水位线生效）', !p2.hasB, JSON.stringify(p2.rows));

  /* B 涨到 30 → 再满一档，应给 5 */
  const c2 = await c.eval(`(()=>{
    Store.upsert('stu_quant',{id:'stqB2', studentId:'${seed.ids.B}', label:'测试再加5', delta:5, date:Util.today()});
    const p = SqConv.plan('${seed.clsId}');
    const b = p.rows.find(r=>x=>x);
    const row = p.rows.find(r=>r.name==='测试2');
    return { row: row?{give:row.give,water:row.water,Wp:row.Wp}:null, P: SqConv.pointsOf('${seed.ids.B}', Quant.weekRange().from, Quant.weekRange().to) };
  })()`);
  ok('B 涨到 30 分（个人累计 30）', c2.P === 30, String(c2.P));
  ok('水位 20 → 新档 30，再给 5', c2.row && c2.row.give === 5, JSON.stringify(c2.row));

  /* 幂等：同一笔确认两次不叠加 */
  const c3 = await c.eval(`(()=>{
    SqConv.confirm('${seed.clsId}','${seed.ids.B}');
    const before = Quant.score('${seed.clsId}');
    SqConv.confirm('${seed.clsId}','${seed.ids.B}');
    const after = Quant.score('${seed.clsId}');
    const n = Store.list('quant_log').filter(x=>x && x._src==='sq').length;
    return { before, after, n };
  })()`);
  ok('重复确认不再加分（' + c3.before + ' → ' + c3.after + '）', c3.before === c3.after, c3.before + '/' + c3.after);
  ok('折算记录条数仍是 2 条', c3.n === 2, String(c3.n));

  /* 全班上限 30 */
  const c4 = await c.eval(`(()=>{
    /* 再塞 6 个人各 20 分（各 2 档 = 10 分），先把全班额度撞满 */
    for(let i=10;i<16;i++){
      const s=Store.upsert('students',{id:'tsqx'+i, name:'加塞'+i, classId:'${seed.clsId}', ord:i});
      Store.upsert('stu_quant',{id:'stqx'+i, studentId:s.id, label:'测试加20', delta:20, date:Util.today()});
    }
    SqConv.confirm('${seed.clsId}', null);
    const p = SqConv.plan('${seed.clsId}');
    const rows = Store.list('quant_log').filter(x=>x && x._src==='sq');
    return { given: rows.reduce((a,b)=>a+(+b.delta||0),0), left: p.left, score: Quant.score('${seed.clsId}'),
             stillReady: p.rows.filter(r=>r.give>0).length, blocked: p.rows.filter(r=>r.give<=0).map(r=>r.name) };
  })()`);
  console.log('\n③ 撞全班上限后：', JSON.stringify(c4));
  ok('全班折算累计不超过 30', c4.given <= 30, String(c4.given));
  ok('plan 里剩余额度归零', c4.left === 0, String(c4.left));
  ok('达上限的人被标出来而不是静默丢弃', c4.stillReady === 0 && c4.blocked.length > 0, JSON.stringify(c4.blocked));

  /* 撤销：软删一条折算 → 额度回来 */
  const c5 = await c.eval(`(()=>{
    const one = Store.list('quant_log').find(x=>x && x._src==='sq');
    Store.softDelete('quant_log', one.id);
    const p = SqConv.plan('${seed.clsId}');
    return { left: p.left, score: Quant.score('${seed.clsId}') };
  })()`);
  ok('撤销一条后额度回来（剩 ' + c5.left + ' 分）', c5.left > 0, String(c5.left));

  /* 界面：卡片渲染 */
  const ui = await c.eval(`(()=>{
    Store.set('_qCls','${seed.clsId}');
    App.go('quant'); Quant.render(); SqConv.render();
    const b=document.getElementById('qConvBody');
    return { html: b?b.textContent.replace(/\\s+/g,' ').trim().slice(0,220):'(空)' };
  })()`);
  console.log('\n④ 量化页卡片：', ui.html);
  ok('卡片渲染出规则说明（每满 10 → +5）', /每满 10|个人分/.test(ui.html) || /上限/.test(ui.html), ui.html);

  /* 空态：一个够档的都没有时，标题右侧仍要报「另有 N 人攒了 1-9 分」（v208 首版这里被 return 挡掉了） */
  const empty = await c.eval(`(()=>{
    const cls2 = Store.upsert('classes',{id:'tclsEmpty', name:'空态测试班'});
    const s1 = Store.upsert('students',{id:'tse1', name:'攒分甲', classId:cls2.id, ord:1});
    const s2 = Store.upsert('students',{id:'tse2', name:'攒分乙', classId:cls2.id, ord:2});
    Store.upsert('stu_quant',{id:'ss1', studentId:s1.id, label:'课堂积极', delta:4, date:Util.today()});
    Store.upsert('stu_quant',{id:'ss2', studentId:s2.id, label:'课堂积极', delta:3, date:Util.today()});
    Store.set('_qCls', cls2.id);
    Quant.render(); SqConv.render();
    const b=document.getElementById('qConvBody');
    const m=document.getElementById('qConvMeta');
    return { body: b?b.textContent.replace(/\\s+/g,' ').trim():'(空)', meta: m?m.textContent.trim():'' };
  })()`);
  console.log('\n⑤ 空态：', empty.body, '| 标题右侧：', empty.meta || '(空)');
  ok('空态也提示「另有 2 人攒了 1-9 分」', /另有 2 人/.test(empty.meta), empty.meta);
  ok('空态文字说得清楚（还没人攒够 10 分）', /还没有人攒够/.test(empty.body), empty.body);

  console.log('\n────────────');
  console.log((fail?'✗ ':'')+'通过 '+pass+' 项，失败 '+fail+' 项');
}finally{
  try{chrome&&chrome.kill()}catch{}
  try{srv&&srv.kill()}catch{}
}
process.exit(fail?1:0);
