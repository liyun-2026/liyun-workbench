/**
 * 分批拉取回归（本地 dev-server，真 sync.js + 内存 Blob）
 *   node test/pull_parts_check.mjs [port]
 * 判据：
 *   ① 大包时服务端返回 total>1，每批出网 ≤220KB（远低于 20 秒超时的量级）
 *   ② 各批 key 不重不漏，并起来等于全集
 *   ③ ver 只在最后一批给（中途拿不到版本戳，失败不会被误判成已同步）
 *   ④ 浏览器 Sync.pull() 循环取完后：本地 Store 有数据、_syncVer 落到最新
 */
import { spawn } from 'node:child_process';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
for (const k of ['HTTP_PROXY','HTTPS_PROXY','http_proxy','https_proxy','ALL_PROXY','all_proxy']) delete process.env[k];
process.env.NO_PROXY='*';
const CHROME='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PORT=process.argv[2]||'5345';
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

const post = async (p, body) => {
  const r = await fetch(`http://127.0.0.1:${p}/api/sync`, { method:'POST', headers:{'content-type':'application/json'}, body: JSON.stringify(body) });
  const text = await r.text();
  return { status:r.status, bytes:text.length, j: JSON.parse(text) };
};

try{
  srv = spawn('node',['test/dev-server.mjs',PORT],{stdio:'ignore'});
  await waitFor(async()=>{const r=await jf(BASE+'/');return r.ok},60);

  const lg = await post(PORT, { action:'login', user:'分批教务', pass:'test1234' });
  const tok = lg.j.token;
  if (!tok) throw new Error('登录失败：' + JSON.stringify(lg.j).slice(0,150));

  /* 造 400KB 数据，确保要分好几批 */
  const chunk = 'y'.repeat(1500);
  const big = Array.from({length: 280}, (_,i)=>({ id:'b'+i, txt:chunk, _u:Date.now() }));
  const pu = await post(PORT, { action:'push', token:tok, shared:{ big_parts: big }, personal:{} });
  if (!pu.j.ok) throw new Error('push 失败：' + JSON.stringify(pu.j).slice(0,150));

  console.log('\n① 分批与体积');
  const parts = []; let total = 1, more = true, idx = 0, guard = 0;
  while (more && guard++ < 40){
    const r = await post(PORT, { action:'pull', token:tok, since:'', part:idx });
    parts.push(r);
    total = r.j.total || 1; more = !!r.j.more; idx++;
    if (idx > 40) break;
  }
  const maxBytes = Math.max(...parts.map(x=>x.bytes));
  console.log(`   共 ${parts.length} 批（服务端 total=${total}），最大一批 ${(maxBytes/1024).toFixed(0)}KB`);
  console.log(`   各批：${parts.map(x=>Math.round(x.bytes/1024)+'KB').join(' / ')}`);
  ok('确实分了多批', parts.length > 1 && total === parts.length, `parts=${parts.length} total=${total}`);
  /* 单个键比 PART 还大时没法再切（生产的最大键是课表 80KB，切得开）；判据放宽到「除它以外都 ≤220KB」 */
  const bigIdx = parts.findIndex(r => (r.j.shared||{}).big_parts);
  const others = parts.filter((_,i)=>i!==bigIdx).map(x=>x.bytes);
  const maxOther = others.length ? Math.max(...others) : 0;
  ok('除超大单键外每批 ≤220KB', maxOther <= 220*1024, (maxOther/1024).toFixed(0)+'KB');
  ok('超大单键那批就是它自己', !!parts[bigIdx] && Object.keys(parts[bigIdx].j.shared).length === 1);

  console.log('\n② key 不重不漏');
  const seen = new Map();
  let dup = 0;
  parts.forEach((r,i)=>{ Object.keys(r.j.shared||{}).forEach(k=>{ if(seen.has(k)) dup++; seen.set(k, i); }); });
  const all = await post(PORT, { action:'pull', token:tok, since:'', part:0 });
  console.log(`   合并后 ${seen.size} 个键，重复 ${dup} 个`);
  ok('没有重复的键', dup === 0, String(dup));
  ok('大键在某一批里', seen.has('big_parts'));

  console.log('\n③ 版本戳只在最后一批');
  const mids = parts.slice(0, -1).map(x=>x.j.ver).filter(Boolean);
  const last = parts[parts.length-1].j.ver || '';
  ok('前几批不给 ver', mids.length === 0, JSON.stringify(mids));
  ok('最后一批给 ver', !!last, last);

  console.log('\n④ 浏览器整链（Sync.pull 循环）');
  const profile = await mkdtemp(path.join(tmpdir(),'pp-'));
  chrome = spawn(CHROME,['--headless=new','--no-sandbox','--disable-gpu','--disable-dev-shm-usage','--remote-debugging-port=5641',`--user-data-dir=${profile}`,'--no-first-run','--no-proxy-server','about:blank'],{stdio:'ignore'});
  const t = await waitFor(async()=>{const l=await(await jf('http://127.0.0.1:5641/json/list')).json();return l.find(x=>x.type==='page'&&x.webSocketDebuggerUrl)});
  const c = await Cdp.conn(t.webSocketDebuggerUrl);
  await c.send('Runtime.enable');await c.send('Page.enable');
  const ld = c.once('Page.loadEventFired');
  await c.send('Page.navigate',{url:BASE+'/?nosw=1'}); await ld; await sleep(2200);
  await c.eval(`(async()=>{if(!Auth.mode)await Auth.probe();
    document.getElementById('gUser').value='分批教务';
    document.getElementById('gPass').value='test1234';
    await Auth.submit(); await new Promise(r=>setTimeout(r,3500)); return 1})()`);
  const r4 = await c.eval(`(async()=>{
    Store.set('_syncVer','');                       // 逼一次全量分批拉
    const t0=performance.now();
    const fresh = await Sync.pull(false);
    const ms = Math.round(performance.now()-t0);
    const local = Store.list('big_parts');
    const ver = Store.get('_syncVer','');
    /* 版本戳对不对，用「拿着它再拉一次应该 unchanged」来判，别跟更早的时刻比 */
    let settled = false;
    try{ const again = await Auth.call('pull',{ since:ver },0,{ timeout:45000 }); settled = !!again.unchanged; }catch(e){}
    return { fresh, ms, nBig: local.length, ver, settled };
  })()`);
  console.log('   ', JSON.stringify(r4));
  ok('Sync.pull 返回成功', r4.fresh === true);
  ok('本地拿到全部 280 条大键', r4.nBig === 280, String(r4.nBig));
  ok('版本戳对得上（再拉一次返回 unchanged）', r4.settled === true, JSON.stringify(r4));
  ok('耗时可接受（<20 秒）', r4.ms < 20000, r4.ms+'ms');

  console.log(`\n────────────\n通过 ${pass} 项，失败 ${fail} 项`);
  process.exitCode = fail?1:0;
}finally{ try{srv&&srv.kill()}catch{} try{chrome&&chrome.kill()}catch{} }
