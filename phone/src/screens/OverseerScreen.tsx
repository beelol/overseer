import { useRouter } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ScrollView, TextInput, View, type NativeScrollEvent, type NativeSyntheticEvent } from 'react-native';

import { markdown, store } from '@/model';
import { Tap } from '@/motion';
import { routes } from '@/routes';
import { useSession, useSessionValue } from '@/session';
import { useTheme } from '@/theme';
import { Button, Chip, DoorMark, Icon, makeStyles, MAX_TEXT_SCALE, OverseerAvatar, Screen, Txt, WatchOnlyLine } from '@/ui';

import { AccountPickSheet } from './accounts/AccountPickSheet';
import { pickLabel, pickName } from './accounts/accounts';

import { readStored, useStore, writeStored } from './agents/stored';
import { ActionsProvider, type RowActions } from './conversation/actions';
import { Message } from './conversation/rows/TextRows';
import { UserBubble } from './conversation/rows/UserBubble';
import { AgentsButton } from './overseer/AgentsButton';
import { PermissionSheet } from './permission/PermissionSheet';
import { permissionIcon, PERMISSION_WORDS, usePermission } from './permission/usePermission';
import { timeline, type ConflictCard, type Item, type Snapshot } from './overseer/timeline';

/**
 * The conversation as the Mac last sent it, kept so the first screen opens on it before the Mac
 * answers (cache first). It belongs to one pairing: another pairing never shows it.
 */
type Kept = { conversation: { device: string; snapshot: Snapshot } | null };
/** How many of the last messages are kept for the next launch. */
const KEPT_MESSAGES = 200;

const useStyles = makeStyles((theme) => ({
  content: { padding: theme.space[4], gap: theme.space[3] },
  card: { padding: theme.space[4], borderRadius: theme.radius.card, borderWidth: theme.phone.size.hairline, borderColor: theme.colors.borderStrong, backgroundColor: theme.colors.raised2, gap: theme.space[3] },
  reply: { flexDirection: 'row', alignItems: 'flex-end', gap: theme.space[2] },
  // The reply takes the whole width beside the mark, as an agent's reply does in its chat. Sized
  // by its content instead, a list's items (whose text grows into the room it is given) and the
  // words around them had no room at all and wrapped every word or two.
  replyText: { flex: 1, minWidth: 0 },
  avatarSpace: { width: theme.phone.size.logo.avatar },
  composerRow: { flexDirection: 'row', alignItems: 'flex-end', gap: theme.space[2] },
  grow: { flex: 1 },
  send: { width: theme.phone.size.touch, height: theme.phone.size.touch, borderRadius: theme.radius.pill, alignItems: 'center', justifyContent: 'center', backgroundColor: theme.colors.accentStrong },
  unused: { opacity: theme.phone.opacity.disabled },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space[2] },
  composer: { padding: theme.space[3], gap: theme.space[2] },
  input: { minHeight: theme.phone.size.touch, maxHeight: theme.phone.size.touch * 3, padding: theme.space[3], borderRadius: theme.radius.card, borderWidth: theme.phone.size.hairline, borderColor: theme.colors.border, backgroundColor: theme.colors.raised, color: theme.colors.text, fontSize: theme.font.xl },
  notice: { paddingHorizontal: theme.space[4], paddingTop: theme.space[2] },
  hint: { paddingVertical: theme.space[6], alignItems: 'center' },
  groups: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: theme.space[2] },
}));

/** True when the conversation is scrolled to its end, within `slack` points. */
export function atBottom({ contentOffset, contentSize, layoutMeasurement }: Pick<NativeScrollEvent, 'contentOffset' | 'contentSize' | 'layoutMeasurement'>, slack: number): boolean {
  return contentSize.height - contentOffset.y - layoutMeasurement.height <= slack;
}

const nothing = (): void => undefined;
/** Overseer's messages have no steps, tools or files: only their Markdown is drawn. */
const NO_ROW_ACTIONS: RowActions = {
  rootId: 'overseer',
  toggle: nothing,
  openTool: nothing,
  openFile: nothing,
  answer: nothing,
  retry: nothing,
  remove: nothing,
  cancel: nothing,
  signIn: nothing,
  limitAction: nothing,
  openAgent: nothing,
  markdownOf: () => [],
  arriving: () => false,
};

let requestSequence = 0;
const requestId = (): string => `phone-overseer-${Date.now()}-${++requestSequence}`;

/**
 * Overseer, the app's first screen: the daemon-owned conversation with
 * Overseer, shared with the Mac. The header carries the door's mark and the Agents button, which
 * opens the agents list; the message box is the only thing at the bottom.
 */
export function OverseerScreen() {
  const styles = useStyles();
  const theme = useTheme();
  const router = useRouter();
  const session = useSession();
  const scope = useSessionValue((s) => s.scope);
  const cursor = useSessionValue((s) => s.state.cursor);
  const online = useSessionValue((s) => s.connection === 'online');
  const accountGroups = useSessionValue((s) => s.state.accountGroups);
  const profilesTable = useSessionValue((s) => s.state.profiles);
  // "Use ▾" (AC-321, AC-326): the groups and accounts the tasks Overseer starts may use. The
  // daemon keeps the choice, so the Mac's chip and this one are the same.
  const [picking, setPicking] = useState(false);
  // The permission select (AC-328), as in the Mac's Overseer composer: Overseer's one mode, which
  // the phone changes as the Mac does.
  const permission = usePermission(scope !== 'watch');
  const [choosingMode, setChoosingMode] = useState(false);
  const useNames = useMemo(() => new Map(store.rows(profilesTable).map((p) => [p.id, pickName(p)] as const)), [profilesTable]);
  const setUse = useCallback(
    (groups: readonly string[], accounts: readonly string[] | null) => {
      void session.request('account_group.overseer_use.set', { groups: [...groups], accounts: [...(accounts ?? [])] }).catch(() => undefined);
    },
    [session],
  );
  const device = useSessionValue((s) => s.gateway?.deviceId ?? null);
  const kept = useStore<Kept>('overseer-home');
  const [snapshot, setSnapshot] = useState<Snapshot | null>(() => {
    const stored = readStored(kept, 'conversation', null);
    return stored !== null && device !== null && stored.device === device ? stored.snapshot : null;
  });
  const [draft, setDraft] = useState('');
  const [notice, setNotice] = useState('');
  const generation = useRef(0);
  // The conversation opens on its newest message and follows new ones, as a chat does, until the
  // owner scrolls up to read; back at the bottom, it follows again.
  const scroller = useRef<ScrollView>(null);
  const following = useRef(true);
  const follow = useCallback(() => {
    if (following.current) scroller.current?.scrollToEnd({ animated: false });
  }, []);
  const scrolled = useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      following.current = atBottom(event.nativeEvent, theme.space[10]);
    },
    [theme],
  );

  const load = useCallback(async () => {
    const mine = ++generation.current;
    try {
      const next = (await session.request('overseer.session', {})) as Snapshot;
      if (mine !== generation.current) return;
      setSnapshot(next);
      if (device !== null) writeStored(kept, 'conversation', { device, snapshot: { ...next, messages: next.messages.slice(-KEPT_MESSAGES) } });
    } catch (error) {
      if (mine === generation.current) setNotice(error instanceof Error ? error.message : 'Could not load Overseer.');
    }
  }, [session, device, kept]);

  useEffect(() => {
    if (!online) return;
    const scheduled = setTimeout(() => void load(), 0);
    return () => clearTimeout(scheduled);
  }, [online, cursor, load]);

  const answer = useCallback(
    async (id: string, yes: boolean) => {
      setNotice('');
      try {
        await session.request('overseer.answer', { id, yes }, { requestId: requestId() });
        await load();
      } catch (error) {
        setNotice(error instanceof Error ? error.message : 'Could not answer.');
      }
    },
    [session, load],
  );
  const resolveConflict = useCallback(
    async (card: ConflictCard, how: 'assign' | 'sequence' | 'share' | 'dismiss') => {
      setNotice('');
      try {
        const params: { id: string; how: string; keeper?: string } = { id: card.id, how };
        if (how !== 'dismiss') params.keeper = card.default_keeper ?? card.run_a;
        await session.request('conflict.resolve', params, { requestId: requestId() });
        await load();
      } catch (error) {
        setNotice(error instanceof Error ? error.message : 'Could not resolve the conflict.');
      }
    },
    [session, load],
  );
  const send = useCallback(async () => {
    const text = draft.trim();
    if (!text) return;
    setNotice('');
    // What the owner sends is shown where they look: at the bottom.
    following.current = true;
    try {
      await session.request('overseer.send', { text }, { requestId: requestId() });
      setDraft('');
      await load();
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Could not send.');
    }
  }, [draft, session, load]);

  const openAgents = useCallback(() => router.push(routes.agents), [router]);

  const items = useMemo(() => timeline(snapshot), [snapshot]);
  const nothingYet = snapshot !== null && items.length === 0;
  const canSend = online && draft.trim().length > 0;
  // The agent conversation's own rows draw the messages, so the two chats look alike; their
  // Markdown is Overseer's replies.
  const rowActions = useMemo<RowActions>(() => ({ ...NO_ROW_ACTIONS, markdownOf: (row) => markdown.parse(row.text) }), []);
  return (
    <Screen
      id="overseer"
      title="Overseer"
      back={false}
      mark={<DoorMark testID="overseer.mark" size="title" />}
      actions={<AgentsButton onPress={openAgents} />}
      footer={
        scope === 'watch' ? (
          <WatchOnlyLine />
        ) : (
          <View style={styles.composer}>
            <View testID="overseer.groups" style={styles.groups}>
              {accountGroups.length > 1 ? (
                <Chip testID="overseer.use" icon="account" label={pickLabel(accountGroups, useNames)} accessibilityLabel={`Accounts Overseer may use: ${pickLabel(accountGroups, useNames)}`} onPress={() => setPicking(true)} />
              ) : null}
              <Chip testID="overseer.permission" icon={permissionIcon(permission.mode)} label={permission.label} accessibilityLabel={`${PERMISSION_WORDS.title}: ${permission.label}`} onPress={() => setChoosingMode(true)} />
            </View>
            <PermissionSheet testID="overseer.permission.sheet" open={choosingMode} onClose={() => setChoosingMode(false)} permission={permission} />
            <AccountPickSheet
              testID="overseer.use.sheet"
              open={picking}
              title="Tasks Overseer starts may use"
              onClose={() => setPicking(false)}
              groups={accountGroups}
              accounts={store.rows(profilesTable).map((p) => { const g = accountGroups.find((x) => x.accounts.includes(p.id)) ?? accountGroups.find((x) => x.id === 'personal'); return { id: p.id, name: pickName(p), groupId: g?.id ?? 'personal', usable: !(g?.accounts_off ?? []).includes(p.id) }; })}
              checkedGroups={accountGroups.filter((g) => g.overseer_use).map((g) => g.id)}
              checkedAccounts={accountGroups.flatMap((g) => g.overseer_use_accounts ?? [])}
              onChange={setUse}
              watch={false}
            />
            <View style={styles.composerRow}>
            <View style={styles.grow}>
              <TextInput
                testID="overseer.composer.text"
                accessibilityLabel="Message Overseer"
                value={draft}
                onChangeText={setDraft}
                editable={online}
                multiline
                placeholder="Message Overseer"
                placeholderTextColor={theme.colors.muted}
                selectionColor={theme.colors.accent}
                maxFontSizeMultiplier={MAX_TEXT_SCALE}
                style={styles.input}
              />
            </View>
            {/* Send is the arrow up, as on the Mac's Overseer chat and in an agent's chat. */}
            <Tap testID="overseer.composer.send" accessibilityLabel="Send" disabled={!canSend} haptic="confirm" onPress={() => void send()} style={[styles.send, canSend ? null : styles.unused]}>
              <Icon name="arrow-up" size="lg" tone="onAccent" />
            </Tap>
            </View>
          </View>
        )
      }
    >
      {notice ? <Txt testID="overseer.notice" kind="small" tone="red" accessibilityRole="alert" style={styles.notice}>{notice}</Txt> : null}
      <ScrollView ref={scroller} testID="overseer.conversation" contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled" onContentSizeChange={follow} onLayout={follow} onScroll={scrolled} scrollEventThrottle={theme.motion.duration.fast}>
        {nothingYet ? (
          <View testID="overseer.empty" style={styles.hint}>
            <Txt tone="muted">Ask what your agents are doing, or say what to build.</Txt>
          </View>
        ) : null}
        <ActionsProvider value={rowActions}>
          {items.map((item) => (
            <ItemView key={item.key} item={item} watch={scope === 'watch'} onAnswer={answer} onResolve={resolveConflict} />
          ))}
        </ActionsProvider>
      </ScrollView>
    </Screen>
  );
}

interface ItemProps {
  readonly item: Item;
  readonly watch: boolean;
  readonly onAnswer: (id: string, yes: boolean) => Promise<void>;
  readonly onResolve: (card: ConflictCard, how: 'assign' | 'sequence' | 'share' | 'dismiss') => Promise<void>;
}

/** One thing on the page: the owner's bubble, Overseer's reply with its mark, or a card. */
function ItemView({ item, watch, onAnswer, onResolve }: ItemProps) {
  const styles = useStyles();
  switch (item.kind) {
    case 'owner':
      return <UserBubble id={item.key} row={item.row} held={false} watch={watch} />;
    case 'overseer':
      return (
        <View style={styles.reply}>
          {item.avatar ? <OverseerAvatar testID={`${item.key}.avatar`} /> : <View style={styles.avatarSpace} />}
          <View testID={`${item.key}.reply`} style={styles.replyText}>
            <Message id={item.key} row={item.row} />
          </View>
        </View>
      );
    case 'conflict': {
      const { card, message } = item;
      const keeper = card.default_keeper ?? card.run_a;
      const keeperTitle = keeper === card.run_b ? card.title_b : card.title_a;
      return (
        <View testID={item.key} style={styles.card}>
          <Txt>{message.text}</Txt>
          {card.state === 'open' && !watch ? (
            <View style={styles.actions}>
              <Button testID={`overseer.conflict.${card.id}.assign`} label={`Assign to ${keeperTitle ?? 'agent'}`} kind="primary" onPress={() => void onResolve(card, 'assign')} />
              <Button testID={`overseer.conflict.${card.id}.sequence`} label={`${keeperTitle ?? 'Agent'} first`} onPress={() => void onResolve(card, 'sequence')} />
              <Button testID={`overseer.conflict.${card.id}.share`} label={`Share ${keeperTitle ?? 'work'}`} onPress={() => void onResolve(card, 'share')} />
              <Button testID={`overseer.conflict.${card.id}.dismiss`} label="Dismiss" onPress={() => void onResolve(card, 'dismiss')} />
            </View>
          ) : null}
        </View>
      );
    }
    case 'proposal': {
      const { proposal } = item;
      return (
        <View testID={item.key} style={styles.card}>
          {(proposal.lines ?? []).map((line) => (
            <Txt key={line}>{line}</Txt>
          ))}
          {proposal.result ? (
            <Txt kind="small" tone="muted">
              {proposal.result}
            </Txt>
          ) : null}
          {proposal.state === 'open' && !watch ? (
            <View style={styles.actions}>
              <Button testID={`overseer.proposal.${proposal.id}.yes`} label="Yes" kind="primary" onPress={() => void onAnswer(proposal.id, true)} />
              <Button testID={`overseer.proposal.${proposal.id}.no`} label="No" onPress={() => void onAnswer(proposal.id, false)} />
            </View>
          ) : null}
        </View>
      );
    }
  }
}
