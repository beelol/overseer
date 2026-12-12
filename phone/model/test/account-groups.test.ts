// Account groups on the phone (AC-318, AC-320): the groups and their switches
// come with the daemon's state and stay current from its `account_groups` events, whichever surface
// made the change; an account's group is the one listing it, else Personal; a task's account
// carries its group as a prefix once there is more than Personal, and says where it started.
import { describe, expect, it } from 'vitest';
import { apply, EMPTY, groupOf, load } from '../src/store.ts';
import { runHeader, startedOn, withGroup } from '../src/agents.ts';
import type { DaemonEvent, State, Task } from '../src/types.ts';

const groups = [
  { id: 'personal', name: 'Personal', enabled: true, accounts: ['system-codex'], deletable: false, overseer_use: true },
  { id: 'g-work', name: 'Work', enabled: true, accounts: ['p-a'], deletable: false, overseer_use: true },
];
const state = { cursor: 3, daemon: null, tasks: [], runs: [], workspaces: [], profiles: [], turns: {}, overseer: {}, account_groups: groups } as unknown as State;

describe('account groups', () => {
  it('load with the state', () => {
    const phone = load(state);
    expect(phone.accountGroups.map(g => g.name)).toEqual(['Personal', 'Work']);
    expect(EMPTY.accountGroups).toEqual([]);
    expect(load({ ...state, account_groups: undefined } as unknown as State).accountGroups).toEqual([]);
  });
  it("follow a switch made on the Mac or on the phone", () => {
    const off = groups.map(g => (g.id === 'g-work' ? { ...g, enabled: false } : g));
    const event = { seq: 4, ts: 10, task_id: null, run_id: null, kind: 'account_groups', source: 'phone:Test', confidence: 'exact', payload: { action: 'off', detail: { id: 'g-work', enabled: false }, groups: off } } as unknown as DaemonEvent;
    const phone = apply(load(state), event);
    expect(phone.accountGroups.find(g => g.id === 'g-work')?.enabled).toBe(false);
    const broken = { ...event, seq: 5, payload: { action: 'off' } } as unknown as DaemonEvent;
    expect(apply(phone, broken).accountGroups).toBe(phone.accountGroups);
  });
  it('place an account in the group listing it, else Personal', () => {
    const phone = load(state);
    expect(groupOf(phone, 'p-a')?.name).toBe('Work');
    expect(groupOf(phone, 'system-claude')?.name).toBe('Personal');
    expect(groupOf(phone, null)).toBeUndefined();
  });
  it('keep no setting for new tasks and no per-task set', () => {
    const phone = load(state);
    expect('accountGroupSettings' in phone).toBe(false);
    expect('accountGroupSettings' in EMPTY).toBe(false);
  });
  it('prefix the account with its group only once there is more than Personal', () => {
    const task = { id: 't', account: { group: 'Work', label: 'Work · ChatGPT A' }, started_on: { label: 'Work · ChatGPT A' } } as unknown as Task;
    expect(withGroup(load(state), task, 'ChatGPT A')).toBe('Work · ChatGPT A');
    expect(withGroup(load({ ...state, account_groups: [groups[0]] } as unknown as State), task, 'ChatGPT A')).toBe('ChatGPT A');
    expect(startedOn(task)).toBe('Started on Work · ChatGPT A');
    expect(startedOn(undefined)).toBe('');
  });
  it("show it in an agent's header, with where it started in the tooltip", () => {
    const withRun = { ...state, tasks: [{ id: 't', title: 'Draft', prompt: 'p', repo_root: '/r', workspace_id: 'w', created_ms: 1, account: { group: 'Work', label: 'Work · ChatGPT A' }, started_on: { label: 'Work · ChatGPT B' } }],
      runs: [{ id: 'r', task_id: 't', harness: 'codex', profile_id: 'p-a', workspace_id: 'w', status: 'completed', created_ms: 1, title: 'Draft', capabilities: {} }],
      profiles: [{ id: 'p-a', name: 'ChatGPT A', harness: 'codex', is_system: false, created_ms: 1 }] } as unknown as State;
    const head = runHeader(load(withRun), 'r');
    expect(head?.accountShort).toBe('Work · ChatGPT A');
    expect(head?.accountTooltip).toContain('Started on Work · ChatGPT B');
  });
});
