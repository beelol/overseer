import { act, fireEvent, screen } from '@testing-library/react-native';
import { Linking } from 'react-native';
import type { Params, PendingInputField, PendingRequest, State } from '@/protocol';
import { ConversationScreen } from '@/screens/ConversationScreen';
import { frames, patience, recording, rootOf, wordsOf } from '@/screens/conversation/testing';
import { createTestApp, makeEvent, type TestApp } from '@/testing';
import { router } from '@/testing/router';

jest.mock('expo-router', () => require('@/testing/router').mockRouter());
jest.mock('@shopify/flash-list/dist/recyclerview/utils/measureLayout', () =>
  require('@/screens/conversation/testing').measuring(),
);
patience();
const apps: TestApp[] = [];
beforeEach(() => router.reset());
afterEach(async () => {
  for (const app of apps.splice(0)) await app.session.stop();
  jest.restoreAllMocks();
});
const PRIVATE = 'SYNTHETIC_PHONE_PRIVATE_ONCE';
const id = (key: string, part = '') => `agent.native.${key}${part ? `.${part}` : ''}`;
// RN Testing Library14 resolves press handlers through the actual composite fiber too.
function frozenPress(testID: string): () => void {
  let fiber = screen.getByTestId(testID).unstable_fiber;
  while (fiber) {
    const handler = fiber.memoizedProps?.onPress;
    if (typeof handler === 'function') return () => handler({});
    fiber = fiber.return;
  }
  throw new Error('Actual rendered button has no press handler');
}

function offer(run: string, key = 'native-a'): PendingRequest {
  return {
    key,
    revision: 4,
    run_id: run,
    process_run_id: 'private-process-child',
    family: 'tool',
    lifecycle: 'pending',
    default_to_no: true,
    suppress_always: true,
    bool_compatible: false,
    reason_code: 'ready',
    capability: { name: 'browser_capture', kind: 'MCP', server: 'synthetic-browser' },
    target: 'Synthetic page only',
    choices: [
      { key: 'choice-0', label: 'Allow once', effect: 'allow_once' },
      { key: 'choice-1', label: 'Deny', effect: 'deny' },
    ],
    requested_scope: {
      entries: [{ kind: 'path', target: '/synthetic/blocked', access: 'deny' }],
      legacy_read: [],
      legacy_write: [],
    },
  };
}
async function open(
  make: (run: string) => PendingRequest[],
  options: { scope?: 'full' | 'watch'; offline?: boolean } = {},
) {
  const recordingData = recording('showcase');
  const run = rootOf(recordingData);
  const requests = make(run);
  let state: State = {
    ...recordingData.final,
    runs: recordingData.final.runs.map((r) =>
      r.id === run
        ? {
            ...r,
            status: 'waiting_for_user',
            pending_requests: requests,
            attention: {
              kind: 'permission',
              request_id: requests[0]?.key ?? 'native-a',
              typed_native: true,
              revision: 4,
              tool: 'native',
              input: {},
            },
          }
        : r,
    ),
  };
  const app = await createTestApp({ state, ...(options.scope ? { scope: options.scope } : {}) });
  apps.push(app);
  app.connection.answers['workspace.changes'] = () => ({
    files: 0,
    added: 0,
    removed: 0,
    names: [],
  });
  app.connection.answers['run.request.answer'] = (params: never) => {
    const p = params as Params<'run.request.answer'>;
    return {
      request_key: p.request_key,
      revision: p.revision,
      delivery: 'written',
      lifecycle: 'answered_awaiting_native',
    };
  };
  app.connection.answers['run.requests'] = () => ({
    requests: state.runs.find((r) => r.id === run)?.pending_requests ?? [],
    cursor: state.cursor,
  });
  router.params = { run };
  await app.render(<ConversationScreen />);
  await frames();
  if (options.offline) {
    await act(async () => app.connection.go('reconnecting'));
    await app.settle();
  }
  const replace = async (next: PendingRequest[]) => {
    state = {
      ...state,
      cursor: Math.max(state.cursor, app.session.getSnapshot().state.cursor) + 100,
      runs: state.runs.map((r) => (r.id === run ? { ...r, pending_requests: next } : r)),
    };
    app.connection.answers['state'] = () => state;
    await act(async () => app.session.reload());
    await app.settle();
  };
  return { app, run, requests, replace, state: () => state };
}
test('actual phone screen renders two native requests and posts exact B choice using display owner', async () => {
  const { app, run } = await open((r) => [offer(r), offer(r, 'native-b')]);
  expect(screen.getByTestId(id('native-a'))).toBeTruthy();
  expect(screen.getByTestId(id('native-b'))).toBeTruthy();
  expect(wordsOf(screen.getByTestId(id('native-b')))).toContain('synthetic-browser');
  expect(wordsOf(screen.getByTestId(id('native-b')))).toContain('/synthetic/blocked');
  expect(app.connection.calls('run.request.answer')).toEqual([]);
  await fireEvent.press(screen.getByTestId(id('native-b', 'choice.choice-1')));
  await app.settle();
  expect(app.connection.calls('run.request.answer')).toEqual([
    {
      run_id: run,
      request_key: 'native-b',
      revision: 4,
      answer: { kind: 'choice', choice_key: 'choice-1' },
    },
  ]);
  expect(app.connection.calls('run.permission')).toEqual([]);
  expect(app.connection.entries).toEqual([]);
});

test('explicit refresh is not discarded by unrelated global state activity', async () => {
  const { app, run } = await open((r) => [offer(r)]);
  app.connection.answers['run.request.answer'] = () => ({
    request_key: 'native-a',
    revision: 4,
    delivery: 'uncertain',
    lifecycle: 'uncertain',
  });
  await fireEvent.press(screen.getByTestId(id('native-a', 'choice.choice-0')));
  await app.settle();
  app.connection.answers['run.requests'] = () => ({ requests: [offer(run)], cursor: 1 });
  await fireEvent.press(screen.getByTestId(id('native-a', 'refresh')));
  await app.settle();
  expect(
    screen.getByTestId(id('native-a', 'choice.choice-0')).props.accessibilityState?.disabled,
  ).toBe(false);
});
test('native legacy permission event never creates Allow/Deny Boolean controls', async () => {
  const { app, run } = await open((r) => [offer(r)]);
  await app.events(
    makeEvent(
      'permission',
      {
        request_id: 'native-a',
        tool: 'Write',
        input: { file_path: 'typed.txt' },
        typed_native: true,
        revision: 4,
      },
      { run_id: run },
    ),
  );
  await frames();
  expect(screen.queryByTestId('agent.permission.allow')).toBeNull();
  expect(screen.queryByTestId('agent.permission.deny')).toBeNull();
  expect(app.connection.calls('run.permission')).toEqual([]);
});
test('secret typed form is blank, transient, cleared on uncertain delivery and never auto-submits', async () => {
  const { app } = await open((r) => [
    {
      ...offer(r),
      family: 'form',
      input: {
        kind: 'form',
        fields: [
          {
            key: 'field-0',
            label: 'Synthetic secret',
            type: 'string',
            secret_input: true,
            required: true,
          },
        ],
      },
      choices: [
        { key: 'choice-0', label: 'Submit', effect: 'submit' },
        { key: 'choice-1', label: 'Cancel', effect: 'cancel' },
      ],
    },
  ]);
  app.connection.answers['run.request.answer'] = () => {
    throw new Error('SYNTHETIC_RAW_ERROR_NEVER_DISPLAY');
  };
  const input = screen.getByTestId(id('native-a', 'field.field-0'));
  expect(input.props.value).toBe('');
  expect(input.props.secureTextEntry).toBe(true);
  await fireEvent.changeText(input, PRIVATE);
  expect(app.connection.calls('run.request.answer')).toEqual([]);
  await fireEvent.press(screen.getByTestId(id('native-a', 'choice.choice-0')));
  await app.settle();
  expect(app.connection.calls('run.request.answer')).toHaveLength(1);
  expect(app.connection.calls('run.request.answer')[0]).toMatchObject({
    answer: { kind: 'choice', choice_key: 'choice-0', fields: { 'field-0': PRIVATE } },
  });
  expect(JSON.stringify(screen.toJSON())).not.toContain(PRIVATE);
  expect(JSON.stringify(screen.toJSON())).not.toContain('SYNTHETIC_RAW_ERROR_NEVER_DISPLAY');
  expect([...app.platform.fakes.keyValue.items.values()].join()).not.toContain(PRIVATE);
  expect(app.connection.entries).toEqual([]);
  await act(async () => app.connection.go('reconnecting'));
  await act(async () => app.connection.go('online'));
  await app.settle();
  expect(app.connection.calls('run.request.answer')).toHaveLength(1);
});
test('questions render exact opaque options and Other without deriving native ids', async () => {
  const { app, run } = await open((r) => [
    {
      ...offer(r),
      family: 'questions',
      questions: [],
      input: {
        kind: 'questions',
        fields: [
          {
            key: 'field-0',
            label: 'Select checks',
            type: 'string',
            secret_input: false,
            required: true,
            multiple: true,
            options: [
              { key: 'option-0', label: 'One' },
              { key: 'option-1', label: 'Two' },
            ],
          },
          {
            key: 'field-1',
            label: 'Other check',
            type: 'string',
            secret_input: false,
            required: true,
            allow_other: true,
            options: [{ key: 'option-0', label: 'Known' }],
          },
        ],
      },
      choices: [{ key: 'choice-0', label: 'Submit', effect: 'submit' }],
    },
  ]);
  await fireEvent.press(screen.getByTestId(id('native-a', 'option.field-0.option-0')));
  await fireEvent.press(screen.getByTestId(id('native-a', 'option.field-0.option-1')));
  await fireEvent.changeText(
    screen.getByTestId(id('native-a', 'other.field-1')),
    'Synthetic other',
  );
  await fireEvent.press(screen.getByTestId(id('native-a', 'choice.choice-0')));
  await app.settle();
  expect(app.connection.calls('run.request.answer')).toEqual([
    {
      run_id: run,
      request_key: 'native-a',
      revision: 4,
      answer: {
        kind: 'choice',
        choice_key: 'choice-0',
        fields: {
          'field-0': { options: ['option-0', 'option-1'] },
          'field-1': { other: 'Synthetic other' },
        },
      },
    },
  ]);
});
test('external URL is inert and only original qualified negative choices are rendered', async () => {
  const openURL = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
  const { app } = await open((r) => [
    {
      ...offer(r),
      family: 'external_form',
      target: 'https://synthetic.invalid/private-form',
      reason_code: 'external_browser_unsupported',
      choices: [{ key: 'choice-1', label: 'Decline', effect: 'deny' }],
    },
  ]);
  const card = screen.getByTestId(id('native-a'));
  expect(wordsOf(card)).toContain('https://synthetic.invalid/private-form');
  expect(screen.queryByTestId(id('native-a', 'choice.choice-0'))).toBeNull();
  expect(openURL).not.toHaveBeenCalled();
  expect(app.connection.calls('run.request.answer')).toEqual([]);
});
test('the card names what is asked and what was decided in the words of the Mac', async () => {
  const { run, replace } = await open((r) => [offer(r)]);
  const words = () => wordsOf(screen.getByTestId(id('native-a')));
  expect(words()).toContain('asks to use browser_capture');
  expect(words()).not.toContain('tool request');
  expect(screen.getByTestId(id('native-a', 'status'))).toHaveTextContent('Needs your answer');
  await replace([
    {
      ...offer(run),
      revision: 5,
      lifecycle: 'native_resolved',
      decided: { effect: 'allow_once' },
      actor: { origin: 'device' },
    },
  ]);
  expect(screen.getByTestId(id('native-a', 'status'))).toHaveTextContent(
    'You allowed this once from the phone',
  );
  // Settled: its one line, and no choice left to draw (no dead buttons).
  expect(screen.queryByTestId(id('native-a', 'choice.choice-0'))).toBeNull();
  await replace([{ ...offer(run), revision: 6, lifecycle: 'cancelled', choices: [] }]);
  expect(screen.getByTestId(id('native-a', 'status'))).toHaveTextContent(
    'The agent cancelled this request',
  );
});
test.each([{ scope: 'watch' as const }, { offline: true }])(
  'native controls refuse watch/offline phone state %j',
  async (options) => {
    const { app } = await open((r) => [offer(r)], options);
    const choice = screen.getByTestId(id('native-a', 'choice.choice-0'));
    expect(choice.props.accessibilityState?.disabled).toBe(true);
    await fireEvent.press(choice);
    await app.settle();
    expect(app.connection.calls('run.request.answer')).toEqual([]);
  },
);
test('new generation and absent current snapshot defeat old closures and historical pending replay', async () => {
  const { app, run, replace } = await open((r) => [offer(r)]);
  const before = frozenPress(id('native-a', 'choice.choice-0'));
  await replace([{ ...offer(run), revision: 5, lifecycle: 'claimed' }]);
  await act(async () => before());
  await app.settle();
  expect(app.connection.calls('run.request.answer')).toEqual([]);
  await replace([]);
  await act(async () =>
    app.connection.emit('event', makeEvent('pending_request', offer(run), { run_id: run }), {
      live: false,
    }),
  );
  await app.settle();
  await frames();
  expect(screen.queryByTestId(id('native-a', 'choice.choice-0'))).toBeNull();
});
test('uncertain card remains locked until explicit authoritative refresh, never cached state or replay', async () => {
  const { app, run, replace } = await open((r) => [offer(r)]);
  app.connection.answers['run.request.answer'] = () => ({
    request_key: 'native-a',
    revision: 4,
    delivery: 'uncertain',
    lifecycle: 'uncertain',
  });
  await fireEvent.press(screen.getByTestId(id('native-a', 'choice.choice-0')));
  await app.settle();
  await replace([offer(run)]);
  expect(
    screen.getByTestId(id('native-a', 'choice.choice-0')).props.accessibilityState?.disabled,
  ).toBe(true);
  expect(app.connection.calls('run.request.answer')).toHaveLength(1);
  await fireEvent.press(screen.getByTestId(id('native-a', 'refresh')));
  await app.settle();
  expect(app.connection.calls('run.requests')).toEqual([{ run_id: run }]);
  expect(app.connection.calls('run.request.answer')).toHaveLength(1);
  expect(
    screen.getByTestId(id('native-a', 'choice.choice-0')).props.accessibilityState?.disabled,
  ).toBe(false);
});

test('unchanged coherent snapshot keeps draft; revision and once-only recovery fence old secret closures', async () => {
  const { app, run, replace } = await open((r) => [
    {
      ...offer(r),
      family: 'form',
      input: {
        kind: 'form',
        fields: [
          {
            key: 'field-0',
            label: 'Synthetic secret',
            type: 'string',
            secret_input: true,
            required: true,
          },
        ],
      },
      choices: [{ key: 'choice-0', label: 'Submit', effect: 'submit' }],
    },
  ]);
  const form = {
    ...offer(run),
    family: 'form' as const,
    input: {
      kind: 'form' as const,
      fields: [
        {
          key: 'field-0',
          label: 'Synthetic secret',
          type: 'string' as const,
          secret_input: true,
          required: true,
        },
      ],
    },
    choices: [{ key: 'choice-0', label: 'Submit', effect: 'submit' as const }],
  };
  await fireEvent.changeText(screen.getByTestId(id('native-a', 'field.field-0')), PRIVATE);
  await replace([form]);
  expect(screen.getByTestId(id('native-a', 'field.field-0')).props.value).toBe(PRIVATE);
  const oldSubmit = frozenPress(id('native-a', 'choice.choice-0'));
  app.connection.answers['run.request.answer'] = () => ({
    request_key: 'native-a',
    revision: 4,
    delivery: 'uncertain',
    lifecycle: 'uncertain',
  });
  await fireEvent.press(screen.getByTestId(id('native-a', 'choice.choice-0')));
  await app.settle();
  await fireEvent.press(screen.getByTestId(id('native-a', 'refresh')));
  await app.settle();
  expect(screen.getByTestId(id('native-a', 'field.field-0')).props.value).toBe('');
  await act(async () => oldSubmit());
  await app.settle();
  expect(app.connection.calls('run.request.answer')).toHaveLength(1);
  await fireEvent.changeText(screen.getByTestId(id('native-a', 'field.field-0')), PRIVATE);
  await replace([{ ...form, revision: 5 }]);
  expect(screen.getByTestId(id('native-a', 'field.field-0')).props.value).toBe('');
});
test('live native event burst coalesces authoritative read; late slower snapshot never restores authority', async () => {
  const { app, run, state, replace } = await open((r) => [offer(r)]);
  const before = app.connection.calls('state').length;
  const stale = state();
  let release: (s: State) => void = () => undefined;
  app.connection.answers['state'] = () =>
    new Promise<State>((resolve) => {
      release = resolve;
    });
  await app.events(
    makeEvent(
      'pending_request_changed',
      { ...offer(run), revision: 5, lifecycle: 'claimed' },
      { run_id: run },
    ),
    makeEvent(
      'pending_request_changed',
      { ...offer(run), revision: 6, lifecycle: 'uncertain' },
      { run_id: run },
    ),
  );
  await app.settle();
  expect(app.connection.calls('state')).toHaveLength(before + 1);
  expect(
    screen.getByTestId(id('native-a', 'choice.choice-0')).props.accessibilityState.disabled,
  ).toBe(true);
  await act(async () => release(stale));
  await app.settle();
  expect(app.session.getSnapshot().nativeRequestsCurrent).toBe(false);
  expect(
    screen.getByTestId(id('native-a', 'choice.choice-0')).props.accessibilityState.disabled,
  ).toBe(true);
  await replace([{ ...offer(run), revision: 6, lifecycle: 'uncertain' }]);
  expect(wordsOf(screen.getByTestId(id('native-a')))).toContain('Delivery uncertain');
  expect(app.connection.calls('run.request.answer')).toEqual([]);
});

test('second live native event during held state read drains one further authoritative snapshot', async () => {
  const { app, run, state } = await open((r) => [offer(r)]);
  const initial = state(),
    before = app.connection.calls('state').length;
  const first = makeEvent(
    'pending_request_changed',
    { ...offer(run), revision: 5, lifecycle: 'claimed' },
    { run_id: run },
  );
  const second = makeEvent(
    'pending_request_changed',
    { ...offer(run), revision: 6 },
    { run_id: run },
  );
  let release: (s: State) => void = () => undefined,
    reads = 0;
  app.connection.answers['state'] = () => {
    reads++;
    if (reads === 1)
      return new Promise<State>((resolve) => {
        release = resolve;
      });
    return {
      ...initial,
      cursor: second.seq,
      runs: initial.runs.map((r) =>
        r.id === run ? { ...r, pending_requests: [{ ...offer(run), revision: 6 }] } : r,
      ),
    };
  };
  await app.events(first);
  await app.settle();
  await app.events(second);
  await app.settle();
  await act(async () => release({ ...initial, cursor: first.seq }));
  await app.settle();
  expect(app.connection.calls('state')).toHaveLength(before + 2);
  expect(app.session.getSnapshot().nativeRequestsCurrent).toBe(true);
  expect(
    screen.getByTestId(id('native-a', 'choice.choice-0')).props.accessibilityState.disabled,
  ).toBe(false);
  expect(app.connection.calls('run.request.answer')).toEqual([]);
});
test('retained actual answer callback refuses while a live native change invalidates the identical projection', async () => {
  const { app, run, state } = await open((r) => [offer(r)]);
  const press = frozenPress(id('native-a', 'choice.choice-0'));
  let release: (s: State) => void = () => undefined;
  app.connection.answers['state'] = () =>
    new Promise<State>((resolve) => {
      release = resolve;
    });
  try {
    await app.events(
      makeEvent('pending_request_changed', { ...offer(run), revision: 5 }, { run_id: run }),
    );
    await app.settle();
    expect(app.session.getSnapshot().nativeRequestsCurrent).toBe(false);
    await act(async () => press());
    await app.settle();
    expect(app.connection.calls('run.request.answer')).toEqual([]);
  } finally {
    await act(async () => release(state()));
    await app.settle();
  }
});

// Retained actual handlers must never resurrect a draft cleared by lost authority.
test.each(['offline', 'watch'] as const)(
  'old secret Submit stays invalid after %s authority returns',
  async (loss) => {
    const { app, run, state } = await open((r) => [
      {
        ...offer(r),
        family: 'form',
        input: {
          kind: 'form',
          fields: [
            {
              key: 'field-0',
              label: 'Synthetic secret',
              type: 'string',
              secret_input: true,
              required: true,
            },
          ],
        },
        choices: [{ key: 'choice-0', label: 'Submit', effect: 'submit' }],
      },
    ]);
    await fireEvent.changeText(screen.getByTestId(id('native-a', 'field.field-0')), PRIVATE);
    const oldSubmit = frozenPress(id('native-a', 'choice.choice-0'));
    if (loss === 'offline') {
      await act(async () => app.connection.go('reconnecting'));
    } else {
      await app.events(
        makeEvent('device_scope', { device: 'd1', scope: 'watch' }, { run_id: run }),
      );
    }
    await app.settle();
    expect(screen.getByTestId(id('native-a', 'field.field-0')).props.value).toBe('');
    if (loss === 'offline') {
      await act(async () => app.connection.go('online'));
    } else {
      await app.events(makeEvent('device_scope', { device: 'd1', scope: 'full' }, { run_id: run }));
    }
    await app.settle();
    expect(app.session.getSnapshot().nativeRequestsCurrent).toBe(true);
    expect(state().runs.find((r) => r.id === run)?.pending_requests?.[0]?.revision).toBe(4);
    await act(async () => oldSubmit());
    await app.settle();
    expect(app.connection.calls('run.request.answer')).toEqual([]);
  },
);

function formOffer(run: string, fields: PendingInputField[]): PendingRequest {
  return {
    ...offer(run),
    family: 'form',
    input: { kind: 'form', fields },
    choices: [
      { key: 'choice-0', label: 'Submit', effect: 'submit' },
      { key: 'choice-1', label: 'Cancel', effect: 'cancel' },
    ],
  };
}
const inputField = (
  key: string,
  type: PendingInputField['type'],
  extra: Partial<PendingInputField> = {},
): PendingInputField => ({
  key,
  label: `Synthetic ${key}`,
  type,
  required: true,
  secret_input: false,
  ...extra,
});
const change = async (path: string, value: string) =>
  fireEvent.changeText(screen.getByTestId(id('native-a', `field.${path}`)), value);
const pick = async (path: string, option: string) =>
  fireEvent.press(screen.getByTestId(id('native-a', `option.${path}.${option}`)));
const submit = async () => fireEvent.press(screen.getByTestId(id('native-a', 'choice.choice-0')));

test('form branches nested object array preserve typed primitives and opaque enums; secret clears on submit', async () => {
  const { app, run } = await open((r) => [
    formOffer(r, [
      inputField('field-0', 'object', {
        fields: [
          inputField('field-0', 'string', { secret_input: true, minLength: 1 }),
          inputField('field-1', 'integer', {
            options: [
              { key: 'option-0', label: 'One' },
              { key: 'option-1', label: 'Two' },
            ],
          }),
        ],
      }),
      inputField('field-1', 'array', {
        minItems: 1,
        maxItems: 2,
        items: inputField('item', 'object', {
          fields: [
            inputField('field-0', 'boolean'),
            inputField('field-1', 'null'),
            inputField('field-2', 'number', { minimum: -1, maximum: 1 }),
          ],
        }),
      }),
      inputField('field-2', 'string', { required: false }),
    ]),
  ]);
  expect(screen.getByTestId(id('native-a', 'field.field-0.field-0')).props.value).toBe('');
  await change('field-0.field-0', PRIVATE);
  await pick('field-0.field-1', 'option-1');
  await fireEvent.press(screen.getByTestId(id('native-a', 'add.field-1')));
  await fireEvent.press(screen.getByTestId(id('native-a', 'add.field-1')));
  expect(screen.getByTestId(id('native-a', 'add.field-1')).props.accessibilityState.disabled).toBe(
    true,
  );
  await pick('field-1.0.field-0', 'false');
  await pick('field-1.0.field-1', 'null');
  await change('field-1.0.field-2', '0.5');
  await pick('field-1.1.field-0', 'true');
  await pick('field-1.1.field-1', 'null');
  await change('field-1.1.field-2', '-0.5');
  expect(app.connection.calls('run.request.answer')).toEqual([]);
  await submit();
  await app.settle();
  expect(app.connection.calls('run.request.answer')).toEqual([
    {
      run_id: run,
      request_key: 'native-a',
      revision: 4,
      answer: {
        kind: 'choice',
        choice_key: 'choice-0',
        fields: {
          'field-0': { 'field-0': PRIVATE, 'field-1': 'option-1' },
          'field-1': [
            { 'field-0': false, 'field-1': null, 'field-2': 0.5 },
            { 'field-0': true, 'field-1': null, 'field-2': -0.5 },
          ],
        },
      },
    },
  ]);
  expect(JSON.stringify(screen.toJSON())).not.toContain(PRIVATE);
  expect([...app.platform.fakes.keyValue.items.values()].join()).not.toContain(PRIVATE);
  expect(app.connection.entries).toEqual([]);
});
test.each([
  {
    name: 'integer fractional',
    type: 'integer' as const,
    bad: '1.5',
    good: '2',
    want: 2,
    extra: {},
  },
  {
    name: 'integer minimum',
    type: 'integer' as const,
    bad: '-1',
    good: '0',
    want: 0,
    extra: { minimum: 0 },
  },
  {
    name: 'number maximum',
    type: 'number' as const,
    bad: '2.1',
    good: '2',
    want: 2,
    extra: { maximum: 2 },
  },
  {
    name: 'number nonfinite',
    type: 'number' as const,
    bad: '1e309',
    good: '1.25',
    want: 1.25,
    extra: {},
  },
  { name: 'required blank', type: 'string' as const, bad: '', good: 'ok', want: 'ok', extra: {} },
  {
    name: 'string minimum',
    type: 'string' as const,
    bad: 'a',
    good: 'ab',
    want: 'ab',
    extra: { minLength: 2 },
  },
  {
    name: 'string maximum',
    type: 'string' as const,
    bad: 'abc',
    good: 'ab',
    want: 'ab',
    extra: { maxLength: 2 },
  },
])(
  'form branches bound $name before sending; corrected exact value submits',
  async ({ type, bad, good, want, extra }) => {
    const { app, run } = await open((r) => [formOffer(r, [inputField('field-0', type, extra)])]);
    await change('field-0', bad);
    await submit();
    await app.settle();
    expect(app.connection.calls('run.request.answer')).toEqual([]);
    expect(wordsOf(screen.getByTestId(id('native-a')))).toContain('Complete the required fields.');
    await change('field-0', good);
    await submit();
    await app.settle();
    expect(app.connection.calls('run.request.answer')).toEqual([
      {
        run_id: run,
        request_key: 'native-a',
        revision: 4,
        answer: { kind: 'choice', choice_key: 'choice-0', fields: { 'field-0': want } },
      },
    ]);
  },
);
test('form branches optional absent object never forces its required descendant', async () => {
  const { app, run } = await open((r) => [
    formOffer(r, [
      inputField('field-0', 'object', {
        required: false,
        fields: [inputField('field-0', 'string')],
      }),
      inputField('field-1', 'array', { required: false, items: inputField('item', 'integer') }),
    ]),
  ]);
  await submit();
  await app.settle();
  expect(app.connection.calls('run.request.answer')).toEqual([
    {
      run_id: run,
      request_key: 'native-a',
      revision: 4,
      answer: { kind: 'choice', choice_key: 'choice-0', fields: {} },
    },
  ]);
});
test('form branches Unicode below native minLength refuses one scalar despite two UTF16 units', async () => {
  const { app } = await open((r) => [
    formOffer(r, [inputField('field-0', 'string', { minLength: 2 })]),
  ]);
  await change('field-0', '🦉');
  await submit();
  await app.settle();
  expect(app.connection.calls('run.request.answer')).toEqual([]);
});
test('form branches Unicode exact native maxLength accepts two scalars without truncation', async () => {
  const { app, run } = await open((r) => [
    formOffer(r, [inputField('field-0', 'string', { maxLength: 2 })]),
  ]);
  await change('field-0', '🦉🦉');
  await submit();
  await app.settle();
  expect(app.connection.calls('run.request.answer')).toEqual([
    {
      run_id: run,
      request_key: 'native-a',
      revision: 4,
      answer: { kind: 'choice', choice_key: 'choice-0', fields: { 'field-0': '🦉🦉' } },
    },
  ]);
});
test('form branches array minItems refuses; remove and re-add does not resurrect secret item', async () => {
  const { app, run } = await open((r) => [
    formOffer(r, [
      inputField('field-0', 'array', {
        minItems: 1,
        maxItems: 2,
        items: inputField('item', 'string', { secret_input: true }),
      }),
    ]),
  ]);
  await submit();
  await app.settle();
  expect(app.connection.calls('run.request.answer')).toEqual([]);
  await fireEvent.press(screen.getByTestId(id('native-a', 'add.field-0')));
  await change('field-0.0', 'keep');
  await fireEvent.press(screen.getByTestId(id('native-a', 'add.field-0')));
  await change('field-0.1', PRIVATE);
  await fireEvent.press(screen.getByTestId(id('native-a', 'remove.field-0')));
  expect(screen.queryByTestId(id('native-a', 'field.field-0.1'))).toBeNull();
  await fireEvent.press(screen.getByTestId(id('native-a', 'add.field-0')));
  expect(screen.getByTestId(id('native-a', 'field.field-0.1')).props.value).toBe('');
  await change('field-0.1', 'new');
  await submit();
  await app.settle();
  expect(app.connection.calls('run.request.answer')).toEqual([
    {
      run_id: run,
      request_key: 'native-a',
      revision: 4,
      answer: { kind: 'choice', choice_key: 'choice-0', fields: { 'field-0': ['keep', 'new'] } },
    },
  ]);
});

// These are public projection vectors, not claims about installed native harnesses.
const familyVectors: {
  family: PendingRequest['family'];
  choice: string;
  choices: NonNullable<PendingRequest['choices']>;
  wantText: string[];
}[] = [
  {
    family: 'command',
    choice: 'choice-2',
    choices: [
      { key: 'choice-0', label: 'Allow once', effect: 'allow_once', scope: { lifetime: 'once' } },
      {
        key: 'choice-1',
        label: 'Allow native session',
        effect: 'allow_session',
        scope: { lifetime: 'session' },
      },
      {
        key: 'choice-2',
        label: 'Allow offered command policy',
        effect: 'policy_amendment',
        scope: { kind: 'execpolicy', argv: ['echo', 'synthetic'] },
      },
      {
        key: 'choice-3',
        label: 'Offered network policy',
        effect: 'policy_amendment',
        scope: { kind: 'network_policy', host: 'synthetic.invalid', action: 'deny' },
      },
      { key: 'choice-4', label: 'Decline', effect: 'deny' },
    ],
    wantText: ['echo synthetic', 'synthetic.invalid', 'Action: deny', 'Lifetime: session'],
  },
  {
    family: 'file',
    choice: 'choice-1',
    choices: [
      { key: 'choice-0', label: 'Allow once', effect: 'allow_once' },
      {
        key: 'choice-1',
        label: 'Allow native session',
        effect: 'allow_session',
        scope: { lifetime: 'session' },
      },
      { key: 'choice-2', label: 'Abort legacy', effect: 'cancel' },
    ],
    wantText: ['Lifetime: session', 'Abort legacy'],
  },
  {
    family: 'tool',
    choice: 'choice-1',
    choices: [
      { key: 'choice-0', label: 'Allow once', effect: 'allow_once' },
      {
        key: 'choice-1',
        label: 'Apply offered tool policy',
        effect: 'policy_amendment',
        scope: {
          kind: 'native_tool_policy',
          updates: [
            {
              type: 'addRules',
              destination: 'session',
              behavior: 'deny',
              rules: [{ tool: 'browser_capture', rule_content: 'synthetic only' }],
            },
          ],
        },
      },
      { key: 'choice-2', label: 'Decline', effect: 'deny' },
    ],
    wantText: ['browser_capture', 'synthetic only', 'deny'],
  },
  {
    family: 'permissions',
    choice: 'choice-1',
    choices: [
      {
        key: 'choice-0',
        label: 'Allow offered turn',
        effect: 'allow_once',
        scope: {
          lifetime: 'turn',
          permissions: {
            entries: [{ kind: 'path', target: '/synthetic/blocked', access: 'deny' }],
            legacy_read: [],
            legacy_write: [],
            network_enabled: false,
            glob_scan_max_depth: 2,
          },
        },
      },
      {
        key: 'choice-1',
        label: 'Allow offered session',
        effect: 'allow_session',
        scope: { lifetime: 'session' },
      },
      { key: 'choice-2', label: 'Decline', effect: 'deny' },
    ],
    wantText: [
      'Network: disabled',
      'Glob scan depth: 2',
      'deny: /synthetic/blocked',
      'Lifetime: turn',
      'Lifetime: session',
    ],
  },
  {
    family: 'form',
    choice: 'choice-0',
    choices: [
      { key: 'choice-0', label: 'Submit form', effect: 'submit' },
      { key: 'choice-1', label: 'Decline', effect: 'deny' },
      { key: 'choice-2', label: 'Cancel', effect: 'cancel' },
    ],
    wantText: ['Submit form', 'Decline', 'Cancel'],
  },
  {
    family: 'questions',
    choice: 'choice-0',
    choices: [{ key: 'choice-0', label: 'Submit answers', effect: 'submit' }],
    wantText: ['Submit answers'],
  },
  {
    family: 'external_form',
    choice: 'choice-0',
    choices: [
      { key: 'choice-0', label: 'Decline', effect: 'deny' },
      { key: 'choice-1', label: 'Cancel', effect: 'cancel' },
    ],
    wantText: ['Decline', 'Cancel'],
  },
  {
    family: 'url',
    choice: 'choice-1',
    choices: [
      { key: 'choice-0', label: 'Decline', effect: 'deny' },
      { key: 'choice-1', label: 'Cancel', effect: 'cancel' },
    ],
    wantText: ['Decline', 'Cancel'],
  },
  {
    family: 'verification',
    choice: 'choice-0',
    choices: [
      { key: 'choice-0', label: 'Decline', effect: 'deny' },
      { key: 'choice-1', label: 'Cancel', effect: 'cancel' },
    ],
    wantText: ['Decline', 'Cancel'],
  },
];
test.each(familyVectors)(
  'family vector $family displays only projected scope and sends exact opaque offer',
  async ({ family, choice, choices, wantText }) => {
    const external = ['external_form', 'url', 'verification'].includes(family);
    const { app, run } = await open((r) => [
      {
        ...offer(r),
        family,
        choices,
        ...(family === 'questions'
          ? { questions: [], input: { kind: 'questions', fields: [] } }
          : family === 'form'
            ? { input: { kind: 'form', fields: [] } }
            : {}),
        ...(external
          ? {
              target: 'https://synthetic.invalid/native-form',
              reason_code: 'projection_unrenderable',
            }
          : {}),
      } as PendingRequest,
    ]);
    for (const text of wantText)
      expect(wordsOf(screen.getByTestId(id('native-a')))).toContain(text);
    expect(screen.queryByTestId('agent.permission.allow')).toBeNull();
    expect(screen.queryByTestId('agent.permission.deny')).toBeNull();
    expect(app.connection.calls('run.request.answer')).toEqual([]);
    await fireEvent.press(screen.getByTestId(id('native-a', `choice.${choice}`)));
    await app.settle();
    const answer = {
      kind: 'choice',
      choice_key: choice,
      ...(['form', 'questions'].includes(family) ? { fields: {} } : {}),
    };
    expect(app.connection.calls('run.request.answer')).toEqual([
      { run_id: run, request_key: 'native-a', revision: 4, answer },
    ]);
    expect(app.connection.calls('run.permission')).toEqual([]);
    expect(app.connection.entries).toEqual([]);
  },
);

test('form branches optional absent array ignores minItems until explicitly populated', async () => {
  const { app, run } = await open((r) => [
    formOffer(r, [
      inputField('field-0', 'array', {
        required: false,
        minItems: 1,
        maxItems: 2,
        items: inputField('item', 'integer'),
      }),
    ]),
  ]);
  await submit();
  await app.settle();
  expect(app.connection.calls('run.request.answer')).toEqual([
    {
      run_id: run,
      request_key: 'native-a',
      revision: 4,
      answer: { kind: 'choice', choice_key: 'choice-0', fields: {} },
    },
  ]);
});
test('form branches required Boolean and null have no default; false and null require explicit picks', async () => {
  const { app, run } = await open((r) => [
    formOffer(r, [inputField('field-0', 'boolean'), inputField('field-1', 'null')]),
  ]);
  await submit();
  await app.settle();
  expect(app.connection.calls('run.request.answer')).toEqual([]);
  await pick('field-0', 'false');
  await submit();
  await app.settle();
  expect(app.connection.calls('run.request.answer')).toEqual([]);
  await pick('field-1', 'null');
  await submit();
  await app.settle();
  expect(app.connection.calls('run.request.answer')).toEqual([
    {
      run_id: run,
      request_key: 'native-a',
      revision: 4,
      answer: {
        kind: 'choice',
        choice_key: 'choice-0',
        fields: { 'field-0': false, 'field-1': null },
      },
    },
  ]);
});
test('form branches populated optional object still checks and includes required descendants', async () => {
  const { app, run } = await open((r) => [
    formOffer(r, [
      inputField('field-0', 'object', {
        required: false,
        fields: [inputField('field-0', 'string'), inputField('field-1', 'integer')],
      }),
    ]),
  ]);
  await change('field-0.field-0', 'set');
  await submit();
  await app.settle();
  expect(app.connection.calls('run.request.answer')).toEqual([]);
  await change('field-0.field-1', '3');
  await submit();
  await app.settle();
  expect(app.connection.calls('run.request.answer')).toEqual([
    {
      run_id: run,
      request_key: 'native-a',
      revision: 4,
      answer: {
        kind: 'choice',
        choice_key: 'choice-0',
        fields: { 'field-0': { 'field-0': 'set', 'field-1': 3 } },
      },
    },
  ]);
});

test.each(['object', 'array'] as const)(
  'optional fidelity explicit empty %s remains distinct from absent',
  async (type) => {
    const field = inputField('field-0', type, {
      required: false,
      ...(type === 'object'
        ? { fields: [] }
        : { items: inputField('item', 'string'), minItems: 0 }),
    });
    const { app, run } = await open((r) => [formOffer(r, [field])]);
    await fireEvent.press(screen.getByTestId(id('native-a', 'include.field-0')));
    await submit();
    await app.settle();
    expect(app.connection.calls('run.request.answer')).toEqual([
      {
        run_id: run,
        request_key: 'native-a',
        revision: 4,
        answer: {
          kind: 'choice',
          choice_key: 'choice-0',
          fields: { 'field-0': type === 'object' ? {} : [] },
        },
      },
    ]);
  },
);
test.each([
  {
    type: 'string' as const,
    option: 'option-1',
    extra: {
      options: [
        { key: 'option-0', label: 'One' },
        { key: 'option-1', label: 'Two' },
      ],
    },
  },
  { type: 'boolean' as const, option: 'false', extra: {} },
  { type: 'null' as const, option: 'null', extra: {} },
])(
  'optional fidelity deselect $type sends absent rather than old value or null',
  async ({ type, option, extra }) => {
    const { app, run } = await open((r) => [
      formOffer(r, [inputField('field-0', type, { required: false, ...extra })]),
    ]);
    await pick('field-0', option);
    expect(
      screen.getByTestId(id('native-a', `option.field-0.${option}`)).props.accessibilityState
        .selected,
    ).toBe(true);
    const staleSubmit = frozenPress(id('native-a', 'choice.choice-0'));
    await pick('field-0', option);
    expect(
      screen.getByTestId(id('native-a', `option.field-0.${option}`)).props.accessibilityState
        .selected,
    ).toBe(false);
    await act(async () => staleSubmit());
    await app.settle();
    expect(app.connection.calls('run.request.answer')).toEqual([]);
    await submit();
    await app.settle();
    expect(app.connection.calls('run.request.answer')).toEqual([
      {
        run_id: run,
        request_key: 'native-a',
        revision: 4,
        answer: { kind: 'choice', choice_key: 'choice-0', fields: {} },
      },
    ]);
  },
);
test('optional fidelity explicit null never becomes an omitted property', async () => {
  const { app, run } = await open((r) => [
    formOffer(r, [inputField('field-0', 'null', { required: false })]),
  ]);
  await pick('field-0', 'null');
  await submit();
  await app.settle();
  expect(app.connection.calls('run.request.answer')).toEqual([
    {
      run_id: run,
      request_key: 'native-a',
      revision: 4,
      answer: { kind: 'choice', choice_key: 'choice-0', fields: { 'field-0': null } },
    },
  ]);
});
test('optional fidelity required enum reselect cannot silently omit required value', async () => {
  const { app, run } = await open((r) => [
    formOffer(r, [
      inputField('field-0', 'string', {
        options: [
          { key: 'option-0', label: 'One' },
          { key: 'option-1', label: 'Two' },
        ],
      }),
    ]),
  ]);
  await pick('field-0', 'option-1');
  await pick('field-0', 'option-1');
  await submit();
  await app.settle();
  expect(app.connection.calls('run.request.answer')).toEqual([
    {
      run_id: run,
      request_key: 'native-a',
      revision: 4,
      answer: { kind: 'choice', choice_key: 'choice-0', fields: { 'field-0': 'option-1' } },
    },
  ]);
});
test.each(['object', 'array'] as const)(
  'optional fidelity omit %s clears descendant secret and expires retained Submit',
  async (type) => {
    const field = inputField('field-0', type, {
      required: false,
      ...(type === 'object'
        ? { fields: [inputField('field-0', 'string', { required: false, secret_input: true })] }
        : { items: inputField('item', 'string', { secret_input: true }), minItems: 0 }),
    });
    const { app, run } = await open((r) => [formOffer(r, [field])]);
    if (type === 'array') await fireEvent.press(screen.getByTestId(id('native-a', 'add.field-0')));
    const path = type === 'object' ? 'field-0.field-0' : 'field-0.0';
    await change(path, PRIVATE);
    const oldSubmit = frozenPress(id('native-a', 'choice.choice-0'));
    await fireEvent.press(screen.getByTestId(id('native-a', 'include.field-0')));
    await act(async () => oldSubmit());
    await app.settle();
    expect(app.connection.calls('run.request.answer')).toEqual([]);
    expect(JSON.stringify(screen.toJSON())).not.toContain(PRIVATE);
    await fireEvent.press(screen.getByTestId(id('native-a', 'include.field-0')));
    if (type === 'object')
      expect(screen.getByTestId(id('native-a', 'field.field-0.field-0')).props.value).toBe('');
    else expect(screen.queryByTestId(id('native-a', 'field.field-0.0'))).toBeNull();
    await submit();
    await app.settle();
    expect(app.connection.calls('run.request.answer')).toEqual([
      {
        run_id: run,
        request_key: 'native-a',
        revision: 4,
        answer: {
          kind: 'choice',
          choice_key: 'choice-0',
          fields: { 'field-0': type === 'object' ? {} : [] },
        },
      },
    ]);
  },
);
test('optional fidelity included empty array still refuses native minItems bound', async () => {
  const { app } = await open((r) => [
    formOffer(r, [
      inputField('field-0', 'array', {
        required: false,
        minItems: 1,
        items: inputField('item', 'integer'),
      }),
    ]),
  ]);
  await fireEvent.press(screen.getByTestId(id('native-a', 'include.field-0')));
  await submit();
  await app.settle();
  expect(app.connection.calls('run.request.answer')).toEqual([]);
});

test('optional fidelity nested Include enters parent while independent optional sibling stays absent', async () => {
  const { app, run } = await open((r) => [
    formOffer(r, [
      inputField('field-0', 'object', {
        required: false,
        fields: [
          inputField('field-0', 'object', { required: false, fields: [] }),
          inputField('field-1', 'array', { required: false, items: inputField('item', 'string') }),
        ],
      }),
      inputField('field-1', 'array', { required: false, items: inputField('item', 'string') }),
    ]),
  ]);
  await fireEvent.press(screen.getByTestId(id('native-a', 'include.field-0.field-0')));
  expect(
    screen.getByTestId(id('native-a', 'include.field-0')).props.accessibilityState.selected,
  ).toBe(true);
  expect(
    screen.getByTestId(id('native-a', 'include.field-0.field-1')).props.accessibilityState.selected,
  ).toBe(false);
  expect(
    screen.getByTestId(id('native-a', 'include.field-1')).props.accessibilityState.selected,
  ).toBe(false);
  await submit();
  await app.settle();
  expect(app.connection.calls('run.request.answer')).toEqual([
    {
      run_id: run,
      request_key: 'native-a',
      revision: 4,
      answer: { kind: 'choice', choice_key: 'choice-0', fields: { 'field-0': { 'field-0': {} } } },
    },
  ]);
});

test('empty string fidelity required minLength0 needs intentional Use empty then sends exact empty string', async () => {
  const { app, run } = await open((r) => [
    formOffer(r, [inputField('field-0', 'string', { minLength: 0 })]),
  ]);
  await submit();
  await app.settle();
  expect(app.connection.calls('run.request.answer')).toEqual([]);
  await fireEvent.press(screen.getByTestId(id('native-a', 'empty.field-0')));
  await submit();
  await app.settle();
  expect(app.connection.calls('run.request.answer')).toEqual([
    {
      run_id: run,
      request_key: 'native-a',
      revision: 4,
      answer: { kind: 'choice', choice_key: 'choice-0', fields: { 'field-0': '' } },
    },
  ]);
});
test('empty string fidelity optional explicit empty is not absent', async () => {
  const { app, run } = await open((r) => [
    formOffer(r, [inputField('field-0', 'string', { required: false, maxLength: 0 })]),
  ]);
  await fireEvent.press(screen.getByTestId(id('native-a', 'empty.field-0')));
  await submit();
  await app.settle();
  expect(app.connection.calls('run.request.answer')).toEqual([
    {
      run_id: run,
      request_key: 'native-a',
      revision: 4,
      answer: { kind: 'choice', choice_key: 'choice-0', fields: { 'field-0': '' } },
    },
  ]);
});
test('empty string fidelity clearing optional text stays absent rather than selecting empty implicitly', async () => {
  const { app, run } = await open((r) => [
    formOffer(r, [inputField('field-0', 'string', { required: false })]),
  ]);
  await change('field-0', 'old');
  await change('field-0', '');
  await submit();
  await app.settle();
  expect(app.connection.calls('run.request.answer')).toEqual([
    {
      run_id: run,
      request_key: 'native-a',
      revision: 4,
      answer: { kind: 'choice', choice_key: 'choice-0', fields: {} },
    },
  ]);
});
test('empty string fidelity minLength1 never offers empty and still requires native bound', async () => {
  const { app } = await open((r) => [
    formOffer(r, [inputField('field-0', 'string', { minLength: 1 })]),
  ]);
  expect(screen.queryByTestId(id('native-a', 'empty.field-0'))).toBeNull();
  await submit();
  await app.settle();
  expect(app.connection.calls('run.request.answer')).toEqual([]);
});
test('empty string fidelity nested optional string enters parent without inventing absent sibling', async () => {
  const { app, run } = await open((r) => [
    formOffer(r, [
      inputField('field-0', 'object', {
        required: false,
        fields: [
          inputField('field-0', 'string', { required: false }),
          inputField('field-1', 'string', { required: false }),
        ],
      }),
    ]),
  ]);
  await fireEvent.press(screen.getByTestId(id('native-a', 'empty.field-0.field-0')));
  await submit();
  await app.settle();
  expect(app.connection.calls('run.request.answer')).toEqual([
    {
      run_id: run,
      request_key: 'native-a',
      revision: 4,
      answer: { kind: 'choice', choice_key: 'choice-0', fields: { 'field-0': { 'field-0': '' } } },
    },
  ]);
});
test('empty string fidelity deselect cleared secret empty invalidates retained Submit and sends absent', async () => {
  const { app, run } = await open((r) => [
    formOffer(r, [inputField('field-0', 'string', { required: false, secret_input: true })]),
  ]);
  await change('field-0', PRIVATE);
  await fireEvent.press(screen.getByTestId(id('native-a', 'empty.field-0')));
  expect(screen.getByTestId(id('native-a', 'field.field-0')).props.value).toBe('');
  const oldSubmit = frozenPress(id('native-a', 'choice.choice-0'));
  await fireEvent.press(screen.getByTestId(id('native-a', 'empty.field-0')));
  await act(async () => oldSubmit());
  await app.settle();
  expect(app.connection.calls('run.request.answer')).toEqual([]);
  await submit();
  await app.settle();
  expect(app.connection.calls('run.request.answer')).toEqual([
    {
      run_id: run,
      request_key: 'native-a',
      revision: 4,
      answer: { kind: 'choice', choice_key: 'choice-0', fields: {} },
    },
  ]);
  expect([...app.platform.fakes.keyValue.items.values()].join()).not.toContain(PRIVATE);
  expect(app.connection.entries).toEqual([]);
});
