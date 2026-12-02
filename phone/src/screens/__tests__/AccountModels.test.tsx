/**
 * An account's own model list on the phone: asked of the Mac, kept for the next time, with no
 * list in the phone's own code. The answers are the daemon's own (`protocol/vectors/models.json`),
 * made from the pinned Codex's recorded `model/list`. How the answer is read, and that the Mac
 * reads it the same way, is tested with the view models (`phone/model/test/models-parity.test.ts`).
 */
import { act, screen } from '@testing-library/react-native';
import fs from 'node:fs';
import path from 'node:path';
import { useEffect, useState } from 'react';
import { Text } from 'react-native';

import { models } from '@/model';
import { answerModels, modelVector } from '@/screens/models/testing';
import { useAccountModels } from '@/screens/models/useAccountModels';
import { createTestApp } from '@/testing';

const repoRoot = path.resolve(__dirname, '../../../..');

describe("an account's own model list", () => {
  test('is nowhere in the phone: no model and no effort is named in its sources', () => {
    const modelNames = new Set<string>();
    const effortNames = new Set<string>();
    for (const name of ['codex', 'claude'] as const) {
      for (const model of modelVector(name).catalog?.models ?? []) {
        modelNames.add(model.model);
        model.efforts.forEach((effort) => effortNames.add(effort));
      }
    }
    expect(modelNames.size).toBeGreaterThan(5);
    expect(effortNames.size).toBeGreaterThan(3);
    const escaped = (names: Set<string>): string => [...names].map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
    // A model anywhere in quotes; an effort as a string of the code ("max" is also a word of comments).
    const named = new RegExp(`['"\`](${escaped(modelNames)})['"\`]|['"](${escaped(effortNames)})['"]`);
    const sources: string[] = [];
    const walk = (dir: string): void => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const file = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (!['__tests__', 'test', 'node_modules'].includes(entry.name)) walk(file);
        } else if (/\.tsx?$/.test(entry.name) && !/(^|\.)testing\.tsx?$/.test(entry.name)) sources.push(file);
      }
    };
    for (const folder of ['phone/src', 'phone/app', 'phone/model/src', 'phone/core/src']) walk(path.join(repoRoot, folder));
    expect(sources.length).toBeGreaterThan(100);
    expect(sources.filter((file) => named.test(fs.readFileSync(file, 'utf8'))).map((file) => path.relative(repoRoot, file))).toEqual([]);
  });
});

describe('asking the Mac for the list', () => {
  const harnessOf = (account: string): string | undefined => ({ 'system-codex': 'codex', 'system-claude': 'claude' })[account];
  let show: (account: string | null) => void = () => undefined;

  /** Shows the list of one account, which the test changes with `show`. */
  function Probe({ first }: { readonly first: string | null }) {
    const [account, setAccount] = useState(first);
    useEffect(() => {
      show = setAccount;
    }, []);
    return <Text testID="list">{JSON.stringify(useAccountModels(account))}</Text>;
  }

  const shown = (): models.AccountModels => JSON.parse(String(screen.getByTestId('list').props.children)) as models.AccountModels;

  test('the list is asked for the account, shown, and kept for the next time', async () => {
    const app = await createTestApp();
    answerModels(app.connection, harnessOf);
    const first = await app.render(<Probe first="system-codex" />);
    expect(shown()).toEqual(models.listOf(modelVector('codex')));
    expect(shown().models.length).toBeGreaterThan(1);
    expect(app.connection.calls('auto.models.list')).toEqual([{ profile_id: 'system-codex' }]);

    // Another account: its own list, never the first one's.
    await act(async () => show('system-claude'));
    await app.settle();
    expect(shown()).toEqual(models.listOf(modelVector('claude')));

    // No account: nothing is shown and nothing is asked.
    await act(async () => show(null));
    await app.settle();
    expect(shown()).toEqual(models.NO_MODELS);
    expect(app.connection.calls('auto.models.list')).toEqual([{ profile_id: 'system-codex' }, { profile_id: 'system-claude' }]);
    await first.unmount();

    // The next time, with the Mac not answering: what it said the last time, at once.
    delete app.connection.answers['auto.models.list'];
    await app.render(<Probe first="system-codex" />);
    expect(shown()).toEqual(models.listOf(modelVector('codex')));
  });

  test('a Mac that holds no list, or does not answer, leaves nothing to choose', async () => {
    const app = await createTestApp();
    answerModels(app.connection, harnessOf, 'codex-not-read');
    const unread = await app.render(<Probe first="system-codex" />);
    expect(app.connection.calls('auto.models.list')).toHaveLength(1);
    expect(shown()).toEqual(models.NO_MODELS);
    await unread.unmount();

    delete app.connection.answers['auto.models.list'];
    await app.render(<Probe first="system-claude" />);
    expect(app.connection.calls('auto.models.list')).toHaveLength(2);
    expect(shown()).toEqual(models.NO_MODELS);
  });

  test('a phone that is not connected asks nothing', async () => {
    const app = await createTestApp({ connection: 'connecting' });
    answerModels(app.connection, harnessOf);
    await app.render(<Probe first="system-codex" />);
    expect(app.connection.calls('auto.models.list')).toEqual([]);
    expect(shown()).toEqual(models.NO_MODELS);
  });
});
