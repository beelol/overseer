import type { conversation } from '@/model';

/** A conflict between two agents, as Overseer's conversation carries it (AC-199). */
export type ConflictCard = {
  readonly kind: 'conflict';
  readonly id: string;
  readonly state: string;
  readonly run_a: string;
  readonly run_b: string;
  readonly title_a?: string;
  readonly title_b?: string;
  readonly default_keeper?: string;
};
export type Message = { readonly id: string; readonly seq?: number; readonly ts?: number; readonly source: string; readonly surface?: string | null; readonly text: string; readonly card?: ConflictCard | null };
export type Proposal = { readonly id: string; readonly ts?: number; readonly lines?: readonly string[]; readonly state: string; readonly result?: string | null };
export type Snapshot = { readonly id: string; readonly messages: readonly Message[]; readonly proposals: readonly Proposal[]; readonly cards?: readonly Proposal[] };

/** One thing on the Overseer page, in the order it happened. */
export type Item =
  /** The owner's message, from any surface: the bubble on the right, as in an agent's chat. */
  | { readonly kind: 'owner'; readonly key: string; readonly row: conversation.UserRow }
  /** Overseer's reply, on the left; `avatar` on the last of consecutive replies, as a texting app does. */
  | { readonly kind: 'overseer'; readonly key: string; readonly row: conversation.MessageRow; readonly avatar: boolean }
  /** A conflict between agents, a card with its actions. */
  | { readonly kind: 'conflict'; readonly key: string; readonly message: Message; readonly card: ConflictCard }
  /** A proposal, a card with Yes and No while it is open. */
  | { readonly kind: 'proposal'; readonly key: string; readonly proposal: Proposal };

const base = (key: string, seq: number) => ({ key, depth: 0, turn: 0, turnNumber: 0, run: 'overseer', parent: '', seq });

/**
 * The page's items: messages, conflicts and proposals together, by when they happened (proposals
 * were listed after every message before, so the newest message was not the last thing shown).
 * A proposal listed both as open and as answered is shown once.
 */
export function timeline(snapshot: Snapshot | null): readonly Item[] {
  if (snapshot === null) return [];
  type Dated = { readonly at: number; readonly order: number; readonly item: Item };
  const dated: Dated[] = [];
  let order = 0;
  const atOf = (ts: number | undefined): number => (typeof ts === 'number' && Number.isFinite(ts) ? ts : Number.MAX_SAFE_INTEGER);
  snapshot.messages.forEach((message, index) => {
    const at = atOf(message.ts);
    const seq = message.seq ?? index;
    const key = `overseer.message.${message.id}`;
    if (message.card?.kind === 'conflict') dated.push({ at, order: order++, item: { kind: 'conflict', key, message, card: message.card } });
    else if (message.source === 'owner') {
      const label = message.surface === 'phone' ? 'You · phone' : 'You';
      dated.push({ at, order: order++, item: { kind: 'owner', key, row: { ...base(key, seq), kind: 'user', label, text: message.text, sent: 'sent', requestId: null } } });
    } else dated.push({ at, order: order++, item: { kind: 'overseer', key, row: { ...base(key, seq), kind: 'message', role: 'assistant', label: 'Overseer', text: message.text, markdown: true }, avatar: true } });
  });
  const seen = new Set<string>();
  for (const proposal of [...(snapshot.cards ?? []), ...snapshot.proposals]) {
    if (seen.has(proposal.id)) continue;
    seen.add(proposal.id);
    dated.push({ at: atOf(proposal.ts), order: order++, item: { kind: 'proposal', key: `overseer.proposal.${proposal.id}`, proposal } });
  }
  dated.sort((a, b) => a.at - b.at || a.order - b.order);
  const items = dated.map((d) => d.item);
  return items.map((item, index) => (item.kind === 'overseer' ? { ...item, avatar: items[index + 1]?.kind !== 'overseer' } : item));
}
