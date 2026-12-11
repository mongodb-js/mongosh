import type { InterruptFlag } from '@mongosh/shell-api';
import {
  defaultRun,
  flagsToArgv,
  isPlainObject,
  isTTY,
  jsonFile,
  TELEMETRY_DISABLED_ENV,
  toAtlasError,
  type Flags,
  type Run,
  type Stdio,
} from './utils';
import { describerFor, makeCompleter, makeHelp } from './help';

// Re-exports the Atlas CLI as a JS API: `atlas.clusters.create('x', { tier: 'M10' })`
// runs `atlas clusters create x --tier M10 -o json`. Property access builds the command
// path, a trailing plain object holds the flags, and the CLI does all the real work.

// These commands prompt, so they get the real terminal when there is one.
const INTERACTIVE_COMMANDS = [
  'auth login',
  'auth register',
  'setup',
  'config edit',
];
// The async rewriter implicitly awaits only promises carrying this marker (shell-api does the same).
const SYNTHETIC_PROMISE = Symbol.for('@@mongosh.syntheticPromise');

// Commands that rejected `--output`, e.g. `auth whoami`, so they are not retried on every call.
const commandsWithoutOutput = new Set<string>();

function markImplicitlyAwaited<T extends Promise<unknown>>(promise: T): T {
  return Object.defineProperty(promise, SYNTHETIC_PROMISE, { value: true });
}

function parseOutput(stdout: string | undefined): unknown {
  if (!stdout) {
    return stdout;
  }
  try {
    return JSON.parse(stdout);
  } catch {
    return stdout; // plaintext output
  }
}

function chooseStdio(path: string[], flags: Flags): Stdio {
  // Watching only blocks until something is ready, so show its progress instead of capturing it.
  if (flags.watch === true || path.at(-1) === 'watch') {
    return 'inherit';
  }
  const interactive = INTERACTIVE_COMMANDS.includes(path.join(' '));
  return interactive && isTTY() ? 'inherit' : 'pipe';
}

// Called with the command path, e.g. 'clusters.create', after each successful command.
type OnCall = (method: string) => void;

export function Atlas(
  defaults: Flags = {},
  run: Run = defaultRun,
  onCall?: OnCall
): any {
  async function exec(
    path: string[],
    scope: Flags,
    args: any[]
  ): Promise<unknown> {
    const callFlags = isPlainObject(args.at(-1)) ? args.pop() : {};
    const merged = { ...scope, ...callFlags };
    // `stdio` is ours, never forwarded to atlas.
    const { stdio = chooseStdio(path, merged), ...flags } = merged;
    const runWith = async (allFlags: Flags) => {
      const argv = [...path, ...args.map(String), ...flagsToArgv(allFlags)];
      return parseOutput(await run('atlas', argv, stdio));
    };

    try {
      // `auth login` would save `-o json` into the profile, so only inject it when capturing.
      const command = path.join(' ');
      if (
        stdio === 'pipe' &&
        !('output' in flags) &&
        !commandsWithoutOutput.has(command)
      ) {
        try {
          return await runWith({ output: 'json', ...flags });
        } catch (err: any) {
          // Some commands, e.g. `auth whoami`, have no --output flag. Cobra rejects it before running.
          if (!err?.stderr?.includes('unknown flag: --output')) {
            throw err;
          }
          commandsWithoutOutput.add(command);
        }
      }
      return await runWith(flags);
    } catch (err) {
      throw toAtlasError(err);
    }
  }

  const describe = describerFor(run);

  function node(path: string[], scope: Flags): any {
    // The target is a function so the proxy is callable.
    return new Proxy(function () {}, {
      get(_target, prop) {
        if (prop === 'with') {
          return (more: Flags) => node(path, { ...scope, ...more });
        }
        if (prop === 'help') {
          return makeHelp(path, describe);
        }
        // A helper, not a command, so only the root has it.
        if (prop === 'jsonFile' && path.length === 0) {
          return jsonFile;
        }
        // `then` must stay undefined or a user's `await atlas.x` would treat the proxy as a thenable.
        if (typeof prop !== 'string' || prop === 'then') {
          return undefined;
        }
        return node([...path, prop], scope);
      },
      apply(_target, _this, args: any[]) {
        // Only successful calls count, so typos and unknown commands never reach telemetry.
        // Only the first two segments are reported: deeper ones can be resource names that
        // atlas accepts as positional arguments, e.g. `atlas.clusters.describe['my-cluster']()`.
        const result = exec(path, scope, args).then((value) => {
          onCall?.(path.slice(0, 2).join('.'));
          return value;
        });
        return markImplicitlyAwaited(result);
      },
    });
  }

  return node([], defaults);
}

export type AtlasShellOptions = {
  // Checked before every run, so `disableTelemetry()` applies to atlas right away.
  isTelemetryEnabled?: () => Promise<boolean>;
  onCall?: OnCall;
  // mongosh's interrupt flag (CTRL-C), so a running atlas process gets stopped too.
  interrupted?: Pick<InterruptFlag, 'checkpoint' | 'asPromise'>;
};

// Defines `Atlas` (factory, works with or without `new`) and `atlas` (ready-made instance) on a shell context.
// Returns the completer for `atlas.` input.
export function setupAtlas(
  context: any,
  {
    isTelemetryEnabled = () => Promise.resolve(true),
    onCall,
    interrupted,
  }: AtlasShellOptions = {},
  baseRun: Run = defaultRun
): (text: string) => Promise<string[]> {
  // mongosh's telemetry choice carries over to atlas.
  const run: Run = async (file, args, stdio) => {
    interrupted?.checkpoint();
    const env = (await isTelemetryEnabled()) ? {} : TELEMETRY_DISABLED_ENV;
    // In the REPL, CTRL-C is a keypress for mongosh, not a signal to atlas, so stop atlas here.
    const controller = new AbortController();
    const watcher = interrupted?.asPromise();
    // `destroy()` also rejects, with null, so only a real interrupt aborts.
    watcher?.promise.catch((err) => err && controller.abort());
    try {
      return await baseRun(file, args, stdio, env, controller.signal);
    } finally {
      watcher?.destroy();
    }
  };
  // A function, not an arrow, so `new Atlas()` works too.
  context.Atlas = function (defaults?: Flags) {
    onCall?.('Atlas');
    return Atlas(defaults, run, onCall);
  };
  context.atlas = Atlas({}, run, onCall);
  return makeCompleter(run);
}
