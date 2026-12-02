// Actual shipped HTML, scripts and CSS run at each measured native pane size.
// Only host messages/theme variables are captured; responsive DOM/styles are never replayed.
const fs = require('fs'), path = require('path'), assert = require('node:assert/strict');
const { ORIGIN, agentShell, dashboardShell } = require('../ui/presentation-fixture');
const { auditExpression } = require('../ui/audit');
// Playwright finds its browsers under $HOME's cache, but the standalone matrix runs with
// HOME=/var/empty. Use the cache of the account running this process (its passwd entry, not
// $HOME) when it exists; nothing else there is read. An explicit setting always wins.
function playwrightBrowsers() {
  if (process.env.PLAYWRIGHT_BROWSERS_PATH || process.env.CHROME_PATH) return;
  const os = require('os');
  let home; try { home = os.userInfo().homedir; } catch { return; }
  if (!home || home === os.homedir()) return;
  const cache = process.platform === 'darwin' ? path.join(home, 'Library/Caches/ms-playwright')
    : process.platform === 'win32' ? path.join(home, 'AppData/Local/ms-playwright') : path.join(home, '.cache/ms-playwright');
  if (fs.existsSync(cache)) process.env.PLAYWRIGHT_BROWSERS_PATH = cache;
}
module.exports = async function presentationMatrix({extensionRoot, jobs, evidence}) {
  playwrightBrowsers();
  const {chromium} = require(process.env.PLAYWRIGHT_MODULE || require.resolve('playwright', {paths:[path.join(__dirname)]}));
  const browser = await chromium.launch({headless:true, executablePath:process.env.CHROME_PATH});
  const results = []; let negativeChecked = false;
  try {
    // Exercise the actual audit expression on real browser controls before
    // using it as the presentation oracle. Word labels are not icon buttons.
    const oracle = await browser.newPage();
    const words = ['No','OK','Go','7','1/9'];
    const glyphs = ['x','i','v','?','×','⋯','\ueabf','👨‍👩‍👧‍👦',''];
    await oracle.setContent(words.map((word,i)=>`<button id="word-${i}">${word}</button>`).join('') +
      '<button id="no-with-icon"><svg aria-hidden="true"></svg>No</button>' +
      glyphs.map((glyph,i)=>`<button id="glyph-${i}">${glyph}</button>`).join('') +
      '<button id="name-only" aria-label="Close">×</button><button id="tip-only" title="Close">×</button>' +
      '<button id="named-icon" aria-label="Close" title="Close">×</button>');
    const oracleResult = await oracle.evaluate(auditExpression());
    assert.equal(oracleResult.unnamed.length,glyphs.length+2,'all glyphs and each missing-name/missing-tooltip boundary fail');
    for(let i=0;i<glyphs.length;i++)assert(oracleResult.unnamed.some(row=>row.html.includes(`id="glyph-${i}"`)));
    assert(oracleResult.unnamed.every(row=>!row.html.includes('id="word-')&&!row.html.includes('id="no-with-icon"')&&!row.html.includes('id="named-icon"')));
    fs.mkdirSync(path.join(evidence,'browser'),{recursive:true});
    fs.writeFileSync(path.join(evidence,'browser','icon-oracle-regression.json'),JSON.stringify({readableLabels:words,unnamedGlyphs:glyphs.length,missingNameAndTooltipBoundaries:2,actual:oracleResult},null,2));
    await oracle.close();
    // One live renderer per kind/theme, matching the native scenario's retained
    // component across widths. Responsive scripts run on every viewport change.
    const groups = new Map();
    for (const job of jobs) {
      const key = JSON.stringify([job.kind,job.inputs.className,job.inputs.variables,job.inputs.attrs.runId]);
      if (!groups.has(key)) groups.set(key,[]);
      groups.get(key).push(job);
    }
    const queue = [...groups.values()];
    const worker = async () => {
      for (let group; (group=queue.shift());) {
        const job=group[0];
        const context = await browser.newContext({viewport:{width:job.inputs.width,height:job.inputs.height}});
        try {
          const page = await context.newPage(), errors=[];
          page.on('pageerror', error => errors.push(error.message));
          const css = ':root{' + Object.entries(job.inputs.variables).map(([name,value])=>`${name}:${value}`).join(';') + '}';
          let html = job.kind==='agent' ? agentShell(extensionRoot, job.inputs.attrs) : dashboardShell(extensionRoot,job.inputs.attrs);
          html = html.replace('</head>',`<link rel="stylesheet" href="${ORIGIN}theme.css"></head>`).replace('<body ',`<body class="${job.inputs.className}" `);
          await context.route(ORIGIN+'**',async route=>{
            const relative=decodeURIComponent(new URL(route.request().url()).pathname).replace(/^\/+/, '');
            if(relative==='frame.html')return route.fulfill({body:html,contentType:'text/html'});
            if(relative==='theme.css')return route.fulfill({body:css,contentType:'text/css'});
            const file=path.resolve(extensionRoot,relative);
            if(!file.startsWith(path.resolve(extensionRoot)+path.sep))return route.abort();
            if(!fs.existsSync(file))throw Error('Missing packaged presentation asset: '+relative);
            await route.fulfill({path:file});
          });
          await page.addInitScript(()=>{
            let state={};
            window.acquireVsCodeApi=()=>({getState:()=>state,setState:value=>(state=value),postMessage:message=>{(window.__presentationPosts ||= []).push(message)}});
          });
          await page.goto(ORIGIN+'frame.html');
          await page.waitForFunction(()=>window.OverseerChat && (window.__presentationPosts||[]).some(m=>m.type==='ready'));
          for (const job of group) {
          await page.setViewportSize({width:job.inputs.width,height:job.inputs.height});
          await page.evaluate(messages=>{for(const data of messages)window.dispatchEvent(new MessageEvent('message',{data}));},job.messages);
          if(job.kind==='agent'){
            await page.locator(`#view-mode button[data-view="${job.view}"]`).click();
            await page.waitForFunction(view=>document.body.dataset.view===view,job.view);
            if(job.view==='chat')await page.locator('#agent-chat-view #conv .turn').first().waitFor();
            else await page.locator('#audit-list li').first().waitFor();
          }else{
            await page.waitForFunction(()=>!!document.querySelector('[data-chip="repo"]')?.textContent && !document.querySelector('[data-chip="repo"]').textContent.includes('Loading'));
          }
          await page.evaluate(()=>document.fonts.ready);
          // Renderer completion and two animation frames, rather than a fixed settle sleep.
          await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
          const values=await page.evaluate(`[${job.roots.map(opts=>auditExpression({...opts,drop:job.drop})).join(',')}]`);
          assert.equal(errors.length,0,errors.join('\n'));
          assert(values.every(value=>!value.missing),JSON.stringify({view:job.name,values}));
          const file=path.join(evidence,'browser',`${job.name}-${job.key.replace(/[^a-z0-9-]/gi,'-')}.png`);
          fs.mkdirSync(path.dirname(file),{recursive:true});await page.screenshot({path:file});
          const result={name:job.name,key:job.key,values,screenshot:file,viewport:{width:job.inputs.width,height:job.inputs.height},guidanceLength:await page.evaluate(()=>document.getElementById('composer-hint')?.textContent.trim().length||0),posts:await page.evaluate(()=>window.__presentationPosts)};
          if (!negativeChecked && job.roots[0].root==='body') {
            negativeChecked=true;
            await page.evaluate(()=>{const button=document.createElement('button');button.id='presentation-negative';button.textContent='?';document.body.append(button)});
            const negative=await page.evaluate(auditExpression({...job.roots[0],drop:job.drop}));
            assert(negative.unnamed.length>values[0].unnamed.length,'deliberate unnamed icon must fail the original icon-name predicate');
            result.negative={mutation:'unnamed icon-only button',originalPredicateFailed:negative.unnamed.length>0,addedUnnamed:negative.unnamed.length-values[0].unnamed.length};
            await page.locator('#presentation-negative').evaluate(button=>button.remove());
          }
          results.push(result);
          fs.writeFileSync(path.join(evidence,'browser','matrix-partial.json'),JSON.stringify(results,null,2));
          }
        }finally{await context.close();}
      }
    };
    await Promise.all([worker(),worker()]);
    console.log(`Shipped renderer presentation matrix PASS (${results.length} cases)`);
    return results;
  }finally{await browser.close();}
};
