import { expect } from 'chai';
import sinon from 'sinon';
import {
  AtlasApi,
  ATLAS_OAUTH_CLIENT_ID,
  authServerFromBaseUrl,
  type Operation,
} from './atlas-api';
import { OPERATIONS } from './atlas-api-operations';
import { toOperations } from './atlas-api-generate';

const CREATE_CLUSTER: Operation = {
  tag: 'clusters',
  name: 'createCluster',
  method: 'POST',
  path: '/api/atlas/v2/groups/{groupId}/clusters',
  query: ['pretty'],
  version: '2024-10-23',
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status });

const op = (overrides: Partial<Operation>): Operation => ({
  ...CREATE_CLUSTER,
  method: 'GET',
  query: [],
  ...overrides,
});

describe('AtlasApi', function () {
  let fetch: sinon.SinonStub;
  let atlas: any;

  beforeEach(function () {
    fetch = sinon.stub();
    fetch
      .withArgs('https://cloud.mongodb.com/api/oauth/token')
      .callsFake(() =>
        Promise.resolve(json({ access_token: 'tok', expires_in: 3600 }))
      );
    fetch.callsFake(() => Promise.resolve(json({ name: 'c1' }, 201)));
    atlas = new AtlasApi({
      fetch,
      clientId: 'id',
      clientSecret: 'secret',
      operations: [
        CREATE_CLUSTER,
        op({
          tag: 'monitoringAndLogs',
          name: 'getProcessMeasurements',
          path: '/api/atlas/v2/groups/{groupId}/processes/{processId}/measurements',
          query: ['m'],
        }),
        op({
          tag: 'federatedAuthentication',
          name: 'getIdentityProviderMetadata',
          path: '/api/atlas/v2/metadata.xml',
        }),
        op({
          tag: 'monitoringAndLogs',
          name: 'downloadClusterLog',
          path: '/api/atlas/v2/logs.gz',
          format: 'gzip',
        }),
      ],
    });
  });

  it('exposes operations as plain objects so the REPL can complete them', function () {
    expect(Object.keys(atlas)).to.deep.equal([
      'clusters',
      'monitoringAndLogs',
      'federatedAuthentication',
    ]);
    expect(Object.keys(atlas.clusters)).to.deep.equal(['createCluster']);
  });

  it('sends the operation with its pinned version and a service account token', async function () {
    const result = await atlas.clusters.createCluster(
      { groupId: 'g1', pretty: true },
      { name: 'c1' }
    );
    expect(result).to.deep.equal({ name: 'c1' });
    const [url, init] = fetch.lastCall.args;
    expect(url).to.equal(
      'https://cloud.mongodb.com/api/atlas/v2/groups/g1/clusters?pretty=true'
    );
    expect(init).to.deep.include({ method: 'POST', body: '{"name":"c1"}' });
    expect(init.headers).to.deep.equal({
      authorization: 'Bearer tok',
      accept: 'application/vnd.atlas.2024-10-23+json',
      'content-type': 'application/vnd.atlas.2024-10-23+json',
    });
  });

  it('fetches a new service account token when Atlas rejects the cached one', async function () {
    let tokens = 0;
    fetch
      .withArgs('https://cloud.mongodb.com/api/oauth/token')
      .callsFake(() =>
        Promise.resolve(
          json({ access_token: `tok${++tokens}`, expires_in: 3600 })
        )
      );
    fetch
      .withArgs('https://cloud.mongodb.com/api/atlas/v2/groups/g1/clusters')
      .callsFake((_url, init) =>
        Promise.resolve(
          init.headers.authorization === 'Bearer tok1'
            ? json({ errorCode: 'UNAUTHORIZED' }, 401)
            : json({ name: 'c1' }, 201)
        )
      );
    expect(
      await atlas.clusters.createCluster({ groupId: 'g1' }, {})
    ).to.deep.equal({ name: 'c1' });
    expect(tokens).to.equal(2);
    expect(fetch.lastCall.args[1].headers.authorization).to.equal(
      'Bearer tok2'
    );
  });

  it('sends an unauthenticated preview operation without credentials', async function () {
    atlas = new AtlasApi({
      fetch,
      operations: [
        op({
          tag: 'ephemeralClusters',
          name: 'createEphemeralCluster',
          method: 'POST',
          path: '/api/atlas/v2/unauth/ephemeralClusters:create',
          version: 'preview',
          unauth: true,
        }),
      ],
    });
    await atlas.ephemeralClusters.createEphemeralCluster(
      {},
      { clusterName: 'e1' }
    );
    expect(fetch.callCount).to.equal(1);
    const [url, init] = fetch.lastCall.args;
    expect(url).to.equal(
      'https://cloud.mongodb.com/api/atlas/v2/unauth/ephemeralClusters:create'
    );
    expect(init.headers).to.deep.equal({
      accept: 'application/vnd.atlas.preview+json',
      'content-type': 'application/vnd.atlas.preview+json',
    });
  });

  it('rejects with the Atlas error code and detail', async function () {
    fetch.callsFake(() =>
      Promise.resolve(
        json({ errorCode: 'GROUP_NOT_FOUND', detail: 'No group g1.' }, 404)
      )
    );
    const err = await atlas.clusters
      .createCluster({ groupId: 'g1' }, {})
      .catch((e: Error) => e);
    expect(err.message).to.equal('GROUP_NOT_FOUND: No group g1.');
  });

  it('repeats array query parameters', async function () {
    await atlas.monitoringAndLogs.getProcessMeasurements({
      groupId: 'g1',
      processId: 'p1',
      m: ['CONNECTIONS', 'OPCOUNTER_CMD'],
    });
    expect(fetch.lastCall.args[0]).to.equal(
      'https://cloud.mongodb.com/api/atlas/v2/groups/g1/processes/p1/measurements?m=CONNECTIONS&m=OPCOUNTER_CMD'
    );
  });

  it('returns a body that is not JSON as text', async function () {
    fetch.callsFake(() =>
      Promise.resolve(new Response('<md:EntityDescriptor/>'))
    );
    expect(
      await atlas.federatedAuthentication.getIdentityProviderMetadata()
    ).to.equal('<md:EntityDescriptor/>');
  });

  it('accepts and returns gzip downloads as a Buffer', async function () {
    fetch.callsFake(() =>
      Promise.resolve(new Response(new Uint8Array([0x1f, 0x8b])))
    );
    const result = await atlas.monitoringAndLogs.downloadClusterLog();
    expect(fetch.lastCall.args[1].headers.accept).to.equal(
      'application/vnd.atlas.2024-10-23+gzip'
    );
    expect(Buffer.isBuffer(result)).to.equal(true);
    expect([...result]).to.deep.equal([0x1f, 0x8b]);
  });

  it('reports the Atlas error code for a download', async function () {
    fetch.callsFake(() =>
      Promise.resolve(
        json({ errorCode: 'CLUSTER_NOT_FOUND', detail: 'No cluster.' }, 404)
      )
    );
    const err = await atlas.monitoringAndLogs
      .downloadClusterLog()
      .catch((e: Error) => e);
    expect(err.message).to.equal('CLUSTER_NOT_FOUND: No cluster.');
  });

  it('keeps the HTTP status when an error body is not JSON', async function () {
    fetch.callsFake(() =>
      Promise.resolve(new Response('<html>Bad Gateway</html>', { status: 502 }))
    );
    const err = await atlas.clusters
      .createCluster({ groupId: 'g1' }, {})
      .catch((e: Error) => e);
    expect(err.message).to.equal('502: <html>Bad Gateway</html>');
    expect(err.status).to.equal(502);
  });

  it('reports the login status when the token endpoint does not answer with JSON', async function () {
    fetch
      .withArgs('https://cloud.mongodb.com/api/oauth/token')
      .callsFake(() =>
        Promise.resolve(new Response('<html>Forbidden</html>', { status: 403 }))
      );
    const err = await atlas.clusters
      .createCluster({ groupId: 'g1' }, {})
      .catch((e: Error) => e);
    expect(err.message).to.equal(
      'Atlas login failed: 403 <html>Forbidden</html>'
    );
  });

  it('ships the generated operations by default', function () {
    expect(OPERATIONS).to.have.length.above(500);
    expect(Object.keys(new AtlasApi().clusters)).to.include('listClusters');
  });
});

describe('AtlasApi browser login', function () {
  const ISSUER = 'https://authorize.mongodb.com';
  let fetch: sinon.SinonStub;
  let tokenRequests: URLSearchParams[];
  let authorizeUrls: URL[];
  let callbackPages: { status: number; headers: Headers; body: string }[];
  let callbackParams: Record<string, string>;
  let deviceRequests: URLSearchParams[];
  let atlas: any;

  // Plays the browser: follows the plugin's local redirect to the authorization endpoint and
  // returns to the loopback callback the way the Atlas consent page does.
  // The plugin may finish before the browser has read the page, so tests that check the page
  // await this, and afterEach drains it so that no page lands in the next test's state.
  let browserDone: Promise<void>[];
  function openBrowser(opts: { url: string }): Promise<void> {
    const done = browse(opts);
    browserDone.push(done);
    return done;
  }
  async function browse({ url }: { url: string }): Promise<void> {
    const local = await globalThis.fetch(url, { redirect: 'manual' });
    const authorizeUrl = new URL(local.headers.get('location') ?? '');
    authorizeUrls.push(authorizeUrl);
    const callback = new URL(
      authorizeUrl.searchParams.get('redirect_uri') ?? ''
    );
    callback.searchParams.set('code', `code${authorizeUrls.length}`);
    callback.searchParams.set(
      'state',
      authorizeUrl.searchParams.get('state') ?? ''
    );
    callback.searchParams.set('iss', ISSUER);
    for (const [key, value] of Object.entries(callbackParams)) {
      callback.searchParams.set(key, value);
    }
    const page = await globalThis.fetch(callback);
    callbackPages.push({
      status: page.status,
      headers: page.headers,
      body: await page.text(),
    });
  }

  beforeEach(function () {
    tokenRequests = [];
    authorizeUrls = [];
    callbackPages = [];
    browserDone = [];
    callbackParams = {};
    deviceRequests = [];
    fetch = sinon.stub();
    fetch
      .withArgs(`${ISSUER}/.well-known/oauth-authorization-server`)
      .callsFake(() =>
        Promise.resolve(
          json({
            issuer: ISSUER,
            authorization_endpoint: 'https://cloud.mongodb.com/oauth/authorize',
            token_endpoint: `${ISSUER}/tokens`,
            device_authorization_endpoint: `${ISSUER}/device/authorize`,
            response_types_supported: ['code'],
            code_challenge_methods_supported: ['S256'],
            authorization_response_iss_parameter_supported: true,
          })
        )
      );
    fetch.withArgs(`${ISSUER}/tokens`).callsFake((_url, init) => {
      const body = new URLSearchParams(String(init.body));
      tokenRequests.push(body);
      return Promise.resolve(
        json({
          access_token: `user-token${tokenRequests.length}`,
          refresh_token: `refresh${tokenRequests.length}`,
          token_type: 'Bearer',
          // Long enough that the plugin reuses the token instead of refreshing it (it
          // refreshes tokens with less than 5 minutes left), which keeps the counts stable.
          expires_in: 3600,
        })
      );
    });
    fetch.withArgs(`${ISSUER}/device/authorize`).callsFake((_url, init) => {
      deviceRequests.push(new URLSearchParams(String(init.body)));
      return Promise.resolve(
        json({
          device_code: 'device1',
          user_code: 'ABCD-EFGH',
          verification_uri: 'https://cloud.mongodb.com/activate',
          expires_in: 600,
          interval: 1,
        })
      );
    });
    fetch.callsFake(() => Promise.resolve(json({ name: 'c1' })));
    atlas = new AtlasApi({
      fetch,
      clientId: '',
      clientSecret: '',
      login: { openBrowser },
      operations: [CREATE_CLUSTER],
    });
  });

  afterEach(async function () {
    await Promise.allSettled(browserDone);
    await AtlasApi.close(atlas);
  });

  it('logs in through the browser with Authorization Code + PKCE when there is no service account', async function () {
    expect(
      await atlas.clusters.createCluster({ groupId: 'g1' }, {})
    ).to.deep.equal({ name: 'c1' });

    expect(authorizeUrls).to.have.length(1);
    const query = authorizeUrls[0].searchParams;
    expect(authorizeUrls[0].origin + authorizeUrls[0].pathname).to.equal(
      'https://cloud.mongodb.com/oauth/authorize'
    );
    expect(query.get('client_id')).to.equal(ATLAS_OAUTH_CLIENT_ID);
    expect(query.get('response_type')).to.equal('code');
    expect(query.get('code_challenge_method')).to.equal('S256');
    expect(query.get('nonce')).to.equal(null);
    expect(query.get('scope') ?? '').to.equal('');
    const redirect = new URL(query.get('redirect_uri') ?? '');
    expect(redirect.hostname).to.equal('127.0.0.1');
    expect(redirect.pathname).to.equal('/atlas-cli/callback');
    expect(redirect.port).to.not.equal('0');

    expect(tokenRequests).to.have.length(1);
    expect(Object.fromEntries(tokenRequests[0])).to.deep.include({
      grant_type: 'authorization_code',
      code: 'code1',
      client_id: ATLAS_OAUTH_CLIENT_ID,
      redirect_uri: query.get('redirect_uri'),
    });
    expect(tokenRequests[0].get('code_verifier')).to.be.a('string');
    expect(
      fetch.withArgs('https://cloud.mongodb.com/api/oauth/token').called
    ).to.equal(false);
    expect(fetch.lastCall.args[1].headers.authorization).to.equal(
      'Bearer user-token1'
    );
  });

  it('shows the success page after the login', async function () {
    atlas = new AtlasApi({
      fetch,
      clientId: '',
      clientSecret: '',
      login: { openBrowser },
      productInfo: {
        productName: 'Test Product',
        productDocsLink: 'https://example.com/docs',
      },
      operations: [CREATE_CLUSTER],
    });
    await atlas.clusters.createCluster({ groupId: 'g1' }, {});
    await Promise.all(browserDone);
    expect(callbackPages).to.have.length(1);
    const [page] = callbackPages;
    expect(page.status).to.equal(200);
    expect(page.headers.get('content-type')).to.equal(
      'text/html; charset=utf-8'
    );
    expect(page.headers.get('content-security-policy')).to.include(
      "default-src 'self'"
    );
    expect(page.body).to.include('Test Product');
  });

  it('falls back to plain-text pages without product info', async function () {
    await atlas.clusters.createCluster({ groupId: 'g1' }, {});
    await Promise.all(browserDone);
    expect(callbackPages).to.have.length(1);
    expect(callbackPages[0].headers.get('content-type')).to.match(
      /^text\/plain/
    );
  });

  it('shows the error page when the login is rejected', async function () {
    callbackParams = {
      error: 'access_denied',
      error_description: 'The user said no',
    };
    atlas = new AtlasApi({
      fetch,
      clientId: '',
      clientSecret: '',
      login: { openBrowser },
      productInfo: {
        productName: 'Test Product',
        productDocsLink: 'https://example.com/docs',
      },
      operations: [CREATE_CLUSTER],
    });
    const err = await atlas.clusters
      .createCluster({ groupId: 'g1' }, {})
      .catch((e: Error) => e);
    expect(err.message).to.match(/^Atlas login failed: /);
    await Promise.all(browserDone);
    expect(callbackPages).to.have.length(1);
    const [page] = callbackPages;
    expect(page.headers.get('content-type')).to.equal(
      'text/html; charset=utf-8'
    );
    expect(page.body).to.include('Test Product');
    expect(page.body).to.include('The user said no');
  });

  it('reuses the token for later and concurrent calls', async function () {
    await Promise.all([
      atlas.clusters.createCluster({ groupId: 'g1' }, {}),
      atlas.clusters.createCluster({ groupId: 'g2' }, {}),
    ]);
    await atlas.clusters.createCluster({ groupId: 'g3' }, {});
    expect(authorizeUrls).to.have.length(1);
    expect(tokenRequests).to.have.length(1);
    expect(fetch.lastCall.args[1].headers.authorization).to.equal(
      'Bearer user-token1'
    );
  });

  it('drops a token that Atlas rejects and retries once with a new one', async function () {
    fetch
      .withArgs('https://cloud.mongodb.com/api/atlas/v2/groups/g1/clusters')
      .callsFake((_url, init) =>
        Promise.resolve(
          init.headers.authorization === 'Bearer user-token1'
            ? json({ errorCode: 'UNAUTHORIZED', detail: 'revoked' }, 401)
            : json({ name: 'c1' })
        )
      );
    expect(
      await atlas.clusters.createCluster({ groupId: 'g1' }, {})
    ).to.deep.equal({ name: 'c1' });
    // The plugin refreshes the rejected token set instead of opening the browser again.
    expect(authorizeUrls).to.have.length(1);
    expect(tokenRequests.map((body) => body.get('grant_type'))).to.deep.equal([
      'authorization_code',
      'refresh_token',
    ]);
    expect(fetch.lastCall.args[1].headers.authorization).to.equal(
      'Bearer user-token2'
    );
    // Later calls keep using the new token.
    await atlas.clusters.createCluster({ groupId: 'g1' }, {});
    expect(tokenRequests).to.have.length(2);
    expect(fetch.lastCall.args[1].headers.authorization).to.equal(
      'Bearer user-token2'
    );
  });

  it('retries a rejected call only once', async function () {
    fetch
      .withArgs('https://cloud.mongodb.com/api/atlas/v2/groups/g1/clusters')
      .callsFake(() =>
        Promise.resolve(
          json({ errorCode: 'UNAUTHORIZED', detail: 'nope' }, 401)
        )
      );
    const err = await atlas.clusters
      .createCluster({ groupId: 'g1' }, {})
      .catch((e: Error) => e);
    expect(err.message).to.equal('UNAUTHORIZED: nope');
    expect(err.status).to.equal(401);
    expect(
      fetch.withArgs(
        'https://cloud.mongodb.com/api/atlas/v2/groups/g1/clusters'
      ).callCount
    ).to.equal(2);
  });

  it('prefers a service account when one is set', async function () {
    fetch
      .withArgs('https://cloud.mongodb.com/api/oauth/token')
      .callsFake(() =>
        Promise.resolve(json({ access_token: 'sa-token', expires_in: 3600 }))
      );
    atlas = new AtlasApi({
      fetch,
      clientId: 'id',
      clientSecret: 'secret',
      login: { openBrowser },
      operations: [CREATE_CLUSTER],
    });
    await atlas.clusters.createCluster({ groupId: 'g1' }, {});
    expect(authorizeUrls).to.have.length(0);
    expect(fetch.lastCall.args[1].headers.authorization).to.equal(
      'Bearer sa-token'
    );
  });

  it('rejects half a service account instead of opening the browser', async function () {
    for (const [clientId, clientSecret] of [
      ['id', ''],
      ['', 'secret'],
    ]) {
      atlas = new AtlasApi({
        fetch,
        clientId,
        clientSecret,
        login: { openBrowser },
        operations: [CREATE_CLUSTER],
      });
      const err = await atlas.clusters
        .createCluster({ groupId: 'g1' }, {})
        .catch((e: Error) => e);
      expect(err.message).to.include('Set both MONGODB_ATLAS_CLIENT_ID');
    }
    expect(authorizeUrls).to.have.length(0);
  });

  it('points at the service account variables when the login fails', async function () {
    fetch
      .withArgs(`${ISSUER}/.well-known/oauth-authorization-server`)
      .callsFake(() => Promise.resolve(new Response('nope', { status: 503 })));
    const err = await atlas.clusters
      .createCluster({ groupId: 'g1' }, {})
      .catch((e: Error) => e);
    expect(err.message).to.match(/^Atlas login failed: /);
    expect(err.message).to.include('MONGODB_ATLAS_CLIENT_ID');
  });

  it('cancels a pending login when closed', async function () {
    let browserOpened!: () => void;
    const opened = new Promise<void>((resolve) => (browserOpened = resolve));
    atlas = new AtlasApi({
      fetch,
      clientId: '',
      clientSecret: '',
      login: { openBrowser: () => (browserOpened(), Promise.resolve()) },
      operations: [CREATE_CLUSTER],
    });
    const call = atlas.clusters
      .createCluster({ groupId: 'g1' }, {})
      .catch((e: Error) => e);
    await opened;
    await AtlasApi.close(atlas);
    expect((await call).message).to.match(/^Atlas login failed: /);
    expect(
      fetch.getCalls().some((c) => String(c.args[0]).includes('/groups/'))
    ).to.equal(false);
  });

  it('does not use the Device Authorization Grant unless allowed', async function () {
    atlas = new AtlasApi({
      fetch,
      clientId: '',
      clientSecret: '',
      login: { openBrowser: () => Promise.reject(new Error('no browser')) },
      operations: [CREATE_CLUSTER],
    });
    const err = await atlas.clusters
      .createCluster({ groupId: 'g1' }, {})
      .catch((e: Error) => e);
    expect(err.message).to.match(/^Atlas login failed: /);
    expect(deviceRequests).to.have.length(0);
  });

  for (const [description, login] of [
    ['when it is the only allowed flow', { allowedFlows: ['device-auth'] }],
    [
      'when the browser cannot be opened',
      {
        allowedFlows: ['auth-code', 'device-auth'],
        openBrowser: () => Promise.reject(new Error('no browser')),
      },
    ],
  ] as const) {
    it(`logs in with the Device Authorization Grant ${description}`, async function () {
      const notifyDeviceFlow = sinon.stub();
      atlas = new AtlasApi({
        fetch,
        clientId: '',
        clientSecret: '',
        login: {
          ...login,
          allowedFlows: [...login.allowedFlows],
          notifyDeviceFlow,
        },
        operations: [CREATE_CLUSTER],
      });
      expect(
        await atlas.clusters.createCluster({ groupId: 'g1' }, {})
      ).to.deep.equal({ name: 'c1' });

      expect(authorizeUrls).to.have.length(0);
      expect(deviceRequests).to.have.length(1);
      expect(deviceRequests[0].get('client_id')).to.equal(
        ATLAS_OAUTH_CLIENT_ID
      );
      // The caller tells the user where to enter the code.
      expect(notifyDeviceFlow.args).to.deep.equal([
        [
          {
            userCode: 'ABCD-EFGH',
            verificationUrl: 'https://cloud.mongodb.com/activate',
          },
        ],
      ]);
      expect(tokenRequests).to.have.length(1);
      expect(Object.fromEntries(tokenRequests[0])).to.deep.include({
        grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
        device_code: 'device1',
      });
      expect(fetch.lastCall.args[1].headers.authorization).to.equal(
        'Bearer user-token1'
      );
    });
  }

  it('derives the authorization server from the Atlas host', function () {
    expect(authServerFromBaseUrl('https://cloud.mongodb.com')).to.equal(
      'https://authorize.mongodb.com'
    );
    expect(authServerFromBaseUrl('https://cloud-dev.mongodb.com/')).to.equal(
      'https://authorize-dev.mongodb.com'
    );
    expect(authServerFromBaseUrl('https://cloud.mongodbgov.com')).to.equal(
      'https://authorize.mongodbgov.com'
    );
    expect(() => authServerFromBaseUrl('https://example.com')).to.throw(
      /MONGODB_ATLAS_AUTH_SERVER_URL/
    );
  });

  it('uses an explicit authorization server', async function () {
    const issuer = 'https://authorize-qa.mongodb.com';
    fetch
      .withArgs(`${issuer}/.well-known/oauth-authorization-server`)
      .callsFake(() => Promise.resolve(json({ issuer: 'mismatch' })));
    atlas = new AtlasApi({
      fetch,
      clientId: '',
      clientSecret: '',
      authServerUrl: issuer,
      login: { openBrowser },
      operations: [CREATE_CLUSTER],
    });
    await atlas.clusters
      .createCluster({ groupId: 'g1' }, {})
      .catch(() => undefined);
    expect(
      fetch.withArgs(`${issuer}/.well-known/oauth-authorization-server`).called
    ).to.equal(true);
  });
});

describe('generate-atlas-api toOperations', function () {
  const clustersSpec = {
    paths: {
      '/api/atlas/v2/groups/{groupId}/clusters': {
        post: {
          operationId: 'createCluster',
          tags: ['Clusters'],
          requestBody: {
            content: {
              'application/vnd.atlas.2023-01-01+json': {},
              'application/vnd.atlas.2024-10-23+json': {},
            },
          },
        },
      },
    },
    components: { parameters: {} },
  };

  it('keeps the pinned version while the spec still offers it', function () {
    const [createCluster] = toOperations(clustersSpec, [
      { ...CREATE_CLUSTER, version: '2023-01-01' },
    ]);
    expect(createCluster.version).to.equal('2023-01-01');
  });

  it('moves to the newest version when the pinned one is gone', function () {
    const [createCluster] = toOperations(clustersSpec, [
      { ...CREATE_CLUSTER, version: '2022-01-01' },
    ]);
    expect(createCluster.version).to.equal('2024-10-23');
  });

  it('picks the newest dated version, resolves shared query parameters, keeps non-JSON formats and preview-only and unauthenticated operations', function () {
    const spec = {
      paths: {
        '/api/atlas/v2/groups/{groupId}/clusters': {
          post: {
            operationId: 'createGroupCluster',
            'x-xgen-operation-id-override': 'createCluster',
            tags: ['Clusters'],
            parameters: [{ $ref: '#/components/parameters/pretty' }],
            requestBody: {
              content: {
                'application/vnd.atlas.2023-01-01+json': {},
                'application/vnd.atlas.2024-10-23+json': {},
                'application/vnd.atlas.preview+json': {},
              },
            },
            responses: { 201: {} },
          },
          put: {
            operationId: 'csvOnly',
            tags: ['Clusters'],
            responses: {
              200: { content: { 'application/vnd.atlas.2023-01-01+csv': {} } },
            },
          },
          patch: {
            operationId: 'jsonOrCsv',
            tags: ['Clusters'],
            responses: {
              200: {
                content: {
                  'application/vnd.atlas.2023-01-01+csv': {},
                  'application/vnd.atlas.2023-01-01+json': {},
                },
              },
            },
          },
          get: {
            operationId: 'previewOnly',
            tags: ['Clusters'],
            security: [],
            responses: {
              200: { content: { 'application/vnd.atlas.preview+json': {} } },
            },
          },
        },
      },
      components: { parameters: { pretty: { name: 'pretty', in: 'query' } } },
    };
    const csv = {
      tag: 'clusters',
      path: '/api/atlas/v2/groups/{groupId}/clusters',
      query: [],
      version: '2023-01-01',
    };
    expect(toOperations(spec)).to.deep.equal([
      CREATE_CLUSTER,
      { ...csv, name: 'csvOnly', method: 'PUT', format: 'csv' },
      { ...csv, name: 'jsonOrCsv', method: 'PATCH' },
      {
        ...csv,
        name: 'previewOnly',
        method: 'GET',
        version: 'preview',
        unauth: true,
      },
    ]);
  });
});
