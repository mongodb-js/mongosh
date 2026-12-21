// The Atlas Admin API through mongosh's own fetch (proxy and system CA aware).
// The operations are generated from the published OpenAPI spec (scripts/generate-atlas-api.mts), so
// `atlas.clusters.listClusters({ groupId })` sends `GET /api/atlas/v2/groups/{groupId}/clusters`
// with the API version pinned when the table was generated.
// Auth: a service account from the environment, for automations and agents, or otherwise a
// user login through @mongodb-js/oidc-plugin, for humans: in the browser (OAuth Authorization
// Code + PKCE), or with a code entered on another device (Device Authorization Grant) when
// the caller allows it.

import type { RequestInit, Response } from '@mongodb-js/devtools-proxy-support';
import {
  createMongoDBOIDCPlugin,
  type MongoDBOIDCPlugin,
  type MongoDBOIDCPluginOptions,
} from '@mongodb-js/oidc-plugin';
import { OPERATIONS } from './atlas-api-operations';
import { oidcServerRequestHandler, type ProductInfo } from './oidc-handler';

export type Fetch = (url: string, init?: RequestInit) => Promise<Response>;
type Params = Record<string, unknown>;
// An access token, and for a user login the id the plugin gave its token set.
type Bearer = { value: string; tokenSetId?: string };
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

// The public (secretless) OAuth client for the browser login. This is the Atlas CLI's client
// from the Atlas authorization server's seed catalog. It is registered for the loopback redirect
// below, and the server ignores the port of loopback redirects (RFC 8252 section 7.3), so the
// plugin listens on any free port.
// TODO: register a client of mongosh's own, so that the consent page names mongosh.
export const ATLAS_OAUTH_CLIENT_ID = '5cc53c56-022d-41e7-928f-46621e62f8c1';
const ATLAS_OAUTH_REDIRECT_URI = 'http://127.0.0.1:0/atlas-cli/callback';
// How long a browser login may take before the attempt is abandoned, so that a login the user
// never finishes doesn't block every later call.
const LOGIN_TIMEOUT_MS = 5 * 60 * 1000;

// The plugin options a caller may set. The rest describe the Atlas authorization server.
// allowedFlows defaults to the browser login only. With 'device-auth' added, the plugin falls
// back to the Device Authorization Grant when it cannot open a browser, and tells the user
// where to enter the code through notifyDeviceFlow.
export type AtlasLoginOptions = Pick<
  MongoDBOIDCPluginOptions,
  | 'allowedFlows'
  | 'notifyDeviceFlow'
  | 'openBrowser'
  | 'openBrowserTimeout'
  | 'redirectServerRequestHandler'
  | 'logger'
> & {
  // The plugin accepts any object shaped like an AbortSignal, but AbortSignal.any() needs one.
  signal?: AbortSignal;
};

export type AtlasApiOptions = {
  fetch?: Fetch;
  baseUrl?: string;
  // A service account. Without one, the first call logs in the user.
  clientId?: string;
  clientSecret?: string;
  // The issuer of the Atlas authorization server, derived from baseUrl by default.
  authServerUrl?: string;
  oauthClientId?: string;
  login?: AtlasLoginOptions;
  // Shown on the pages the browser displays when the login returns to the application.
  // Without them, the plugin serves plain-text pages.
  productInfo?: ProductInfo;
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
  #authServerUrl: string | undefined;
  #oauthClientId: string;
  #loginOptions: AtlasLoginOptions;
  #productInfo: ProductInfo | undefined;
  #plugin: MongoDBOIDCPlugin | undefined;
  #closed = new AbortController();

  constructor({
    fetch = globalThis.fetch as unknown as Fetch,
    baseUrl = 'https://cloud.mongodb.com',
    clientId = process.env.MONGODB_ATLAS_CLIENT_ID,
    clientSecret = process.env.MONGODB_ATLAS_CLIENT_SECRET,
    authServerUrl = process.env.MONGODB_ATLAS_AUTH_SERVER_URL || undefined,
    oauthClientId = ATLAS_OAUTH_CLIENT_ID,
    login = {},
    productInfo,
    operations = OPERATIONS,
  }: AtlasApiOptions = {}) {
    this.#fetch = fetch;
    this.#baseUrl = baseUrl;
    this.#clientId = clientId;
    this.#clientSecret = clientSecret;
    this.#authServerUrl = authServerUrl;
    this.#oauthClientId = oauthClientId;
    this.#loginOptions = login;
    this.#productInfo = productInfo;
    for (const op of operations) {
      this[op.tag] ??= Object.create(null);
      // The marker makes mongosh await the returned promise for the user.
      this[op.tag][op.name] = (params, body) =>
        Object.defineProperty(this.#call(op, params, body), SYNTHETIC_PROMISE, {
          value: true,
        });
    }
  }

  // Cancels a pending browser login and stops the plugin's background token refreshes.
  // A static method, so that it doesn't show up when completing `atlas.<TAB>`.
  static async close(api: AtlasApi): Promise<void> {
    api.#closed.abort(new Error('The Atlas API client was closed'));
    await api.#plugin?.destroy();
  }

  // `rejected` is the bearer of an earlier attempt that Atlas answered with 401, e.g. because
  // the session was revoked or the user logged out elsewhere. It is never handed out again.
  async #bearer(rejected?: Bearer): Promise<Bearer> {
    if (this.#clientId && this.#clientSecret) {
      return await this.#serviceAccountBearer(
        this.#clientId,
        this.#clientSecret,
        rejected
      );
    }
    // Half a service account is a configuration mistake. Opening a browser instead would hide
    // it, and would leave an automation waiting for a login nobody completes.
    if (this.#clientId || this.#clientSecret) {
      throw new Error(
        'Set both MONGODB_ATLAS_CLIENT_ID and MONGODB_ATLAS_CLIENT_SECRET to use a service account, or neither to log in through the browser.'
      );
    }
    return await this.#userBearer(rejected);
  }

  // The plugin caches the tokens, refreshes them before they expire and only opens the
  // browser again when refreshing fails. Concurrent calls share a single login.
  // Passing the id of a rejected token set makes the plugin discard it and refresh it or log
  // in again, like the driver does when a server rejects a token.
  async #userBearer(rejected?: Bearer): Promise<Bearer> {
    const issuer = this.#authServerUrl ?? authServerFromBaseUrl(this.#baseUrl);
    const productInfo = this.#productInfo;
    this.#plugin ??= createMongoDBOIDCPlugin({
      ...this.#loginOptions,
      signal: AbortSignal.any(
        [this.#closed.signal, this.#loginOptions.signal].filter(
          (signal) => signal !== undefined
        )
      ),
      redirectServerRequestHandler:
        this.#loginOptions.redirectServerRequestHandler ??
        (productInfo &&
          ((info) => oidcServerRequestHandler(productInfo, info))),
      allowedFlows: this.#loginOptions.allowedFlows ?? ['auth-code'],
      redirectURI: ATLAS_OAUTH_REDIRECT_URI,
      // node-fetch's and the built-in Response differ in types only.
      customFetch: this.#fetch as unknown as NonNullable<
        MongoDBOIDCPluginOptions['customFetch']
      >,
      // The Atlas authorization server is an OAuth 2.0 server, not an OpenID provider: it
      // publishes RFC 8414 metadata, issues no ID token to check a nonce against, and has no
      // use for the `openid` and `offline_access` scopes.
      discoveryAlgorithm: 'oauth2',
      skipNonceInAuthCodeRequest: true,
      defaultScopes: [],
    });
    try {
      const { accessToken, refreshToken } =
        await this.#plugin.mongoClientOptions.authMechanismProperties.OIDC_HUMAN_CALLBACK(
          {
            version: 1,
            idpInfo: { issuer, clientId: this.#oauthClientId },
            refreshToken: rejected?.tokenSetId,
            timeoutContext: AbortSignal.timeout(LOGIN_TIMEOUT_MS),
          }
        );
      // The plugin's `refreshToken` is an opaque id of the token set, not the refresh token.
      return { value: accessToken, tokenSetId: refreshToken };
    } catch (err) {
      throw Object.assign(
        new Error(
          `Atlas login failed: ${(err as Error)?.message ?? String(err)}. ` +
            'To use a service account instead, set MONGODB_ATLAS_CLIENT_ID and MONGODB_ATLAS_CLIENT_SECRET.'
        ),
        { cause: err }
      );
    }
  }

  async #serviceAccountBearer(
    clientId: string,
    clientSecret: string,
    rejected?: Bearer
  ): Promise<Bearer> {
    if (rejected && this.#token?.value === rejected.value) {
      this.#token = undefined;
    }
    if (this.#token && this.#token.expires > Date.now()) {
      return { value: this.#token.value };
    }
    const res = await this.#fetch(`${this.#baseUrl}/api/oauth/token`, {
      method: 'POST',
      headers: {
        authorization: `Basic ${Buffer.from(
          `${clientId}:${clientSecret}`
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
    return { value: this.#token.value };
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
    const send = (bearer: Bearer | undefined) =>
      this.#fetch(url.toString(), {
        method: op.method,
        headers: {
          ...(bearer ? { authorization: `Bearer ${bearer.value}` } : {}),
          accept: `${mediaType}+${op.format ?? 'json'}`,
          ...(body === undefined
            ? {}
            : { 'content-type': `${mediaType}+json` }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    // Operations marked unauth are sent without credentials, so they need no token.
    const bearer = op.unauth ? undefined : await this.#bearer();
    let res = await send(bearer);
    // A 401 means Atlas no longer accepts the token, although it has not expired yet (e.g. the
    // session was revoked). Get a new one and retry once, instead of sending the dead token
    // until it expires.
    if (res.status === 401 && bearer) {
      await res.text().catch(() => undefined); // Release the connection.
      res = await send(await this.#bearer(bearer));
    }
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

// The authorization server that belongs to an Atlas host, like the Atlas CLI derives it:
// cloud.mongodb.com -> authorize.mongodb.com, cloud-dev.mongodb.com -> authorize-dev.mongodb.com.
export function authServerFromBaseUrl(baseUrl: string): string {
  const url = new URL(baseUrl);
  const [label] = url.hostname.split('.');
  if (label === 'cloud' || label.startsWith('cloud-')) {
    return `${url.protocol}//authorize${url.host.slice('cloud'.length)}`;
  }
  throw new Error(
    `Cannot infer the Atlas authorization server for ${baseUrl}. Set MONGODB_ATLAS_AUTH_SERVER_URL to its issuer URL.`
  );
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
