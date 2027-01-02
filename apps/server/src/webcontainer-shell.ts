import type { FastifyInstance } from 'fastify'

// Dedicated COOP/COEP-isolated shell strictly for opt-in browser WebContainers preview.
// NEVER apply COOP/COEP globally in guard.ts so OpenRouter OAuth popups and standard
// previews keep working without cross-origin embedder breakage.
const webContainerPolicy = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' blob:",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "connect-src 'self' https://*.webcontainer.io https://*.stackblitz.io",
  "worker-src 'self' blob:",
  "frame-ancestors 'self'",
  "object-src 'none'",
  "base-uri 'none'",
].join('; ')

const disabledHtml = `<!doctype html><meta charset=utf-8><title>WebContainers Disabled</title>
<style>body{font-family:system-ui,sans-serif;margin:0;padding:24px;color:#4e4b5c;background:#f7f7fb;line-height:1.5}</style>
<strong>브라우저 WebContainers 미리보기가 꺼져 있습니다.</strong>
<p>서버 환경변수 <code>IDK_ENABLE_WEBCONTAINERS=1</code>을 설정한 개인 환경에서만 활성화됩니다.</p>`

const enabledHtml = `<!doctype html><meta charset=utf-8><title>idk WebContainer Shell</title>
<style>body{font-family:system-ui,sans-serif;margin:0;padding:16px;color:#1f1e29;background:#fff}</style>
<div id="wc-status" role="status">격리된 WebContainer 셸이 준비되었습니다.</div>
<script>
window.addEventListener('message',({source,data})=>{
  if(source!==parent||!data||typeof data!=='object')return;
  if(data.type==='wc:mount'){
    const count=data.files&&typeof data.files==='object'?Object.keys(data.files).length:0;
    const el=document.getElementById('wc-status');
    if(el)el.textContent='가상 파일 '+count+'개 마운트 요청됨 (@webcontainer/api 설치 환경에서 실행)';
    parent.postMessage({type:'wc:ready',count},'*');
  }
});
parent.postMessage({type:'wc:shell-ready'},'*');
</script>`

export function registerWebContainerShell(app: FastifyInstance, env: NodeJS.ProcessEnv = process.env) {
  const enabled = env.IDK_ENABLE_WEBCONTAINERS === '1'
  app.get('/api/webcontainer-shell', async (_req, reply) => {
    reply
      .header('Cross-Origin-Opener-Policy', 'same-origin')
      .header('Cross-Origin-Embedder-Policy', 'credentialless')
      .header('Content-Security-Policy', webContainerPolicy)
      .header('Cache-Control', 'no-store')
    return reply.type('text/html;charset=utf-8').send(enabled ? enabledHtml : disabledHtml)
  })
}
