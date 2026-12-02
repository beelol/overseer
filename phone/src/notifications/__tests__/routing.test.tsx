import type { PushResponse } from '@/platform';
import type { State } from '@/protocol';
import { createTestApp, EMPTY_STATE } from '@/testing';
import { router } from '@/testing/router';

import { aboutOverseer, overseerRunOf } from '../handle';
import { Notifications } from '../Notifications';

jest.mock('expo-router', () => require('@/testing/router').mockRouter());

/** Overseer's own conversation runs as `ov-1`, as the daemon's state names it. */
const STATE = { ...EMPTY_STATE, overseer: { session: 'os-1', run_id: 'ov-1', open_proposals: 0, conflicts_needing_decision: 0 } } as unknown as State;

const tapped = (runId: string, kind = 'question'): PushResponse => ({
  notification: { id: `n-${runId}`, title: null, body: null, categoryId: 'OVERSEER_AGENT', data: { overseer: { v: 1, kind, run_id: runId } } },
  actionId: null,
});

beforeEach(() => router.reset());

describe('a tapped notification opens what it is about', () => {
  test("Overseer's own conversation opens Overseer, the first screen; an agent opens that agent", async () => {
    const app = await createTestApp({ state: STATE });
    await app.render(<Notifications />);
    await app.settle();

    app.platform.fakes.push.respond(tapped('ov-1'));
    await app.settle();
    expect(router.replaced).toEqual(['/']);
    expect(router.pushed).toEqual([]);

    app.platform.fakes.push.respond(tapped('r-1', 'permission'));
    await app.settle();
    expect(router.pushed).toEqual(['/agent/r-1']);
  });

  test('the one that opened the app is followed too', async () => {
    const app = await createTestApp({ state: STATE });
    app.platform.fakes.push.launchWith(tapped('ov-1', 'finished'));
    await app.render(<Notifications />);
    await app.settle();
    expect(router.replaced).toEqual(['/']);
  });
});

test("which runs are Overseer's own", () => {
  expect(overseerRunOf({ run_id: 'ov-1' })).toBe('ov-1');
  expect(overseerRunOf(null)).toBeNull();
  expect(overseerRunOf({ run_id: '' })).toBeNull();
  expect(aboutOverseer('ov-1', 'ov-1')).toBe(true);
  expect(aboutOverseer('overseer', null)).toBe(true);
  expect(aboutOverseer('r-1', 'ov-1')).toBe(false);
});
