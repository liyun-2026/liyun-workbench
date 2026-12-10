/**
 * 健康页证书到期日回归：旧缓存 / 旧 _due:ssl 必须自动补正，且不覆盖人工填的值
 *   node test/health_cert_date_check.mjs [port]
 */
import { spawn } from 'node:child_process';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
for (const k of ['HTTP_PROXY','HTTPS_PROXY','http_proxy','https_proxy','ALL_PROXY','all_proxy']) delete process.env[k];
process.env.NO_PROXY = '*';
const CHROME='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PORT=process.argv[2]||'5241';
const BASE='http://127.0.0.1:'+PORT;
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
let srv,chrome,pass=0,fail=0;
const ok=(n,c,x='')=>{ if(c){pass++;console.log('  ✓ '+n);} else {fail++;console.log('  ✗ '+n+(x?'  → '+x:''));} };
try{
  srv=spawn('node',['test/dev-server.mjs',PORT],{stdio:'ignore'});
  await waitFor(async()=>{const r=await jf(BASE+'/');return r.ok},40);
  const profile=await mkdtemp(path.join(tmpdir(),'hc-'));
  chrome=spawn(CHROME,['--headless=new','--no-sandbox','--disable-gpu','--disable-dev-shm-usage','--remote-debugging-port=5506',`--user-data-dir=${profile}`,'--no-first-run','--no-proxy-server','about:blank'],{stdio:'ignore'});
  const t=await waitFor(async()=>{const l=await(await jf('http://127.0.0.1:5506/json/list')).json();return l.find(x=>x.type==='page'&&x.webSocketDebuggerUrl)});
  const c=await Cdp.conn(t.webSocketDebuggerUrl);
  await c.send('Runtime.enable');await c.send('Page.enable');
  const ld=c.once('Page.loadEventFired');
  await c.send('Page.navigate',{url:BASE+'/?nosw=1'});await ld;await sleep(2200);

  const r=await c.eval(`(()=>{
    const out={};
    /* ① 代码里的默认值 */
    out.defaultDate = (Health.DUE.find(d=>d.id==='ssl')||{}).date;
    out.daysToNew = Health.daysTo('2027-03-01');

    /* ② 模拟「老设备」：本地还留着旧证日期 + 上次巡检缓存也是旧的 bad */
    Store.set('_due:ssl','2026-12-16');
    Store.set('_health', { at: Date.now(), level:'bad', items:[],
      dues:[{id:'ssl',name:'SSL 证书',date:'2026-12-16',where:'x',days:6,level:'bad',value:'6 天'}] });
    Health.dueFix();
    out.afterFix = Store.get('_due:ssl');
    const rec = Store.get('_health');
    const it = (rec.dues||[]).find(d=>d.id==='ssl');
    out.cacheDate = it ? it.date : '';
    out.cacheValue = it ? it.value : '';
    out.cacheLevel = it ? it.level : '';
    out.recLevel = rec.level;

    /* ③ 打开健康页，看真实 DOM */
    App.go('health');
    Health.render();          // 页面路由可能要权限，直接渲染一次更稳
    const box = document.getElementById('healthDue');
    out.dom = box ? box.textContent.replace(/\\s+/g,' ').trim().slice(0,80) : '(没找到)';

    /* ④ 人工填过的其他日期不许被覆盖 */
    Store.set('_due:ssl','2028-01-15');
    Health.dueFix();
    out.manualKept = Store.get('_due:ssl');

    /* 复原 */
    Store.set('_due:ssl','2027-03-01');
    return out;
  })()`);

  console.log('\n① 默认值与天数');
  ok('DUE 里 ssl 默认日期已改成 2027-03-01', r.defaultDate === '2027-03-01', r.defaultDate);
  ok('距今天数算得出来（约 81 天）', typeof r.daysToNew === 'number' && r.daysToNew > 60, String(r.daysToNew));

  console.log('\n② 老设备带旧缓存进来');
  ok('_due:ssl 被补正成 2027-03-01', r.afterFix === '2027-03-01', r.afterFix);
  ok('巡检缓存里的 ssl 日期也改掉了', r.cacheDate === '2027-03-01', r.cacheDate);
  ok('缓存里的文案不再是「6 天」', r.cacheValue !== '6 天', r.cacheValue);
  ok('缓存里这条不再是 bad', r.cacheLevel !== 'bad', r.cacheLevel);
  ok('整份巡检等级不再挂 bad', r.recLevel !== 'bad', r.recLevel);

  console.log('\n③ 健康页实际显示');
  console.log('  ' + r.dom);
  ok('页面上不是「6 天」', !/6 天/.test(r.dom), r.dom);
  ok('页面上能看到 2027 或 81 天', /2027|81 天/.test(r.dom), r.dom);

  console.log('\n④ 人工填过的值不被覆盖');
  ok('2028-01-15 原样保留', r.manualKept === '2028-01-15', r.manualKept);

  console.log('\n────────────');
  console.log((fail?'✗ ':'')+'通过 '+pass+' 项，失败 '+fail+' 项');
}finally{
  try{chrome&&chrome.kill()}catch{}
  try{srv&&srv.kill()}catch{}
}
process.exit(fail?1:0);
