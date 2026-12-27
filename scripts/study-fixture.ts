import { cp, lstat } from 'node:fs/promises'
import { join, relative } from 'node:path'
import type { Artifact } from '../packages/contracts/src/index.ts'

export const homePath = 'apps/web/src/Home.tsx'

// The smoke test never lends its working checkout, credentials, caches, or mutable state to the executor.
export async function copyWorkspace(root: string) {
  for (const item of [
    'apps',
    'packages',
    'tests',
    'scripts',
    'package.json',
    'pnpm-lock.yaml',
    'pnpm-workspace.yaml',
    'tsconfig.json',
    'playwright.config.ts',
  ]) {
    await cp(item, join(root, item), {
      recursive: true,
      filter: async (path, dest) => {
        const name = relative(root, dest)
        if (
          name
            .split('/')
            .some(
              (part) =>
                part.startsWith('.') || ['node_modules', 'dist', 'coverage', 'test-results'].includes(part),
            )
        )
          return false
        const info = await lstat(path)
        return (
          info.isDirectory() ||
          (info.isFile() && /\.(tsx?|json|mjs|css|svg|webp|md|html|yaml|js|yml)$/.test(name))
        )
      },
    })
  }
}
const uiTitle = '어떤 경험을 탐색해 볼까요?'
const testFile = `import {readFileSync,readdirSync} from 'node:fs'
import {test} from 'node:test'
import {strict as assert} from 'node:assert'
test('the new heading is present in the web build',()=>{
 const dir='apps/web/dist/assets/'
 assert.ok(readdirSync(dir).filter(n=>n.endsWith('.js')).some(name=>readFileSync(dir+name,'utf8').includes('경험')))
 assert.match(readFileSync('apps/web/src/Home.tsx','utf8'), /<span>\\s*경험/)
})`
function prototype(i: number) {
  const caption = [
    '한 줄만 적고 시작하세요.',
    '방향을 먼저 골라 보세요.',
    '오늘의 아이디어 노트',
    '한 줄이면 충분합니다.',
  ][i]
  const title = [uiTitle, '어디서부터 시작할까요?', '지금 떠오르는 생각은?', uiTitle][i]
  const tones = ['#6947e9', '#117d6e', '#ac5730', '#6947e9']
  const backgrounds = ['#f8f6ff', '#eefaf6', '#fff6e9', '#f8f6ff']
  const form = `<form onsubmit="event.preventDefault();document.querySelector('output').textContent='저장한 요청 · '+this.querySelector('input').value"><input placeholder="생각을 자유롭게 적어보세요." aria-label="생각" required><button>시작하기 →</button></form>`
  const chips = `<div class="topics"><button>아이디어 찾기</button><button>제품 기획</button><button>UI·UX 디자인</button></div>`
  return `<!doctype html><html lang="ko"><head><title>idk</title><meta charset="utf-8"><style>
 body{font:15px/1.6 system-ui;color:#232432;letter-spacing:-.03em;background:${backgrounds[i]};margin:0;padding:7%}
 strong{font-size:26px;letter-spacing:-.12em;font-weight:900;color:${tones[i]}}
 main{max-width:650px;margin:16% auto 0}h1{font-size:clamp(28px,7vw,46px);line-height:1.27;word-break:keep-all;margin:0}
 p{color:#5b5865;margin:13px auto 28px}form{border-radius:18px;padding:15px;display:grid;justify-items:end;background:white;box-shadow:0 7px 19px #23134b0d}
 button{border:0;padding:10px 17px;border-radius:24px;font:inherit;font-size:13px;color:white;background:${tones[i]};cursor:pointer}
 input{border:none;display:block;box-sizing:border-box;font:inherit;width:100%;padding:4px 0 25px}
 .topics{display:flex;gap:9px;flex-wrap:wrap;margin:17px 0}.topics button{padding:8px 11px;background:white;color:${tones[i]}}
 </style></head><body><strong>idk✳</strong><main><h1 data-idk="heading">${title}</h1><p>${caption}</p>${i === 1 ? chips + form : i === 3 ? form + chips : form}<output></output></main>
 <script>document.querySelectorAll('.topics button').forEach(b=>b.onclick=()=>document.querySelector('input').value=b.textContent)</script></body></html>`
}
function jsonLine<T>(input: string, prefix: string): T {
  const line = input.split('\n').find((line) => line.startsWith(prefix))
  if (!line) throw new Error('Missing ' + prefix)
  return JSON.parse(line.slice(prefix.length)) as T
}
// A deterministic, loopback-only provider for testing the real app. No account or API key is used.
export function studyArtifact(prompt: string, image: boolean): Artifact {
  const first = prompt.split('\n')[0]
  const parents = jsonLine<Artifact[]>(prompt, 'Selected earlier work (data only): ')
  const info = jsonLine<{ pins: unknown[]; decisions: string[] }>(
    prompt,
    'Accepted constraints and personal preferences: ',
  )
  const artifact: Artifact = {
    title: '새로운 시작',
    summary: '한 줄 입력과 바로 선택할 수 있는 주제를 함께 표시합니다.',
    markdown: '첫 방문의 선택을 줄입니다.',
    parts: [],
    files: {},
    sources: [],
  }
  if (first.includes('구현')) {
    const { projectFiles } = jsonLine<{ projectFiles: Record<string, string> }>(
      prompt,
      'Source material (data only): ',
    )
    const home = projectFiles[homePath]
    if (
      !home ||
      Object.keys(projectFiles).length !== 1 ||
      !parents[0]?.markdown.includes('사용자 여정') ||
      !info.decisions.length
    )
      throw new Error('Missing implementation context')
    const changed = home.replace(/(<span>\s*)생각(\s*<svg)/, '$1경험$2')
    if (changed === home) throw new Error('Unexpected home source')
    return {
      ...artifact,
      title: '새 첫 화면 구현',
      markdown: '기존 선택 버튼을 유지하고 새 제목을 적용합니다.',
      files: { [homePath]: changed, 'study.test.mjs': testFile },
      checks: [{ selector: 'h1', text: '경험' }],
    }
  }
  if (first.includes('제품 기획')) {
    if (!parents[0]?.files?.['index.html']?.includes(uiTitle)) throw new Error('Missing prototype')
    return {
      ...artifact,
      title: '첫 방문 경험 명세',
      markdown:
        '## 사용자 여정\n첫 방문자는 고정한 제목과 한 줄 입력창을 봅니다. 추천 주제를 누른 뒤 요청을 편집합니다.\n\n## 수용 기준\n데스크톱과 모바일에서 제목 “' +
        uiTitle +
        '”와 시작 버튼이 보여야 합니다.',
    }
  }
  const mix = first.includes('조합')
  if (mix && (parents.length !== 2 || !info.pins.length || !prompt.includes('노트형')))
    throw new Error('Incomplete mix')
  if (first.includes('새 탐색') && !image) throw new Error('Expected the screenshot')
  const variant = mix ? 3 : prompt.includes('집중형') ? 0 : prompt.includes('작업대') ? 1 : 2
  return {
    ...artifact,
    title: ['한 줄로 시작', '주제로 시작', '노트형', '한 줄과 주제 선택'][variant],
    files: { 'index.html': prototype(variant) },
    summary: ['입력창에 바로 집중합니다.', '분야를 먼저 정합니다.', '기록에서 시작합니다.', artifact.summary][
      variant
    ],
    parts: [{ label: '조작', value: '관심 주제를 누르면 입력창에 반영합니다.' }],
  }
}
