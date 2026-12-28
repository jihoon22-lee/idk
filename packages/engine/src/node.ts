import { jobSchema } from '@idk/contracts'
import type { Citation, Generation, Outcome, RunInput, StreamDelta } from '@idk/contracts'
import { configFromEnv as providerConfig, generate, listProviders } from '@idk/providers'
import {
  configFromEnv as executionConfig,
  createExecutor,
  destinationsFromEnv,
  publishBuild,
  type PublishApproval,
} from '@idk/execution'
import { estimateImageTokens, estimateTextTokens } from './index.ts'
import { readAttachment, search, site } from './material.ts'
import { artifactJsonSchema, createPrompt, readOutput, repeatedDirection } from './prompt.ts'
import { ensurePins, prepareMaterial } from './preservation.ts'
import { createHash } from 'node:crypto'

export type RunOptions = {
  approvePublish?: PublishApproval
  signal: AbortSignal
  log: (line: string) => void
  onStream?: (delta: StreamDelta) => void
  openRouterKey?: string
  userPrices?: Record<string, { input: number; output: number }>
}

export const MAX_OUTPUT_TOKENS = 32_768
export function defaultOutputTokens(format: Generation['format']): number {
  return format === 'code' || format === 'prototype' ? 16_384 : 8_192
}
export function ownerId(owner: string, project: string) {
  return createHash('sha256')
    .update(JSON.stringify([owner, project]))
    .digest('hex')
    .slice(0, 32)
}

export function validateIsolation(g: Generation) {
  if (g.via !== g.route.via) throw new Error('실행 위치가 일치하지 않습니다.')
  if (
    ['reset', 'keep', 'rethink'].includes(g.action) &&
    (g.context.length ||
      g.parents.length ||
      g.decisions.length ||
      g.excluded.length ||
      g.projectFiles ||
      g.uploads.length ||
      g.urls.length ||
      g.conversation?.length)
  )
    throw new Error('새 탐색에 이전 맥락이 포함됐습니다.')
  if (g.action === 'reset' && g.pins.length) throw new Error('새 탐색에 이전 맥락이 포함됐습니다.')
  if (g.action !== 'discuss' && g.conversation?.length) throw new Error('대화는 질문에만 포함됩니다.')
  if (g.action === 'other' && g.parents.length) throw new Error('새 방향에 기존 결과가 포함됐습니다.')
  if (g.projectFiles && (!g.sourceConsent || g.projectFiles.paths.length === 0))
    throw new Error('소스 전송 범위를 먼저 검토하세요.')
}

export function mergeParentCodeFiles(
  parents: Generation['parents'],
  generated: Record<string, string>,
  deletePaths: string[] = [],
): Record<string, string> {
  const merged: Record<string, string> = Object.create(null)
  for (const parent of parents) {
    for (const [path, value] of Object.entries(parent.files)) merged[path] = value
  }
  for (const path of deletePaths) delete merged[path]
  for (const [path, value] of Object.entries(generated)) merged[path] = value
  return merged
}
function quoteEstimate(inputTokens: number, outputTokens: number, price?: { input: number; output: number }) {
  return price ? (price.input * inputTokens + price.output * outputTokens) / 1e6 : undefined
}

export function createRuntime(env: NodeJS.ProcessEnv, mode: 'public' | 'personal' | 'paired') {
  const pub = mode === 'public'
  const local = !pub && env.IDK_DISABLE_LOCAL_BUILD !== '1'
  const ec = executionConfig(env)
  if (mode === 'paired') ec.destinations = destinationsFromEnv(env, ec)
  if (!local) ec.localRoots = []
  const executor = createExecutor(ec)
  const providers = (key?: string) =>
    providerConfig({
      ...(pub
        ? {
            IDK_OPENROUTER_MODELS: env.IDK_OPENROUTER_MODELS,
            IDK_OPENROUTER_PRICING: env.IDK_OPENROUTER_PRICING,
          }
        : env),
      ...(key ? { OPENROUTER_API_KEY: key } : {}),
    })
  const enabled = (key?: string) =>
    listProviders(providers(key))
      .filter((p) => !pub || p.id === 'openrouter')
      .map((p) => ({
        ...p,
        auth: p.id === 'openrouter' ? (key ? ('oauth' as const) : ('host' as const)) : undefined,
      }))
  const searchKey = pub ? undefined : env.IDK_BRAVE_SEARCH_KEY
  const info = (key?: string) => ({ providers: enabled(key), local, cloud: !!ec.cloud, search: !!searchKey })
  async function run(input: RunInput, options: RunOptions): Promise<Outcome> {
    const { user, project, uploads } = input
    const p = jobSchema.parse(input.payload)
    const owner = ownerId(user, project)
    const { log, signal } = options
    signal.throwIfAborted()
    const ex = { signal, onLog: log }
    if (p.kind === 'publish') {
      if (mode !== 'paired' || !options.approvePublish)
        throw new Error('개인 실행기에서 게시를 확인해 주세요.')
      const published = await publishBuild(
        ec,
        { owner, buildId: p.buildId, channel: p.channel, seal: p.seal },
        options.approvePublish,
        ex,
      )
      return { published }
    }
    if (p.kind === 'apply') {
      if (!local) throw new Error('공개 서버에서 로컬 변경을 적용할 수 없습니다.')
      const applied = await executor.apply({ owner, buildId: p.buildId, paths: p.paths }, ex)
      return { applied }
    }
    if (p.kind === 'build') {
      if (!local && (p.source?.kind === 'local' || p.location === 'local'))
        throw new Error('개인 실행기를 연결하거나 클라우드를 선택하세요.')
      if (p.location === 'cloud' && !p.cloudConsent) throw new Error('클라우드 전송 및 실행을 확인해 주세요.')
      const build = await executor.build(
        {
          owner,
          files: p.files,
          location: p.location,
          source: p.source,
          sourceDigest: p.sourceDigest,
          commands: p.commands,
          checks: p.checks,
          deletePaths: p.deletePaths,
          cloudConsent: p.cloudConsent,
        },
        ex,
      )
      return { build }
    }
    if (p.kind === 'inspect') {
      if (!local && p.source.kind !== 'github') throw new Error('로컬 폴더에는 개인 실행기가 필요합니다.')
      const { paths, digest, truncated } = await executor.inspectSource({ owner, source: p.source }, ex)
      return { inspect: { paths, digest, truncated } }
    }
    validateIsolation(p)
    const provider = enabled(options.openRouterKey).find((v) => v.id === p.route.provider && v.available)
    if (!provider || !provider.models.includes(p.route.model))
      throw new Error('선택한 모델에 연결할 수 없습니다. 연결 설정을 확인하세요.')
    if (p.route.provider === 'openrouter' && p.via === 'server' && p.route.auth !== provider.auth)
      throw new Error('OpenRouter 결제 계정 연결이 바뀌었습니다. 실행 설정에서 계정을 다시 선택하세요.')
    if (p.route.reasoning && !provider.capabilities.reasoning)
      throw new Error('선택한 실행기에서 추론 강도를 설정할 수 없습니다.')
    if ((p.limits.maxTokens || p.limits.maxCostUsd) && !provider.capabilities.tokenLimit)
      throw new Error(
        '이 실행기는 요청한 비용·토큰 상한을 보장하지 않습니다. 한도를 지원하는 모델을 선택하세요.',
      )
    if (uploads.length !== p.uploads.length) throw new Error('첨부 파일이 누락됐습니다.')
    const images: { data: string; mimeType: string }[] = []
    const documents: Record<string, string>[] = []
    const warnings: string[] = []
    for (const f of uploads) {
      if (/^image\//.test(f.mimeType)) {
        if (!provider.capabilities.images) throw new Error('선택한 모델은 이미지 입력을 지원하지 않습니다.')
        images.push({ mimeType: f.mimeType, data: f.data })
      } else {
        const doc = await readAttachment(f)
        documents.push(doc)
        if (doc.coverage === '부분 발췌')
          warnings.push(doc.name + ' 문서는 길이 제한으로 앞부분만 참고했습니다.')
      }
    }
    const projectFiles: Record<string, string> = Object.create(null)
    if (p.projectFiles) {
      const ctx = p.projectFiles
      if (!local && ctx.source.kind === 'local')
        throw new Error('개인 실행기로만 로컬 폴더를 읽을 수 있습니다.')
      const snap = await executor.inspectSource({ owner, source: ctx.source, paths: ctx.paths }, ex)
      if (ctx.digest !== snap.digest) throw new Error('원본이 변경됐습니다. 다시 확인해 주세요.')
      for (const path of ctx.paths) {
        if (!Object.hasOwn(snap.files, path))
          throw new Error('선택한 파일을 안전하게 읽을 수 없습니다. 입력 범위를 다시 선택하세요.')
        projectFiles[path] = snap.files[path]
      }
    }
    const pricing = provider.pricing?.[p.route.model]
    if (p.limits.maxCostUsd && !pricing) throw new Error('연결의 단가를 확인할 수 없습니다.')
    const material = prepareMaterial(p, projectFiles)
    const imageTokens = estimateImageTokens(images)
    const defaultOutput = defaultOutputTokens(p.format)
    function prepare(sources: Citation[]) {
      const { system, cachePrefix, prompt } = createPrompt(material.generation, {
        sources,
        documents,
        projectFiles: material.files,
      })
      const inputBytes =
        Buffer.byteLength(system) + Buffer.byteLength(cachePrefix) + Buffer.byteLength(prompt) + 512
      if (inputBytes > 900_000) throw new Error('요청이 너무 큽니다. 참조할 내용이나 파일을 줄여 주세요.')
      // Calibrated token estimate across text and images, plus framing margin.
      const inputTokens =
        estimateTextTokens(system) +
        estimateTextTokens(cachePrefix) +
        estimateTextTokens(prompt) +
        imageTokens +
        256
      let output = Math.min(
        MAX_OUTPUT_TOKENS,
        p.limits.maxTokens ? p.limits.maxTokens - inputTokens : defaultOutput,
      )
      if (output < 256) throw new Error('입력을 포함한 토큰 예산이 부족합니다.')
      if (p.limits.maxCostUsd && pricing) {
        if (pricing.output > 0)
          output = Math.min(
            output,
            Math.floor((p.limits.maxCostUsd * 1e6 - pricing.input * inputTokens) / pricing.output),
          )
        if (output < 256 || quoteEstimate(inputTokens, output, pricing)! > p.limits.maxCostUsd)
          throw new Error('입력과 최소 출력을 합친 비용이 상한을 초과합니다.')
      }
      return { system, cachePrefix, prompt, output }
    }
    // Reject invalid inputs and impossible budgets before contacting research services.
    if (p.search && !searchKey) throw new Error('이 실행기에 검색 키가 설정되지 않았습니다.')
    if (p.urls.length || p.search) prepare([])
    const sources: Citation[] = []
    for (const url of p.urls) {
      log('참고 페이지 확인 · ' + new URL(url).hostname)
      try {
        sources.push(await site(url, AbortSignal.any([signal, AbortSignal.timeout(12000)])))
      } catch {
        signal.throwIfAborted()
        warnings.push(new URL(url).hostname + ' 페이지 확인 불가')
      }
    }
    if (p.search) {
      if (!searchKey) throw new Error('이 실행기에 검색 키가 설정되지 않았습니다.')
      log('사용자가 선택한 웹 검색 실행')
      const results = await search(p.goal, searchKey, AbortSignal.any([signal, AbortSignal.timeout(20000)]))
      sources.push(...results)
      warnings.push('검색 결과 요약을 참고했습니다. 원문에서 다시 확인하세요.')
    }
    if ((p.search || p.urls.length) && !sources.length)
      throw new Error('요청한 출처를 확인하지 못해 모델 호출을 보류했습니다.')
    // A selected research artifact can carry forward its verified reference list.
    const verified = [...sources]
    for (const parent of p.parents)
      for (const source of parent.sources ?? []) {
        if (!verified.some((s) => s.url === source.url)) verified.push(source)
      }
    const { system, cachePrefix, prompt, output } = prepare(sources)
    signal.throwIfAborted()
    log('선택한 실행기로 요청 전송')
    const cacheKey =
      'idk-' +
      createHash('sha256')
        .update(JSON.stringify([owner, p.explorationId]))
        .digest('hex')
        .slice(0, 32)
    let last = 0
    let total = 0
    let pendingText = ''
    let pendingReasoning = ''
    let flushTimer: NodeJS.Timeout | undefined
    const flushStream = () => {
      if (flushTimer) {
        clearTimeout(flushTimer)
        flushTimer = undefined
      }
      if (!options.onStream || (!pendingText && !pendingReasoning)) return
      const delta: StreamDelta = {}
      if (pendingText) {
        delta.text = pendingText
        pendingText = ''
      }
      if (pendingReasoning) {
        delta.reasoning = pendingReasoning
        pendingReasoning = ''
      }
      options.onStream(delta)
    }
    const scheduleFlush = () => {
      if (!options.onStream || flushTimer) return
      flushTimer = setTimeout(flushStream, 120)
      flushTimer.unref()
    }
    let response
    try {
      response = await generate(
        providers(options.openRouterKey),
        {
          provider: p.route.provider,
          model: p.route.model,
          reasoning: p.route.reasoning,
          prompt,
          cachePrefix,
          cacheKey,
          system,
          schema: provider.capabilities.structuredOutput ? artifactJsonSchema(p.format, p.action) : undefined,
          images: images.length ? images : undefined,
          maxTokens: provider.capabilities.tokenLimit ? output : undefined,
        },
        {
          signal,
          onDelta: (t) => {
            total += t.length
            if (Date.now() - last > 2500) {
              last = Date.now()
              log('결과 수신 중 · ' + total.toLocaleString() + '자')
            }
            if (options.onStream && t) {
              pendingText += t
              scheduleFlush()
            }
          },
          onReasoningDelta: (t) => {
            if (options.onStream && t) {
              pendingReasoning += t
              scheduleFlush()
            }
          },
        },
      )
      signal.throwIfAborted()
      flushStream()
    } finally {
      if (flushTimer) {
        clearTimeout(flushTimer)
        flushTimer = undefined
      }
    }
    const parsed = readOutput(response.text, p.format, verified, p.action)
    parsed.artifact = material.restore(parsed.artifact)
    if (p.format === 'code' && p.parents.some((parent) => Object.keys(parent.files).length > 0))
      parsed.artifact.files = mergeParentCodeFiles(p.parents, parsed.artifact.files, parsed.deletePaths)
    const checked =
      p.action === 'discuss' || p.action === 'propose'
        ? { artifact: { ...parsed.artifact, files: {} }, warnings: [], pinStatuses: [] }
        : ensurePins(p, parsed.artifact)
    const duplicate = p.action !== 'discuss' && repeatedDirection(p, checked.artifact)
    if (duplicate)
      throw new Error(
        '이전에 제외한 방향과 같은 결과입니다. 이번 결과는 제외하고 관점을 바꾸어 다시 탐색하세요.',
      )
    log('결과 형식 확인 완료')
    return {
      artifact: checked.artifact,
      model: response.model ?? p.route.model,
      usage: response.usage,
      warnings: [...warnings, ...parsed.warnings, ...checked.warnings],
      pinStatuses: checked.pinStatuses,
      sourceDigest: p.projectFiles?.digest,
    }
  }
  async function archive(user: string, project: string, buildId: string, signal: AbortSignal) {
    return executor.archive({ owner: ownerId(user, project), buildId }, { signal })
  }
  return { run, archive, info }
}
