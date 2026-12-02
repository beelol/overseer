// Original AC76 native geometry oracle shared with the packaged browser migration.
function audit() {
      const box = e => e.getBoundingClientRect();
      const oneLine = el => { const kids = [...el.children].filter(k => k.offsetParent && box(k).width > 0 && getComputedStyle(k).position !== 'absolute'); const mids = kids.map(k => { const b = box(k); return b.top + b.height / 2; }); return { ok: mids.every(m => Math.abs(m - mids[0]) <= 6), height: Math.round(box(el).height) }; };
      const toolbar = oneLine(document.getElementById('toolbar'));
      const headers = [...document.querySelectorAll('.file-header')].filter(h => h.offsetParent).map(h => ({ file: h.querySelector('.file-path')?.textContent, ...oneLine(h) }));
      // Hunk controls against every text glyph run in the modified editor of the same file.
      const overlaps = [];
      for (const bar of document.querySelectorAll('.hunk-actions')) {
        const b = box(bar); if (!b.width) continue;
        const file = bar.closest('.diff-file');
        for (const span of file.querySelectorAll('.editor.modified .view-line span span, .modified-in-monaco-diff-editor .view-line span span')) {
          if (!span.textContent.trim()) continue;
          const r = box(span);
          if (r.right > b.left + 1 && r.left < b.right - 1 && r.bottom > b.top + 1 && r.top < b.bottom - 1) { overlaps.push({ file: file.querySelector('.file-path')?.textContent, text: span.textContent.slice(0, 30) }); break; }
        }
      }
      const doc = document.documentElement;
      const bar = document.getElementById('toolbar');
      const overflow = doc.scrollWidth > doc.clientWidth + 1 || bar.scrollWidth > bar.clientWidth + 1;
      // What sticks out, when something does: the page's widest elements and the toolbar's parts.
      const name = e => e.tagName.toLowerCase() + (e.id ? '#' + e.id : '') + (typeof e.className === 'string' && e.className ? '.' + e.className.trim().split(/\s+/).slice(0, 3).join('.') : '');
      const wide = !overflow ? [] : [...document.querySelectorAll('body *')].filter(e => e.offsetParent && box(e).right > doc.clientWidth + 1).map(e => ({ el: name(e), right: Math.round(box(e).right), width: Math.round(box(e).width) })).slice(0, 12);
      const parts = !overflow ? [] : [...bar.children].map(k => ({ el: name(k), width: Math.round(box(k).width), scroll: k.scrollWidth }));
      const sizes = { page: [doc.scrollWidth, doc.clientWidth], toolbar: [bar.scrollWidth, bar.clientWidth] };
      const rowsWithoutIcon = [...document.querySelectorAll('#tree .file')].filter(b => !b.querySelector('.codicon')).map(b => b.textContent);
      const card = [...document.querySelectorAll('.large-diff')].map(c => c.textContent);
      return { width: innerWidth, toolbar, headers, overlaps, overflow, wide, parts, sizes, rowsWithoutIcon, card, hunks: document.querySelectorAll('.hunk-actions').length };
}
function evaluateAudits(all) {
  const checks = []; const check = (name,ok,detail) => checks.push({name,ok:!!ok,detail});
    check('the review header stays on one line at 900, 1280 and 1600 px in both themes', all.every(a => a.toolbar.ok && a.toolbar.height <= 50), all.map(a => [a.theme, a.window, a.toolbar]));
    check('each file header stays on one line', all.every(a => a.headers.every(h => h.ok && h.height <= 46)), all.map(a => [a.window, a.headers.filter(h => !h.ok || h.height > 46)]));
    check('no hunk Accept/Revert control covers code', all.every(a => a.hunks >= 3 && a.overlaps.length === 0), all.map(a => [a.theme, a.window, a.hunks, a.overlaps]));
    check('nothing in the review overflows sideways', all.every(a => !a.overflow), all.map(a => [a.theme, a.window, a.overflow, ...(a.overflow ? [a.wide, a.parts, a.sizes] : [])]));
    check('file rows carry codicons', all.every(a => a.rowsWithoutIcon.length === 0), all[0].rowsWithoutIcon);
    check('a very large diff starts collapsed with its line count', all.every(a => a.card.some(c => /800 changed lines/.test(c))), all[0].card);
  return checks;
}
module.exports = {audit,evaluateAudits};
