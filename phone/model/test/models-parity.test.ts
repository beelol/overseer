// An account's own model list: the phone reads the daemon's answer the way the Mac reads the same
// catalog, and keeps no list of its own. The answers are the daemon's own
// (protocol/vectors/models.json, written by the daemon's test from the pinned Codex's recorded
// `model/list` and from Claude Code's documented aliases); the Mac's side is the extension's
// real code.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { models } from '../src/index.ts';
import { repoRoot } from './helpers/fixtures.ts';
import { constant, repoModule } from './helpers/source.ts';

type Vector = { name: string; from: string | null; params: { profile_id: string }; result: models.Answer };
const read = <T>(file: string): T => JSON.parse(fs.readFileSync(path.join(repoRoot, file), 'utf8')) as T;
const shared = read<{ method: string; vectors: Vector[] }>('protocol/vectors/models.json');
const answer = (name: string): models.Answer => {
  const found = shared.vectors.find(v => v.name === name);
  if (!found) throw new Error(`protocol/vectors/models.json has no vector "${name}"`);
  return found.result;
};

/** The pinned Codex's own `model/list`, as recorded: what the `codex` vector was made from. */
const pinned = read<{ data: { model: string; displayName: string; hidden: boolean; isDefault: boolean; supportedReasoningEfforts: { reasoningEffort: string }[] }[] }>(
  shared.vectors.find(v => v.name === 'codex')?.from ?? '',
).data.filter(m => !m.hidden).map(m => ({ id: m.model, label: m.displayName, isDefault: m.isDefault, efforts: m.supportedReasoningEfforts.map(e => e.reasoningEffort) }));

describe("an account's own model list", () => {
  const codex = models.listOf(answer('codex'));
  const claude = models.listOf(answer('claude'));

  it("is the Mac's reading of the same catalog", () => {
    type MacModel = { id: string; label: string; isDefault: boolean; efforts?: string[] };
    const { normalize } = repoModule<{ normalize(raw: unknown): MacModel[] }>('extension/src/model-discovery.js');
    for (const name of ['codex', 'claude']) {
      const mac = normalize(answer(name).catalog?.models);
      const phone = models.listOf(answer(name)).models;
      expect(mac.length, name).toBeGreaterThan(0);
      expect(phone.map(m => ({ id: m.id, label: m.label, isDefault: m.isDefault })), name).toEqual(mac.map(m => ({ id: m.id, label: m.label, isDefault: m.isDefault })));
      // The Mac's reader carries each model's efforts from pull request #781 on; where it does, they are the phone's.
      mac.forEach((m, at) => { if (m.efforts) expect(phone[at]?.efforts, `${name} ${m.id}`).toEqual(m.efforts); });
    }
  });

  it('Codex: every model the account lists, by its own name, the default first', () => {
    const order = [...pinned.filter(m => m.isDefault), ...pinned.filter(m => !m.isDefault)];
    expect(order.length).toBeGreaterThan(1);
    expect(codex.models).toEqual(order);
    expect(codex.models.filter(m => m.isDefault)).toHaveLength(1);
    expect(codex.efforts).toEqual([]);
    const first = codex.models[0]!;
    expect(first.label).not.toBe(first.id);
    expect(models.labelOf(codex, first.id)).toBe(first.label);
    expect(models.detailOf(first, 'recommended')).toBe(`${first.id} · recommended`);
    expect(models.labelOf(codex, 'typed-by-hand')).toBe('typed-by-hand');
  });

  it("the efforts are the chosen model's own, else the default model's", () => {
    for (const m of pinned) expect(models.effortsFor(codex, m.id), m.id).toEqual(m.efforts);
    expect(models.effortsFor(codex, '')).toEqual(pinned.find(m => m.isDefault)?.efforts);
    // Not every model takes every effort: the list decides, model by model.
    expect(new Set(pinned.map(m => m.efforts.join())).size).toBeGreaterThan(1);
    // A model typed by hand that the list does not hold: Codex says nothing of its efforts.
    expect(models.effortsFor(codex, 'typed-by-hand')).toEqual([]);
  });

  it('Claude Code: its documented aliases, and the levels the Mac offers for it whatever the model', () => {
    const documented = Object.keys(read<{ claude: { aliases: Record<string, unknown> } }>('daemon/route-models.json').claude.aliases);
    expect(claude.models.map(m => m.id).sort()).toEqual(documented.sort());
    expect(claude.models.every(m => m.label === m.id && !m.isDefault && models.detailOf(m, 'recommended') === '')).toBe(true);
    // The Mac's composer keeps these levels for Claude Code (extension/media/prompt-tools.js OPTIONS).
    const mac = constant('extension/media/prompt-tools.js', 'OPTIONS') as { claude: { efforts: string[] } };
    expect(mac.claude.efforts.length).toBeGreaterThan(0);
    expect(claude.efforts).toEqual(mac.claude.efforts);
    for (const chosen of ['', ...claude.models.map(m => m.id), 'typed-by-hand']) expect(models.effortsFor(claude, chosen), chosen).toEqual(mac.claude.efforts);
  });

  it('an account whose list the Mac never read offers nothing of its own', () => {
    expect(models.listOf(answer('codex-not-read'))).toBe(models.NO_MODELS);
    expect(models.listOf(null)).toBe(models.NO_MODELS);
    expect(models.effortsFor(models.NO_MODELS, '')).toEqual([]);
    expect(models.sameList(codex, models.listOf(answer('codex')))).toBe(true);
    expect(models.sameList(codex, claude) || models.sameList(undefined, codex)).toBe(false);
  });
});
