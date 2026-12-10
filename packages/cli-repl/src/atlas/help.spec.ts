import * as chai from 'chai';
import { expect } from 'chai';
import sinon from 'sinon';
import sinonChai from 'sinon-chai';
import { toShellResult } from '@mongosh/shell-api';
import { Atlas } from './atlas';
import { makeCompleter, parseHelp } from './help';
import { CLUSTERS_HELP, enoent, rejection } from '../../test/atlas-helpers';

chai.use(sinonChai);

describe('atlas help', function () {
  describe('parseHelp', function () {
    it('extracts the description, subcommands and flags', function () {
      expect(parseHelp(CLUSTERS_HELP)).to.deep.equal({
        description:
          'Manage clusters for your project.\nThe clusters command provides access to your cluster configurations.',
        commands: [
          {
            name: 'list',
            description: 'Return all clusters for your project.',
          },
          { name: 'create', description: 'Create a cluster for your project.' },
          {
            name: 'connectionStrings',
            description: 'Manage MongoDB cluster connection string.',
          },
        ],
        flags: [
          { name: 'backup', type: 'boolean', description: 'Enables backup.' },
          {
            name: 'tag',
            type: 'stringToString',
            description: 'Tags for the cluster. (default [])',
          },
          {
            name: 'profile',
            type: 'string',
            description: 'Name of the profile to use.',
          },
        ],
      });
    });
  });

  describe('.help', function () {
    let run: sinon.SinonStub;

    beforeEach(function () {
      run = sinon.stub().resolves(CLUSTERS_HELP);
    });

    it('prints .help as a mongosh Help object', async function () {
      const result = await toShellResult(Atlas({}, run).clusters.help);
      expect(result.type).to.equal('Help');
      expect(result.printable.help).to.equal('atlas.clusters');
      expect(result.printable.docs).to.equal(
        'https://www.mongodb.com/docs/atlas/cli/current/command/atlas-clusters/'
      );
      expect(result.printable.attr).to.deep.include({
        name: 'create',
        description: 'Create a cluster for your project.',
      });
      expect(result.printable.attr).to.deep.include({
        name: 'tag <stringToString>',
        description: 'Tags for the cluster. (default [])',
      });
    });

    it('prints .help() the same as .help', async function () {
      const atlas = Atlas({}, run);
      const viaCall = await toShellResult(atlas.clusters.help());
      const viaProperty = await toShellResult(atlas.clusters.help);
      expect(viaCall.type).to.equal('Help');
      expect(viaCall.printable).to.deep.equal(viaProperty.printable);
    });

    it('runs atlas --help for the command path without output flags', async function () {
      await toShellResult(Atlas({ profile: 'p' }, run).clusters.create.help);
      expect(run).to.have.been.calledOnceWithExactly(
        'atlas',
        ['clusters', 'create', '--help'],
        'pipe'
      );
    });

    it('rejects with the not-found error when atlas is missing', async function () {
      run.rejects(enoent());
      const err = await rejection(toShellResult(Atlas({}, run).help));
      expect(err.message).to.match(/^atlas CLI not found on PATH/);
    });
  });
});

describe('atlas makeCompleter', function () {
  let run: sinon.SinonStub;
  let complete: (text: string) => Promise<string[]>;

  beforeEach(function () {
    run = sinon.stub().resolves(CLUSTERS_HELP);
    complete = makeCompleter(run);
  });

  it('completes subcommands of the atlas chain', async function () {
    expect(await complete('atlas.clusters.c')).to.deep.equal([
      'atlas.clusters.create',
      'atlas.clusters.connectionStrings',
    ]);
    expect(run).to.have.been.calledOnceWithExactly(
      'atlas',
      ['clusters', '--help'],
      'pipe'
    );
  });

  it('offers the built-in properties alongside subcommands', async function () {
    expect(await complete('atlas.clusters.')).to.deep.equal([
      'atlas.clusters.list',
      'atlas.clusters.create',
      'atlas.clusters.connectionStrings',
      'atlas.clusters.help',
      'atlas.clusters.with',
    ]);
  });

  it('offers jsonFile on the root only', async function () {
    expect(await complete('atlas.js')).to.deep.equal(['atlas.jsonFile']);
  });

  it('keeps the text before the atlas chain', async function () {
    expect(await complete('const x = atlas.clusters.li')).to.deep.equal([
      'const x = atlas.clusters.list',
    ]);
  });

  it('completes flag names inside the options object', async function () {
    expect(await complete("atlas.clusters.create('x', { ta")).to.deep.equal([
      "atlas.clusters.create('x', { tag",
    ]);
    expect(run).to.have.been.calledOnceWithExactly(
      'atlas',
      ['clusters', 'create', '--help'],
      'pipe'
    );
  });

  it('completes flag names after earlier flags', async function () {
    expect(
      await complete("atlas.clusters.create('x', { backup: true, pro")
    ).to.deep.equal(["atlas.clusters.create('x', { backup: true, profile"]);
  });

  it('does not complete flag values', async function () {
    expect(
      await complete("atlas.clusters.create('x', { tag: 'pro")
    ).to.deep.equal([]);
  });

  it('caches the help output per command path', async function () {
    await complete('atlas.clusters.c');
    await complete('atlas.clusters.l');
    expect(run).to.have.been.calledOnce;
  });

  it('ignores input that is not an atlas chain', async function () {
    expect(await complete('db.coll.find')).to.deep.equal([]);
    expect(await complete('myatlas.clusters.c')).to.deep.equal([]);
    expect(run).to.not.have.been.called;
  });

  it('returns no completions when atlas is missing', async function () {
    run.rejects(enoent());
    expect(await complete('atlas.clu')).to.deep.equal([]);
  });
});
