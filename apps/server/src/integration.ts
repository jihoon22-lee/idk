import { z } from 'zod'
import {
  RELEASE,
  VERSION,
  isGenerationPayload,
  jobSchema,
  type Options,
  type Payload,
  type ProbeResult,
  type RunInput,
  type Outcome,
} from '@idk/contracts'
import { createRuntime, validateIsolation } from '@idk/engine/node'
import type { Integration, RunContext } from './ports.ts'
import { ApiError, notFound } from './errors.ts'
import { Bridge } from './bridge.ts'
import { registerMcpAppShell } from './mcp-app-shell.ts'
import { registerPreview } from './preview.ts'
import { registerWebContainerShell } from './webcontainer-shell.ts'

export function makeIntegration(env: NodeJS.ProcessEnv = process.env): Integration {
  const bridge = new Bridge()
  const runtime = createRuntime(env, env.IDK_MODE === 'public' ? 'public' : 'personal')
  return {
    async register(app, s, streamBus) {
      await bridge.attach(app, s, streamBus)
      registerPreview(app)
      registerMcpAppShell(app)
      registerWebContainerShell(app, env)
      app.get('/api/options', async (req) => {
        const { id } = await s.requireUser(req)
        const remote = bridge.connected(id)
        const key = await s.getOpenRouterKey(id)
        const refresh = (req.query as { refresh?: unknown } | undefined)?.refresh === '1'
        const local = refresh
          ? await runtime.refreshInfo(key, AbortSignal.timeout(4500)).catch(() => runtime.info(key))
          : runtime.info(key)
        return {
          version: VERSION,
          release: RELEASE,
          providers: [
            ...local.providers.map((p) => ({ ...p, via: 'server' as const })),
            ...(remote?.providers ?? []).map((p) => ({ ...p, via: 'runner' as const })),
          ],
          runner: {
            connected: !!remote,
            paired: await bridge.paired(s, id),
            label: remote?.label,
            release: remote?.release,
          },
          server: { local: local.local, cloud: local.cloud, search: local.search },
          remote: remote ? { local: remote.local, cloud: remote.cloud, search: remote.search } : undefined,
        } satisfies Options
      })
      const probeBodySchema = z.object({
        provider: z.string().min(1).max(40),
        via: z.enum(['server', 'runner']).default('server'),
      })
      app.post('/api/providers/probe', async (req) => {
        const { id } = await s.requireUser(req)
        const parsed = probeBodySchema.safeParse(req.body)
        if (!parsed.success) throw new ApiError(400, 'BAD_PROBE', '확인할 공급자를 선택해 주세요.')
        const { provider, via } = parsed.data
        const signal = AbortSignal.timeout(18_000)
        if (via === 'runner') {
          return (await bridge.probe(id, provider, signal)) as ProbeResult
        }
        const key = await s.getOpenRouterKey(id)
        try {
          return await runtime.probeProvider(provider, key, signal)
        } catch {
          return { id: provider, status: 'unconfigured', available: false } satisfies ProbeResult
        }
      })
      app.get<{ Params: { id: string } }>('/api/runs/:id/archive', async (req, reply) => {
        const { id } = await s.requireUser(req)
        const run = await s.getRun(id, req.params.id)
        const buildId = (run.result as Outcome | undefined)?.build?.buildId
        if (!buildId || run.payload.kind !== 'build') throw notFound()
        const bytes =
          run.payload.via === 'runner'
            ? await bridge.archive(id, run.projectId, buildId)
            : await runtime.archive(id, run.projectId, buildId, AbortSignal.timeout(60000))
        if (!bytes?.length) throw new ApiError(409, 'ARCHIVE', '내보낼 파일이 없습니다.')
        return reply
          .type('application/zip')
          .header('Content-Disposition', 'attachment; filename="idk-project.zip"')
          .send(Buffer.from(bytes))
      })
    },
    async run(ctx: RunContext, raw) {
      let payload: Payload
      let input: RunInput
      let openRouterKey: string | undefined
      try {
        payload = jobSchema.parse(raw)
        input = { user: ctx.userId, project: ctx.projectId, payload, uploads: [] }
        if (payload.kind === 'publish') {
          const run = await ctx.services.getRun(ctx.userId, payload.runId)
          const build = (run.result as Outcome | undefined)?.build
          if (
            run.projectId !== ctx.projectId ||
            run.status !== 'succeeded' ||
            run.payload.kind !== 'build' ||
            run.payload.via !== 'runner' ||
            build?.buildId !== payload.buildId ||
            build.publication?.[payload.channel]?.seal !== payload.seal
          )
            throw new Error('개인 실행기에서 검증한 이 프로젝트의 결과만 게시할 수 있습니다.')
        }
        if (isGenerationPayload(payload)) {
          validateIsolation(payload)
          let length = 0
          for (const id of payload.uploads) {
            const f = await ctx.services.getUpload(ctx.userId, id)
            length += f.bytes.length
            if (length > 12 * 1024 * 1024) throw new Error('첨부 파일의 총 크기는 12MB까지입니다.')
            input.uploads.push({
              name: f.name,
              mimeType: f.mimeType,
              data: Buffer.from(f.bytes).toString('base64'),
            })
          }
        }
        if (
          payload.via !== 'runner' &&
          isGenerationPayload(payload) &&
          payload.route.provider === 'openrouter'
        ) {
          openRouterKey = await ctx.services.getOpenRouterKey(ctx.userId)
        }
      } catch (err) {
        if (err instanceof ApiError) throw err
        throw new ApiError(
          400,
          'PREFLIGHT_FAILED',
          err instanceof Error ? err.message : '요청을 확인할 수 없습니다.',
        )
      }
      if (payload.via === 'runner') return bridge.run(input, ctx.signal, ctx.log, ctx.onStream)
      return runtime.run(input, { signal: ctx.signal, log: ctx.log, openRouterKey, onStream: ctx.onStream })
    },
    close() {
      bridge.close()
    },
  }
}
