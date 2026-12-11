/**
 * 三模抽签上线核验（教务端 + 学生端两侧，都以服务端为准）
 *   node test/verify_draw3_prod.mjs
 * 判据：服务端 shared 里有 edraw20261212（35 人 / 35 条时间）；
 *      教务端「模考 · 抽签」卡渲染 35 行、首末正确；
 *      学生端 Draw.mine 对名单内学生命中、对名单外学生返回 null。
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
let chrome, pass=0, fail=0;
const ok=(n,c,x='')=>{ if(c){pass++;console.log('  ✓ '+n);} else {fail++;console.log('  ✗ '+n+(x?'  → '+x:''));} };
try{
  const profile=await mkdtemp(path.join(tmpdir(),'v3-'));
  chrome=spawn(CHROME,['--headless=new','--no-sandbox','--disable-gpu','--disable-dev-shm-usage','--remote-debugging-port=5595',`--user-data-dir=${profile}`,'--no-first-run','--no-proxy-server','about:blank'],{stdio:'ignore'});
  const t=await waitFor(async()=>{const l=await(await jf('http://127.0.0.1:5595/json/list')).json();return l.find(x=>x.type==='page'&&x.webSocketDebuggerUrl)});
  const c=await Cdp.conn(t.webSocketDebuggerUrl);
  await c.send('Runtime.enable');await c.send('Page.enable');
  const ld=c.once('Page.loadEventFired');
  await c.send('Page.navigate',{url:BASE+'/?nosw=1'});await ld;await sleep(2800);
  await c.eval(`(async()=>{if(!Auth.mode)await Auth.probe();document.getElementById('gUser').value='谢一鸣';document.getElementById('gPass').value='xym200627';await Auth.submit();await new Promise(r=>setTimeout(r,4500))})()`);

  /* ① 服务端 → 本地 */
  const srv = await c.eval(`(async()=>{
    for(let i=0;i<2;i++){ try{ await Sync.pull(true);}catch(e){} await new Promise(r=>setTimeout(r,1200)); }
    const j = await Auth.call('pull',{ since:'' });
    const shared = (j&&j.shared)||{};
    const arr = shared.exam_draws||(shared.data&&shared.data.exam_draws)||[];
    const hit = (Array.isArray(arr)?arr:[]).find(x=>x&&x.id==='edraw20261212'&&!x._d);
    return hit ? { nOrder:(hit.order||[]).length, nTimes:Object.keys(hit.times||{}).length,
                   date:hit.date, name:hit.name, by:hit.by } : null;
  })()`);
  console.log('\n① 服务端 shared：', JSON.stringify(srv));
  ok('服务端有 edraw20261212', !!srv);
  ok('日期 2026-12-12', srv && srv.date==='2026-12-12', srv&&srv.date);
  ok('36 人 / 36 条时间（张婧奕补末位）', srv && srv.nOrder===36 && srv.nTimes===36, srv&&`${srv.nOrder}/${srv.nTimes}`);

  /* ② 教务端抽签卡 */
  const adm = await c.eval(`(async()=>{
    Store.set('_exCls','mwrk1xw3xkggj');
    App.go('exam');
    await new Promise(r=>setTimeout(r,800));
    Exam.renderDraw();
    await new Promise(r=>setTimeout(r,300));
    const rows=[...document.querySelectorAll('#drBody .item')].map(e=>e.textContent.replace(/\\s+/g,' ').trim());
    return { n:rows.length, first:rows[0]||'', last:rows[rows.length-1]||'',
             stat:(document.getElementById('drStat')||{}).textContent||'' };
  })()`);
  console.log('\n② 教务端抽签卡：', adm.stat);
  console.log('   首行', adm.first, '\n   末行', adm.last);
  ok('抽签卡渲染 36 行', adm.n===36, String(adm.n));
  ok('首行是 1 邓景月', /^1\s*邓景月/.test(adm.first), adm.first);
  ok('末行是 36 张婧奕 11:35', /^36\s*张婧奕/.test(adm.last) && adm.last.includes('11:35'), adm.last);

  /* ③ 学生端 Draw.mine：名单内 3 人命中、名单外 2 人返回 null */
  const stu = await c.eval(`(()=>{
    const d = Store.list('exam_draws').find(x=>x.id==='edraw20261212');
    const smap={}; Store.list('students').forEach(s=>smap[s.id]=s);
    const list = Draw.list(d);
    const pick = n => { const s=Object.values(smap).find(x=>x.name===n); return s && s.id; };
    const t = n => { const id=pick(n); const sl=id?Draw.slot(d,id):null; return { name:n, ...(sl||{}) }; };
    return { total:list.length, a:t('邓景月'), b:t('包君豪'), c:t('刘恒搏'), x:t('张婧奕'), y:t('侯雅茹') };
  })()`);
  console.log('\n③ 学生端命中：', JSON.stringify(stu, null, 1));
  ok('邓景月 = 第 1 位 08:40', stu.a.no===1 && stu.a.start==='08:40' && stu.a.prep==='08:25');
  ok('包君豪 = 第 19 位 10:10（班界正确）', stu.b.no===19 && stu.b.start==='10:10');
  ok('刘恒搏 = 第 35 位 11:30（仍是末位前一位）', stu.c.no===35 && stu.c.start==='11:30');
  ok('张婧奕 = 第 36 位 11:35（已补末位）', stu.x.no===36 && stu.x.start==='11:35', JSON.stringify(stu.x));
  ok('侯雅茹（未排）不挂卡', !stu.y.no, JSON.stringify(stu.y));

  console.log(`\n────────────\n通过 ${pass} 项，失败 ${fail} 项`);
  process.exitCode = fail?1:0;
}finally{try{chrome&&chrome.kill()}catch{}}
