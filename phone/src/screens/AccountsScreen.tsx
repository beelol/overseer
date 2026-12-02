import { useCallback, useState } from 'react';
import { RefreshControl, ScrollView } from 'react-native';

import { useSessionValue } from '@/session';
import { useTheme } from '@/theme';
import { Empty, makeStyles, Screen, Sheet, Button, useMinute, WatchOnlyLine } from '@/ui';

import { AccountRow } from './accounts/AccountRow';
import { AccountTree } from './accounts/AccountTree';
import { accountState, groupOfAccount, moveConfirm, type Account } from './accounts/accounts';
import { SIGN_IN_POLL_MS, SignInSheet } from './accounts/SignInSheet';
import { useAccounts } from './accounts/useAccounts';
import { ACCOUNTS } from './accounts/words';

const useStyles = makeStyles((theme) => ({
  content: { paddingBottom: theme.space[8] },
}));

export interface AccountsScreenProps {
  /** How often the Mac is asked whether a sign-in has finished. Tests make it short. */
  readonly pollMs?: number;
}

/**
 * Accounts, by account group and then by provider, as on the Mac (AC-320), in the one accounts
 * tree (AccountTree): a checkbox on each group and each account, and no on or off words beside them; signed in or not, the plan, the usage with the time it resets, and
 * signing in with a code. A phone that may only watch sees all of it and signs nothing in.
 */
export function AccountsScreen({ pollMs = SIGN_IN_POLL_MS }: AccountsScreenProps) {
  const styles = useStyles();
  const theme = useTheme();
  const watch = useSessionValue((s) => s.scope === 'watch');
  const { groups, raw, status, usage, checking, refresh, refreshOne, setGroup, setAccount, move } = useAccounts();
  // While Personal is the only group, no group word is drawn.
  const single = groups.length < 2;
  const [moving, setMoving] = useState<Account | null>(null);
  const [confirm, setConfirm] = useState<{ account: Account; to: string; words: string } | null>(null);
  const pickGroup = useCallback(
    (account: Account, to: string) => {
      setMoving(null);
      const words = moveConfirm(groupOfAccount(raw, account.id), raw.find((g) => g.id === to), account.name);
      if (words) setConfirm({ account, to, words });
      else void move(account.id, to).catch(() => undefined);
    },
    [raw, move],
  );
  const now = useMinute();
  const [signing, setSigning] = useState<Account | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const close = useCallback(() => setSigning(null), []);
  const signedIn = useCallback(
    (id: string) => {
      setSigning(null);
      void refreshOne(id);
    },
    [refreshOne],
  );
  const again = useCallback(() => {
    setRefreshing(true);
    refresh().finally(() => setRefreshing(false));
  }, [refresh]);

  return (
    <Screen id="accounts" title={ACCOUNTS.title} {...(watch ? { footer: <WatchOnlyLine /> } : {})}>
      {groups.every((group) => group.providers.every((p) => p.accounts.length === 0)) ? (
        <Empty testID="accounts.empty" icon="account" text={ACCOUNTS.empty} />
      ) : (
        <ScrollView
          testID="accounts.list"
          contentContainerStyle={styles.content}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={again}
              tintColor={theme.colors.muted}
            />
          }
        >
          <AccountTree
            testID="accounts"
            tree={groups}
            grouped={!single}
            groupCheck={(group) => ({ checked: group.enabled, disabled: watch, label: group.name, onChange: (on) => void setGroup(group.id, on).catch(() => undefined) })}
            groupNote={(group) => (group.enabled ? undefined : ACCOUNTS.groupOff(group.name))}
            renderAccount={(account, { group, logo, index }) => (
              <AccountRow
                key={account.id}
                account={account}
                logo={logo}
                status={status.get(account.id)}
                usage={usage.get(account.id)}
                checking={checking}
                watch={watch}
                now={now}
                divided={index > 0}
                onSignIn={setSigning}
                state={accountState(raw, account.id)}
                onCheck={(on) => void setAccount(account.id, on).catch(() => undefined)}
                {...(single ? {} : { onMove: setMoving })}
                {...(group.enabled ? {} : { off: ACCOUNTS.isOff(group.name) })}
              />
            )}
          />
        </ScrollView>
      )}
      {watch ? null : (
        <SignInSheet account={signing} onClose={close} onSignedIn={signedIn} pollMs={pollMs} />
      )}
      {watch ? null : (
        <Sheet testID="accounts.move" open={moving !== null} onClose={() => setMoving(null)} title={moving ? ACCOUNTS.moveTo(moving.name) : ACCOUNTS.moveTitle}>
          {moving
            ? raw
                .filter((g) => g.id !== groupOfAccount(raw, moving.id).id)
                .map((g) => (
                  <Button key={g.id} testID={`accounts.move.${g.id}`} label={g.enabled ? g.name : `${g.name} (${ACCOUNTS.isOff(g.name)})`} kind="secondary" onPress={() => pickGroup(moving, g.id)} />
                ))
            : null}
        </Sheet>
      )}
      {watch ? null : (
        <Sheet testID="accounts.moveConfirm" open={confirm !== null} onClose={() => setConfirm(null)} title={ACCOUNTS.moveTitle} {...(confirm ? { message: confirm.words } : {})}>
          <Button testID="accounts.moveConfirm.yes" label={ACCOUNTS.moveConfirm} kind="primary" onPress={() => { if (confirm) void move(confirm.account.id, confirm.to).catch(() => undefined); setConfirm(null); }} />
          <Button testID="accounts.moveConfirm.no" label={ACCOUNTS.cancel} kind="secondary" onPress={() => setConfirm(null)} />
        </Sheet>
      )}
    </Screen>
  );
}
