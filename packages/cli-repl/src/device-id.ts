import { getDeviceId } from '@mongodb-js/device-id';
import { type MongoshBus } from '@mongosh/types';
import { promises as fs } from 'fs';
import os from 'os';

async function readFileFirst(
  signal: AbortSignal,
  ...files: string[]
): Promise<string> {
  for (const file of files) {
    if (signal.aborted) {
      throw new Error('abort');
    }
    try {
      const fileBuffer = await fs.readFile(file);
      return fileBuffer.toString().trim();
    } catch (ex) {}
  }

  throw new Error('No machine-id file available');
}

function loadOptionalNativeMachineIdModule() {
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    return require('@mongodb-js/native-machine-id').getMachineId;
  } catch {
    return null;
  }
}

export async function getDeviceIdForMongosh({
  bus,
  signal,
}: {
  bus: MongoshBus;
  signal: AbortSignal;
}): Promise<string> {
  try {
    const getMachineId = loadOptionalNativeMachineIdModule();
    if (!getMachineId && os.platform() === 'linux') {
      // fallback to reading the file contents of /var/lib/dbus/machine-id or /etc/machine-id
      return await readFileFirst(
        signal,
        '/var/lib/dbus/machine-id',
        '/etc/machine-id'
      );
    }

    return await getDeviceId({
      getMachineId: () => getMachineId({ raw: true }),
      onError: (reason, error) => {
        if (reason === 'abort') {
          return;
        }
        // eslint-disable-next-line @typescript-eslint/no-unsafe-argument
        bus.emit('mongosh:error', error, 'telemetry');
      },
      abortSignal: signal,
    });
  } catch (error: unknown) {
    if (error instanceof Error && error.message !== 'abort') {
      bus.emit('mongosh:error', error as Error, 'telemetry');
    }

    return 'unknown';
  }
}
