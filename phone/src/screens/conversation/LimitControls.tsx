import { useState } from 'react';
import { ScrollView, View } from 'react-native';

import { text, type AccountGroup, type conversation, type Profile } from '@/model';
import { Tap } from '@/motion';
import { Button, Icon, makeStyles, Sheet, Txt, useMinute } from '@/ui';

import { byGroup, resetTime } from '../accounts/accounts';
import { AccountTree, Checkbox } from '../accounts/AccountTree';
import { useTreeStyle } from '../accounts/treeStyle';
import { ACCOUNTS } from '../accounts/words';

const useStyles = makeStyles((theme) => ({
  controls: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: theme.space[2] },
  split: { flexDirection: 'row', alignItems: 'stretch', gap: theme.phone.size.hairline },
  more: { minHeight: theme.phone.size.touch, minWidth: theme.phone.size.touch, alignItems: 'center', justifyContent: 'center', borderRadius: theme.radius.card, backgroundColor: theme.colors.raised2, borderWidth: theme.phone.size.hairline, borderColor: theme.colors.borderStrong },
  list: { paddingBottom: theme.space[4] },
  row: { minHeight: theme.phone.size.touch, paddingHorizontal: theme.space[4], flexDirection: 'row', alignItems: 'center', gap: theme.space[3] },
  pick: { flex: 1, minHeight: theme.phone.size.touch, paddingVertical: theme.space[2], flexDirection: 'row', alignItems: 'center', gap: theme.space[3] },
  texts: { flex: 1, minWidth: 0 },
  off: { opacity: theme.phone.opacity.disabled },
  // The one card's four choices, as the Mac's chat draws them (.limit-choices).
  choices: { alignSelf: 'stretch', gap: theme.space[2] },
  reset: { marginTop: -theme.space[1] },
  choice: { minHeight: theme.phone.size.touch, paddingHorizontal: theme.space[3], paddingVertical: theme.space[2], flexDirection: 'row', alignItems: 'center', gap: theme.space[3], borderRadius: theme.radius.control, borderWidth: theme.phone.size.hairline, borderColor: theme.colors.borderStrong, backgroundColor: theme.colors.raised2 },
  chosen: { borderColor: theme.colors.accent, backgroundColor: theme.colors.accentSoft },
}));

/** "Resets at 5:00 PM (in 2h 10m)", as the Mac's card says it; nothing when it is not known. */
function resetWords(at: number | null, now: number): string {
  if (at === null) return '';
  const left = at - now;
  if (left <= 0) return text.LIMIT.resetsAt(resetTime(at, now));
  const mins = Math.max(1, Math.round(left / 60_000));
  const span = mins >= 60 ? `${Math.floor(mins / 60)}h${mins % 60 ? ` ${mins % 60}m` : ''}` : `${mins}m`;
  return `${text.LIMIT.resetsAt(resetTime(at, now))} (in ${span})`;
}

/** The Accounts screen's own tree as a select: `accounts` in `groups`, picked by a tap (AC-313). */
function AccountSelect({ id, accounts, groups, grouped, why, onPick, onCheck, watch, flipped, check }: {
  readonly id: string;
  readonly accounts: readonly conversation.LimitAccount[];
  readonly groups: readonly { readonly id: string; readonly name: string; readonly enabled: boolean }[];
  readonly grouped: boolean;
  readonly why: (a: conversation.LimitAccount, group: { readonly name: string; readonly enabled: boolean } | undefined) => string | null;
  readonly onPick: (a: conversation.LimitAccount) => void;
  readonly onCheck: LimitControlsProps['onCheck'];
  readonly watch: boolean;
  readonly flipped: (key: string, saved: boolean) => boolean;
  readonly check: (kind: 'group' | 'account', target: string, enabled: boolean) => void;
}) {
  const styles = useStyles();
  const [style] = useTreeStyle();
  const shownGroups = groups.map((g) => ({ ...g, enabled: flipped(`group:${g.id}`, g.enabled) }));
  const shownAccounts = accounts.map((a) => ({ ...a, enabled: flipped(`account:${a.id}`, a.enabled) }));
  const tree = byGroup(
    shownAccounts.map((a): Profile => ({ id: a.id, name: a.name, harness: a.harness, is_system: false, created_ms: 0 })),
    null,
    shownGroups.map((g): AccountGroup => ({ id: g.id, name: g.name, enabled: g.enabled, accounts: shownAccounts.filter((a) => a.groupId === g.id).map((a) => a.id), deletable: false, overseer_use: false })),
    style,
  );
  const byId = new Map(shownAccounts.map((a) => [a.id, a]));
  return (
    <AccountTree
      testID={`${id}.accounts`}
      tree={tree}
      grouped={grouped}
      groupCheck={(group) => (onCheck ? { checked: group.enabled, disabled: watch, label: group.name, onChange: (next) => check('group', group.id, next) } : undefined)}
      groupNote={(group) => (group.enabled ? undefined : ACCOUNTS.groupOff(group.name))}
      renderAccount={(row, { group }) => {
        const a = byId.get(row.id);
        if (!a) return null;
        const said0 = why(a, group);
        // An account that is off says so with its checkbox alone: no "off" beside it. One outside
        // the agent's groups can be picked, which allows it.
        const said = said0 === 'off' ? null : said0 ?? (a.outside ? text.LIMIT.notAllowedYet : null);
        return (
          <View key={a.id} style={styles.row}>
            {onCheck ? (
              <Checkbox testID={`${id}.accounts.check.${a.id}`} check={{ checked: a.enabled, disabled: watch, label: a.name, onChange: (next) => check('account', a.id, next) }} />
            ) : null}
            <Tap testID={`${id}.accounts.${a.id}`} accessibilityRole="button" accessibilityLabel={said ? `${a.name}, ${said}` : a.name}
              accessibilityState={{ disabled: said0 !== null, selected: a.next }} disabled={said0 !== null} haptic="selection" scales={false}
              onPress={() => onPick(a)} style={[styles.pick, said0 ? styles.off : null]}>
              <Icon name="account" size="lg" tone="muted" />
              <View style={styles.texts}>
                <Txt kind="body" numberOfLines={1}>{a.name}</Txt>
                {said ? <Txt kind="small" tone="muted">{said}</Txt> : null}
              </View>
              {a.next ? <Icon name="check" size="md" tone="accent" /> : null}
            </Tap>
          </View>
        );
      }}
    />
  );
}

/** Why an account of the set can't be picked, in the Accounts screen's words; null when it can. */
export function limitWhy(a: conversation.LimitAccount, group: { readonly name: string; readonly enabled: boolean } | undefined): string | null {
  if (a.current) return 'reached its usage limit';
  if (!a.enabled) return 'off';
  if (group && !group.enabled) return ACCOUNTS.isOff(group.name);
  if (!a.installed) return 'not installed';
  if (!a.signedIn) return 'signed out';
  return null;
}

export interface LimitControlsProps {
  readonly id: string;
  readonly offer: conversation.LimitOffer;
  readonly onAction: (action: string, extra?: Readonly<Record<string, unknown>>) => void;
  /** A group's or an account's checkbox in the select, as on the Accounts screen (AC-324). */
  readonly onCheck?: (kind: 'group' | 'account', id: string, enabled: boolean) => void;
  /** True on a phone that may only watch: the checkboxes can't be changed. */
  readonly watch?: boolean;
}

/**
 * The usage-limit card's two controls, as on the Mac: "Retry when it resets"
 * (or now), and one "Continue on <next account>" whose chevron opens the task's allowed set in the
 * Accounts screen's own tree (AccountTree): its groups, their providers, their accounts, each with
 * its checkbox; those that can't be used dimmed with why. When nothing in the set is on, the line
 * says so instead of the button. With no allowed account available, the one card's four choices.
 */
export function LimitControls({ id, offer, onAction, onCheck, watch = false }: LimitControlsProps) {
  const styles = useStyles();
  const [open, setOpen] = useState<'continue' | 'now' | 'group' | null>(null);
  const now = useMinute();
  const resets = offer.resetsAt !== null && offer.resetsAt > now;
  // A checkbox answers at once; the daemon's next card carries what it saved.
  const [flipped, setFlipped] = useState<ReadonlyMap<string, boolean>>(new Map());
  const on = (key: string, saved: boolean): boolean => flipped.get(key) ?? saved;
  const check = (kind: 'group' | 'account', target: string, enabled: boolean): void => {
    setFlipped((was) => new Map(was).set(`${kind}:${target}`, enabled));
    onCheck?.(kind, target, enabled);
  };
  const pick = (a: conversation.LimitAccount): void => {
    setOpen(null);
    onAction('continue', { profile: a.id, harness: a.harness, ...(a.outside ? { allow: true } : {}) });
  };
  if (offer.noneFree) return <NoneFreeChoices id={id} offer={offer} none={offer.noneFree} now={now} open={open} setOpen={setOpen} onAction={onAction} onCheck={onCheck} watch={watch} on={on} check={check} pick={pick} />;
  return (
    <View style={styles.controls}>
      <Button testID={`${id}.retry`} label={resets ? 'Retry when it resets' : 'Retry now'} kind="primary" haptic="selection"
        onPress={() => (resets ? onAction('retry_at', { at_ms: offer.resetsAt }) : onAction('retry_now'))} />
      {offer.next ? (
        <View style={styles.split}>
          <Button testID={`${id}.continue`} label={`Continue on ${offer.next.label}`} haptic="selection"
            onPress={() => onAction('continue', { profile: offer.next?.profile, harness: offer.next?.harness })} />
          <Tap testID={`${id}.continue.more`} accessibilityRole="button" accessibilityLabel="Continue on another account this agent may use" haptic="selection" scales={false} onPress={() => setOpen('continue')} style={styles.more}>
            <Icon name="chevron-down" size="md" tone="text" />
          </Tap>
        </View>
      ) : (
        <Txt testID={`${id}.none`} kind="small" tone="muted">{offer.why ?? 'No other account this agent may use is on.'}</Txt>
      )}
      <Sheet testID={`${id}.accounts`} open={open === 'continue'} onClose={() => setOpen(null)} title="Continue on">
        <ScrollView style={styles.list}>
          {/* The Accounts screen's own tree (AccountTree): each group and account with its checkbox,
              and each account of the set picked by a tap, those that can't be used dimmed with why. */}
          <AccountSelect id={id} accounts={offer.accounts} groups={offer.groups} grouped={offer.grouped} why={limitWhy} onPick={pick} onCheck={onCheck} watch={watch} flipped={on} check={check} />
        </ScrollView>
      </Sheet>
    </View>
  );
}

/**
 * No account the agent may use is available: when the limit resets, then four
 * choices in this order, as on the Mac: wait for the reset (the default, chosen once Overseer set
 * the retry), run it now on another signed-in account (the Accounts tree as a select, accounts
 * outside the agent's groups too; picking one allows it), allow another group, a local model.
 */
function NoneFreeChoices({ id, offer, none, now, open, setOpen, onAction, onCheck, watch, on, check, pick }: {
  readonly id: string;
  readonly offer: conversation.LimitOffer;
  readonly none: conversation.NoneFree;
  readonly now: number;
  readonly open: 'continue' | 'now' | 'group' | null;
  readonly setOpen: (which: 'continue' | 'now' | 'group' | null) => void;
  readonly onAction: LimitControlsProps['onAction'];
  readonly onCheck: LimitControlsProps['onCheck'];
  readonly watch: boolean;
  readonly on: (key: string, saved: boolean) => boolean;
  readonly check: (kind: 'group' | 'account', target: string, enabled: boolean) => void;
  readonly pick: (a: conversation.LimitAccount) => void;
}) {
  const styles = useStyles();
  const L = text.LIMIT;
  const waiting = offer.retryAt !== null;
  const resetClock = offer.resetsAt !== null ? resetTime(offer.resetsAt, now) : '';
  const waitHint = offer.retryAt !== null ? L.waitRetries(resetTime(offer.retryAt, now)) : resetClock ? L.waitAt(resetClock) : L.waitLater;
  const reset = resetWords(offer.resetsAt, now);
  const choice = (key: string, icon: string, label: string, hint: string, onPress: () => void, opts: { selected?: boolean; disabled?: boolean; more?: boolean } = {}) => (
    <Tap key={key} testID={`${id}.choice.${key}`} accessibilityRole="button" accessibilityLabel={`${label}, ${hint}`}
      accessibilityState={{ selected: !!opts.selected, disabled: !!opts.disabled }} disabled={!!opts.disabled} haptic="selection" scales={false}
      onPress={onPress} style={[styles.choice, opts.selected ? styles.chosen : null, opts.disabled ? styles.off : null]}>
      <Icon name={(opts.selected ? 'pass-filled' : icon) as never} size="md" tone={opts.selected ? 'accent' : 'text'} />
      <View style={styles.texts}>
        <Txt kind="label">{label}</Txt>
        <Txt kind="small" tone="muted">{hint}</Txt>
      </View>
      {opts.more ? <Icon name="chevron-down" size="sm" tone="muted" /> : null}
    </Tap>
  );
  return (
    <View style={styles.choices}>
      {reset ? <Txt testID={`${id}.reset`} kind="small" tone="muted" style={styles.reset}>{reset}</Txt> : null}
      <View accessibilityRole="radiogroup" accessibilityLabel={L.choices} style={styles.choices}>
        {choice('wait', 'clock', L.wait, waitHint, () => { if (!waiting && offer.resetsAt !== null && offer.resetsAt > now) onAction('retry_at', { at_ms: offer.resetsAt }); }, { selected: waiting })}
        {choice('now', 'account', L.now, none.free ? L.nowFree(none.free) : L.nowNone, () => setOpen('now'), { disabled: !none.free, more: true })}
        {choice('group', 'organization', L.group, none.more.length ? none.more.map((g) => g.name).join(', ') : L.groupEvery, () => setOpen('group'), { disabled: !none.more.length, more: true })}
        {choice('local', 'server', L.local, L.localHint, () => onAction('local'))}
      </View>
      <Sheet testID={`${id}.accounts`} open={open === 'now'} onClose={() => setOpen(null)} title={L.runOn}>
        <ScrollView style={styles.list}>
          <AccountSelect id={id} accounts={none.accounts} groups={none.groups} grouped={none.grouped}
            why={limitWhy} onPick={pick} onCheck={onCheck} watch={watch} flipped={on} check={check} />
        </ScrollView>
      </Sheet>
      <Sheet testID={`${id}.groups`} open={open === 'group'} onClose={() => setOpen(null)} title={L.letUse}>
        <View style={styles.list}>
          {none.more.map((g) => (
            <Tap key={g.id} testID={`${id}.groups.${g.id}`} accessibilityRole="button" accessibilityLabel={g.enabled ? g.name : `${g.name}, ${ACCOUNTS.isOff(g.name)}`}
              accessibilityState={{ disabled: !g.enabled }} disabled={!g.enabled} haptic="selection" scales={false}
              onPress={() => { setOpen(null); onAction('allow_group', { group: g.id }); }} style={[styles.row, g.enabled ? null : styles.off]}>
              <Icon name="folder-opened" size="md" tone="text" />
              <View style={styles.texts}>
                <Txt kind="body">{g.name}</Txt>
                {g.enabled ? null : <Txt kind="small" tone="muted">{ACCOUNTS.isOff(g.name)}</Txt>}
              </View>
            </Tap>
          ))}
        </View>
      </Sheet>
    </View>
  );
}
