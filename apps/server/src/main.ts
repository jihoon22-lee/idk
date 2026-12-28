import { realpathSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from './app.ts'
import { serverConfig } from './config.ts'
import { errorDetails } from './errors.ts'
import { makeIntegration } from './integration.ts'

const SHUTDOWN_TIMEOUT_MS = 20_000

export async function serve() {
  const config = await serverConfig()
  const { app } = await createServer({ config, integration: makeIntegration() })
  try {
    await app.listen({ host: config.host, port: config.port })
  } catch (error) {
    await app.close()
    throw error
  }
  app.log.info({ mode: config.mode, origin: config.origin }, `idk · ${config.mode} · ${config.origin}`)
  let stopping = false
  const shutdown = (reason: string, exitCode?: number) => {
    if (stopping) return
    stopping = true
    if (exitCode !== undefined) process.exitCode = exitCode
    app.log.info({ reason }, 'idk: starting graceful shutdown')
    const guard = setTimeout(() => {
      app.log.error({ timeoutMs: SHUTDOWN_TIMEOUT_MS }, 'idk: shutdown timed out, forcing exit')
      process.exit(1)
    }, SHUTDOWN_TIMEOUT_MS)
    guard.unref()
    void app
      .close()
      .then(() => {
        clearTimeout(guard)
        if (exitCode !== undefined) process.exit(exitCode)
      })
      .catch((err) => {
        clearTimeout(guard)
        app.log.error({ err: errorDetails(err) }, 'idk: could not finish server shutdown')
        process.exit(1)
      })
  }
  const onSigint = () => shutdown('SIGINT')
  const onSigterm = () => shutdown('SIGTERM')
  const onUncaught = (err: unknown) => {
    app.log.fatal({ err: errorDetails(err) }, 'idk: uncaught exception')
    shutdown('uncaughtException', 1)
  }
  const onRejection = (reason: unknown) => {
    app.log.fatal({ err: errorDetails(reason) }, 'idk: unhandled rejection')
    shutdown('unhandledRejection', 1)
  }
  process.on('SIGINT', onSigint)
  process.on('SIGTERM', onSigterm)
  process.on('uncaughtException', onUncaught)
  process.on('unhandledRejection', onRejection)
  app.addHook('onClose', async () => {
    process.off('SIGINT', onSigint)
    process.off('SIGTERM', onSigterm)
    process.off('uncaughtException', onUncaught)
    process.off('unhandledRejection', onRejection)
  })
  return app
}

function isMainModule() {
  const entry = process.argv[1]
  if (!entry) return false
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(resolve(entry))
  } catch {
    return false
  }
}

if (isMainModule()) {
  const fatalBeforeStart = (label: string) => (err: unknown) => {
    console.error(`idk: ${label}`, JSON.stringify(errorDetails(err)))
    process.exit(1)
  }
  const earlyUncaught = fatalBeforeStart('uncaught exception')
  const earlyRejection = fatalBeforeStart('unhandled rejection')
  process.once('uncaughtException', earlyUncaught)
  process.once('unhandledRejection', earlyRejection)
  serve()
    .then(() => {
      process.off('uncaughtException', earlyUncaught)
      process.off('unhandledRejection', earlyRejection)
    })
    .catch((error) => {
      process.off('uncaughtException', earlyUncaught)
      process.off('unhandledRejection', earlyRejection)
      // Avoid printing URLs, DB credentials, OAuth authorization data or raw provider responses.
      const message =
        error instanceof Error &&
        /^(?:Public hosting|IDK_|Invalid IDK_|Set IDK_|Unsupported idk|Self-hosting)/.test(error.message)
          ? error.message
          : 'Could not start the service. Check PostgreSQL, network and idk configuration.'
      console.error('idk:', message)
      process.exitCode = 1
    })
}
