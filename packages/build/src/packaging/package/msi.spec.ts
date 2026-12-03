import { expect } from 'chai';
import { promises as fs } from 'fs';
import * as path from 'path';
import { withTempPackageEach } from '../../../test/helpers';
import { createPackage } from './create-package';
import { createMsiPackage } from './msi';

describe('package windows', function () {
  const tmpPkg = withTempPackageEach();

  it('packages the executable(s) with WIX', async function () {
    if (!process.env.WIX) {
      this.skip();
    }

    const tarball = await createPackage(
      tmpPkg.tarballDir,
      'win32msi-x64',
      tmpPkg.pkgConfig
    );
    await fs.access(tarball.path);
  });

  it('prepares and copies MSI executable', async function () {
    const fileContent = await fs.readFile(__filename, { encoding: 'utf8' });
    let msiDir: string | undefined;
    const execFileStub = async (
      cmd: string,
      args: string[],
      opts: { cwd: string }
    ) => {
      if (msiDir) {
        expect(msiDir).to.equal(opts.cwd);
        const releaseDir = path.join(msiDir, 'bin', 'Release');
        await fs.mkdir(releaseDir, { recursive: true });
        await fs.writeFile(
          path.join(releaseDir, path.basename(outFile)),
          fileContent,
          { encoding: 'utf8' }
        );
      }
      msiDir = opts.cwd;
    };
    const outFile = path.join(tmpPkg.tarballDir, 'outfile.msi');

    await createMsiPackage(
      tmpPkg.pkgConfig,
      tmpPkg.pkgConfig.msiTemplateDir,
      'x64',
      outFile,
      execFileStub as any
    );
    expect(await fs.readFile(outFile, { encoding: 'utf8' })).to.equal(
      fileContent
    );
  });

  it('locks down install directory and file permissions', async function () {
    let generatedWxs = '';
    const outFile = path.join(tmpPkg.tarballDir, 'outfile.msi');
    const execFileStub = async (
      cmd: string,
      _args: string[],
      opts: { cwd: string }
    ) => {
      if (cmd.toLowerCase().endsWith('candle.exe')) {
        generatedWxs = await fs.readFile(
          path.join(opts.cwd, 'Product.wxs'),
          'utf8'
        );
      } else {
        const releaseDir = path.join(opts.cwd, 'bin', 'Release');
        await fs.mkdir(releaseDir, { recursive: true });
        await fs.writeFile(path.join(releaseDir, path.basename(outFile)), '', {
          encoding: 'utf8',
        });
      }
    };

    await createMsiPackage(
      tmpPkg.pkgConfig,
      tmpPkg.pkgConfig.msiTemplateDir,
      'x64',
      outFile,
      execFileStub as any
    );

    const singleLineWxs = generatedWxs.replace(/\s\s+/g, ' ');
    const numberOfFiles = new Set([
      ...tmpPkg.pkgConfig.binaries.map(({ sourceFilePath }) =>
        path.basename(sourceFilePath)
      ),
      ...tmpPkg.pkgConfig.binaries.map(
        ({ license }) => license.packagedFilePath
      ),
      ...tmpPkg.pkgConfig.otherDocFilePaths.map(
        ({ packagedFilePath }) => packagedFilePath
      ),
    ]).size;

    // Every installed file gets an explicit, protected ACL for elevated
    // installs. The `P` flag disables inheritance and the Privileged condition
    // leaves unelevated installs writable so they can install and upgrade. MSI
    // overwrites a pre-existing file's contents but leaves its DACL alone, so
    // the files need this and not just the directory.
    const filesWithPermissions = singleLineWxs.match(
      /<File [^>]*><PermissionEx Id="FilePermissions\.\d+" Sddl="D:P\(A;;FA;;;BA\)\(A;;FA;;;SY\)\(A;;GRGX;;;WD\)"><Condition><!\[CDATA\[Privileged\]\]><\/Condition><\/PermissionEx><\/File>/g
    );
    expect(filesWithPermissions).to.have.lengthOf(numberOfFiles);

    // The install directory is locked down too, for elevated installs only.
    expect(singleLineWxs).to.include(
      '<Component Id="INSTALLFOLDER.permissions"'
    );
    expect(singleLineWxs).to.include(
      'Sddl="D:P(A;OICI;FA;;;BA)(A;OICI;FA;;;SY)(A;OICI;GRGX;;;WD)"'
    );
    expect(singleLineWxs).to.match(
      /<PermissionEx Id="INSTALLFOLDER\.permissions"[^>]*>\s*<Condition><!\[CDATA\[Privileged\]\]><\/Condition>\s*<\/PermissionEx>/
    );

    // The legacy LockPermissions table must not be used: a package containing
    // both tables fails to install with error 1941.
    expect(singleLineWxs).to.not.include('<Permission ');

    // MsiLockPermissionsEx requires Windows Installer 5.0.
    expect(singleLineWxs).to.include('InstallerVersion="500"');
  });
});
