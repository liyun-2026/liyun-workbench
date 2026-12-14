/**
 * 只读：看生产里第三周（12-07~12-13）课表记录长什么样 + periods 清单
 *   node test/sched_probe.mjs
 */
import { spawn } from 'node:child_process';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
for (const k of ['HTTP_PROXY','HTTPS_PROXY','http_proxy','https_proxy','ALL_PROXY','all_proxy']) delete process.env[k];
process.env.NO_PROXY='*';
const BASE='https://liyun2026.top';
const CHROME='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const jf=u=>fetch(u,{signal:AbortSignal.timeout(20000)});
async function waitFor(fn,t=60){for(let i=0;i<t;i++){try{const v=await fn();if(v)return v}catch{}await sleep(500)}throw new Error('no chrome')}
class Cdp{
  constructor(ws){this.ws=ws;this.id=0;this.w={};this.e={}}
  static async conn(u){const ws=new WebSocket(u);await new Promise((r,j)=>{ws.onopen=r;ws.onerror=()=>j(new Error('ws'))});
    const c=new Cdp(ws);ws.onmessage=ev=>{const m=JSON.parse(ev.data);
      if(m.id&&c.w[m.id]){const{res,rej}=c.w[m.id];delete c.w[m.id];m.error?rej(new Error(m.error.message)):res(m.result)}
      else if(m.method&&c.e[m.method])c.e[m.method].forEach(f=>f(m.params))};return c}
  send(m,p={}){const id=++this.id;this.ws.send(JSON.stringify({id,method:m,params:p}));return new Promise((res,rej)=>this.w[id]={res,rej})}
  once(m){return new Promise(res=>{const s=this.e[m]||new Set();const fn=p=>{s.delete(fn);res(p)};s.add(fn);this.e[m]=s})}
  async eval(x){const r=await this.send('Runtime.evaluate',{expression:x,awaitPromise:true,returnByValue:true,timeout:240000});
    if(r.exceptionDetails)throw new Error('页面报错：'+(r.exceptionDetails.exception?.description||r.exceptionDetails.text));return r.result.value}
}
let chrome;
try{
  const profile=await mkdtemp(path.join(tmpdir(),'sc-'));
  chrome=spawn(CHROME,['--headless=new','--no-sandbox','--disable-gpu','--disable-dev-shm-usage','--remote-debugging-port=5613',`--user-data-dir=${profile}`,'--no-first-run','--no-proxy-server','about:blank'],{stdio:'ignore'});
  const t=await waitFor(async()=>{const l=await(await jf('http://127.0.0.1:5613/json/list')).json();return l.find(x=>x.type==='page'&&x.webSocketDebuggerUrl)});
  const c=await Cdp.conn(t.webSocketDebuggerUrl);
  await c.send('Runtime.enable');await c.send('Page.enable');
  const ld=c.once('Page.loadEventFired');
  await c.send('Page.navigate',{url:BASE+'/?nosw=1'});await ld;await sleep(2800);
  await c.eval(`(async()=>{if(!Auth.mode)await Auth.probe();document.getElementById('gUser').value='谢一鸣';document.getElementById('gPass').value='xym200627';await Auth.submit();for(let i=0;i<40;i++){await new Promise(r=>setTimeout(r,300));if(Auth.role&&Auth.role()==='super')break;}return 1})()`);

  const r=await c.eval(`(async()=>{
    const k=await Auth.call('pull',{since:''},0,{timeout:60000});
    const S=k.shared||{};
    const all=(S.schedule||[]).filter(x=>x&&!x._d);
    const w3=all.filter(x=>String(x.date||'')>='2026-12-07'&&String(x.date||'')<='2026-12-13');
    const per=(S.periods||[]).filter(x=>x&&!x._d);
    const days={}; w3.forEach(x=>{ const d=x.date; days[d]=(days[d]||0)+1; });
    const sample=w3.slice(0,6).map(x=>x);
    const times=[...new Set(w3.map(x=>x.time||''))].sort();
    const keys=[...new Set(w3.flatMap(x=>Object.keys(x)))];
    return { total:all.length, w3:w3.length, days, per, sample, times, keys,
             rows:w3.map(x=>({date:x.date,pid:x.periodId,title:x.title,cls:x.cls,t:x._tname||'',kind:x.kind})),
             d0614: all.filter(x=>x.date==='2026-12-14').length };
  })()`);
  await writeFile('/tmp/sched_w3.json', JSON.stringify(r,null,1));
  console.log('全部课表', r.total, '| 第三周', r.w3, '| 12-14 已有', r.d0614);
  console.log('每日条数', JSON.stringify(r.days));
  console.log('记录字段', r.keys.join(','));
  console.log('periods:', JSON.stringify(r.per));
  console.log('时间写法', JSON.stringify(r.times));
  console.log('样例', JSON.stringify(r.sample.slice(0,4),null,1));
}finally{try{chrome&&chrome.kill()}catch{}}
