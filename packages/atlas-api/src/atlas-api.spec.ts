import { expect } from 'chai';
import sinon from 'sinon';
import { AtlasApi, type Operation } from './atlas-api';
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
