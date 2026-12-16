import * as chai from 'chai';
import { expect } from 'chai';
import path from 'path';
import sinon from 'sinon';
import sinonChai from 'sinon-chai';
import type { sign as signArtifactFn } from '@mongodb-js/signing-utils';
import type { Config } from '../config';
import { dummyConfig } from '../../test/helpers';
import { runSignExe } from './run-sign-exe';

chai.use(sinonChai);

describe('runSignExe', function () {
  let config: Config;
  let signArtifact: typeof signArtifactFn;

  beforeEach(function () {
    config = { ...dummyConfig };
    signArtifact = sinon.stub().resolves();
  });

  context('when the package variant is win32', function () {
    beforeEach(async function () {
      config.packageVariant = 'win32-x64';
      await runSignExe(config, signArtifact);
    });

    it('signs the exe in the output directory with jsign', function () {
      expect(signArtifact).to.have.been.calledOnceWithExactly(
        path.join(config.outputDir, 'mongosh.exe'),
        { client: 'local', signingMethod: 'jsign' }
      );
    });
  });

  context('when the package variant is win32msi', function () {
    beforeEach(async function () {
      config.packageVariant = 'win32msi-x64';
      await runSignExe(config, signArtifact);
    });

    it('signs the exe in the output directory with jsign', function () {
      expect(signArtifact).to.have.been.calledOnceWithExactly(
        path.join(config.outputDir, 'mongosh.exe'),
        { client: 'local', signingMethod: 'jsign' }
      );
    });
  });

  for (const packageVariant of [
    'darwin-x64',
    'linux-x64',
    'deb-x64',
    'rpm-x64',
  ] as const) {
    context(`when the package variant is ${packageVariant}`, function () {
      it('does not sign anything', async function () {
        config.packageVariant = packageVariant;
        await runSignExe(config, signArtifact);
        expect(signArtifact).to.not.have.been.called;
      });
    });
  }

  context('when the package variant is invalid', function () {
    it('rejects the variant', async function () {
      config.packageVariant = 'foo-x64' as Config['packageVariant'];
      try {
        await runSignExe(config, signArtifact);
      } catch (e: any) {
        expect(signArtifact).to.not.have.been.called;
        return expect(e.message).to.contain(
          'foo-x64 is not a valid build variant identifier'
        );
      }
      expect.fail('Expected error');
    });
  });
});
