// A move to a local model and back reads like an account switch on the phone too: one chat with the earlier runs' messages in order and only the Continuity card
// "Switched this agent to …" between them; the Mac's run-feed.js `inThread` maps the same events.
import { describe, expect, it } from 'vitest';
import { build, rowsOf } from '../src/conversation.ts';
import { earlierInThread, inThread, load } from '../src/store.ts';
import type { DaemonEvent, State } from '../src/types.ts';

const run = (id: string, harness: string, profile: string, from?: string) => ({ id, task_id: 't', harness, profile_id: profile, workspace_id: 'w', status: 'completed', created_ms: 1, title: 'Connection lost', capabilities: {}, process_generation: 0, ...(from ? { relation_source: `handoff from ${from} (offline)` } : {}) });
const state = load({ cursor: 1, daemon: null, tasks: [], workspaces: [], profiles: [], turns: {}, overseer: {}, account_groups: [],
  runs: [run('a', 'codex', 'p-b'), run('l', 'opencode-serve', 'local-ollama', 'a'), run('b', 'codex', 'p-b', 'l'), run('c1', 'codex', 'p-b'), run('c2', 'claude', 'system-claude', 'c1')] } as unknown as State);
const ev = (seq: number, run_id: string, kind: string, payload: unknown): DaemonEvent => ({ seq, ts: seq, task_id: 't', run_id, kind, source: 'daemon', confidence: 'exact', payload }) as unknown as DaemonEvent;
const ENVELOPE = 'You are continuing a task another agent started; the connection was lost.';
const events = [
  ev(1, 'a', 'turn_started', { turn: { n: 1, prompt: 'write net.txt; say done' } }),
  ev(2, 'a', 'output', { role: 'system', continuity: true, text: "Transitioning to **qwen3-coder:30b** (local, Ollama) because you've disconnected." }),
  ev(3, 'l', 'turn_started', { turn: { n: 1, prompt: ENVELOPE } }),
  ev(4, 'a', 'handoff', { predecessor: 'a', successor: 'l', reason: 'offline', one_thread: true }),
  ev(5, 'a', 'status', { status: 'handed_off' }),
  ev(6, 'l', 'handoff', { predecessor: 'a', successor: 'l', reason: 'offline', one_thread: true }),
  ev(7, 'l', 'account_switch', { from: { group: 'Work', account: 'ChatGPT B' }, to: { group: 'Personal', account: 'Local models', harness: 'opencode-serve' }, reason: 'offline', why: 'the connection was lost' }),
  ev(8, 'l', 'output', { role: 'assistant', text: 'done locally' }),
  ev(9, 'l', 'turn_done', { ok: true }),
  ev(10, 'b', 'turn_started', { turn: { n: 1, prompt: ENVELOPE } }),
  ev(11, 'b', 'handoff', { predecessor: 'l', successor: 'b', reason: 'back_online', one_thread: true }),
  ev(12, 'b', 'output', { role: 'system', continuity: true, text: 'Continued from "Connection lost" now that a cloud account is available again.' }),
  ev(13, 'b', 'account_switch', { from: { group: 'Personal', account: 'Local models' }, to: { group: 'Work', account: 'ChatGPT B', harness: 'codex', label: 'Codex' }, reason: 'back', why: 'a cloud account was available again' }),
  ev(14, 'b', 'output', { role: 'assistant', text: 'done on Codex' }),
  ev(15, 'b', 'turn_done', { ok: true }),
];

describe('a move to a local model and back', () => {
  it('is one thread: a cloud move is not', () => {
    expect(earlierInThread(state, 'b').map((r) => r.id)).toEqual(['a', 'l']);
    expect(earlierInThread(state, 'c2')).toEqual([]);
  });
  it('shows one chat with only the switch cards between the runs', () => {
    const earlier = new Set(earlierInThread(state, 'b').map((r) => r.id));
    const shown = events.flatMap((e) => inThread(state, 'b', earlier, e) ?? []);
    expect(shown.map((e) => e.seq)).toEqual([1, 3, 7, 8, 9, 10, 13, 14, 15]);
    expect(shown.every((e) => e.run_id === 'b')).toBe(true);
    const rows = rowsOf(build({ rootId: 'b' }, shown));
    const words = rows.map((r) => ('text' in r ? String(r.text) : '')).filter(Boolean);
    expect(words.join('\n')).not.toMatch(/continues the work of another|Continued from|Transitioning to|What the agent was told|Switched this agent back/i);
    expect(words.filter((w) => /^Switched this agent to /.test(w))).toEqual(['Switched this agent to Personal · Local models', 'Switched this agent to Work · ChatGPT B']);
    expect(rows.filter((r) => r.kind === 'user').length).toBe(1);
    const at = (t: string) => words.findIndex((w) => w.includes(t));
    expect([at('write net.txt'), at('Local models'), at('done locally'), at('Work · ChatGPT B'), at('done on Codex')]).toEqual([...[at('write net.txt'), at('Local models'), at('done locally'), at('Work · ChatGPT B'), at('done on Codex')]].sort((x, y) => x - y));
  });
});
