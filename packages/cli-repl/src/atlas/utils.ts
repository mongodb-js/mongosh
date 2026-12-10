import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

// Stand-alone helpers for the atlas global: running the CLI, flags, errors and temp files.

export type Stdio = 'pipe' | 'inherit';

// Resolves to captured stdout in 'pipe' mode and undefined in 'inherit' mode. Injectable for tests.
// `env` is added to mongosh's own environment.
export type Run = (
  file: string,
  args: string[],
  stdio: Stdio,
  env?: Record<string, string>,
  signal?: AbortSignal
) => Promise<string | undefined>;

// atlas reads any config key from MONGODB_ATLAS_<KEY>, so this turns its telemetry off for one run.
export const TELEMETRY_DISABLED_ENV = {
  MONGODB_ATLAS_TELEMETRY_ENABLED: 'false',
};

export function isTTY(): boolean {
  return !!(process.stdin.isTTY && process.stdout.isTTY);
}

// stdin is /dev/null: a prompt fails fast with EOF instead of hanging, and `atlas api`
// does not mistake it for a piped request body (it would reject `--file` then).
// Output is buffered in memory with no size limit or timeout.
async function runCaptured(
  file: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  signal?: AbortSignal
): Promise<string> {
  const child = spawn(file, args, {
    stdio: ['ignore', 'pipe', 'pipe'],
    env,
    signal,
  });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8').on('data', (chunk) => (stdout += chunk));
  child.stderr.setEncoding('utf8').on('data', (chunk) => (stderr += chunk));
  // Rejects with the spawn error, e.g. ENOENT when atlas is not on PATH.
  const [code] = await once(child, 'close');
  if (code !== 0) {
    throw Object.assign(new Error(`${file} exited with code ${code}`), {
      stderr,
    });
  }
  return stdout;
}

// The child gets mongosh's stdin, stdout and stderr: for prompts, browser logins and watch progress.
async function runInherited(
  file: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  signal?: AbortSignal
): Promise<void> {
  // MONGOSH-1667: do not touch the tty during the synchronous part of the evaluation.
  await new Promise(setImmediate);
  // The child owns the tty now, like packages/editor does for `edit`.
  process.stdin.pause();
  const child = spawn(file, args, { stdio: 'inherit', env, signal });
  try {
    const [code] = await once(child, 'exit');
    if (code !== 0) {
      throw new Error(`${file} exited with code ${code}`);
    }
  } finally {
    process.stdin.resume();
    const stillRunning = child.exitCode === null && child.signalCode === null;
    if (stillRunning) {
      child.kill(); // the evaluation was interrupted
    }
  }
}

export const defaultRun: Run = async (file, args, stdio, env, signal) => {
  const fullEnv = { ...process.env, ...env };
  if (stdio === 'pipe') {
    return await runCaptured(file, args, fullEnv, signal);
  }
  await runInherited(file, args, fullEnv, signal);
  return undefined;
};

export type Flags = Record<string, any>;

// Not `constructor === Object`: objects typed into the shell come from another vm realm.
// Class instances (e.g. an ObjectId positional arg) have a prototype that is not a root prototype.
export function isPlainObject(value: unknown): value is Flags {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === null || Object.getPrototypeOf(proto) === null;
}

export function flagsToArgv(flags: Flags): string[] {
  return Object.entries(flags).flatMap(([name, value]) => {
    const flag = name.length === 1 ? `-${name}` : `--${name}`;
    if (value === null || value === undefined) {
      return [];
    }
    if (typeof value === 'boolean') {
      return [`${flag}=${value}`];
    }
    if (Array.isArray(value)) {
      return value.flatMap((item) => [flag, String(item)]);
    }
    if (typeof value === 'object') {
      // stringToString flags, e.g. --tag env=dev --tag team=x
      return Object.entries(value).flatMap(([k, v]) => [flag, `${k}=${v}`]);
    }
    return [flag, String(value)];
  });
}

const INSTALL_DOCS_URL =
  'https://www.mongodb.com/docs/atlas/cli/current/install-atlas-cli/';
const NOT_FOUND = `atlas CLI not found on PATH. Install it: ${INSTALL_DOCS_URL}`;
// What atlas prints when a prompt reads from the /dev/null stdin of a captured run.
const PROMPT_EOF = 'Error: EOF';
const PROMPT_HINT =
  'This command asks for confirmation. Pass { force: true } to skip it, or { stdio: "inherit" } to answer it.';

export function toAtlasError(err: any): Error {
  if (err?.code === 'ENOENT') {
    return new Error(NOT_FOUND);
  }
  const message: string = (err.stderr || err.message).trim();
  if (message === PROMPT_EOF) {
    return new Error(`${message}. ${PROMPT_HINT}`);
  }
  return new Error(message);
}

let directory: string | undefined;
let count = 0;

// Writes `value` as JSON to a private temp file and returns its path, for flags that take
// a file: `atlas.api.clusters.createCluster({ file: atlas.jsonFile({ ... }) })`.
// Bodies can hold passwords, so the directory is owner-only and is removed when mongosh exits.
export function jsonFile(value: unknown): string {
  if (!directory) {
    const created = mkdtempSync(path.join(tmpdir(), 'mongosh-atlas-'));
    process.once('exit', () =>
      rmSync(created, { recursive: true, force: true })
    );
    directory = created;
  }
  const file = path.join(directory, `${++count}.json`);
  writeFileSync(file, JSON.stringify(value), { mode: 0o600 });
  return file;
}
