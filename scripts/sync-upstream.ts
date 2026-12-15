/**
 * Diff the vendored ACP source in `src/` against an upstream
 * `@deepseek-ai/dsh-acp` release, so the local live-streaming change set can be
 * re-derived when moving to a new dsh line.
 *
 * Usage:
 *   pnpm run sync-upstream                 # fetch the pinned npm version
 *   pnpm run sync-upstream -- --version 0.2.2-rc.5
 *   pnpm run sync-upstream -- --from /path/to/deepseek-harness/packages/acp/acp/src
 *   pnpm run sync-upstream -- --fail-on-drift
 *
 * Exit code is 0 by default (report only); --fail-on-drift makes any difference
 * exit non-zero. The reported diff necessarily includes this package's known
 * streaming change; use it to confirm nothing else drifted, not to expect zero
 * output.
 */

import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/** Upstream release this vendored tree is based on. Keep in sync with UPSTREAM.md. */
const UPSTREAM_VERSION = '0.2.2-rc.5'

/** Vendored source files, relative to src/. */
const FILES = [
  'index.ts',
  'session.ts',
  'updates.ts',
  'content.ts',
  'codec.ts',
  'mcp.ts',
  'model-control.ts',
] as const

interface Options {
  version: string
  from: string | undefined
  failOnDrift: boolean
}

function parseArgs(argv: readonly string[]): Options {
  let version = UPSTREAM_VERSION
  let from: string | undefined
  let failOnDrift = false
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--version') version = argv[++i] ?? version
    else if (arg === '--from') from = argv[++i]
    else if (arg === '--fail-on-drift') failOnDrift = true
  }
  return { version, from, failOnDrift }
}

function run(command: string, args: readonly string[], cwd?: string): string {
  const result = spawnSync(command, [...args], { cwd, encoding: 'utf8' })
  if (result.status !== 0 && result.status !== 1) {
    throw new Error(`${command} ${args.join(' ')} failed: ${result.stderr || result.error?.message || ''}`)
  }
  return result.stdout
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2))
  const localSrc = join(import.meta.dirname, '..', 'src')
  const cleanup: string[] = []
  try {
    const upstreamSrc = options.from ?? await fetchNpmSource(options.version, cleanup)
    process.stdout.write(`upstream source: ${upstreamSrc}\n`)
    process.stdout.write(`local source:    ${localSrc}\n\n`)

    let changed = 0
    for (const file of FILES) {
      const upstreamFile = join(upstreamSrc, file)
      const localFile = join(localSrc, file)
      if (!existsSync(upstreamFile)) {
        process.stdout.write(`MISSING upstream ${file}\n`)
        changed++
        continue
      }
      const diff = run('git', ['diff', '--no-index', '--no-color', '--', upstreamFile, localFile])
      if (diff.trim().length === 0) {
        process.stdout.write(`unchanged ${file}\n`)
        continue
      }
      changed++
      process.stdout.write(`changed   ${file}\n`)
      process.stdout.write(`${diff}\n`)
    }
    process.stdout.write(`\n${changed} of ${FILES.length} file(s) differ from upstream.\n`)
    if (options.failOnDrift && changed > 0) process.exitCode = 1
  } finally {
    for (const path of cleanup) await rm(path, { recursive: true, force: true })
  }
}

async function fetchNpmSource(version: string, cleanup: string[]): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-acp-upstream-'))
  cleanup.push(dir)
  const spec = `@deepseek-ai/dsh-acp@${version}`
  process.stdout.write(`fetching ${spec} via npm pack...\n`)
  const tarball = run('npm', ['pack', spec, '--silent'], dir).trim().split('\n').at(-1)
  if (tarball === undefined || tarball.length === 0) throw new Error('npm pack produced no tarball name')
  run('tar', ['-xzf', tarball], dir)
  const extracted = join(dir, 'package', 'src')
  if (!existsSync(extracted)) {
    const shipped = await readdir(join(dir, 'package')).catch(() => [] as string[])
    throw new Error(
      `${spec} did not ship src/ (shipped: ${shipped.join(', ')}). ` +
      'This release line publishes only lib/. Re-run with --from pointing at the ' +
      'upstream checkout: packages/acp/acp/src',
    )
  }
  return extracted
}

await main()
