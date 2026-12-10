/**
 * 通用：把本地 HTML 渲染成 PNG（整页、2x 高清）
 *   node test/_shot_html.mjs <html路径> <png输出路径> [宽]
 */
import { spawn } from 'node:child_process';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const jf = u => fetch(u, { signal: AbortSignal.timeout(20000) });
async function waitFor(fn, t = 40){ for (let i=0;i<t;i++){ try{ const v = await fn(); if(v) return v; }catch{} await sleep(400);} throw new Error('no chrome'); }
class Cdp{
  constructor(ws){ this.ws=ws; this.id=0; this.w={}; this.e={}; }
  static async conn(u){ const ws=new WebSocket(u); await new Promise((r,j)=>{ws.onopen=r;ws.onerror=()=>j(new Error('x'))});
    const c=new Cdp(ws); ws.onmessage=ev=>{ const m=JSON.parse(ev.data);
      if(m.id&&c.w[m.id]){ const{res,rej}=c.w[m.id]; delete c.w[m.id]; m.error?rej(new Error(m.error.message)):res(m.result); }
      else if(m.method&&c.e[m.method]) c.e[m.method].forEach(f=>f(m.params)); }; return c; }
  send(m,p={}){ const id=++this.id; this.ws.send(JSON.stringify({id,method:m,params:p})); return new Promise((res,rej)=>this.w[id]={res,rej}); }
  once(m){ return new Promise(res=>{ const s=this.e[m]||new Set(); const fn=p=>{ s.delete(fn); res(p); }; s.add(fn); this.e[m]=s; }); }
}
const [html, out, wArg] = process.argv.slice(2);
if (!html || !out) { console.error('用法: node test/_shot_html.mjs <html> <png>'); process.exit(1); }
let chrome;
try{
  const profile = await mkdtemp(path.join(tmpdir(),'shot-'));
  chrome = spawn(CHROME,['--headless=new','--no-sandbox','--disable-gpu','--disable-dev-shm-usage','--hide-scrollbars',
    '--force-device-scale-factor=2','--remote-debugging-port=5510',`--user-data-dir=${profile}`,'--no-first-run','about:blank'],{stdio:'ignore'});
  const t = await waitFor(async()=>{ const l=await(await jf('http://127.0.0.1:5510/json/list')).json(); return l.find(x=>x.type==='page'&&x.webSocketDebuggerUrl); });
  const c = await Cdp.conn(t.webSocketDebuggerUrl);
  await c.send('Runtime.enable'); await c.send('Page.enable');
  const ld = c.once('Page.loadEventFired');
  await c.send('Page.navigate',{url:'file://'+path.resolve(html)}); await ld; await sleep(900);
  if (wArg) await c.send('Emulation.setDeviceMetricsOverride',{width:+wArg,height:900,deviceScaleFactor:2,mobile:false});
  const m = await c.send('Page.getLayoutMetrics');
  const w = Math.ceil(m.cssContentSize.width), h = Math.ceil(m.cssContentSize.height);
  const r = await c.send('Page.captureScreenshot',{format:'png',captureBeyondViewport:true,
    clip:{x:0,y:0,width:w,height:h,scale:1}});
  await writeFile(path.resolve(out), Buffer.from(r.data,'base64'));
  console.log('ok', w+'x'+h, '→', out);
} finally { try{ chrome && chrome.kill(); }catch{} }
