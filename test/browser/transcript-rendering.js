// T01–T07: actual shipped Agent/Chat code, normalized native host payloads and real browser input.
// Native parser, file/editor, sash/focus, streaming and performance checks are retained separately.
const fs = require('fs'), path = require('path'), assert = require('node:assert/strict');
const { ORIGIN, agentShell } = require('../ui/presentation-fixture');
const { auditExpression } = require('../ui/audit');
const { showcase, provenance } = require('./transcript-fixtures');
const themes = ['Overseer Dark', 'Overseer Light', 'Overseer'];
const themeFile = name => name === 'Overseer' ? 'overseer-color-theme.json' : `overseer-${name.split(' ')[1].toLowerCase()}-color-theme.json`;
function layout() {
  const col = document.querySelector('.chat-column').getBoundingClientRect(), scroller = document.querySelector('.chat-column').closest('.chat-scroll'), sr = scroller.getBoundingClientRect();
  const main = { left: sr.left, width: scroller.clientWidth, right: sr.left + scroller.clientWidth };
  const user = document.querySelector('#conv .msg.user'), agent = document.querySelector('#conv .msg.agent'), ur = user.getBoundingClientRect(), cs = getComputedStyle(user), as = getComputedStyle(agent);
  const md = agent.closest('.turn').querySelectorAll('.msg.agent .md'), last = md[md.length - 1], code = last.querySelector('.codeblock');
  return { columnWidth: Math.round(col.width), available: Math.round(main.width), centered: Math.abs((col.left - main.left) - (main.right - col.right)) <= 2, userRight: Math.round(col.right - ur.right), userBubble: cs.backgroundColor !== 'rgba(0, 0, 0, 0)' && parseFloat(cs.borderTopLeftRadius) >= 10,
    agentPlain: as.backgroundColor === 'rgba(0, 0, 0, 0)', h2: last.querySelector('h2')?.textContent, listItems: last.querySelectorAll('li').length, tableRows: last.querySelectorAll('tr').length,
    codeLang: code?.querySelector('.codeblock-lang')?.textContent, highlighted: !!code?.querySelector('[class^="hljs-"]'), link: last.querySelector('a')?.title,
    longPath: last.querySelector('.md-long')?.textContent, longPathTitle: last.querySelector('.md-long')?.title?.split('\n')[0],
    steps: document.querySelector('#conv .steps-fold > summary')?.textContent, edits: [...document.querySelectorAll('#conv .edit-path')].map(e => e.textContent), foot: document.querySelector('#conv .turn-foot')?.textContent,
    composerPinned: (() => { const c = document.querySelector('.chat-bottom').getBoundingClientRect(); return Math.round(innerHeight - c.bottom) < 4; })() };
}
const geometry = a => a.userBubble && a.agentPlain && a.userRight < 30 && a.centered && a.columnWidth === Math.min(768, a.available);
const markdown = a => /Done: sessions refresh once/.test(a.h2 || '') && a.listItems >= 3 && a.tableRows === 3 && a.codeLang === 'ts' && a.highlighted && /rfc6749/.test(a.link || '') && /^~?\/?…\//.test(a.longPath || '') && /session-refresh-coordinator\.ts$/.test(a.longPathTitle || '');
const folded = a => /6 steps/.test(a.steps || '') && a.edits.length >= 2 && /Done/.test(a.foot || '') && /\$0\.04/.test(a.foot || '') && a.composerPinned;
const readable = rows => rows.some(r => /^Read\s*README\.md/.test(r)) && rows.some(r => /^Ran\s*npm test/.test(r)) && rows.every(r => !/[{}]|"file_path"/.test(r));
function narrowExpression() {
  return `(() => { const audit = ${auditExpression({ root: '#agent-chat-view' })}; const title = document.getElementById('title'), tb = title.getBoundingClientRect();
    const nameVisible = title.scrollWidth <= title.clientWidth + 1 && title.scrollHeight <= title.clientHeight + 2 && tb.width > 60;
    const steps = [...document.querySelectorAll('#conv details.steps-fold')].map(d => d.open);
    const code = [...document.querySelectorAll('#conv pre')].map(p => ({scrolls: getComputedStyle(p).overflowX === 'auto' || getComputedStyle(p).overflowX === 'scroll' || p.scrollWidth <= p.clientWidth + 1, inside: p.getBoundingClientRect().right <= innerWidth + 1}));
    const composer = document.querySelector('.composer, .chat-composer, #prompt')?.closest('form, .composer, .chat-composer') || document.getElementById('prompt').parentElement, cb = composer.getBoundingClientRect();
    return {width:innerWidth,audit,nameVisible,name:title.textContent,steps,code,composerFits:cb.left>=-1&&cb.right<=innerWidth+1,docOverflow:document.documentElement.scrollWidth>innerWidth+1,scrollOverflow:(()=>{const sc=document.getElementById('scroll');return sc.scrollWidth>sc.clientWidth+1;})()}; })()`;
}
const narrowOverflow = a => !a.docOverflow && !a.scrollOverflow && a.audit.overflow.length === 0 && a.audit.longRuns.length === 0;
const narrowContent = a => a.nameVisible && a.name === 'Refresh sessions once' && a.steps.length > 0 && a.steps.every(o => !o) && a.code.every(c => c.scrolls && c.inside) && a.composerFits;
module.exports = async function transcriptRendering(browser, root, options = {}) {
  const extensionRoot = options.extensionRoot || process.env.OVERSEER_BROWSER_EXTENSION_ROOT || path.join(root, 'extension');
  if (!fs.existsSync(path.join(extensionRoot, 'branch-diff/dist/review.js'))) throw Error('Transcript browser contracts require the actual packaged Agent bundle: set OVERSEER_BROWSER_EXTENSION_ROOT');
  const evidence = options.evidence || process.env.OVERSEER_TRANSCRIPT_EVIDENCE;
  const results = [], negatives = [], payloads = showcase(), run = payloads.find(m => m.message.type === 'run').message;
  const cases = [...themes.flatMap(theme => [1600, 900].map(width => ({theme,width,narrow:false}))), ...themes.slice(0,2).flatMap(theme => [640,480,360].map(width => ({theme,width,narrow:true})))];
  async function execute(job) {
    const context = await browser.newContext({ viewport: { width: job.width, height: 900 } });
    try {
      const page = await context.newPage(), errors = [];
      page.on('pageerror', error => errors.push(error.message));
      const theme = JSON.parse(fs.readFileSync(path.join(extensionRoot,'themes',themeFile(job.theme)),'utf8'));
      // Theme colours come directly from the shipped theme, never copied production CSS/markup.
      const variables = Object.fromEntries(Object.entries(theme.colors).map(([k,v]) => ['--vscode-'+k.replace(/\./g,'-'),v]));
      Object.assign(variables, {'--vscode-font-family':'-apple-system, BlinkMacSystemFont, sans-serif','--vscode-editor-font-family':'Menlo, Monaco, monospace','--vscode-font-size':'13px','--vscode-editor-font-size':'14px','--vscode-editor-font-weight':'normal'});
      const css = ':root{' + Object.entries(variables).map(([k,v])=>`${k}:${v}`).join(';') + '}';
      const attrs = {runId:run.run.id,repository:'file://'+run.repo,mode:'worktree',target:'',view:'chat'};
      const html = agentShell(extensionRoot,attrs).replace('</head>',`<link rel="stylesheet" href="${ORIGIN}transcript-theme.css"></head>`).replace('<body ',`<body class="${theme.type==='light'?'vscode-light':'vscode-dark'}" data-vscode-theme-name="${job.theme}" `);
      await context.route(ORIGIN+'**', async route => {
        const relative = decodeURIComponent(new URL(route.request().url()).pathname).replace(/^\/+/, '');
        if(relative==='frame.html') return route.fulfill({body:html,contentType:'text/html'});
        if(relative==='transcript-theme.css') return route.fulfill({body:css,contentType:'text/css'});
        const file=path.resolve(extensionRoot,relative);
        if(!file.startsWith(path.resolve(extensionRoot)+path.sep)) return route.abort();
        if(!fs.existsSync(file)) throw Error('Missing actual Agent asset: '+relative);
        return route.fulfill({path:file});
      });
      await page.addInitScript(() => {let state={};window.acquireVsCodeApi=()=>({getState:()=>state,setState:v=>(state=v),postMessage:m=>(window.__transcriptPosts||=[]).push(m)});});
      await page.goto(ORIGIN+'frame.html');
      await page.waitForFunction(()=>window.OverseerChat && (window.__transcriptPosts||[]).some(m=>m.type==='ready'));
      await page.evaluate(messages=>{for(const data of messages)window.dispatchEvent(new MessageEvent('message',{data}));},payloads);
      await page.locator('#view-mode [data-view="chat"]').click();
      await page.waitForFunction(()=>document.body.dataset.view==='chat' && !!document.querySelector('#conv .msg.agent table'));
      await page.evaluate(()=>document.fonts.ready);
      await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
      const key=job.theme+'@'+job.width;
      if(job.narrow) {
        const a=await page.evaluate(narrowExpression());
        assert(narrowOverflow(a),`T06 ${key}: ${JSON.stringify(a)}`);
        assert(narrowContent(a),`T07 ${key}: ${JSON.stringify(a)}`);
        results.push({ids:['T06','T07'],key,actual:a});
        if(job.theme==='Overseer Dark'&&job.width===360) {
          await page.locator('#title').evaluate(e=>e.style.width='1px');
          assert(!narrowContent(await page.evaluate(narrowExpression())),'T07 deliberate unreadable title must fail');
          negatives.push({id:'T07',mutation:'title width1px',detected:true});
          await page.locator('#title').evaluate(e=>e.style.removeProperty('width'));
          await page.locator('#conv').evaluate(e=>e.style.minWidth='2000px');
          await page.waitForFunction(()=>{const sc=document.getElementById('scroll');return sc.scrollWidth>sc.clientWidth+1});
          assert(!narrowOverflow(await page.evaluate(narrowExpression())),'T06 deliberate chat-scroll overflow must fail');
          negatives.push({id:'T06',mutation:'conversation min-width2000px',detected:true});
          await page.locator('#conv').evaluate(e=>e.style.removeProperty('min-width'));
        }
      } else {
        const a=await page.evaluate(layout);
        assert(geometry(a),`T01 ${key}: ${JSON.stringify(a)}`);
        assert(markdown(a),`T02 ${key}: ${JSON.stringify(a)}`);
        assert(folded(a),`T03 ${key}: ${JSON.stringify(a)}`);
        results.push({ids:['T01','T02','T03'],key,actual:a});
        await page.locator('#conv .steps-fold > summary').click();
        await page.locator('#conv .steps-fold .tool > summary').first().waitFor({state:'visible'});
        const rows=await page.locator('#conv .steps-fold .tool > summary').evaluateAll(es=>es.filter(e=>e.offsetParent).map(e=>e.textContent.trim()));
        assert(readable(rows),`T04 ${key}: ${JSON.stringify(rows)}`);
        results.push({ids:['T04'],key,rows});
        if(job.theme==='Overseer Dark'&&job.width===900) {
          if(evidence){fs.mkdirSync(evidence,{recursive:true});await page.screenshot({path:path.join(evidence,'transcript-Overseer-Dark-900.png')});}
          // Exercise overflow using the same real showcase at a smaller available pane height.
          await page.setViewportSize({width:900,height:500});
          await page.waitForFunction(()=>{const s=document.getElementById('scroll');return s.scrollHeight>s.clientHeight+40});
          await page.locator('#scroll').evaluate(e=>{e.scrollTop=0;e.dispatchEvent(new Event('scroll'))});
          await page.locator('#jump').waitFor({state:'visible'});
          await page.locator('#jump').click();
          await page.waitForFunction(()=>{const s=document.getElementById('scroll');return s.scrollTop+s.clientHeight>=s.scrollHeight-40});
          results.push({ids:['T05'],key:job.theme+'@900x500',atEnd:true});
          await page.locator('#scroll').evaluate(e=>{e.scrollTop=0;e.dispatchEvent(new Event('scroll'))});
          assert(await page.locator('#scroll').evaluate(e=>e.scrollTop+e.clientHeight<e.scrollHeight-40),'T05 deliberate off-end state must fail');
          negatives.push({id:'T05',mutation:'off-end scroll position',detected:true});
          await page.setViewportSize({width:900,height:900});
          await page.locator('#conv .msg.user').evaluate(e=>e.style.borderRadius='0');
          assert(!geometry(await page.evaluate(layout)),'T01 deliberate bubble radius must fail');negatives.push({id:'T01',mutation:'bubble radius0',detected:true});
          await page.locator('#conv .msg.user').evaluate(e=>e.style.removeProperty('border-radius'));
          const heading=page.locator('#conv .msg.agent h2');const original=await heading.textContent();await heading.evaluate(e=>e.textContent='wrong heading');
          assert(!markdown(await page.evaluate(layout)),'T02 deliberate Markdown mismatch must fail');negatives.push({id:'T02',mutation:'wrong heading',detected:true});await heading.evaluate((e,text)=>e.textContent=text,original);
          const summary=page.locator('#conv .steps-fold > summary');const text=await summary.textContent();await summary.evaluate(e=>e.textContent='0 steps');
          assert(!folded(await page.evaluate(layout)),'T03 deliberate folded-step mismatch must fail');negatives.push({id:'T03',mutation:'0 steps',detected:true});await summary.evaluate((e,text)=>e.textContent=text,text);
          await page.locator('#conv .steps-fold .tool > summary').first().evaluate(e=>e.textContent='{"file_path":"raw"}');
          const broken=await page.locator('#conv .steps-fold .tool > summary').evaluateAll(es=>es.filter(e=>e.offsetParent).map(e=>e.textContent.trim()));
          assert(!readable(broken),'T04 deliberate raw JSON must fail');negatives.push({id:'T04',mutation:'raw JSON tool row',detected:true});
        }
        await page.locator('#conv .steps-fold > summary').click();
      }
      assert.equal(errors.length,0,errors.join('\n'));
      if(evidence && !(job.theme==='Overseer Dark'&&job.width===900&&!job.narrow)){fs.mkdirSync(evidence,{recursive:true});await page.screenshot({path:path.join(evidence,`transcript-${key.replace(/[^a-z0-9]/gi,'-')}.png`)});}
    } finally {await context.close();}
  }
  // Independent contexts isolate renderer state; keep concurrency within the existing browser lane.
  const queue=[...cases];const worker=async()=>{for(let job;(job=queue.shift());)await execute(job)};
  await Promise.all([worker(),worker()]);
  assert.deepEqual([...new Set(negatives.map(n=>n.id))].sort(),['T01','T02','T03','T04','T05','T06','T07']);
  if(evidence)fs.writeFileSync(path.join(evidence,'transcript-result.json'),JSON.stringify({provenance,results,negatives},null,2));
  console.log('Shipped Agent transcript contracts T01-T07 PASS (12 isolated theme/width contexts)');
  return {provenance,results,negatives};
};
