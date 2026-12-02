// Actual conversation.js in the repository's real webview script order; synthetic DOM events.
// These are renderer/post-message boundaries. A packaged fixture must separately prove native bytes.
import { afterEach, describe, expect, it } from 'vitest';
import { page } from './helpers/vscode.ts';
import type { PendingRequest } from '../../protocol/protocol.generated.ts';

const windows: ReturnType<typeof page>['window'][] = [];
afterEach(() => { for (const window of windows.splice(0)) window.close(); });
function request(patch: Partial<PendingRequest> = {}): PendingRequest {
  return { key: 'opaque-a', revision: 4, run_id: 'a', process_run_id: 'a', lifecycle: 'pending', family: 'command',
    default_to_no: true, suppress_always: true, bool_compatible: false, reason_code: 'ready', target: 'https://synthetic.example/path',
    capability: { name: 'browser.navigate', kind: 'mcp', server: 'synthetic-browser' }, agent: { run_id: 'a', harness: 'codex-app' },
    choices: [{ key: 'choice-0', label: 'Allow once', effect: 'allow_once' }, { key: 'choice-1', label: 'Deny', effect: 'deny' }], ...patch } as PendingRequest;
}
function view(requests: PendingRequest[]) {
  const p = page(); windows.push(p.window); const root = p.document.createElement('div'); p.document.body.append(root);
  const posts: unknown[] = []; const persisted: unknown[] = [];
  Object.defineProperty(p.window, 'localStorage', { configurable: true, value: { setItem: (...args: unknown[]) => persisted.push(args), getItem: () => null, removeItem() {} } });
  (p.window as unknown as { acquireVsCodeApi: () => { setState(value: unknown): void } }).acquireVsCodeApi = () => ({ setState: value => persisted.push(value) });
  const Constructor = (p.window as unknown as { OverseerConversation: new(root: HTMLElement, opts: { post(message: unknown): void }) => { setRun(message: unknown): void; add(event: unknown): void } }).OverseerConversation;
  const conversation = new Constructor(root, { post: message => posts.push(JSON.parse(JSON.stringify(message))) });
  const update = (items: PendingRequest[]) => conversation.setRun({ run: { id: 'a', status: 'waiting_for_user', pending_requests: items, attention: { kind: 'native_request', typed_native: true, request_id: items[0]?.key, revision: items[0]?.revision } }, children: [] });
  update(requests);
  const card = (key = 'opaque-a') => { const value = root.querySelector<HTMLElement>(`[data-native-request="${key}"]`); expect(value, 'actual typed card is rendered').not.toBeNull(); return value!; };
  const choice = (key = 'choice-1', owner = 'opaque-a') => { const value = card(owner).querySelector<HTMLButtonElement>(`button[data-native-choice="${key}"]`); expect(value, 'offered choice has an actual button').not.toBeNull(); return value!; };
  return { ...p, root, posts, persisted, conversation, update, card, choice };
}
function field(v: ReturnType<typeof view>, key = 'field-0') { const value = v.card().querySelector<HTMLInputElement>(`[data-native-field="${key}"]`); expect(value).not.toBeNull(); return value!; }
function fill(v: ReturnType<typeof view>, input: HTMLInputElement, value: string) { input.value = value; input.dispatchEvent(new v.window.Event('input', { bubbles: true })); }
describe('actual VS Code typed native controls', () => {
  it('two native requests render independently and clicked B emits only B exact revision', () => {
    const v = view([request(), request({ key: 'opaque-b', revision: 9 })]); expect(v.root.querySelectorAll('[data-native-request]')).toHaveLength(2);
    v.choice('choice-1', 'opaque-b').click(); expect(v.posts).toEqual([{ type: 'nativeAnswer', request_key: 'opaque-b', revision: 9, answer: { kind: 'choice', choice_key: 'choice-1' } }]);
  });
  it('renders exact tool/server/target and permission denies as inert text', () => {
    const v = view([request({ target: '<img src=x onerror=synthetic()>', requested_scope: { entries: [{ kind: 'path', target: '/synthetic/blocked', access: 'deny' }], legacy_read: ['/synthetic/read'], legacy_write: ['/synthetic/write'], network_enabled: false } })]);
    const text = v.card().textContent!; for (const label of ['browser.navigate', 'synthetic-browser', '<img src=x onerror=synthetic()>', '/synthetic/blocked', '/synthetic/read', '/synthetic/write']) expect(text).toContain(label);
    expect(text).toMatch(/deny/i); expect(v.card().querySelector('img')).toBeNull(); expect(v.posts).toEqual([]);
  });
  it('Enter/digit on a default-to-no card never selects positive or submits implicitly', () => {
    const v = view([request()]); v.choice('choice-1').focus();
    for (const key of ['Enter', '1']) v.card().dispatchEvent(new v.window.KeyboardEvent('keydown', { key, bubbles: true }));
    expect(v.posts).toEqual([]); expect(v.document.activeElement).not.toBe(v.choice('choice-0'));
  });
  it('older detached click handler cannot act after the same item advances revision', () => {
    const v = view([request()]); const old = v.choice(); v.update([request({ revision: 5 })]); old.click(); expect(v.posts).toEqual([]);
    v.choice().click(); expect(v.posts).toEqual([{ type: 'nativeAnswer', request_key: 'opaque-a', revision: 5, answer: { kind: 'choice', choice_key: 'choice-1' } }]);
  });
  it('native veto and unsupported external reason never invent a positive control or automatic URL open', () => {
    const v = view([request({ family: 'url', reason_code: 'external_authorization_required', choices: [{ key: 'choice-0', label: 'Cancel', effect: 'cancel' }] })]);
    expect(v.card().textContent).toMatch(/external|authorization/i); expect(v.card().querySelectorAll('button[data-native-choice]')).toHaveLength(1);
    expect(v.card().querySelector('a')).toBeNull(); v.choice('choice-0').click(); expect(v.posts).toEqual([{ type: 'nativeAnswer', request_key: 'opaque-a', revision: 4, answer: { kind: 'choice', choice_key: 'choice-0' } }]);
  });
  it('structured question multiselect and Other map opaque options without echoing answers into status', () => {
    const input = { kind: 'questions' as const, fields: [{ key: 'field-0', label: 'Pick synthetic options', type: 'string' as const, required: true, secret_input: false, multiple: true, allow_other: true, options: [{ key: 'option-0', label: 'First' }, { key: 'option-1', label: 'Second' }] }] };
    const v = view([request({ family: 'questions', questions: [], input, choices: [{ key: 'choice-0', label: 'Submit', effect: 'submit' }] })]);
    const option = v.card().querySelector<HTMLInputElement>('[data-native-option="option-1"]'); expect(option).not.toBeNull(); option!.click(); v.choice('choice-0').click();
    expect(v.posts).toEqual([{ type: 'nativeAnswer', request_key: 'opaque-a', revision: 4, answer: { kind: 'choice', choice_key: 'choice-0', fields: { 'field-0': { options: ['option-1'] } } } }]);
    const other = view([request({ family: 'questions', questions: [], input, choices: [{ key: 'choice-0', label: 'Submit', effect: 'submit' }] })]);
    const custom = other.card().querySelector<HTMLInputElement>('[data-native-other="field-0"]'); expect(custom).not.toBeNull(); fill(other, custom!, 'synthetic other'); other.choice('choice-0').click();
    expect(other.posts).toEqual([{ type: 'nativeAnswer', request_key: 'opaque-a', revision: 4, answer: { kind: 'choice', choice_key: 'choice-0', fields: { 'field-0': { other: 'synthetic other' } } } }]);
  });
  it('secret form starts empty and sends ephemeral fields only once, clearing on uncertain settlement', () => {
    const item = request({ family: 'form', input: { kind: 'form', fields: [{ key: 'field-0', label: 'Synthetic private entry', type: 'string', required: true, secret_input: true, maxLength: 50 }] }, choices: [{ key: 'choice-0', label: 'Submit', effect: 'submit' }, { key: 'choice-1', label: 'Cancel', effect: 'cancel' }] });
    const v = view([item]); const input = field(v); expect(input.type).toBe('password'); expect(input.value).toBe('');
    fill(v, input, 'SYNTHETIC_PRIVATE_FIELD'); v.choice('choice-0').click(); v.choice('choice-0').click(); expect(v.posts).toEqual([{ type: 'nativeAnswer', request_key: 'opaque-a', revision: 4, answer: { kind: 'choice', choice_key: 'choice-0', fields: { 'field-0': 'SYNTHETIC_PRIVATE_FIELD' } } }]);
    v.update([{ ...item, lifecycle: 'uncertain' }]); expect(input.value).toBe(''); expect(v.card().textContent).toMatch(/uncertain/i); expect(v.root.outerHTML).not.toContain('SYNTHETIC_PRIVATE_FIELD');
    expect(v.persisted).toEqual([]);
  });
  it('terminal event while editing clears the real input and invalidates its old action closure', () => {
    const item = request({ family: 'form', input: { kind: 'form', fields: [{ key: 'field-0', label: 'Synthetic value', type: 'string', required: true, secret_input: false }] }, choices: [{ key: 'choice-0', label: 'Submit', effect: 'submit' }] });
    const v = view([item]); const input = field(v); fill(v, input, 'SYNTHETIC_DRAFT'); const old = v.choice('choice-0');
    v.conversation.add({ seq: 31, run_id: 'a', kind: 'pending_request_changed', payload: { ...item, lifecycle: 'cancelled', revision: 5 } });
    old.click(); expect(v.posts).toEqual([]); expect(input.value).toBe(''); expect(v.card().textContent).toMatch(/cancelled/i); expect(v.root.outerHTML).not.toContain('SYNTHETIC_DRAFT');
  });
  it('ordinary legacy permission remains on its original boolean route', () => {
    const v = view([]); v.conversation.setRun({ run: { id: 'a', status: 'waiting_for_user', attention: { kind: 'permission', request_id: 'legacy-7' } }, children: [] });
    v.conversation.add({ seq: 1, run_id: 'a', kind: 'permission', payload: { request_id: 'legacy-7', tool: 'Write', input: { file_path: '/synthetic/file' } } });
    const deny = v.root.querySelector<HTMLButtonElement>('[data-permission="deny"]'); expect(deny).not.toBeNull(); deny!.click(); expect(v.posts).toEqual([{ type: 'permission', request_id: 'legacy-7', allow: false }]);
  });
});
