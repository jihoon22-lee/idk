import { RELEASE, VERSION, jobSchema, type Options, type RunInput, type Outcome } from '@idk/contracts'
import { createRuntime, validateIsolation } from '@idk/engine/node'
import type { Integration, RunContext } from './ports.ts'
import { ApiError, notFound } from './errors.ts'
import { Bridge } from './bridge.ts'
import { registerPreview } from './preview.ts'

export function makeIntegration(env: NodeJS.ProcessEnv = process.env): Integration {
  const bridge = new Bridge()
  const runtime = createRuntime(env, env.IDK_MODE === 'public' ? 'public' : 'personal')
  return {
    async register(app, s) {
      await bridge.attach(app, s)
      registerPreview(app)
      app.get('/api/options', async (req) => {
        const { id } = await s.requireUser(req)
        const remote = bridge.connected(id)
        const local = runtime.info(await s.getOpenRouterKey(id))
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
      const payload = jobSchema.parse(raw)
      const input: RunInput = { user: ctx.userId, project: ctx.projectId, payload, uploads: [] }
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
      if (payload.kind === 'generate') {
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
      if (payload.via === 'runner') return bridge.run(input, ctx.signal, ctx.log)
      const key =
        payload.kind === 'generate' && payload.route.provider === 'openrouter'
          ? await ctx.services.getOpenRouterKey(ctx.userId)
          : undefined
      return runtime.run(input, { signal: ctx.signal, log: ctx.log, openRouterKey: key })
    },
  }
}
export const integration = makeIntegration()
