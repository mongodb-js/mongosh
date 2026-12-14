// PoC: the Atlas Admin API through mongosh's own fetch (proxy and system CA aware).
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
  version: string; // e.g. 2024-08-05
  summary: string;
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
      this[op.tag] ??= {};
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
    const json: any = await res.json();
    if (!res.ok) throw new Error(`Atlas login failed: ${JSON.stringify(json)}`);
    // Refresh a minute early so a request never carries an expired token.
    this.#token = {
      value: json.access_token,
      expires: Date.now() + (json.expires_in - 60) * 1000,
    };
    return this.#token.value;
  }

  async #call(op: Operation, params: Params = {}, body?: unknown) {
    const contentType = `application/vnd.atlas.${op.version}+json`;
    const path = op.path.replace(/\{(\w+)\}/g, (_, key: string) => {
      if (params[key] === undefined) {
        throw new Error(`Missing parameter: ${key}`);
      }
      return encodeURIComponent(String(params[key]));
    });
    const url = new URL(path, this.#baseUrl);
    for (const key of op.query) {
      if (params[key] !== undefined) {
        url.searchParams.set(key, String(params[key]));
      }
    }
    const res = await this.#fetch(url.toString(), {
      method: op.method,
      headers: {
        authorization: `Bearer ${await this.#bearer()}`,
        accept: contentType,
        ...(body === undefined ? {} : { 'content-type': contentType }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    const json = text ? JSON.parse(text) : undefined;
    if (!res.ok) {
      throw Object.assign(
        new Error(`${json?.errorCode ?? res.status}: ${json?.detail ?? text}`),
        { status: res.status, response: json }
      );
    }
    return json;
  }
}
