import { models, record, type Run } from '@/model';
import type { IconName } from '@/ui';

export interface ModeChoice {
  readonly value: string;
  readonly label: string;
  readonly icon: IconName;
}

/** What a message to an agent may choose, besides its words. Empty lists are not offered. */
export interface TurnChoices {
  /** The account's own models; `null` where the agent takes no model with a message. Empty while the Mac holds no list. */
  readonly models: readonly models.ModelChoice[] | null;
  /** The account's own list, for the efforts of the model chosen; `null` where the agent takes no effort. */
  readonly efforts: models.AccountModels | null;
  readonly modes: readonly ModeChoice[];
  readonly images: boolean;
}

interface HarnessChoices {
  /** True where the Mac's chat offers a model with each message. */
  readonly model: boolean;
  readonly modes: readonly ModeChoice[];
}

// Copied from the Mac's composer (extension/media/prompt-tools.js, OPTIONS): which harness takes
// a model with each message, and its permission modes. The models and the efforts themselves
// are the account's own list, read from the daemon (`../models`): none is kept here.
const BY_HARNESS: Readonly<Record<string, HarnessChoices>> = {
  claude: {
    model: true,
    modes: [
      { value: 'manual', label: 'Ask first', icon: 'shield' },
      { value: 'acceptEdits', label: 'Accept edits', icon: 'edit' },
      { value: 'plan', label: 'Plan only', icon: 'checklist' },
      { value: 'auto', label: 'Auto', icon: 'rocket' },
    ],
  },
  codex: {
    model: true,
    modes: [
      { value: 'workspace-write', label: 'Can edit', icon: 'edit' },
      { value: 'read-only', label: 'Read only', icon: 'eye' },
    ],
  },
  opencode: { model: false, modes: [] },
};

const NONE: TurnChoices = Object.freeze({ models: null, efforts: null, modes: [], images: false });

/** True when the daemon reports the ability as supported ("supported (--model, per turn)"). */
export function supports(run: Pick<Run, 'capabilities'> | undefined, ability: string): boolean {
  return String(record(run?.capabilities)[ability] ?? '').startsWith('supported');
}

/**
 * What the composer offers for this agent: a choice is there when the daemon reports the
 * ability as supported for the run. The models and the efforts are those of `list`, its
 * account's own; a model with each message is offered where the Mac's chat offers one.
 */
export function choicesFor(run: Pick<Run, 'harness' | 'capabilities'> | undefined, list: models.AccountModels = models.NO_MODELS): TurnChoices {
  if (!run) return NONE;
  const known = Object.hasOwn(BY_HARNESS, run.harness) ? BY_HARNESS[run.harness] : undefined;
  return {
    models: known?.model && supports(run, 'model') ? list.models : null,
    efforts: supports(run, 'effort') ? list : null,
    modes: known && supports(run, 'permission_mode') ? known.modes : [],
    images: supports(run, 'images'),
  };
}
