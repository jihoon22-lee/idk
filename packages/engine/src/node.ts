import { PostProviderError, PreflightError, jobSchema, supportsImageModel } from '@idk/contracts'
import type {
  Artifact,
  Citation,
  Generation,
  Outcome,
  ProbeResult,
  RunInput,
  StreamDelta,
} from '@idk/contracts'
import {
  configFromEnv as providerConfig,
  generate,
  listProviders,
  probe,
  refreshProviderCatalog,
} from '@idk/providers'
import {
  assertCloudSandboxConfigured,
  buildRaceSlotResult,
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

const PREPROCESS_TTL_MS = 5 * 60_000
const PREPROCESS_MAX_ENTRIES = 128

type CachedAttachment = Awaited<ReturnType<typeof readAttachment>>
type CachedEntry<T> = { expiresAt: number; value: T }

const attachmentCache = new Map<string, CachedEntry<CachedAttachment>>()
const attachmentInFlight = new Map<string, Promise<CachedAttachment>>()
const urlCache = new Map<string, CachedEntry<Citation>>()
const urlInFlight = new Map<string, Promise<Citation>>()
const searchCache = new Map<string, CachedEntry<Citation[]>>()
const searchInFlight = new Map<string, Promise<Citation[]>>()

export function clearPreprocessCache() {
  attachmentCache.clear()
  attachmentInFlight.clear()
  urlCache.clear()
  urlInFlight.clear()
  searchCache.clear()
  searchInFlight.clear()
}

function cacheGet<T>(map: Map<string, CachedEntry<T>>, key: string): T | undefined {
  const hit = map.get(key)
  if (!hit) return undefined
  if (hit.expiresAt <= Date.now()) {
    map.delete(key)
    return undefined
  }
  map.delete(key)
  map.set(key, hit)
  return hit.value
}

function cacheSet<T>(map: Map<string, CachedEntry<T>>, key: string, value: T) {
  if (map.has(key)) map.delete(key)
  while (map.size >= PREPROCESS_MAX_ENTRIES) {
    const oldest = map.keys().next().value
    if (oldest === undefined) break
    map.delete(oldest)
  }
  map.set(key, { expiresAt: Date.now() + PREPROCESS_TTL_MS, value })
}

async function cachedSingleflight<T>(
  cache: Map<string, CachedEntry<T>>,
  inFlight: Map<string, Promise<T>>,
  key: string,
  loader: () => Promise<T>,
  clone: (value: T) => T,
): Promise<T> {
  const hit = cacheGet(cache, key)
  if (hit !== undefined) return clone(hit)
  let pending = inFlight.get(key)
  if (!pending) {
    pending = loader()
      .then((value) => {
        cacheSet(cache, key, clone(value))
        return value
      })
      .finally(() => {
        inFlight.delete(key)
      })
    inFlight.set(key, pending)
  }
  return clone(await pending)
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
      g.conversation?.length ||
      g.mcpResources?.length ||
      g.acceptedCritiques?.length)
  )
    throw new Error('새 탐색에 이전 맥락이 포함됐습니다.')
  if (g.action === 'reset' && g.pins.length) throw new Error('새 탐색에 이전 맥락이 포함됐습니다.')
  if (g.action !== 'discuss' && g.conversation?.length) throw new Error('대화는 질문에만 포함됩니다.')
  if (g.action === 'other' && g.parents.length) throw new Error('새 방향에 기존 결과가 포함됐습니다.')
  if (g.projectFiles && (!g.sourceConsent || g.projectFiles.paths.length === 0))
    throw new Error('소스 전송 범위를 먼저 검토하세요.')
  if (g.action !== 'synthesize' && g.acceptedCritiques?.length)
    throw new Error('승인된 비평 항목은 합성 실행에만 포함됩니다.')
  if (g.knownHypotheses?.length) {
    const blocked = g.knownHypotheses.filter((h) => h.status === 'pending' || h.status === 'dismissed')
    const norm = (s: string) => s.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim()
    const injected = [...g.context, ...g.decisions].map(norm)
    for (const hyp of blocked) {
      const target = norm(hyp.statement)
      if (target && injected.some((entry) => entry === target || entry.includes(target))) {
        throw new Error('미승인 또는 무시된 선호 가설은 프롬프트에 포함할 수 없습니다.')
      }
    }
  }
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
  const catalogCache = new Map<string, { expiresAt: number; config: ReturnType<typeof providerConfig> }>()
  const catalogCacheKey = (key?: string) =>
    key ? createHash('sha256').update(key).digest('hex').slice(0, 16) : 'host'
  const baseProviders = (key?: string) =>
    providerConfig({
      ...(pub
        ? {
            IDK_OPENROUTER_MODELS: env.IDK_OPENROUTER_MODELS,
            IDK_OPENROUTER_PRICING: env.IDK_OPENROUTER_PRICING,
          }
        : env),
      ...(key ? { OPENROUTER_API_KEY: key } : {}),
    })
  const providers = (key?: string) => {
    const ck = catalogCacheKey(key)
    const hit = catalogCache.get(ck)
    if (hit && hit.expiresAt > Date.now()) return hit.config
    if (hit) catalogCache.delete(ck)
    return baseProviders(key)
  }
  const enabledFrom = (cfg: ReturnType<typeof providerConfig>, key?: string) =>
    listProviders(cfg)
      .filter((p) => !pub || p.id === 'openrouter')
      .map((p) => ({
        ...p,
        auth: p.id === 'openrouter' ? (key ? ('oauth' as const) : ('host' as const)) : undefined,
      }))
  const enabled = (key?: string) => enabledFrom(providers(key), key)
  const searchKey = pub ? undefined : env.IDK_BRAVE_SEARCH_KEY
  const buildInfo = (list: ReturnType<typeof enabled>) => ({
    providers: list,
    local,
    cloud: !!ec.cloud,
    search: !!searchKey || list.some((p) => p.available && p.capabilities.webSearch),
  })
  const info = (key?: string) => buildInfo(enabled(key))
  async function refreshInfo(key?: string, signal?: AbortSignal) {
    const base = baseProviders(key)
    if (env.IDK_DISABLE_CATALOG_DISCOVERY === '1') return buildInfo(enabledFrom(base, key))
    const refreshed = await refreshProviderCatalog(base, signal)
    const ck = catalogCacheKey(key)
    if (catalogCache.size >= 32 && !catalogCache.has(ck)) {
      const oldest = catalogCache.keys().next().value
      if (oldest !== undefined) catalogCache.delete(oldest)
    }
    catalogCache.set(ck, { expiresAt: Date.now() + 5 * 60_000, config: refreshed })
    return buildInfo(enabledFrom(refreshed, key))
  }
  async function probeProvider(providerId: string, key?: string, signal?: AbortSignal): Promise<ProbeResult> {
    return probe(providers(key), providerId, signal)
  }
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
        { owner, buildId: p.buildId, channel: p.channel, seal: p.seal, gitMode: p.gitMode },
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
          captureStates: p.captureStates,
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
    if (p.kind === 'race') {
      if (mode !== 'paired' || env.IDK_ENABLE_WORKTREE_RACE !== '1') {
        throw new PreflightError(
          '병렬 Git 워크트리 레이스는 IDK_ENABLE_WORKTREE_RACE=1이 설정된 개인 실행기에서만 허용됩니다.',
        )
      }
      if (p.sandbox !== 'docker') {
        assertCloudSandboxConfigured(p.sandbox, env)
      }
      log(`병렬 워크트리 레이스 준비 · ${p.slots.length}개 슬롯 (${p.sandbox})`)
      const slots = p.slots.map((slot, idx) =>
        buildRaceSlotResult(
          {
            candidateId: slot.candidateId,
            label: String.fromCharCode(65 + idx),
            status: 'unknown',
            diff: '',
            changedPaths: [],
            checks: [
              {
                name: 'race-slot',
                status: 'unknown',
                detail: '로컬 워크트리 레이스 실행 준비 완료 (하네스 루프는 실행기 설정 필요)',
              },
            ],
            cleanup: 'passed',
          },
          true,
        ),
      )
      return { race: { raceId: p.ticket, slots, cleanup: 'passed' } }
    }
    try {
      validateIsolation(p)
    } catch (err) {
      throw new PreflightError(err instanceof Error ? err.message : '요청 격리 조건을 위반했습니다.')
    }
    const provider = enabled(options.openRouterKey).find((v) => v.id === p.route.provider && v.available)
    if (!provider || !provider.models.includes(p.route.model))
      throw new PreflightError('선택한 모델에 연결할 수 없습니다. 연결 설정을 확인하세요.')
    if (p.route.provider === 'openrouter' && p.via === 'server' && p.route.auth !== provider.auth)
      throw new PreflightError(
        'OpenRouter 결제 계정 연결이 바뀌었습니다. 실행 설정에서 계정을 다시 선택하세요.',
      )
    if (p.route.reasoning && !provider.capabilities.reasoning)
      throw new PreflightError('선택한 실행기에서 추론 강도를 설정할 수 없습니다.')
    if ((p.limits.maxTokens || p.limits.maxCostUsd) && !provider.capabilities.tokenLimit)
      throw new PreflightError(
        '이 실행기는 요청한 비용·토큰 상한을 보장하지 않습니다. 한도를 지원하는 모델을 선택하세요.',
      )
    if (uploads.length !== p.uploads.length) throw new PreflightError('첨부 파일이 누락됐습니다.')
    const images: { data: string; mimeType: string }[] = []
    const documents: Record<string, string>[] = []
    const warnings: string[] = []
    const docUploads: RunInput['uploads'][number][] = []
    for (const f of uploads) {
      if (/^image\//.test(f.mimeType)) {
        if (!provider.capabilities.images)
          throw new PreflightError('선택한 모델은 이미지 입력을 지원하지 않습니다.')
        images.push({ mimeType: f.mimeType, data: f.data })
      } else {
        docUploads.push(f)
      }
    }
    const parsedDocs = await Promise.all(
      docUploads.map(async (f) => {
        const key =
          'att:' +
          owner +
          ':' +
          createHash('sha256')
            .update(f.name)
            .update('\0')
            .update(f.mimeType ?? '')
            .update('\0')
            .update(f.data)
            .digest('hex')
        try {
          return await cachedSingleflight(
            attachmentCache,
            attachmentInFlight,
            key,
            () => readAttachment(f),
            (d) => ({ ...d }),
          )
        } catch (err) {
          throw new PreflightError(err instanceof Error ? err.message : '첨부 문서를 읽을 수 없습니다.')
        }
      }),
    )
    for (const doc of parsedDocs) {
      documents.push({
        name: doc.name,
        text: doc.text,
        coverage: doc.coverage,
        ...(doc.scanned ? { scanned: 'true' } : {}),
      })
      if (doc.coverage === '부분 발췌')
        warnings.push(doc.name + ' 문서는 길이 제한으로 앞부분만 참고했습니다.')
      if (doc.scanned)
        warnings.push(
          doc.name + ' 문서는 스캔된 PDF로 보입니다. 페이지를 이미지로 첨부하거나 비전 모델을 권장합니다.',
        )
    }
    const projectFiles: Record<string, string> = Object.create(null)
    if (p.projectFiles) {
      const ctx = p.projectFiles
      if (!local && ctx.source.kind === 'local')
        throw new PreflightError('개인 실행기로만 로컬 폴더를 읽을 수 있습니다.')
      let snap: Awaited<ReturnType<typeof executor.inspectSource>>
      try {
        snap = await executor.inspectSource({ owner, source: ctx.source, paths: ctx.paths }, ex)
      } catch (err) {
        throw new PreflightError(err instanceof Error ? err.message : '원본 파일을 읽을 수 없습니다.')
      }
      if (ctx.digest !== snap.digest) throw new PreflightError('원본이 변경됐습니다. 다시 확인해 주세요.')
      for (const path of ctx.paths) {
        if (!Object.hasOwn(snap.files, path))
          throw new PreflightError('선택한 파일을 안전하게 읽을 수 없습니다. 입력 범위를 다시 선택하세요.')
        projectFiles[path] = snap.files[path]
      }
    }
    const pricing = provider.pricing?.[p.route.model]
    if (p.limits.maxCostUsd && !pricing) throw new PreflightError('연결의 단가를 확인할 수 없습니다.')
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
      if (inputBytes > 900_000)
        throw new PreflightError('요청이 너무 큽니다. 참조할 내용이나 파일을 줄여 주세요.')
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
      if (output < 256) throw new PreflightError('입력을 포함한 토큰 예산이 부족합니다.')
      if (p.limits.maxCostUsd && pricing) {
        if (pricing.output > 0)
          output = Math.min(
            output,
            Math.floor((p.limits.maxCostUsd * 1e6 - pricing.input * inputTokens) / pricing.output),
          )
        if (output < 256 || quoteEstimate(inputTokens, output, pricing)! > p.limits.maxCostUsd)
          throw new PreflightError('입력과 최소 출력을 합친 비용이 상한을 초과합니다.')
      }
      return { system, cachePrefix, prompt, output }
    }
    // Reject invalid inputs and impossible budgets before contacting research services.
    const useBraveSearch = p.search && !!searchKey
    const useNativeSearch = p.search && !!provider.capabilities.webSearch
    if (p.search && !useBraveSearch && !useNativeSearch)
      throw new PreflightError('이 실행기에 검색 키가 설정되지 않았습니다.')
    if (p.urls.length || p.search) prepare([])
    const sources: Citation[] = []
    if (p.urls.length) {
      const urlResults = await Promise.all(
        p.urls.map(async (url) => {
          const host = new URL(url).hostname
          log('참고 페이지 확인 · ' + host)
          const key = 'url:' + owner + ':' + url
          try {
            const citation = await cachedSingleflight(
              urlCache,
              urlInFlight,
              key,
              () => site(url, AbortSignal.any([signal, AbortSignal.timeout(12000)])),
              (c) => ({ ...c }),
            )
            return { ok: true as const, citation }
          } catch {
            signal.throwIfAborted()
            return { ok: false as const, host }
          }
        }),
      )
      for (const item of urlResults) {
        if (item.ok) sources.push(item.citation)
        else warnings.push(item.host + ' 페이지 확인 불가')
      }
    }
    if (useBraveSearch) {
      log('사용자가 선택한 웹 검색 실행')
      // Omit per-candidate angle so all parallel candidates in a round share one search result.
      const searchQuery = [p.goal, p.change]
        .filter(Boolean)
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 380)
      const effectiveQuery = searchQuery || p.goal
      const sKey = 'search:' + owner + ':' + effectiveQuery
      const results = await cachedSingleflight(
        searchCache,
        searchInFlight,
        sKey,
        () => search(effectiveQuery, searchKey!, AbortSignal.any([signal, AbortSignal.timeout(20000)])),
        (list) => list.map((c) => ({ ...c })),
      )
      sources.push(...results)
      warnings.push('검색 결과 요약을 참고했습니다. 원문에서 다시 확인하세요.')
    }
    if ((useBraveSearch || p.urls.length) && !sources.length && !useNativeSearch)
      throw new PreflightError('요청한 출처를 확인하지 못해 모델 호출을 보류했습니다.')
    // A selected research artifact can carry forward its verified reference list.
    const verified = [...sources]
    for (const parent of p.parents)
      for (const source of parent.sources ?? []) {
        if (!verified.some((s) => s.url === source.url)) verified.push(source)
      }
    const { system, cachePrefix, prompt, output } = prepare(sources)
    signal.throwIfAborted()

    if (p.format === 'image' && p.action !== 'discuss' && p.action !== 'propose') {
      const modelCanGenerateImage =
        !!provider.capabilities.imageGeneration &&
        (provider.modelCapabilities?.[p.route.model]?.imageGeneration ??
          supportsImageModel(p.route.provider, p.route.model))
      if (modelCanGenerateImage) {
        // Conservative per-image cost guard so image generation cannot bypass tight USD caps.
        const MIN_IMAGE_UNIT_COST_USD = 0.04
        if (p.limits.maxCostUsd !== undefined && p.limits.maxCostUsd < MIN_IMAGE_UNIT_COST_USD) {
          throw new PreflightError('이미지 생성 예상 비용이 설정한 비용 상한을 초과합니다.')
        }
        log('선택한 실행기로 이미지 생성 요청 전송')
        const mg = material.generation
        // Carry forward parent visual references (up to 4) and parent prompts for refine/branch/mix.
        const parentRefImages: { data: string; mimeType: string }[] = []
        const parentRefNotes: string[] = []
        if (provider.capabilities.images && p.parents.length) {
          for (const parent of p.parents) {
            const firstPrompt = parent.media?.find((m) => m.prompt?.trim())?.prompt?.trim()
            if (parent.title || firstPrompt) {
              parentRefNotes.push(
                [
                  parent.title,
                  firstPrompt ? `프롬프트: ${firstPrompt.slice(0, 400)}` : parent.summary.slice(0, 300),
                ]
                  .filter(Boolean)
                  .join(' — '),
              )
            }
            for (const m of parent.media ?? []) {
              if (parentRefImages.length >= 4) break
              const match = /^data:(image\/(?:png|jpeg|webp|gif));base64,([0-9a-zA-Z+/=\s]+)$/i.exec(
                m.src.trim(),
              )
              if (match) {
                parentRefImages.push({
                  mimeType: match[1].toLowerCase(),
                  data: match[2].replace(/\s+/g, ''),
                })
              }
            }
          }
        }
        const combinedImages = [...images, ...parentRefImages].slice(0, 12)
        const imagePrompt = [
          mg.goal,
          mg.change ? '수정 요청: ' + mg.change : '',
          mg.angle ? '시각 방향: ' + mg.angle : '',
          parentRefNotes.length ? '이전 시안 참고:\n' + parentRefNotes.join('\n') : '',
          mg.pins.length
            ? '유지할 조건: ' + mg.pins.map((pin) => `${pin.label}: ${pin.value}`).join('; ')
            : '',
          mg.decisions.length ? '확정 사항: ' + mg.decisions.join('; ') : '',
          mg.excluded.length ? '피할 방향: ' + mg.excluded.slice(-5).join('; ') : '',
        ]
          .filter(Boolean)
          .join('\n')
          .slice(0, 4000)
        const imageRes = await generate(
          providers(options.openRouterKey),
          {
            provider: p.route.provider,
            model: p.route.model,
            prompt: imagePrompt,
            images: combinedImages.length ? combinedImages : undefined,
            imageGeneration: { count: 1, ...(p.imageSize ? { size: p.imageSize } : {}) },
          },
          { signal },
        )
        signal.throwIfAborted()
        const media = (imageRes.images ?? []).map((img) => ({
          src: img.dataUrl,
          alt: img.alt || p.goal.slice(0, 200) || '생성된 이미지',
          ...(img.width ? { width: img.width } : {}),
          ...(img.height ? { height: img.height } : {}),
          prompt: img.prompt || imagePrompt,
        }))
        const rawArtifact: Artifact = {
          title: (p.goal.slice(0, 80) || '이미지 시안').trim(),
          summary: (p.angle || '요청을 바탕으로 생성한 이미지입니다.').slice(0, 4000),
          markdown:
            imageRes.text && imageRes.text.trim() !== imagePrompt.trim()
              ? imageRes.text.trim()
              : `생성 프롬프트:\n\n${imagePrompt}`,
          parts: [
            { label: '시각 방향', value: p.angle },
            { label: '이미지 프롬프트', value: imagePrompt },
          ],
          files: Object.create(null),
          sources: verified.slice(0, 60),
          media,
          assumption: '구도·스타일·색감이 의도에 맞는지 확인하세요.',
        }
        try {
          const restored = material.restore(rawArtifact)
          const checked = ensurePins(p, restored)
          const duplicate = repeatedDirection(p, checked.artifact)
          if (duplicate)
            throw new Error(
              '이전에 제외한 방향과 같은 결과입니다. 이번 결과는 제외하고 관점을 바꾸어 다시 탐색하세요.',
            )
          log('이미지 생성 완료')
          return {
            artifact: checked.artifact,
            model: imageRes.model ?? p.route.model,
            usage: imageRes.usage,
            warnings: [...warnings, ...checked.warnings],
            pinStatuses: checked.pinStatuses,
            sourceDigest: p.projectFiles?.digest,
          }
        } catch (err) {
          throw new PostProviderError(
            err instanceof Error ? err.message : '이미지 결과를 검증하지 못했습니다.',
            imageRes.usage,
          )
        }
      }
      warnings.push(
        '선택한 실행기는 직접 이미지 생성을 지원하지 않아 이미지 시안과 프롬프트를 텍스트로 작성했습니다.',
      )
    }

    log(useNativeSearch ? '선택한 실행기로 네이티브 웹 검색 요청 전송' : '선택한 실행기로 요청 전송')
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
    let response: Awaited<ReturnType<typeof generate>>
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
          ...(useNativeSearch ? { webSearch: true } : {}),
          ...(p.a2aCardDigest ? { a2aCardDigest: p.a2aCardDigest } : {}),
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
    const allVerified = [...verified]
    if (response.citations?.length) {
      for (const cit of response.citations) {
        if (allVerified.length >= 60) break
        if (!allVerified.some((s) => s.url === cit.url)) allVerified.push(cit)
      }
    }
    try {
      const parsed = readOutput(response.text, p.format, allVerified, p.action)
      if (response.citations?.length) {
        const mergedSources = [...parsed.artifact.sources]
        for (const cit of response.citations) {
          if (mergedSources.length >= 60) break
          if (!mergedSources.some((s) => s.url === cit.url)) mergedSources.push(cit)
        }
        parsed.artifact.sources = mergedSources
      }
      parsed.artifact = material.restore(parsed.artifact)
      if (p.format === 'code' && p.parents.some((parent) => Object.keys(parent.files).length > 0))
        parsed.artifact.files = mergeParentCodeFiles(p.parents, parsed.artifact.files, parsed.deletePaths)
      const checked =
        p.action === 'discuss' || p.action === 'propose' || p.action === 'critique' || p.action === 'elicit'
          ? { artifact: { ...parsed.artifact, files: {} }, warnings: [], pinStatuses: [] }
          : ensurePins(p, parsed.artifact)
      const duplicate =
        p.action !== 'discuss' &&
        p.action !== 'critique' &&
        p.action !== 'elicit' &&
        repeatedDirection(p, checked.artifact)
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
    } catch (err) {
      throw new PostProviderError(
        err instanceof Error ? err.message : '모델 응답을 처리하지 못했습니다.',
        response.usage,
      )
    }
  }
  async function archive(user: string, project: string, buildId: string, signal: AbortSignal) {
    return executor.archive({ owner: ownerId(user, project), buildId }, { signal })
  }
  return { run, archive, info, refreshInfo, probeProvider }
}
