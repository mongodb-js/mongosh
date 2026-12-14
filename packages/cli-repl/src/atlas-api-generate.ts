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
  summary?: string;
  tags?: string[];
  parameters?: ParameterOrRef[];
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

export function toOperations(spec: Spec): Operation[] {
  const operations: Operation[] = [];
  for (const [urlPath, { parameters, ...methods }] of Object.entries(
    spec.paths
  )) {
    const shared = (parameters ?? []) as ParameterOrRef[];
    for (const [method, op] of Object.entries(
      methods as Record<string, OpenApiOperation>
    )) {
      if (!op.operationId) continue;
      const contentTypes = [
        ...Object.keys(op.requestBody?.content ?? {}),
        ...Object.values(op.responses ?? {}).flatMap((r) =>
          Object.keys(r.content ?? {})
        ),
      ];
      // Dated versions sort as strings. Preview-only operations are left out.
      const version = contentTypes
        .map((t) => /vnd\.atlas\.(\d{4}-\d{2}-\d{2})\+\w+/.exec(t)?.[1])
        .filter((v) => v !== undefined)
        .sort()
        .at(-1);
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
          name: op['x-xgen-operation-id-override'] ?? op.operationId,
          method: method.toUpperCase(),
          path: urlPath,
          query,
          version,
          ...(format === undefined ? {} : { format }),
          summary: op.summary ?? '',
        });
      }
    }
  }
  return operations.sort((a, b) =>
    `${a.tag}.${a.name}`.localeCompare(`${b.tag}.${b.name}`)
  );
}
