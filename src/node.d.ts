// The few Node APIs the worker and its tests use. Orca's typings do not include Node's, and
// installing @types/node would put node_modules inside the plugin folder Orca loads.

declare module 'node:child_process' {
  export type ExecFileError = Error & { code?: string | number }
  export function execFile(
    file: string,
    args: readonly string[],
    options: {
      cwd?: string
      env?: Record<string, string | undefined>
      timeout?: number
      maxBuffer?: number
      encoding: 'utf8'
    },
    callback: (error: ExecFileError | null, stdout: string, stderr: string) => void
  ): unknown
}

declare module 'node:fs' {
  export interface FSWatcher {
    close(): void
    on(event: 'error', listener: (error: Error) => void): this
  }
  export function watch(
    path: string,
    options: { recursive?: boolean; persistent?: boolean },
    listener: (event: string, filename: string | null) => void
  ): FSWatcher
  export function existsSync(path: string): boolean
}

declare module 'node:fs/promises' {
  export function mkdtemp(prefix: string): Promise<string>
  export function mkdir(path: string, options?: { recursive?: boolean }): Promise<unknown>
  export function writeFile(path: string, data: string): Promise<void>
  export function rm(path: string, options?: { recursive?: boolean; force?: boolean }): Promise<void>
  export function realpath(path: string): Promise<string>
  export function readFile(path: string, encoding: 'utf8'): Promise<string>
  export function stat(path: string): Promise<{ size: number; mtimeMs: number; isFile(): boolean }>
}

declare module 'node:sqlite' {
  export class DatabaseSync {
    constructor(path: string, options?: { readOnly?: boolean })
    prepare(sql: string): { all(...params: (string | number | null)[]): unknown[]; run(...params: (string | number | null)[]): unknown }
    exec(sql: string): void
    close(): void
  }
}

declare module 'node:path' {
  export function join(...parts: string[]): string
  export const delimiter: string
  export function isAbsolute(path: string): boolean
  export const sep: string
}

declare module 'node:os' {
  export function tmpdir(): string
  export function homedir(): string
}

declare const process: { env: Record<string, string | undefined>; platform: string }
