import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { Client } from 'pg'

const execute = promisify(execFile)
export interface TestCluster {
  databaseUrl: string
  close: () => Promise<void>
}

/** This helper never uses DATABASE_URL. IDK_TEST_DATABASE_URL must point to a disposable server
 * where the test role is allowed to create a database for each independent suite. */
export async function startPostgres(): Promise<TestCluster> {
  const adminUrl = process.env.IDK_TEST_DATABASE_URL
  if (adminUrl) {
    const url = new URL(adminUrl)
    if (
      !['postgres:', 'postgresql:'].includes(url.protocol) ||
      url.searchParams.has('database') ||
      url.searchParams.has('dbname')
    ) {
      throw new Error('IDK_TEST_DATABASE_URL must be a PostgreSQL URL with the database name in its path.')
    }
    const db = 'idk_test_' + randomUUID().replaceAll('-', '')
    const run = async (cmd: string) => {
      const client = new Client({ connectionString: adminUrl, connectionTimeoutMillis: 5_000 })
      try {
        await client.connect()
        await client.query(cmd)
      } finally {
        await client.end()
      }
    }
    await run(`CREATE DATABASE ${db}`)
    url.pathname = '/' + db
    let closed = false
    return {
      databaseUrl: url.toString(),
      close: async () => {
        if (!closed) {
          await run(`DROP DATABASE ${db}`)
          closed = true
        }
      },
    }
  }
  const bin = process.env.IDK_TEST_POSTGRES_BIN || (await execute('pg_config', ['--bindir'])).stdout.trim()
  if (!existsSync(join(bin, 'initdb')) || !existsSync(join(bin, 'pg_ctl'))) {
    throw new Error('Install PostgreSQL server, set IDK_TEST_POSTGRES_BIN or provide IDK_TEST_DATABASE_URL.')
  }
  // No TCP listener or global PG settings. Only sockets within this private directory can connect.
  const root = await mkdtemp(join(tmpdir(), 'idk-pg-'))
  const data = join(root, 'pgdata')
  const options = { cwd: root, env: { PATH: process.env.PATH, LC_ALL: 'C', TZ: 'UTC' }, timeout: 60_000 }
  const ctl = (args: string[]) =>
    execute(join(bin, 'pg_ctl'), ['-D', data, '-w', '-t', '45', ...args], options)
  let closed = false
  const close = async () => {
    if (closed) return
    if (existsSync(join(data, 'postmaster.pid'))) await ctl(['-m', 'fast', 'stop'])
    await rm(root, { recursive: true })
    closed = true
  }
  try {
    await execute(
      join(bin, 'initdb'),
      [
        '-D',
        data,
        '--no-sync',
        '--no-locale',
        '--encoding=UTF8',
        '--auth-local=trust',
        '--auth-host=reject',
        '--username=idk_test',
      ],
      options,
    )
    await ctl([
      '-l',
      join(root, 'test.log'),
      '-o',
      "-F -c listen_addresses='' -c shared_buffers=12MB -c unix_socket_directories=.",
      'start',
    ])
    const url = new URL('postgresql://idk_test@localhost:5432/postgres')
    url.searchParams.set('host', data)
    return { databaseUrl: url.toString(), close }
  } catch (e) {
    await close()
    throw e
  }
}
