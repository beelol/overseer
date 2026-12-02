/**
 * What the Mac says about accounts, read without assuming its shape, and what a row says.
 * Pure functions: the screen holds the answers, the daemon's state holds the accounts.
 */
import { agents, number, record, type AccountGroup, type Profile } from '@/model';

import { ACCOUNTS, PROVIDER_NAME } from './words';

const str = (value: unknown): string | null =>
  typeof value === 'string' && value.length > 0 ? value : null;

/** An account: a profile of the daemon's state, under its provider. */
export interface Account {
  readonly id: string;
  readonly name: string;
  readonly harness: string;
  readonly provider: string;
  /** True for the desktop app's own login, which Overseer never changes. */
  readonly followsApp: boolean;
  /** The account's email, its local part shortened ("sam…@work.example", AC-235), once known. */
  readonly email: string | null;
  /** The plan as the Mac names it ("Max"), once known. */
  readonly plan: string | null;
}

export interface ProviderGroup {
  readonly id: string;
  readonly name: string;
  /** The logo's name for `Logo`, or the provider's id when it has none. */
  readonly logo: string;
  readonly accounts: readonly Account[];
}

/** `account.list`: which provider each account belongs to, and the providers in the Mac's order. */
export interface Listed {
  readonly providerOf: ReadonlyMap<string, string>;
  readonly providers: readonly { readonly id: string; readonly label: string; readonly available: boolean }[];
}

/** `profile.status`: the sign-in state. Nothing of the identity is kept but the plan. */
export interface Status {
  readonly installed: boolean;
  readonly signedIn: boolean;
  readonly plan: string | null;
  /** The account is set up with an API key, which Overseer does not use. */
  readonly apiKey: boolean;
}

export interface UsageWindow {
  readonly label: string;
  /** From 0 to 1. */
  readonly used: number;
  readonly resetsAt: number | null;
}

/** `account.usage`: only what the provider reports. Nothing is estimated. */
export interface Usage {
  readonly reported: boolean;
  readonly plan: string | null;
  readonly limited: boolean;
  readonly windows: readonly UsageWindow[];
}

// The provider of a harness, until the Mac has answered `account.list` (daemon/src/accounts.rs).
const PROVIDER_OF: Readonly<Record<string, string>> = {
  codex: 'openai',
  'codex-app': 'openai',
  claude: 'anthropic',
  opencode: 'local',
};
const ORDER: readonly string[] = ['openai', 'anthropic', 'local'];

// The harnesses whose provider gives a code to sign in with (daemon/src/device_login.rs).
const WITH_CODE: ReadonlySet<string> = new Set(['codex']);

/** True when the account is signed in with a code from the phone. Any other is signed in on the Mac. */
export function hasCode(account: Account): boolean {
  return !account.followsApp && WITH_CODE.has(account.harness);
}

export function readList(answer: unknown): Listed {
  const given = record(answer);
  const providerOf = new Map<string, string>();
  for (const item of Array.isArray(given['accounts']) ? given['accounts'] : []) {
    const account = record(item);
    const id = str(account['id']);
    const provider = str(account['provider']);
    if (id && provider) providerOf.set(id, provider);
  }
  const providers: { id: string; label: string; available: boolean }[] = [];
  for (const item of Array.isArray(given['providers']) ? given['providers'] : []) {
    const provider = record(item);
    const id = str(provider['id']);
    if (id) providers.push({ id, label: str(provider['label']) ?? id, available: provider['available'] !== false });
  }
  return { providerOf, providers };
}

export function readStatus(answer: unknown): Status {
  const given = record(answer);
  const method = str(given['method'])?.toLowerCase() ?? '';
  const apiKey = method.includes('api');
  return {
    installed: given['installed'] !== false,
    signedIn: given['logged_in'] === true && !apiKey,
    plan: str(record(given['identity'])['plan']),
    apiKey,
  };
}

export function readUsage(answer: unknown): Usage {
  const given = record(answer);
  const windows: UsageWindow[] = [];
  for (const item of Array.isArray(given['windows']) ? given['windows'] : []) {
    const window = record(item);
    const label = str(window['label']);
    const used = number(window['used']);
    if (label && used !== undefined)
      windows.push({
        label,
        used: Math.min(1, Math.max(0, used)),
        resetsAt: number(window['resets_at_ms']) ?? null,
      });
  }
  return {
    reported: given['reported'] === true,
    plan: str(given['plan']),
    limited: given['limited'] === true,
    windows,
  };
}

/** The accounts by provider: the Mac's order of providers, and only providers that have an account. */
export function byProvider(
  profiles: readonly Profile[],
  listed: Listed | null,
): readonly ProviderGroup[] {
  const groups = new Map<string, Account[]>();
  for (const profile of profiles) {
    const provider =
      listed?.providerOf.get(profile.id) ?? PROVIDER_OF[profile.harness] ?? profile.harness;
    const held = groups.get(provider) ?? [];
    held.push({
      id: profile.id,
      name: agents.accountName(profile),
      harness: profile.harness,
      provider,
      followsApp: profile.is_system,
      email: profile.account?.email ?? null,
      plan: profile.account?.plan ?? null,
    });
    groups.set(provider, held);
  }
  const known = listed?.providers.map((provider) => provider.id) ?? ORDER;
  const order = [
    ...known.filter((id) => groups.has(id)),
    ...[...groups.keys()].filter((id) => !known.includes(id)),
  ];
  return order.map((id) => ({
    id,
    name:
      PROVIDER_NAME[id] ?? listed?.providers.find((provider) => provider.id === id)?.label ?? id,
    logo: agents.logoForProvider(id) ?? id,
    accounts: groups.get(id) ?? [],
  }));
}

/** One account group on the Accounts screen (AC-320): its switch, then its providers. */
export interface GroupSection {
  readonly id: string;
  readonly name: string;
  readonly enabled: boolean;
  /** The providers under it: those with an account in it (the short tree), or every one. */
  readonly providers: readonly ProviderGroup[];
}

/** An account's own switch and whether it waits for its group to be picked (AC-324). */
export interface AccountState {
  readonly enabled: boolean;
  readonly needsGroup: string | null;
}

/**
 * How providers are listed under a group, the same choice as the Mac's (`overseer.accountsTree`):
 * 'short' lists only providers with an account in the group (the default); 'full' lists every one.
 */
export const TREE_STYLE: 'short' | 'full' = 'short';

const PERSONAL: AccountGroup = { id: 'personal', name: 'Personal', enabled: true, accounts: [], deletable: false, overseer_use: true };

/** The group an account is in: the one listing it, else Personal. */
export function groupOfAccount(groups: readonly AccountGroup[], id: string): AccountGroup {
  const all = groups.length ? groups : [PERSONAL];
  return all.find((g) => g.accounts.includes(id)) ?? all.find((g) => g.id === 'personal') ?? all[0] ?? PERSONAL;
}

/** An account's switch and its wait, from the groups the daemon sends. */
export function accountState(groups: readonly AccountGroup[], id: string): AccountState {
  const g = groupOfAccount(groups, id);
  const waits = record(g.needs_group)[id];
  return { enabled: !(g.accounts_off ?? []).includes(id), needsGroup: typeof waits === 'string' ? waits : null };
}

/**
 * The same tree as the Mac's Accounts view (AC-310, AC-320): groups at the top, under each its
 * providers, then that group's accounts under their provider. An account in no listed group is in
 * Personal. While Personal is the only group, the screen draws no group word.
 */
export function byGroup(
  profiles: readonly Profile[],
  listed: Listed | null,
  groups: readonly AccountGroup[],
  style: 'short' | 'full' = TREE_STYLE,
): readonly GroupSection[] {
  const all = groups.length ? groups : [PERSONAL];
  const home = (id: string): string => groupOfAccount(all, id).id;
  const providers = byProvider(profiles, listed);
  const shown = listed
    ? listed.providers.filter((p) => p.available || providers.some((g) => g.id === p.id)).map((p) => p.id)
    : ORDER;
  const order = [...shown, ...providers.map((g) => g.id).filter((id) => !shown.includes(id))];
  return all.map((group) => ({
    id: group.id,
    name: group.name,
    enabled: group.enabled,
    providers: order
      .map((id) => {
        const held = providers.find((g) => g.id === id);
        return {
          id,
          name: PROVIDER_NAME[id] ?? listed?.providers.find((p) => p.id === id)?.label ?? id,
          logo: agents.logoForProvider(id) ?? id,
          accounts: (held?.accounts ?? []).filter((account) => home(account.id) === group.id),
        };
      })
      .filter((p) => style === 'full' || p.accounts.length > 0),
  }));
}

/** An account's name in a pick (AC-326): this computer's sign-in says which provider ("Claude · sam…@work.example"). */
export function pickName(profile: Profile): string {
  const name = agents.accountName(profile);
  const provider = PROVIDER_NAME[PROVIDER_OF[profile.harness] ?? ''] ?? profile.harness;
  return profile.is_system ? `${provider} · ${name}` : name;
}

/** Moving out of a group that is off makes the account usable again: the confirm's words (AC-324), as on the Mac. */
export function moveConfirm(from: AccountGroup | undefined, to: AccountGroup | undefined, name: string): string | null {
  if (!from || from.enabled || !to || !to.enabled) return null;
  return `${name} is in ${from.name}, which is off. Moving it to ${to.name} lets Overseer and your agents use it again.`;
}

/**
 * The "Use" label (AC-326), short, never several names: "Any account", one group's name, "N
 * groups", one account's name, "N accounts", or "No account".
 */
export function pickLabel(groups: readonly AccountGroup[], names: ReadonlyMap<string, string>): string {
  const on = groups.filter((g) => g.enabled);
  const checked = on.filter((g) => g.overseer_use);
  const singles = on.flatMap((g) => (g.overseer_use ? [] : g.overseer_use_accounts ?? []));
  if (!checked.length && !singles.length) return 'No account';
  if (checked.length === on.length && !singles.length) return 'Any account';
  if (!singles.length) return checked.length === 1 ? (checked[0]?.name ?? '1 group') : `${checked.length} groups`;
  if (!checked.length) return singles.length === 1 ? (names.get(singles[0] ?? '') ?? '1 account') : `${singles.length} accounts`;
  return `${checked.length} group${checked.length === 1 ? '' : 's'} + ${singles.length} account${singles.length === 1 ? '' : 's'}`;
}

/** "Pro" for the provider's "pro". */
export function planName(status: Status | undefined, usage: Usage | undefined): string | null {
  const plan = status?.plan ?? usage?.plan ?? null;
  return plan ? plan.charAt(0).toUpperCase() + plan.slice(1) : null;
}

/** "Signed in · Pro · sam…@work.example", "Signed out", or that it is not known yet. */
export function stateText(
  status: Status | undefined,
  usage: Usage | undefined,
  checking: boolean,
  account?: Pick<Account, 'email' | 'plan'>,
): string {
  if (!status) return checking ? ACCOUNTS.checking : ACCOUNTS.notChecked;
  if (!status.installed) return ACCOUNTS.notInstalled;
  if (!status.signedIn) return ACCOUNTS.signedOut;
  return [ACCOUNTS.signedIn, account?.plan ?? planName(status, usage), account?.email].filter(Boolean).join(' · ');
}

const sameDay = (a: Date, b: Date): boolean =>
  a.getFullYear() === b.getFullYear() &&
  a.getMonth() === b.getMonth() &&
  a.getDate() === b.getDate();
const WEEK = 7 * 24 * 60 * 60 * 1000;

/** The time a limit resets, in the phone's own way of writing times: today's as a time, later ones with their day. */
export function resetTime(resetsAt: number, now: number): string {
  const at = new Date(resetsAt);
  const time = at.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  if (sameDay(at, new Date(now))) return time;
  if (resetsAt - now < WEEK && resetsAt > now)
    return `${at.toLocaleDateString(undefined, { weekday: 'short' })} ${time}`;
  return `${at.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })} ${time}`;
}

/** "5 hours · 12% used · resets 3:40 PM". A reset that has passed is not said. */
export function usageText(window: UsageWindow, now: number): string {
  const parts = [window.label, ACCOUNTS.used(Math.round(window.used * 100))];
  if (window.resetsAt !== null && window.resetsAt > now)
    parts.push(ACCOUNTS.resets(resetTime(window.resetsAt, now)));
  return parts.join(' · ');
}

/** How a window reads at a glance: fine, close to its limit, or at it. */
export function usageTone(window: UsageWindow, limited: boolean): 'accent' | 'amber' | 'red' {
  if (window.used >= 1 || (limited && window.used >= NEAR)) return 'red';
  return window.used >= NEAR ? 'amber' : 'accent';
}
const NEAR = 0.8;

/** What `profile.device_login` answered. The code is shown and never kept. */
export type SignInAnswer =
  | {
      readonly kind: 'code';
      readonly url: string;
      readonly code: string;
      readonly validMs: number | null;
    }
  | { readonly kind: 'signedIn' }
  | { readonly kind: 'failed' };

export function readSignIn(answer: unknown): SignInAnswer {
  const given = record(answer);
  if (given['finished'] === true)
    return given['logged_in'] === true ? { kind: 'signedIn' } : { kind: 'failed' };
  const url = str(given['url']);
  const code = str(given['code']);
  // Only a page of the web, over an encrypted connection, is ever opened.
  if (!url || !code || !/^https:\/\/[^\s]+$/i.test(url)) return { kind: 'failed' };
  return { kind: 'code', url, code, validMs: number(given['valid_ms']) ?? null };
}
