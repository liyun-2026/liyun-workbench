/**
 * 三模抽签：Excel 名单 × 生产名册 对账（只读，不写任何数据）
 *   node test/draw3_diff.mjs
 * 表：/Users/xielihui/Desktop/三模考试抽签顺序表.xlsx
 *   标题：博艺2027届考前集训 第三次模拟考试抽签顺序表（2026年12月12日 周六 8:40开考）
 *   序号 | 班级 | 学生姓名 | 备考时间 | 开考时间 | 考试结束时间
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
/* Excel 原样：序号, 班级, 姓名, 备考, 开考, 结束 */
const SHEET = `1|06班|邓景月|08:25|08:40|08:45
2|06班|林玉婷|08:30|08:45|08:50
3|06班|高薪杰|08:35|08:50|08:55
4|06班|段宇|08:40|08:55|09:00
5|06班|张美琳|08:45|09:00|09:05
6|06班|贾元基|08:50|09:05|09:10
7|06班|孟珍辛|08:55|09:10|09:15
8|06班|李潮洋|09:00|09:15|09:20
9|06班|张梦涵|09:05|09:20|09:25
10|06班|赵丽惠|09:10|09:25|09:30
11|06班|张晗依|09:15|09:30|09:35
12|06班|李盈盈|09:20|09:35|09:40
13|06班|徐显铮|09:25|09:40|09:45
14|06班|王露锦|09:30|09:45|09:50
15|06班|贾明武|09:35|09:50|09:55
16|06班|黄紫佳|09:40|09:55|10:00
17|06班|曹钧盈|09:45|10:00|10:05
18|06班|张美杭|09:50|10:05|10:10
19|05班|包君豪|09:55|10:10|10:15
20|05班|廖靖萍|10:00|10:15|10:20
21|05班|韩金孜|10:05|10:20|10:25
22|05班|孟婷|10:10|10:25|10:30
23|05班|李帅元|10:15|10:30|10:35
24|05班|臧凌歆|10:20|10:35|10:40
25|05班|刘艺霖|10:25|10:40|10:45
26|05班|王婧琪|10:30|10:45|10:50
27|05班|王一涵|10:35|10:50|10:55
28|05班|石娅楠|10:40|10:55|11:00
29|05班|唐川淇|10:45|11:00|11:05
30|05班|许适尧|10:50|11:05|11:10
31|05班|张隽豪|10:55|11:10|11:15
32|05班|田千美子|11:00|11:15|11:20
33|05班|李苏嬿|11:05|11:20|11:25
34|05班|邢耘戈|11:10|11:25|11:30
35|05班|刘恒搏|11:15|11:30|11:35`;

const rows = SHEET.split('\n').map(l=>{const [no,cls,name,prep,start,end]=l.split('|');
  return {no:+no, cls, name, prep, start, end};});

let chrome;
try{
  const profile=await mkdtemp(path.join(tmpdir(),'d3-'));
  chrome=spawn(CHROME,['--headless=new','--no-sandbox','--disable-gpu','--disable-dev-shm-usage','--remote-debugging-port=5583',`--user-data-dir=${profile}`,'--no-first-run','--no-proxy-server','about:blank'],{stdio:'ignore'});
  const t=await waitFor(async()=>{const l=await(await jf('http://127.0.0.1:5583/json/list')).json();return l.find(x=>x.type==='page'&&x.webSocketDebuggerUrl)});
  const c=await Cdp.conn(t.webSocketDebuggerUrl);
  await c.send('Runtime.enable');await c.send('Page.enable');
  const ld=c.once('Page.loadEventFired');
  await c.send('Page.navigate',{url:BASE+'/?nosw=1'});await ld;await sleep(2800);
  await c.eval(`(async()=>{if(!Auth.mode)await Auth.probe();document.getElementById('gUser').value='谢一鸣';document.getElementById('gPass').value='xym200627';await Auth.submit();await new Promise(r=>setTimeout(r,4500))})()`);
  const r = await c.eval(`(async()=>{
    for(let i=0;i<2;i++){ try{ await Sync.pull(true);}catch(e){} await new Promise(r=>setTimeout(r,1200)); }
    const ss = Store.list('students', Util.byName).filter(s=>!s._d);
    return { roster: ss.map(s=>({id:s.id, name:s.name, cls:Util.clsName(s.classId), no:s.no||''})),
             draw: Store.list('exam_draws').filter(x=>!x._d).map(d=>({id:d.id,name:d.name,date:d.date})) };
  })()`);
  const norm = s => String(s||'').replace(/[\s\u3000\u200b\ufeff]/g,'');
  const rm = new Map(); r.roster.forEach(s=>rm.set(norm(s.name), s));

  console.log('系统名册：', r.roster.length, '人（06班', r.roster.filter(x=>x.cls==='考前06班').length,
              '· 05班', r.roster.filter(x=>x.cls==='考前05班').length, '）');
  console.log('已有抽签记录：', r.draw.map(d=>`${d.id}(${d.date||'无日期'})`).join(' , ') || '无');
  console.log('\n=== 表里 35 人 × 系统 ===');
  const miss=[];
  rows.forEach(x=>{
    const s=rm.get(norm(x.name));
    if(!s){ miss.push(x); console.log(`  ✗ ${String(x.no).padStart(2)} ${x.cls} ${x.name}  —— 系统里找不到`); }
    else if (s.cls !== '考前'+x.cls) console.log(`  ⚠ ${String(x.no).padStart(2)} ${x.cls} ${x.name}  —— 系统里在「${s.cls}」`);
  });
  console.log(`  命中 ${rows.length-miss.length}/${rows.length}`);

  const inList = new Set(rows.map(x=>norm(x.name)));
  console.log('\n=== 系统里有、这张表里没有 ===');
  r.roster.filter(s=>!inList.has(norm(s.name)))
    .forEach(s=>console.log(`  · ${s.cls} ${s.name}（学号 ${s.no||'-'}）`));

  /* 二模名单里有、这次没有的人（看看谁掉了） */
  const d2 = r.draw.find(d=>d.id==='edraw20261205');
  if (d2){
    const full = await c.eval(`(()=>{const d=Store.list('exam_draws').find(x=>x.id==='edraw20261205');
      if(!d) return null; const smap={}; Store.list('students').forEach(s=>smap[s.id]=s);
      return Draw.list(d).map(id=>smap[id]?smap[id].name:'(未知)');})()`);
    if (full){
      const gone = full.filter(n=>!inList.has(norm(n)));
      console.log('\n=== 二模在名单里、三模不在 ===');
      gone.forEach(n=>{ const s=[...rm.values()].find(x=>norm(x.name)===norm(n));
        console.log(`  · ${n}${s?'（'+s.cls+'）':''}`); });
    }
  }
}finally{try{chrome&&chrome.kill()}catch{}}
