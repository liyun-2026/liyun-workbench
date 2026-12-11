/**
 * 三模抽签：把 Excel 的 35 人顺序写进 exam_draws（默认 dry-run，加 --go 才写）
 *   node test/draw3_import.mjs          ← 只打印将要写入的记录
 *   node test/draw3_import.mjs --go     ← 真写（推→等 6s→强制整包回读→没落地再推 ≤6 轮）
 *
 * 口径（照二模 edraw20261205 的形状，一字不差）：
 * ⚠️ 2026-12-11 张婧奕已用 `draw3_add.mjs` 补到末位（第 36 位），记录现在是 36 人。
 *    重跑本脚本的 --go 会把它覆盖回 35 人、把她挤掉 —— 除非确实要重导，否则别跑 --go。
 *
 *   id `edraw20261212` · name …第三次模拟考试 · 抽签顺序 · date 2026-12-12 · 跨班一张总表 · 无 clsId
 *   order = 按序号排好的 studentId · times[sid] = {no, prep, start, end}
 */
import { spawn } from 'node:child_process';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
for (const k of ['HTTP_PROXY','HTTPS_PROXY','http_proxy','https_proxy','ALL_PROXY','all_proxy']) delete process.env[k];
process.env.NO_PROXY='*';
const BASE='https://liyun2026.top';
const CHROME='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const GO = process.argv.includes('--go');
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const jf=u=>fetch(u,{signal:AbortSignal.timeout(20000)});
async function waitFor(fn,t=50){for(let i=0;i<t;i++){try{const v=await fn();if(v)return v}catch{}await sleep(500)}throw new Error('no chrome')}
class Cdp{
  constructor(ws){this.ws=ws;this.id=0;this.w={};this.e={}}
  static async conn(u){const ws=new WebSocket(u);await new Promise((r,j)=>{ws.onopen=r;ws.onerror=()=>j(new Error('x'))});
    const c=new Cdp(ws);ws.onmessage=ev=>{const m=JSON.parse(ev.data);
      if(m.id&&c.w[m.id]){const{res,rej}=c.w[m.id];delete c.w[m.id];m.error?rej(new Error(m.error.message)):res(m.result)}
      else if(m.method&&c.e[m.method])c.e[m.method].forEach(f=>f(m.params))};return c}
  send(m,p={}){const id=++this.id;this.ws.send(JSON.stringify({id,method:m,params:p}));return new Promise((res,rej)=>this.w[id]={res,rej})}
  once(m){return new Promise(res=>{const s=this.e[m]||new Set();const fn=p=>{s.delete(fn);res(p)};s.add(fn);this.e[m]=s})}
  async eval(x){const r=await this.send('Runtime.evaluate',{expression:x,awaitPromise:true,returnByValue:true,timeout:180000});
    if(r.exceptionDetails)throw new Error('页面报错：'+(r.exceptionDetails.exception?.description||r.exceptionDetails.text));return r.result.value}
}
const SHEET = `1|06班|邓景月|08:25|08:40|08:45
2|06班|林玉婷|08:30|08:45|08:50
3|06班|高薪杰|08:35|08:50|08:55
4|06班|段宇|08:40|08:55|09:00
5|06班|张美琳|08:45|09:00|09:05
6|06班|贾元基|08:50|09:05|09:10
7|06班|孟珍辛|08:55|09:10|09:15
8|06班|李潮洋|09:00|09:15|09:20
9|06班|张梦涵|09:05|09:20|09:25
10|06班|赵丽惠|09:10|09:25|09:30
11|06班|张晗依|09:15|09:30|09:35
12|06班|李盈盈|09:20|09:35|09:40
13|06班|徐显铮|09:25|09:40|09:45
14|06班|王露锦|09:30|09:45|09:50
15|06班|贾明武|09:35|09:50|09:55
16|06班|黄紫佳|09:40|09:55|10:00
17|06班|曹钧盈|09:45|10:00|10:05
18|06班|张美杭|09:50|10:05|10:10
19|05班|包君豪|09:55|10:10|10:15
20|05班|廖靖萍|10:00|10:15|10:20
21|05班|韩金孜|10:05|10:20|10:25
22|05班|孟婷|10:10|10:25|10:30
23|05班|李帅元|10:15|10:30|10:35
24|05班|臧凌歆|10:20|10:35|10:40
25|05班|刘艺霖|10:25|10:40|10:45
26|05班|王婧琪|10:30|10:45|10:50
27|05班|王一涵|10:35|10:50|10:55
28|05班|石娅楠|10:40|10:55|11:00
29|05班|唐川淇|10:45|11:00|11:05
30|05班|许适尧|10:50|11:05|11:10
31|05班|张隽豪|10:55|11:10|11:15
32|05班|田千美子|11:00|11:15|11:20
33|05班|李苏嬿|11:05|11:20|11:25
34|05班|邢耘戈|11:10|11:25|11:30
35|05班|刘恒搏|11:15|11:30|11:35`;
const rows = SHEET.split('\n').map(l=>{const [no,cls,name,prep,start,end]=l.split('|');
  return {no:+no, cls, name, prep, start, end};});
const DRAW_ID='edraw20261212';
const DRAW_NAME='博艺2027届考前集训 第三次模拟考试 · 抽签顺序';
const DRAW_DATE='2026-12-12';

let chrome;
try{
  const profile=await mkdtemp(path.join(tmpdir(),'d3i-'));
  chrome=spawn(CHROME,['--headless=new','--no-sandbox','--disable-gpu','--disable-dev-shm-usage','--remote-debugging-port=5591',`--user-data-dir=${profile}`,'--no-first-run','--no-proxy-server','about:blank'],{stdio:'ignore'});
  const t=await waitFor(async()=>{const l=await(await jf('http://127.0.0.1:5591/json/list')).json();return l.find(x=>x.type==='page'&&x.webSocketDebuggerUrl)});
  const c=await Cdp.conn(t.webSocketDebuggerUrl);
  await c.send('Runtime.enable');await c.send('Page.enable');
  const ld=c.once('Page.loadEventFired');
  await c.send('Page.navigate',{url:BASE+'/?nosw=1'});await ld;await sleep(2800);
  await c.eval(`(async()=>{if(!Auth.mode)await Auth.probe();document.getElementById('gUser').value='谢一鸣';document.getElementById('gPass').value='xym200627';await Auth.submit();await new Promise(r=>setTimeout(r,4500))})()`);

  const built = await c.eval(`(async()=>{
    for(let i=0;i<2;i++){ try{ await Sync.pull(true);}catch(e){} await new Promise(r=>setTimeout(r,1200)); }
    const norm=s=>String(s||'').replace(/[\\s\\u3000\\u200b\\ufeff]/g,'');
    const ss=Store.list('students',Util.byName).filter(s=>!s._d);
    const byName={}; ss.forEach(s=>byName[norm(s.name)]=s);
    return { ok:true, map: Object.fromEntries(Object.entries(byName).map(([k,v])=>[k,{id:v.id,cls:Util.clsName(v.classId)}])) };
  })()`);
  const map = built.map;
  const norm=s=>String(s||'').replace(/[\s\u3000\u200b\ufeff]/g,'');

  const order=[], times={}, bad=[];
  rows.forEach(x=>{
    const s=map[norm(x.name)];
    if(!s){ bad.push(x.name); return; }
    order.push(s.id);
    times[s.id]={no:x.no, prep:x.prep, start:x.start, end:x.end};
  });
  if(bad.length){ console.log('✗ 这些名字在系统里找不到，停止：', bad.join('、')); process.exit(1); }
  if(order.length!==rows.length) throw new Error('人数不符');
  if(new Set(order).size!==order.length) throw new Error('order 有重复 id');

  const rec = { id:DRAW_ID, name:DRAW_NAME, date:DRAW_DATE, at:Date.now(),
    order, times, by:'谢一鸣', round:1 };
  console.log(`将写入抽签记录：${DRAW_ID}`);
  console.log(`  名称 ${DRAW_NAME}`);
  console.log(`  日期 ${DRAW_DATE} · 人数 ${order.length} · 序号 1~${order.length}`);
  console.log(`  前三人 ${rows.slice(0,3).map(r=>r.name).join(' / ')} ·  末位 ${rows[rows.length-1].name}`);
  console.log(`  06班 ${rows.filter(r=>r.cls==='06班').length} 人 · 05班 ${rows.filter(r=>r.cls==='05班').length} 人`);
  if(!GO){ console.log('\n[DRY-RUN] 未写入。加 --go 执行。'); process.exit(0); }

  /* ── 写生产：markDirty → push → 等 6s → 强制整包回读 → 没落地重推（≤6 轮） ── */
  const verify = `(async()=>{
    for(let i=0;i<60;i++){ if(!Sync._busy) break; await new Promise(r=>setTimeout(r,300)); }
    const j = await Auth.call('pull',{ since:'' });
    const shared = (j && j.shared) || {};
    const arr = shared.exam_draws || (shared.data && shared.data.exam_draws) || [];
    const hit = (Array.isArray(arr)?arr:[]).find(x=>x && x.id==='${DRAW_ID}' && !x._d);
    return { found: !!hit, nOrder: hit && Array.isArray(hit.order) ? hit.order.length : 0,
             nTimes: hit && hit.times ? Object.keys(hit.times).length : 0,
             date: hit && hit.date, keys: hit ? Object.keys(hit).slice(0,12) : [] };
  })()`;
  let done=false;
  for(let round=1; round<=6 && !done; round++){
    await c.eval(`(async()=>{
      Store.upsert('exam_draws', ${JSON.stringify(rec)});
      Store.markDirty && Store.markDirty('exam_draws');
      for(let i=0;i<60;i++){ if(!Sync._busy) break; await new Promise(r=>setTimeout(r,300)); }
      try{ await Sync.push(); }catch(e){}
      return 1;
    })()`);
    await sleep(6000);
    const v = await c.eval(verify);
    console.log(`  第 ${round} 轮 → 服务端 ${v.found?`已落地（${v.nOrder} 人 / ${v.nTimes} 条时间 / ${v.date}）`:'没看到'}`);
    if (v.found && v.nOrder===order.length && v.nTimes===order.length) done=true;
    else if (v.found) console.log('    ⚠ 落地但字段不齐：', JSON.stringify(v.keys));
  }
  if(!done) throw new Error('6 轮都没落地，停手别硬推');
  console.log('\n✅ 已上云并回读确认');
}finally{try{chrome&&chrome.kill()}catch{}}
