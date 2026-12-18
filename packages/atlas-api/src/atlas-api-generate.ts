// Turns the Atlas Admin API v2 OpenAPI spec into the operation table that AtlasApi uses.
// scripts/generate-atlas-api.mts runs it and writes src/atlas-api-operations.ts.
import type { Operation } from './atlas-api';

// Only the parts of the OpenAPI document that the generator reads.
type Parameter = { name: string; in: string };
// Shared parameters such as pageNum are `#/components/parameters/...` references.
type ParameterOrRef = Parameter | { $ref: string };
type Content = { content?: Record<string, unknown> };
type OpenApiOperation = {
  operationId?: string;
  'x-xgen-operation-id-override'?: string;
  tags?: string[];
  parameters?: ParameterOrRef[];
  // `[]` marks an operation that takes no credentials, e.g. under /api/atlas/v2/unauth.
  security?: unknown[];
  requestBody?: Content;
  responses?: Record<string, Content>;
};
type Spec = {
  // Each path holds operations keyed by HTTP method, plus optional shared `parameters`.
  paths: Record<string, Record<string, OpenApiOperation | ParameterOrRef[]>>;
  components: { parameters: Record<string, Parameter> };
};

// 'Database Users' -> 'databaseUsers'
const camel = (tag: string) =>
  tag
    .replace(/[^A-Za-z0-9]+(.)/g, (_, c: string) => c.toUpperCase())
    .replace(/^./, (c) => c.toLowerCase());

// `pinned` is the current table. An operation keeps its version while the spec still offers
// it, because Atlas releases a new dated version of a resource for breaking changes.
export function toOperations(
  spec: Spec,
  pinned: Operation[] = []
): Operation[] {
  const pinnedVersions = new Map(pinned.map((op) => [op.name, op.version]));
  const operations: Operation[] = [];
  for (const [urlPath, { parameters, ...methods }] of Object.entries(
    spec.paths
  )) {
    const shared = (parameters ?? []) as ParameterOrRef[];
    for (const [method, op] of Object.entries(
      methods as Record<string, OpenApiOperation>
    )) {
      if (!op.operationId) continue;
      const name = op['x-xgen-operation-id-override'] ?? op.operationId;
      const contentTypes = [
        ...Object.keys(op.requestBody?.content ?? {}),
        ...Object.values(op.responses ?? {}).flatMap((r) =>
          Object.keys(r.content ?? {})
        ),
      ];
      // Dated versions sort as strings. An operation with only a preview version uses
      // `preview` until Atlas releases a dated one.
      const dated = contentTypes
        .map((t) => /vnd\.atlas\.(\d{4}-\d{2}-\d{2})\+\w+/.exec(t)?.[1])
        .filter((v) => v !== undefined)
        .sort();
      const versions =
        dated.length === 0 &&
        contentTypes.some((t) => t.includes('vnd.atlas.preview+'))
          ? ['preview']
          : dated;
      const pinnedVersion = pinnedVersions.get(name);
      const version =
        pinnedVersion && versions.includes(pinnedVersion)
          ? pinnedVersion
          : versions.at(-1);
      if (!version) continue;
      // Prefer JSON. Downloads only answer with another media type, e.g. `+csv` or `+gzip`.
      const formats = Object.entries(op.responses ?? {})
        .filter(([code]) => code.startsWith('2'))
        .flatMap(([, r]) => Object.keys(r.content ?? {}))
        .map((t) => t.split(`vnd.atlas.${version}+`)[1])
        .filter((f) => f !== undefined);
      const format = formats.includes('json') ? undefined : formats[0];
      const params = [...shared, ...(op.parameters ?? [])].map((p) =>
        '$ref' in p ? spec.components.parameters[p.$ref.split('/').pop()!] : p
      );
      const query = params.filter((p) => p.in === 'query').map((p) => p.name);
      for (const tag of op.tags ?? []) {
        operations.push({
          tag: camel(tag),
          name,
          method: method.toUpperCase(),
          path: urlPath,
          query,
          version,
          ...(format === undefined ? {} : { format }),
          ...(op.security?.length === 0 ? { unauth: true } : {}),
        });
      }
    }
  }
  return operations.sort((a, b) =>
    `${a.tag}.${a.name}`.localeCompare(`${b.tag}.${b.name}`)
  );
}
