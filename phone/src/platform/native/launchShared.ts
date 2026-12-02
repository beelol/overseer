import * as Device from 'expo-device';

import { getInstanceLaunch } from '../../../modules/overseer-instance';

import { SUPPORTED, defineCapability } from '../capability';
import type {
  LaunchCapability,
  LaunchConventions,
  LaunchDevice,
  LaunchInfo,
  InstancePin,
  LaunchRuntime,
} from '../capabilities/launch';

function instancePin(value: unknown, simulatorHostAddress: string): InstancePin | null {
  if (Device.isDevice && typeof value === 'object' && value !== null) return null;
  if (value === null || typeof value !== 'object') {
    throw new Error(
      'native launch identity is unavailable; refusing to choose an Overseer instance',
    );
  }
  const pin = value as Record<string, unknown>;
  if (pin.status === 'standard') return null;
  if (pin.status !== 'development') {
    throw new Error(
      'native development launch identity is invalid; refusing to choose an Overseer instance',
    );
  }
  if (
    typeof pin.instance !== 'string' ||
    !/^dev-[a-z0-9][a-z0-9-]{0,31}$/.test(pin.instance) ||
    pin.host !== simulatorHostAddress ||
    typeof pin.port !== 'number' ||
    !Number.isInteger(pin.port) ||
    pin.port < 47900 ||
    pin.port > 65535 ||
    typeof pin.fingerprint !== 'string' ||
    !/^[0-9a-fA-F]{16}$/.test(pin.fingerprint)
  ) {
    throw new Error(
      'native development launch pin is malformed; refusing to choose an Overseer instance',
    );
  }
  return Object.freeze({
    instance: pin.instance,
    host: pin.host,
    port: pin.port,
    fingerprint: pin.fingerprint.toLowerCase(),
  });
}

// Set by the runtime itself: Hermes defines HermesInternal, and the New Architecture runs
// bridgeless with Fabric's UI manager installed.
declare const globalThis: {
  readonly HermesInternal?: object | null;
  readonly RN$Bridgeless?: boolean;
  readonly nativeFabricUIManager?: object | null;
};

function runtime(): LaunchRuntime {
  return {
    engine: globalThis.HermesInternal != null ? 'hermes' : 'other',
    newArchitecture: globalThis.RN$Bridgeless === true && globalThis.nativeFabricUIManager != null,
  };
}

/** What each platform's file supplies; the rest is the same on both. */
interface PlatformLaunch {
  readonly platform: LaunchDevice['platform'];
  /** The address of the Mac as seen from this platform's simulator. */
  readonly simulatorHostAddress: string;
  readonly conventions: LaunchConventions;
}

export function createLaunchFor({
  platform,
  simulatorHostAddress,
  conventions,
}: PlatformLaunch): LaunchCapability {
  const isSimulator = !Device.isDevice;
  const info: LaunchInfo = Object.freeze({
    device: Object.freeze({
      platform,
      systemVersion: Device.osVersion ?? 'unknown',
      model: Device.modelName ?? 'unknown',
    }),
    conventions: Object.freeze(conventions),
    isSimulator,
    hostAddresses: Object.freeze(isSimulator ? [simulatorHostAddress] : []),
    instancePin: instancePin(getInstanceLaunch(), simulatorHostAddress),
    runtime: Object.freeze(runtime()),
  });
  return defineCapability<LaunchCapability>('launch', async () => SUPPORTED, { info: () => info });
}
