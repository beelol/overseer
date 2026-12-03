import { useMemo } from 'react';
import { View } from 'react-native';

import { agents, text, type conversation } from '@/model';
import { Tap } from '@/motion';
import { Button, ContinuityMark, Icon, makeStyles, Txt, type TxtTone } from '@/ui';

import { useSession, useSessionValue } from '@/session';

import { useRowActions } from '../actions';
import { LimitControls } from '../LimitControls';
import { iconOf } from '../icons';
import { Markdown } from '../Markdown';
import { useOpen } from '../open';

const useStyles = makeStyles((theme) => ({
  fold: { flexDirection: 'row', alignItems: 'center', gap: theme.space[2], minHeight: theme.space[8] },
  thought: { paddingLeft: theme.space[6], paddingTop: theme.space[1] },
  quiet: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', columnGap: theme.space[3], rowGap: theme.space[1] },
  mark: { flexDirection: 'row', alignItems: 'center', gap: theme.space[1], flexShrink: 1 },
  words: { flexShrink: 1 },
  error: { alignItems: 'flex-start', gap: theme.space[2], paddingHorizontal: theme.space[4], paddingVertical: theme.space[3], borderRadius: theme.radius.card, borderWidth: theme.phone.size.hairline, borderColor: theme.colors.red, backgroundColor: theme.colors.raised },
  errorHead: { flexDirection: 'row', alignItems: 'center', gap: theme.space[2] },
  output: { paddingHorizontal: theme.space[3], paddingVertical: theme.space[2], borderRadius: theme.radius.control, backgroundColor: theme.colors.raised },
  // Continuity's card for an account switch, as the Mac's chat draws it (chat.css .switch-card).
  switchCard: { alignSelf: 'flex-start', maxWidth: '100%', gap: theme.space[1], paddingHorizontal: theme.space[3], paddingVertical: theme.space[2], borderRadius: theme.radius.card, borderWidth: theme.phone.size.hairline, borderColor: theme.colors.borderStrong, backgroundColor: theme.colors.raised },
  switchHead: { flexDirection: 'row', alignItems: 'center', gap: theme.space[2] },
  switchLine: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: theme.space[1] },
  switchAccount: { flexDirection: 'row', alignItems: 'center', gap: theme.space[1], flexShrink: 1 },
}));

/**
 * An account switch (AC-318): one card in Continuity's colors, as on the Mac.
 * Continuity's mark and "Continuity", then "Switched this agent to" the account's logo and name;
 * from which account and why are its words for a screen reader (the Mac's tooltip).
 */
function SwitchCard({ id, row, to }: { readonly id: string; readonly row: conversation.NoteRow; readonly to: { readonly account: string; readonly harness: string } }) {
  const styles = useStyles();
  const t = text.TEXT.conversation;
  return (
    <View testID={id} accessible accessibilityRole="text" accessibilityLabel={`${t.continuity}. ${row.tooltip || row.text}`} style={styles.switchCard}>
      <View style={styles.switchHead}>
        <ContinuityMark size={16} />
        <Txt testID={`${id}.title`} kind="strong" tone="accent">{t.continuity}</Txt>
      </View>
      <View style={styles.switchLine}>
        <Txt kind="small" tone="muted">{t.switchedTo}</Txt>
        <View style={styles.switchAccount}>
          {to.harness ? <Icon name={agents.iconForHarness(to.harness)} size="sm" tone="muted" /> : null}
          <Txt testID={`${id}.account`} kind="label" numberOfLines={1} style={styles.words}>{to.account}</Txt>
        </View>
      </View>
    </View>
  );
}

/**
 * A Notice card, as the Mac's chat draws a run that ended outside a turn
 * (notice-card.js, chat.css .notice-card): its kind's mark and title, then the first line of why
 * it ended, muted; all of why is its words for a screen reader (the Mac's tooltip).
 */
function NoticeCard({ id, row, notice }: { readonly id: string; readonly row: conversation.NoteRow; readonly notice: NonNullable<conversation.NoteRow['notice']> }) {
  const styles = useStyles();
  return (
    <View testID={id} accessible accessibilityRole="text" accessibilityLabel={[row.text, row.tooltip || notice.body].filter(Boolean).join('. ')} style={styles.switchCard}>
      <View style={styles.switchHead}>
        {row.icon ? <Icon name={iconOf(row.icon)} size="sm" tone={notice.kind === 'failed' ? 'red' : 'muted'} /> : null}
        <Txt testID={`${id}.title`} kind="strong" style={styles.words}>{row.text}</Txt>
      </View>
      {notice.body ? (
        <Txt testID={`${id}.line`} kind="small" tone="muted">
          {notice.body}
        </Txt>
      ) : null}
    </View>
  );
}

/** What the agent said, as formatted text; what a program printed, as it printed it. */
export function Message({ id, row }: { readonly id: string; readonly row: conversation.MessageRow }) {
  const styles = useStyles();
  const actions = useRowActions();
  const blocks = useMemo(() => (row.markdown ? actions.markdownOf(row) : null), [actions, row]);
  if (blocks !== null) {
    return (
      <View testID={id} accessibilityLabel={row.label}>
        <Markdown id={`${id}.md`} blocks={blocks} />
      </View>
    );
  }
  const printed = row.role === 'stdout' || row.role === 'stderr';
  return (
    <View testID={id} accessibilityLabel={row.label} style={printed ? styles.output : null}>
      <Txt kind={printed ? 'mono' : 'body'} tone={row.role === 'stderr' ? 'red' : 'text'}>
        {row.text}
      </Txt>
    </View>
  );
}

/** A thought or a plan: one line until it is opened. */
export function Thinking({ id, row }: { readonly id: string; readonly row: conversation.ThinkingRow }) {
  const styles = useStyles();
  const actions = useRowActions();
  const [open, toggle] = useOpen(row.key);
  const blocks = useMemo(() => (open ? actions.markdownOf(row) : null), [actions, row, open]);
  return (
    <View>
      <Tap testID={id} accessibilityLabel={row.label} accessibilityState={{ expanded: open }} haptic="selection" scales={false} onPress={toggle} style={styles.fold}>
        <Icon name={iconOf(row.icon, 'lightbulb')} size="md" tone="muted" />
        <Txt kind="label" tone="muted">
          {row.label}
        </Txt>
        <Icon name={open ? 'chevron-down' : 'chevron-right'} size="sm" tone="faint" />
      </Tap>
      {blocks !== null ? (
        <View testID={`${id}.text`} style={styles.thought}>
          <Markdown id={`${id}.md`} blocks={blocks} tone="muted" />
        </View>
      ) : null}
    </View>
  );
}

/** A quiet line that opens: what Overseer added to the agent's prompt, shown on a tap. */
function OpeningNote({ id, row, detail }: { readonly id: string; readonly row: conversation.NoteRow; readonly detail: string }) {
  const styles = useStyles();
  const [open, toggle] = useOpen(row.key);
  return (
    <View>
      <Tap testID={id} accessibilityLabel={row.text} accessibilityState={{ expanded: open }} haptic="selection" scales={false} onPress={toggle} style={styles.mark}>
        {row.icon ? <Icon name={iconOf(row.icon)} size="sm" tone="muted" /> : null}
        <Txt kind="small" tone="muted" style={styles.words}>
          {row.text}
        </Txt>
      </Tap>
      {open ? (
        <Txt testID={`${id}.detail`} kind="small" tone="muted" style={styles.thought}>
          {detail}
        </Txt>
      ) : null}
    </View>
  );
}

/** A quiet line: how a run ended outside a turn, what was done from a phone, what Overseer or Continuity did. */
export function Note({ id, row }: { readonly id: string; readonly row: conversation.NoteRow }) {
  const styles = useStyles();
  const actions = useRowActions();
  const tone: TxtTone = row.status === 'failed' || row.status === 'disconnected' ? 'red' : 'muted';
  const link = row.link;
  if (row.detail !== undefined) return <OpeningNote id={id} row={row} detail={row.detail} />;
  if (row.switchTo) return <SwitchCard id={id} row={row} to={row.switchTo} />;
  if (row.notice) return <NoticeCard id={id} row={row} notice={row.notice} />;
  const line = (
    <View testID={id} accessible accessibilityLabel={[row.text, row.tooltip].filter(Boolean).join(', ')} style={styles.mark}>
      {row.icon ? <Icon name={iconOf(row.icon)} size="sm" tone={tone} /> : null}
      <Txt kind="small" tone={tone} style={styles.words}>
        {row.text}
      </Txt>
    </View>
  );
  if (!link) return line;
  // A handoff names the other agent: one tap opens it.
  return (
    <View style={styles.quiet}>
      {line}
      <Button testID={`${id}.link`} label={link.label} kind="quiet" haptic="selection" onPress={() => actions.openAgent(link.runId)} />
    </View>
  );
}

/** The end of a turn: how it ended, how long it took, tokens and cost. */
export function Footer({ id, row }: { readonly id: string; readonly row: conversation.FooterRow }) {
  const styles = useStyles();
  if (!row.text && !row.duration && !row.usage) return null;
  const tone: TxtTone = row.state === 'fail' ? 'red' : 'muted';
  return (
    <View testID={id} accessible accessibilityLabel={[row.text, row.duration, row.usageDetail || row.usage].filter(Boolean).join(', ')} style={styles.quiet}>
      {row.text ? (
        <View style={styles.mark}>
          {row.icon ? <Icon name={iconOf(row.icon)} size="sm" tone={row.state === 'ok' ? 'green' : tone} /> : null}
          <Txt testID={`${id}.state`} kind="small" tone={tone} style={styles.words}>
            {row.text}
          </Txt>
        </View>
      ) : null}
      {row.duration ? (
        <Txt testID={`${id}.time`} kind="small" tone="muted">
          {row.duration}
        </Txt>
      ) : null}
      {row.usage ? (
        <Txt testID={`${id}.usage`} kind="small" tone="muted">
          {row.usage}
        </Txt>
      ) : null}
    </View>
  );
}

/** An error, in the agent's words. Signed out: the way to the accounts. */
export function Failure({ id, row }: { readonly id: string; readonly row: conversation.ErrorRow }) {
  const styles = useStyles();
  const actions = useRowActions();
  const session = useSession();
  const watch = useSessionValue((x) => x.scope === 'watch');
  return (
    <View testID={id} accessibilityRole="alert" style={styles.error}>
      <View style={styles.errorHead}>
        <Icon name={iconOf(row.icon, 'error')} size="md" tone="red" />
        <Txt kind="strong" tone="red">
          {row.title}
        </Txt>
      </View>
      <Txt kind="body">{row.message}</Txt>
      {row.limit ? <LimitControls id={`${id}.limit`} offer={row.limit} watch={watch}
        onAction={(action, extra) => { if (row.limit) actions.limitAction(row.limit.run, action, extra); }}
        onCheck={(kind, target, enabled) => void session.request(kind === 'group' ? 'account_group.set_enabled' : 'account.set_enabled', { id: target, enabled }).catch(() => undefined)} /> : null}
      {row.signIn ? <Button testID={`${id}.signin`} label={text.TEXT.conversation.signInAgain} accessibilityLabel={text.TEXT.conversation.signInAgainLabel} haptic="selection" onPress={actions.signIn} /> : null}
    </View>
  );
}
