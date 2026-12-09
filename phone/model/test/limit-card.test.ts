// The usage-limit card on the phone (B5), as on the Mac: once the daemon has
// read the limit, the card carries its two controls: a retry (when it resets, or now) and one
// "Continue on <next account>" with the task's allowed set for its sheet. Its actions go once the
// agent moves on; a limit the task moved past by itself (Continuity on) leaves no card, only the
// line that says where it went.
import { describe, expect, it } from 'vitest';
import { build, appendAll, rowsOf, type ErrorRow, type NoteRow } from '../src/conversation.ts';
import type { DaemonEvent } from '../src/types.ts';

let seq = 0;
const ev = (kind: string, payload: unknown, run = 'agent-1'): DaemonEvent => ({ seq: ++seq, ts: 1000 + seq, task_id: 't', run_id: run, kind, source: 'daemon', confidence: 'exact', payload } as unknown as DaemonEvent);
const choices = {
  grouped: true, why: null,
  next: { profile: 'w-codex', harness: 'codex', group: 'Work', account: 'ChatGPT Work' },
  groups: [{ id: 'work', name: 'Work', enabled: true }],
  accounts: [
    { id: 'w-claude', name: 'Claude Work', provider: 'anthropic', harness: 'claude', group_id: 'work', enabled: true, installed: true, signed_in: false, current: true },
    { id: 'w-codex', name: 'ChatGPT Work', provider: 'openai', harness: 'codex', group_id: 'work', enabled: true, installed: true, signed_in: true, next: true },
    { id: 'w-off', name: 'ChatGPT Spare', provider: 'openai', harness: 'codex', group_id: 'work', enabled: false, installed: true, signed_in: false },
  ],
};
const limited = (resets?: number): DaemonEvent[] => [
  ev('turn_started', { turn: { n: 1, prompt: 'write the API' } }),
  ev('error', { class: 'rate_limit', message: "You've hit your limit · resets 5pm", semantic_authority: true }),
  ev('turn_done', { ok: false, summary: 'limit' }),
  ev('trouble', { kind: 'limit', reason: 'x', offers: [], choices, resets_at_ms: resets ?? null }),
];
const card = (rows: ReturnType<typeof rowsOf>): ErrorRow | undefined => rows.find((r): r is ErrorRow => r.kind === 'error');

describe('the limit card', () => {
  it('carries the retry and one Continue on the next account, with the allowed set', () => {
    const c = build({ rootId: 'agent-1' }, limited(5_000_000_000_000));
    const row = card(rowsOf(c));
    expect(row?.limit?.next).toEqual({ profile: 'w-codex', harness: 'codex', label: 'Work · ChatGPT Work' });
    expect(row?.limit?.resetsAt).toBe(5_000_000_000_000);
    expect(row?.limit?.accounts.map(a => [a.name, a.enabled, a.current, a.next])).toEqual([['Claude Work', true, true, false], ['ChatGPT Work', true, false, true], ['ChatGPT Spare', false, false, false]]);
    expect(row?.limit?.run).toBe('agent-1');
  });
  it('says why when nothing in the set is on', () => {
    seq = 100;
    const c = build({ rootId: 'agent-1' }, [ev('turn_started', { turn: { n: 1, prompt: 'x' } }), ev('error', { class: 'quota', message: 'limit', semantic_authority: true }),
      ev('trouble', { kind: 'limit', reason: 'x', offers: [], choices: { ...choices, next: null, why: 'No other account can take this agent right now.' } })]);
    expect(card(rowsOf(c))?.limit?.next).toBeNull();
    expect(card(rowsOf(c))?.limit?.why).toBe('No other account can take this agent right now.');
  });
  it('loses its actions once the agent moves on', () => {
    seq = 200;
    const c = build({ rootId: 'agent-1' }, [...limited(), ev('turn_started', { turn: { n: 2, prompt: 'again' } })]);
    expect(card(rowsOf(c))?.limit).toBeNull();
  });
  it('goes when the task moved past the limit by itself, and the line says where', () => {
    seq = 300;
    const before = build({ rootId: 'agent-1' }, limited());
    const moved = appendAll(before, [ev('account_switch', { from: { group: 'Work', account: 'Claude Work' }, to: { group: 'Work', account: 'ChatGPT Work' }, reason: 'limit', why: 'its account reached its usage limit', line: '' })]).conversation;
    expect(card(rowsOf(moved))).toBeUndefined();
    const line = rowsOf(moved).find((r): r is NoteRow => r.kind === 'note' && r.icon === 'arrow-swap');
    // Continuity's card, as on the Mac: "Switched this agent to" the account's
    // logo and name; from which account and why in its tooltip.
    expect(line?.text).toBe('Switched this agent to Work · ChatGPT Work');
    expect(line?.switchTo).toEqual({ account: 'Work · ChatGPT Work', harness: '' });
    expect((line as { tooltip?: string } | undefined)?.tooltip).toBe('Switched this agent to Work · ChatGPT Work (was Work · Claude Work): its account reached its usage limit');
  });
  it('stays when the owner picked the account on it', () => {
    seq = 400;
    const before = build({ rootId: 'agent-1' }, limited());
    const moved = appendAll(before, [ev('account_switch', { from: { group: 'Work', account: 'Claude Work' }, to: { group: 'Work', account: 'ChatGPT Work' }, reason: 'owner', why: 'you moved it', line: '' })]).conversation;
    expect(card(rowsOf(moved))).toBeDefined();
    expect(card(rowsOf(moved))?.limit).toBeNull();
  });
  it('names the agent the switch went to, for its logo', () => {
    seq = 500;
    const moved = build({ rootId: 'agent-1' }, [ev('turn_started', { turn: { n: 1, prompt: 'x' } }), ev('turn_done', { ok: true }),
      ev('account_switch', { from: { group: 'Work', account: 'Claude Work', harness: 'claude' }, to: { group: 'Work', account: 'ChatGPT Work', harness: 'codex' }, reason: 'account_group_off', off: 'Claude Work', line: '' })]);
    const line = rowsOf(moved).find((r): r is NoteRow => r.kind === 'note' && r.icon === 'arrow-swap');
    expect(line?.switchTo).toEqual({ account: 'Work · ChatGPT Work', harness: 'codex' });
    expect(line?.tooltip).toBe('Switched this agent to Work · ChatGPT Work (was Work · Claude Work): Claude Work was turned off');
  });
});

// No account takes the agent by itself: ONE card that says so and when the limit resets, with
// its choices, the wait first (and chosen once Overseer set the retry).
describe('the one limit card with no account to go on to by itself', () => {
  const none = {
    grouped: false, next: null, why: 'No other account can take this agent right now.',
    groups: [{ id: 'personal', name: 'Personal', enabled: true }, { id: 'work', name: 'Work', enabled: true }, { id: 'old', name: 'Old', enabled: false }],
    accounts: [
      { id: 'p-codex', name: 'ChatGPT Home', words: 'Personal · ChatGPT Home', provider: 'openai', harness: 'codex', group_id: 'personal', enabled: true, installed: true, signed_in: false, current: true },
      { id: 'w-codex', name: 'ChatGPT Work', provider: 'openai', harness: 'codex', group_id: 'work', enabled: true, installed: true, signed_in: true },
      { id: 'w-claude', name: 'Claude Work', provider: 'anthropic', harness: 'claude', group_id: 'work', enabled: true, installed: true, signed_in: false },
      { id: 'o-codex', name: 'ChatGPT Old', provider: 'openai', harness: 'codex', group_id: 'old', enabled: true, installed: true, signed_in: true },
    ],
  };
  const failed = (extra: DaemonEvent[] = []): DaemonEvent[] => [
    ev('turn_started', { turn: { n: 1, prompt: 'write the API' } }),
    ev('error', { class: 'rate_limit', message: "You've hit your session limit · resets 5pm", semantic_authority: true }),
    ev('turn_done', { ok: false, summary: 'limit' }),
    ev('trouble', { kind: 'limit', reason: 'x', offers: [], choices: none, resets_at_ms: 5_000_000_000_000 }),
    ...extra,
  ];
  it('is one card for a failed Claude Code turn, with every account and group and no per-agent set', () => {
    seq = 600;
    const rows = rowsOf(build({ rootId: 'agent-1' }, failed()));
    expect(rows.filter((r) => r.kind === 'error')).toHaveLength(1);
    const row = card(rows);
    expect(row?.title).toBe('Usage limit reached');
    expect(row?.message).toBe('Personal · ChatGPT Home reached its usage limit.');
    const n = row?.limit?.noneFree;
    expect(n?.free).toBe(1);
    expect(n?.current).toBe('Personal · ChatGPT Home');
    expect(n?.accounts.map((a) => a.id)).toEqual(['p-codex', 'w-codex', 'w-claude', 'o-codex']);
    expect(n?.groups).toEqual([{ id: 'personal', name: 'Personal', enabled: true }, { id: 'work', name: 'Work', enabled: true }, { id: 'old', name: 'Old', enabled: false }]);
    expect(n && 'more' in n).toBe(false);
    expect(n?.accounts.every((a) => !('outside' in a))).toBe(true);
    expect(n?.grouped).toBe(true);
    expect(row?.limit?.retryAt).toBeNull();
    expect(row?.limit?.next).toBeNull();
    expect(row?.limit?.accounts.map((a) => a.id)).toEqual(['p-codex', 'w-codex', 'w-claude', 'o-codex']);
  });
  it('says once that no other account can take the agent when none is signed in', () => {
    seq = 650;
    const signedOut = { ...none, accounts: none.accounts.map((a) => ({ ...a, signed_in: false })) };
    const rows = rowsOf(build({ rootId: 'agent-1' }, [...failed().slice(0, 3), ev('trouble', { kind: 'limit', reason: 'x', offers: [], choices: signedOut })]));
    expect(card(rows)?.limit?.noneFree?.free).toBe(0);
    expect(card(rows)?.message).toBe('Personal · ChatGPT Home reached its usage limit, and no other account can take this agent right now.');
  });
  it('has the wait chosen once Overseer set the retry at the reset, and loses its actions once it went', () => {
    seq = 700;
    const set = build({ rootId: 'agent-1' }, failed([ev('limit_retry', { state: 'scheduled', at_ms: 5_000_000_000_000 })]));
    expect(card(rowsOf(set))?.limit?.retryAt).toBe(5_000_000_000_000);
    const cancelled = appendAll(set, [ev('limit_retry', { state: 'cancelled' })]).conversation;
    expect(card(rowsOf(cancelled))?.limit?.retryAt).toBeNull();
    const sent = appendAll(set, [ev('limit_retry', { state: 'sent' })]).conversation;
    expect(card(rowsOf(sent))?.limit).toBeNull();
  });
  it('is the same one card for a Codex turn Continuity holds, from the wait\'s own events', () => {
    seq = 800;
    const limit = { choices: none, resets_at_ms: 5_000_000_000_000, retry_at_ms: 5_000_000_000_000 };
    const rows = rowsOf(build({ rootId: 'agent-1' }, [
      ev('turn_started', { turn: { n: 1, prompt: 'write the API' } }),
      ev('error', { class: 'quota', message: "You've hit your usage limit.", semantic_authority: false }),
      ev('status', { status: 'waiting_for_connection', kind: 'quota', provider: 'openai', reason: 'usage limit', message_kept: true, limit }),
      ev('retry', { attempt: 1, sending: false, next_in_ms: 1000, kind: 'quota', provider: 'openai', reason: 'usage limit', offers: [], limit }),
    ]));
    expect(rows.filter((r) => r.kind === 'error')).toHaveLength(1);
    const row = card(rows);
    expect(row?.title).toBe('Usage limit reached');
    expect(row?.limit?.noneFree?.free).toBe(1);
    expect(row?.limit?.retryAt).toBe(5_000_000_000_000);
    expect(rows.some((r) => r.kind === 'note' && /allowance|waiting/i.test(r.text))).toBe(false);
  });
});
