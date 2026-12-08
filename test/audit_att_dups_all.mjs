/**
 * 全库审计：同班同日同一学生有多条 att 量化记录（重复扣分的存量）
 *   node test/audit_att_dups_all.mjs
 */
import { spawn } from 'node:child_process';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
for (const k of ['HTTP_PROXY','HTTPS_PROXY','http_proxy','https_proxy','ALL_PROXY','all_proxy']) delete process.env[k];
process.env.NO_PROXY = '*';
const BASE='https://liyun2026.top';
const CHROME='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const jf=u=>fetch(u,{signal:AbortSignal.timeout(20000)});
async function waitFor(fn,t=40){for(let i=0;i<t;i++){try{const v=await fn();if(v)return v}catch{}await sleep(500)}throw new Error('no chrome')}
class Cdp{
  constructor(ws){this.ws=ws;this.id=0;this.w={};this.e={}}
  static async conn(u){const ws=new WebSocket(u);await new Promise((r,j)=>{ws.onopen=r;ws.onerror=()=>j(new Error('x'))});
    const c=new Cdp(ws);ws.onmessage=ev=>{const m=JSON.parse(ev.data);
      if(m.id&&c.w[m.id]){const{res,rej}=c.w[m.id];delete c.w[m.id];m.error?rej(new Error(m.error.message)):res(m.result)}
      else if(m.method&&c.e[m.method])c.e[m.method].forEach(f=>f(m.params))};return c}
  send(m,p={}){const id=++this.id;this.ws.send(JSON.stringify({id,method:m,params:p}));return new Promise((res,rej)=>this.w[id]={res,rej})}
  once(m){return new Promise(res=>{const s=this.e[m]||new Set();const fn=p=>{s.delete(fn);res(p)};s.add(fn);this.e[m]=s})}
  async eval(x){const r=await this.send('Runtime.evaluate',{expression:x,awaitPromise:true,returnByValue:true,timeout:180000});
    if(r.exceptionDetails)throw new Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result.value}
}
let chrome;
try{
  const profile=await mkdtemp(path.join(tmpdir(),'ad-'));
  chrome=spawn(CHROME,['--headless=new','--no-sandbox','--disable-gpu','--disable-dev-shm-usage','--remote-debugging-port=5486',`--user-data-dir=${profile}`,'--no-first-run','--no-proxy-server','about:blank'],{stdio:'ignore'});
  const t=await waitFor(async()=>{const l=await(await jf('http://127.0.0.1:5486/json/list')).json();return l.find(x=>x.type==='page'&&x.webSocketDebuggerUrl)});
  const c=await Cdp.conn(t.webSocketDebuggerUrl);
  await c.send('Runtime.enable');await c.send('Page.enable');
  const ld=c.once('Page.loadEventFired');
  await c.send('Page.navigate',{url:BASE+'/?nosw=1'});await ld;await sleep(2600);
  await c.eval(`(async()=>{if(!Auth.mode)await Auth.probe();document.getElementById('gUser').value='谢一鸣';document.getElementById('gPass').value='xym200627';await Auth.submit();await new Promise(r=>setTimeout(r,3000))})()`);
  await c.eval(`(async()=>{for(let i=0;i<3;i++){try{await Sync.pull(true)}catch(e){}await new Promise(r=>setTimeout(r,1500))}})()`);
  const out=await c.eval(`(()=>{
    const nameOf={},clsOf={};
    Store.list('students').forEach(s=>{if(s){nameOf[s.id]=s.name;clsOf[s.id]=s.classId}});
    const clsName={};Store.list('classes').forEach(c=>{if(c)clsName[c.id]=c.name});
    /* att 键里存在过的日期 */
    const dates=Object.keys(Store.dump()).filter(k=>k.indexOf('att:')===0).map(k=>k.slice(4)).sort();
    const groups={};
    Store.list('quant_log').forEach(x=>{
      if(!x||x._d||x._src!=='att') return;
      const sid=Quant.attQidOf(x)||String(x.studentId||'');
      if(!sid) return;
      const k=x.clsId+'|'+x.date+'|'+sid;
      (groups[k]=groups[k]||[]).push(x);
    });
    const dups=Object.keys(groups).filter(k=>groups[k].length>1).map(k=>{
      const [cls,date,sid]=k.split('|');
      return {cls,clsName:clsName[cls]||cls,date,name:nameOf[sid]||sid,sid,
              items:groups[k].map(x=>({id:x.id,label:x.label,delta:x.delta,u:x._u||0,canon:x.id===('q'+cls+date+sid)}))};
    });
    /* ② 按「班 + 日期」对总数：量化 att 记录条数 vs 考勤里异常学生数 */
    const attD=dates;
    const perDay={};
    Store.list('quant_log').forEach(x=>{
      if(!x||x._d||x._src!=='att') return;
      const k=x.clsId+'|'+x.date;
      (perDay[k]=perDay[k]||[]).push(x);
    });
    const over=[];
    Object.keys(perDay).forEach(k=>{
      const [cls,date]=k.split('|');
      const recs=perDay[k];
      const bad=new Set(), badInfo=[];
      Store.list('att:'+date).forEach(a=>{
        if(!a||a._d||!a.studentId) return;
        if(!a.status||a.status==='正常') return;
        const c=clsOf[a.studentId];
        if(c!==cls) return;
        if(!bad.has(a.studentId)){ bad.add(a.studentId); badInfo.push(nameOf[a.studentId]+'('+a.status+(a.lateMin?(' '+a.lateMin+'分'):'')+')'); }
      });
      if(recs.length>bad.size) over.push({cls,clsName:clsName[cls]||cls,date,recN:recs.length,badN:bad.size,
        badList:badInfo.join(', '),
        items:recs.map(x=>({id:x.id,label:x.label,delta:x.delta,sid:String(x.studentId||''),
          canon:x.id===('q'+cls+date+String(x.studentId||Quant.attQidOf(x))),
          u:x._u||0}))});
    });
    const attDates=dates.length;
    return {dups, over, attDates, dayCount: attD.length};
  })()`);
  await writeFile('/tmp/att_dups_all.json',JSON.stringify(out,null,1),'utf8');
  console.log('有 att 记录的日期数 =',out.attDates);
  console.log('同班同日同一学生多条 =',out.dups.length,'组');
  console.log('\n=== 按班按日对总数：记录条数 > 异常学生数 的日期 ===');
  console.log('共',out.over.length,'天有问题');
  for(const g of out.over){
    console.log(`\n${g.clsName} ${g.date}  记录 ${g.recN} 条 / 异常学生 ${g.badN} 人  → 多 ${g.recN-g.badN} 条`);
    console.log('   异常：'+g.badList);
    g.items.forEach(i=>console.log('    ',String(i.delta).padStart(4),i.label.padEnd(28),'sid='+(i.sid||'(无)'),'canon='+i.canon,new Date(i.u).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false})));
  }
  for(const g of out.dups){
    console.log(`\n${g.clsName} ${g.date} ${g.name}  ×${g.items.length}`);
    g.items.forEach(i=>console.log('   ',String(i.delta).padStart(4),i.label,'| id='+i.id,'| canon='+i.canon,'| _u='+new Date(i.u).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false})));
  }
}finally{try{chrome&&chrome.kill()}catch{}}
