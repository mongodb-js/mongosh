import { getDeviceId } from '@mongodb-js/device-id';
import { type MongoshBus } from '@mongosh/types';
import { promises as fs } from 'fs';
import os from 'os';

const LINUX_MACHINE_ID_FILES = ['/var/lib/dbus/machine-id', '/etc/machine-id'];

async function loadLinuxNativeId(signal: AbortSignal): Promise<string> {
  signal.throwIfAborted();
  if (os.platform() !== 'linux') {
    throw new Error('Unsupported platform.');
  }

  for (const file of LINUX_MACHINE_ID_FILES) {
    signal.throwIfAborted();
    try {
      const id = await fs.readFile(file, { encoding: 'utf8', signal });
      const trimmedId = id.trim();
      if (trimmedId === '') {
        continue;
      }

      return trimmedId;
    } catch (ex) {
      // do nothing, just continue
    }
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

    return await getDeviceId({
      getMachineId: () =>
        getMachineId?.({ raw: true }) ?? loadLinuxNativeId(signal),
      onError: (reason, error) => {
        if (reason === 'abort' || error.name === 'AbortError') {
          return;
        }
        // eslint-disable-next-line @typescript-eslint/no-unsafe-argument
        bus.emit('mongosh:error', error, 'telemetry');
      },
      abortSignal: signal,
    });
  } catch (error: unknown) {
    if ((error as Error)?.name !== 'AbortError') {
      bus.emit('mongosh:error', error as Error, 'telemetry');
    }

    return 'unknown';
  }
}
