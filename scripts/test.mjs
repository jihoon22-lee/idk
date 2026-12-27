import { spawnSync } from 'node:child_process'
import { globSync } from 'node:fs'
const paths = globSync(['packages/*/test/*.test.ts', 'apps/*/test/*.test.ts', 'tests/*/*.test.ts']).sort()
if (!paths.length) throw Error('No tests discovered')
const report = process.env.IDK_TEST_REPORT
const run = spawnSync(
  process.execPath,
  [
    '--import',
    'tsx',
    '--test',
    '--test-concurrency=2',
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
