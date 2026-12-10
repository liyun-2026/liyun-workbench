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
  await c.send('Emulation.setDeviceMetricsOverride',{width:1240,height:1600,deviceScaleFactor:2,mobile:false});
  const ld=c.once('Page.loadEventFired');
  await c.send('Page.navigate',{url:BASE+'/?nosw=1'});await ld;await sleep(2300);

  await c.eval(`(async()=>{
    if(!Auth.mode) await Auth.probe();
    document.getElementById('gUser').value='看板测试教务';
    document.getElementById('gPass').value='boardpass123';
    await Auth.submit();
    await new Promise(r=>setTimeout(r,1800));
    Auth.canEdit = () => true;
    const cls = Store.upsert('classes',{id:'tclsShot', name:'考前05班'});
    const s = Store.upsert('students',{id:'tshotX', name:'邢耘戈', classId:cls.id, ord:1});
    [['课堂积极',2],['课堂积极',2],['表现进步',2],['背诵过关',1],['课堂违纪',-2],
     ['表现进步',2],['课堂积极',2],['背诵过关',1],['课堂积极',2],['表现进步',2]].forEach(([l,d],i)=>
      Store.upsert('stu_quant',{id:'sstx'+i, studentId:s.id, label:l, delta:d, date:Util.today()}));
    Store.set('_pfCls', cls.id); Store.set('_pfStu', s.id); Store.set('_qCls', cls.id);
    /* 量化页那笔额度：先造两笔兑换，让「还剩几次」有真实感 */
    Store.upsert('quant_log',{id:'qz1', clsId:cls.id, studentId:s.id, date:Util.today(),
      label:'个人分兑换 · 邢耘戈 用 10 分', delta:12, _src:'sq', _week:Quant.weekRange().from, _use:10});
    App.go('profile');
    await new Promise(r=>setTimeout(r,700));
  })()`);

  const grab = async (sel, label) => {
    const box = await c.eval(`(()=>{
      const el=document.querySelector(${JSON.stringify(sel)});
      if(!el) return null;
      const r=el.getBoundingClientRect();
      return {x:r.x+window.scrollX, y:r.y+window.scrollY, w:r.width, h:r.height};
    })()`);
    if (!box || box.w < 10) { console.log('取不到', label); return; }
    const full = await c.send('Page.captureScreenshot',{format:'png',captureBeyondViewport:true});
    const fs = await import('node:fs');
    fs.writeFileSync('/tmp/sqplan/' + label + '-full.png', Buffer.from(full.data,'base64'));
    fs.writeFileSync('/tmp/sqplan/' + label + '-rect.json', JSON.stringify(box),'utf8');
    console.log('整页已存', label, '矩形', JSON.stringify(box));
  };

  /* 学员档案里那张「个人加扣分」卡（现在含兑换面板） */
  const cardSel = await c.eval(`(()=>{
    const box = document.querySelector('#pfBody .pq-top');
    const card = box ? box.closest('.card') : null;
    if (card) card.classList.add('shot-target');
    return card ? '.shot-target' : '';
  })()`);
  if (cardSel) await grab(cardSel, 'A-学员档案');
  else console.log('档案卡片没找到');

  /* 量化页额度卡 */
  const qSel = await c.eval(`(async()=>{
    App.go('quant'); Quant.render(); SqConv.render();
    await new Promise(r=>setTimeout(r,500));
    const el=document.getElementById('qConvBody');
    const card = el ? el.closest('.card') : null;
    document.querySelectorAll('.shot-target').forEach(x=>x.classList.remove('shot-target'));
    if (card){ card.classList.add('shot-target'); return '.shot-target'; }
    return '';
  })()`);
  if (qSel) await grab(qSel, 'B-量化页');
  else console.log('量化页卡片没找到');
}finally{try{chrome&&chrome.kill()}catch{} try{srv&&srv.kill()}catch{}}
