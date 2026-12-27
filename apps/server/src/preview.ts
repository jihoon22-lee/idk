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
 let picking=false,specific=false;
 window.addEventListener('message',({source,data})=>{
  if(source!==parent||!data)return;
  if(data.type==='idk:pick'){picking=!!data.active;specific=!!data.specific;document.documentElement.toggleAttribute('data-picking',picking)}
 })
 document.addEventListener('click',e=>{
   if(!picking){
     if(e.target.closest?.('a[href]')&&!e.target.closest('a').getAttribute('href').startsWith('#'))e.preventDefault()
     return
   }
   e.preventDefault();e.stopImmediatePropagation()
   const el=specific?e.target:e.target.closest('[data-idk]')||e.target
   if(!el?.tagName)return
   let chain=[],node=el
   while(node&&node.tagName!=='HTML'){
    if(node.id){chain.unshift('#'+CSS.escape(node.id));break}
    if(node.getAttribute('data-idk')){chain.unshift('[data-idk="'+CSS.escape(node.getAttribute('data-idk'))+'"]');break}
    chain.unshift(node.tagName.toLowerCase()+':nth-child('+(Array.from(node.parentElement.children).indexOf(node)+1)+')')
    node=node.parentElement
   }
   const copy=el.cloneNode(true)
   copy.querySelectorAll('script,style,textarea,object,iframe').forEach(n=>n.remove())
   for(const v of [copy,...copy.querySelectorAll('*')])for(const a of Array.from(v.attributes)){
    if(/^on|^value$|^src/i.test(a.name)||a.value.length>1024)v.removeAttribute(a.name)
   }
   parent.postMessage({type:'idk:element',selector:chain.join(' > ').slice(0,1200),html:copy.outerHTML.slice(0,15000),text:(copy.textContent||el.getAttribute('aria-label')||el.tagName).trim().slice(0,240)},'*')
 },true)
 document.addEventListener('submit',e=>e.preventDefault(),true)
})();
</script>`
const shell = `<!doctype html><meta charset=utf-8><title>idk preview</title>
<style>body,iframe{width:100%;height:100vh;margin:0;border:0;display:block;overflow:hidden}</style>
<iframe sandbox="allow-scripts allow-forms" title="결과물" referrerpolicy="no-referrer"></iframe>
<script>
 const frame=document.querySelector('iframe')
 let picking=false,specific=false,stage='default',loaded=false
 function configure(){
  frame.contentWindow.postMessage({type:'idk:pick',active:picking,specific},'*')
  frame.contentWindow.postMessage({type:'idk:state',state:stage},'*')
 }
 frame.onload=()=>{if(loaded)configure()}
 window.onmessage=({source,data})=>{
  if(!data)return
  if(source===parent&&parent!==window){
   if(data.type==='idk:load'&&typeof data.html==='string'){
    loaded=true
    const hook=${JSON.stringify(instrument).replaceAll('</script>', '<\\/script>')};
    const hasHead=/<head(\\s[^>]*|)>/i.test(data.html)
    frame.srcdoc=hasHead?data.html.replace(/<head(\\s[^>]*|)>/i,m=>m+hook):hook+data.html
   }
   if(data.type==='idk:pick'){picking=!!data.active;specific=!!data.specific;configure()}
   if(data.type==='idk:state'){stage=data.state;configure()}
  }
  if(source===frame.contentWindow&&data.type==='idk:element'&&picking)parent.postMessage(data,'*')
 }
 parent.postMessage({type:'idk:ready'},'*')
</script>`
export function registerPreview(app: FastifyInstance) {
  app.get('/api/preview-shell', async (_, reply) =>
    reply.header('Content-Security-Policy', policy).type('text/html;charset=utf-8').send(shell),
  )
}
