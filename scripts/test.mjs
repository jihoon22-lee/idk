import { spawnSync } from 'node:child_process'
import { globSync } from 'node:fs'

const paths = globSync([
  'packages/*/test/*.test.ts',
  'apps/*/test/*.test.{ts,tsx}',
  'tests/*/*.test.ts',
]).sort()
if (!paths.length) throw Error('No tests discovered')
const report = process.env.IDK_TEST_REPORT
const coverage = process.argv.includes('--coverage') || process.env.IDK_TEST_COVERAGE === '1'
const run = spawnSync(
  process.execPath,
  [
    '--import',
    'tsx',
    '--test',
    '--test-concurrency=2',
    ...(coverage
      ? [
          '--experimental-test-coverage',
          '--test-coverage-exclude=**/test/**',
          '--test-coverage-exclude=tests/**',
          '--test-coverage-exclude=scripts/**',
        ]
      : []),
    ...(report
      ? [
          '--test-reporter=spec',
          '--test-reporter-destination=stdout',
          '--test-reporter=junit',
          '--test-reporter-destination=' + report,
        ]
      : []),
    ...paths,
  ],
  { stdio: 'inherit' },
)
process.exitCode = run.status ?? 1
