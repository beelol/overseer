// Account groups on the phone (AC-318, AC-320, AC-322, AC-326): the groups and the owner's settings
// come with the daemon's state and stay current from its `account_groups` events, whichever surface
// made the change; an account's group is the one listing it, else Personal; a task's account
// carries its group as a prefix once there is more than Personal, and says where it started.
import { describe, expect, it } from 'vitest';
import { apply, EMPTY, groupOf, load, task as storeTask } from '../src/store.ts';
const store_task = (s: ReturnType<typeof load>) => (storeTask(s, 't1') as unknown as { account_switch: unknown }).account_switch;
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
  it('carry the settings, from the state and from an event', () => {
    const phone = load({ ...state, account_group_settings: { new_tasks: 'all_on', new_tasks_asked: true } } as unknown as State);
    expect(phone.accountGroupSettings).toEqual({ newTasks: 'all_on', newTasksAsked: true });
    expect(EMPTY.accountGroupSettings.newTasks).toBe('start_group');
    const event = { seq: 6, ts: 10, task_id: null, run_id: null, kind: 'account_groups', source: 'user', confidence: 'exact', payload: { action: 'new_tasks', detail: {}, groups, new_tasks: 'start_group' } } as unknown as DaemonEvent;
    expect(apply(phone, event).accountGroupSettings).toEqual({ newTasks: 'start_group', newTasksAsked: true });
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
  it("follow a task's allowed set, changed on the Mac or the phone", () => {
    const task = { id: 't1', created_ms: 1, title: 'x', prompt: 'x', repo_root: '/r', workspace_id: 'w1', account_switch: { groups: ['g-work'], accounts: null } } as unknown as Task;
    const phone = load({ ...state, tasks: [task] } as unknown as State);
    const ev = (seq: number, payload: unknown) => ({ seq, ts: 10, task_id: 't1', run_id: null, kind: 'account_switch_policy', source: 'phone:Test', confidence: 'exact', payload }) as unknown as DaemonEvent;
    const ticked = apply(phone, ev(4, { groups: ['g-work', 'personal'], accounts: null }));
    expect(store_task(ticked)).toEqual({ groups: ['g-work', 'personal'], accounts: null });
    // There is no per-task "Overseer may switch accounts": an old event's flag changes nothing.
    expect(store_task(apply(ticked, ev(5, { may_switch: true })))).toEqual({ groups: ['g-work', 'personal'], accounts: null });
  });
});
