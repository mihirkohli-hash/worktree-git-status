// Runs command-line tools (git, gh, orca) for the worker. Worker-only: it uses Node.
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { delimiter } from 'node:path'

export type RunOptions = {
  /** Exit codes that still count as success, such as 1 for `git diff --no-index`. */
  okExitCodes?: readonly number[]
  timeoutMs?: number
}

const DEFAULT_TIMEOUT_MS = 15_000
const SHELL_TIMEOUT_MS = 5_000
const MAX_OUTPUT_BYTES = 32 * 1024 * 1024

/** The PATH entries of `first`, then those of `second` not seen yet, joined with `separator`. */
export function mergePaths(first: string, second: string, separator: string = delimiter): string {
  const seen = new Set<string>()
  const out: string[] = []
  for (const entry of [...first.split(separator), ...second.split(separator)]) {
    if (entry && !seen.has(entry)) {
      seen.add(entry)
      out.push(entry)
    }
  }
  return out.join(separator)
}

function execRaw(
  file: string,
  args: readonly string[],
  cwd: string,
  env: Record<string, string | undefined>,
  options: RunOptions
): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      file,
      args,
      {
        cwd,
        env,
        timeout: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
        maxBuffer: MAX_OUTPUT_BYTES,
        encoding: 'utf8'
      },
      (error, stdout, stderr) => {
        if (!error) return resolve(stdout)
        if (error.code === 'ENOENT') {
          // Node reports a missing working folder the same way as a missing tool.
          if (!existsSync(cwd)) return reject(new Error(`The folder ${cwd} does not exist. It may have been moved or deleted.`))
          return reject(new Error(`${file} was not found on PATH. Install it, or start Orca from a terminal that has it.`))
        }
        if (typeof error.code === 'number' && (options.okExitCodes ?? []).includes(error.code)) {
          return resolve(stdout)
        }
        reject(new Error(stderr.trim() || error.message))
      }
    )
  })
}

let toolPath: Promise<string> | null = null

/**
 * PATH as the person's terminal sets it. A GUI app often starts with a short PATH that lacks
 * Homebrew, version managers and Orca's own CLI, so the login shell is asked once and its
 * PATH is put first. Without a POSIX shell (Windows) the app's PATH is used as is.
 */
export function resolveToolPath(): Promise<string> {
  toolPath ??= (async () => {
    const own = process.env.PATH ?? ''
    const shell = process.env.SHELL
    if (!shell || process.platform === 'win32') return own
    try {
      const login = await execRaw(shell, ['-lc', 'printf %s "$PATH"'], '/', process.env, {
        timeoutMs: SHELL_TIMEOUT_MS
      })
      return mergePaths(login.trim(), own)
    } catch {
      return own
    }
  })()
  return toolPath
}

/** Runs `tool` (found on the login shell's PATH) in `cwd` and answers its standard output. */
export async function runTool(
  tool: string,
  cwd: string,
  args: readonly string[],
  options: RunOptions = {}
): Promise<string> {
  const env = {
    ...process.env,
    PATH: await resolveToolPath(),
    // Stops `git status` from rewriting the index; otherwise each refresh would touch .git and
    // wake the worker's own watcher again.
    GIT_OPTIONAL_LOCKS: '0',
    // Keeps git's and gh's messages in English, which the parsers and error checks expect.
    LC_ALL: 'C'
  }
  return execRaw(tool, args, cwd, env, options)
}
