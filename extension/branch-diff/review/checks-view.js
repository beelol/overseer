// Local results for the exact revisions in Diffs. Opening the panel checks the remaining files.
'use strict';

function checksView({ node, post, scan, jump }) {
  const toggle = node('button', 'review-checks');
  const document = toggle.ownerDocument;
  toggle.id = 'review-checks';
  const icon = node('span', 'codicon codicon-checklist');
  icon.setAttribute('aria-hidden', 'true');
  const label = node('span', 'checks-label', 'Checks');
  toggle.append(icon, label);
  toggle.setAttribute('aria-expanded', 'false');
  toggle.setAttribute('aria-controls', 'checks-panel');
  toggle.hidden = true;
  document.getElementById('hide-accepted-left').before(toggle);

  const panel = node('section', 'checks-panel');
  panel.id = 'checks-panel';
  panel.hidden = true;
  panel.setAttribute('aria-label', 'Checks on changes');
  document.getElementById('file-toolbar').after(panel);
  const summary = node('strong');
  const result = node('span', 'test-result');
  result.setAttribute('role', 'status');
  const run = node('button', 'test-run', 'Run project tests…');
  run.id = 'run-project-tests';
  const details = node('details');
  const output = node('pre');
  const disclosure = node('summary');
  const arrow = node('span', 'codicon codicon-chevron-right');
  arrow.setAttribute('aria-hidden', 'true');
  disclosure.append(arrow, node('span', '', 'Local test output'));
  details.append(disclosure, output);
  details.hidden = true;
  const head = node('div', 'checks-head');
  head.append(summary, run);
  const list = node('ul');
  panel.append(head, node('p', '', 'Checks for conflict markers, trailing whitespace and invalid JSON.'), list, result, details);
  let snapshot, rows, tests, lastList;
  toggle.addEventListener('click', () => {
    panel.hidden = !panel.hidden;
    toggle.setAttribute('aria-expanded', String(!panel.hidden));
    if (!panel.hidden) { render(); scan(); }
  });
  run.addEventListener('click', () => {
    const type = tests?.state === 'running' ? 'stopProjectTests' : 'projectTests';
    if (!run.disabled) post({ type, version: snapshot.version, runId: snapshot.overseer.runId });
  });

  function render() {
    const entries = snapshot?.entries.filter(entry => !entry.browsed && entry.status !== 'D') || [];
    const running = tests?.state === 'running';
    const busy = running || tests?.state === 'asking';
    toggle.hidden = !snapshot?.overseer?.runId || (!busy && !snapshot.entries.some(entry => !entry.browsed));
    if (toggle.hidden) { panel.hidden = true; toggle.setAttribute('aria-expanded', 'false'); return; }
    let checked = 0;
    const findings = [];
    for (const entry of entries) {
      const stats = rows.get(entry.id)?.classification;
      if (snapshot.cached || entry.pending || stats?.revision !== entry.revision || !stats?.issues) continue;
      checked++;
      for (const issue of stats.issues) {
        if (findings.length >= 20) break;
        const where = entry.path + (issue.line ? ' · line ' + issue.line : '');
        findings.push({ id: entry.id, text: where + ' — ' + issue.message });
      }
    }
    const pending = snapshot.cached || snapshot.checking || entries.some(e => e.pending || e.unsaved);
    const finished = ['failed', 'passed'].includes(tests?.state);
    const stale = tests?.state === 'stale' || (finished && (tests.version !== snapshot.version || pending));
    run.disabled = !running && (busy || pending);
    run.textContent = running ? 'Stop tests' : 'Run project tests…';
    run.title = running ? 'Stop this test run' : 'Review the command and approve one test run.';
    details.hidden = stale || !tests?.output;
    if (details.hidden) details.open = false;
    const shown = details.hidden ? '' : tests.output;
    if (output.textContent !== shown) output.textContent = shown;
    result.dataset.state = stale ? 'stale' : tests?.state || '';
    const states = { passed: 'Tests passed', failed: 'Tests failed', running: 'Testing…' };
    const testState = stale ? 'Tests outdated' : states[tests?.state];
    const issues = findings.length;
    const issueCount = issues === 20 ? '20+' : String(issues);
    if (issues) label.textContent = issueCount + (issues === 1 ? ' issue' : ' issues');
    else label.textContent = testState || 'Checks';
    toggle.dataset.warning = String(!!issues || result.dataset.state === 'failed');
    const count = checked === 1 && entries.length === 1 ? '1 file checked' : checked + ' of ' + entries.length + ' files checked';
    summary.textContent = count + (issues || !checked ? '' : ' · No issues found');
    toggle.title = 'Checks · ' + summary.textContent + '. Open for details and project tests.';
    toggle.setAttribute('aria-label', toggle.title + ' · ' + label.textContent);
    if (stale) result.textContent = 'Files changed. Run tests again for the current changes.';
    else if (tests) result.textContent = [testState, tests.text].filter(Boolean).join(' · ');
    else result.textContent = pending ? 'Save edits and finish loading files to run tests.' : '';
    if (panel.hidden) return;
    const signature = JSON.stringify(findings);
    if (signature === lastList) return;
    lastList = signature;
    list.replaceChildren();
    for (const item of findings) {
      const line = node('li');
      const link = node('button', 'check-issue', item.text);
      link.addEventListener('click', () => jump(item.id));
      line.append(link);
      list.append(line);
    }
    if (issues >= 20) list.append(node('li', '', 'Showing the first 20 issues.'));
  }

  return {
    get open() { return !panel.hidden; },
    update(next, files) { snapshot = next; rows = files; render(); },
    result(value) { tests = value; render(); },
  };
}

module.exports = { checksView };
