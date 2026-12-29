import { z } from 'zod'
import {
  artifactSchema,
  channelSchema,
  pinStatusSchema,
  publicationSchema,
  publicationTarget,
  safePathSchema,
  safeTextSchema,
  usageSchema,
} from '@idk/contracts'
import type { Outcome, Payload } from '@idk/contracts'
import { MAX_RESULT_BYTES } from './history.ts'

// A paired runner crosses a process and network boundary. Only persist the result
// expected for this request, and never let an empty/malformed reply count as a success.
const strings = z.array(safeTextSchema)
const safePaths = z.array(safePathSchema)
const a11yViolation = z.object({
  id: safeTextSchema.max(200),
  impact: safeTextSchema.max(60),
  help: safeTextSchema.max(600),
  count: z.number().int().nonnegative(),
})
const build = z.object({
  buildId: z.uuid(),
  publication: publicationSchema.optional(),
  location: z.enum(['local', 'cloud']),
  canApply: z.boolean(),
  diff: safeTextSchema,
  checks: z.array(
    z.object({
      name: safeTextSchema,
      detail: safeTextSchema.optional(),
      status: z.enum(['passed', 'failed', 'unknown', 'skipped']),
    }),
  ),
  preview: safeTextSchema.optional(),
  previewTruncated: z.boolean().optional(),
  changedPaths: safePaths,
  sourceDigest: safeTextSchema.optional(),
  error: safeTextSchema.optional(),
  screenshots: z
    .object({
      desktop: safeTextSchema.max(4_000_000).optional(),
      mobile: safeTextSchema.max(4_000_000).optional(),
    })
    .optional(),
  stateScreenshots: z
    .object({
      loading: safeTextSchema.max(4_000_000).optional(),
      empty: safeTextSchema.max(4_000_000).optional(),
      error: safeTextSchema.max(4_000_000).optional(),
      long: safeTextSchema.max(4_000_000).optional(),
    })
    .optional(),
  consoleErrors: z.array(safeTextSchema.max(2000)).max(200).optional(),
  brokenImages: z.array(safeTextSchema.max(2048)).max(200).optional(),
  a11yViolations: z.array(a11yViolation).max(200).optional(),
})
const schemas = {
  generate: z.object({
    artifact: artifactSchema,
    model: safeTextSchema.optional(),
    usage: usageSchema.optional(),
    warnings: strings.optional(),
    sourceDigest: safeTextSchema.optional(),
    pinStatuses: z.array(pinStatusSchema).max(60).optional(),
  }),
  build: z.object({ build }),
  publish: z.object({
    published: z.object({
      channel: channelSchema,
      buildId: z.uuid(),
      seal: publicationTarget.shape.seal,
      revision: z
        .string()
        .regex(/^[a-f0-9]{40}$/)
        .optional(),
    }),
  }),
  apply: z.object({ applied: z.object({ applied: safePaths, digest: safeTextSchema }) }),
  inspect: z.object({
    inspect: z.object({ paths: safePaths, truncated: z.boolean(), digest: safeTextSchema }),
  }),
} satisfies Record<Payload['kind'], z.ZodType<Outcome>>

export function verifiedOutcome(payload: Payload, value: unknown): Outcome {
  const encoded = JSON.stringify(value)
  if (!encoded || Buffer.byteLength(encoded) > MAX_RESULT_BYTES)
    throw new Error('작업 결과가 비어 있거나 저장할 수 있는 크기를 초과했습니다.')
  const parsed = schemas[payload.kind].safeParse(value)
  if (!parsed.success) throw new Error('실행기가 요청한 형식의 결과를 반환하지 않았습니다.')
  const result: Outcome = parsed.data
  if (payload.kind === 'build' && result.build?.location !== payload.location) {
    throw new Error('선택한 실행 위치와 결과가 일치하지 않습니다.')
  }
  if (payload.kind === 'publish') {
    const receipt = result.published
    if (
      !receipt ||
      receipt.buildId !== payload.buildId ||
      receipt.seal !== payload.seal ||
      receipt.channel !== payload.channel ||
      (receipt.channel === 'git') !== !!receipt.revision
    )
      throw new Error('게시 요청과 응답이 일치하지 않습니다. 대상의 상태를 확인하세요.')
  }
  if (payload.kind === 'generate') {
    const a = result.artifact!
    if (
      (payload.format === 'prototype' && !a.files['index.html']?.trim()) ||
      (payload.format === 'code' && !Object.keys(a.files).length) ||
      (['data', 'decision'].includes(payload.format) && !a.table) ||
      (payload.format === 'image' && !a.media?.length && !a.markdown.trim()) ||
      (payload.format === 'diagram' && !a.diagram?.code.trim()) ||
      (payload.format === 'slide' && !a.slides?.length)
    ) {
      throw new Error('선택한 결과물에 필요한 파일이나 표가 없습니다.')
    }
  }
  return result
}
