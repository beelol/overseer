// An account's own model list, as the Mac's composer shows it.
//
// The daemon holds it (`auto.models.list`): a Codex account's is what its `model/list` last
// reported, each model with its own efforts; a Claude Code account's is its documented aliases.
// The phone keeps no list of its own. `listOf` reads the daemon's answer the way the Mac reads
// the same catalog (extension/src/model-discovery.js `normalize`), and `effortsFor` chooses the
// efforts the way the Mac's options menu does (extension/media/prompt-tools.js `efforts`).

import type { Methods } from '../../protocol/protocol.generated.ts';

/** What the daemon answers to `auto.models.list`. */
export type Answer = Methods['auto.models.list']['result'];

/** One model an account offers. A `type`, not an interface: the phone stores the last list it was given. */
export type ModelChoice = {
  /** What `task.create` and `run.follow_up` take as `model`. */
  readonly id: string;
  /** The tool's own name for it ("GPT-6.1-Sol"), else the id. */
  readonly label: string;
  /** The model the account runs when none is chosen. */
  readonly isDefault: boolean;
  /** The reasoning efforts this model takes, as its list reports them. */
  readonly efforts: readonly string[];
};

export type AccountModels = {
  /** The account's models, its default first. Empty when the Mac holds no list for it. */
  readonly models: readonly ModelChoice[];
  /** The efforts the account's tool takes whatever the model; empty where each model has its own. */
  readonly efforts: readonly string[];
};

/** An account the Mac holds no list for: nothing to choose but the default and a typed name. */
export const NO_MODELS: AccountModels = Object.freeze({ models: Object.freeze([]), efforts: Object.freeze([]) });

/** The daemon's answer as the menus read it: each model once, the account's default first. */
export function listOf(answer: Answer | null | undefined): AccountModels {
  const seen = new Set<string>();
  const models: ModelChoice[] = [];
  for (const model of answer?.catalog?.models ?? []) {
    if (!model.model || seen.has(model.model)) continue;
    seen.add(model.model);
    models.push({ id: model.model, label: model.displayName || model.model, isDefault: model.is_default === true, efforts: model.efforts });
  }
  // The default first; the others keep the order the account's tool gave them.
  const ordered = [...models.filter(model => model.isDefault), ...models.filter(model => !model.isDefault)];
  if (ordered.length === 0 && (answer?.efforts.length ?? 0) === 0) return NO_MODELS;
  return { models: ordered, efforts: answer?.efforts ?? [] };
}

/**
 * The efforts offered: the chosen model's own; with none chosen, the account's default model's;
 * for a model the list does not hold (a typed name), the levels the tool takes whatever the model.
 */
export function effortsFor(list: AccountModels, chosen: string): readonly string[] {
  const model = list.models.find(m => m.id === chosen) ?? (chosen ? undefined : list.models.find(m => m.isDefault));
  return model && model.efforts.length > 0 ? model.efforts : list.efforts;
}

/** How a chosen model is named: the tool's name for it, else the id as it was typed. */
export function labelOf(list: AccountModels, id: string): string {
  return list.models.find(model => model.id === id)?.label ?? id;
}

/** The quiet second line of a model's row, as the Mac's menu hints it: its id where the name differs, and "recommended". */
export function detailOf(model: ModelChoice, recommended: string): string {
  return [model.label !== model.id ? model.id : '', model.isDefault ? recommended : ''].filter(Boolean).join(' · ');
}

/** True when two lists offer the same thing, so a screen is not drawn again for an equal answer. */
export function sameList(a: AccountModels | undefined, b: AccountModels): boolean {
  return a !== undefined && JSON.stringify(a) === JSON.stringify(b);
}
