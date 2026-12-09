// The words: every sentence copied from the extension is still in the file it was copied from,
// and the small functions that shape text give what the extension's give.
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ago, agoInWords, basename, compact, COPIED, duration, firstLine, grouped, NOTICE, PHONE_ONLY, REQUEST_WAITING, requestAsks, settledWords, shortPath, statusText, TEXT, wantsWords } from '../src/text.ts';
import { repoRoot } from './helpers/fixtures.ts';
import { constant, functionSource, repoModule } from './helpers/source.ts';
import { page } from './helpers/vscode.ts';

describe('the words are the extension\'s', () => {
  it('every copied sentence is in the file it was copied from', () => {
    const files = new Map<string, string>();
    const missing: string[] = [];
    for (const { text, from } of COPIED) {
      if (!files.has(from)) files.set(from, fs.readFileSync(path.join(repoRoot, from), 'utf8'));
      if (!(files.get(from) as string).includes(text)) missing.push(`${JSON.stringify(text)} is not in ${from}`);
    }
    console.log(`Words: ${COPIED.length} sentences copied from ${files.size} files of the extension and the daemon, ${missing.length} no longer there`);
    expect(missing).toEqual([]);
    expect(COPIED.length).toBeGreaterThan(150);
  });

  it('names a status as the chat and the side bar name it', () => {
    const p = page();
    const ui = (p.window as unknown as { OverseerUI: { statusText(s: unknown): string; HARNESS: Record<string, string> } }).OverseerUI;
    for (const status of ['queued', 'starting', 'running', 'waiting_for_user', 'completed', 'failed', 'interrupted', 'disconnected', 'unknown', 'waiting_for_connection', 'waiting_for_memory', 'handed_off', 'a_new_status', '', undefined, null]) expect(statusText(status), String(status)).toBe(ui.statusText(status));
    expect(TEXT.harness).toEqual(ui.HARNESS);
    expect(TEXT.listStatus).toEqual(constant('extension/src/views.js', 'STATUS_TEXT'));
    // Continuity's states (Gate L), which the chat and the side bar take from continuity-text.js.
    const states = repoModule<{ STATES: Record<string, { text: string; icon: string; active: boolean }> }>('extension/media/continuity-text.js').STATES;
    expect(Object.fromEntries(Object.entries(TEXT.continuityStates).map(([k, v]) => [k, { ...v }]))).toEqual(Object.fromEntries(Object.entries(states).map(([k, v]) => [k, { text: v.text, icon: v.icon, active: v.active }])));
    expect(TEXT.badge).toEqual(Object.fromEntries(Object.entries(constant('extension/src/views.js', 'STATUS_BADGE')).map(([k, v]) => [k, (v as string[])[0]])));
    // The conversation's tables (conversation-text.js, which conversation.js draws with).
    const conversation = repoModule<{ ERROR_TITLES: Record<string, string>; FROM_PHONE: Record<string, string> }>('extension/media/conversation-text.js');
    expect(TEXT.conversation.errorTitle).toEqual(conversation.ERROR_TITLES);
    expect(TEXT.conversation.fromPhone).toEqual(conversation.FROM_PHONE);
  });
  it('draws a run\'s end as the Notice the one model makes of it', () => {
    // notice-model.js and notice-card.js, loaded as the chat's page loads them (SHARED_JS).
    const w = page().window as unknown as { OverseerNoticeModel: { fromEvent(ev: unknown, ctx?: unknown): { kind: string } | undefined }; OverseerNoticeCard: { ICON: Record<string, string> } };
    for (const status of ['interrupted', 'failed', 'disconnected', 'unknown']) {
      const theirs = w.OverseerNoticeModel.fromEvent({ kind: 'status', run_id: 'r-1', seq: 1, payload: { status } }, { title: 'This agent' });
      expect(NOTICE.ofStatus(status), status).toBe(theirs?.kind ?? null);
    }
    for (const [kind, icon] of Object.entries(NOTICE.icon)) expect(icon, kind).toBe(w.OverseerNoticeCard.ICON[kind]);
  });
});

describe('an agent\'s request reads as it does on the Mac', () => {
  type Model = { requestAsks(p: unknown, past?: boolean): string; settledWords(p: unknown): string; fromAttention(run: unknown): { title: string } | undefined };
  const theirs = repoModule<Model>('extension/media/notice-model.js');
  const families = ['tool', 'command', 'file', 'permissions', 'questions', 'form', 'external_form', 'verification', 'url', 'unsupported'];
  const capabilities = [undefined, { name: 'Write' }, { name: 'mcp__linear__get_issue', server: 'linear' }];

  it('what it asks, now and once answered', () => {
    for (const family of families) for (const capability of capabilities) for (const preview of [undefined, { kind: 'plan' }, { kind: 'command' }]) {
      const p = { family, capability, preview, external_step: family === 'url' ? { site: 'example.test' } : undefined };
      expect(requestAsks(p), JSON.stringify(p)).toBe(theirs.requestAsks(p));
      expect(requestAsks(p, true), JSON.stringify(p)).toBe(theirs.requestAsks(p, true));
    }
  });

  it('what was decided and by whom, in one line', () => {
    const lifecycles = ['pending', 'claimed', 'uncertain', 'unsupported', 'answered_awaiting_native', 'native_resolved', 'cancelled', 'process_ended', 'process_unknown'];
    const decisions = [undefined, ...['allow_once', 'allow_session', 'policy_amendment', 'deny', 'cancel', 'submit'].map(effect => ({ effect })), { effect: 'policy_amendment', label: 'Always allow npm test' }, { effect: 'policy_amendment', label: 'Native rule' }];
    const actors = [undefined, ...['local_owner', 'device', 'confirmed_voice', 'confirmed_overseer'].map(origin => ({ origin }))];
    for (const lifecycle of lifecycles) for (const decided of decisions) for (const actor of actors) for (const preview of [undefined, { kind: 'plan' }]) {
      const p = { family: 'tool', lifecycle, decided, actor, preview };
      expect(settledWords(p), JSON.stringify(p)).toBe(theirs.settledWords(p));
    }
    expect(settledWords({ lifecycle: 'native_resolved', decided: { effect: 'allow_once' }, actor: { origin: 'device' } })).toBe('You allowed this once from the phone');
    expect(Object.keys(REQUEST_WAITING).sort()).toEqual(['claimed', 'pending', 'uncertain', 'unsupported']);
  });

  it('Needs you says what a typed request wants', () => {
    const attentions = [{ tool: 'Write' }, { tool: '' }, { tool: 'Native tool request', typed_native: true, native_tool: 'Write' }, { tool: 'Native command request', typed_native: true },
      { tool: 'Native file request', typed_native: true }, { tool: 'Native tool request', typed_native: true, native_tool: 'mcp__linear__get_issue' }, { tool: 'Native tool request' }];
    for (const a of attentions) {
      const run = { id: 'r-1', status: 'waiting_for_user', created_ms: 1, attention: { kind: 'permission', request_id: 'q', ...a } };
      expect(wantsWords(a), JSON.stringify(a)).toBe(theirs.fromAttention(run)?.title);
    }
    expect(wantsWords({ tool: 'Native tool request', typed_native: true, native_tool: 'Write' })).toBe('Wants to use Write');
  });
});

describe('the small functions give what the extension\'s give', () => {
  const NOW = 1_790_000_000_000;
  beforeAll(() => { vi.useFakeTimers({ now: NOW, toFake: ['Date'] }); });
  afterAll(() => { vi.useRealTimers(); });

  it('how long ago, as the side bar says it and as a sentence says it', () => {
    const theirs = new Function(`${functionSource('extension/src/views.js', 'ago')}; return ago;`)() as (ms: number) => string;
    const words = repoModule<{ ago(ms: number, now: number): string }>('extension/src/phone-text.js').ago;
    for (const s of [0, 1, 44, 45, 59, 60, 61, 119, 120, 3599, 3600, 3601, 7200, 86399, 86400, 86401, 3 * 86400, 6 * 86400 + 86399, 400 * 86400]) {
      expect(ago(NOW - s * 1000, NOW), `${s} s`).toBe(theirs(NOW - s * 1000));
      // The sentence form names a date after a week; the phone keeps counting days.
      if (s < 7 * 86400) expect(agoInWords(NOW - s * 1000, NOW), `${s} s`).toBe(words(NOW - s * 1000, NOW));
    }
    expect(ago(NOW + 5000, NOW)).toBe(theirs(NOW + 5000));
    for (const nothing of [0, null, undefined]) { expect(ago(nothing, NOW)).toBe(''); expect(agoInWords(nothing, NOW)).toBe(''); }
    expect([ago(NOW - 120_000, NOW), agoInWords(NOW - 120_000, NOW), agoInWords(NOW - 30 * 86400_000, NOW)]).toEqual(['2m', '2m ago', '30d ago']);
  });

  it('durations, numbers, paths and first lines', () => {
    const p = page('/Users/fixture');
    const ui = (p.window as unknown as { OverseerUI: { duration(n: unknown): string; compact(n: unknown): string; basename(s: unknown): string; firstLine(s: unknown, max?: number): string; shortPath(s: unknown, keep?: number): string } }).OverseerUI;
    for (const ms of [0, 1, 499, 500, 999, 59_499, 59_500, 60_000, 61_000, 3_599_000, 3_600_000, 3_661_000, 90_000_000]) expect(duration(ms), `${ms} ms`).toBe(ui.duration(ms));
    expect(duration(null)).toBe(ui.duration(null));
    expect(duration(undefined)).toBe(ui.duration(undefined));
    for (const n of [0, 1, 999, 1000, 1001, 1049, 1050, 9999, 10_000, 19_627, 999_499, 999_500, 1_000_000, 2_500_000, 12_345_678]) expect(compact(n), String(n)).toBe(ui.compact(n));
    for (const n of [0, 7, 999, 1000, 18_423, 1_234_567, 9_321, 100_000]) expect(grouped(n), String(n)).toBe(n.toLocaleString('en-US'));
    for (const s of ['/a/b/c.txt', 'c.txt', '/a/b/', '', 'a//b', '/', undefined, null, 'C:\\x\\y']) expect(basename(s), String(s)).toBe(ui.basename(s));
    for (const s of ['one line', '\n\n  \nsecond is first\nthird', '', undefined, 'x'.repeat(200), '   padded   ']) {
      expect(firstLine(s), String(s)).toBe(ui.firstLine(s));
      expect(firstLine(s, 20), String(s)).toBe(ui.firstLine(s, 20));
    }
    for (const s of ['/Users/fixture/projects/shop/src/auth/session.ts', '/Users/fixture/a.txt', '/Users/fixture/a/b', '/Users/fixture/a/b/c', '/opt/x/y/z/w.txt', '/opt/x', 'relative/path/to/file.ts', '', undefined, '/Users/fixtures/not/home/x.ts']) {
      expect(shortPath(s, '/Users/fixture'), String(s)).toBe(ui.shortPath(s));
      expect(shortPath(s, '/Users/fixture', 1), String(s)).toBe(ui.shortPath(s, 1));
    }
  });

  it('has words of its own where VS Code has none, short and plain', () => {
    const own = [PHONE_ONLY.filter.all, PHONE_ONLY.filter.active, PHONE_ONLY.filter.needs, PHONE_ONLY.sending, PHONE_ONLY.notSent, PHONE_ONLY.noMatches, PHONE_ONLY.noActive, PHONE_ONLY.nothingNeedsYou, PHONE_ONLY.noArchived, PHONE_ONLY.newFile, PHONE_ONLY.deletedFile, PHONE_ONLY.conflicted, PHONE_ONLY.notShown('a binary file'), PHONE_ONLY.renamedFrom('a.ts'), PHONE_ONLY.answeredBy('the Mac')];
    for (const words of own) { expect(words.length).toBeGreaterThan(0); expect(words.length).toBeLessThan(40); }
    expect(PHONE_ONLY.filter.needs).toBe('Needs you');
  });
});
