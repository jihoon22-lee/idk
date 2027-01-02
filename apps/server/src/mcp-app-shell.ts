import { createHash } from 'node:crypto'
import type { FastifyInstance } from 'fastify'

// Dedicated opaque double-iframe sandbox for MCP Apps (mode: 'mcp_app').
// Enforces zero host cookie/origin access, connect-src 'none', form-action 'none',
// worker-src 'none', and a bounded JSON-RPC 2.0 postMessage capability bridge.
const outerPolicy = [
  "default-src 'none'",
  "script-src 'unsafe-inline' data: blob:",
  "style-src 'unsafe-inline' data:",
  'img-src data: blob:',
  'media-src data: blob:',
  'font-src data:',
  'frame-src about:',
  "object-src 'none'",
  "worker-src 'none'",
  "base-uri 'none'",
  "connect-src 'none'",
  "form-action 'none'",
  "frame-ancestors 'self'",
  'sandbox allow-scripts allow-forms',
].join('; ')

const innerPolicy = [
  "default-src 'none'",
  "script-src 'unsafe-inline' data: blob:",
  "style-src 'unsafe-inline' data:",
  'img-src data: blob:',
  'media-src data: blob:',
  'font-src data:',
  "frame-src 'none'",
  "child-src 'none'",
  "object-src 'none'",
  "worker-src 'none'",
  "base-uri 'none'",
  "connect-src 'none'",
  "form-action 'none'",
].join('; ')

const innerMetaCsp = `<meta http-equiv="Content-Security-Policy" content="${innerPolicy}">`
const headSearchPattern = JSON.stringify(
  String.raw`<!--[\s\S]*?-->|<script\b[^>]*>[\s\S]*?</script>|<head(\s[^>]*|)>`,
).replaceAll('</script>', '<\\/script>')
const escapedCsp = JSON.stringify(innerMetaCsp).replaceAll('</script>', '<\\/script>')

const mcpAppShell = `<!doctype html><meta charset=utf-8><title>idk mcp app</title>
<style>body,iframe{width:100%;height:100vh;margin:0;border:0;display:block;overflow:hidden}</style>
<iframe sandbox="allow-scripts allow-forms" title="MCP App" referrerpolicy="no-referrer"></iframe>
<script>
(()=>{
  const frame=document.querySelector('iframe');
  let actionWindowStart=0,actionCount=0,errTotal=0,declared=new Set();
  const MAX_ACTION_BYTES=8192;
  const MAX_ACTIONS_PER_SEC=10;
  function injectCsp(html,meta){
    const re=new RegExp(${headSearchPattern},'gi');
    let m;
    while((m=re.exec(html))){
      if(/^<head/i.test(m[0])){
        const end=m.index+m[0].length;
        return html.slice(0,end)+meta+html.slice(end);
      }
    }
    return meta+html;
  }
  function sendToParent(msg){
    if(parent!==window)parent.postMessage(msg,'*');
  }
  function sendToFrame(msg){
    if(frame.contentWindow)frame.contentWindow.postMessage(msg,'*');
  }
  window.addEventListener('message',({source,data})=>{
    if(!data||typeof data!=='object')return;
    if(source===parent&&parent!==window){
      if(data.type==='mcp:load'&&typeof data.html==='string'){
        actionWindowStart=0;actionCount=0;errTotal=0;
        declared=new Set(Array.isArray(data.declaredActions)?data.declaredActions.filter(x=>typeof x==='string').slice(0,32):[]);
        frame.srcdoc=injectCsp(data.html,${escapedCsp});
        return;
      }
      if(data.jsonrpc==='2.0'&&typeof data.method==='string'){
        if(data.method==='ui/initialize'||data.method==='ui/resource-updated'||data.method==='ui/replay-event'){
          sendToFrame(data);
        }
      }
      return;
    }
    if(source===frame.contentWindow){
      if(data.jsonrpc!=='2.0'||typeof data.method!=='string')return;
      if(data.method==='ui/ready'){
        sendToParent({jsonrpc:'2.0',method:'ui/ready'});
        return;
      }
      if(data.method==='ui/resize'){
        const raw=Number(data.params&&data.params.height);
        if(Number.isFinite(raw)){
          const height=Math.max(120,Math.min(4000,Math.round(raw)));
          sendToParent({jsonrpc:'2.0',method:'ui/resize',params:{height}});
        }
        return;
      }
      if(data.method==='ui/error'){
        if(errTotal<50){
          errTotal++;
          const message=String((data.params&&data.params.message)||'').slice(0,400);
          if(message)sendToParent({jsonrpc:'2.0',method:'ui/error',params:{message}});
        }
        return;
      }
      if(data.method==='ui/action'){
        const now=Date.now();
        if(now-actionWindowStart>=1000){actionWindowStart=now;actionCount=0}
        if(++actionCount>MAX_ACTIONS_PER_SEC)return;
        const name=String((data.params&&data.params.name)||'');
        if(!name||!declared.has(name))return;
        let encoded='';
        try{encoded=JSON.stringify(data.params&&data.params.payload||{})}catch{return}
        if(encoded.length>MAX_ACTION_BYTES)return;
        sendToParent({jsonrpc:'2.0',method:'ui/action',params:{name,payload:JSON.parse(encoded)}});
      }
    }
  });
  frame.addEventListener('load',()=>sendToParent({jsonrpc:'2.0',method:'ui/shell-ready'}));
  sendToParent({jsonrpc:'2.0',method:'ui/shell-ready'});
})();
</script>`

const shellEtag =
  '"' +
  createHash('sha256')
    .update(outerPolicy + '\0' + mcpAppShell)
    .digest('hex')
    .slice(0, 16) +
  '"'

export function registerMcpAppShell(app: FastifyInstance) {
  app.get('/api/mcp-app-shell', async (req, reply) => {
    reply
      .header('Content-Security-Policy', outerPolicy)
      .header('ETag', shellEtag)
      .header('Cache-Control', 'public, max-age=86400, stale-while-revalidate=604800')
    if (req.headers['if-none-match'] === shellEtag) {
      return reply.code(304).send()
    }
    return reply.type('text/html;charset=utf-8').send(mcpAppShell)
  })
}
