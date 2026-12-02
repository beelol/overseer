import { act, fireEvent, screen, waitFor } from '@testing-library/react-native';
import { StyleSheet, type ViewStyle } from 'react-native';

import { agents, store } from '@/model';
import { instanceStoreScope } from '@/platform';
import type { State } from '@/protocol';
import { routes } from '@/routes';
import { atBottom, OverseerScreen } from '@/screens/OverseerScreen';
import { agentsCount, agentsLabel } from '@/screens/overseer/AgentsButton';
import { createTestApp, EMPTY_STATE, makeEvent } from '@/testing';
import { router } from '@/testing/router';

jest.mock('expo-router', () => require('@/testing/router').mockRouter());

const initial = {
  id: 'os-1',
  run_status: 'completed',
  messages: [
    { seq: 1, id: 'm-1', ts: 1, source: 'owner', surface: 'vscode', text: 'What is everyone doing?', card: null },
    { seq: 2, id: 'm-2', ts: 2, source: 'overseer', surface: null, text: 'One agent needs your answer.', card: null },
  ],
  proposals: [{ id: 'p-1', lines: ['Send the agent the missing detail'], state: 'open', result: null }],
  cards: [],
};

/** A recorded session of nine agents: one waits for the owner, others are going or done. */
const NINE = (require('../../../model/test/fixtures/nine-agents.json') as { final: State }).final;
/** The same agents with nothing waiting for the owner. */
const NOTHING_WAITING: State = { ...NINE, runs: NINE.runs.map((run) => (run.status === 'waiting_for_user' ? { ...run, status: 'running', attention: null } : run)) };

beforeEach(() => router.reset());

async function open(scope: 'full' | 'watch' = 'full', state?: State) {
  const app = await createTestApp({ scope, ...(state ? { state } : {}) });
  let snapshot: unknown = initial;
  app.connection.answers['overseer.session'] = () => snapshot;
  app.connection.answers['overseer.send'] = () => ({ queued: false });
  app.connection.answers['overseer.answer'] = ({ yes }: { yes: boolean }) => ({ id: 'p-1', state: yes ? 'yes' : 'no', result: yes ? 'Done.' : 'Declined: nothing was done.' });
  await act(async () => { await app.render(<OverseerScreen />); });
  await waitFor(() => expect(screen.getByText('What is everyone doing?')).toBeTruthy());
  return {
    ...app,
    replace(next: unknown) {
      snapshot = next;
    },
  };
}

test('continues the shared Overseer conversation and answers a proposal', async () => {
  const app = await open();
  expect(screen.getByTestId('overseer.title')).toHaveTextContent('Overseer');
  expect(screen.getByText('One agent needs your answer.')).toBeTruthy();
  expect(screen.getByText('Send the agent the missing detail')).toBeTruthy();

  await act(async () => { fireEvent.press(screen.getByTestId('overseer.proposal.p-1.no')); });
  await waitFor(() => expect(app.connection.calls('overseer.answer')).toEqual([{ id: 'p-1', yes: false }]));

  fireEvent.changeText(screen.getByTestId('overseer.composer.text'), 'Continue from the phone');
  await waitFor(() => expect(screen.getByTestId('overseer.composer.text').props.value).toBe('Continue from the phone'));
  await act(async () => { fireEvent.press(screen.getByTestId('overseer.composer.send')); });
  await waitFor(() => expect(app.connection.calls('overseer.send')).toEqual([{ text: 'Continue from the phone' }]));
});

test("the permission select is the Mac's: it changes Overseer's one mode and follows the Mac's changes", async () => {
  const app = await createTestApp({ state: { ...EMPTY_STATE, task_mode: 'acceptEdits' } as State });
  app.connection.answers['overseer.session'] = () => initial;
  app.connection.answers['overseer.send'] = () => ({ queued: false });
  app.connection.answers['permission.task_mode'] = ({ mode }: { mode?: string }) => {
    if (mode) app.connection.emit('event', makeEvent('task_mode', { mode }), { live: true });
    return { mode };
  };
  await act(async () => { await app.render(<OverseerScreen />); });
  await waitFor(() => expect(screen.getByTestId('overseer.permission').props.accessibilityLabel).toBe('Permission mode: Accept edits'));
  await act(async () => { fireEvent.press(screen.getByTestId('overseer.permission')); });
  const rows = screen.getAllByTestId(/^overseer\.permission\.sheet\.(auto|acceptEdits|manual)$/, { includeHiddenElements: true });
  // Every mode, as on the Mac: Auto too, looser than the mode now.
  expect(rows.map((node) => [node.props.accessibilityLabel, node.props.accessibilityState.disabled])).toEqual([
    ['Auto, Works without asking · default', false],
    ['Accept edits, Edits without asking, asks before commands', false],
    ['Ask first, Asks before edits and commands', false],
  ]);
  await act(async () => { fireEvent.press(screen.getByTestId('overseer.permission.sheet.auto', { includeHiddenElements: true })); });
  await app.settle();
  expect(app.connection.calls('permission.task_mode')).toEqual([{ mode: 'auto' }]);
  await waitFor(() => expect(screen.getByTestId('overseer.permission').props.accessibilityLabel).toBe('Permission mode: Auto'));
  // The Mac changes it: the chip follows at once.
  await app.events(makeEvent('task_mode', { mode: 'manual', label: 'Ask first' }));
  expect(screen.getByTestId('overseer.permission').props.accessibilityLabel).toBe('Permission mode: Ask first');
  // A message to Overseer names no mode: the tasks it starts take Overseer's one mode.
  fireEvent.changeText(screen.getByTestId('overseer.composer.text'), 'Start the cleanup');
  await waitFor(() => expect(screen.getByTestId('overseer.composer.text').props.value).toBe('Start the cleanup'));
  await act(async () => { fireEvent.press(screen.getByTestId('overseer.composer.send')); });
  await waitFor(() => expect(app.connection.calls('overseer.send')).toEqual([{ text: 'Start the cleanup' }]));
  screen.unmount();
});

test('a watch-only phone reads but has no conversation controls', async () => {
  const app = await open('watch');
  expect(screen.queryByTestId('overseer.composer.text')).toBeNull();
  expect(screen.queryByTestId('overseer.proposal.p-1.yes')).toBeNull();
  expect(app.connection.calls('overseer.session')).toHaveLength(1);
});

test('reloads when another surface changes Overseers conversation', async () => {
  const app = await open();
  app.replace({
    ...initial,
    messages: [...initial.messages, { seq: 3, id: 'm-3', ts: 3, source: 'owner', surface: 'vscode', text: 'This came from VS Code.', card: null }],
  });
  await app.events(makeEvent('overseer_message', { session: 'os-1', message: { id: 'm-3' } }));
  await waitFor(() => expect(screen.getByText('This came from VS Code.')).toBeTruthy());
});

test('a conflict card offers its four no-model actions', async () => {
  const app = await open();
  app.connection.answers['conflict.resolve'] = () => ({ id: 'c-1', state: 'resolved' });
  app.replace({
    ...initial,
    messages: [...initial.messages, {
      seq: 3, id: 'm-c', ts: 3, source: 'card', surface: null,
      text: 'Conflict: API and UI changed the same lines in src/app.ts:12.',
      card: { kind: 'conflict', id: 'c-1', state: 'open', run_a: 'r-api', run_b: 'r-ui', title_a: 'API', title_b: 'UI', default_keeper: 'r-api', actions: ['assign', 'sequence', 'share', 'dismiss'] },
    }],
  });
  await app.events(makeEvent('overseer_message', { session: 'os-1', message: { id: 'm-c' } }));
  await waitFor(() => expect(screen.getByTestId('overseer.conflict.c-1.assign')).toBeTruthy());
  expect(screen.getByTestId('overseer.conflict.c-1.sequence')).toBeTruthy();
  expect(screen.getByTestId('overseer.conflict.c-1.share')).toBeTruthy();
  expect(screen.getByTestId('overseer.conflict.c-1.dismiss')).toBeTruthy();
  await act(async () => { fireEvent.press(screen.getByTestId('overseer.conflict.c-1.sequence')); });
  await waitFor(() => expect(app.connection.calls('conflict.resolve')).toEqual([{ id: 'c-1', how: 'sequence', keeper: 'r-api' }]));
});

describe('Overseer, the first screen', () => {
  test("its header carries the door's mark, the title and the Agents button; no back", async () => {
    await open('full', NINE);
    expect(screen.getByTestId('overseer.mark')).toBeTruthy();
    expect(screen.getByTestId('overseer.title')).toHaveTextContent('Overseer');
    expect(screen.queryByTestId('overseer.back')).toBeNull();
    expect(screen.queryByTestId('overseer.subtitle')).toBeNull();
  });

  test("reads like texts: the owner's bubble, Overseer's reply with its mark, the arrow to send", async () => {
    await open();
    expect(screen.getByTestId('overseer.message.m-1')).toBeTruthy();
    expect(screen.getByTestId('overseer.message.m-2.avatar')).toBeTruthy();
    expect(screen.queryByTestId('overseer.message.m-1.avatar')).toBeNull();
    expect(screen.getByTestId('overseer.composer.send').props.accessibilityLabel).toBe('Send');
  });

  test("a reply with a list and code fills the width beside the mark, so it wraps at the screen's edge", async () => {
    // The owner's report: this reply drew in a third of the screen, a word or two a line.
    const reply = [
      'Two agents finished:',
      '',
      '- **Fix the token refresh** finished: the session now refreshes before it expires and retries once against the token endpoint. 2 files changed. `npm test -- --grep "session refresh"` passed. Nothing needed.',
      '- **Split the checkout in two** finished: all done.',
    ].join('\n');
    const app = await open();
    app.replace({ ...initial, messages: [...initial.messages, { seq: 3, id: 'm-list', ts: 3, source: 'overseer', surface: null, text: reply, card: null }] });
    await app.events(makeEvent('overseer_message', { session: 'os-1', message: { id: 'm-list' } }));
    await waitFor(() => expect(screen.getByTestId('overseer.message.m-list.reply')).toBeTruthy());
    expect(screen.getByText('npm test -- --grep "session refresh"')).toBeTruthy();

    const column = screen.getByTestId('overseer.message.m-list.reply');
    // The view that holds it: the nearest drawn (host) view above it.
    let row = column.parent;
    while (row && typeof row.type !== 'string') row = row.parent;
    const rowStyle = StyleSheet.flatten(row?.props.style as ViewStyle);
    const style = StyleSheet.flatten(column.props.style as ViewStyle);
    expect(rowStyle.flexDirection).toBe('row');
    // In a row, a child's width is the room left beside the mark only when it grows into it and
    // may shrink below its words' width. Sized by its content instead, the list items (whose text
    // takes `flex: 1` of a width that is never given) collapse to a few words a line.
    expect((style.flex ?? 0) > 0 || (style.flexGrow ?? 0) > 0).toBe(true);
    expect(style.minWidth).toBe(0);
    expect(style.width).toBeUndefined();
    expect(style.maxWidth).toBeUndefined();
    expect(screen.getByTestId('overseer.message.m-list.avatar')).toBeTruthy();
  });

  test('the Agents button counts the agents that need the owner and opens the list', async () => {
    await open('full', NINE);
    const needs = agents.needsYou(store.load(NINE), { now: 0, seen: {} }).length;
    expect(needs).toBeGreaterThan(0);
    expect(screen.getByTestId('overseer.agents.needs')).toBeTruthy();
    expect(screen.getByTestId('overseer.agents.count')).toHaveTextContent(String(needs));
    expect(screen.getByTestId('overseer.agents').props.accessibilityLabel).toBe(`Agents, ${needs} need${needs === 1 ? 's' : ''} you`);
    fireEvent.press(screen.getByTestId('overseer.agents'));
    expect(router.pushed).toEqual([routes.agents]);
    expect(routes.agents).toBe('/agents');
  });

  test('with nothing waiting it counts the agents going', async () => {
    await open('full', NOTHING_WAITING);
    const active = agents.counts(store.load(NOTHING_WAITING), { now: 0, seen: {} }).active;
    expect(active).toBeGreaterThan(0);
    expect(screen.queryByTestId('overseer.agents.needs')).toBeNull();
    expect(screen.getByTestId('overseer.agents.active')).toBeTruthy();
    expect(screen.getByTestId('overseer.agents.count')).toHaveTextContent(String(active));
  });

  test("Overseer's own decisions are not counted on the button: they are on this page", () => {
    const pending = { ...NOTHING_WAITING, runs: [], overseer: { session: 'os-1', run_id: 'ov-1', open_proposals: 2, conflicts_needing_decision: 1 } } as unknown as State;
    expect(agentsCount(store.load(pending), 0)).toEqual({ needs: 0, active: 0 });
    expect(agentsLabel({ needs: 0, active: 0 })).toEqual({ count: null, spoken: 'Agents', needs: false });
    expect(agentsLabel({ needs: 1, active: 4 })).toEqual({ count: 1, spoken: 'Agents, 1 needs you', needs: true });
    expect(agentsLabel({ needs: 0, active: 3 })).toEqual({ count: 3, spoken: 'Agents, 3 active', needs: false });
  });

  test('follows the newest message only while the owner is at the bottom', () => {
    const at = (y: number) => ({ contentOffset: { x: 0, y }, contentSize: { width: 400, height: 2000 }, layoutMeasurement: { width: 400, height: 600 } });
    expect(atBottom(at(1400), 40)).toBe(true);
    expect(atBottom(at(1370), 40)).toBe(true);
    expect(atBottom(at(100), 40)).toBe(false);
  });

  test('an empty conversation says what to ask', async () => {
    const app = await createTestApp();
    app.connection.answers['overseer.session'] = () => ({ id: 'os-1', messages: [], proposals: [], cards: [] });
    await act(async () => { await app.render(<OverseerScreen />); });
    await waitFor(() => expect(screen.getByTestId('overseer.empty')).toBeTruthy());
    expect(screen.getByTestId('overseer.composer.text')).toBeTruthy();
  });
});

describe('cache first', () => {
  type Kept = { conversation: { device: string; snapshot: { id: string; messages: { id: string; source: string; text: string }[]; proposals: string[] } } };
  const kept = { id: 'os-1', messages: [{ id: 'm-k', source: 'overseer', text: 'Kept from the last launch.' }], proposals: [] };

  test('opens on the conversation it kept, before the Mac answers, and keeps what the Mac sends', async () => {
    const app = await createTestApp({ connection: 'connecting' });
    const scope = app.platform.capabilities.keyValue.scope<Kept>(instanceStoreScope(app.platform.capabilities.launch.info(), 'overseer-home'));
    scope.set('conversation', { device: 'd1', snapshot: kept });
    app.connection.answers['overseer.session'] = () => initial;
    await act(async () => { await app.render(<OverseerScreen />); });
    expect(screen.getByText('Kept from the last launch.')).toBeTruthy();
    expect(app.connection.calls('overseer.session')).toHaveLength(0);

    await act(async () => { app.connection.go('online'); });
    await waitFor(() => expect(screen.getByText('What is everyone doing?')).toBeTruthy());
    expect(scope.get('conversation')?.snapshot.id).toBe('os-1');
  });

  test("never shows another pairing's conversation", async () => {
    const app = await createTestApp({ connection: 'connecting' });
    const scope = app.platform.capabilities.keyValue.scope<Kept>(instanceStoreScope(app.platform.capabilities.launch.info(), 'overseer-home'));
    scope.set('conversation', { device: 'another-phone-pairing', snapshot: kept });
    await act(async () => { await app.render(<OverseerScreen />); });
    expect(screen.queryByText('Kept from the last launch.')).toBeNull();
  });
});

test('the "Use" chip says what the tasks Overseer starts may use, and its sheet checks groups; an off group cannot be (AC-321, AC-326)', async () => {
  const groups = [
    { id: 'personal', name: 'Personal', enabled: true, accounts: [], deletable: false, overseer_use: true },
    { id: 'g-work', name: 'Work', enabled: true, accounts: [], deletable: false, overseer_use: false },
    { id: 'g-off', name: 'Client', enabled: false, accounts: [], deletable: true, overseer_use: false },
  ];
  const app = await open('full', { ...NINE, account_groups: groups } as State);
  app.connection.answers['account_group.overseer_use.set'] = ({ groups: ids }: { groups: string[] }) => ({ overseer_use: ids, groups });
  expect(screen.getByTestId('overseer.use')).toHaveTextContent(/Personal/);
  await act(async () => { fireEvent.press(screen.getByTestId('overseer.use')); });
  expect(screen.getByTestId('overseer.use.sheet.group.personal').props.accessibilityState).toEqual({ checked: true, disabled: false });
  expect(screen.getByTestId('overseer.use.sheet.group.g-work').props.accessibilityState).toEqual({ checked: false, disabled: false });
  expect(screen.getByTestId('overseer.use.sheet.group.g-off').props.accessibilityState).toEqual({ checked: false, disabled: true });
  // A group that is off is unchecked and dimmed; no "off" word beside it.
  expect(screen.getByTestId('overseer.use.sheet.group.g-off').props.accessibilityLabel).not.toMatch(/off$/i);
  expect(screen.queryAllByText(/^(on|off)$/i)).toHaveLength(0);
  await act(async () => { fireEvent.press(screen.getByTestId('overseer.use.sheet.group.g-work')); });
  await waitFor(() => expect(app.connection.calls('account_group.overseer_use.set')).toEqual([{ groups: ['personal', 'g-work'], accounts: [] }]));
  await act(async () => { fireEvent.press(screen.getByTestId('overseer.use.sheet.group.g-off')); });
  expect(app.connection.calls('account_group.overseer_use.set')).toHaveLength(1);
});
