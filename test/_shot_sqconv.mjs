import { spawn } from 'node:child_process';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
for (const k of ['HTTP_PROXY','HTTPS_PROXY','http_proxy','https_proxy','ALL_PROXY','all_proxy']) delete process.env[k];
process.env.NO_PROXY='*';
const CHROME='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PORT='5281', BASE='http://127.0.0.1:'+PORT;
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
let srv,chrome;
try{
  srv=spawn('node',['test/dev-server.mjs',PORT],{stdio:'ignore'});
  await waitFor(async()=>{const r=await jf(BASE+'/');return r.ok},40);
  const profile=await mkdtemp(path.join(tmpdir(),'sc-'));
  chrome=spawn(CHROME,['--headless=new','--no-sandbox','--disable-gpu','--disable-dev-shm-usage','--remote-debugging-port=5521',`--user-data-dir=${profile}`,'--no-first-run','--no-proxy-server','about:blank'],{stdio:'ignore'});
  const t=await waitFor(async()=>{const l=await(await jf('http://127.0.0.1:5521/json/list')).json();return l.find(x=>x.type==='page'&&x.webSocketDebuggerUrl)});
  const c=await Cdp.conn(t.webSocketDebuggerUrl);
  await c.send('Runtime.enable');await c.send('Page.enable');
  await c.send('Emulation.setDeviceMetricsOverride',{width:1240,height:1400,deviceScaleFactor:2,mobile:false});
  const ld=c.once('Page.loadEventFired');
  await c.send('Page.navigate',{url:BASE+'/?nosw=1'});await ld;await sleep(2300);

  const box = await c.eval(`(async()=>{
    if(!Auth.mode) await Auth.probe();
    document.getElementById('gUser').value='看板测试教务';
    document.getElementById('gPass').value='boardpass123';
    await Auth.submit();
    await new Promise(r=>setTimeout(r,1800));
    Auth.canEdit = () => true;
    const cls = Store.upsert('classes',{id:'tclsShot', name:'考前05班'});
    const data = [
      ['邢耘戈', 32], ['刘艺霖', 24], ['王婧琪', 18], ['田千美子', 12],
      ['许适尧', 9], ['包君豪', -4], ['孟婷', 0], ['李苏嬿', 0]
    ];
    data.forEach(([nm, p], i) => {
      const s = Store.upsert('students',{id:'tshot'+i, name:nm, classId:cls.id, ord:i+1});
      if (p) Store.upsert('stu_quant',{id:'sst'+i, studentId:s.id, label:'课堂积极', delta:p, date:Util.today()});
    });
    /* 造两笔已有的班分流水，让「本周已折算」有真实感 */
    Store.upsert('quant_log',{id:'qs1', clsId:cls.id, date:Util.today(), label:'全勤（无请假 / 迟到 / 早退 / 旷课，班级）', delta:30});
    Store.upsert('quant_log',{id:'qs2', clsId:cls.id, date:Util.today(), label:'教室卫生与安全排查 优秀', delta:20});
    Store.set('_qCls', cls.id);
    App.go('quant');
    await new Promise(r=>setTimeout(r,400));
    Quant.render();
    await new Promise(r=>setTimeout(r,500));
    const el = document.getElementById('qConvBody');
    const card = el ? el.closest('.card') : null;
    if (card) card.scrollIntoView({block:'center'});
    await new Promise(r=>setTimeout(r,400));
    const r = card ? card.getBoundingClientRect() : {x:0,y:0,width:0,height:0};
    return { x:r.x, y:r.y, w:r.width, h:r.height,
             head: el ? el.textContent.replace(/\\s+/g,' ').trim().slice(0,160) : '(空)' };
  })()`);
  console.log('区域', JSON.stringify({x:box.x,y:box.y,w:box.w,h:box.h}));
  console.log('卡面', box.head);
  if (box.w > 10){
    const shot = await c.send('Page.captureScreenshot',{format:'png',captureBeyondViewport:true,
      clip:{x:Math.max(0,box.x-14),y:Math.max(0,box.y-14),width:box.w+28,height:box.h+28,scale:2}});
    const fs = await import('node:fs');
    const out = process.env.HOME + '/Desktop/砺蕴教务系统/个人分折算-量化页.png';
    fs.writeFileSync(out, Buffer.from(shot.data,'base64'));
    console.log('已存', out);
  }
}finally{try{chrome&&chrome.kill()}catch{} try{srv&&srv.kill()}catch{}}
