// The Atlas Admin API through mongosh's own fetch (proxy and system CA aware).
// The operations are generated from the published OpenAPI spec (scripts/generate-atlas-api.mts), so
// `atlas.clusters.listClusters({ groupId })` sends `GET /api/atlas/v2/groups/{groupId}/clusters`
// with the API version pinned when the table was generated.
// Auth: service accounts only, from the environment, for automations and agents.

import type { RequestInit, Response } from '@mongodb-js/devtools-proxy-support';
import { OPERATIONS } from './atlas-api-operations';

export type Fetch = (url: string, init?: RequestInit) => Promise<Response>;
type Params = Record<string, unknown>;
export type Operation = {
  tag: string;
  name: string;
  method: string;
  path: string;
  query: string[];
  version: string; // e.g. 2024-08-05, or 'preview'
  format?: string; // The success media type when not JSON, e.g. 'csv' or 'gzip'
  unauth?: true; // Sent without credentials, e.g. createEphemeralCluster
};

const SYNTHETIC_PROMISE = Symbol.for('@@mongosh.syntheticPromise');

export type AtlasApiOptions = {
  fetch?: Fetch;
  baseUrl?: string;
  clientId?: string;
  clientSecret?: string;
  operations?: Operation[];
};

// Each tag becomes an own property, e.g. `atlas.clusters.listClusters`. The internals are
// #private, so the Node.js REPL completes `atlas.<TAB>` with tags only, and printing
// `atlas` never shows the credentials.
export class AtlasApi {
  [tag: string]: Record<
    string,
    (params?: Params, body?: unknown) => Promise<unknown>
  >;
  #fetch: Fetch;
  #baseUrl: string;
  #clientId: string | undefined;
  #clientSecret: string | undefined;
  #token: { value: string; expires: number } | undefined;

  constructor({
    fetch = globalThis.fetch as unknown as Fetch,
    baseUrl = 'https://cloud.mongodb.com',
    clientId = process.env.MONGODB_ATLAS_CLIENT_ID,
    clientSecret = process.env.MONGODB_ATLAS_CLIENT_SECRET,
    operations = OPERATIONS,
  }: AtlasApiOptions = {}) {
    this.#fetch = fetch;
    this.#baseUrl = baseUrl;
    this.#clientId = clientId;
    this.#clientSecret = clientSecret;
    for (const op of operations) {
      this[op.tag] ??= Object.create(null);
      // The marker makes mongosh await the returned promise for the user.
      this[op.tag][op.name] = (params, body) =>
        Object.defineProperty(this.#call(op, params, body), SYNTHETIC_PROMISE, {
          value: true,
        });
    }
  }

  async #bearer(): Promise<string> {
    if (this.#token && this.#token.expires > Date.now()) {
      return this.#token.value;
    }
    if (!this.#clientId || !this.#clientSecret) {
      throw new Error(
        'Set MONGODB_ATLAS_CLIENT_ID and MONGODB_ATLAS_CLIENT_SECRET to a service account.'
      );
    }
    const res = await this.#fetch(`${this.#baseUrl}/api/oauth/token`, {
      method: 'POST',
      headers: {
        authorization: `Basic ${Buffer.from(
          `${this.#clientId}:${this.#clientSecret}`
        ).toString('base64')}`,
        'content-type': 'application/x-www-form-urlencoded',
        accept: 'application/json',
      },
      body: 'grant_type=client_credentials',
    });
    // Check the status first: a proxy or gateway can answer with HTML instead of JSON.
    const text = await res.text();
    if (!res.ok) throw new Error(`Atlas login failed: ${res.status} ${text}`);
    const json = JSON.parse(text);
    // Refresh a minute early so a request never carries an expired token.
    this.#token = {
      value: json.access_token,
      expires: Date.now() + (json.expires_in - 60) * 1000,
    };
    return this.#token.value;
  }

  async #call(op: Operation, params: Params = {}, body?: unknown) {
    const mediaType = `application/vnd.atlas.${op.version}`;
    const path = op.path.replace(/\{(\w+)\}/g, (_, key: string) => {
      if (params[key] === undefined) {
        throw new Error(`Missing parameter: ${key}`);
      }
      return encodeURIComponent(String(params[key]));
    });
    const url = new URL(path, this.#baseUrl);
    for (const key of op.query) {
      if (params[key] === undefined) continue;
      // Arrays repeat the parameter, e.g. `m=CONNECTIONS&m=OPCOUNTER_CMD`, like the spec's
      // form-style query parameters expect.
      for (const value of [params[key]].flat()) {
        url.searchParams.append(key, String(value));
      }
    }
    const res = await this.#fetch(url.toString(), {
      method: op.method,
      headers: {
        ...(op.unauth
          ? {}
          : { authorization: `Bearer ${await this.#bearer()}` }),
        accept: `${mediaType}+${op.format ?? 'json'}`,
        ...(body === undefined ? {} : { 'content-type': `${mediaType}+json` }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (res.ok && op.format === 'gzip') {
      return Buffer.from(await res.arrayBuffer());
    }
    const text = await res.text();
    // Error bodies are JSON even for CSV and gzip downloads.
    const result = op.format === undefined || !res.ok ? parseBody(text) : text;
    if (!res.ok) {
      const { errorCode, detail } = (result ?? {}) as {
        errorCode?: string;
        detail?: string;
      };
      throw Object.assign(
        new Error(`${errorCode ?? res.status}: ${detail ?? text}`),
        { status: res.status, response: result }
      );
    }
    return result;
  }
}

// JSON, or the text itself when a body isn't JSON despite the media type, such as the XML
// document from getIdentityProviderMetadata or an HTML error page from a proxy.
function parseBody(text: string): unknown {
  if (!text) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}
