import { expect } from 'chai';
import sinon from 'sinon';
import { AtlasApi, type Operation } from './atlas-api';
import { OPERATIONS } from './atlas-api-operations';

const CREATE_CLUSTER: Operation = {
  tag: 'clusters',
  name: 'createCluster',
  method: 'POST',
  path: '/api/atlas/v2/groups/{groupId}/clusters',
  query: ['pretty'],
  version: '2024-10-23',
  summary: 'Create One Cluster in One Project',
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status });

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
      operations: [CREATE_CLUSTER],
    });
  });

  it('exposes operations as plain objects so the REPL can complete them', function () {
    expect(Object.keys(atlas)).to.deep.equal(['clusters']);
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

  it('ships the generated operations by default', function () {
    expect(OPERATIONS).to.have.length.above(500);
    expect(Object.keys(new AtlasApi().clusters)).to.include('listClusters');
  });
});

describe('generate-atlas-api toOperations', function () {
  let toOperations: (spec: unknown) => Operation[];

  before(async function () {
    // A variable specifier keeps tsc from rejecting the .mts extension; Node strips the types.
    const script = '../scripts/generate-atlas-api.mts';
    ({ toOperations } = await import(script));
  });

  it('picks the newest dated version and resolves shared query parameters', function () {
    const spec = {
      paths: {
        '/api/atlas/v2/groups/{groupId}/clusters': {
          post: {
            operationId: 'createGroupCluster',
            'x-xgen-operation-id-override': 'createCluster',
            summary: 'Create One Cluster in One Project',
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
          get: {
            operationId: 'previewOnly',
            tags: ['Clusters'],
            responses: {
              200: { content: { 'application/vnd.atlas.preview+json': {} } },
            },
          },
        },
      },
      components: { parameters: { pretty: { name: 'pretty', in: 'query' } } },
    };
    expect(toOperations(spec)).to.deep.equal([CREATE_CLUSTER]);
  });
});
