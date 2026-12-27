import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Artifact, Constraint, Generation } from '@idk/contracts'
import { prepareMaterial, ensurePins } from '../src/preservation.ts'

const route = { via: 'runner' as const, provider: 'compatible', model: 'fixture' }
function request(pins: Constraint[] = [], patch: Partial<Generation> = {}): Generation {
  return {
    version: 1,
    kind: 'generate',
    ticket: 'fixture',
    explorationId: 'round',
    via: route.via,
    route,
    limits: { timeoutSec: 5 },
    goal: '예시',
    change: '다시',
    action: 'refine',
    format: 'prototype',
    role: 'designer',
    angle: '시안',
    strategy: 'single',
    count: 1,
    decisions: [],
    excluded: [],
    context: [],
    parents: [],
    pins,
    urls: [],
    uploads: [],
    search: false,
    ...patch,
  }
}
function artifact(html?: string, fields: Partial<Artifact> = {}): Artifact {
  return {
    title: '예시',
    summary: '요약',
    markdown: '본문',
    parts: [],
    sources: [],
    files: html ? { 'index.html': html } : {},
    ...fields,
  }
}
function pin(selector: string, html: string, file = 'index.html'): Constraint {
  return {
    id: selector,
    label: '화면 요소',
    value: selector,
    candidateId: 'a',
    element: { selector, html, file },
  }
}
function parent(files: Artifact['files'], markdown = '본문') {
  return { id: 'a', title: '시안', summary: '요약', markdown, files }
}
const png = 'data:image/png;base64,' + 'A'.repeat(402) + '=='
const svg = 'DATA:image/svg+xml;charset=utf-8;BASE64,' + 'B'.repeat(403) + '='
const file = '<img src="' + png + '">'
const css = '.hero { background-image:url(' + svg + ') }'

test('image references round-trip across parents, shared sources, pins, stylesheet and markdown', () => {
  const input = request([pin('#hero', '<div style="background:url(' + svg + ')" id="hero"></div>')], {
    parents: [parent({ 'index.html': file }, '![](' + png + ')'), parent({ 'style.css': css })],
  })
  const sources = { 'hero.html': file, 'style.css': css, 'README.md': 'data:image/png;base64,AA==' }
  const original = structuredClone({ input, sources })
  const { generation, files, restore } = prepareMaterial(input, sources)
  assert.deepEqual({ input, sources }, original)
  assert.ok(!JSON.stringify(generation).includes('base64'))
  assert.ok(!JSON.stringify(generation).includes('BASE64'))
  const marker = files['hero.html'].match(/idk-asset:[A-Za-z0-9_-]+/)?.[0]
  assert.ok(marker)
  assert.equal(generation.parents[0].files['index.html'], files['hero.html'])
  assert.equal(generation.parents[0].markdown, '![](' + marker + ')')
  assert.equal(files['README.md'], sources['README.md'])
  assert.ok(!files['style.css'].includes(marker))
  const answer = artifact(undefined, { files, markdown: '![](' + marker + ')' })
  const expected = artifact(undefined, { files: sources, markdown: '![](' + png + ')' })
  assert.deepEqual(restore(answer), expected)
  assert.deepEqual(restore(answer), expected)
  assert.equal(answer.files['hero.html'], files['hero.html'])
  assert.ok(!answer.markdown.includes('base64'))
})

test('references are private to one request and cannot hijack literal text or resolve an unknown image', () => {
  const g = request()
  const first = prepareMaterial(g, { source: png })
  const marker = first.files.source
  const second = prepareMaterial(g, { source: svg })
  assert.throws(() => second.restore(artifact(marker)), /식별자/)
  const same = prepareMaterial(g, { source: png, example: marker })
  assert.notEqual(same.files.source, marker)
  assert.equal(
    same.restore(artifact(same.files.source + ' ' + marker)).files['index.html'],
    png + ' ' + marker,
  )
  assert.throws(() => first.restore(artifact('idk-asset:broken')), /보류/)
})

test('long wrapped base64 stays byte-exact, including original line endings', () => {
  const uri = 'data:image/webp;base64,' + Array(8).fill('A'.repeat(76)).join('\r\n  ') + '=='
  const sample = '<img src="' + uri + '">'
  const result = prepareMaterial(request(), { sample })
  assert.doesNotMatch(result.files.sample, /base64/)
  assert.equal(result.restore(artifact(result.files.sample)).files['index.html'], sample)
})

test('material limits reject repeated image expansion and excessive file counts before allocation', () => {
  const { files, restore } = prepareMaterial(request(), {
    main: 'data:image/png;base64,' + 'A'.repeat(100000),
  })
  assert.throws(() => restore(artifact(Array(17).fill(files.main).join(' '))), /크기/)
  assert.throws(() => restore(artifact(undefined, { markdown: Array(4).fill(files.main).join(' ') })), /크기/)
  assert.throws(
    () =>
      prepareMaterial(
        request(),
        Object.fromEntries(Array.from({ length: 181 }, (_, n) => ['file' + n, 'a'])),
      ),
    /크기/,
  )
  assert.throws(() => prepareMaterial(request(), { file: 'x'.repeat(1_500_001) }), /크기/)
})

test('a matching pin leaves all surrounding source bytes, input values and event handlers untouched', () => {
  const html = '<!doctype html>\n<input  id=name value="existing" class="original" oninput="save(this)">\n'
  const a = artifact(html)
  const result = ensurePins(request([pin('#name', '<input class="original" id="name">')]), a)
  assert.deepEqual(result, { artifact: a, warnings: [] })
})

test('only changed text ranges are restored while inline behavior and scripts survive', () => {
  const html =
    '<!doctype html>\n<html><head><title>새 제목</title></head><body>\n' +
    '<button onclick="handle(1)" data-idk="save">취소 <b>변경</b><script>let k=1&&2;</script><img src="photo" alt="아이콘"></button>' +
    '<p>다른 곳의 취소</p><script>document.querySelector("button").disabled=false</script></body></html>'
  const snap = '<button data-idk="save">저장 <b>A &amp; B</b><img alt="아이콘"></button>'
  const g = request([pin('[data-idk="save"]', snap)])
  const a = artifact(html)
  const changed = ensurePins(g, a)
  assert.equal(a.files['index.html'], html)
  assert.equal(changed.artifact.files['index.html'], html.replace('취소 <b>변경', '저장 <b>A &amp; B'))
  assert.match(changed.warnings.join(' '), /복원/)
  const checked = ensurePins(g, changed.artifact).warnings.join(' ')
  assert.doesNotMatch(checked, /복원/)
  assert.match(checked, /정적 HTML/)
  assert.match(checked, /미디어/)
})

test('changed attributes and simple nested markup are repaired without overwriting current handlers', () => {
  const html = '<main>before<button id="send" onclick="send()" class="changed">제출</button>after</main>'
  const snap = '<button id="send" class="original"><strong>전송</strong>하기</button>'
  const { artifact: a, warnings } = ensurePins(request([pin('#send', snap)]), artifact(html))
  assert.match(a.files['index.html'], /^<main>before<button .*class="original"/)
  assert.match(a.files['index.html'], /onclick="send\(\)"/)
  assert.match(a.files['index.html'], /><strong>전송<\/strong>하기<\/button>after<\/main>$/)
  assert.equal(warnings.length, 1)
})

test('several files and an escaped ID or positional preview path each resolve exactly once', () => {
  const g = request(
    [
      pin('body:nth-child(2) > section:nth-child(1) > p:nth-child(2)', '<p>복원</p>'),
      pin('#nav\\:back', '<a id="nav:back">처음으로</a>', 'view.htm'),
    ],
    { format: 'code' },
  )
  const a = artifact(undefined, {
    files: {
      'index.html': '<html><head></head><body><section><p>처음</p><p>다음</p></section></body></html>',
      'view.htm': '<a id="nav:back">돌아가기</a>',
      'app.js': 'let a="다음"',
    },
  })
  const result = ensurePins(g, a)
  assert.equal(result.artifact.files['index.html'], a.files['index.html'].replace('다음', '복원'))
  assert.equal(result.artifact.files['view.htm'], '<a id="nav:back">처음으로</a>')
  assert.equal(result.artifact.files['app.js'], a.files['app.js'])
  assert.equal(result.warnings.length, 2)
})

test('a browser-inserted body can anchor a path through a full-page HTML fragment', () => {
  const html = '<!doctype html><meta charset="utf-8"><style>h1{color:red}</style><main><h1>변경</h1></main>'
  const p = pin('body:nth-child(2) > main:nth-child(1) > h1:nth-child(1)', '<h1>원본</h1>')
  assert.equal(
    ensurePins(request([p]), artifact(html)).artifact.files['index.html'],
    html.replace('변경', '원본'),
  )
})

test('a new event target is not removed from a restored element', () => {
  const html =
    '<button data-idk="act" id="appEvent" data-hotkey="enter" class="new">삭제</button><script>document.getElementById("appEvent").onclick=save</script>'
  const p = pin('[data-idk="act"]', '<button data-idk="act" class="base">저장</button>')
  const result = ensurePins(request([p]), artifact(html)).artifact.files['index.html']
  assert.match(result, /id="appEvent"/)
  assert.match(result, /data-hotkey="enter"/)
  assert.match(result, /class="base"/)
  assert.match(result, />저장<\/button>/)
  assert.ok(result.endsWith(html.slice(html.indexOf('<script>'))))
})

test('overlapping pins must agree and are rechecked after restoration', () => {
  const a = artifact('<div id="box"><span class="text">다른 내용</span></div>')
  const outer = pin('#box', '<div id="box"><span class="text">중요</span></div>')
  const inner = pin('.text', '<span class="text">중요</span>')
  const fixed = ensurePins(request([outer, inner]), a)
  assert.equal(fixed.artifact.files['index.html'], outer.element?.html)
  assert.throws(() => ensurePins(request([outer, pin('.text', '<span class="text">상충</span>')]), a), /충돌/)
})

test('missing, ambiguous, truncated and behavior-destroying edits are held, never claimed restored', () => {
  const g = request([pin('#x', '<p id="x">중요</p>')])
  assert.throws(() => ensurePins(g, artifact()), /파일/)
  assert.throws(() => ensurePins(g, artifact('<p>삭제</p>')), /찾을 수 없/)
  assert.throws(() => ensurePins(g, artifact('<p id=x>a</p><p id=x>b</p>')), /여러 요소/)
  assert.throws(() => ensurePins(g, artifact('<p id=x><button onclick="save()">저장</button></p>')), /동작/)
  assert.throws(() => ensurePins(request([pin('#x', '<p id=x>잘림')]), artifact('<p id=x>현재</p>')), /보류/)
  assert.throws(
    () => ensurePins(request([pin('#x,#y', '<p id=x>여럿</p>')]), artifact('<p id=x>현재</p>')),
    /선택자/,
  )
  assert.throws(
    () =>
      ensurePins(request([pin('#x', '<p id=x>' + 'a'.repeat(30000) + '</p>')]), artifact('<p id=x>현재</p>')),
    /크기/,
  )
  assert.throws(() => ensurePins(request(Array(51).fill(g.pins[0])), artifact('<p id=x>현재</p>')), /크기/)
})

test('JS-only rendering and output-format changes are explicitly reported as unverified', () => {
  const pins = [pin('#x', '<h1 id="x">제목</h1>')]
  const dynamic = artifact(
    '<!doctype html><html><head><title>앱</title></head><body><div id="root"></div><script src="/main.js"></script></body></html>',
  )
  const result = ensurePins(request(pins), dynamic)
  assert.deepEqual(result.artifact, dynamic)
  assert.match(result.warnings.join(' '), /스크립트.*확인할 수 없/)
  const mount = pin('#root', '<div id="root"><h1>제목</h1></div>')
  const shell = ensurePins(request([mount]), dynamic)
  assert.deepEqual(shell.artifact, dynamic)
  assert.match(shell.warnings.join(' '), /스크립트.*확인할 수 없/)
  for (const format of ['plan', 'code'] as const) {
    const out = ensurePins(
      request(pins, { format }),
      artifact(undefined, { files: { 'main.tsx': '<h1 />' } }),
    )
    assert.match(out.warnings.join(' '), /형식/)
  }
})

test('pinned document excerpts remain in rendered text and cannot move into a summary or private comment', () => {
  const phrase = '첫 문장 그대로.'
  const pins = [{ id: 'pin', candidateId: 'a', label: '문장', value: phrase }]
  const g = request(pins, { format: 'document', parents: [parent({}, '원래 ' + phrase)] })
  assert.deepEqual(
    ensurePins(g, artifact(undefined, { markdown: '**첫 문장** 그대로. 다음 문장' })).warnings,
    [],
  )
  for (const markdown of [
    '첫 문장 변경.',
    '<!-- 첫 문장 그대로. -->',
    '[링크](https://idk.test "첫 문장 그대로.")',
  ]) {
    assert.throws(() => ensurePins(g, artifact(undefined, { summary: phrase, markdown })), /문장/)
  }
  const result = ensurePins(request(pins, { format: 'code' }), artifact())
  assert.match(result.warnings.join(' '), /문장/)
})

test('document checks accept rendered links and entity text but ignore invisible link destinations', () => {
  const pins = [{ id: 'pin', label: '문장', value: 'A & B를 열기.' }]
  const g = request(pins, { format: 'document' })
  const text = artifact(undefined, { markdown: 'A &amp; *B*를 [열기](https://example.com).' })
  assert.deepEqual(ensurePins(g, text), { artifact: text, warnings: [] })
  const uri = request([{ ...pins[0], value: 'https://example.com' }], { format: 'document' })
  assert.throws(() => ensurePins(uri, text), /문장/)
})
