import { createElement, type ComponentProps, type ReactNode } from 'react';
import { renderHook } from '@testing-library/react-native';

import { PhoneClient } from '@/core';
import { instanceStoreScope, PlatformProvider, type Capabilities } from '@/platform';
import {
  createFakeLaunch,
  createFakePlatform,
  FAKE_IOS_SIMULATOR,
} from '@/platform/fake';
import { useStore } from '@/screens/agents/stored';
import { asKeyValue, asSecrets, instancePolicyOf } from '@/session/create';

describe('development-instance storage', () => {
  test('the immutable launch pin becomes the core client policy', () => {
    expect(instancePolicyOf(FAKE_IOS_SIMULATOR)).toEqual({ instance: null });
    expect(
      instancePolicyOf({
        ...FAKE_IOS_SIMULATOR,
        instancePin: {
          instance: 'dev-a',
          host: '127.0.0.1',
          port: 47900,
          fingerprint: '0123456789abcdef',
        },
      }),
    ).toEqual({
      instance: 'dev-a',
      address: { host: '127.0.0.1', port: 47900 },
      fingerprint: '0123456789abcdef',
    });
  });

  test('its complete namespace passes through the real scoped store adapters', async () => {
    const platform = createFakePlatform();
    const store = asKeyValue(
      platform.capabilities.keyValue.scope<Record<string, string>>('overseer'),
    );
    const secrets = asSecrets(
      platform.capabilities.secretStore.scope<Record<string, string>>('overseer'),
    );
    const client = new PhoneClient({
      socketFactory: () => {
        throw new Error('an unpaired client must not open a socket');
      },
      store,
      secrets,
      random: (length) => new Uint8Array(length).fill(7),
      now: () => 1_790_000_000_000,
      app: '0.1.0-test',
      instancePolicy: {
        instance: 'dev-a',
        address: { host: '127.0.0.1', port: 47811 },
        fingerprint: '0123456789abcdef',
      },
    });

    await expect(client.start()).resolves.toBeUndefined();
    expect(client.state).toBe('unpaired');

    const route = Buffer.from('127.0.0.1|47811', 'utf8').toString('hex');
    const namespace = `overseer.instance.dev-a.0123456789abcdef.${route}.`;
    await expect(store.set(`${namespace}probe`, 'value')).resolves.toBeUndefined();
    await expect(secrets.set(`${namespace}probe`, 'value')).resolves.toBeUndefined();
    expect([...platform.fakes.keyValue.items.keys()]).toEqual([`${namespace}probe`]);
    expect([...platform.fakes.secretStore.items.keys()]).toEqual([`${namespace}probe`]);
  });

  test('cached and learned screen state is isolated by the complete native pin', () => {
    const platform = createFakePlatform();
    const a = {
      ...FAKE_IOS_SIMULATOR,
      instancePin: {
        instance: 'dev-a',
        host: '127.0.0.1',
        port: 47900,
        fingerprint: '0123456789abcdef',
      },
    };
    const b = {
      ...FAKE_IOS_SIMULATOR,
      instancePin: {
        instance: 'dev-b',
        host: '127.0.0.1',
        port: 47901,
        fingerprint: 'fedcba9876543210',
      },
    };
    expect(instanceStoreScope(FAKE_IOS_SIMULATOR, 'cache')).toBe('cache');
    expect(instanceStoreScope(a, 'cache')).not.toBe(instanceStoreScope(b, 'cache'));

    const cacheA = platform.capabilities.keyValue.scope<{
      state: string;
      owedSwitches: string;
    }>(instanceStoreScope(a, 'cache'));
    const cacheB = platform.capabilities.keyValue.scope<{
      state: string;
      owedSwitches: string;
    }>(instanceStoreScope(b, 'cache'));
    cacheA.set('state', 'agents-from-a');
    cacheA.set('owedSwitches', '{"enabled":false}');
    expect(cacheB.get('state')).toBeNull();
    expect(cacheB.get('owedSwitches')).toBeNull();
    cacheB.set('state', 'agents-from-b');
    expect(cacheA.get('state')).toBe('agents-from-a');
    expect(cacheB.get('state')).toBe('agents-from-b');

    const draftsA = platform.capabilities.keyValue.scope<{ current: string }>(
      instanceStoreScope(a, 'drafts'),
    );
    const draftsB = platform.capabilities.keyValue.scope<{ current: string }>(
      instanceStoreScope(b, 'drafts'),
    );
    draftsA.set('current', 'draft for a');
    expect(draftsB.get('current')).toBeNull();
  });

  test('the screen storage hook cannot see learned state from standard, dev A or dev B', async () => {
    const platform = createFakePlatform();
    const launch = (instance: 'standard' | 'a' | 'b'): Capabilities => {
      const info =
        instance === 'standard'
          ? FAKE_IOS_SIMULATOR
          : {
              ...FAKE_IOS_SIMULATOR,
              instancePin: {
                instance: `dev-${instance}`,
                host: '127.0.0.1',
                port: instance === 'a' ? 47900 : 47901,
                fingerprint:
                  instance === 'a' ? '0123456789abcdef' : 'fedcba9876543210',
              },
            };
      return { ...platform.capabilities, launch: createFakeLaunch(info).capability };
    };
    const open = (capabilities: Capabilities) =>
      renderHook(() => useStore<{ value: string }>('new'), {
        wrapper: ({ children }: { children: ReactNode }) =>
          createElement(
            PlatformProvider,
            { capabilities } as ComponentProps<typeof PlatformProvider>,
            children,
          ),
      });

    const standard = await open(launch('standard'));
    standard.result.current.set('value', 'standard');
    await standard.unmount();
    const a = await open(launch('a'));
    expect(a.result.current.get('value')).toBeNull();
    a.result.current.set('value', 'a');
    await a.unmount();
    const b = await open(launch('b'));
    expect(b.result.current.get('value')).toBeNull();
    b.result.current.set('value', 'b');
    await b.unmount();

    const standardAgain = await open(launch('standard'));
    expect(standardAgain.result.current.get('value')).toBe('standard');
    await standardAgain.unmount();
    const aAgain = await open(launch('a'));
    expect(aAgain.result.current.get('value')).toBe('a');
    await aAgain.unmount();
    const bAgain = await open(launch('b'));
    expect(bAgain.result.current.get('value')).toBe('b');
    await bAgain.unmount();
  });
});
