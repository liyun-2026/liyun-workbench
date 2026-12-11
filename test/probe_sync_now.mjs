/**
 * 同步链路体检（只读）
 *   node test/probe_sync_now.mjs
 * 1) 教务会话 pull：版本戳、各类数据条数
 * 2) 学生会话（张婧奕）pull since=''：她实际能拉到的数据里有没有 36 人的三模抽签
 * 3) 学生会话 pull since=当前版本：看返 unchanged 还是新包
 */
import { spawn } from 'node:child_process';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
for (const k of ['HTTP_PROXY','HTTPS_PROXY','http_proxy','https_proxy','ALL_PROXY','all_proxy']) delete process.env[k];
process.env.NO_PROXY='*';
const BASE='https://liyun2026.top';
const CHROME='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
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
async function session(user, pass, port){
  const profile=await mkdtemp(path.join(tmpdir(),'pb-'));
  const ch=spawn(CHROME,['--headless=new','--no-sandbox','--disable-gpu','--disable-dev-shm-usage',`--remote-debugging-port=${port}`,`--user-data-dir=${profile}`,'--no-first-run','--no-proxy-server','about:blank'],{stdio:'ignore'});
  const t=await waitFor(async()=>{const l=await(await jf(`http://127.0.0.1:${port}/json/list`)).json();return l.find(x=>x.type==='page'&&x.webSocketDebuggerUrl)});
  const c=await Cdp.conn(t.webSocketDebuggerUrl);
  await c.send('Runtime.enable');await c.send('Page.enable');
  const ld=c.once('Page.loadEventFired');
  await c.send('Page.navigate',{url:BASE+'/?nosw=1&probe='+Date.now()});await ld;await sleep(2500);
  const lg = await c.eval(`(async()=>{if(!Auth.mode)await Auth.probe();
    document.getElementById('gUser').value=${JSON.stringify(user)};
    document.getElementById('gPass').value=${JSON.stringify(pass)};
    await Auth.submit();await new Promise(r=>setTimeout(r,4500));
    return {mode:Auth.mode,role:Auth.role?Auth.role():'',sid:Auth.studentId?Auth.studentId():''}})()`);
  return {ch, c, lg};
}
let a=null, b=null;
try{
  /* ── ① 教务会话 ── */
  a = await session('谢一鸣','xym200627',5601);
  console.log('教务登录：', a.lg);
  const adm = await a.c.eval(`(async()=>{
    const j1 = await Auth.call('pull',{ since:'' });
    const shared1 = (j1&&j1.shared)||{};
    const keys = Object.keys(shared1);
    const cnt = k => Array.isArray(shared1[k]) ? shared1[k].filter(x=>x&&!x._d).length : (shared1[k]?1:0);
    const d = (shared1.exam_draws||[]).find(x=>x&&x.id==='edraw20261212');
    const ver = j1.ver || j1.version || '';
    const j2 = await Auth.call('pull',{ since:ver });
    return { ver, keys: keys.slice(0,20), nDraws: cnt('exam_draws'),
             drawN: d? (d.order||[]).length : 0, drawTimes: d? Object.keys(d.times||{}).length : 0,
             second: { unchanged: !!j2.unchanged, ver: j2.ver||j2.version||'', sharedKeys: Object.keys(j2.shared||{}).length },
             localVer: Store.get('_syncVer','') };
  })()`);
  console.log('\n① 教务会话 pull：');
  console.log(JSON.stringify(adm, null, 1));

  /* ── ② 学生会话（张婧奕）── */
  b = await session('kq05-20','by307500',5603);
  console.log('\n② 学生登录：', b.lg);
  const stu = await b.c.eval(`(async()=>{
    const j1 = await Auth.call('pull',{ since:'' });
    const shared1 = (j1&&j1.shared)||{};
    const d = (shared1.exam_draws||[]).find(x=>x&&x.id==='edraw20261212');
    const sid = Auth.studentId();
    const mine = d ? Draw.slot(d, sid) : null;
    const ver = j1.ver || j1.version || '';
    let second=null;
    try{ const j2 = await Auth.call('pull',{ since:ver }); second={unchanged:!!j2.unchanged, ver:j2.ver||j2.version||''}; }catch(e){ second={err:e.message}; }
    return { ver, keys:Object.keys(shared1), nDraws:(shared1.exam_draws||[]).length,
             drawN: d?(d.order||[]).length:0, hasMe: d? (d.order||[]).indexOf(sid) : -1,
             mySlot: mine, second,
             localVer: Store.get('_syncVer',''), localDraws: Store.list('exam_draws').filter(x=>!x._d).length };
  })()`);
  console.log(JSON.stringify(stu, null, 1));
}finally{
  try{a&&a.ch.kill()}catch{}
  try{b&&b.ch.kill()}catch{}
}
