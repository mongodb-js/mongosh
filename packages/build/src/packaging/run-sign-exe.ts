import path from 'path';
import type { Config } from '../config';
import { getDistro, validatePackageVariant } from '../config';
import { sign as signArtifactFn } from '@mongodb-js/signing-utils';

export async function runSignExe(
  config: Config,
  signArtifact: typeof signArtifactFn = signArtifactFn
): Promise<void> {
  const packageVariant = config.packageVariant;
  validatePackageVariant(packageVariant);

  if (!getDistro(packageVariant).startsWith('win32')) {
    return;
  }

  await signArtifact(path.join(config.outputDir, 'mongosh.exe'), {
    client: 'local',
    signingMethod: 'jsign',
  });
}
