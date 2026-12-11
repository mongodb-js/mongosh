// Shared fixtures for src/atlas/*.spec.ts.

// Resolves with the rejection reason so tests can assert on the specific error without try/catch.
export const rejection = (p: Promise<unknown>): Promise<any> =>
  p.then(
    () => {
      throw new Error('expected promise to reject');
    },
    (e) => e
  );

export const enoent = (): Error =>
  Object.assign(new Error('spawn atlas ENOENT'), { code: 'ENOENT' });

// What a failed captured run rejects with.
export const failedRun = (stderr: string): Error =>
  Object.assign(new Error('atlas exited with code 1'), { stderr });

// Trimmed real output of `atlas clusters --help` (atlas 1.60.2), plus one made-up flag line per kind.
export const CLUSTERS_HELP = `Manage clusters for your project.
The clusters command provides access to your cluster configurations.

Usage:
  atlas clusters [command]

Aliases:
  clusters, cluster

Available Commands:
  list              Return all clusters for your project.
  create            Create a cluster for your project.
  connectionStrings Manage MongoDB cluster connection string.

Flags:
  -h, --help[=true|false]   help for clusters
      --backup[=true|false]   Enables backup.
      --tag stringToString    Tags for the cluster. (default [])

Global Flags:
  -P, --profile string   Name of the profile to use.

Use "atlas clusters [command] --help" for more information about a command.
`;
