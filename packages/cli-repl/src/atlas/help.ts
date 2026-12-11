import { toAtlasError, defaultRun, type Run } from './utils';

// shell-api's markers for "print this as a Help object" (see packages/shell-api/src/help.ts).
const SHELL_API_TYPE = Symbol.for('@@mongosh.shellApiType');
const AS_PRINTABLE = Symbol.for('@@mongosh.asPrintable');
const DOCS_BASE_URL = 'https://www.mongodb.com/docs/atlas/cli/current/command/';

export type CommandInfo = {
  description: string;
  commands: { name: string; description: string }[];
  flags: { name: string; type?: string; description: string }[];
};

// Matches cobra flag lines, e.g. `  -o, --output string   Output format.` or `  --backup[=true|false]   Flag...`
const FLAG_LINE =
  /^\s+(?:-\w, )?--([\w-]+)(\[=true\|false\])?(?: (\w+))?\s{2,}(.*)$/;
// The longest command name is followed by a single space, so only one is required.
const COMMAND_LINE = /^\s+(\S+)\s+(.*)$/;
const SECTION_HEADER = /^([A-Z][A-Za-z ]*):$/;

// Parses the output of `atlas <path> --help`. Cobra prints the description first,
// then sections like `Usage:`, `Available Commands:`, `Flags:` and `Global Flags:`.
export function parseHelp(text: string): CommandInfo {
  const sections: Record<string, string[]> = { Description: [] };
  let current = 'Description';
  for (const line of text.split('\n')) {
    const header = SECTION_HEADER.exec(line);
    if (header) {
      current = header[1];
      sections[current] = [];
    } else {
      sections[current].push(line);
    }
  }

  const commands = (sections['Available Commands'] ?? []).flatMap((line) => {
    const match = COMMAND_LINE.exec(line);
    return match ? [{ name: match[1], description: match[2] }] : [];
  });

  const flagLines = [
    ...(sections['Flags'] ?? []),
    ...(sections['Global Flags'] ?? []),
  ];
  const flags = flagLines.flatMap((line) => {
    const match = FLAG_LINE.exec(line);
    if (!match || match[1] === 'help') {
      return [];
    }
    const [, name, isBoolean, type, description] = match;
    return [{ name, type: isBoolean ? 'boolean' : type, description }];
  });

  return {
    description: sections.Description.join('\n').trim(),
    commands,
    flags,
  };
}

export type Describe = (path: string[]) => Promise<CommandInfo>;

// One cache per runner, shared by help and autocompletion. `--help` is local and never calls Atlas.
const describers = new WeakMap<Run, Describe>();
export function describerFor(run: Run): Describe {
  let describe = describers.get(run);
  if (describe) {
    return describe;
  }
  const cache = new Map<string, Promise<CommandInfo>>();
  describe = (path) => {
    const key = path.join(' ');
    let info = cache.get(key);
    if (!info) {
      info = run('atlas', [...path, '--help'], 'pipe').then(
        (stdout) => parseHelp(stdout ?? ''),
        (err) => {
          cache.delete(key); // retry next time, e.g. after atlas gets installed
          throw toAtlasError(err);
        }
      );
      cache.set(key, info);
    }
    return info;
  };
  describers.set(run, describe);
  return describe;
}

function toHelpProperties(path: string[], info: CommandInfo) {
  // mongosh's help formatter skips empty lines, so a single space stands in for a blank line.
  const blankLine = { description: ' ' };
  // One entry per line, so that every line of the description gets indented.
  const attr: { name?: string; description: string }[] = info.description
    .split('\n')
    .map((line) => ({ description: line.trim() || ' ' }));
  if (path.length === 0) {
    attr.push(
      blankLine,
      {
        description:
          'Usage: atlas.<command>.<subcommand>(...args, { flag: value })',
      },
      {
        description:
          'Scope flags with atlas.with({ profile: "..." }) or Atlas({ profile: "..." }).',
      },
      {
        description:
          'Pass a JS object to a file flag with { file: atlas.jsonFile({ ... }) }.',
      }
    );
  }
  const commands = info.commands.filter((c) => c.name !== 'help');
  if (commands.length > 0) {
    attr.push(blankLine, { description: 'Commands:' }, ...commands);
  }
  if (info.flags.length > 0) {
    attr.push(
      blankLine,
      { description: 'Flags (pass as the last argument):' },
      ...info.flags.map((flag) => ({
        name: flag.type ? `${flag.name} <${flag.type}>` : flag.name,
        description: flag.description,
      }))
    );
  }
  const fullPath = ['atlas', ...path];
  return {
    help: fullPath.join('.'),
    docs: `${DOCS_BASE_URL}${fullPath.join('-')}/`,
    attr,
  };
}

// Works like shell-api's `.help`: both `atlas.clusters.help` and `atlas.clusters.help()`
// print as Help. The content is fetched lazily when mongosh prints it.
export function makeHelp(path: string[], describe: Describe): () => object {
  const help = {
    [SHELL_API_TYPE]: 'Help',
    [AS_PRINTABLE]: async () => toHelpProperties(path, await describe(path)),
  };
  const helpFunction = () => help;
  Object.setPrototypeOf(helpFunction, help);
  return helpFunction;
}

// Properties every atlas node has besides its subcommands. The root also has `jsonFile`.
const BUILTIN_PROPERTIES = ['help', 'with'];

// Matches `atlas.clusters.cr` at the end of the input. Captures the path and the partial name.
const ATLAS_CHAIN = /(?:^|[^\w$.])atlas((?:\.[A-Za-z_$][\w$]*)*)\.([\w$]*)$/;
// Matches a flag name being typed in the call's options object, e.g. `atlas.clusters.create('x', { ti`.
// Captures the path and the partial flag name, which must follow `{` or `,`.
const ATLAS_FLAG =
  /(?:^|[^\w$.])atlas((?:\.[A-Za-z_$][\w$]*)+)\([^()]*\{(?:[^{}]*,)?\s*([\w$]*)$/;

// Node's REPL completer skips Proxies, so mongosh asks this for `atlas.` completions.
// Limited to the `atlas` global on the current line: not variables, not multi-line options objects.
export function makeCompleter(
  run: Run = defaultRun
): (text: string) => Promise<string[]> {
  const describe = describerFor(run);

  const complete = async (
    text: string,
    path: string[],
    partial: string,
    namesOf: (info: CommandInfo) => string[]
  ): Promise<string[]> => {
    let info: CommandInfo;
    try {
      info = await describe(path);
    } catch {
      return [];
    }
    const prefix = text.slice(0, text.length - partial.length);
    return namesOf(info)
      .filter((name) => name.startsWith(partial))
      .map((name) => prefix + name);
  };
  const toPath = (chain: string) => chain.split('.').filter(Boolean);

  return async (text) => {
    const flag = ATLAS_FLAG.exec(text);
    if (flag) {
      return await complete(text, toPath(flag[1]), flag[2], (info) =>
        info.flags.map((f) => f.name)
      );
    }
    const chain = ATLAS_CHAIN.exec(text);
    if (chain) {
      const path = toPath(chain[1]);
      return await complete(text, path, chain[2], (info) => [
        ...info.commands.map((c) => c.name).filter((name) => name !== 'help'),
        ...BUILTIN_PROPERTIES,
        ...(path.length === 0 ? ['jsonFile'] : []),
      ]);
    }
    return [];
  };
}
