import * as chai from 'chai';
import { expect } from 'chai';
import sinon from 'sinon';
import sinonChai from 'sinon-chai';
import { runInNewContext } from 'node:vm';
import { InterruptFlag } from '@mongosh/shell-api';
import { Atlas, setupAtlas } from './atlas';
import { jsonFile } from './utils';
import { enoent, failedRun, rejection } from '../../test/atlas-helpers';

chai.use(sinonChai);

describe('atlas Atlas()', function () {
  let run: sinon.SinonStub;
  let atlas: any;
  let ttyDescriptors: Record<string, PropertyDescriptor | undefined>;

  const setTTY = (value: boolean) => {
    Object.defineProperty(process.stdin, 'isTTY', {
      value,
      configurable: true,
    });
    Object.defineProperty(process.stdout, 'isTTY', {
      value,
      configurable: true,
    });
  };

  beforeEach(function () {
    ttyDescriptors = {
      stdin: Object.getOwnPropertyDescriptor(process.stdin, 'isTTY'),
      stdout: Object.getOwnPropertyDescriptor(process.stdout, 'isTTY'),
    };
    setTTY(false);
    run = sinon.stub().resolves('{"results":[1]}');
    atlas = Atlas({}, run);
  });

  afterEach(function () {
    const restore = (stream: any, d?: PropertyDescriptor) =>
      d ? Object.defineProperty(stream, 'isTTY', d) : delete stream.isTTY;
    restore(process.stdin, ttyDescriptors.stdin);
    restore(process.stdout, ttyDescriptors.stdout);
  });

  it('runs the command path with positional args and flags', async function () {
    await atlas.clusters.create('x', { tier: 'M10' });
    expect(run).to.have.been.calledOnceWithExactly(
      'atlas',
      ['clusters', 'create', 'x', '--output', 'json', '--tier', 'M10'],
      'pipe'
    );
  });

  it('treats a flags object from another vm realm as flags', async function () {
    await atlas.clusters.list(runInNewContext('({ tier: "M10" })'));
    expect(run.firstCall.args[1]).to.deep.equal([
      'clusters',
      'list',
      '--output',
      'json',
      '--tier',
      'M10',
    ]);
  });

  it('treats a class instance as a positional argument', async function () {
    class Id {
      toString() {
        return 'abc';
      }
    }
    await atlas.projects.describe(new Id());
    expect(run.firstCall.args[1]).to.deep.equal([
      'projects',
      'describe',
      'abc',
      '--output',
      'json',
    ]);
  });

  it('parses JSON stdout into an object', async function () {
    expect(await atlas.clusters.list()).to.deep.equal({ results: [1] });
  });

  it('returns raw text when stdout is not JSON', async function () {
    run.resolves('logged in');
    expect(await atlas.auth.whoami()).to.equal('logged in');
  });

  it('lets call flags override the default output', async function () {
    await atlas.clusters.list({ output: 'plaintext' });
    expect(run.firstCall.args[1]).to.deep.equal([
      'clusters',
      'list',
      '--output',
      'plaintext',
    ]);
  });

  it('omits the output flag when it is undefined', async function () {
    await atlas.clusters.list({ output: undefined });
    expect(run.firstCall.args[1]).to.deep.equal(['clusters', 'list']);
  });

  it('merges defaults, with() and call flags with later values winning', async function () {
    await Atlas({ projectId: 'a', profile: 'p' }, run)
      .clusters.with({ projectId: 'b' })
      .list({ projectId: 'c' });
    expect(run.firstCall.args[1]).to.deep.equal([
      'clusters',
      'list',
      '--output',
      'json',
      '--projectId',
      'c',
      '--profile',
      'p',
    ]);
  });

  it('works with the new operator', async function () {
    const viaNew = new (Atlas as any)({}, run);
    await viaNew.clusters.list();
    expect(run).to.have.been.calledOnce;
  });

  it('does not expose then, so await does not treat nodes as thenables', function () {
    expect(atlas.clusters.then).to.equal(undefined);
  });

  it('marks the returned promise for implicit await by the async rewriter', function () {
    const result = atlas.clusters.list();
    expect(result[Symbol.for('@@mongosh.syntheticPromise')]).to.equal(true);
    return result;
  });

  it('exposes jsonFile on the root without running atlas', function () {
    expect(atlas.jsonFile).to.equal(jsonFile);
    expect(run).to.not.have.been.called;
  });

  it('treats jsonFile below the root as a command', async function () {
    await atlas.clusters.jsonFile();
    expect(run.firstCall.args[1]).to.deep.equal([
      'clusters',
      'jsonFile',
      '--output',
      'json',
    ]);
  });

  it('retries without the output flag when the command has none', async function () {
    run.onFirstCall().rejects(failedRun('Error: unknown flag: --output\n'));
    run.onSecondCall().resolves('Logged in as a@b.c');
    expect(await atlas.auth.whoami()).to.equal('Logged in as a@b.c');
    expect(run.firstCall.args[1]).to.deep.equal([
      'auth',
      'whoami',
      '--output',
      'json',
    ]);
    expect(run.secondCall.args[1]).to.deep.equal(['auth', 'whoami']);
  });

  it('remembers commands without the output flag', async function () {
    run.onFirstCall().rejects(failedRun('Error: unknown flag: --output\n'));
    await atlas.auth.logout();
    await atlas.auth.logout();
    expect(run).to.have.callCount(3);
    expect(run.thirdCall.args[1]).to.deep.equal(['auth', 'logout']);
  });

  it('rejects with the CLI stderr when the command fails', async function () {
    run.rejects(failedRun('Error: unknown flag: --bogus\n'));
    const err = await rejection(atlas.clusters.list({ bogus: 1 }));
    expect(err.message).to.equal('Error: unknown flag: --bogus');
  });

  it('inherits stdio for the watch flag so its progress shows', async function () {
    run.resolves(undefined);
    expect(await atlas.clusters.create('x', { watch: true })).to.equal(
      undefined
    );
    expect(run).to.have.been.calledOnceWithExactly(
      'atlas',
      ['clusters', 'create', 'x', '--watch=true'],
      'inherit'
    );
  });

  it('inherits stdio for watch commands', async function () {
    run.resolves(undefined);
    await atlas.clusters.watch('x');
    expect(run).to.have.been.calledOnceWithExactly(
      'atlas',
      ['clusters', 'watch', 'x'],
      'inherit'
    );
  });

  context('with a tty', function () {
    beforeEach(function () {
      setTTY(true);
    });

    it('inherits stdio and omits the output flag for auth login', async function () {
      run.resolves(undefined);
      await atlas.auth.login();
      expect(run).to.have.been.calledOnceWithExactly(
        'atlas',
        ['auth', 'login'],
        'inherit'
      );
    });

    it('captures stdio for non-interactive commands', async function () {
      await atlas.clusters.list();
      expect(run.firstCall.args[2]).to.equal('pipe');
    });

    it('lets the stdio flag force a mode and never forwards it', async function () {
      await atlas.auth.login({ stdio: 'pipe', authType: 'APIKeys' });
      expect(run.firstCall.args[1]).to.deep.equal([
        'auth',
        'login',
        '--output',
        'json',
        '--authType',
        'APIKeys',
      ]);
      expect(run.firstCall.args[2]).to.equal('pipe');
    });

    it('lets stdio inherit run any command in the terminal', async function () {
      run.resolves(undefined);
      await atlas.clusters.delete('x', { stdio: 'inherit' });
      expect(run).to.have.been.calledOnceWithExactly(
        'atlas',
        ['clusters', 'delete', 'x'],
        'inherit'
      );
    });
  });

  context('without a tty', function () {
    it('captures stdio for auth login', async function () {
      await atlas.auth.login({ authType: 'ServiceAccount' });
      expect(run.firstCall.args[2]).to.equal('pipe');
    });
  });
});

describe('atlas setupAtlas', function () {
  it('defines Atlas and atlas on the context', async function () {
    const run = sinon.stub().resolves('{}');
    const context: any = {};
    const complete = setupAtlas(context, {}, run);
    expect(complete).to.be.a('function');
    await context.atlas.clusters.list();
    await context.Atlas({ profile: 'p' }).clusters.list();
    await new context.Atlas().clusters.list();
    expect(run).to.have.callCount(3);
    expect(run.secondCall.args[1]).to.include('--profile');
  });

  describe('telemetry', function () {
    let context: any;
    let run: sinon.SinonStub;
    let onCall: sinon.SinonStub;

    beforeEach(function () {
      context = {};
      run = sinon.stub().resolves('{}');
      onCall = sinon.stub();
    });

    it('runs atlas with its telemetry off when mongosh telemetry is off', async function () {
      setupAtlas(
        context,
        { isTelemetryEnabled: () => Promise.resolve(false) },
        run
      );
      await context.atlas.clusters.list();
      expect(run.firstCall.args[3]).to.deep.equal({
        MONGODB_ATLAS_TELEMETRY_ENABLED: 'false',
      });
    });

    it('leaves the atlas environment alone when mongosh telemetry is on', async function () {
      setupAtlas(
        context,
        { isTelemetryEnabled: () => Promise.resolve(true) },
        run
      );
      await context.atlas.clusters.list();
      expect(run.firstCall.args[3]).to.deep.equal({});
    });

    it('reports only the first two segments of the command path', async function () {
      setupAtlas(context, { onCall }, run);
      await context.atlas.clusters.describe['customer-private-cluster']();
      expect(onCall).to.have.been.calledOnceWithExactly('clusters.describe');
    });

    it('does not report failed commands', async function () {
      run.rejects(failedRun('Error: unknown command "typo"\n'));
      setupAtlas(context, { onCall }, run);
      await rejection(context.atlas.typo());
      expect(onCall).to.not.have.been.called;
    });

    it('reports the Atlas constructor', async function () {
      setupAtlas(context, { onCall }, run);
      await context.Atlas({ profile: 'p' }).clusters.list();
      expect(onCall.args).to.deep.equal([['Atlas'], ['clusters.list']]);
    });
  });

  it('aborts the running atlas process on ctrl-c', async function () {
    const interrupted = new InterruptFlag();
    let signal: AbortSignal | undefined;
    const run = sinon.stub().callsFake((...args: any[]) => {
      signal = args[4];
      return new Promise(() => {}); // stands in for a long-running atlas process
    });
    const context: any = {};
    setupAtlas(context, { interrupted }, run);
    void context.atlas.clusters.watch('x').catch(() => {});
    await new Promise(setImmediate);
    await interrupted.set();
    expect(signal?.aborted).to.equal(true);
  });

  describe('when atlas is missing', function () {
    const LINK =
      'https://www.mongodb.com/docs/atlas/cli/current/install-atlas-cli/';
    let context: any;
    let run: sinon.SinonStub;

    beforeEach(function () {
      context = {};
      run = sinon.stub().rejects(enoent());
    });

    it('includes the install link', async function () {
      setupAtlas(context, {}, run);
      const err = await rejection(context.atlas.clusters.list());
      expect(err.message).to.equal(
        `atlas CLI not found on PATH. Install it: ${LINK}`
      );
    });
  });
});
