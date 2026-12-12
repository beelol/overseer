// Every sentence the phone shows that VS Code also shows. Each one is copied from the extension and
// says which file it was copied from; test/text.test.ts reads those files and fails when a
// sentence here is no longer in its file, so the two cannot drift silently.
//
// Sentences the phone has and VS Code does not are in PHONE_ONLY, at the end.

import { plain, plainTool } from './plain.ts';

export { plain, plainTool } from './plain.ts';

const UI = 'extension/media/ui.js';
const CONVERSATION = 'extension/media/conversation.js';
const CONVERSATION_TEXT = 'extension/media/conversation-text.js';
const CHAT = 'extension/media/chat.js';
const VIEWS = 'extension/src/views.js';
const EXTENSION = 'extension/src/extension.js';
const PACKAGE = 'extension/package.json';
const REVIEW = 'extension/src/review.js';
const BROWSER = 'extension/branch-diff/review/browser.js';
const FILE_CHANGE = 'extension/branch-diff/review/file-change.js';
const PHONE_TEXT = 'extension/src/phone-text.js';
const DAEMON = 'daemon/src/daemon.rs';
const NOTICE_MODEL = 'extension/media/notice-model.js';
const PENDING_REQUESTS = 'extension/media/pending-requests.js';
const AGENT_SEARCH = 'extension/src/agent-search.js';
const CONTINUITY_TEXT = 'extension/media/continuity-text.js';
const CONTINUITY = 'extension/media/continuity.js';
const ACCOUNT_GROUPS_TEXT = 'extension/media/account-groups-text.js';

export interface Copied {
  /** The words, as they stand in the file. */
  readonly text: string;
  /** The file they were copied from, from the repository's root. */
  readonly from: string;
}

const copies: Copied[] = [];

/** Words copied from a file of the extension. */
function from<T extends string>(file: string, words: T): T {
  copies.push({ text: words, from: file });
  return words;
}

/** A sentence with a changing part: `source` is how the file writes it, `say` writes it here. */
function shaped<F>(file: string, source: string, say: F): F {
  copies.push({ text: source, from: file });
  return say;
}

/** Every copied sentence with its file, for the test that compares them. */
export const COPIED: ReadonlyArray<Copied> = copies;

const plural = (n: number): string => (n === 1 ? '' : 's');

/** 18423 becomes "18,423" whatever the phone's language is: VS Code's chat is in English. */
export function grouped(n: number): string {
  const sign = n < 0 ? '-' : '';
  const [whole = '0', part] = String(Math.abs(n)).split('.');
  return sign + whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',') + (part !== undefined ? '.' + part : '');
}

export const TEXT = {
  /** A run's status in a conversation and its header (ui.js STATUS_TEXT). */
  status: {
    queued: from(UI, 'Queued'), starting: from(UI, 'Starting'), running: from(UI, 'Running'), waiting_for_user: from(UI, 'Needs you'), completed: from(UI, 'Done'),
    failed: from(UI, 'Failed'), interrupted: from(UI, 'Stopped'), disconnected: from(UI, 'Disconnected'), unknown: from(UI, 'Unknown'),
  } as Readonly<Record<string, string>>,

  /** A run's status in the agents list (views.js STATUS_TEXT). */
  listStatus: {
    queued: from(VIEWS, 'queued'), starting: from(VIEWS, 'starting'), running: from(VIEWS, 'working'), waiting_for_user: from(VIEWS, 'needs you'), completed: from(VIEWS, 'done'),
    failed: from(VIEWS, 'failed'), interrupted: from(VIEWS, 'stopped'), disconnected: from(VIEWS, 'disconnected'), unknown: from(VIEWS, 'unknown'),
  } as Readonly<Record<string, string>>,

  /** The mark beside an agent's row (views.js STATUS_BADGE). */
  badge: {
    queued: from(VIEWS, '○'), starting: from(VIEWS, '○'), running: from(VIEWS, '●'), waiting_for_user: from(VIEWS, '!'), completed: from(VIEWS, '✓'),
    failed: from(VIEWS, '✕'), interrupted: from(VIEWS, '■'), disconnected: from(VIEWS, '✕'), unknown: from(VIEWS, '?'),
  } as Readonly<Record<string, string>>,

  /** The marks views.js adds: an agent at its end not reviewed yet (AC-254), and Continuity's states. */
  badgeToReview: from(VIEWS, '✦'),
  badgeWaiting: from(VIEWS, '☁'),
  badgeHandedOff: from(VIEWS, '→'),

  /** What Continuity (Gate L) says in a chat (continuity.js). */
  continuity: {
    sendingAgain: from(CONTINUITY, 'The connection is back. Sending your message again.'),
    continuesElsewhere: from(CONTINUITY, 'The work continues in another agent.'),
    continuesHere: from(CONTINUITY, 'This agent continues the work of another.'),
    openIt: from(CONTINUITY, 'Open it'),
    openFirst: from(CONTINUITY, 'Open the first agent'),
    lost: from(CONTINUITY, 'The connection was lost; the agent keeps trying to reconnect.'),
    lostAttempts: shaped(CONTINUITY, '` · ${c.netCount} attempts`', (n: number) => `The connection was lost; the agent keeps trying to reconnect. · ${n} attempts`),
    stall: from(CONTINUITY, 'No answer while offline. Overseer interrupted the turn; your message is kept.'),
    memoryValve: from(CONTINUITY, 'The system ran short of memory. Overseer paused this agent and unloaded the model; your message is kept.'),
    localModel: shaped(CONTINUITY, "k context${bytes}${p.already_loaded ? ', already loaded' : ''}.`", (name: string, k: number, gib: string | null, loaded: boolean) => `Local model **${name}** at a ${k}k context${gib !== null ? ` · ${gib} GiB` : ''}${loaded ? ', already loaded' : ''}.`),
    kept: shaped(CONTINUITY, '. Your message is kept.`', (why: string) => `${why}. Your message is kept.`),
  },

  /** What Overseer's oversight says in an agent's chat (Gate S, conversation.js `oversightLine`). */
  oversight: {
    held: shaped(CONVERSATION, "`Held by Overseer${p && p.reason ? ': ' + p.reason : ''}`", (reason: string) => `Held by Overseer${reason ? ': ' + reason : ''}`),
    released: shaped(CONVERSATION, "`Released${p && p.why ? ': ' + p.why : ''}`", (why: string) => `Released${why ? ': ' + why : ''}`),
    guardrail: shaped(CONVERSATION, "`Guardrail${p && p.words ? ': ' + ui.firstLine(p.words, 120) : ''}${p && p.enforcement ? ' (' + p.enforcement + ')' : ''}`", (words: string, enforcement: string) => `Guardrail${words ? ': ' + words : ''}${enforcement ? ' (' + enforcement + ')' : ''}`),
    crossed: shaped(CONVERSATION, '`Wrote across a guardrail: ${', (paths: string) => `Wrote across a guardrail: ${paths}`),
    redirected: from(CONVERSATION, 'Redirected by Overseer'),
    checkIn: shaped(CONVERSATION, "`Check-in: ${p && p.result ? p.result.replace('_', ' ') : ''}${p && p.reason ? ' — ' + p.reason : ''}${p && p.left_out ? ' · left out: ' + p.left_out : ''}`", (result: string, reason: string, leftOut: string) => `Check-in: ${result}${reason ? ' — ' + reason : ''}${leftOut ? ' · left out: ' + leftOut : ''}`),
    reported: shaped(CONVERSATION, '`Reported to Overseer: ${', (doing: string) => `Reported to Overseer: ${doing}`),
    asked: shaped(CONVERSATION, '`Asked Overseer: ${', (question: string) => `Asked Overseer: ${question}`),
    claimed: shaped(CONVERSATION, '`Claimed ${', (paths: string) => `Claimed ${paths}`),
    shared: shaped(CONVERSATION, "`Overseer shared ${(p && p.source) || 'a piece'}`", (source: string) => `Overseer shared ${source || 'a piece'}`),
    shareWithdrawn: from(CONVERSATION, 'A share was withdrawn'),
    finding: shaped(CONVERSATION, "`${(p && p.watcher_title) || 'A watcher'}: ${(p && p.result) || ''}${p && p.text ? ' — ' + ui.firstLine(p.text, 140) : ''}`", (watcher: string, result: string, said: string) => `${watcher || 'A watcher'}: ${result}${said ? ' — ' + said : ''}`),
    watched: shaped(CONVERSATION, "`Watched${p && p.mode === 'check' ? ' and checked' : ''}: ${", (checked: boolean, brief: string) => `Watched${checked ? ' and checked' : ''}: ${brief}`),
    watchEnded: shaped(CONVERSATION, "`The watch ended: ${(p && p.reason) || ''}`", (reason: string) => `The watch ended: ${reason}`),
    handedOff: from(CONVERSATION, 'Handed off'),
    queued: shaped(CONVERSATION, "`Queued by ${p.detail && p.detail.by ? 'Overseer' : ev.source === 'overseer' ? 'Overseer' : 'you'}: ${", (byOverseer: unknown, text: string) => `Queued by ${byOverseer ? 'Overseer' : 'you'}: ${text}`),
    briefing: from(CONVERSATION, 'Overseer added a briefing'),
    merged: shaped(CONVERSATION, "`Merged into ${p.target || 'main'}${p.commit ? ` (${String(p.commit).slice(0, 7)})` : ''}`", (target: string, commit: string) => `Merged into ${target}${commit ? ` (${commit})` : ''}`),
    mergeConflicts: shaped(CONVERSATION, "`Merge stopped: conflicts in ${", (files: string) => `Merge stopped: conflicts in ${files}`),
    mergeCancelled: from(CONVERSATION, 'Merge cancelled: the worktree is as it was before it'),
    pullRequest: shaped(CONVERSATION, "`Pull request${p && p.number ? ' #' + p.number : ''} opened`", (n: string) => `Pull request${n ? ' #' + n : ''} opened`),
    guardrailRemoved: from(CONVERSATION, 'A guardrail was removed'),
    answered: shaped(CONVERSATION, "`Overseer answered: ${ui.firstLine((p && p.answer) || '', 140)}`", (answer: string) => `Overseer answered: ${answer}`),
    cadence: shaped(CONVERSATION, '`Check-ins: ${', (cadence: string) => `Check-ins: ${cadence}`),
    roleMoved: shaped(CONVERSATION, "`Took over ${p && p.role ? 'the ' + String(p.role).replace(/_/g, ' ') + ' role' : 'the role'} from the agent before it`", (role: string) => `Took over ${role ? 'the ' + role.replace(/_/g, ' ') + ' role' : 'the role'} from the agent before it`),
    swarmAdvisory: shaped(CONVERSATION, '`Swarm note from Overseer: ${', (text: string) => `Swarm note from Overseer: ${text}`),
    claimKept: shaped(CONVERSATION, '`Kept ${what}: a Swarm job asked for it while this agent holds it`', (what: string) => `Kept ${what}: a Swarm job asked for it while this agent holds it`),
    claimRefused: shaped(CONVERSATION, '`Could not take ${what}: another agent holds it`', (what: string) => `Could not take ${what}: another agent holds it`),
    daemonError: from(CONVERSATION, 'Overseer hit an error while following this agent; its raw output keeps everything'),
  },

  /** A harness by name (ui.js HARNESS). */
  harness: {
    claude: from(UI, 'Claude Code'), codex: from(UI, 'Codex'), 'codex-app': from(UI, 'Codex'), opencode: from(UI, 'OpenCode'), antigravity: from(UI, 'Antigravity'), generic: from(UI, 'Program'),
    // Continuity's local models (Gate L): continuity.js adds the name to ui.js's.
    'opencode-serve': from(CONTINUITY_TEXT, 'Local model'),
  } as Readonly<Record<string, string>>,

  /**
   * The states Continuity adds (Gate L, continuity-text.js STATES): waiting for a connection or for
   * memory (the agent still holds its work, so it counts as active), and handed off.
   */
  continuityStates: {
    waiting_for_connection: { text: from(CONTINUITY_TEXT, 'Waiting for a connection'), icon: 'cloud', active: true },
    waiting_for_memory: { text: from(CONTINUITY_TEXT, 'Waiting for memory'), icon: 'cloud', active: true },
    handed_off: { text: from(CONTINUITY_TEXT, 'Handed off'), icon: 'arrow-right', active: false },
  } as Readonly<Record<string, { readonly text: string; readonly icon: string; readonly active: boolean }>>,

  agents: {
    title: from(PACKAGE, 'Agents'),
    needsYou: from(VIEWS, 'Needs you'),
    needsYouCount: shaped(VIEWS, '`Needs you, ${list.length}`', (n: number) => `Needs you, ${n}`),
    /** The group of archived agents at the bottom of the list, when it is asked for. */
    archived: from(VIEWS, 'Archived'),
    archivedCount: shaped(VIEWS, '`Archived, ${list.length}`', (n: number) => `Archived, ${n}`),
    /** The status's words after an agent's end (AC-254): ", to review" until its review is opened, then ", reviewed". */
    toReview: shaped(VIEWS, "', to review'", ', to review'),
    reviewed: shaped(VIEWS, "', reviewed'", ', reviewed'),
    doneToReview: from(VIEWS, 'Done, to review'),
    repoToReview: shaped(VIEWS, '`${toReview} to review`', (n: number) => `${n} to review`),
    repoFailed: shaped(VIEWS, '`${failed} failed`', (n: number) => `${n} failed`),
    repoWorking: shaped(VIEWS, '`${active} working`', (n: number) => `${n} working`),
    repoDoneToReview: shaped(VIEWS, '`${toReview} done, to review`', (n: number) => `${n} done, to review`),
    repoFailedToReview: shaped(VIEWS, '`${failed} failed, to review`', (n: number) => `${n} failed, to review`),
    empty: from(PACKAGE, 'No agents yet.'),
    newTask: from(PACKAGE, 'New Agent'),
    nativeChild: from(VIEWS, 'native child'),
    inferred: from(VIEWS, ' (inferred)'),
    currentCheckout: from(VIEWS, 'current checkout'),
    repoLabel: shaped(VIEWS, "agent${tasks.length === 1 ? '' : 's'}${active ? `, ${active} active` : ''}${toReview ? `, ${toReview} to review` : ''}${failed ? `, ${failed} failed` : ''}",
      (name: string, agents: number, active: number, toReview = 0, failed = 0) => `${name}, ${agents} agent${plural(agents)}${active ? `, ${active} active` : ''}${toReview ? `, ${toReview} to review` : ''}${failed ? `, ${failed} failed` : ''}`),
    /** Needs you lists an agent waiting on the owner as its Notice (notice-model.js needsYouItem). */
    approve: from(NOTICE_MODEL, 'Approve'),
    reply: from(NOTICE_MODEL, 'Reply'),
    wantsToUse: shaped(NOTICE_MODEL, "`Wants to use ${a.tool || 'a tool'}`", (tool: string) => `Wants to use ${tool}`),
    waitingForReply: from(NOTICE_MODEL, 'Waiting for your reply'),
    needYou: shaped(EXTENSION, "`${n} need${n === 1 ? 's' : ''} you`", (n: number) => `${n} need${n === 1 ? 's' : ''} you`),
    search: from(PACKAGE, 'Search Agents'),
    /** What the search looks in, as the search box's placeholder says it (agent-search.js). */
    searchHint: from(AGENT_SEARCH, 'Title, message, file, repository, account or status'),
    clearSearch: from(PACKAGE, 'Clear Search'),
    matches: shaped(EXTENSION, "match${shown === 1 ? '' : 'es'}", (shown: number) => `${shown} match${shown === 1 ? '' : 'es'}`),
    archive: from(PACKAGE, 'Archive'),
    stop: from(PACKAGE, 'Stop'),
  },

  conversation: {
    you: from(CONVERSATION, 'You'),
    agent: from(CONVERSATION, 'Agent'),
    subAgent: from(CONVERSATION, 'Sub-agent'),
    working: from(CONVERSATION, 'Working…'),
    thinking: from(CONVERSATION, 'Thinking'),
    plan: from(CONVERSATION, 'Plan'),
    trimmed: from(CONVERSATION, 'Older history was trimmed. Raw output keeps everything.'),
    beforeFirstTurn: from(CONVERSATION, 'Before the first turn'),
    turn: shaped(CONVERSATION, '`Turn ${t.n}`', (n: number | string) => `Turn ${n}`),
    steps: shaped(CONVERSATION, '`${g.count} steps`', (n: number) => `${n} steps`),
    times: shaped(CONVERSATION, '`${v} ${n}×`', (verb: string, n: number) => `${verb} ${n}×`),
    stepsFailed: shaped(CONVERSATION, '`${g.failed} failed`', (n: number) => `${n} failed`),
    failedResult: from(CONVERSATION, 'failed'),
    refusedResult: from(CONVERSATION, 'refused'),
    /** A command's own non-zero exit code: its answer, not a failure of the step. */
    exit: shaped(CONVERSATION, '`exit ${code}`', (code: number) => `exit ${code}`),
    stepsExited: shaped(CONVERSATION, '`${g.exited} exited non-zero`', (n: number) => `${n} exited non-zero`),
    added: shaped(CONVERSATION, '`+${card.desc.added || 0}`', (n: number) => `+${n}`),
    removed: shaped(CONVERSATION, '`−${card.desc.removed || 0}`', (n: number) => `−${n}`),
    command: from(CONVERSATION, 'Command'),
    content: from(CONVERSATION, 'Content'),
    newText: from(CONVERSATION, 'New text'),
    input: from(CONVERSATION, 'Input'),
    result: from(CONVERSATION, 'Result'),
    error: from(CONVERSATION, 'Error'),
    noOutput: from(CONVERSATION, 'No output reported.'),
    waitingForResult: from(CONVERSATION, 'Waiting for the result…'),
    openAtHunk: from(CONVERSATION, 'Open at the edited hunk in the review'),
    allow: shaped(CONVERSATION, '`Allow ${what}?`', (what: string) => `Allow ${what}?`),
    allowed: shaped(CONVERSATION, '`Allowed · ${what}`', (what: string) => `Allowed · ${what}`),
    denied: shaped(CONVERSATION, '`Denied · ${what}`', (what: string) => `Denied · ${what}`),
    asked: shaped(CONVERSATION, '`Asked · ${what}`', (what: string) => `Asked · ${what}`),
    allowOnce: from(CONVERSATION, 'Allow once'),
    deny: from(CONVERSATION, 'Deny'),
    request: from(CONVERSATION, 'Request'),
    requestHint: from(CONVERSATION, 'The exact request the agent sent'),
    signInAgain: from(CONVERSATION, 'Sign in again'),
    signInAgainLabel: shaped(CONVERSATION, "Sign in again with this agent\\'s account", "Sign in again with this agent's account"),
    done: from(CONVERSATION, 'Done'),
    stopped: from(CONVERSATION, 'Stopped'),
    failed: from(CONVERSATION, 'Failed'),
    tokens: shaped(CONVERSATION, '} tokens`', (count: string) => `${count} tokens`),
    tokensIn: shaped(CONVERSATION, '} in`', (n: number) => `${grouped(n)} in`),
    tokensOut: shaped(CONVERSATION, '} out`', (n: number) => `${grouped(n)} out`),
    tokensCached: shaped(CONVERSATION, '} cached`', (n: number) => `${grouped(n)} cached`),
    /** A sub-agent's usage beside its title (both counts, or the one reported). */
    childTokens: shaped(CONVERSATION, '`${ui.compact(total)} reported tokens`', (count: string) => `${count} reported tokens`),
    childTokensOf: shaped(CONVERSATION, "`${ui.compact(total)} reported ${input !== undefined ? 'input' : 'output'} tokens`", (count: string, input: boolean) => `${count} reported ${input ? 'input' : 'output'} tokens`),
    childInput: shaped(CONVERSATION, '`${input.toLocaleString()} input`', (n: number) => `${grouped(n)} input`),
    childOutput: shaped(CONVERSATION, '`${output.toLocaleString()} output`', (n: number) => `${grouped(n)} output`),
    notAllowance: from(CONVERSATION, 'activity, not subscription allowance'),
    /** What was done from a phone, in the owner's words. */
    fromPhone: {
      'run.follow_up': from(CONVERSATION_TEXT, 'Message'), 'run.permission': from(CONVERSATION_TEXT, 'Answered'), 'run.interrupt': from(CONVERSATION_TEXT, 'Stopped'), 'task.create': from(CONVERSATION_TEXT, 'Started'),
    } as Readonly<Record<string, string>>,
    aPhone: from(CONVERSATION, 'a phone'),
    doneFrom: shaped(CONVERSATION, '`${what} from ${who}`', (what: string, who: string) => `${what} from ${who}`),
    from: shaped(CONVERSATION, '`From ${who}`', (who: string) => `From ${who}`),
    /** An account switch: Continuity's card, a Notice of kind 'switched' (notice-model.js fromEvent). */
    continuity: from(CONVERSATION, 'Continuity'),
    switchedTo: from(NOTICE_MODEL, 'Switched this agent to'),
    switched: shaped(NOTICE_MODEL, "`Switched this agent to ${accountName(to) || 'another account'}", (account: string) => `Switched this agent to ${account}`),
    errorTitle: {
      auth: from(CONVERSATION_TEXT, 'Signed out'), rate_limit: from(CONVERSATION_TEXT, 'Rate limited'), quota: from(CONVERSATION_TEXT, 'Usage limit reached'), network: from(CONVERSATION_TEXT, 'Connection problem'),
    } as Readonly<Record<string, string>>,
    errorTitleOther: from(CONVERSATION, 'Error'),
  },

  /** What a tool call reads as: done, and while it runs or is asked for (conversation.js describe). */
  tool: {
    read: from(CONVERSATION, 'Read'),
    created: from(CONVERSATION, 'Created'), create: from(CONVERSATION, 'Create'),
    edited: from(CONVERSATION, 'Edited'), edit: from(CONVERSATION, 'Edit'),
    searched: from(CONVERSATION, 'Searched'),
    foundFiles: from(CONVERSATION, 'Found files'),
    listed: from(CONVERSATION, 'Listed'),
    ran: from(CONVERSATION, 'Ran'), run: from(CONVERSATION, 'Run'),
    fetched: from(CONVERSATION, 'Fetched'),
    searchedWeb: from(CONVERSATION, 'Searched the web'),
    updatedPlan: from(CONVERSATION, 'Updated the plan'),
    items: shaped(CONVERSATION, '`${i.todos.length} items`', (n: number) => `${n} items`),
    delegated: from(CONVERSATION, 'Delegated'),
    used: from(CONVERSATION, 'Used'),
    quoted: shaped(CONVERSATION, '`“${i.pattern}”`', (words: string) => `“${words}”`),
  },

  chat: {
    reply: from(CHAT, 'Reply…  (@ to mention a file)'),
    throughParent: from(CHAT, 'Sub-agents are steered through their parent'),
    noFollowUps: shaped(CHAT, '} does not take follow-ups`', (harness: string) => `${harness} does not take follow-ups`),
    queued: from(CHAT, 'Queued'),
    stoppingThenSending: from(CHAT, 'Stopping, then sending'),
    cancel: from(CHAT, 'Cancel'),
    latest: from(CHAT, 'Latest'),
    jumpToLatest: from(CHAT, 'Jump to the latest message'),
    send: from(CHAT, 'Send'),
    queueMessage: from(CHAT, 'Queue message'),
    stop: from(CHAT, 'Stop'),
    reviewChanges: from(CHAT, 'Review changes'),
    files: shaped(CHAT, "${n} file${n === 1 ? '' : 's'}", (n: number) => `${n} file${plural(n)}`),
    currentCheckout: from(CHAT, 'current checkout'),
    // The chat's Local or Worktree item names the choice in a word (conversation header, chat.js).
    local: from(CHAT, 'Local'),
    localTitle: from(CHAT, 'Local: works in your checkout'),
    worktreeTitle: shaped(CHAT, "'Worktree: ' + msg.workspace.branch", (branch: string) => `Worktree: ${branch}`),
    whenItFinishes: from(CHAT, 'Message for when it finishes'),
    // AC-243: the chat's menu names the branch the work lands on.
    mergeBack: shaped(CHAT, "`Merge into ${land.target || 'main'}…`", (target = 'main') => `Merge into ${target}…`),
    openPullRequest: from(CHAT, 'Open pull request…'),
    rawOutput: from(CHAT, 'Raw output'),
    details: from(CHAT, 'Details'),
    copyRunId: from(CHAT, 'Copy agent ID'),
    archive: from(CHAT, 'Archive'),
    restore: from(CHAT, 'Restore from archive'),
    removeWorktree: from(CHAT, 'Remove worktree…'),
    agent: from(CHAT, 'Agent'),
  },

  review: {
    other: from(REVIEW, 'Other branch…'),
    otherDetail: from(REVIEW, 'Choose a branch for merge-base (PR-style) or direct tip comparison'),
    compareWith: shaped(REVIEW, '`Compare with ${branch}`', (branch: string) => `Compare with ${branch}`),
    unavailable: from(REVIEW, 'unavailable'),
    mergeBase: from(REVIEW, 'Merge-base (PR-style)'),
    branchTip: from(REVIEW, 'Branch tip (direct)'),
    isUnavailable: shaped(REVIEW, '`${option.label} is unavailable: ${Plain.plain(option.detail, 300)}`', (label: string, detail: string) => `${label} is unavailable: ${plain(detail, 300)}`),
    comparison: from(BROWSER, 'Comparison'),
    /** The phone's review is always an agent's (file-change.js `noChangesText(true)`). */
    noChanges: from(FILE_CHANGE, 'This agent has no changes in this comparison yet.'),
    comparisonUnavailable: shaped(BROWSER, "'Comparison unavailable: ' + next.error", (why: string) => `Comparison unavailable: ${why}`),
    checking: from(BROWSER, 'Checking files…'),
    loading: from(BROWSER, 'Loading diff…'),
    /** A hunk's Accept button, and what it reads once the hunk is accepted (AC-263: Accept and Reject, never Keep or Undo). */
    acceptWord: from(BROWSER, 'Accept'),
    accepted: from(BROWSER, 'Accepted'),
    accept: shaped(BROWSER, '`Accept hunk ${index + 1}`', (n: number) => `Accept hunk ${n}`),
    unaccept: shaped(BROWSER, '`Hunk ${index + 1} accepted; click to take the accept back`', (n: number) => `Hunk ${n} accepted; tap to take the accept back`),
    reject: shaped(BROWSER, '`Reject hunk ${index + 1}`', (n: number) => `Reject hunk ${n}`),
    hunkOf: shaped(BROWSER, '`Hunk ${index + 1} of ${row.entry.path}, ${where}`', (n: number, path: string, where: string) => `Hunk ${n} of ${path}, ${where}`),
    lines: shaped(BROWSER, '`lines ${change.modifiedStartLineNumber}–${change.modifiedEndLineNumber}`', (first: number, last: number) => `lines ${first}–${last}`),
    deletionAfter: shaped(BROWSER, '`deletion after line ${change.modifiedStartLineNumber}`', (line: number) => `deletion after line ${line}`),
    conflicted: from(BROWSER, 'conflicted'),
  },

  /** The comparisons the daemon offers. The daemon writes these labels; they are listed so a test can tell when it changes them. */
  comparison: {
    latestRun: from(DAEMON, 'Latest run'),
    sinceTaskStart: from(DAEMON, 'Since task start'),
    originalFork: from(DAEMON, 'Original fork'),
    sinceTurn: shaped(DAEMON, 'format!("Since turn {}", turn.n)', (n: number) => `Since turn ${n}`),
  },

  time: {
    /** How long ago, in the agents list (views.js `ago`). */
    now: from(VIEWS, 'now'),
    minutes: shaped(VIEWS, '`${Math.floor(s / 60)}m`', (n: number) => `${n}m`),
    hours: shaped(VIEWS, '`${Math.floor(s / 3600)}h`', (n: number) => `${n}h`),
    days: shaped(VIEWS, '`${Math.floor(s / 86400)}d`', (n: number) => `${n}d`),
    /** How long ago, in a sentence (phone-text.js `ago`). */
    justNow: from(PHONE_TEXT, 'just now'),
    minutesAgo: shaped(PHONE_TEXT, '`${Math.floor(s / 60)}m ago`', (n: number) => `${n}m ago`),
    hoursAgo: shaped(PHONE_TEXT, '`${Math.floor(s / 3600)}h ago`', (n: number) => `${n}h ago`),
    daysAgo: shaped(PHONE_TEXT, '`${Math.floor(s / 86400)}d ago`', (n: number) => `${n}d ago`),
  },
} as const;

/**
 * The one limit card when no other account can take the agent, as the Mac says it
 * (account-groups-text.js noneFreeWords, conversation.js renderNoneFree).
 */
export const LIMIT = {
  noneFreeTitle: from(ACCOUNT_GROUPS_TEXT, 'Usage limit reached'),
  noneFreeText: shaped(ACCOUNT_GROUPS_TEXT, "', and no other account can take this agent right now'", (account: string, free: number) => `${account || "This agent's account"} reached its usage limit${free ? '' : ', and no other account can take this agent right now'}.`),
  choices: from(CONVERSATION, 'What to do'),
  wait: from(ACCOUNT_GROUPS_TEXT, 'Wait for the reset'),
  waitRetries: shaped(ACCOUNT_GROUPS_TEXT, '`Overseer retries at ${retryClock}`', (clock: string) => `Overseer retries at ${clock}`),
  waitRetriesThen: from(ACCOUNT_GROUPS_TEXT, 'Overseer retries when it resets'),
  waitAt: shaped(ACCOUNT_GROUPS_TEXT, '`Retry at ${resetClock}`', (clock: string) => `Retry at ${clock}`),
  waitLater: from(ACCOUNT_GROUPS_TEXT, 'Retry later from here'),
  now: from(ACCOUNT_GROUPS_TEXT, 'Run it now on another account'),
  nowFree: shaped(ACCOUNT_GROUPS_TEXT, "`${free} signed-in account${free === 1 ? '' : 's'}`", (n: number) => `${n} signed-in account${plural(n)}`),
  local: from(ACCOUNT_GROUPS_TEXT, 'Use a local model'),
  localHint: from(ACCOUNT_GROUPS_TEXT, 'On this computer, with Ollama'),
  runOn: from(CONVERSATION, 'Accounts to run it on'),
  resetsAt: shaped(CONVERSATION, '`Resets at ${resetClock(resetsAt)}`', (clock: string) => `Resets at ${clock}`),
} as const;

/** Sentences only the phone has. Plain words, short. */
export const PHONE_ONLY = {
  filter: { all: 'All', active: 'Active', needs: TEXT.agents.needsYou },
  sending: 'Sending',
  notSent: 'Not sent',
  answeredBy: (who: string): string => `by ${who}`,
  noMatches: 'No agents match.',
  noActive: 'No agents are working.',
  nothingNeedsYou: 'Nothing needs you.',
  notShown: (why: string): string => (why ? `Not shown: ${why}.` : 'Not shown.'),
  newFile: 'New file',
  deletedFile: 'Deleted file',
  renamedFrom: (path: string): string => `Renamed from ${path}`,
  conflicted: 'Conflicted',
} as const;

/** "Needs you" for waiting_for_user; an unknown status with its underscores as spaces (ui.js statusText). */
/** The Notice kinds a run's chat draws as a card for how it ended outside a turn (notice-model.js KINDS). */
export type NoticeKind = 'failed' | 'stopped';

/**
 * Notices (extension/media/notice-model.js): what the phone needs of the one
 * model to draw a run's end as the Mac's chat does. test/text.test.ts checks both against the
 * model and its renderer (notice-card.js) themselves, loaded as the chat's page loads them.
 */
export const NOTICE = {
  /** The Notice an end status is (fromEvent's `status` case), for the statuses the chat draws an end for. */
  ofStatus(status: string): NoticeKind | null {
    return status === 'failed' || status === 'disconnected' ? 'failed' : status === 'interrupted' ? 'stopped' : null;
  },
  /** Each kind's mark (notice-card.js ICON). */
  icon: { failed: 'error', stopped: 'circle-slash' } as Readonly<Record<NoticeKind, string>>,
};

/** What the phone reads of an agent's request to word it (the protocol's PendingRequest). */
export interface AskedRequest {
  readonly family?: string | null;
  readonly lifecycle?: string | null;
  readonly capability?: { readonly name?: string | null; readonly server?: string | null } | null;
  readonly preview?: { readonly kind?: string | null } | null;
  readonly external_step?: { readonly site?: string | null } | null;
  readonly decided?: { readonly effect?: string | null; readonly label?: string | null } | null;
  readonly actor?: { readonly origin?: string | null } | null;
}

const ASKS = {
  command: from(NOTICE_MODEL, 'run a command'),
  file: from(NOTICE_MODEL, 'change files'),
  plan: from(NOTICE_MODEL, 'start its plan'),
  use: shaped(NOTICE_MODEL, "`use ${toolName(tool) || 'a tool'}`", (tool: string) => `use ${tool || 'a tool'}`),
  to: shaped(NOTICE_MODEL, '`${asks} to ${permissionFor(', (asks: string, what: string) => `${asks} to ${what}`),
  access: shaped(NOTICE_MODEL, '`${asks} for more access`', (asks: string) => `${asks} for more access`),
  question: from(NOTICE_MODEL, 'has a question'),
  questionPast: from(NOTICE_MODEL, 'had a question'),
  form: shaped(NOTICE_MODEL, '`${asks} for details${forServer}`', (asks: string, forServer: string) => `${asks} for details${forServer}`),
  externalForm: shaped(NOTICE_MODEL, '`${asks} for a form${forServer} that Overseer cannot show`', (asks: string, forServer: string) => `${asks} for a form${forServer} that Overseer cannot show`),
  verification: shaped(NOTICE_MODEL, '`${asks} you to confirm it is you${forServer}`', (asks: string, forServer: string) => `${asks} you to confirm it is you${forServer}`),
  url: shaped(NOTICE_MODEL, "`${asks} you to open ${site || 'a web page'}${forServer}`", (asks: string, site: string, forServer: string) => `${asks} you to open ${site || 'a web page'}${forServer}`),
  other: shaped(NOTICE_MODEL, '`${asks} something Overseer cannot answer yet`', (asks: string) => `${asks} something Overseer cannot answer yet`),
  forServer: shaped(NOTICE_MODEL, '` for ${capability.server}`', (server: string) => ` for ${server}`),
  wants: shaped(NOTICE_MODEL, '`Wants to ${permissionFor(typed[1], a.native_tool)}`', (what: string) => `Wants to ${what}`),
};

const DECIDED: Readonly<Record<string, string>> = {
  allow_once: from(NOTICE_MODEL, 'allowed this once'), allow_session: from(NOTICE_MODEL, 'allowed this for the session'),
  policy_amendment: from(NOTICE_MODEL, 'allowed this and set the rule it offered'), deny: from(NOTICE_MODEL, 'denied this'),
  cancel: from(NOTICE_MODEL, 'cancelled this'), submit: from(NOTICE_MODEL, 'answered this'),
};
const SETTLED = {
  plan: from(NOTICE_MODEL, 'approved the plan'),
  keepPlanning: from(NOTICE_MODEL, 'chose to keep planning'),
  chose: shaped(NOTICE_MODEL, '`chose "${label}"`', (label: string) => `chose "${label}"`),
  fromPhone: from(NOTICE_MODEL, ' from the phone'),
  byVoice: from(NOTICE_MODEL, ' by voice'),
  afterYes: from(NOTICE_MODEL, ', after your yes'),
  cancelled: from(NOTICE_MODEL, 'The agent cancelled this request'),
  ended: from(NOTICE_MODEL, 'The agent stopped before this was answered'),
  unknown: from(NOTICE_MODEL, 'The agent may have stopped before this was answered'),
  notNeeded: from(NOTICE_MODEL, 'The agent no longer needs this'),
};
const OPEN_REQUEST = ['pending', 'claimed', 'uncertain', 'unsupported'];

/** A request that still waits, by its state (pending-requests.js `waiting`). */
export const REQUEST_WAITING: Readonly<Record<string, string>> = {
  pending: from(PENDING_REQUESTS, 'Needs your answer'), claimed: from(PENDING_REQUESTS, 'Answer being checked'),
  uncertain: from(PENDING_REQUESTS, 'Delivery uncertain; refresh before another answer'), unsupported: from(PENDING_REQUESTS, 'This request cannot be answered in Overseer yet'),
};

/** What a yes-or-no request is for: "use Write", "run a command" (notice-model.js permissionFor). */
function permissionFor(family: string, tool: unknown, plan = false): string {
  if (family === 'command') return ASKS.command;
  if (family === 'file') return ASKS.file;
  if (plan) return ASKS.plan;
  return ASKS.use(plainTool(tool));
}

/** A request after the agent's name: "asks to use Write"; `past`: "asked to use Write" (notice-model.js requestAsks). */
export function requestAsks(p: AskedRequest, past = false): string {
  const forServer = p.capability?.server ? ASKS.forServer(p.capability.server) : '';
  const asks = past ? 'asked' : 'asks';
  switch (p.family) {
    case 'tool': case 'command': case 'file': return ASKS.to(asks, permissionFor(p.family, p.capability?.name, p.preview?.kind === 'plan'));
    case 'permissions': return ASKS.access(asks);
    case 'questions': return past ? ASKS.questionPast : ASKS.question;
    case 'form': return ASKS.form(asks, forServer);
    case 'external_form': return ASKS.externalForm(asks, forServer);
    case 'verification': return ASKS.verification(asks, forServer);
    case 'url': return ASKS.url(asks, String(p.external_step?.site || ''), forServer);
    default: return ASKS.other(asks);
  }
}

/** An answered or closed request in one line: "You allowed this once"; '' while it is open (notice-model.js settledWords). */
export function settledWords(p: AskedRequest): string {
  if (!p || OPEN_REQUEST.includes(String(p.lifecycle))) return '';
  const effect = p.decided?.effect || '';
  if (effect || p.lifecycle === 'answered_awaiting_native') {
    const origin = p.actor?.origin;
    const who = origin === 'confirmed_overseer' ? 'Overseer' : 'You';
    const where = origin === 'device' ? SETTLED.fromPhone : origin === 'confirmed_voice' ? SETTLED.byVoice : origin === 'confirmed_overseer' ? SETTLED.afterYes : '';
    return `${who} ${decisionWords(p, effect)}${where}`;
  }
  if (p.lifecycle === 'cancelled') return SETTLED.cancelled;
  if (p.lifecycle === 'process_ended') return SETTLED.ended;
  if (p.lifecycle === 'process_unknown') return SETTLED.unknown;
  return SETTLED.notNeeded;
}

function decisionWords(p: AskedRequest, effect: string): string {
  const plan = p.preview?.kind === 'plan';
  if (plan && effect === 'allow_once') return SETTLED.plan;
  if (plan && effect === 'deny') return SETTLED.keepPlanning;

  const label = effect === 'policy_amendment' ? String(p.decided?.label || '') : '';
  if (label && !/native/i.test(label)) return SETTLED.chose(label);

  return (Object.hasOwn(DECIDED, effect) ? DECIDED[effect] : undefined) ?? DECIDED['submit'] ?? '';
}

/** Needs you's words for an agent that asks a permission (notice-model.js fromAttention). */
export function wantsWords(attention: { readonly tool?: string | null; readonly typed_native?: boolean | null; readonly native_tool?: string | null } | null | undefined): string {
  const tool = String(attention?.tool || '');
  const typed = attention?.typed_native ? /^Native (\w+) request$/.exec(tool) : null;
  return typed ? ASKS.wants(permissionFor(String(typed[1]), attention?.native_tool)) : TEXT.agents.wantsToUse(tool || 'a tool');
}

export function statusText(status: string | null | undefined): string {
  const known = status ? (TEXT.status[status] ?? continuityState(status)?.text) : undefined;
  return known ?? String(status || 'unknown').replace(/_/g, ' ');
}

/** One of Continuity's states, or undefined for any other. */
export function continuityState(status: string | null | undefined): { readonly text: string; readonly icon: string; readonly active: boolean } | undefined {
  return status && Object.hasOwn(TEXT.continuityStates, status) ? TEXT.continuityStates[status] : undefined;
}

/** The agents list's word for a status: "working", "needs you" (views.js). */
export function listStatusText(status: string): string {
  // views.js adds Continuity's states to its STATUS_TEXT, in lower case.
  return TEXT.listStatus[status] ?? continuityState(status)?.text.toLowerCase() ?? status;
}

/** "now", "5m", "2h", "3d": how long ago in the agents list (views.js `ago`). */
export function ago(ms: number | null | undefined, now: number): string {
  if (!ms) return '';
  const s = Math.max(0, (now - ms) / 1000);
  if (s < 60) return TEXT.time.now;
  if (s < 3600) return TEXT.time.minutes(Math.floor(s / 60));
  if (s < 86400) return TEXT.time.hours(Math.floor(s / 3600));
  return TEXT.time.days(Math.floor(s / 86400));
}

/** "just now", "5m ago", "2h ago", "3d ago": how long ago in a sentence (phone-text.js `ago`, without its date). */
export function agoInWords(ms: number | null | undefined, now: number): string {
  if (!ms) return '';
  const s = Math.max(0, (now - ms) / 1000);
  if (s < 60) return TEXT.time.justNow;
  if (s < 3600) return TEXT.time.minutesAgo(Math.floor(s / 60));
  if (s < 86400) return TEXT.time.hoursAgo(Math.floor(s / 3600));
  return TEXT.time.daysAgo(Math.floor(s / 86400));
}

/** "12s", "3m 4s", "1h 2m" (ui.js `duration`). */
export function duration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || (!ms && ms !== 0)) return '';
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
}

/** 18423 becomes "18k", 1204 "1.2k", 2500000 "2.5M" (ui.js `compact`). */
export function compact(n: number): string {
  return n >= 1e6 ? (n / 1e6).toFixed(1).replace(/\.0$/, '') + 'M' : n >= 1e4 ? Math.round(n / 1e3) + 'k' : n >= 1e3 ? (n / 1e3).toFixed(1).replace(/\.0$/, '') + 'k' : String(n);
}

/** The last part of a path (ui.js `basename`). */
export function basename(path: unknown): string {
  const s = String(path || '');
  return s.split('/').filter(Boolean).pop() || s;
}

/** The first line that says something, cut to `max` (ui.js `firstLine`). */
export function firstLine(value: unknown, max = 120): string {
  const line = String(value || '').split('\n').find(x => x.trim()) || '';
  return line.length > max ? line.slice(0, max - 1).trimEnd() + '…' : line;
}

/** "~/…/last/two" for a long path (ui.js `shortPath`). `home` is the Mac's home folder, when known. */
export function shortPath(path: unknown, home = '', keep = 2): string {
  if (!path) return '';
  let s = String(path);
  if (home && s.startsWith(home + '/')) s = '~' + s.slice(home.length);
  const parts = s.split('/').filter(Boolean);
  if (parts.length <= keep + 1) return s;
  return (s.startsWith('~') ? '~/…/' : '…/') + parts.slice(-keep).join('/');
}
