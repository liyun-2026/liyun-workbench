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
let chrome;
try{
  const profile=await mkdtemp(path.join(tmpdir(),'ce-'));
  chrome=spawn(CHROME,['--headless=new','--no-sandbox','--disable-gpu','--disable-dev-shm-usage','--remote-debugging-port=5551',`--user-data-dir=${profile}`,'--no-first-run','--no-proxy-server','about:blank'],{stdio:'ignore'});
  const t=await waitFor(async()=>{const l=await(await jf('http://127.0.0.1:5551/json/list')).json();return l.find(x=>x.type==='page'&&x.webSocketDebuggerUrl)});
  const c=await Cdp.conn(t.webSocketDebuggerUrl);
  await c.send('Runtime.enable');await c.send('Page.enable');
  const ld=c.once('Page.loadEventFired');
  await c.send('Page.navigate',{url:BASE+'/?nosw=1'});await ld;await sleep(2600);
  await c.eval(`(async()=>{if(!Auth.mode)await Auth.probe();document.getElementById('gUser').value='谢一鸣';document.getElementById('gPass').value='xym200627';await Auth.submit();await new Promise(r=>setTimeout(r,4500))})()`);
  const r=await c.eval(`(async()=>{
    for(let i=0;i<2;i++){ try{ await Sync.pull(true);}catch(e){} await new Promise(r=>setTimeout(r,1200)); }
    App.go('quant');
    await new Promise(r=>setTimeout(r,600));
    const cls = Store.list('classes').filter(c=>!c._d);
    const out = { ver:(document.querySelector('meta[name=swver]')||{}).content||Store.get('_syncVer',''), classes:[] };
    for (const k of cls){
      Store.set('_qCls', k.id);
      Quant.render(); SqConv.render();
      const b = document.getElementById('qConvBody');
      const meta = document.getElementById('qConvMeta');
      const st = SqConv.stats(k.id);
      out.classes.push({ name: Util.clsName(k.id), score: Quant.score(k.id),
        text: b ? b.textContent.replace(/\s+/g,' ').trim().slice(0,180) : '(没找到卡片)',
        meta: meta ? meta.textContent.trim() : '',
        times: st.times, given: st.given, leftTimes: st.leftTimes, leftPts: st.leftPts, week: st.week });
    }
    return out;
  })()`);
  console.log('版本戳', r.ver);
  r.classes.forEach(x=>{
    console.log('\n【'+x.name+'】班分 '+x.score+' · 第 '+x.week+' 周 · '+x.times+' 笔 / 已给 '+x.given+' 分 · 还剩 '+x.leftTimes+' 笔 · '+x.leftPts+' 分');
    console.log('  标题右侧：', x.meta || '(空)');
    console.log('  卡面：', x.text);
  });
}finally{try{chrome&&chrome.kill()}catch{}}
