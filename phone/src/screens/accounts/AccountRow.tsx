import { memo } from 'react';
import { View } from 'react-native';

import { Tap } from '@/motion';
import { Button, Logo, makeStyles, Txt } from '@/ui';

import {
  hasCode,
  stateText,
  usageText,
  usageTone,
  type Account,
  type AccountState,
  type Status,
  type Usage,
  type UsageWindow,
} from './accounts';
import { Checkbox } from './AccountTree';
import { ACCOUNTS } from './words';

const useStyles = makeStyles((theme) => ({
  row: {
    minHeight: theme.phone.size.touch,
    paddingHorizontal: theme.space[4],
    paddingVertical: theme.space[3],
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'flex-start',
    gap: theme.space[3],
  },
  move: { minHeight: theme.phone.size.touch / 2, justifyContent: 'center', alignSelf: 'flex-start' },
  divided: { borderTopWidth: theme.phone.size.hairline, borderTopColor: theme.colors.border },
  texts: { flex: 1, flexBasis: theme.space[10] * BASIS, gap: theme.space[1] },
  window: { gap: theme.space[1], paddingTop: theme.space[1] },
  track: {
    height: theme.space[1],
    borderRadius: theme.radius.pill,
    backgroundColor: theme.colors.borderStrong,
    overflow: 'hidden',
  },
  fill: { height: theme.space[1], borderRadius: theme.radius.pill },
  accent: { backgroundColor: theme.colors.accent },
  amber: { backgroundColor: theme.colors.amber },
  red: { backgroundColor: theme.colors.red },
}));
const BASIS = 4;

export interface AccountRowProps {
  readonly account: Account;
  readonly logo: string;
  readonly status: Status | undefined;
  readonly usage: Usage | undefined;
  /** True while the Mac can be asked for what is not known yet. */
  readonly checking: boolean;
  /** True on a phone that may only watch: it sees everything and signs nothing in. */
  readonly watch: boolean;
  readonly now: number;
  readonly divided: boolean;
  readonly onSignIn: (account: Account) => void;
  /** Why it can't be used now: "Work is off" (AC-313, AC-320). */
  readonly off?: string;
  /** Its own checkbox, and whether it waits for its group to be picked (AC-324). */
  readonly state?: AccountState;
  readonly onCheck?: (on: boolean) => void;
  /** Moves it to another group; absent while Personal is the only group. */
  readonly onMove?: (account: Account) => void;
}

function Window({
  id,
  index,
  window,
  limited,
  now,
}: {
  readonly id: string;
  readonly index: number;
  readonly window: UsageWindow;
  readonly limited: boolean;
  readonly now: number;
}) {
  const styles = useStyles();
  const tone = usageTone(window, limited);
  return (
    <View style={styles.window}>
      <Txt
        testID={`accounts.usage.${id}.${index}`}
        kind="small"
        tone={tone === 'accent' ? 'muted' : tone}
      >
        {usageText(window, now)}
      </Txt>
      <View style={styles.track} accessible={false} importantForAccessibility="no-hide-descendants">
        <View style={[styles.fill, styles[tone], { width: `${Math.round(window.used * 100)}%` }]} />
      </View>
    </View>
  );
}

/** One account: its name, signed in or not, its plan, and its usage with the time it resets. */
export const AccountRow = memo(function AccountRow({
  account,
  logo,
  status,
  usage,
  checking,
  watch,
  now,
  divided,
  onSignIn,
  off,
  state: own,
  onCheck,
  onMove,
}: AccountRowProps) {
  const styles = useStyles();
  const state = stateText(status, usage, checking, account);
  const signedOut = status !== undefined && status.installed && !status.signedIn;
  const signedIn = status?.signedIn === true;
  const withCode = hasCode(account);
  const windows = signedIn && usage?.reported ? usage.windows : [];
  // This computer's own sign-in is named by its account; what it is is said, as the Mac's tooltip says it.
  const said = [account.name, ...(account.followsApp ? [ACCOUNTS.computerSignIn] : []), state, ...windows.map((window) => usageText(window, now))];
  if (signedIn && usage?.limited) said.push(ACCOUNTS.limit);
  if (signedOut && !withCode) said.push(ACCOUNTS.onTheMac);
  if (off) said.push(off);
  // Off, its checkbox says so: no word repeats it.
  const turnedOff = own !== undefined && !own.enabled;
  if (own?.needsGroup) said.push(own.needsGroup);

  return (
    <View
      testID={`accounts.row.${account.id}`}
      style={[styles.row, divided ? styles.divided : null]}
    >
      {onCheck ? (
        <Checkbox
          testID={`accounts.check.${account.id}`}
          check={{ checked: !turnedOff, disabled: watch, label: account.name, onChange: onCheck }}
        />
      ) : null}
      <Logo name={logo} />
      <View style={styles.texts} accessible accessibilityLabel={said.join(', ')}>
        <Txt kind="strong">{account.name}</Txt>
        {/* Turned off, its checkbox says so; no words repeat it. */}
        {turnedOff ? null : (
          <Txt
            testID={`accounts.state.${account.id}`}
            kind="small"
            tone={signedOut ? 'amber' : 'muted'}
          >
            {state}
          </Txt>
        )}
        {own?.needsGroup ? (
          <Txt testID={`accounts.waits.${account.id}`} kind="small" tone="amber">
            {own.needsGroup}
          </Txt>
        ) : null}
        {off ? (
          <Txt testID={`accounts.off.${account.id}`} kind="small" tone="muted">
            {off}
          </Txt>
        ) : null}
        {signedOut && status.apiKey ? (
          <Txt testID={`accounts.note.${account.id}`} kind="small" tone="muted">
            {ACCOUNTS.apiKey}
          </Txt>
        ) : null}
        {windows.map((window, index) => (
          <Window
            key={window.label}
            id={account.id}
            index={index}
            window={window}
            limited={usage?.limited === true}
            now={now}
          />
        ))}
        {signedIn && usage?.limited ? (
          <Txt testID={`accounts.limit.${account.id}`} kind="small" tone="red">
            {ACCOUNTS.limit}
          </Txt>
        ) : null}
        {signedIn && usage !== undefined && !usage.reported ? (
          <Txt testID={`accounts.usage.${account.id}.none`} kind="small" tone="muted">
            {ACCOUNTS.notReported}
          </Txt>
        ) : null}
        {signedOut && !withCode ? (
          <Txt testID={`accounts.onmac.${account.id}`} kind="small" tone="muted">
            {ACCOUNTS.onTheMac}
          </Txt>
        ) : null}
        {onMove && !watch ? (
          <Tap testID={`accounts.move.open.${account.id}`} accessibilityRole="button" accessibilityLabel={`${ACCOUNTS.moveTitle}, ${account.name}`} haptic="selection" scales={false} onPress={() => onMove(account)} style={styles.move}>
            <Txt kind="small" tone="accent">{ACCOUNTS.moveTitle}…</Txt>
          </Tap>
        ) : null}
      </View>
      {signedOut && withCode && !watch && !turnedOff ? (
        <Button
          testID={`accounts.signin.${account.id}`}
          label={ACCOUNTS.signIn}
          accessibilityLabel={`${ACCOUNTS.signIn}, ${account.name}`}
          kind="primary"
          onPress={() => onSignIn(account)}
        />
      ) : null}
    </View>
  );
});
