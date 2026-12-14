const fs = require('node:fs');
const path = require('node:path');

// The browser suite checks the full matrix. This checks native theme propagation
// and workbench-to-webview resizing, including the same geometry assertions.
async function checkComposerResponsive(s, cdp, view, check) {
  const settings = path.join(s.profile, 'User/settings.json');
  const config = JSON.parse(fs.readFileSync(settings, 'utf8'));
  try {
    // AC-109's widths: one row when wide, at most two rows below 900 px.
    for(const [theme,width] of ['Overseer Dark','Overseer Light'].flatMap(t=>[900,640,480,360].map(w=>[t,w]))){
     fs.writeFileSync(settings, JSON.stringify({ ...config, 'workbench.colorTheme': theme }));
     await view.waitFor(`document.body.dataset.vscodeThemeName===${JSON.stringify(theme)}`,15000);
     await require('./resize-webview')(cdp,view,width,1000,15000);
     await view.waitFor(`Math.abs(innerWidth-${width})<3 && !!document.querySelector('.composer-choices')?.getBoundingClientRect().width`,15000);
     const geometry=await view.eval(`(()=>{const row=document.querySelector('.composer-choices'),r=row.getBoundingClientRect(),box=document.querySelector('.composer.big').getBoundingClientRect();const controls=[...row.querySelectorAll('button.chip,button.cont-head,label.chip')].filter(b=>b.getBoundingClientRect().width).map(b=>{const q=b.getBoundingClientRect(),label=b.querySelector('.chip-label');return {name:b.getAttribute('aria-label')||b.dataset.chip,chip:b.dataset.chip,width:q.width,height:q.height,top:q.top,bottom:q.bottom,left:q.left,right:q.right,text:label?.textContent,labelWidth:label?.getBoundingClientRect().width,clipped:b.dataset.chip!=='repo'&&!!label&&label.clientWidth>0&&label.scrollWidth>label.clientWidth+1};});let rows=0,end=-Infinity;for(const c of [...controls].sort((a,b)=>a.top-b.top)){if(c.top>=end){rows++;end=c.bottom;}else end=Math.max(end,c.bottom);}return {window:innerWidth,row:{left:r.left,right:r.right,width:r.width,height:r.height},fieldBottom:box.bottom,rows,docOverflow:document.documentElement.scrollWidth>innerWidth+1,controls};})()`);
     // Six choices: Agent, Continuity, Auto routing, Permission mode (a one-word label, never clipped), Repository, Worktree.
     check(`${theme} home choices at editor ${width}px remain outside the field, readable and bounded${width>=900?' in one row':width>=360?' in at most two rows':''}`,geometry.controls.length===6&&Math.abs(geometry.window-width)<3&&!geometry.docOverflow&&(width<360||geometry.rows<=(width<900?2:1))&&geometry.controls.every(b=>b.left>=geometry.row.left-1&&b.right<=geometry.row.right+1&&b.top>=geometry.fieldBottom&&!b.clipped&&b.height<=70&&(!b.text||b.labelWidth>=40||b.labelWidth===0||b.chip==='mode'||b.chip==='permission')),geometry);
     await s.screenshot('composer-'+(theme==='Overseer Light'?'light-':'dark-')+width);
    }
  } finally {
    fs.writeFileSync(settings, JSON.stringify(config));
    await cdp.call('Emulation.clearDeviceMetricsOverride', {}, cdp.workbench);
    if (config['workbench.colorTheme']) {
      await view.waitFor(`document.body.dataset.vscodeThemeName===${JSON.stringify(config['workbench.colorTheme'])}`, 15000);
    }
  }
}

module.exports = { checkComposerResponsive };
