import type { ReactNode } from 'react';
import { View } from 'react-native';

import { Tap } from '@/motion';
import { Icon, Logo, makeStyles, Section, Txt } from '@/ui';

import type { Account, GroupSection } from './accounts';
import { ACCOUNTS } from './words';

const useStyles = makeStyles((theme) => ({
  group: {
    minHeight: theme.phone.size.touch,
    paddingHorizontal: theme.space[4],
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space[3],
  },
  groupName: { flex: 1 },
  provider: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space[2],
    paddingLeft: theme.space[4] + INDENT * theme.space[2],
    paddingRight: theme.space[4],
    paddingTop: theme.space[3],
    paddingBottom: theme.space[1],
    borderTopWidth: theme.phone.size.hairline,
    borderTopColor: theme.colors.border,
  },
  flat: { paddingLeft: theme.space[4] },
  providerName: { flex: 1 },
  accounts: { paddingLeft: INDENT * theme.space[2] },
  off: { opacity: theme.phone.opacity.disabled },
  hit: { minHeight: theme.phone.size.touch, minWidth: theme.phone.size.touch, alignItems: 'center', justifyContent: 'center', marginHorizontal: -theme.space[3], marginVertical: -theme.space[2] },
  box: {
    width: theme.space[5],
    height: theme.space[5],
    borderRadius: theme.radius.control,
    borderWidth: theme.phone.size.hairline * 2,
    borderColor: theme.colors.borderStrong,
    alignItems: 'center',
    justifyContent: 'center',
  },
  checked: { backgroundColor: theme.colors.accentStrong, borderColor: theme.colors.accentStrong },
}));
/** How far each level of the tree is indented (in steps of the spacing scale). */
const INDENT = 2;

/** A checkbox's state and what it does: a group's or an account's own switch (AC-324). */
export interface TreeCheck {
  readonly checked: boolean;
  readonly disabled?: boolean;
  /** What a screen reader calls it: the group's or the account's name. */
  readonly label: string;
  readonly onChange: (checked: boolean) => void;
}

/**
 * A checkbox, as on the Mac's accounts tree: a box, ticked
 * or not, and no word beside it saying on or off.
 */
export function Checkbox({ testID, check }: { readonly testID: string; readonly check: TreeCheck }) {
  const styles = useStyles();
  return (
    <Tap
      testID={testID}
      accessibilityRole="checkbox"
      accessibilityLabel={check.label}
      accessibilityState={{ checked: check.checked, disabled: !!check.disabled }}
      disabled={!!check.disabled}
      haptic="selection"
      scales={false}
      onPress={() => check.onChange(!check.checked)}
      style={[styles.hit, check.disabled ? styles.off : null]}
    >
      <View style={[styles.box, check.checked ? styles.checked : null]}>
        {check.checked ? <Icon name="check" size="sm" tone="onAccent" /> : null}
      </View>
    </Tap>
  );
}

export interface AccountTreeProps {
  /** The prefix of every test id: `accounts` on the Accounts screen, `<card>.accounts` in the limit card. */
  readonly testID: string;
  readonly tree: readonly GroupSection[];
  /** False while Personal is the only group: no group row is drawn. */
  readonly grouped: boolean;
  /** A group's checkbox; none, no checkbox. */
  readonly groupCheck?: (group: GroupSection) => TreeCheck | undefined;
  /** The words under a group: why its accounts can't be used. */
  readonly groupNote?: (group: GroupSection) => string | undefined;
  /** One account's row, drawn by the caller inside the tree's indent. */
  readonly renderAccount: (account: Account, at: { readonly group: GroupSection; readonly logo: string; readonly index: number }) => ReactNode;
}

/**
 * The one accounts tree of the phone, as the Mac draws it (account-tree.js): each group with its
 * checkbox, then its providers, then their accounts, each level indented under its parent. The
 * Accounts screen and the usage-limit card's select both draw this, so they look and act the same.
 */
export function AccountTree({ testID, tree, grouped, groupCheck, groupNote, renderAccount }: AccountTreeProps) {
  const styles = useStyles();
  return (
    <>
      {tree.map((group) => {
        const check = grouped ? groupCheck?.(group) : undefined;
        const note = groupNote?.(group);
        return (
          <Section key={group.id} {...(note ? { note, noteTestID: `${testID}.group.${group.id}.note` } : {})}>
            {grouped ? (
              <View testID={`${testID}.group.${group.id}`} style={styles.group}>
                {check ? <Checkbox testID={`${testID}.group.${group.id}.check`} check={check} /> : null}
                <Txt kind="strong" accessibilityRole="header" style={styles.groupName}>
                  {group.name}
                </Txt>
              </View>
            ) : null}
            <View style={group.enabled ? null : styles.off}>
              {group.providers.map((provider) => (
                <View key={provider.id} testID={`${testID}.provider.${group.id}.${provider.id}`}>
                  <View
                    style={[styles.provider, grouped ? null : styles.flat]}
                    accessible
                    accessibilityLabel={`${provider.name}, ${group.name}${provider.accounts.length ? '' : ', ' + ACCOUNTS.noAccounts}`}
                  >
                    <Logo name={provider.logo} />
                    <Txt kind="strong" style={styles.providerName}>
                      {provider.name}
                    </Txt>
                    {provider.accounts.length ? null : (
                      <Txt testID={`${testID}.provider.${group.id}.${provider.id}.empty`} kind="small" tone="muted">
                        {ACCOUNTS.noAccounts}
                      </Txt>
                    )}
                  </View>
                  <View style={grouped ? styles.accounts : null}>
                    {provider.accounts.map((account, index) => renderAccount(account, { group, logo: provider.logo, index }))}
                  </View>
                </View>
              ))}
            </View>
          </Section>
        );
      })}
    </>
  );
}
