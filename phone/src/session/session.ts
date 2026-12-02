import type { ConnectionState, OutboxEntry } from '@/core';
import { conversation as conversations, store, type DaemonEvent } from '@/model';
import type { SyncStore } from '@/platform';
import type { PhoneMethod, Params, Result, State } from '@/protocol';

import type { Connection, ConversationSnapshot, NotificationSwitches, Scope, SessionSnapshot } from './types';

/** What the session keeps on the phone between launches, besides what the connection keeps. */
export type SessionCache = {
  /** This phone's notification switches as the Mac last told them, as JSON. */
  switches: string;
  /** The daemon's state as the phone last knew it, in the daemon's own shape, as JSON. */
  state: string;
  /** When that state was last confirmed by the Mac. */
  stateAt: number;
  /** A change of the switches the Mac has not had yet, as JSON (`setNotificationsSoon`). */
  owedSwitches: string;
};

type NotificationChange = Params<'device.notifications'>;

/** Errors that say the Mac never answered: the change is still owed. */
const NOT_ANSWERED = new Set(['not_connected', 'connection_lost', 'request_timeout', 'closed', 'idle', 'unpaired']);

export interface SessionDeps {
  readonly connection: Connection;
  readonly cache: SyncStore<SessionCache>;
  readonly now: () => number;
  /**
   * Runs `callback` before the next frame is drawn and returns a way to cancel it.
   * Events are applied in one batch per frame, so a fast stream never draws more often than
   * the screen can show.
   */
  readonly nextFrame: (callback: () => void) => () => void;
  /** The least time between two writes of the cache, in milliseconds. */
  readonly cacheEveryMs?: number;
  /** Told, no more often than the cache is written, how the stream of events has arrived. */
  readonly onStream?: (stream: StreamStats) => void;
  /**
   * Told how long a line took from the Mac to the phone's display: from the moment the daemon
   * stamped the event to the frame that shows it, in milliseconds. News only, never history.
   */
  readonly onDelay?: (ms: number) => void;
  /**
   * The stores the screens fill with what they learn from the Mac (which agents were opened,
   * which repositories it offered, drafts). Emptied when the Mac is forgotten, so a revoked or
   * forgotten phone holds nothing of it.
   */
  readonly learned?: readonly Learned[];
  /** Told after the Mac is forgotten and every store is emptied: the app removes the rest. */
  readonly onForgotten?: () => void;
  readonly log?: (message: string) => void;
}

/** A store of what the phone learned from the Mac: what a `SyncStore` offers for emptying it. */
export interface Learned {
  keys(): readonly string[];
  delete(key: string): void;
}

/**
 * How the Mac's events arrived at this phone: every event once and in order means no gaps and
 * no duplicates, whatever happened to the connection in between (AC-121).
 */
export interface StreamStats {
  /** Events received since the app started. */
  readonly count: number;
  /** The sequence number of the newest event received. */
  readonly last: number;
  /** Times an event did not follow the one before it. */
  readonly gaps: number;
  /** Events that arrived although the phone had them already. */
  readonly duplicates: number;
  /** Times the Mac no longer had what the phone missed, and the state was loaded again. */
  readonly truncated: number;
}

type PhoneState = store.PhoneState;
type Listener = () => void;

/** How long a conversation nobody looks at is kept: going back and forth does not load twice. */
const KEEP_CLOSED_MS = 30_000;
const HISTORY_PAGE = 5000;
const HISTORY_PAGES = 20;

interface OpenConversation {
  snapshot: ConversationSnapshot;
  readonly listeners: Set<Listener>;
  /** Events that arrived while the history was still loading. */
  waiting: DaemonEvent[];
  generation: number;
}

/**
 * The app's one connection to Overseer: the phone's copy of the daemon's state, kept current
 * from events, and the conversations that are open. Screens read snapshots and subscribe; they
 * never talk to the connection themselves except to send a request.
 */
export class Session {
  private snapshot: SessionSnapshot;
  private readonly modsListeners = new Set<{ runId: string; listener: Listener }>();
  private readonly listeners = new Set<Listener>();
  private readonly open = new Map<string, OpenConversation>();
  private pending: DaemonEvent[] = [];
  private cancelFrame: (() => void) | null = null;
  private readonly subscriptions: (() => void)[] = [];
  private cacheWrittenAt = 0;
  private cacheTimer: ReturnType<typeof setTimeout> | null = null;
  private loadGeneration = 0;
  private nativeCursor = 0;
  private nativeReset = false;
  private nativeReloadScheduled = false;
  private nativeDirtyGeneration = 0;
  private started = false;
  private readonly closing = new Set<ReturnType<typeof setTimeout>>();
  private stream: StreamStats = { count: 0, last: 0, gaps: 0, duplicates: 0, truncated: 0 };
  /** When the daemon stamped the lines that are news and not yet on the display. */
  private fresh: number[] = [];
  private switches: NotificationSwitches = NOT_YET;
  /** A change of the switches the Mac has not had yet. */
  private owed: NotificationChange | null = null;

  constructor(private readonly deps: SessionDeps) {
    const cached = readCache(deps.cache);
    this.switches = readSwitches(deps.cache);
    this.owed = readOwed(deps.cache);
    this.snapshot = {
      ready: false,
      connection: deps.connection.state,
      paired: false,
      gateway: null,
      scope: null,
      lastContact: null,
      state: cached ? store.load(cached.state) : store.EMPTY,
      stateAt: cached?.stateAt ?? null,
      fromCache: cached !== null,
      nativeRequestsCurrent: false,
      nativeRequestCursor: 0,
      nativeRequestEpoch: 0,
      historyLost: false,
      outbox: [],
      macNotifications: true,
      notifications: this.switches,
    };
  }

  getSnapshot = (): SessionSnapshot => this.snapshot;

  subscribe = (listener: Listener): (() => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };

  /**
   * Invalidates a read-only Mods view once per event batch: every library/binding change,
   * or a recorded outcome for this run. No event body or private mod text is forwarded or
   * retained, and no timestamp/model/role is used to infer applicability.
   */
  subscribeMods(runId: string, listener: Listener): () => void {
    const entry = { runId, listener };
    this.modsListeners.add(entry);
    return () => void this.modsListeners.delete(entry);
  }

  /** Reads what the phone stored and connects. Resolves when the stored pairing has been read. */
  async start(): Promise<void> {
    if (this.started) return;
    this.started = true;
    const c = this.deps.connection;
    this.subscriptions.push(
      c.on('state', (state) => this.onConnection(state)),
      c.on('event', (event, info) => this.onEvent(event, info)),
      c.on('truncated', () => this.onTruncated()),
      c.on('outbox', () => this.update({ outbox: c.outbox() })),
      c.on('paired', () => this.readConnection()),
      c.on('forgotten', () => this.onForgotten()),
    );
    await c.start();
    // What arrives next must follow what the phone had when it was last open.
    this.stream = { ...this.stream, last: c.cursor };
    this.readConnection();
    this.update({ ready: true });
  }

  async stop(): Promise<void> {
    for (const off of this.subscriptions.splice(0)) off();
    for (const timer of this.closing) clearTimeout(timer);
    this.closing.clear();
    if (this.cacheTimer !== null) {
      clearTimeout(this.cacheTimer);
      this.cacheTimer = null;
    }
    this.cancelFrame?.();
    this.cancelFrame = null;
    this.flush();
    this.writeCache(true);
    this.started = false;
    await this.deps.connection.stop();
  }

  /** The app came to the front, or the network changed: try at once. */
  wake(): void {
    this.deps.connection.wake();
  }

  /** The app left the screen: what is known is stored now. */
  background(): void {
    this.flush();
    this.writeCache(true);
  }

  async pair(code: string, deviceName: string, platform: string): Promise<void> {
    await this.deps.connection.pair(code, deviceName, platform);
    this.readConnection();
  }

  async forget(): Promise<void> {
    await this.deps.connection.forget();
  }

  request<M extends PhoneMethod>(method: M, params: Params<M>, options?: { timeoutMs?: number; requestId?: string }): Promise<Result<M>> {
    return this.deps.connection.request(method, params, options);
  }

  dismiss(requestId: string): void {
    this.deps.connection.dismiss(requestId);
    this.update({ outbox: this.deps.connection.outbox() });
  }

  /**
   * This phone's notification switches, as the Mac last told them. Every kind is on until the
   * Mac said otherwise.
   */
  notificationSettings(): NotificationSwitches {
    return this.switches;
  }

  /** Changes this phone's switches on the Mac. What the Mac answers is what holds. */
  async setNotifications(change: { enabled?: boolean; show_text?: boolean; kinds?: Partial<NotificationSwitches['kinds']> }): Promise<NotificationSwitches> {
    const before = this.switches;
    // Shown at once; put back if the Mac refused.
    this.setSwitches({ ...before, ...(change.enabled === undefined ? {} : { enabled: change.enabled }), ...(change.show_text === undefined ? {} : { show_text: change.show_text }), kinds: { ...before.kinds, ...change.kinds } });
    try {
      const answered = await this.request('device.notifications', change);
      this.setSwitches(switchesOf(answered));
    } catch (error) {
      this.setSwitches(before);
      throw error;
    }
    return this.switches;
  }

  /**
   * A change the owner made that must reach the Mac, now or at the next connection: right after
   * pairing the first connection is still being made, and the app may be closed before it is.
   * It is shown at once, kept on the phone, and sent every time the phone connects until the
   * Mac has answered it.
   */
  async setNotificationsSoon(change: NotificationChange): Promise<void> {
    const owed = mergeChange(readOwed(this.deps.cache), change);
    try {
      this.deps.cache.set('owedSwitches', JSON.stringify(owed));
    } catch {
      // Kept for this launch only.
    }
    this.owed = owed;
    this.setSwitches(applyChange(this.switches, change));
    if (this.deps.connection.state === 'online') await this.payOwed();
  }

  /** Sends what the Mac has not had yet. A change made meanwhile stays owed. */
  private async payOwed(): Promise<void> {
    const owed = this.owed;
    if (!owed) return;
    try {
      const answered = await this.request('device.notifications', owed);
      if (this.owed === owed) this.clearOwed();
      this.setSwitches(this.owed ? applyChange(switchesOf(answered), this.owed) : switchesOf(answered));
    } catch (error) {
      const code = (error as { code?: unknown } | null)?.code;
      // The Mac refused it: asking again would be refused again.
      if (!(typeof code === 'string' && NOT_ANSWERED.has(code)) && this.owed === owed) this.clearOwed();
    }
  }

  private clearOwed(): void {
    this.owed = null;
    try {
      this.deps.cache.delete('owedSwitches');
    } catch {
      // Nothing is owed in this launch; a stale copy is answered again, harmlessly.
    }
  }

  private setSwitches(next: NotificationSwitches): void {
    this.switches = next;
    this.update({ notifications: next });
    try {
      this.deps.cache.set('switches', JSON.stringify(next));
    } catch {
      // Shown from the Mac's answer at the next connection.
    }
  }

  /** Loads the daemon's state again. The screens' pull to refresh. */
  async reload(): Promise<void> {
    await this.loadState();
  }

  // ------------------------------------------------------------------ conversations

  conversation(runId: string): { getSnapshot: () => ConversationSnapshot; subscribe: (listener: Listener) => () => void } {
    return {
      getSnapshot: () => this.ensure(runId).snapshot,
      subscribe: (listener) => {
        const entry = this.ensure(runId);
        entry.listeners.add(listener);
        return () => {
          entry.listeners.delete(listener);
          // Kept for a moment: going back and forth between two agents does not load twice.
          if (entry.listeners.size === 0) this.closeLater(runId, entry);
        };
      },
    };
  }

  /** Asks the Mac for a conversation's history again: after it could not be loaded. */
  async reloadConversation(runId: string): Promise<void> {
    const entry = this.open.get(runId);
    if (!entry) return;
    this.setConversation(entry, { loading: true, error: null });
    await this.loadHistory(runId, entry);
  }

  private closeLater(runId: string, entry: OpenConversation): void {
    const timer = setTimeout(() => {
      this.closing.delete(timer);
      if (entry.listeners.size === 0 && this.open.get(runId) === entry) this.open.delete(runId);
    }, KEEP_CLOSED_MS);
    // A timer that only tidies up never keeps a process alive (Node, in tests).
    (timer as unknown as { unref?: () => void }).unref?.();
    this.closing.add(timer);
  }

  // ------------------------------------------------------------------ review marks

  /**
   * The reviewed marks of a run, asked of the Mac once and kept current from its events
   * afterwards, whoever made them: the phone, VS Code or the terminal. Read them with
   * `store.marksOf(state, runId)`.
   */
  async loadMarks(runId: string): Promise<void> {
    const answered = await this.request('review.marks', { run_id: runId });
    this.flush();
    this.update({ state: store.loadMarks(this.snapshot.state, runId, answered.marks) });
  }

  private ensure(runId: string): OpenConversation {
    const found = this.open.get(runId);
    if (found) return found;
    const home = homeOf(this.snapshot.state);
    const run = store.run(this.snapshot.state, runId);
    let built = conversations.create({ rootId: runId, home });
    if (run) built = conversations.setRun(built, run, store.descendantsOf(this.snapshot.state, runId)).conversation;
    const entry: OpenConversation = { snapshot: { runId, conversation: built, loading: true, error: null, truncated: false }, listeners: new Set(), waiting: [], generation: 0 };
    this.open.set(runId, entry);
    void this.loadHistory(runId, entry);
    return entry;
  }

  private async loadHistory(runId: string, entry: OpenConversation): Promise<void> {
    const generation = ++entry.generation;
    try {
      // A move to or from a local model is one thread (store.inThread): its earlier runs' history too.
      const earlier = new Set(store.earlierInThread(this.snapshot.state, runId).map((r) => r.id));
      const ids = [...earlier, runId, ...store.descendantsOf(this.snapshot.state, runId).map((r) => r.id)];
      const pages = await Promise.all(ids.map((id) => this.history(id)));
      if (this.open.get(runId) !== entry || entry.generation !== generation) return;
      const events = pages.flat().sort((a, b) => a.seq - b.seq).flatMap((e) => store.inThread(this.snapshot.state, runId, earlier, e) ?? []);
      const home = homeOf(this.snapshot.state);
      const run = store.run(this.snapshot.state, runId);
      let next = conversations.build({ rootId: runId, home }, events, run, run ? store.descendantsOf(this.snapshot.state, runId) : []);
      // What arrived live while the history was on its way; events seen before change nothing.
      if (entry.waiting.length > 0) next = conversations.appendAll(next, entry.waiting).conversation;
      entry.waiting = [];
      this.setConversation(entry, { conversation: next, loading: false, error: null, truncated: events.some((e) => e.kind === 'retention') });
    } catch (error) {
      if (this.open.get(runId) !== entry || entry.generation !== generation) return;
      this.setConversation(entry, { loading: false, error: error instanceof Error ? error.message : String(error) });
    }
  }

  private async history(runId: string): Promise<DaemonEvent[]> {
    const out: DaemonEvent[] = [];
    let after = 0;
    for (let page = 0; page < HISTORY_PAGES; page++) {
      const list = await this.request('events.list', { run_id: runId, after, limit: HISTORY_PAGE });
      out.push(...list.events);
      const last = list.events[list.events.length - 1];
      if (list.events.length < HISTORY_PAGE || !last) break;
      after = last.seq;
    }
    return out;
  }

  private setConversation(entry: OpenConversation, change: Partial<ConversationSnapshot>): void {
    entry.snapshot = { ...entry.snapshot, ...change };
    for (const listener of [...entry.listeners]) listener();
  }

  // ------------------------------------------------------------------ the connection's events

  private readConnection(): void {
    const c = this.deps.connection;
    const hello = c.hello;
    const device = hello && typeof hello['device'] === 'object' && hello['device'] !== null ? (hello['device'] as Record<string, unknown>) : null;
    const scope = device?.['scope'] === 'watch' ? 'watch' : device?.['scope'] === 'full' ? 'full' : (c.gateway?.scope as Scope | undefined) ?? null;
    if (hello && hello['notifications'] !== undefined) this.setSwitches(this.owed ? applyChange(switchesOf(hello['notifications']), this.owed) : switchesOf(hello['notifications']));
    this.update({
      notifications: this.switches,
      connection: c.state,
      paired: c.gateway !== null,
      gateway: c.gateway,
      scope,
      lastContact: c.lastContact,
      outbox: c.outbox(),
      macNotifications: hello?.['mac_notifications'] !== false,
    });
  }

  private onConnection(state: ConnectionState): void {
    this.readConnection();
    if (state === 'online') {
      void this.payOwed();
      void this.loadState();
    }
    else { this.update({ nativeRequestsCurrent: false }); this.writeCache(false); }
  }

  private onForgotten(): void {
    // A write of the cache may be waiting: it would store the state again after it is deleted.
    if (this.cacheTimer !== null) {
      clearTimeout(this.cacheTimer);
      this.cacheTimer = null;
    }
    this.pending = [];
    this.nativeCursor = 0;
    this.nativeReset = false;
    this.loadGeneration++;
    this.open.clear();
    this.deps.cache.delete('state');
    this.deps.cache.delete('stateAt');
    this.deps.cache.delete('switches');
    this.clearOwed();
    this.switches = NOT_YET;
    for (const learned of this.deps.learned ?? []) {
      try {
        for (const key of learned.keys()) learned.delete(key);
      } catch {
        // Storage that cannot be read holds nothing that can be shown.
        this.deps.log?.('a store of what was learned from the Mac could not be emptied');
      }
    }
    this.deps.onForgotten?.();
    this.update({ state: store.EMPTY, stateAt: null, fromCache: false, historyLost: false, nativeRequestsCurrent: false, nativeRequestCursor: 0, nativeRequestEpoch: this.snapshot.nativeRequestEpoch + 1, paired: false, gateway: null, scope: null, outbox: [], notifications: NOT_YET });
  }

  private onTruncated(): void {
    // The Mac said so itself: what follows starts anew and is no gap.
    this.stream = { ...this.stream, last: 0, truncated: this.stream.truncated + 1 };
    this.nativeReset = true; this.nativeCursor = 0;
    this.update({ historyLost: true, nativeRequestsCurrent: false, nativeRequestCursor: 0, nativeRequestEpoch: this.snapshot.nativeRequestEpoch + 1 });
    void this.loadState();
    for (const [runId, entry] of this.open) void this.loadHistory(runId, entry);
  }

  /** The daemon's state, asked of the Mac. What was shown from the cache is replaced by it. */
  private async loadState(): Promise<void> {
    const generation = ++this.loadGeneration;
    try {
      const loaded = await this.request('state', {});
      if (!this.started || generation !== this.loadGeneration || !this.nativeReset && loaded.cursor < this.snapshot.state.cursor || loaded.cursor < this.nativeCursor) return;
      // Events that arrived while the state was on its way are in `pending` and are applied
      // after it; those the state already holds change nothing.
      this.nativeReset = false;
      this.flushInto(store.load(loaded));
      this.update({ fromCache: false, nativeRequestsCurrent: true, stateAt: this.deps.now(), lastContact: this.deps.connection.lastContact });
      this.writeCache(true);
      for (const entry of this.open.values()) this.refreshRun(entry);
    } catch (error) {
      this.deps.log?.(`the state could not be loaded: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /** How the stream of events has arrived since the app started. */
  streamStats(): StreamStats {
    return this.stream;
  }

  private onEvent(event: DaemonEvent, info?: { readonly live: boolean }): void {
    if (info?.live && event.kind === 'output' && this.deps.onDelay) this.fresh.push(event.ts);
    const { last } = this.stream;
    this.stream = {
      ...this.stream,
      count: this.stream.count + 1,
      last: Math.max(last, event.seq),
      gaps: this.stream.gaps + (last !== 0 && event.seq > last + 1 ? 1 : 0),
      duplicates: this.stream.duplicates + (last !== 0 && event.seq <= last ? 1 : 0),
    };
    if (info?.live && ['pending_request', 'pending_request_changed'].includes(event.kind) && (this.nativeReset || event.seq > this.snapshot.state.cursor)) {
      if (event.seq > this.nativeCursor) {
        this.nativeCursor = event.seq;
        this.nativeDirtyGeneration++;
        this.update({ nativeRequestsCurrent: false, nativeRequestCursor: event.seq });
        this.scheduleNativeReload();
      }
    }
    // These events change the aggregate Overseer decision counts. Their exact total comes from
    // the daemon's state (a permission-backed proposal is deliberately excluded), so refresh the
    // small state snapshot instead of trying to infer the database query from an event payload.
    if (info?.live && ['proposal', 'proposal_answered', 'conflict', 'conflict_closed', 'overseer_session'].includes(event.kind)
      && (this.nativeReset || event.seq > this.snapshot.state.cursor)) this.scheduleNativeReload();
    this.ownEvent(event);
    this.pending.push(event);
    if (this.cancelFrame === null) {
      this.cancelFrame = this.deps.nextFrame(() => {
        this.cancelFrame = null;
        this.flush();
      });
    }
  }

  // One in-flight snapshot and one dirty marker: a newer native event schedules a new read,
  // while a failed read without a new event does not retry itself.
  private scheduleNativeReload(): void {
    if (this.nativeReloadScheduled) return;
    this.nativeReloadScheduled = true;
    void Promise.resolve().then(async () => {
      const observed = this.nativeDirtyGeneration;
      try { if (this.started && this.snapshot.connection === 'online') await this.loadState(); }
      finally {
        this.nativeReloadScheduled = false;
        if (this.started && this.snapshot.connection === 'online' && observed !== this.nativeDirtyGeneration) this.scheduleNativeReload();
      }
    });
  }

  /**
   * What the Mac changed about this phone while it is connected: what it may do. The controls
   * follow at once; the Mac enforces the same whatever the app shows.
   */
  private ownEvent(event: DaemonEvent): void {
    if (event.kind !== 'device_scope') return;
    const payload = (event.payload !== null && typeof event.payload === 'object' ? event.payload : {}) as Record<string, unknown>;
    const mine = this.deps.connection.gateway?.deviceId;
    if (!mine || payload['device'] !== mine) return;
    if (payload['scope'] === 'watch' || payload['scope'] === 'full') this.update({ scope: payload['scope'] });
  }

  /** Applies everything that arrived since the last frame, as one change. */
  private flush(): void {
    if (this.pending.length === 0) return;
    this.flushInto(this.snapshot.state);
    // The lines of this batch are on the display with the next frame.
    const shown = this.fresh;
    if (shown.length === 0) return;
    this.fresh = [];
    this.deps.nextFrame(() => {
      const now = this.deps.now();
      for (const stamped of shown) this.deps.onDelay?.(Math.max(0, now - stamped));
    });
  }

  private flushInto(base: PhoneState): void {
    const batch = this.pending;
    this.pending = [];
    const next = batch.length > 0 ? store.applyAll(base, batch) : base;
    if (batch.length > 0) {
      for (const entry of this.open.values()) {
        const earlier = new Set(store.earlierInThread(next, entry.snapshot.runId).map((r) => r.id));
        const mine = batch.flatMap((event) => store.inThread(next, entry.snapshot.runId, earlier, event) ?? [])
          .filter((event) => conversations.belongs(entry.snapshot.conversation, event) || isChildOf(next, entry.snapshot.runId, event));
        if (mine.length === 0) continue;
        if (entry.snapshot.loading) {
          entry.waiting.push(...mine);
          continue;
        }
        let conversation = entry.snapshot.conversation;
        const run = store.run(next, entry.snapshot.runId);
        if (run) conversation = conversations.setRun(conversation, run, store.descendantsOf(next, entry.snapshot.runId)).conversation;
        conversation = conversations.appendAll(conversation, mine).conversation;
        if (conversation !== entry.snapshot.conversation) this.setConversation(entry, { conversation });
      }
    }
    if (next !== this.snapshot.state || batch.length > 0) {
      this.update({ state: next, stateAt: batch.length > 0 && !this.snapshot.fromCache ? this.deps.now() : this.snapshot.stateAt, lastContact: this.deps.connection.lastContact });
      this.writeCache(false);
    }
    const globalMods = batch.some((event) => event.kind === 'mods_changed');
    const appliedRuns = new Set(batch.filter((event) => event.kind === 'mods_applied').map((event) => event.run_id));
    for (const entry of [...this.modsListeners]) {
      if (globalMods || appliedRuns.has(entry.runId)) entry.listener();
    }
  }

  private refreshRun(entry: OpenConversation): void {
    const run = store.run(this.snapshot.state, entry.snapshot.runId);
    if (!run || entry.snapshot.loading) return;
    const changed = conversations.setRun(entry.snapshot.conversation, run, store.descendantsOf(this.snapshot.state, entry.snapshot.runId));
    if (changed.conversation !== entry.snapshot.conversation) this.setConversation(entry, { conversation: changed.conversation });
  }

  private update(change: Partial<SessionSnapshot>): void {
    let different = false;
    for (const key of Object.keys(change) as (keyof SessionSnapshot)[]) {
      if (!same(this.snapshot[key], change[key])) different = true;
      else delete change[key];
    }
    if (!different) return;
    this.snapshot = { ...this.snapshot, ...change };
    for (const listener of [...this.listeners]) listener();
  }

  /** Stores the state for the next launch. Often at most; at once when `now` is true. */
  private writeCache(now: boolean): void {
    if (this.snapshot.fromCache || this.snapshot.stateAt === null) return;
    const every = this.deps.cacheEveryMs ?? 5_000;
    const write = (): void => {
      this.cacheTimer = null;
      // Forgotten while the write waited: the phone keeps nothing of that Mac.
      if (this.snapshot.stateAt === null) return;
      this.cacheWrittenAt = this.deps.now();
      this.deps.onStream?.(this.stream);
      try {
        this.deps.cache.set('state', JSON.stringify(store.snapshot(this.snapshot.state)));
        this.deps.cache.set('stateAt', this.snapshot.stateAt ?? this.deps.now());
      } catch (error) {
        this.deps.log?.(`the state could not be stored: ${error instanceof Error ? error.message : String(error)}`);
      }
    };
    if (now) {
      if (this.cacheTimer !== null) clearTimeout(this.cacheTimer);
      write();
      return;
    }
    if (this.cacheTimer !== null) return;
    const wait = Math.max(0, every - (this.deps.now() - this.cacheWrittenAt));
    this.cacheTimer = setTimeout(write, wait);
    (this.cacheTimer as unknown as { unref?: () => void }).unref?.();
  }
}

/**
 * Before the Mac said anything: off, with every kind ready. The Mac sends nothing to a phone
 * whose owner has not said yes.
 */
const NOT_YET: NotificationSwitches = Object.freeze({ enabled: false, show_text: false, kinds: Object.freeze({ permission: true, question: true, failure: true, finished: true }) });

function switchesOf(value: unknown): NotificationSwitches {
  const v = (value !== null && typeof value === 'object' ? value : {}) as Record<string, unknown>;
  const kinds = (v['kinds'] !== null && typeof v['kinds'] === 'object' ? v['kinds'] : {}) as Record<string, unknown>;
  return {
    enabled: v['enabled'] === true,
    show_text: v['show_text'] === true,
    kinds: { permission: kinds['permission'] !== false, question: kinds['question'] !== false, failure: kinds['failure'] !== false, finished: kinds['finished'] !== false },
  };
}

/** The same value, or a gateway or an outbox with the same content. */
function same(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if ('byId' in (a as object) || 'rows' in (a as object)) return false;
  if ('runs' in (a as object)) return false;
  try {
    return JSON.stringify(a) === JSON.stringify(b);
  } catch {
    return false;
  }
}

function readOwed(cache: SyncStore<SessionCache>): NotificationChange | null {
  try {
    const stored = cache.get('owedSwitches');
    const value: unknown = typeof stored === 'string' ? JSON.parse(stored) : null;
    return value !== null && typeof value === 'object' ? (value as NotificationChange) : null;
  } catch {
    return null;
  }
}

/** Two changes as one: the later one wins, kind by kind. */
function mergeChange(before: NotificationChange | null, after: NotificationChange): NotificationChange {
  const kinds = { ...(before?.kinds as object | null | undefined), ...(after.kinds as object | null | undefined) };
  return { ...before, ...after, ...(Object.keys(kinds).length > 0 ? { kinds } : {}) };
}

/** The switches as they are once a change holds. */
function applyChange(switches: NotificationSwitches, change: NotificationChange): NotificationSwitches {
  const kinds = (change.kinds !== null && typeof change.kinds === 'object' ? change.kinds : {}) as Partial<NotificationSwitches['kinds']>;
  return {
    enabled: typeof change.enabled === 'boolean' ? change.enabled : switches.enabled,
    show_text: typeof change.show_text === 'boolean' ? change.show_text : switches.show_text,
    kinds: { ...switches.kinds, ...kinds },
  };
}

function readSwitches(cache: SyncStore<SessionCache>): NotificationSwitches {
  try {
    const stored = cache.get('switches');
    return typeof stored === 'string' ? switchesOf(JSON.parse(stored)) : NOT_YET;
  } catch {
    return NOT_YET;
  }
}

function readCache(cache: SyncStore<SessionCache>): { state: State; stateAt: number } | null {
  try {
    const stored = cache.get('state');
    const stateAt = cache.get('stateAt');
    if (typeof stored !== 'string' || typeof stateAt !== 'number') return null;
    const state = JSON.parse(stored) as State;
    if (!state || !Array.isArray(state.runs) || !Array.isArray(state.tasks)) return null;
    return { state, stateAt };
  } catch {
    return null;
  }
}

/** The Mac's home folder, as far as the state shows it: for "~" in long paths. */
function homeOf(state: PhoneState): string {
  for (const task of store.rows(state.tasks)) {
    const match = /^(\/Users\/[^/]+|\/home\/[^/]+)\//.exec(task.repo_root);
    if (match?.[1]) return match[1];
  }
  return '';
}

/** True for an event of a run that the state knows as a descendant of `rootId`. */
function isChildOf(state: PhoneState, rootId: string, event: DaemonEvent): boolean {
  if (!event.run_id || event.run_id === rootId) return event.run_id === rootId;
  return store.rootOf(state, event.run_id)?.id === rootId;
}

export type { OutboxEntry };
