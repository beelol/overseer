// B02: original six native width predicates, running the shipped Agent/Monaco.
const fs=require('fs'),path=require('path'),assert=require('node:assert/strict'),crypto=require('crypto');
const {ORIGIN,agentShell}=require('../ui/presentation-fixture');
const {audit,evaluateAudits}=require('../ui/review-width-contract');
const map=require('./review-width-map.json');
const inputs=require('./review-width-inputs.json');
const ASSETS=['branch-diff/review/panel.js','branch-diff/dist/review.js','branch-diff/dist/monaco.js','src/webview-html.js',...Object.keys(map.nativeThemeHashes)];
module.exports=async function reviewWidth(browser,root,options={}) {
  const extensionRoot=options.extensionRoot||process.env.OVERSEER_BROWSER_EXTENSION_ROOT;
  const evidence=options.evidence||process.env.OVERSEER_REVIEW_WIDTH_EVIDENCE;
  assert(extensionRoot&&evidence,'B02 requires exact packaged assets and a fresh evidence directory');
  fs.mkdirSync(evidence,{recursive:true});
  const assets=Object.fromEntries(ASSETS.map(file=>[file,crypto.createHash('sha256').update(fs.readFileSync(path.join(extensionRoot,file))).digest('hex')]));
  for(const [file,expected] of Object.entries(map.nativeThemeHashes))assert.equal(assets[file],expected,'B02 theme changed: recapture real native input variables before replacing its window');
  const original=Array.from({length:300},(_,i)=>`L${i+1}: original`).join('\n')+'\n';
  const long='L20: '+'a very long edited line that keeps going '.repeat(6).trim();
  const bodies={
    a:{original,modified:original.replace('L20: original',long).replace('L140: original','L140: agent edit').replace('L260: original','L260: agent edit')},
    b:{original,modified:original.replace('L5: original','L5: agent edit')},
    big:{original:'',modified:Array.from({length:800},(_,i)=>`generated line ${i+1}`).join('\n')+'\n'},
  };
  const audits=[],negatives=[],errors=[];let contextsClosed=false;
  const contexts=[];
  try {
    // Themes run independently; viewport changes exercise the same live renderer per theme.
    await Promise.all(['Overseer Dark','Overseer Light'].map(async themeName=>{
      const jobs=map.geometry.filter(g=>g.theme===themeName);
      const context=await browser.newContext({viewport:{width:jobs[0].pane,height:jobs[0].height}});contexts.push(context);
      const {className}=inputs.themes[themeName];
      const variables={...inputs.commonVariables,...inputs.themes[themeName].variables};
      const css=':root{'+Object.entries(variables).map(([k,v])=>`${k}:${v}`).join(';')+'}';
      const attrs={runId:'b02-wide-edits',repository:'file:///fixture/width-repo',mode:'worktree',target:'',view:'diffs'};
      const html=agentShell(extensionRoot,attrs).replace('</head>',`<link rel="stylesheet" href="${ORIGIN}width-theme.css"></head>`).replace('<body ',`<body class="${className}" data-vscode-theme-name="${themeName}" `);
      await context.route(ORIGIN+'**',async route=>{
        const relative=decodeURIComponent(new URL(route.request().url()).pathname).replace(/^\/+/, '');
        if(relative==='agent.html')return route.fulfill({body:html,contentType:'text/html'});
        if(relative==='width-theme.css')return route.fulfill({body:css,contentType:'text/css'});
        const file=path.resolve(extensionRoot,relative);
        if(!file.startsWith(path.resolve(extensionRoot)+path.sep))return route.abort();
        assert(fs.existsSync(file),'Missing packaged B02 asset: '+relative);
        return route.fulfill({path:file});
      });
      await context.exposeBinding('b02Host',async({page},request)=>{
        if(request.type!=='body')return;
        assert(bodies[request.id],'Unexpected requested fixture body');
        await page.evaluate(body=>window.dispatchEvent(new MessageEvent('message',{data:body})),{...request,...bodies[request.id]});
      });
      await context.addInitScript(()=>{let state={};window.acquireVsCodeApi=()=>({getState:()=>state,setState:v=>(state=v),postMessage:m=>{(window.__b02Posts||=[]).push(m);window.b02Host(m).catch(e=>{throw e;});}});});
      const page=await context.newPage();page.on('pageerror',e=>errors.push({theme:themeName,message:e.message}));
      await page.goto(ORIGIN+'agent.html');
      await page.waitForFunction(()=>(window.__b02Posts||[]).some(m=>m.type==='ready'));
      await page.evaluate(snapshot=>window.dispatchEvent(new MessageEvent('message',{data:snapshot})),{
        type:'snapshot',version:1,repository:attrs.repository,mode:'worktree',target:'',settings:{},
        overseer:{runId:attrs.runId,view:'diffs',title:'Wide edits',hideAccepted:true},
        entries:[{id:'a',path:'a.txt',status:'M',revision:'a1'},{id:'b',path:'b.txt',status:'M',revision:'b1'},{id:'big',path:'big.txt',status:'A',revision:'big1'}],
      });
      await page.waitForFunction(()=>document.querySelectorAll('.hunk-actions').length>=3);
      // Bring each original fixture into the viewport once. Large-diff classification
      // is real production worker output, never a pre-rendered card or fake count.
      await page.locator('#tree [data-path="big.txt"]').click();
      await page.waitForFunction(()=>[...document.querySelectorAll('.large-diff')].some(c=>/800 changed lines/.test(c.textContent)));
      for(const job of jobs) {
        await page.setViewportSize({width:job.pane,height:job.height});
        await page.locator('#diffs').evaluate(d=>{d.scrollTop=0;});
        await page.evaluate(()=>document.fonts.ready.then(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))));
        // Same original overflow settling bound, with condition-based observation.
        await page.waitForFunction(()=>{const d=document.documentElement,b=document.getElementById('toolbar');return d.scrollWidth<=d.clientWidth+1&&b.scrollWidth<=b.clientWidth+1;},{},{timeout:20000});
        const measured=await page.evaluate(audit);audits.push({theme:job.theme,window:job.window,...measured,height:await page.evaluate(()=>innerHeight)});
        await page.screenshot({path:path.join(evidence,`review-${themeName.split(' ')[1].toLowerCase()}-${job.window}.png`)});
      }
      await context.close();
    }));
    const results=evaluateAudits(audits).map((value,i)=>({id:map.records[i].id,...value}));
    assert.equal(audits.length,6);assert(results.every(r=>r.ok),JSON.stringify(results.filter(r=>!r.ok)));
    // Every original predicate must reject its own corrupted reading.
    for(let i=0;i<results.length;i++) {
      const altered=JSON.parse(JSON.stringify(audits));
      if(i===0)altered[0].toolbar.ok=false;
      if(i===1)altered[0].headers[0].ok=false;
      if(i===2)altered[0].overlaps.push({file:'a.txt',text:'overlap'});
      if(i===3)altered[0].overflow=true;
      if(i===4)altered[0].rowsWithoutIcon.push('a.txt');
      if(i===5)altered[0].card=[];
      assert.equal(evaluateAudits(altered)[i].ok,false,results[i].id+' original predicate must reject the corrupted reading');
      negatives.push({id:results[i].id,detected:true});
    }
    assert.deepEqual(errors,[]);contextsClosed=true;
    fs.writeFileSync(path.join(evidence,'review-width-result.json'),JSON.stringify({results,negatives,audits,assets,errors,contexts:2,cleanup:{contextsClosed}},null,2)+'\n');
    console.log('Shipped review width contracts B02 PASS (6 predicates, 6 negative oracles, 6 theme/viewport audits)');
  } finally {await Promise.all(contexts.map(c=>c.close().catch(()=>{})));}
};
module.exports.ASSETS=ASSETS;
