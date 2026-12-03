import { constants, promises as fs } from 'fs';
import path from 'path';
import rimraf from 'rimraf';
import { promisify } from 'util';
import {
  execFile as execFileFn,
  generateDirFromTemplate,
  sanitizeVersion,
} from './helpers';
import type { PackageInformation } from './package-information';
import type { Arch } from '../../config';

const { COPYFILE_FICLONE } = constants;

/**
 * Create an MSI installer.
 */
export async function createMsiPackage(
  pkg: PackageInformation,
  templateDir: string,
  arch: Arch,
  outFile: string,
  execFile: typeof execFileFn = execFileFn
): Promise<void> {
  console.info('mongosh: writing msi package');

  const filenames = [
    ...new Set([
      ...pkg.binaries.map(({ sourceFilePath }) =>
        path.basename(sourceFilePath)
      ),
      ...pkg.binaries.map(({ license }) => license.packagedFilePath),
      ...pkg.otherDocFilePaths.map(({ packagedFilePath }) => packagedFilePath),
    ]),
  ];
  // Explicit, protected DACL (`P` disables inheritance): Administrators and
  // SYSTEM get full control, Everyone gets read/execute. Only applied to
  // elevated (Privileged) installs; an unelevated install can't escalate
  // anything and the user must keep write access to install and upgrade.
  const fileSddl = 'D:P(A;;FA;;;BA)(A;;FA;;;SY)(A;;GRGX;;;WD)';
  const msiComponentList = filenames
    .map(
      (f, index) =>
        `<Component><File Source="$(var.BuildFolder)\\${f}">` +
        `<PermissionEx Id="FilePermissions.${index}" Sddl="${fileSddl}">` +
        '<Condition><![CDATA[Privileged]]></Condition>' +
        '</PermissionEx>' +
        '</File></Component>'
    )
    .join('\n');
  const version = sanitizeVersion(pkg.metadata.version, 'msi');

  const dir = await generateDirFromTemplate(templateDir, {
    ...pkg.metadata,
    msiComponentList,
    version,
  });

  // Copy all files that we want to ship into the BUILD directory.
  for (const { sourceFilePath } of pkg.binaries) {
    await fs.copyFile(
      sourceFilePath,
      path.join(dir, 'BUILD', path.basename(sourceFilePath)),
      COPYFILE_FICLONE
    );
  }
  for (const { sourceFilePath, packagedFilePath } of pkg.binaries.map(
    ({ license }) => license
  )) {
    await fs.copyFile(
      sourceFilePath,
      path.join(dir, 'BUILD', packagedFilePath),
      COPYFILE_FICLONE
    );
  }
  for (const { sourceFilePath, packagedFilePath } of pkg.otherDocFilePaths) {
    await fs.copyFile(
      sourceFilePath,
      path.join(dir, 'BUILD', packagedFilePath),
      COPYFILE_FICLONE
    );
  }

  const WIX = process.env.WIX;
  await execFile(
    `${WIX}\\bin\\candle.exe`,
    [
      '-out',
      'obj\\Release\\',
      '-arch',
      arch,
      '-ext',
      `${WIX}\\bin\\WixUIExtension.dll`,
      'MongoshUI.wxs',
      'Product.wxs',
    ],
    {
      cwd: dir,
    }
  );

  await execFile(
    `${WIX}\\bin\\light.exe`,
    [
      '-out',
      `bin\\Release\\${path.basename(outFile)}`,
      '-cultures:en-US',
      '-ext',
      `${WIX}\\bin\\WixUIExtension.dll`,
      '-loc',
      'MongoshUI.en-US.wxl',
      'obj\\Release\\MongoshUI.wixobj',
      'obj\\Release\\Product.wixobj',
    ],
    {
      cwd: dir,
    }
  );

  await fs.rename(
    path.join(dir, 'bin', 'Release', path.basename(outFile)),
    outFile
  );

  await promisify(rimraf)(dir);
}
