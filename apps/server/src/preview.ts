import { createHash } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
// This response contains no user data or authenticated controls. The outer frame is
// opaque, and only relays messages between its own inner frame and its parent.
const policy = [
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
const instrument = String.raw`<style>html[data-picking] *{cursor:crosshair!important} html[data-picking] *:hover{outline:2px solid #7552e5!important;outline-offset:1px!important}</style>
<script>
(()=>{
 let picking=false,specific=false,hoverRaf=0,hoverTarget=null,lastHoverEl=null;
 function sendError(msg){
  const text=String(msg||'').replace(/\s+/g,' ').trim().slice(0,400);
  if(text)parent.postMessage({type:'idk:error',message:text},'*');
 }
 function fmtVal(v){
  if(v instanceof Error)return v.message||String(v);
  if(typeof v==='string')return v;
  try{return JSON.stringify(v)}catch{return String(v)}
 }
 window.addEventListener('error',e=>{
  const msg=e.message||(e.error&&e.error.message)||'';
  if(msg)sendError(msg);
 });
 window.addEventListener('unhandledrejection',e=>{
  const r=e.reason;
  const msg=r instanceof Error?(r.message||String(r)):fmtVal(r);
  if(msg)sendError(msg);
 });
 const origErr=console.error;
 console.error=function(...args){
  try{const msg=args.map(fmtVal).join(' ').trim();if(msg)sendError(msg)}catch{}
  return origErr.apply(this,args);
 };
 function selectorFor(el){
  let chain=[],node=el;
  while(node&&node.tagName!=='HTML'){
   if(node.id){chain.unshift('#'+CSS.escape(node.id));break}
   if(node.getAttribute&&node.getAttribute('data-idk')){chain.unshift('[data-idk="'+CSS.escape(node.getAttribute('data-idk'))+'"]');break}
   if(node.parentElement){chain.unshift(node.tagName.toLowerCase()+':nth-child('+(Array.from(node.parentElement.children).indexOf(node)+1)+')')}
   else{chain.unshift(node.tagName.toLowerCase())}
   node=node.parentElement;
  }
  return chain.join(' > ').slice(0,1200);
 }
 function emitHover(){
  hoverRaf=0;
  if(!picking){lastHoverEl=null;return}
  const raw=hoverTarget;
  if(!raw||!raw.tagName)return;
  const el=specific?raw:(raw.closest&&raw.closest('[data-idk]'))||raw;
  if(!el||!el.tagName||el===lastHoverEl)return;
  lastHoverEl=el;
  const tag=el.tagName.toLowerCase().slice(0,40);
  const selector=selectorFor(el);
  const text=((el.innerText||el.textContent||el.getAttribute('aria-label')||'')+'').replace(/\s+/g,' ').trim().slice(0,120);
  parent.postMessage({type:'idk:hover',tag,selector,text},'*');
 }
 window.addEventListener('message',({source,data})=>{
  if(source!==parent||!data)return;
  if(data.type==='idk:pick'){
   picking=!!data.active;specific=!!data.specific;
   if(!picking)lastHoverEl=null;
   document.documentElement.toggleAttribute('data-picking',picking);
  }
 })
 document.addEventListener('mousemove',e=>{
  if(!picking)return;
  hoverTarget=e.target;
  if(!hoverRaf)hoverRaf=requestAnimationFrame(emitHover);
 },true)
 document.addEventListener('mouseleave',()=>{
  if(!picking)return;
  lastHoverEl=null;
  parent.postMessage({type:'idk:hover',tag:'',selector:'',text:''},'*');
 },true)
 document.addEventListener('click',e=>{
   if(!picking){
     if(e.target.closest?.('a[href]')&&!e.target.closest('a').getAttribute('href').startsWith('#'))e.preventDefault()
     return
   }
   e.preventDefault();e.stopImmediatePropagation()
   const el=specific?e.target:e.target.closest('[data-idk]')||e.target
   if(!el?.tagName)return
   const selector=selectorFor(el)
   const copy=el.cloneNode(true)
   copy.querySelectorAll('script,style,textarea,object,iframe').forEach(n=>n.remove())
   for(const v of [copy,...copy.querySelectorAll('*')])for(const a of Array.from(v.attributes)){
    if(/^on|^value$|^src/i.test(a.name)||a.value.length>1024)v.removeAttribute(a.name)
   }
   parent.postMessage({type:'idk:element',selector,html:copy.outerHTML.slice(0,15000),text:(copy.textContent||el.getAttribute('aria-label')||el.tagName).trim().slice(0,240)},'*')
 },true)
 document.addEventListener('submit',e=>e.preventDefault(),true)
})();
</script>`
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
const escapedHook = JSON.stringify(innerMetaCsp + instrument).replaceAll('</script>', '<\\/script>')
const shell = `<!doctype html><meta charset=utf-8><title>idk preview</title>
<style>body,iframe{width:100%;height:100vh;margin:0;border:0;display:block;overflow:hidden}</style>
<iframe sandbox="allow-scripts allow-forms" title="결과물" referrerpolicy="no-referrer"></iframe>
<script>
 const frame=document.querySelector('iframe')
 let picking=false,specific=false,stage='default',loaded=false
 let errTotal=0,errWindowStart=0,errWindowCount=0
 function configure(){
  frame.contentWindow.postMessage({type:'idk:pick',active:picking,specific},'*')
  frame.contentWindow.postMessage({type:'idk:state',state:stage},'*')
 }
 function injectHook(html,hook){
  const re=new RegExp(${headSearchPattern},'gi')
  let match
  while((match=re.exec(html))){
   if(/^<head/i.test(match[0])){
    const end=match.index+match[0].length
    return html.slice(0,end)+hook+html.slice(end)
   }
  }
  return hook+html
 }
 frame.onload=()=>{if(loaded)configure()}
 window.onmessage=({source,data})=>{
  if(!data)return
  if(source===parent&&parent!==window){
   if(data.type==='idk:load'&&typeof data.html==='string'){
    loaded=true
    errTotal=0;errWindowStart=0;errWindowCount=0
    const hook=${escapedHook}
    frame.srcdoc=injectHook(data.html,hook)
   }
   if(data.type==='idk:pick'){picking=!!data.active;specific=!!data.specific;configure()}
   if(data.type==='idk:state'){stage=data.state;configure()}
  }
  if(source===frame.contentWindow){
   if(data.type==='idk:element'&&picking&&typeof data.selector==='string'&&typeof data.html==='string'){
    picking=false
    parent.postMessage({
     type:'idk:element',
     selector:data.selector.slice(0,1200),
     html:data.html.slice(0,15000),
     text:typeof data.text==='string'?data.text.slice(0,240):''
    },'*')
    configure()
   }
   if(data.type==='idk:hover'&&picking&&typeof data.tag==='string'&&typeof data.selector==='string')parent.postMessage({type:'idk:hover',tag:data.tag.slice(0,40),selector:data.selector.slice(0,1200),text:typeof data.text==='string'?data.text.slice(0,120):''},'*')
   if(data.type==='idk:error'&&typeof data.message==='string'){
    const now=Date.now()
    if(now-errWindowStart>=1000){errWindowStart=now;errWindowCount=0}
    if(errTotal<50&&errWindowCount<20){
     errTotal++;errWindowCount++
     parent.postMessage({type:'idk:error',message:data.message.slice(0,400)},'*')
    }
   }
  }
 }
 parent.postMessage({type:'idk:ready'},'*')
</script>`
const shellEtag =
  '"' +
  createHash('sha256')
    .update(policy + '\0' + shell)
    .digest('hex')
    .slice(0, 16) +
  '"'

export function registerPreview(app: FastifyInstance) {
  app.get('/api/preview-shell', async (req, reply) => {
    reply
      .header('Content-Security-Policy', policy)
      .header('ETag', shellEtag)
      .header('Cache-Control', 'public, max-age=86400, stale-while-revalidate=604800')
    if (req.headers['if-none-match'] === shellEtag) {
      return reply.code(304).send()
    }
    return reply.type('text/html;charset=utf-8').send(shell)
  })
}
