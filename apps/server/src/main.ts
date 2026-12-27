import { createServer } from './app.ts'
import { serverConfig } from './config.ts'
import { integration } from './integration.ts'

async function serve() {
  const config = await serverConfig()
  const { app } = await createServer({ config, integration })
  try {
    await app.listen({ host: config.host, port: config.port })
  } catch (error) {
    await app.close()
    throw error
  }
  console.info(`idk · ${config.mode} · ${config.origin}`)
  let stopping = false
  const stop = () => {
    if (stopping) return
    stopping = true
    void app.close().catch(() => {
      console.error('idk: could not finish server shutdown')
      process.exitCode = 1
    })
  }
  process.on('SIGINT', stop)
  process.on('SIGTERM', stop)
}

serve().catch((error) => {
  // Avoid printing URLs, DB credentials, OAuth authorization data or raw provider responses.
  const message =
    error instanceof Error &&
    /^(?:Public hosting|IDK_|Invalid IDK_|Set IDK_|Unsupported idk|Self-hosting)/.test(error.message)
      ? error.message
      : 'Could not start the service. Check PostgreSQL, network and idk configuration.'
  console.error('idk:', message)
  process.exitCode = 1
})
