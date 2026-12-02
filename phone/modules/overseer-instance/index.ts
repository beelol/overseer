import { requireOptionalNativeModule } from 'expo-modules-core';

interface NativeInstanceModule {
  getInstanceLaunch(): unknown;
}

const native = requireOptionalNativeModule<NativeInstanceModule>('OverseerInstance');

/** Raw native launch status. Missing native code is an error, never permission to use standard. */
export function getInstanceLaunch(): unknown {
  if (!native)
    throw new Error(
      'OverseerInstance native module is unavailable; refusing to choose an Overseer instance',
    );
  return native.getInstanceLaunch();
}
