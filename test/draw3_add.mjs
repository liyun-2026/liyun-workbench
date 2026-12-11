/**
 * 三模抽签：给某个人补到名单最后一位
 *   node test/draw3_add.mjs 张婧奕           ← 只算给她排第几位、几点（dry-run）
 *   node test/draw3_add.mjs 张婧奕 --go      ← 真写（推→等6s→整包回读→没落地重推 ≤6 轮）
 * 规则：末位之后 +5 分钟开考；备考 = 开考 −15；结束 = 开考 +5。
 */
import { spawn } from 'node:child_process';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
for (const k of ['HTTP_PROXY','HTTPS_PROXY','http_proxy','https_proxy','ALL_PROXY','all_proxy']) delete process.env[k];
process.env.NO_PROXY='*';
const BASE='https://liyun2026.top';
const CHROME='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const NAME = process.argv[2];
const GO = process.argv.includes('--go');
const DRAW_ID='edraw20261212';
if(!NAME){ console.log('用法：node test/draw3_add.mjs <姓名> [--go]'); process.exit(1); }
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
let chrome;
try{
  const profile=await mkdtemp(path.join(tmpdir(),'d3a-'));
  chrome=spawn(CHROME,['--headless=new','--no-sandbox','--disable-gpu','--disable-dev-shm-usage','--remote-debugging-port=5599',`--user-data-dir=${profile}`,'--no-first-run','--no-proxy-server','about:blank'],{stdio:'ignore'});
  const t=await waitFor(async()=>{const l=await(await jf('http://127.0.0.1:5599/json/list')).json();return l.find(x=>x.type==='page'&&x.webSocketDebuggerUrl)});
  const c=await Cdp.conn(t.webSocketDebuggerUrl);
  await c.send('Runtime.enable');await c.send('Page.enable');
  const ld=c.once('Page.loadEventFired');
  await c.send('Page.navigate',{url:BASE+'/?nosw=1'});await ld;await sleep(2800);
  await c.eval(`(async()=>{if(!Auth.mode)await Auth.probe();document.getElementById('gUser').value='谢一鸣';document.getElementById('gPass').value='xym200627';await Auth.submit();await new Promise(r=>setTimeout(r,4500))})()`);

  /* 先看现状：这条抽签有几个、末位是谁 */
  const cur = await c.eval(`(async()=>{
    for(let i=0;i<2;i++){ try{ await Sync.pull(true);}catch(e){} await new Promise(r=>setTimeout(r,1200)); }
    const d = Store.list('exam_draws').filter(x=>!x._d && x.id==='${DRAW_ID}')[0];
    if(!d) return {err:'本地没有这条抽签记录'};
    const smap={}; Store.list('students').filter(s=>!s._d).forEach(s=>smap[s.id]=s);
    const list = Draw.list(d);
    const last = list[list.length-1];
    const lt = (d.times||{})[last]||{};
    const me = Store.list('students').filter(s=>!s._d).find(s=>s.name===${JSON.stringify(NAME)});
    return { n:list.length, lastId:last, lastName:(smap[last]||{}).name||'?', lastStart:lt.start||'',
             lastNo:lt.no||list.length, me: me?{id:me.id, cls:Util.clsName(me.classId), no:me.no}:null,
             inList: me? list.indexOf(me.id):-1, timesN:Object.keys(d.times||{}).length };
  })()`);
  if (cur.err) throw new Error(cur.err);
  console.log('当前：', JSON.stringify(cur, null, 1));
  if (!cur.me) throw new Error('系统里没有「'+NAME+'」这个人');
  if (cur.inList >= 0) throw new Error(NAME+' 已经在名单里（第 '+(cur.inList+1)+' 位），不用再加');

  const plus = (hm, min) => { const m=/^(\d{1,2}):(\d{2})$/.exec(hm||''); if(!m) return '';
    let x=(+m[1])*60+(+m[2])+min; x=((x%1440)+1440)%1440;
    return String(Math.floor(x/60)).padStart(2,'0')+':'+String(x%60).padStart(2,'0'); };
  const nextStart = plus(cur.lastStart, 5) || '11:35';
  const nextNo = cur.n + 1;
  const slot = { no: nextNo, prep: plus(nextStart,-15), start: nextStart, end: plus(nextStart,5) };
  console.log(`\n将把 ${NAME}（${cur.me.cls}）排到第 ${nextNo} 位：备考 ${slot.prep} / 开考 ${slot.start} / 结束 ${slot.end}`);
  if(!GO){ console.log('[DRY-RUN] 未写入。加 --go 执行。'); process.exit(0); }

  const verify = `(async()=>{
    for(let i=0;i<60;i++){ if(!Sync._busy) break; await new Promise(r=>setTimeout(r,300)); }
    const j = await Auth.call('pull',{ since:'' });
    const shared = (j&&j.shared)||{};
    const arr = shared.exam_draws||(shared.data&&shared.data.exam_draws)||[];
    const hit = (Array.isArray(arr)?arr:[]).find(x=>x&&x.id==='${DRAW_ID}'&&!x._d);
    if(!hit) return {found:false};
    return { found:true, nOrder:(hit.order||[]).length, nTimes:Object.keys(hit.times||{}).length,
             lastIsMe: (hit.order||[]).slice(-1)[0]==='${cur.me.id}',
             slot: (hit.times||{})['${cur.me.id}']||null };
  })()`;

  let done=false;
  for(let round=1; round<=6 && !done; round++){
    await c.eval(`(async()=>{
      const d = Store.list('exam_draws').filter(x=>!x._d && x.id==='${DRAW_ID}')[0];
      const order = Draw.list(d).slice();
      if(order.indexOf('${cur.me.id}')<0) order.push('${cur.me.id}');
      const times = Object.assign({}, d.times||{});
      times['${cur.me.id}'] = ${JSON.stringify(slot)};
      Store.upsert('exam_draws', Object.assign({}, d, { order, times, _u:Date.now() }));
      Store.markDirty && Store.markDirty('exam_draws');
      for(let i=0;i<60;i++){ if(!Sync._busy) break; await new Promise(r=>setTimeout(r,300)); }
      try{ await Sync.push(); }catch(e){}
      return 1;
    })()`);
    await sleep(6000);
    const v = await c.eval(verify);
    console.log(`  第 ${round} 轮 → ${v.found?`服务端 ${v.nOrder} 人 / ${v.nTimes} 条时间 · 末位是本人 ${v.lastIsMe} · 她的时段 ${JSON.stringify(v.slot)}`:'没看到'}`);
    if (v.found && v.nOrder===nextNo && v.nTimes>=nextNo && v.lastIsMe) done=true;
  }
  if(!done) throw new Error('6 轮都没落地，停手别硬推');
  console.log('\n✅ 已上云并回读确认');
}finally{try{chrome&&chrome.kill()}catch{}}
