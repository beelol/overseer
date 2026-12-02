import { useMemo } from 'react';
import { View } from 'react-native';

import { agents } from '@/model';
import { Tap } from '@/motion';
import { useSessionValue } from '@/session';
import { makeStyles, Txt, useMinute } from '@/ui';

import { listed } from '../agents/useAgentsList';

const NO_SEEN: Record<string, number> = {};

export interface AgentsCount {
  /** Agents waiting for the owner's answer: a permission or a question. */
  readonly needs: number;
  /** Agents still going. */
  readonly active: number;
}

/**
 * What the Agents button counts: the agents that need the owner, as the list's Needs you counts
 * them but without Overseer's own decisions (they are on the page the button sits on), and the
 * agents still going.
 */
export function agentsCount(state: Parameters<typeof agents.counts>[0], now: number): AgentsCount {
  const needs = agents.needsYou(state, { now, seen: NO_SEEN }).filter((item) => item.run_id !== 'overseer').length;
  return { needs, active: agents.counts(state, { now, seen: NO_SEEN }).active };
}

/** What the button says aloud and shows: who needs the owner first, else who is going. */
export function agentsLabel({ needs, active }: AgentsCount): { readonly count: number | null; readonly spoken: string; readonly needs: boolean } {
  if (needs > 0) return { count: needs, spoken: `Agents, ${needs} need${needs === 1 ? 's' : ''} you`, needs: true };
  if (active > 0) return { count: active, spoken: `Agents, ${active} active`, needs: false };
  return { count: null, spoken: 'Agents', needs: false };
}

const useStyles = makeStyles((theme) => ({
  button: {
    minHeight: theme.phone.size.touch,
    paddingHorizontal: theme.space[2],
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space[2],
  },
  count: {
    minWidth: theme.space[6],
    paddingHorizontal: theme.space[2],
    paddingVertical: theme.space[1],
    borderRadius: theme.radius.pill,
    alignItems: 'center',
    backgroundColor: theme.colors.raised2,
    borderWidth: theme.phone.size.hairline,
    borderColor: theme.colors.borderStrong,
  },
  needs: { backgroundColor: theme.colors.accentStrong, borderColor: theme.colors.accentStrong },
}));

/**
 * Overseer's way to the agents list, at the top right: "Agents" with how many need the owner, or
 * how many are going when none does.
 */
export function AgentsButton({ onPress }: { readonly onPress: () => void }) {
  const styles = useStyles();
  const state = useSessionValue(listed);
  const now = useMinute();
  const said = useMemo(() => agentsLabel(agentsCount(state, now)), [state, now]);
  return (
    <Tap testID="overseer.agents" accessibilityLabel={said.spoken} haptic="selection" onPress={onPress} style={styles.button}>
      <Txt kind="label" numberOfLines={1}>
        Agents
      </Txt>
      {said.count !== null ? (
        <View testID={said.needs ? 'overseer.agents.needs' : 'overseer.agents.active'} style={[styles.count, said.needs ? styles.needs : null]}>
          <Txt testID="overseer.agents.count" kind="small" tone={said.needs ? 'onAccent' : 'muted'}>
            {said.count}
          </Txt>
        </View>
      ) : null}
    </Tap>
  );
}
