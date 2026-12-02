// Matching real-host captures. Uses existing actors, native theme selection and
// actual renderer geometry; never substitutes a webview mock or changes drafts.
module.exports = async function matrix({ s, readyHome, accountId, runId, check }) {
  const results = [];
  for (const theme of ['Overseer Dark', 'Overseer Light', 'Overseer']) {
    await s.cdp.command('Preferences: Color Theme'); await s.cdp.type(theme);
    const point = await s.cdp.waitFor(`(() => {
      const row=[...document.querySelectorAll('.quick-input-list .monaco-list-row')].find(r=>r.querySelector('.label-name')?.textContent.trim()===${JSON.stringify(theme)});
      if(!row)return null;const r=row.getBoundingClientRect();return r.width&&r.height?{x:r.x+r.width/2,y:r.y+r.height/2}:null;
    })()`, 10000, 'exact installed Overseer theme');
    await s.cdp.click(point.x, point.y);
    for (const width of [1600, 1000]) {
      await s.quiet.main(`require('electron').BrowserWindow.getAllWindows()[0].setBounds({width:${width},height:900})`);
      await s.cdp.waitFor(`innerWidth>=${width-30}&&innerWidth<=${width+10}`, 10000);
      await s.selectRun(runId);
      let agent = await s.agentView(runId);
      await agent.eval(`document.querySelector('#view-mode [data-view="audit"]').click()`);
      await agent.waitFor(`document.body.dataset.vscodeThemeName===${JSON.stringify(theme)}&&document.body.dataset.view==='audit'&&document.querySelectorAll('#audit-list li[data-kind="turn"]').length>0`, 15000);
      let home = await readyHome(accountId);
      await home.waitFor(`document.body.dataset.vscodeThemeName===${JSON.stringify(theme)}`, 10000);
      const preserved = await home.eval(`document.querySelector('#task').value==='Preserve primary parity draft'`);
      check(`${theme} ${width}px keeps actual Audit and independent primary draft`, preserved);
      const slug = theme.toLowerCase().replaceAll(' ', '-') + '-' + width;
      await agent.eval('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
      await s.screenshot('matrix-audit-' + slug);
      await home.eval(`document.querySelector('#home-agent-grid').click()`);
      const grid = await s.editorView(`document.body.dataset.gridOnly==='1'&&!!document.querySelector('.agent-grid-board')`);
      await grid.waitFor(`document.body.dataset.vscodeThemeName===${JSON.stringify(theme)}&&document.querySelectorAll('iframe.agent-surface').length===3&&[...document.querySelectorAll('iframe.agent-surface')].every(f=>f.contentDocument?.body.dataset.view==='audit'&&f.contentDocument.querySelectorAll('#audit-list li[data-kind="turn"]').length>0)`, 20000);
      await grid.eval('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
      const geometry = await grid.eval(`(() => {
        const heads=[...document.querySelectorAll('.agent-grid-tile-head')];
        return heads.map(head=>{const name=head.querySelector('strong'),box=head.getBoundingClientRect();return {
          title:name.textContent,readable:name.scrollWidth<=name.clientWidth+1,
          controlsFit:[...head.querySelectorAll('button')].every(b=>{const r=b.getBoundingClientRect();return r.left>=box.left&&r.right<=box.right;})
        };});
      })()`);
      check(`${theme} ${width}px Grid keeps readable actor identities and controls`, geometry.length===3&&geometry.every(row=>row.readable&&row.controlsFit), geometry);
      await s.screenshot('matrix-grid-' + slug);
      results.push({ theme, width, geometry });
    }
  }
  return results;
};
