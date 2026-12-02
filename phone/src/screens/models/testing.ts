/**
 * The daemon's own answers to `auto.models.list`, for tests: `protocol/vectors/models.json`,
 * which the daemon writes from the pinned Codex's real `model/list` and from Claude Code's
 * documented aliases, and which its tests and the app's both read. Tests only; the app never
 * loads this file.
 */
import fs from 'node:fs';
import path from 'node:path';

import type { Result } from '@/protocol';
import type { FakeConnection } from '@/testing';

type Answer = Result<'auto.models.list'>;

/** `codex`: an account that reported the pinned list. `codex-not-read`: one the Mac never asked. `claude`: Claude Code. */
export type ModelVector = 'codex' | 'codex-not-read' | 'claude';

const REPO = path.resolve(__dirname, '../../../..');

/** What the daemon answers for an account of that kind. */
export function modelVector(name: ModelVector): Answer {
  const shared = JSON.parse(fs.readFileSync(path.join(REPO, 'protocol/vectors/models.json'), 'utf8')) as { vectors: { name: string; result: Answer }[] };
  const found = shared.vectors.find((vector) => vector.name === name);
  if (!found) throw new Error(`protocol/vectors/models.json has no vector "${name}"`);
  return found.result;
}

/** The pinned Codex's own `model/list`, as recorded (fixtures/codex-models): what the `codex` vector was made from. */
export function pinnedCodexList(): { model: string; displayName: string; isDefault: boolean; efforts: string[] }[] {
  const recorded = JSON.parse(fs.readFileSync(path.join(REPO, 'fixtures/codex-models/model-list-0.165.0-alpha.1.2.json'), 'utf8')) as {
    data: { model: string; displayName: string; hidden: boolean; isDefault: boolean; supportedReasoningEfforts: { reasoningEffort: string }[] }[];
  };
  return recorded.data.filter((model) => !model.hidden).map((model) => ({ model: model.model, displayName: model.displayName, isDefault: model.isDefault, efforts: model.supportedReasoningEfforts.map((effort) => effort.reasoningEffort) }));
}

/**
 * The Mac answers `auto.models.list` as the daemon does: by the tool each account signs in.
 * `codex` says whether its Codex accounts have reported their list.
 */
export function answerModels(connection: FakeConnection, harnessOf: (account: string) => string | undefined, codex: 'codex' | 'codex-not-read' = 'codex'): void {
  connection.answers['auto.models.list'] = (params: { profile_id: string }) => {
    const harness = harnessOf(params.profile_id);
    return { ...modelVector(harness === 'claude' ? 'claude' : harness === 'codex' ? codex : 'codex-not-read'), profile_id: params.profile_id };
  };
}
