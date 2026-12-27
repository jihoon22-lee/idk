import { z } from 'zod'
import { proposalSchema, channelSchema, publicationSchema, publicationTarget } from '@idk/contracts'
import type { Outcome, Payload } from '@idk/contracts'
import { MAX_RESULT_BYTES } from './history.ts'

// A paired runner crosses a process and network boundary. Only persist the result
// expected for this request, and never let an empty/malformed reply count as a success.
const text = z.string().refine((s) => !s.includes('\0') && s.isWellFormed())
const strings = z.array(text)
const filePath = z
  .string()
  .min(1)
  .max(500)
  .refine(
    (p) =>
      !/[\\\0\r\n]/.test(p) &&
      p.isWellFormed() &&
      !p
        .split('/')
        .some((c) => !c || ['.', '..', '.git', '__proto__', 'prototype', 'constructor'].includes(c)),
  )
const artifact = z
  .object({
    title: text,
    summary: text,
    markdown: text,
    assumption: text.optional(),
    proposal: proposalSchema.optional(),
    files: z.record(filePath, text),
    parts: z.array(z.object({ label: text, value: text })),
    sources: z.array(z.object({ url: z.url({ protocol: /^https$/ }), title: text, quote: text.optional() })),
    table: z
      .object({
        columns: strings.min(2).max(24),
        rows: z.array(strings).min(1).max(1000),
        weights: z.array(z.number().nonnegative()).optional(),
      })
      .refine((t) => t.rows.every((row) => row.length === t.columns.length))
      .optional(),
    checks: z.array(z.object({ selector: text, text: text.optional() })).optional(),
  })
  .refine((a) => !!(a.summary.trim() || a.markdown.trim() || Object.keys(a.files).length || a.table))
const usage = z.object({
  input: z.number().int().nonnegative().optional(),
  output: z.number().int().nonnegative().optional(),
  costUsd: z.number().nonnegative().optional(),
})
const build = z.object({
  buildId: z.uuid(),
  publication: publicationSchema.optional(),
  location: z.enum(['local', 'cloud']),
  canApply: z.boolean(),
  diff: text,
  checks: z.array(
    z.object({
      name: text,
      detail: text.optional(),
      status: z.enum(['passed', 'failed', 'unknown', 'skipped']),
    }),
  ),
  preview: text.optional(),
  previewTruncated: z.boolean().optional(),
  changedPaths: strings,
  sourceDigest: text.optional(),
  error: text.optional(),
})
const schemas = {
  generate: z.object({
    artifact,
    model: text.optional(),
    usage: usage.optional(),
    warnings: strings.optional(),
    sourceDigest: text.optional(),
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
  apply: z.object({ applied: z.object({ applied: strings, digest: text }) }),
  inspect: z.object({ inspect: z.object({ paths: strings, truncated: z.boolean(), digest: text }) }),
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
      (['data', 'decision'].includes(payload.format) && !a.table)
    ) {
      throw new Error('선택한 결과물에 필요한 파일이나 표가 없습니다.')
    }
  }
  return result
}
