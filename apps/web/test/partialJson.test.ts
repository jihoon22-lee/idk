import assert from 'node:assert/strict'
import test from 'node:test'
import { extractPartialArtifact } from '../src/state/partialJson.ts'

test('extractPartialArtifact incrementally parses incomplete JSON strings and escapes', () => {
  assert.equal(extractPartialArtifact('plain markdown text without json'), null)

  const partial =
    '{"title":"주문 처리 \\"아키텍처\\"","summary":"핵심 흐름 요약\\n두 번째 줄","markdown":"## 개요\\n본문이 아직 작성 중\\'
  const res = extractPartialArtifact(partial)
  assert.ok(res)
  assert.equal(res.title, '주문 처리 "아키텍처"')
  assert.equal(res.summary, '핵심 흐름 요약\n두 번째 줄')
  assert.equal(res.markdown, '## 개요\n본문이 아직 작성 중')
})

test('extractPartialArtifact parses unicode escapes, diagram code, and partial slides', () => {
  const diagramStream =
    '```json\n{"title":"흐름도","summary":"\\uD55C\\uAE00 테스트","diagram":{"kind":"mermaid","code":"flowchart LR\\n  A --> B'
  const d = extractPartialArtifact(diagramStream)
  assert.ok(d)
  assert.equal(d.title, '흐름도')
  assert.equal(d.summary, '한글 테스트')
  assert.equal(d.diagramKind, 'mermaid')
  assert.equal(d.diagramCode, 'flowchart LR\n  A --> B')

  const slideStream =
    '{"title":"분기 리뷰","slides":[{"id":"s1","title":"표지","body":"요약 내용"},{"id":"s2","title":"지표","body":"성장률 +30%'
  const s = extractPartialArtifact(slideStream)
  assert.ok(s)
  assert.equal(s.slides?.length, 2)
  assert.equal(s.slides?.[0]?.title, '표지')
  assert.equal(s.slides?.[1]?.title, '지표')
  assert.equal(s.slides?.[1]?.body, '성장률 +30%')
})
