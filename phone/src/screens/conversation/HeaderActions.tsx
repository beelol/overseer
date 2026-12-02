import { useRouter } from 'expo-router';
import { memo, useCallback, useMemo, useState } from 'react';
import { TextInput, View } from 'react-native';

import { store, text, type agents, type review } from '@/model';
import type { GitStatus, Goal, Workspace } from '@/protocol';
import { routes } from '@/routes';
import { useSession, useSessionValue } from '@/session';
import { Button, Confirm, IconButton, makeStyles, Menu, Sheet, type MenuItem } from '@/ui';

import { AccountPickSheet } from '../accounts/AccountPickSheet';
import { pickName } from '../accounts/accounts';
import { UNLOCK_FAILED, useUnlockBeforeChanges } from '../settings/safety';
import { WORDS } from './words';

/** How many of the files that would be lost are named; the rest is a number. */
const NAMED = 6;

export interface HeaderActionsProps {
  readonly runId: string;
  readonly header: agents.RunHeader | undefined;
  readonly taskId: string | undefined;
  readonly workspace: Pick<Workspace, 'id' | 'kind' | 'branch' | 'removed_ms'> | undefined;
  /** The changed files, or `null` when there are none or they are not known yet. */
  readonly changes: review.ChangesSummary | null;
  readonly watch: boolean;
  readonly onStop: () => void;
  readonly goal?: Goal | null;
}

const useGoalStyles = makeStyles((theme) => ({
  form: { paddingHorizontal: theme.space[4], paddingBottom: theme.space[4], gap: theme.space[3] },
  input: { minHeight: theme.phone.size.touch * 2, color: theme.colors.text, backgroundColor: theme.colors.raised2, borderWidth: theme.phone.size.hairline, borderColor: theme.colors.borderStrong, borderRadius: theme.radius.control, paddingHorizontal: theme.space[3], paddingVertical: theme.space[2], textAlignVertical: 'top' },
  buttons: { flexDirection: 'row', justifyContent: 'flex-end', gap: theme.space[2] },
}));

/** The paths a worktree holds that are not committed, each once. */
export function uncommitted(dirty: GitStatus | null | undefined): readonly string[] {
  if (!dirty) return [];
  return [...new Set([...dirty.staged.map((c) => c.path), ...dirty.unstaged.map((c) => c.path), ...dirty.untracked, ...dirty.conflicted])];
}

type Asking = { readonly kind: 'none' } | { readonly kind: 'confirm'; readonly lost: readonly string[] } | { readonly kind: 'no'; readonly why: string };

/**
 * The header's controls: Changes with the count of changed files, and More. More holds what
 * can be done now: Stop while the agent works; Merge back, Pull request, Clean up and Archive
 * once it has stopped. A menu has the id of the control that opens it (`agent.more.stop`).
 */
export const HeaderActions = memo(function HeaderActions({ runId, header, taskId, workspace, changes, watch, onStop, goal }: HeaderActionsProps) {
  const goalStyles = useGoalStyles();
  const router = useRouter();
  const session = useSession();
  const [more, setMore] = useState(false);
  const [asking, setAsking] = useState<Asking>({ kind: 'none' });
  const [goalOpen, setGoalOpen] = useState(false);
  const [goalDraft, setGoalDraft] = useState('');
  const workspaceId = workspace?.id;
  // The task's allowed groups and accounts, and whether Overseer may switch it (AC-322, AC-326):
  // the same choice as the Mac's account menu, kept by the daemon.
  const accountGroups = useSessionValue((s) => s.state.accountGroups);
  const profilesTable = useSessionValue((s) => s.state.profiles);
  const task = useSessionValue((s) => (taskId ? store.task(s.state, taskId) : undefined));
  const [picking, setPicking] = useState(false);
  const policy = (task as { account_switch?: { groups?: string[] | null; accounts?: string[] | null } } | undefined)?.account_switch;
  const started = (task as { started_on?: { group_id?: string; profile_id?: string } } | undefined)?.started_on;
  const allowedGroups = policy?.groups ?? accountGroups.map((g) => g.id);
  const pickAccounts = store.rows(profilesTable).filter((p) => p.id !== 'local-ollama-codex').map((p) => {
    const g = accountGroups.find((x) => x.accounts.includes(p.id)) ?? accountGroups.find((x) => x.id === 'personal');
    return { id: p.id, name: pickName(p), groupId: g?.id ?? 'personal', usable: !(g?.accounts_off ?? []).includes(p.id) && g?.enabled !== false, fixed: p.id === started?.profile_id };
  });
  // The daemon keeps groups plus, when narrowed, the accounts; the sheet shows whole groups and single accounts.
  const narrowed = policy?.accounts ?? null;
  const whole = allowedGroups.filter((g) => !narrowed || pickAccounts.filter((a) => a.groupId === g).every((a) => narrowed.includes(a.id)));
  const singles = narrowed ? narrowed.filter((id) => !whole.includes(pickAccounts.find((a) => a.id === id)?.groupId ?? '')) : [];
  const setAllowed = useCallback((groups: readonly string[], accounts: readonly string[] | null) => {
    if (!taskId) return;
    const singleGroups = (accounts ?? []).map((id) => pickAccounts.find((a) => a.id === id)?.groupId).filter((g): g is string => !!g);
    const all = [...new Set([...groups, ...singleGroups])];
    const list = accounts && accounts.length ? [...new Set([...pickAccounts.filter((a) => groups.includes(a.groupId)).map((a) => a.id), ...accounts])] : null;
    session.request('task.account_groups.set', { task_id: taskId, groups: all, ...(list ? { accounts: list } : { accounts: null }) }).catch(() => undefined);
  }, [session, taskId, pickAccounts]);

  const askCleanUp = useCallback(() => {
    if (!workspaceId) return;
    // The daemon lists what is not committed first; the question names it.
    session.request('workspace.cleanup_plan', { workspace_id: workspaceId }).then(
      (plan) => setAsking(plan.removable ? { kind: 'confirm', lost: uncommitted(plan.dirty) } : { kind: 'no', why: plan.reason }),
      () => setAsking({ kind: 'no', why: WORDS.cleanUpUnknown }),
    );
  }, [session, workspaceId]);

  const unlockFirst = useUnlockBeforeChanges();
  const cleanUp = useCallback(async () => {
    if (!workspaceId || asking.kind !== 'confirm') return;
    const lost = asking.lost;
    const unlocked = await unlockFirst(WORDS.cleanUp);
    if (!unlocked.ok) {
      if (unlocked.cause !== 'cancelled') setAsking({ kind: 'no', why: UNLOCK_FAILED });
      return;
    }
    session.request('workspace.cleanup', { workspace_id: workspaceId, discard_dirty: lost.length > 0 }).catch(() => undefined);
  }, [session, workspaceId, asking, unlockFirst]);

  const archived = header?.archived === true;
  const archive = useCallback(() => {
    if (!taskId) return;
    session.request('task.archive', { task_id: taskId, archived: !archived }).catch(() => undefined);
    // An archived agent leaves the list: back to it. A restored one stays open.
    if (archived) return;
    if (router.canGoBack()) router.back();
    else router.replace(routes.agents);
  }, [session, router, taskId, archived]);

  const items = useMemo(() => {
    const list: MenuItem[] = [];
    // Inspection needs only the route target, including while its header is loading.
    if (runId) list.push({ id: 'mods', label: 'Mods', icon: 'list-unordered', onPress: () => router.push(routes.mods(runId)) });
    if (!header) return list;
    const idle = !header.active && !header.child;
    const worktree = workspace?.kind === 'worktree' && !workspace.removed_ms;
    if (!watch && header.canStop) list.push({ id: 'stop', label: text.TEXT.chat.stop, icon: 'debug-stop', danger: true, onPress: onStop });
    if (!watch && !header.child) list.push({ id: 'goal', label: goal ? 'Replace goal…' : 'Set goal…', icon: 'target', onPress: () => { setGoalDraft(goal?.condition || ''); setGoalOpen(true); } });
    if (idle && worktree) {
      list.push({ id: 'merge', label: WORDS.mergeBack, icon: 'git-merge', onPress: () => router.push(routes.merge(runId)) });
      list.push({ id: 'pr', label: WORDS.pullRequest, icon: 'git-pull-request', onPress: () => router.push(routes.pr(runId)) });
      if (!watch) list.push({ id: 'cleanup', label: WORDS.cleanUp, icon: 'trash', danger: true, onPress: askCleanUp });
    }
    if (!watch && taskId && !header.child) {
      list.push({ id: 'accounts', label: 'Groups and accounts…', icon: 'account', onPress: () => setPicking(true) });
    }
    if (!watch && idle && taskId) list.push({ id: 'archive', label: archived ? text.TEXT.chat.restore : text.TEXT.chat.archive, icon: archived ? 'discard' : 'archive', onPress: archive });
    return list;
  }, [header, workspace, watch, taskId, archived, runId, router, onStop, askCleanUp, archive, goal]);

  const setGoal = useCallback(() => {
    const condition = goalDraft.trim();
    if (!condition) return;
    session.request('goal.set', { run_id: runId, ...(goal ? { revision: goal.revision } : {}), condition, check: { kind: 'owner' } }).then(() => setGoalOpen(false)).catch(() => undefined);
  }, [session, runId, goal, goalDraft]);

  const lost = asking.kind === 'confirm' ? asking.lost : [];
  const named = lost.slice(0, NAMED).join(', ') + (lost.length > NAMED ? ', …' : '');
  const done = useCallback(() => setAsking({ kind: 'none' }), []);

  return (
    <>
      <IconButton
        testID="agent.changes"
        accessibilityLabel={changes ? WORDS.changesWith(changes.text) : WORDS.changes}
        icon="diff-multiple"
        haptic="selection"
        {...(changes ? { badge: String(changes.files) } : {})}
        onPress={() => router.push(routes.changes(runId))}
      />
      {items.length > 0 ? <IconButton testID="agent.more" accessibilityLabel={WORDS.more} icon="ellipsis" haptic="selection" onPress={() => setMore(true)} /> : null}
      <Menu testID="agent.more" open={more} onClose={() => setMore(false)} items={items} />
      <AccountPickSheet testID="agent.accounts" open={picking} title="This agent may use" onClose={() => setPicking(false)} groups={accountGroups} accounts={pickAccounts}
        checkedGroups={whole} checkedAccounts={singles} {...(started?.group_id ? { fixedGroup: started.group_id } : {})} onChange={setAllowed} watch={watch} />
      <Sheet testID="agent.goal.set" open={goalOpen} onClose={() => setGoalOpen(false)} title={goal ? 'Replace goal' : 'Set goal'} message="The agent keeps working until you confirm this condition holds.">
        <View style={goalStyles.form}>
          <TextInput testID="agent.goal.condition" accessibilityLabel="Goal condition" value={goalDraft} onChangeText={setGoalDraft} multiline placeholder="What must be true?" style={goalStyles.input} />
          <View style={goalStyles.buttons}>
            <Button testID="agent.goal.cancel" label="Cancel" kind="quiet" onPress={() => setGoalOpen(false)} />
            <Button testID="agent.goal.save" label="Set goal" kind="primary" disabled={!goalDraft.trim()} onPress={setGoal} />
          </View>
        </View>
      </Sheet>
      <Confirm
        testID="agent.more.cleanup"
        open={asking.kind === 'confirm'}
        onClose={done}
        question={WORDS.cleanUpQuestion(workspace?.branch ?? '')}
        detail={lost.length > 0 ? WORDS.cleanUpLoses(lost.length, named) : WORDS.cleanUpLosesNothing}
        confirm={WORDS.cleanUp}
        onConfirm={cleanUp}
      />
      <Sheet testID="agent.more.cleanup.no" open={asking.kind === 'no'} onClose={done} title={WORDS.cleanUpNotNow} {...(asking.kind === 'no' ? { message: asking.why } : {})}>
        <Button testID="agent.more.cleanup.no.ok" label={WORDS.close} kind="quiet" onPress={done} />
      </Sheet>
    </>
  );
});
