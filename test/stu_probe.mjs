/**
 * 只读：按姓名查学员档案（生产）——确认 id / 班级 / 账号关联 / 现有标记
 *   node test/stu_probe.mjs 侯雅茹 林紫莹 郭金涵
 */
import { spawn } from 'node:child_process';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
for (const k of ['HTTP_PROXY','HTTPS_PROXY','http_proxy','https_proxy','ALL_PROXY','all_proxy']) delete process.env[k];
process.env.NO_PROXY='*';
const BASE='https://liyun2026.top';
const CHROME='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const NAMES=process.argv.slice(2);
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
  const profile=await mkdtemp(path.join(tmpdir(),'sp-'));
  chrome=spawn(CHROME,['--headless=new','--no-sandbox','--disable-gpu','--disable-dev-shm-usage','--remote-debugging-port=5603',`--user-data-dir=${profile}`,'--no-first-run','--no-proxy-server','about:blank'],{stdio:'ignore'});
  const t=await waitFor(async()=>{const l=await(await jf('http://127.0.0.1:5603/json/list')).json();return l.find(x=>x.type==='page'&&x.webSocketDebuggerUrl)});
  const c=await Cdp.conn(t.webSocketDebuggerUrl);
  await c.send('Runtime.enable');await c.send('Page.enable');
  const ld=c.once('Page.loadEventFired');
  await c.send('Page.navigate',{url:BASE+'/?nosw=1'});await ld;await sleep(2800);
  await c.eval(`(async()=>{if(!Auth.mode)await Auth.probe();document.getElementById('gUser').value='谢一鸣';document.getElementById('gPass').value='xym200627';await Auth.submit();await new Promise(r=>setTimeout(r,5000))})()`);

  const r=await c.eval(`(async()=>{
    const k=await Auth.call('pull',{since:''},0,{timeout:60000});
    const S=k.shared||{};
    const us=await Auth.call('users',{op:'list'}).catch(()=>null);
    const users=(us&&us.users)||[];
    const want=${JSON.stringify(NAMES)};
    const cls={}; (S.classes||[]).forEach(c=>cls[c.id]=c.name);
    return want.map(n=>{
      const s=(S.students||[]).find(x=>x&&x.name===n);
      if(!s) return {name:n, err:'名册里没有'};
      const u=users.find(x=>x&&x.studentId===s.id);
      const att=(S.att||[]).length; /* 占位，下面按 key 数另算 */
      return { name:n, id:s.id, classId:s.classId, cls:cls[s.classId]||'',
               no:s.no, fields:Object.keys(s),
               offRoll:s.offRoll, sysProtected:s.sysProtected, _d:s._d, _u:s._u,
               acct:u?{id:u.id,user:u.user,name:u.name,active:u.active,role:u.role}:null };
    });
  })()`);
  console.log(JSON.stringify(r,null,1));
}finally{try{chrome&&chrome.kill()}catch{}}
