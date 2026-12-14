/**
 * 只读导出第三周（2026-12-07~12-13）两班量化 → JSON
 *   node test/quant_w3_dump.mjs [out]
 */
import { spawn } from 'node:child_process';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
for (const k of ['HTTP_PROXY','HTTPS_PROXY','http_proxy','https_proxy','ALL_PROXY','all_proxy']) delete process.env[k];
process.env.NO_PROXY='*';
const BASE='https://liyun2026.top';
const CHROME='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const OUT=process.argv[2]||'/tmp/quant_w3.json';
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
let chrome;
try{
  const profile=await mkdtemp(path.join(tmpdir(),'qw3-'));
  chrome=spawn(CHROME,['--headless=new','--no-sandbox','--disable-gpu','--disable-dev-shm-usage','--remote-debugging-port=5619',`--user-data-dir=${profile}`,'--no-first-run','--no-proxy-server','about:blank'],{stdio:'ignore'});
  const t=await waitFor(async()=>{const l=await(await jf('http://127.0.0.1:5619/json/list')).json();return l.find(x=>x.type==='page'&&x.webSocketDebuggerUrl)});
  const c=await Cdp.conn(t.webSocketDebuggerUrl);
  await c.send('Runtime.enable');await c.send('Page.enable');
  const ld=c.once('Page.loadEventFired');
  await c.send('Page.navigate',{url:BASE+'/?nosw=1'});await ld;await sleep(2800);
  await c.eval(`(async()=>{if(!Auth.mode)await Auth.probe();document.getElementById('gUser').value='谢一鸣';document.getElementById('gPass').value='xym200627';await Auth.submit();for(let i=0;i<40;i++){await new Promise(r=>setTimeout(r,300));if(Auth.role&&Auth.role()==='super')break;}return 1})()`);

  const r=await c.eval(`(async()=>{
    const k=await Auth.call('pull',{since:''},0,{timeout:60000});
    const S=k.shared||{};
    Store.mergeRemote({ students:S.students||[], classes:S.classes||[], quant_log:S.quant_log||[], stu_quant:S.stu_quant||[] });
    const CLS=['mwrk2du61spyz','mwrk1xw3xkggj'];
    const FROM='2026-12-07', TO='2026-12-13', DATE='2026-12-10';
    const smap={}; (S.students||[]).filter(x=>x&&!x._d).forEach(s=>smap[s.id]=s);
    const out=CLS.map(id=>{
      const cls=(S.classes||[]).find(c=>c.id===id)||{};
      const logs=Quant.logFor(id,FROM,TO);
      const agg=Quant.agg(logs);
      const stu=Util.realStudents(Util.byName).filter(s=>s.classId===id);
      const rows=stu.map(s=>{
        const mine=StuQ.of(s.id);
        const wk=mine.filter(x=>String(x.date)>=FROM&&String(x.date)<=TO);
        return { id:s.id, name:s.name, no:s.no,
                 week:wk.reduce((a,x)=>a+(Number(x.delta)||0),0),
                 weekN:wk.length,
                 all:mine.reduce((a,x)=>a+(Number(x.delta)||0),0),
                 labels:[...new Set(wk.map(x=>x.label))] };
      }).sort((a,b)=>b.week-a.week||b.all-a.all||String(a.name).localeCompare(String(b.name),'zh'));
      return { id, name:cls.name, score:Quant.score(id,DATE), allScore:Quant.scoreAll(id),
               weekNo:Quant.weekNo(DATE), from:FROM, to:TO,
               n:logs.length, delta:logs.reduce((a,x)=>a+(Number(x.delta)||0),0),
               agg:agg.map(a=>({label:a.label,n:a.n,total:a.total})),
               rows,
               dayCount: (()=>{ const m={}; logs.forEach(x=>m[x.date]=(m[x.date]||0)+1); return m; })() };
    });
    return { ver:k.ver||'', at:new Date().toISOString(), from:FROM, to:TO, weekNo:Quant.weekNo(DATE), classes:out,
             stuQuantTotal:(S.stu_quant||[]).filter(x=>!x._d).length,
             stuQuantWk:(S.stu_quant||[]).filter(x=>!x._d&&String(x.date)>=FROM&&String(x.date)<=TO).length };
  })()`);
  await writeFile(OUT, JSON.stringify(r,null,1));
  console.log('ver',r.ver,'| 第',r.weekNo,'周 | 个人流水 全',r.stuQuantTotal,'本周',r.stuQuantWk,'→',OUT);
  for(const c of r.classes){
    console.log(`\n【${c.name}】班分 ${c.score}（历史累计 ${c.allScore}）· 本周 ${c.n} 笔 / 净 ${c.delta>0?'+':''}${c.delta}`);
    console.log('  原因：'+c.agg.map(a=>`${a.label}${a.n>1?'('+a.n+'次)':''}${a.total>0?'+':''}${a.total}`).join('，'));
    console.log('  个人（本周 / 累计）：'+c.rows.map(x=>`${x.name} ${x.week>0?'+':''}${x.week}/${x.all}`).join('  '));
    console.log('  本周个人有分：'+c.rows.filter(x=>x.week).length+' / '+c.rows.length);
  }
}finally{try{chrome&&chrome.kill()}catch{}}
