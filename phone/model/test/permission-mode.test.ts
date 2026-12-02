// The phone's permission select (AC-328): Overseer's three modes in the Mac's words, the daemon's
// one mode as the state and its events carry it, and a task's mode in its conversation header.
import { describe, expect, it } from 'vitest';
import { apply, load, snapshot } from '../src/store.ts';
import { modeLabel, PERMISSION_MODES, runHeader, runMode, taskMode } from '../src/agents.ts';
import type { DaemonEvent, Run, State } from '../src/types.ts';

const run = (id: string, harness: string, permission_mode: unknown) =>
  ({ id, task_id: 't1', harness, status: 'running', title: id, permission_mode, capabilities: {} }) as unknown as Run;
const state = (runs: Run[]) =>
  ({ cursor: 1, daemon: null, tasks: [{ id: 't1', repo_root: '/r', prompt: 'p' }], runs, workspaces: [], profiles: [], turns: {}, overseer: {} }) as unknown as State;

describe('the permission modes', () => {
  it("are the Mac's three, loosest first, in its words", () => {
    expect(PERMISSION_MODES.map(m => [m.mode, m.label])).toEqual([['auto', 'Auto'], ['acceptEdits', 'Accept edits'], ['manual', 'Ask first']]);
    expect(PERMISSION_MODES.map(m => m.hint)).toEqual(['Works without asking', 'Edits without asking, asks before commands', 'Asks before edits and commands']);
    expect(modeLabel('plan')).toBe('Plan only');
    expect(modeLabel('acceptEdits')).toBe('Accept edits');
  });

  it("are the daemon's one mode: loaded with the state, changed by its event, kept in the cache", () => {
    // An older daemon that does not say: Auto, the default.
    expect(load(state([])).taskMode).toBe('auto');
    const loaded = load({ ...state([]), task_mode: 'acceptEdits' } as State);
    expect(loaded.taskMode).toBe('acceptEdits');
    // Changed on the Mac or the phone: every select follows the event.
    const changed = apply(loaded, { seq: 2, ts: 2, kind: 'task_mode', payload: { mode: 'manual', label: 'Ask first' } } as unknown as DaemonEvent);
    expect(changed.taskMode).toBe('manual');
    // An event the state already holds changes nothing.
    expect(apply(changed, { seq: 2, ts: 2, kind: 'task_mode', payload: { mode: 'auto' } } as unknown as DaemonEvent).taskMode).toBe('manual');
    // The cache holds it, so the next launch opens on it until the Mac's state replaces it.
    expect(load(snapshot(changed) as unknown as State).taskMode).toBe('manual');
    expect(['auto', 'acceptEdits', 'manual', 'bypassPermissions', '', undefined].map(taskMode)).toEqual(['auto', 'acceptEdits', 'manual', 'auto', 'auto', 'auto']);
  });

  it("show in a task's header as the daemon reports it", () => {
    const phone = load(state([run('r1', 'claude', { mode: 'acceptEdits', label: 'Accept edits' }), run('r2', 'codex', { mode: 'manual' }), run('r3', 'generic', null)]));
    expect(runHeader(phone, 'r1')?.mode).toBe('Accept edits');
    // A label the daemon left out is the phone's own words.
    expect(runHeader(phone, 'r2')?.mode).toBe('Ask first');
    // A program has no mode.
    expect(runHeader(phone, 'r3')?.mode).toBeNull();
    expect(runMode(undefined)).toBeNull();
  });
});
