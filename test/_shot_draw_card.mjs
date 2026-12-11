/**
 * 只截「考试抽签卡」#stuDrawCard（学生端首页第 3 张卡）
 *   node test/_shot_draw_card.mjs [studentUser] [pass] [outPng]
 * ⚠️ 纯预览：不改 Store、不 push。用 monkeypatch 替换 Draw.mine 造一条假抽签，
 *    只为了让已过期的二模卡重新出现 —— 截完浏览器即关，服务端一个字节都没动。
 */
import { spawn } from 'node:child_process';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
for (const k of ['HTTP_PROXY','HTTPS_PROXY','http_proxy','https_proxy','ALL_PROXY','all_proxy']) delete process.env[k];
process.env.NO_PROXY='*';
const BASE='https://liyun2026.top';
const CHROME='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const USER=process.argv[2]||'kq05-19', PASS=process.argv[3]||'by611017';
const AS_ADMIN = process.env.AS_ADMIN==='1';
const OUT=process.argv[4]||'/Users/xielihui/Desktop/砺蕴教务系统/抽签卡-学生端预览.png';
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const jf=u=>fetch(u,{signal:AbortSignal.timeout(20000)});
async function waitFor(fn,t=60){for(let i=0;i<t;i++){try{const v=await fn();if(v)return v}catch{}await sleep(500)}throw new Error('no chrome')}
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
  const profile=await mkdtemp(path.join(tmpdir(),'dc-'));
  chrome=spawn(CHROME,['--headless=new','--no-sandbox','--disable-gpu','--hide-scrollbars','--remote-debugging-port=5571',`--user-data-dir=${profile}`,'--no-first-run','--no-proxy-server','about:blank'],{stdio:'ignore'});
  const t=await waitFor(async()=>{const l=await(await jf('http://127.0.0.1:5571/json/list')).json();return l.find(x=>x.type==='page'&&x.webSocketDebuggerUrl)});
  const c=await Cdp.conn(t.webSocketDebuggerUrl);
  await c.send('Runtime.enable');await c.send('Page.enable');
  const DSF=2;
  await c.send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:DSF,mobile:true});
  const ld=c.once('Page.loadEventFired');
  await c.send('Page.navigate',{url:BASE+'/?nosw=1&preview=drawcard'});await ld;await sleep(2500);

  const U = AS_ADMIN ? '谢一鸣' : USER, P = AS_ADMIN ? 'xym200627' : PASS;
  const login = await c.eval(`(async()=>{
    if(!Auth.mode) await Auth.probe();
    document.getElementById('gUser').value=${JSON.stringify(U)};
    document.getElementById('gPass').value=${JSON.stringify(P)};
    await Auth.submit();
    await new Promise(r=>setTimeout(r,5000));
    return { mode:Auth.mode, sid:Auth.studentId()||'', role:Auth.role()||'', admin:${AS_ADMIN} };
  })()`);
  console.log('登录结果：', login);
  if (!login.sid && !AS_ADMIN) throw new Error('没登上学生账号，先核对账号密码');

  /* AS=姓名 → 用一个已登录的学生会话冒充看某人的卡（只改内存里的身份函数，不动任何数据） */
  const AS = (process.env.AS||'').trim();
  if (AS){
    const r2 = await c.eval(`(()=>{
      const all = Store.list('students').filter(s=>!s._d);
      const rec = all.find(s=>s.name===${JSON.stringify(AS)});
      if(!rec) return {err:'系统里没有这个人（本地学生数 '+all.length+'）'};
      Stu.rec = () => rec; Stu.sid = () => rec.id; Stu.clsId = () => rec.classId; Auth.name = () => rec.name;
      return { id:rec.id, name:rec.name, cls:Util.clsName(rec.classId), no:rec.no };
    })()`);
    console.log('冒充身份：', r2);
    if (r2.err) throw new Error(r2.err);
  }

  const info = await c.eval(`(async()=>{
    try{ App.go('stuHome'); }catch(e){}
    /* 教务会话没有学生页的导航权限 → 直接把页面点亮，只为了渲染这张卡 */
    const pg=document.getElementById('page-stuHome');
    if(pg){ document.querySelectorAll('.page').forEach(x=>x.classList.remove('on')); pg.classList.add('on'); }
    await new Promise(r=>setTimeout(r,900));
    /* REAL=1 用线上真实抽签记录；否则造一条假数据看版式（假数据只在本页内存里，不进 Store） */
    if (!${process.env.REAL?'true':'false'}) {
      Draw.mine = function(){
        return { d:{ id:'__preview__', name:'考前集训 · 第三次模拟考试', date:'2026-12-12', by:'教务' },
                 slot:{ no:7, prep:'08:35', start:'08:50', end:'08:55' } };
      };
    }
    const hitReal = Draw.mine(Auth.studentId());
    window.__hit = hitReal ? { name:hitReal.d.name, date:hitReal.d.date, id:hitReal.d.id,
                               no:hitReal.slot.no, prep:hitReal.slot.prep, start:hitReal.slot.start, end:hitReal.slot.end } : null;
    StuHome.render();
    await new Promise(r=>setTimeout(r,500));
    const el=document.getElementById('stuDrawCard');
    if(!el) return { err:'没找到 stuDrawCard' };
    const r=el.getBoundingClientRect();
    return { hit:window.__hit, display:el.style.display, w:Math.round(r.width), h:Math.round(r.height),
             x:Math.round(r.left+scrollX), y:Math.round(r.top+scrollY), text:el.textContent.replace(/\\s+/g,' ').trim().slice(0,120) };
  })()`);
  console.log('卡片：', info);
  if (info.err) throw new Error(info.err);

  /* 关掉入场动画与过渡，否则截到的是渐入中的半透明状态 */
  await c.eval(`(()=>{const st=document.createElement('style');st.textContent='*,*::before,*::after{animation:none!important;transition:none!important}';document.head.appendChild(st);return 1})()`);
  await sleep(600);

  /* 诊断：卡片与祖先的 opacity / 页面总高 */
  const diag = await c.eval(`(()=>{
    const el=document.getElementById('stuDrawCard');
    const chain=[]; let n=el;
    while(n && n!==document.documentElement){ const cs=getComputedStyle(n);
      chain.push((n.id||n.className||n.tagName)+' op='+cs.opacity+' tf='+(cs.transform||'-')); n=n.parentElement; }
    return { docH:document.documentElement.scrollHeight, dpr:devicePixelRatio, chain };
  })()`);
  console.log('诊断：', JSON.stringify(diag, null, 1));

  /* 卡片高 461、起点 585 → 视口撑到 1400 让整张卡落进来（页面内部不滚动，靠视口高度解决） */
  await c.send('Emulation.setDeviceMetricsOverride',{width:390,height:1400,deviceScaleFactor:DSF,mobile:true});
  await sleep(500);
  /* 新 profile = 新设备，学生端会弹「这台设备还没登记」整屏遮罩，把颜色压暗也挡住卡片。
     ⚠️ 绝不点「登记这台」——那会真消耗一个口令并在生产里登记这台机器。只把遮罩藏掉。 */
  const hid = await c.eval(`(()=>{
    let n=0;
    document.querySelectorAll('.mask,.modal,.gate,.dk-gate,.sheet,.dialog,.overlay').forEach(e=>{
      const cs=getComputedStyle(e);
      if(cs.position==='fixed'||cs.position==='absolute'||Number(cs.zIndex)>10){ e.style.display='none'; n++; }
    });
    return n;
  })()`);
  console.log('藏掉的遮挡层：', hid);
  await sleep(300);
  const info2 = await c.eval(`(()=>{const r=document.getElementById('stuDrawCard').getBoundingClientRect();
    return {x:Math.round(r.left+scrollX),y:Math.round(r.top+scrollY),w:Math.round(r.width),h:Math.round(r.height)}})()`);
  await sleep(400);
  console.log('滚动后卡片：', info2);
  const shot = await c.send('Page.captureScreenshot',{ format:'png' });
  const raw = path.join(process.env.TMPDIR||'/tmp','_drawcard_full.png');
  await writeFile(raw, Buffer.from(shot.data,'base64'));
  console.log('视口图', raw);
  console.log('CROP', JSON.stringify({x:info2.x*DSF, y:info2.y*DSF, w:info2.w*DSF, h:info2.h*DSF}));
}finally{try{chrome&&chrome.kill()}catch{}}
