// The Notice card: the one renderer for everything an agent tells the owner
// (notice-model.js holds the shape), in the agent's chat and, bubbled, in Overseer's. "Notice" is the
// concept's name in the code only: the cards read like the chat's own cards, in the Continuity switch
// card's style (a head with its mark and a title, then one muted line). The Continuity switch card
// itself is drawn exactly as before (owner: no change to its look, words or markup); it is a Notice
// underneath so it can be routed. A kind whose card has its own controls (a permission's Allow /
// Deny, a usage limit's choices, a native question) keeps them and is marked by `label`.
(function () {
  const ui = window.OverseerUI, el = ui.el;
  const ICON = { permission: 'shield', question: 'question', stopped: 'circle-slash', finished: 'check', failed: 'error', out_of_usage: 'watch', limit: 'watch', switched: 'arrow-swap', routed: 'sparkle', compacted: 'fold', problem: 'warning' };
  const model = () => window.OverseerNoticeModel;

  /** Marks an existing card as a Notice card (its class and data; nothing visible is added). */
  function label(target, notice) {
    if (!target || !notice) return target;
    target.classList.add('notice-card', `notice-${notice.kind}`);
    target.dataset.noticeId = notice.id;
    target.dataset.noticeKind = notice.kind;
    target.dataset.noticeResolved = notice.resolved ? String(notice.resolved) : '';
    if (notice.started_by) target.dataset.startedBy = notice.started_by;
    return target;
  }

  /**
   * The Continuity switch card, word for word and element for element as the chat drew it before
   * Notices: its mark and "Continuity", then "Switched this agent to <the
   * account's logo> <its name>" ("Overseer moved its chat to …" in Overseer's own chat); from which
   * account and why are its tooltip and its screen-reader words.
   */
  function switched(notice, { harness } = {}) {
    const d = notice.data || {}, to = d.to || {}, from = d.from || {};
    const name = x => [x.group, x.account].filter(Boolean).join(' · ');
    // Who moved what (owner: name the actor): an agent's card says "Switched this agent to"; Overseer's
    // own chat, which Overseer moved itself, says "Overseer moved its chat to".
    const moved = d.subject === 'overseer' ? 'Overseer moved its chat to' : 'Switched this agent to';
    const s = el('div', 'sys account-switch switch-card'); s.dataset.reason = d.reason || '';
    if (d.subject) s.dataset.subject = d.subject;
    s.setAttribute('role', 'status');
    const said = `${moved} ${name(to) || 'another account'}${name(from) ? ` (was ${name(from)})` : ''}: ${notice.body}`;
    const head = el('div', 'switch-head'); const mark = el('span', 'cont-mark'); mark.setAttribute('aria-hidden', 'true');
    head.append(mark, el('strong', 'switch-title', 'Continuity'));
    const line = el('div', 'switch-line'); line.append(el('span', null, moved));
    const acct = el('span', 'switch-account');
    if (to.harness || harness) acct.append(ui.harnessMark(to.harness || harness));
    acct.append(el('span', 'ellipsis', name(to) || 'another account'));
    line.append(acct);
    s.append(head, line);
    s.setAttribute('aria-label', `Continuity. ${said}`);
    s.title = [said, d.started_on ? `Started on ${d.started_on}` : ''].filter(Boolean).join('\n');
    return s;
  }

  /**
   * A whole Notice card: its kind's icon and title, its line, its actions (one still to be built,
   * `todo`, is left out) and how it ended. `from` names the agent when it shows outside that agent's
   * chat. onAction(notice, action) answers one.
   */
  function render(notice, { onAction, from, harness } = {}) {
    if (notice.kind === 'switched') return switched(notice, { harness });
    const c = el('div', 'notice-card');
    c.setAttribute('role', 'group');
    c.setAttribute('aria-label', [from ? `From ${from}` : '', notice.title, notice.body].filter(Boolean).join('. '));
    if (from) c.append(el('div', 'notice-from ellipsis', `From ${from}`));
    const head = el('div', 'notice-head');
    head.append(ui.icon(ICON[notice.kind] || 'info', 'sm'), el('strong', 'notice-title', notice.title));
    c.append(head);
    // A path or a command is code (`data.code`): drawn as such, so it may break anywhere.
    if (notice.body) { const b = el('div', 'notice-line'); if (notice.data && notice.data.code) b.append(el('code', null, notice.body)); else b.textContent = notice.body; b.title = notice.body; c.append(b); }
    const ready = (notice.actions || []).filter(a => !a.todo);
    if (ready.length && !notice.resolved) {
      const row = el('div', 'notice-actions');
      for (const a of ready) {
        const b = el('button', 'btn sm' + (a.primary ? ' primary' : ''), a.label); b.type = 'button'; b.dataset.noticeAction = a.id;
        if (a.tip) b.title = a.tip;
        b.addEventListener('click', () => { for (const x of row.querySelectorAll('button')) x.disabled = true; if (onAction) onAction(notice, a); });
        row.append(b);
      }
      c.append(row);
    }
    const ended = model() ? model().endedWords(notice) : '';
    if (ended) c.append(el('div', 'notice-resolved', ended));
    return label(c, notice);
  }

  window.OverseerNoticeCard = { render, label, switched, ICON };
})();
