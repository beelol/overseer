import { record } from '@/model';

/**
 * What can be chosen for an agent besides its account: model, effort, permission mode.
 *
 * Whether an agent has an option is what the daemon reports for its harness (`capabilities`,
 * each "supported …", "unsupported …" or "not applicable"). Which models and which efforts is
 * the chosen account's own list, read from the daemon (`../models`): none is kept here. The
 * permission modes are read from the capability's own text where it names them, in the Mac's
 * order (extension/media/prompt-tools.js OPTIONS).
 */
export interface HarnessOptions {
  /** True when the agent takes a model. Another model than the account lists can be typed. */
  readonly model: boolean;
  /** True when the agent takes a reasoning effort. */
  readonly effort: boolean;
  /** `null` when the agent has no permission mode to choose. */
  readonly modes: readonly string[] | null;
}

/** The Mac's order of the permission modes it names. */
const MODES: Readonly<Record<string, readonly string[]>> = {
  claude: ['manual', 'acceptEdits', 'plan', 'auto'],
  codex: ['workspace-write', 'read-only'],
};

/** True for a capability the daemon reports as supported. */
export function offers(capability: unknown): boolean {
  return typeof capability === 'string' && capability.startsWith('supported');
}

/**
 * The names a capability lists after a colon inside its parentheses:
 * "supported (--permission-mode: acceptEdits, plan, auto, manual)" names four,
 * "supported (sandbox: read-only or workspace-write)" two, "supported (at start)" none.
 */
export function namedIn(capability: unknown): readonly string[] {
  if (typeof capability !== 'string') return [];
  const inside = /\(([^)]*)\)/.exec(capability)?.[1] ?? '';
  const colon = inside.lastIndexOf(':');
  if (colon < 0) return [];
  return inside
    .slice(colon + 1)
    .split(/,|\bor\b/)
    .map((name) => name.trim())
    .filter((name) => /^[A-Za-z][A-Za-z0-9_-]*$/.test(name));
}

/** The options of a harness, from what the daemon reports of it. */
export function optionsOf(harness: string, capabilities: unknown): HarnessOptions {
  const reported = record(capabilities);
  const known = MODES[harness] ?? [];
  const named = namedIn(reported['permission_mode']);
  // The Mac's order first, then what the daemon names and the Mac does not know yet.
  const modes = named.length > 0 ? [...known.filter((mode) => named.includes(mode)), ...named.filter((mode) => !known.includes(mode))] : known;
  return {
    model: offers(reported['model']),
    effort: offers(reported['effort']),
    modes: offers(reported['permission_mode']) && modes.length > 0 ? modes : null,
  };
}
