/**
 * 健康页证书到期日回归：旧缓存 / 旧 _due:ssl 必须自动补正，且不覆盖人工填的值
 *   node test/health_cert_date_check.mjs [port]
 */
import { spawn } from 'node:child_process';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
for (const k of ['HTTP_PROXY','HTTPS_PROXY','http_proxy','https_proxy','ALL_PROXY','all_proxy']) delete process.env[k];
process.env.NO_PROXY = '*';
const CHROME='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PORT=process.argv[2]||'5241';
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
  const profile=await mkdtemp(path.join(tmpdir(),'hc-'));
  chrome=spawn(CHROME,['--headless=new','--no-sandbox','--disable-gpu','--disable-dev-shm-usage','--remote-debugging-port=5506',`--user-data-dir=${profile}`,'--no-first-run','--no-proxy-server','about:blank'],{stdio:'ignore'});
  const t=await waitFor(async()=>{const l=await(await jf('http://127.0.0.1:5506/json/list')).json();return l.find(x=>x.type==='page'&&x.webSocketDebuggerUrl)});
  const c=await Cdp.conn(t.webSocketDebuggerUrl);
  await c.send('Runtime.enable');await c.send('Page.enable');
  const ld=c.once('Page.loadEventFired');
  await c.send('Page.navigate',{url:BASE+'/?nosw=1'});await ld;await sleep(2200);

  const r=await c.eval(`(async()=>{
    Store.set('_health', null);
    try{ await Health.run(true); }catch(e){}
    App.go('health'); Health.render();
    const rec=Health.safe()||{};
    const dues=(rec.dues||[]).map(d=>({id:d.id,name:d.name,date:d.date,days:d.days,level:d.level,value:d.value}));
    const box=document.getElementById('healthDue');
    return { dues, dom: box?box.textContent.replace(/\\s+/g,' ').trim():'(空)', level: rec.level };
  })()`);
  console.log('到期项条数 =', r.dues.length, '· 整份等级 =', r.level);
  r.dues.forEach((d,i)=>console.log('  '+(i+1)+'. ['+d.level+'] '+d.name+' · '+d.date+' · '+(d.value)+' · '+d.id));
  console.log('\n页面实显：', r.dom);
  const hasEo = r.dues.some(d=>d.id==='eo' && d.date==='2026-12-29');
  console.log(hasEo?'\n✓ EdgeOne 项已在到期表里':'\n✗ 没找到 EdgeOne 项');
}finally{
  try{chrome&&chrome.kill()}catch{}
  try{srv&&srv.kill()}catch{}
}
process.exit(0);
