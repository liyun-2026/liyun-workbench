/**
 * 二模两班平均分（只读，生产）
 *   node test/exam2_avg_prod.mjs
 * 口径：总分 = EXAM.totalOf（三科合成优先，旧数据退回 score）；只统计有成绩的记录（缺考不计入分母，另列）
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
let chrome;
try{
  const profile=await mkdtemp(path.join(tmpdir(),'av-'));
  chrome=spawn(CHROME,['--headless=new','--no-sandbox','--disable-gpu','--disable-dev-shm-usage','--remote-debugging-port=5597',`--user-data-dir=${profile}`,'--no-first-run','--no-proxy-server','about:blank'],{stdio:'ignore'});
  const t=await waitFor(async()=>{const l=await(await jf('http://127.0.0.1:5597/json/list')).json();return l.find(x=>x.type==='page'&&x.webSocketDebuggerUrl)});
  const c=await Cdp.conn(t.webSocketDebuggerUrl);
  await c.send('Runtime.enable');await c.send('Page.enable');
  const ld=c.once('Page.loadEventFired');
  await c.send('Page.navigate',{url:BASE+'/?nosw=1'});await ld;await sleep(2800);
  await c.eval(`(async()=>{if(!Auth.mode)await Auth.probe();document.getElementById('gUser').value='谢一鸣';document.getElementById('gPass').value='xiap200627'.replace('xiap','xym');await Auth.submit();await new Promise(r=>setTimeout(r,4500))})()`);

  const r = await c.eval(`(async()=>{
    for(let i=0;i<2;i++){ try{ await Sync.pull(true);}catch(e){} await new Promise(r=>setTimeout(r,1200)); }
    const smap={}; Store.list('students').filter(s=>!s._d).forEach(s=>smap[s.id]=s);
    const sheets = Store.list('exam_sheets').filter(s=>!s._d && s.date==='2026-12-05');
    const out = sheets.map(sh=>{
      const recs = Store.list('exam_scores').filter(x=>x && !x._d && x.sheetId===sh.id);
      const rows = recs.map(x=>{
        const t = EXAM.totalOf(x);
        return { id:x.studentId, name:(smap[x.studentId]||{}).name || '(查无)',
                 read:x.scoreRead, news:x.scoreNews, talk:x.scoreTalk, total:t };
      }).filter(x=>x.total!==undefined && x.total!==null && !isNaN(Number(x.total)))
        .map(x=>({...x, total:Number(x.total)}));
      const avg = a => a.length ? Math.round(a.reduce((s,v)=>s+v,0)/a.length*10)/10 : null;
      const totals = rows.map(x=>x.total).sort((a,b)=>a-b);
      const nums = k => rows.map(x=>Number(x[k])).filter(v=>!isNaN(v));
      return {
        cls: Util.clsName(sh.clsId), sheet: sh.id, name: sh.name, max: sh.max,
        n: rows.length, rosterN: Store.list('students').filter(s=>!s._d && s.classId===sh.clsId && s.name!=='巡检学员').length,
        avg: avg(totals), maxS: totals[totals.length-1], minS: totals[0],
        mid: totals.length ? (totals.length%2 ? totals[(totals.length-1)/2] : Math.round((totals[totals.length/2-1]+totals[totals.length/2])/2*10)/10) : null,
        aRead: avg(nums('read')), aNews: avg(nums('news')), aTalk: avg(nums('talk')),
        hasSubjects: nums('read').length,
        noScore: Store.list('students').filter(s=>!s._d && s.classId===sh.clsId && s.name!=='巡检学员')
          .filter(s=>!rows.some(x=>x.id===s.id)).map(s=>s.name),
        top: [...rows].sort((a,b)=>b.total-a.total).slice(0,3).map(x=>x.name+' '+x.total),
        low: [...rows].sort((a,b)=>a.total-b.total).slice(0,3).map(x=>x.name+' '+x.total),
      };
    });
    return out;
  })()`);

  for (const x of r){
    console.log(`\n【${x.cls}】${x.name}（场次 ${x.sheet}，满分 ${x.max||'未标'}）`);
    console.log(`  参考人数 ${x.n} / 在册 ${x.rosterN}`);
    console.log(`  平均总分 ${x.avg}   最高 ${x.maxS}   最低 ${x.minS}   中位 ${x.mid}`);
    if (x.hasSubjects) console.log(`  单科平均：朗读 ${x.aRead} · 播报 ${x.aNews} · 评述 ${x.aTalk}`);
    if (x.noScore.length) console.log(`  没成绩：${x.noScore.join('、')}`);
    console.log(`  前三：${x.top.join(' / ')}`);
    console.log(`  后三：${x.low.join(' / ')}`);
  }
  if (r.length===2){
    const all = r.map(x=>x.avg).filter(v=>v!=null);
    console.log(`\n两班合计平均：${Math.round(all.reduce((a,b)=>a+b,0)/all.length*10)/10}（两班各自平均的算术平均）`);
    console.log(`按人头加权平均：${Math.round(r.reduce((s,x)=>s+x.avg*x.n,0)/r.reduce((s,x)=>s+x.n,0)*10)/10}`);
  }
}finally{try{chrome&&chrome.kill()}catch{}}
