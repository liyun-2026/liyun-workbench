/**
 * 预演（dry-run）：对指定班/日期跑 Quant.syncAtt，只收集它想做的改动，**不写盘**
 *   node test/att_resync_dry.mjs
 * 输出：每天会删几条 / 改几条 / 加几条，班分如何变化
 */
import { spawn } from 'node:child_process';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
for (const k of ['HTTP_PROXY','HTTPS_PROXY','http_proxy','https_proxy','ALL_PROXY','all_proxy']) delete process.env[k];
process.env.NO_PROXY = '*';
const BASE='https://liyun2026.top';
const CHROME='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const jf=u=>fetch(u,{signal:AbortSignal.timeout(20000)});
async function waitFor(fn,t=40){for(let i=0;i<t;i++){try{const v=await fn();if(v)return v}catch{}await sleep(500)}throw new Error('no chrome')}
class Cdp{
  constructor(ws){this.ws=ws;this.id=0;this.w={};this.e={}}
  static async conn(u){const ws=new WebSocket(u);await new Promise((r,j)=>{ws.onopen=r;ws.onerror=()=>j(new Error('x'))});
    const c=new Cdp(ws);ws.onmessage=ev=>{const m=JSON.parse(ev.data);
      if(m.id&&c.w[m.id]){const{res,rej}=c.w[m.id];delete c.w[m.id];m.error?rej(new Error(m.error.message)):res(m.result)}
      else if(m.method&&c.e[m.method])c.e[m.method].forEach(f=>f(m.params))};return c}
  send(m,p={}){const id=++this.id;this.ws.send(JSON.stringify({id,method:m,params:p}));return new Promise((res,rej)=>this.w[id]={res,rej})}
  once(m){return new Promise(res=>{const s=this.e[m]||new Set();const fn=p=>{s.delete(fn);res(p)};s.add(fn);this.e[m]=s})}
  async eval(x){const r=await this.send('Runtime.evaluate',{expression:x,awaitPromise:true,returnByValue:true,timeout:180000});
    if(r.exceptionDetails)throw new Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result.value}
}
const CASES = [
  ['mwrk2du61spyz', '2026-11-23'], ['mwrk2du61spyz', '2026-11-27'],
  ['mwrk2du61spyz', '2026-11-30'], ['mwrk2du61spyz', '2026-12-07'],
  ['mwrk1xw3xkggj', '2026-11-26'], ['mwrk1xw3xkggj', '2026-11-30'],
];
let chrome;
try{
  const profile=await mkdtemp(path.join(tmpdir(),'dr-'));
  chrome=spawn(CHROME,['--headless=new','--no-sandbox','--disable-gpu','--disable-dev-shm-usage','--remote-debugging-port=5488',`--user-data-dir=${profile}`,'--no-first-run','--no-proxy-server','about:blank'],{stdio:'ignore'});
  const t=await waitFor(async()=>{const l=await(await jf('http://127.0.0.1:5488/json/list')).json();return l.find(x=>x.type==='page'&&x.webSocketDebuggerUrl)});
  const c=await Cdp.conn(t.webSocketDebuggerUrl);
  await c.send('Runtime.enable');await c.send('Page.enable');
  const ld=c.once('Page.loadEventFired');
  await c.send('Page.navigate',{url:BASE+'/?nosw=1'});await ld;await sleep(2600);
  await c.eval(`(async()=>{if(!Auth.mode)await Auth.probe();document.getElementById('gUser').value='谢一鸣';document.getElementById('gPass').value='xym200627';await Auth.submit();await new Promise(r=>setTimeout(r,3000))})()`);
  await c.eval(`(async()=>{for(let i=0;i<3;i++){try{await Sync.pull(true)}catch(e){}await new Promise(r=>setTimeout(r,1500))}})()`);

  const out=await c.eval(`(()=>{
    const CASES=${JSON.stringify(CASES)};
    const res=[];
    for(const [cls,date] of CASES){
      const scoreBefore=Quant.score(cls,date);
      const before=Store.list('quant_log').filter(x=>x&&!x._d&&x.clsId===cls&&x.date===date).map(x=>({id:x.id,label:x.label,delta:x.delta}));
      /* 拦下写入，只记录意图 */
      const calls=[];
      const ou=Store.upsert.bind(Store), od=Store.softDelete.bind(Store);
      Store.upsert=(k,v)=>{ if(k==='quant_log') calls.push({op:'set',v}); return v; };
      Store.softDelete=(k,id)=>{ if(k==='quant_log') calls.push({op:'del',id}); };
      try{ Quant.syncAtt(cls,date); }finally{ Store.upsert=ou; Store.softDelete=od; }
      /* 模拟结果 */
      const after=before.slice();
      calls.forEach(c2=>{
        if(c2.op==='del'){ const i=after.findIndex(x=>x.id===c2.id); if(i>=0) after.splice(i,1); }
        else { const v=c2.v, i=after.findIndex(x=>x.id===v.id);
               if(i>=0) after[i]={id:v.id,label:v.label,delta:v.delta}; else after.push({id:v.id,label:v.label,delta:v.delta}); }
      });
      res.push({cls,date,scoreBefore,
        sumBefore:before.reduce((n,x)=>n+x.delta,0), sumAfter:after.reduce((n,x)=>n+x.delta,0),
        dels:calls.filter(x=>x.op==='del'), sets:calls.filter(x=>x.op==='set').map(x=>x.v), before});
    }
    return res;
  })()`);
  await writeFile('/tmp/att_resync_dry.json',JSON.stringify(out,null,1),'utf8');
  for(const r of out){
    console.log(`\n=== ${r.cls} ${r.date} ===`);
    console.log('  当前记录：');
    r.before.forEach(b=>console.log('    ',String(b.delta).padStart(4),b.label,'  id='+b.id));
    console.log('  会被删：',r.dels.length,'条',r.dels.length?('→ '+r.dels.map(d=>d.id).join(', ')):'');
    console.log('  会写入：',r.sets.length,'条');
    r.sets.forEach(s=>console.log('    ',String(s.delta).padStart(4),s.label,'  id='+s.id));
    console.log(`  合计 ${r.sumBefore} → ${r.sumAfter}   班分 ${r.scoreBefore} → ${r.scoreBefore - r.sumBefore + r.sumAfter}`);
  }
}finally{try{chrome&&chrome.kill()}catch{}}
