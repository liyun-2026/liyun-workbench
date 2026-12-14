/**
 * 第四周课表验收（只读）：课表页真渲染 + 时间口径 + 与源表逐条对齐
 *   node test/week4_verify.mjs
 */
import { spawn } from 'node:child_process';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
for (const k of ['HTTP_PROXY','HTTPS_PROXY','http_proxy','https_proxy','ALL_PROXY','all_proxy']) delete process.env[k];
process.env.NO_PROXY = '*';
const BASE='https://liyun2026.top';
const CHROME='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const SRC='/Users/xielihui/Desktop/砺蕴教务系统/砺蕴工作台/.sheet-materials/20261214_092049/week4.json';
const J=JSON.parse(await readFile(SRC,'utf8'));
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
const R=[],ok=(n,c,d='')=>{R.push(!!c);console.log((c?'  ✓ ':'  ✗ ')+n+(d?'  → '+d:''))};
let chrome;
try{
  const profile=await mkdtemp(path.join(tmpdir(),'w4v-'));
  chrome=spawn(CHROME,['--headless=new','--no-sandbox','--disable-gpu','--disable-dev-shm-usage','--remote-debugging-port=5617',`--user-data-dir=${profile}`,'--no-first-run','--no-proxy-server','about:blank'],{stdio:'ignore'});
  const t=await waitFor(async()=>{const l=await(await jf('http://127.0.0.1:5617/json/list')).json();return l.find(x=>x.type==='page'&&x.webSocketDebuggerUrl)});
  const c=await Cdp.conn(t.webSocketDebuggerUrl);
  await c.send('Runtime.enable');await c.send('Page.enable');
  const ld=c.once('Page.loadEventFired');
  await c.send('Page.navigate',{url:BASE+'/?nosw=1'});await ld;await sleep(2800);
  await c.eval(`(async()=>{if(!Auth.mode)await Auth.probe();document.getElementById('gUser').value='谢一鸣';document.getElementById('gPass').value='xym200627';await Auth.submit();for(let i=0;i<40;i++){await new Promise(r=>setTimeout(r,300));if(Auth.role&&Auth.role()==='super')break;}return 1})()`);

  const s=await c.eval(`(async()=>{
    const k=await Auth.call('pull',{since:''},0,{timeout:60000});
    const S=k.shared||{};
    const per={}; (S.periods||[]).forEach(p=>per[p.id]=p);
    Store.mergeRemote({ periods:S.periods||[], schedule:S.schedule||[] });
    const dates=['2026-12-14','2026-12-15','2026-12-16','2026-12-17','2026-12-18','2026-12-19','2026-12-20'];
    const rows=(S.schedule||[]).filter(x=>x&&!x._d&&dates.includes(String(x.date)));
    const bad=rows.filter(x=>/\\d{1,2}:\\d{2}/.test(String(x.title)));
    const perTime=rows.filter(x=>x.periodId).map(x=>per[x.periodId]).filter(Boolean);
    const early=perTime.filter(p=>{ const h=+String(p.start).slice(0,2); return h<7; });
    /* 真渲染课表页（12-14） */
    try{ App.go('timetable'); await new Promise(r=>setTimeout(r,1200));
         if (typeof Schedule!=='undefined'&&Schedule.renderBig) { try{ Schedule.renderBig(); }catch(e){} }
         await new Promise(r=>setTimeout(r,800)); }catch(e){}
    const txt=(document.getElementById('page-timetable')||{}).textContent||'';
    return { n:rows.length, all:(S.schedule||[]).filter(x=>!x._d).length,
             badN:bad.length, badSample:bad.slice(0,3).map(x=>x.title),
             early:early.map(p=>p.name+' '+p.start),
             has24: /14:30/.test(txt)&&/17:20/.test(txt),
             has12: /\\b02:30/.test(txt)||/\\b05:20/.test(txt),
             ttSample: txt.replace(/\\s+/g,' ').slice(0,160) };
  })()`);
  console.log('\n本周 ' + s.n + ' 条 / 全库 ' + s.all + ' 条');
  ok('条数 114', s.n===114, String(s.n));
  ok('第三周没被动（334 + 114 = 448）', s.all===448, String(s.all));
  ok('课程名里没有混进时间字符串', s.badN===0, s.badSample.join(' / ')||'干净');
  ok('节次起始时间没有 0x 点（已全 24 小时制）', s.early.length===0, s.early.join('、')||'无');
  ok('课表页真的渲染出 14:30 / 17:20', s.has24===true);
  ok('课表页没有 02:30 / 05:20 这种 12 小时写法', s.has12===false);
  console.log('  课表页文字：' + s.ttSample);
  const pass=R.filter(Boolean).length;
  console.log(`\n${pass}/${R.length} 通过` + (pass===R.length?' ✅':' ❌'));
  if(pass!==R.length) process.exitCode=1;
}finally{try{chrome&&chrome.kill()}catch{}}
