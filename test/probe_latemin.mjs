/**
 * 只看两天考勤记录里的迟到分钟数（lateMin）
 */
import { spawn } from 'node:child_process';
import { mkdtemp } from 'node:fs/promises';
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
  async eval(x){const r=await this.send('Runtime.evaluate',{expression:x,awaitPromise:true,returnByValue:true,timeout:120000});
    if(r.exceptionDetails)throw new Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result.value}
}
let chrome;
try{
  const profile=await mkdtemp(path.join(tmpdir(),'lm-'));
  chrome=spawn(CHROME,['--headless=new','--no-sandbox','--disable-gpu','--disable-dev-shm-usage','--remote-debugging-port=5484',`--user-data-dir=${profile}`,'--no-first-run','--no-proxy-server','about:blank'],{stdio:'ignore'});
  const t=await waitFor(async()=>{const l=await(await jf('http://127.0.0.1:5484/json/list')).json();return l.find(x=>x.type==='page'&&x.webSocketDebuggerUrl)});
  const c=await Cdp.conn(t.webSocketDebuggerUrl);
  await c.send('Runtime.enable');await c.send('Page.enable');
  const ld=c.once('Page.loadEventFired');
  await c.send('Page.navigate',{url:BASE+'/?nosw=1'});await ld;await sleep(2600);
  await c.eval(`(async()=>{if(!Auth.mode)await Auth.probe();document.getElementById('gUser').value='谢一鸣';document.getElementById('gPass').value='xym200627';await Auth.submit();await new Promise(r=>setTimeout(r,3000))})()`);
  await c.eval(`(async()=>{for(let i=0;i<3;i++){try{await Sync.pull(true)}catch(e){}await new Promise(r=>setTimeout(r,1500))}})()`);
  const out=await c.eval(`(()=>{
    const nameOf={};Store.list('students').forEach(s=>{if(s)nameOf[s.id]=s.name});
    const clsOf={};Store.list('students').forEach(s=>{if(s)clsOf[s.id]=s.classId});
    const r=[];
    ['2026-12-07','2026-12-08'].forEach(d=>{
      Store.list('att:'+d).forEach(x=>{
        if(!x||x._d) return;
        if(x.status==='正常') return;
        r.push({date:d,name:nameOf[x.studentId]||x.studentId,cls:(clsOf[x.studentId]==='mwrk2du61spyz'?'05':'06'),
                status:x.status,lateMin:x.lateMin,lateMinType:typeof x.lateMin,pid:x.pid||'',id:x.id});
      });
    });
    return r;
  })()`);
  out.forEach(x=>console.log(x.date,x.cls+'班',x.name,x.status,'lateMin='+JSON.stringify(x.lateMin),'('+x.lateMinType+')','pid='+x.pid));
}finally{try{chrome&&chrome.kill()}catch{}}
