import { ScrollView, View } from 'react-native';

import type { AccountGroup } from '@/model';
import { Tap } from '@/motion';
import { Icon, makeStyles, Sheet, Txt } from '@/ui';

const useStyles = makeStyles((theme) => ({
  list: { paddingHorizontal: theme.space[4], paddingBottom: theme.space[4] },
  head: { paddingTop: theme.space[3], paddingBottom: theme.space[1] },
  row: { minHeight: theme.phone.size.touch, flexDirection: 'row', alignItems: 'center', gap: theme.space[3] },
  indent: { paddingLeft: theme.space[6] },
  texts: { flex: 1, minWidth: 0 },
  off: { opacity: theme.phone.opacity.disabled },
}));

/** One account a pick may tick. */
export interface PickAccount {
  readonly id: string;
  readonly name: string;
  readonly groupId: string;
  readonly usable: boolean;
  readonly why?: string;
  /** Always ticked and can't be unticked: the account a task started on. */
  readonly fixed?: boolean;
}

export interface AccountPickSheetProps {
  readonly testID: string;
  readonly open: boolean;
  readonly title: string;
  readonly onClose: () => void;
  readonly groups: readonly AccountGroup[];
  readonly accounts: readonly PickAccount[];
  /** The groups ticked whole. */
  readonly checkedGroups: readonly string[];
  /** Single accounts ticked outside the whole groups (null: every account of the ticked groups). */
  readonly checkedAccounts: readonly string[] | null;
  /** A group that can't be unticked: the one a task started in. */
  readonly fixedGroup?: string;
  readonly onChange: (groups: readonly string[], accounts: readonly string[] | null) => void;
  readonly watch: boolean;
}

/**
 * A checkbox for each group and, under it, each of its accounts (AC-321, AC-326): Overseer's "Use"
 * on the Overseer screen, and a task's allowed groups and accounts in its More menu. A group or an
 * account that is off is unchecked, dimmed and can't be checked; no word says "off" beside it.
 */
export function AccountPickSheet({ testID, open, title, onClose, groups, accounts, checkedGroups, checkedAccounts, fixedGroup, onChange, watch }: AccountPickSheetProps) {
  const styles = useStyles();
  const row = (id: string, label: string, checked: boolean, disabled: boolean, hint: string | undefined, onPress: () => void, indent: boolean) => (
    <Tap
      key={id}
      testID={`${testID}.${id}`}
      accessibilityRole="checkbox"
      accessibilityLabel={hint ? `${label}, ${hint}` : label}
      accessibilityState={{ checked, disabled }}
      disabled={disabled || watch}
      haptic="selection"
      scales={false}
      onPress={onPress}
      style={[styles.row, indent ? styles.indent : null, disabled ? styles.off : null]}
    >
      <Icon name={checked ? 'pass-filled' : 'circle-large-outline'} size="md" tone={checked ? 'accent' : 'muted'} />
      <View style={styles.texts}>
        <Txt kind="body" numberOfLines={1}>{label}</Txt>
      </View>
      {hint ? <Txt kind="small" tone="muted">{hint}</Txt> : null}
    </Tap>
  );
  return (
    <Sheet testID={testID} open={open} onClose={onClose} title={title}>
      <ScrollView style={styles.list}>
        {groups.map((g) => {
          const whole = g.enabled && checkedGroups.includes(g.id);
          const mine = accounts.filter((a) => a.groupId === g.id);
          return (
            <View key={g.id}>
              {row(`group.${g.id}`, g.name, whole, !g.enabled || g.id === fixedGroup, undefined, () => {
                const next = whole ? checkedGroups.filter((x) => x !== g.id) : [...checkedGroups, g.id];
                onChange(next, checkedAccounts ? checkedAccounts.filter((a) => !mine.some((m) => m.id === a)) : null);
              }, false)}
              {g.enabled
                ? mine.map((a) => {
                    const single = !whole && (checkedAccounts ?? []).includes(a.id);
                    return row(`account.${a.id}`, a.name, whole || single || !!a.fixed, whole || !a.usable || !!a.fixed, !a.usable ? a.why : undefined, () => {
                      const held = checkedAccounts ?? [];
                      onChange(checkedGroups, single ? held.filter((x) => x !== a.id) : [...held, a.id]);
                    }, true);
                  })
                : null}
            </View>
          );
        })}
      </ScrollView>
    </Sheet>
  );
}
