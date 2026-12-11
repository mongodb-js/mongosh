import { expect } from 'chai';
import { readFileSync, statSync } from 'node:fs';
import { defaultRun, flagsToArgv, jsonFile, toAtlasError } from './utils';
import { failedRun, rejection } from '../../test/atlas-helpers';

describe('atlas defaultRun', function () {
  it('captures stdout in pipe mode', async function () {
    const stdout = await defaultRun(
      process.execPath,
      ['-e', 'process.stdout.write("hi")'],
      'pipe'
    );
    expect(stdout).to.equal('hi');
  });

  it('adds env to the environment of the child', async function () {
    const stdout = await defaultRun(
      process.execPath,
      [
        '-e',
        'process.stdout.write(process.env.MONGOSH_ATLAS_TEST + ":" + typeof process.env.PATH)',
      ],
      'pipe',
      { MONGOSH_ATLAS_TEST: 'yes' }
    );
    expect(stdout).to.equal('yes:string');
  });

  // `atlas api` treats a piped stdin as the request body and then rejects --file.
  it('gives the child /dev/null as stdin in pipe mode', async function () {
    const stdout = await defaultRun(
      process.execPath,
      [
        '-e',
        'process.stdout.write(String(require("fs").fstatSync(0).isCharacterDevice()))',
      ],
      'pipe'
    );
    expect(stdout).to.equal('true');
  });

  it('rejects with the stderr when the child fails', async function () {
    const err = await rejection(
      defaultRun(
        process.execPath,
        ['-e', 'process.stderr.write("Error: boom"); process.exit(1)'],
        'pipe'
      )
    );
    expect(err.message).to.equal(`${process.execPath} exited with code 1`);
    expect(err.stderr).to.equal('Error: boom');
  });

  it('rejects with ENOENT when the binary is missing', async function () {
    const err = await rejection(
      defaultRun('mongosh-atlas-test-missing-binary', [], 'pipe')
    );
    expect(err.code).to.equal('ENOENT');
  });
});

describe('atlas flagsToArgv', function () {
  it('maps strings and numbers to flag pairs', function () {
    expect(flagsToArgv({ tier: 'M10', members: 3 })).to.deep.equal([
      '--tier',
      'M10',
      '--members',
      '3',
    ]);
  });

  it('maps booleans to --flag=value', function () {
    expect(flagsToArgv({ backup: true, watch: false })).to.deep.equal([
      '--backup=true',
      '--watch=false',
    ]);
  });

  it('repeats the flag for array values', function () {
    expect(flagsToArgv({ ip: ['a', 'b'] })).to.deep.equal([
      '--ip',
      'a',
      '--ip',
      'b',
    ]);
  });

  it('expands objects into repeated key=value pairs', function () {
    expect(flagsToArgv({ tag: { env: 'dev', team: 'x' } })).to.deep.equal([
      '--tag',
      'env=dev',
      '--tag',
      'team=x',
    ]);
  });

  it('skips null and undefined values', function () {
    expect(flagsToArgv({ a: null, b: undefined })).to.deep.equal([]);
  });

  it('uses the short form for single-letter keys', function () {
    expect(flagsToArgv({ P: 'prod' })).to.deep.equal(['-P', 'prod']);
  });
});

describe('atlas toAtlasError', function () {
  it('uses the trimmed stderr of the CLI', function () {
    expect(
      toAtlasError(failedRun('Error: unknown flag: --bogus\n')).message
    ).to.equal('Error: unknown flag: --bogus');
  });

  it('explains how to get past a confirmation prompt', function () {
    expect(toAtlasError(failedRun('Error: EOF\n')).message).to.equal(
      'Error: EOF. This command asks for confirmation. Pass { force: true } to skip it, or { stdio: "inherit" } to answer it.'
    );
  });
});

describe('atlas jsonFile', function () {
  it('writes the value as JSON and returns the path', function () {
    const file = jsonFile({ name: 'c1', tags: ['a'] });
    expect(JSON.parse(readFileSync(file, 'utf8'))).to.deep.equal({
      name: 'c1',
      tags: ['a'],
    });
  });

  context('on POSIX file systems', function () {
    it('makes the file readable by the owner only', function () {
      if (process.platform === 'win32') this.skip();
      expect(statSync(jsonFile({})).mode & 0o777).to.equal(0o600);
    });
  });

  it('returns a new file for every call', function () {
    expect(jsonFile({ a: 1 })).to.not.equal(jsonFile({ a: 1 }));
  });
});
