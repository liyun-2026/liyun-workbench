/**
 * 同步包压缩回归（本地 dev-server，真 sync.js + 内存 Blob）
 *   node test/gz_check.mjs [port]
 * 覆盖：
 *   ① 服务端大响应走 {_gz:1,gz} ，且比明文小 5 倍以上
 *   ② 服务端能解开客户端压过的请求体（>32KB push）
 *   ③ 浏览器里 Auth.call 全链路：大 push → 再 pull → 数据回来了、解压无感
 *   ④ 小请求（几百字节）不被压，行为不变
 */
import { spawn } from 'node:child_process';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
for (const k of ['HTTP_PROXY','HTTPS_PROXY','http_proxy','https_proxy','ALL_PROXY','all_proxy']) delete process.env[k];
process.env.NO_PROXY='*';
const CHROME='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PORT=process.argv[2]||'5333';
const BASE='http://127.0.0.1:'+PORT;
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const jf=u=>fetch(u,{signal:AbortSignal.timeout(30000)});
async function waitFor(fn,t=60){for(let i=0;i<t;i++){try{const v=await fn();if(v)return v}catch{}await sleep(500)}throw new Error('等不到')}
class Cdp{
  constructor(ws){this.ws=ws;this.id=0;this.w={};this.e={}}
  static async conn(u){const ws=new WebSocket(u);await new Promise((r,j)=>{ws.onopen=r;ws.onerror=()=>j(new Error('ws'))});
    const c=new Cdp(ws);ws.onmessage=ev=>{const m=JSON.parse(ev.data);
      if(m.id&&c.w[m.id]){const{res,rej}=c.w[m.id];delete c.w[m.id];m.error?rej(new Error(m.error.message)):res(m.result)}
      else if(m.method&&c.e[m.method])c.e[m.method].forEach(f=>f(m.params))};return c}
  send(m,p={}){const id=++this.id;this.ws.send(JSON.stringify({id,method:m,params:p}));return new Promise((res,rej)=>this.w[id]={res,rej})}
  once(m){return new Promise(res=>{const s=this.e[m]||new Set();const fn=p=>{s.delete(fn);res(p)};s.add(fn);this.e[m]=s})}
  async eval(x){const r=await this.send('Runtime.evaluate',{expression:x,awaitPromise:true,returnByValue:true,timeout:180000});
    if(r.exceptionDetails)throw new Error('页面报错：'+(r.exceptionDetails.exception?.description||r.exceptionDetails.text));return r.result.value}
}
let srv, chrome, pass=0, fail=0;
const ok=(n,c,x='')=>{ if(c){pass++;console.log('  ✓ '+n);} else {fail++;console.log('  ✗ '+n+(x?'  → '+x:''));} };

/* 直接打接口：登录 + pull，量出网字节（不经浏览器） */
async function rawPull(port){
  const r1 = await fetch(`http://127.0.0.1:${port}/api/sync`, { method:'POST', headers:{'content-type':'application/json'},
    body: JSON.stringify({ action:'login', user:'压测教务', pass:'test1234' }) });
  const j1 = await r1.json();
  const tok = j1.token;
  if (!tok) throw new Error('登录失败：' + JSON.stringify(j1).slice(0,200));
  /* 先塞一个大键，让 pull 真的变大 */
  const big = 'z'.repeat(1200);
  const arr = Array.from({length:220}, (_,i)=>({ id:'big'+i, txt:big, _u: Date.now() }));
  const p = await fetch(`http://127.0.0.1:${port}/api/sync`, { method:'POST', headers:{'content-type':'application/json'},
    body: JSON.stringify({ action:'push', token:tok, shared:{ big_test: arr }, personal:{} }) });
  const pj = await p.json();
  if (!pj.ok) throw new Error('push 失败：' + JSON.stringify(pj).slice(0,200));
  const t0 = Date.now();
  const r = await fetch(`http://127.0.0.1:${port}/api/sync`, { method:'POST', headers:{'content-type':'application/json'},
    body: JSON.stringify({ action:'pull', token:tok, since:'' }) });
  const text = await r.text();
  const ms = Date.now() - t0;
  const j = JSON.parse(text);
  let plain = 0, has = false, round = null;
  if (j._gz){ const b = Buffer.from(j.gz,'base64');
    const zlib = await import('node:zlib');
    round = JSON.parse(zlib.gunzipSync(b).toString('utf8'));
    has = !!(round.shared && round.shared.big_test);
    plain = zlib.gunzipSync(b).length;
  } else { has = !!(j.shared && j.shared.big_test); plain = text.length; }
  return { wire:text.length, plain, gz:!!j._gz, has, ms, nMeasured: plain };
}

try{
  srv = spawn('node',['test/dev-server.mjs',PORT],{stdio:'ignore', cwd:path.join(process.cwd())});
  await waitFor(async()=>{const r=await jf(BASE+'/');return r.ok},60);

  console.log('\n① 服务端出网体积');
  const api = await rawPull(PORT);
  console.log(`   明文 ${(api.plain/1024).toFixed(0)}KB → 出网 ${(api.wire/1024).toFixed(0)}KB，压缩 ${api.gz?'是':'否'}，耗时 ${api.ms}ms`);
  ok('大响应走压缩', api.gz);
  ok('出网体积 < 明文的 1/5', api.wire < api.plain / 5, `${api.wire} vs ${api.plain}`);
  ok('压完数据完整（解压后大键还在）', api.has);

  console.log('\n②③④ 浏览器全链路（客户端压请求 + 解响应）');
  const profile = await mkdtemp(path.join(tmpdir(),'gz-'));
  chrome = spawn(CHROME,['--headless=new','--no-sandbox','--disable-gpu','--disable-dev-shm-usage','--remote-debugging-port=5631',`--user-data-dir=${profile}`,'--no-first-run','--no-proxy-server','about:blank'],{stdio:'ignore'});
  const t = await waitFor(async()=>{const l=await(await jf('http://127.0.0.1:5631/json/list')).json();return l.find(x=>x.type==='page'&&x.webSocketDebuggerUrl)});
  const c = await Cdp.conn(t.webSocketDebuggerUrl);
  await c.send('Runtime.enable');await c.send('Page.enable');
  const ld = c.once('Page.loadEventFired');
  await c.send('Page.navigate',{url:BASE+'/?nosw=1'}); await ld; await sleep(2200);
  await c.eval(`(async()=>{if(!Auth.mode)await Auth.probe();
    document.getElementById('gUser').value='压测教务';
    document.getElementById('gPass').value='test1234';
    await Auth.submit(); await new Promise(r=>setTimeout(r,3500)); return 1})()`);

  const r2 = await c.eval(`(async()=>{
    const big = 'q'.repeat(1400);
    const arr = Array.from({length:240},(_,i)=>({ id:'cli'+i, txt:big, _u:Date.now() }));
    const before = JSON.stringify(arr).length;
    Store.set('big_client', arr); Store.markDirty && Store.markDirty('big_client');
    const t0 = performance.now();
    /* 走 Sync.push：内部会因 >32KB 自动压请求体 */
    let pushOk=false, err='';
    for(let i=0;i<60;i++){ if(!Sync._busy) break; await new Promise(r=>setTimeout(r,300)); }
    try{ pushOk = await Sync.push(); }catch(e){ err=e.message; }
    const pushMs = Math.round(performance.now()-t0);
    /* 再从云端拉回来：服务端压过 → Auth.call 里解压 */
    const t1 = performance.now();
    let got=-1, pullMs=0, perr='';
    try{
      const j = await Auth.call('pull',{ since:'' },0,{ timeout:45000 });
      pullMs = Math.round(performance.now()-t1);
      got = j && j.shared && Array.isArray(j.shared.big_client) ? j.shared.big_client.length : -1;
    }catch(e){ perr = e.message; pullMs = Math.round(performance.now()-t1); }
    /* 小请求不压：发一条几百字节的，确认还正常 */
    let smallOk=false, smallErr='';
    try{ const j = await Auth.call('hello'); smallOk = !!j.ok; }catch(e){ smallErr=e.message; }
    return { before, pushOk, pushMs, err, got, pullMs, perr, smallOk, smallErr,
             gzSupported: typeof CompressionStream!=='undefined' };
  })()`);
  console.log('   ', JSON.stringify(r2));
  ok('浏览器支持 CompressionStream', r2.gzSupported);
  ok('大包 push 成功', r2.pushOk, r2.err);
  ok('再 pull 能拿回自己刚推的大键', r2.got===240, String(r2.got)+(r2.perr?' 拉取报错:'+r2.perr:''));
  ok('小请求（hello）不受影响', r2.smallOk, r2.smallErr);
  ok('全量 pull 在 20 秒内（压缩后）', r2.pullMs>0 && r2.pullMs<20000, r2.pullMs+'ms');

  console.log(`\n────────────\n通过 ${pass} 项，失败 ${fail} 项`);
  process.exitCode = fail?1:0;
}finally{ try{srv&&srv.kill()}catch{} try{chrome&&chrome.kill()}catch{} }
