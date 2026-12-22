// Context meter for an agent's chat head (G3 of the standalone audit): how full the agent's context
// window is, from the harness's own numbers (the daemon's `context` event: tokens in the main
// agent's last model call against its model's window). Nothing is guessed: with no reading the
// meter is hidden. Claude Code's compaction points come with the reading; past its warning point
// the meter turns to the waiting tone, and at its auto-compact point to the failed tone.
(function (global) {
  const k = n => n >= 1e6 ? `${+(n / 1e6).toFixed(n % 1e6 ? 1 : 0)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(n);
  const NAMES = { claude: 'Claude Code', codex: 'Codex', 'codex-app': 'Codex', opencode: 'OpenCode', 'opencode-serve': 'OpenCode', pi: 'Pi', antigravity: 'Antigravity' };

  /** payload -> { percent, fraction, tone: 'ok'|'warn'|'full', label, tip } or null when unknown. */
  function reading(p) {
    if (!p || typeof p !== 'object') return null;
    const who = NAMES[p.harness] || 'The agent';
    if (p.compacted) {
      const to = Number.isSafeInteger(p.post_tokens) ? ` to ${k(p.post_tokens)}` : '';
      const was = Number.isSafeInteger(p.pre_tokens) ? ` from ${k(p.pre_tokens)}${to} tokens` : '';
      return { percent: null, fraction: null, tone: 'ok', label: 'compacted', tip: `${who} compacted the conversation${was}. Its next reply reports the new size.` };
    }
    const used = p.used, window = p.window;
    if (!Number.isSafeInteger(used) || !Number.isSafeInteger(window) || used < 0 || window <= 0) return null;
    const fraction = Math.min(1, used / window), percent = Math.round(fraction * 100);
    const compactAt = Number.isSafeInteger(p.compact_at) && p.compact_at > 0 ? p.compact_at : undefined;
    const warnAt = Number.isSafeInteger(p.warn_at) && p.warn_at > 0 ? p.warn_at : undefined;
    const tone = compactAt ? (used >= compactAt ? 'full' : used >= (warnAt ?? compactAt) ? 'warn' : 'ok') : fraction >= 0.9 ? 'full' : fraction >= 0.8 ? 'warn' : 'ok';
    const lines = [`Context: ${percent}% used, ${k(used)} of ${k(window)} tokens${p.model ? ` (${p.model})` : ''}.`];
    if (compactAt && p.harness === 'opencode-serve') {
      lines.push(`OpenCode automatically summarizes near ${compactAt.toLocaleString('en-US')} tokens (${Math.round(compactAt / window * 100)}%).`);
    } else if (compactAt) {
      const left = Math.max(0, compactAt - used);
      lines.push(used >= compactAt ? `${who} compacts the conversation on its next model call (at about ${k(compactAt)}).`
        : `${who} compacts on its own at about ${k(compactAt)} tokens (${Math.round(compactAt / window * 100)}%): ${k(left)} to go. /compact does it now.`);
    } else lines.push(`${who} did not report when it compacts.`);
    return { percent, fraction, tone, label: `${percent}%`, tip: lines.join('\n') };
  }

  /** Fills (or hides) the meter element: a slim bar and "62%". */
  function render(node, p) {
    const r = reading(p);
    if (r?.percent == null) {
      for (const key of ['aria-valuenow', 'aria-valuemin', 'aria-valuemax']) node.removeAttribute(key);
    }
    node.hidden = !r;
    if (!r) { node.replaceChildren(); node.removeAttribute('title'); return r; }
    const el = global.OverseerUI.el;
    const bar = el('span', 'context-bar'), fill = el('span', 'context-fill');
    fill.style.width = r.fraction == null ? '0%' : `${Math.max(2, r.percent)}%`;
    bar.append(fill);
    node.replaceChildren(bar, el('span', 'context-label', r.label === 'compacted' ? 'compacted' : `${r.label} context`));
    node.dataset.tone = r.tone; node.title = r.tip;
    node.setAttribute('role', r.percent == null ? 'status' : 'meter'); node.setAttribute('aria-label', r.tip.split('\n')[0]);
    if (r.percent != null) { node.setAttribute('aria-valuenow', String(r.percent)); node.setAttribute('aria-valuemin', '0'); node.setAttribute('aria-valuemax', '100'); }
    return r;
  }

  global.OverseerContextMeter = { reading, render };
})(typeof window === 'object' ? window : globalThis);
