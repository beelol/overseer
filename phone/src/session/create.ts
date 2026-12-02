import { PhoneClient, webSocketFactory, type InstancePolicy, type KeyValueStore } from '@/core';
import { perf } from '@/perf';
import {
  instanceStoreScope,
  type AsyncStore,
  type Capabilities,
  type LaunchInfo,
  type SyncStore,
} from '@/platform';

import { LEARNED_SCOPES } from './learned';
import { Session, type SessionCache } from './session';
import type { Connection } from './types';

/** The keys `phone/core` keeps: it names them itself, so the stores take any name. */
type Anything = Record<string, string>;

/** `phone/core` stores strings under its own names; the platform's stores are typed views. */
export function asKeyValue(store: SyncStore<Anything>): KeyValueStore {
  return {
    get: async (key) => store.get(clean(key)),
    set: async (key, value) => store.set(clean(key), value),
    delete: async (key) => store.delete(clean(key)),
  };
}

export function asSecrets(store: AsyncStore<Anything>): KeyValueStore {
  return {
    get: (key) => store.get(clean(key)),
    set: (key, value) => store.set(clean(key), value),
    delete: (key) => store.delete(clean(key)),
  };
}

/** The library's names start with its namespace and a dot; the platform's scope is the namespace. */
const clean = (key: string): string => key.replace(/^overseer\./, '');

/**
 * Addresses beside the ones the pairing code and the network give: the platform's own (the
 * Mac's loopback as a simulator sees it), on the port the Mac was paired on, and the ones the
 * owner typed, exactly as typed.
 */
function extrasOf(capabilities: Capabilities): { host: string; port?: number }[] {
  const typed = capabilities.discovery.manual.get().map(({ host, port }) => ({ host, port }));
  const own = capabilities.launch.info().hostAddresses.map((host) => ({ host }));
  return [...typed, ...own];
}

/** Converts the immutable native launch identity into the core's enforced route policy. */
export function instancePolicyOf(info: LaunchInfo): InstancePolicy {
  const pin = info.instancePin;
  return pin
    ? {
        instance: pin.instance,
        address: { host: pin.host, port: pin.port },
        fingerprint: pin.fingerprint,
      }
    : { instance: null };
}

export interface CreateSessionOptions {
  readonly capabilities: Capabilities;
  /** The app's version, sent in every handshake. */
  readonly app: string;
  readonly log?: (message: string) => void;
}

/** The app's session on a real device: the connection library wired to the platform layer. */
export function createSession({ capabilities, app, log }: CreateSessionOptions): Session {
  const launch = capabilities.launch.info();
  const client = new PhoneClient({
    socketFactory: webSocketFactory(WebSocket as never, {
      ping: capabilities.launch.info().conventions.socketPing,
    }),
    store: asKeyValue(capabilities.keyValue.scope<Anything>('overseer')),
    secrets: asSecrets(capabilities.secretStore.scope<Anything>('overseer')),
    random: (n) => capabilities.random.bytes(n),
    now: () => Date.now(),
    app,
    extras: extrasOf(capabilities),
    instancePolicy: instancePolicyOf(launch),
    ...(log ? { log } : {}),
  });
  // An address the owner typed is tried from the moment it is typed.
  capabilities.discovery.manual.subscribe(() => {
    client.setExtras(extrasOf(capabilities));
    client.wake();
  });
  return new Session({
    connection: client as unknown as Connection,
    cache: capabilities.keyValue.scope<SessionCache>(instanceStoreScope(launch, 'cache')),
    learned: LEARNED_SCOPES.map((name) =>
      capabilities.keyValue.scope<Anything>(instanceStoreScope(launch, name)),
    ),
    // The addresses the owner typed are the Mac's too.
    onForgotten: () => {
      // A pinned simulator never owns the standard phone app's manually entered addresses.
      if (launch.instancePin) return;
      for (const address of capabilities.discovery.manual.get())
        capabilities.discovery.removeManual(address);
    },
    // Read by the scenario run, which compares it with the Mac's own log.
    onStream: (stream) => {
      try {
        const measured = capabilities.keyValue.scope<{ stream: string; delay: string }>('perf');
        measured.set('stream', JSON.stringify(stream));
        const delay = perf.report().summary['stream.delay'];
        if (delay) measured.set('delay', JSON.stringify(delay));
      } catch {
        // Measuring never breaks the app.
      }
    },
    onDelay: (ms) => perf.record('stream.delay', ms),
    now: () => Date.now(),
    nextFrame: (callback) => {
      const id = requestAnimationFrame(callback);
      return () => cancelAnimationFrame(id);
    },
    ...(log ? { log } : {}),
  });
}
