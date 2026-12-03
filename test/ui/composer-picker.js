// Fixture-only webview regression; no daemon, accounts or paid model calls.
// Run with Playwright installed, or set PLAYWRIGHT_MODULE; CHROME_PATH is optional.
const fs = require('fs'), path = require('path'), assert = require('assert');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const root = process.env.OVERSEER_ROOT || path.resolve(__dirname, '../..');
(async () => {
 const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true });
 try {
  const page = await browser.newPage({viewport:{width:1000,height:850}});
  await page.setContent('<main></main>');
  for (const f of ['tokens.css','base.css','dashboard.css','continuity.css']) await page.addStyleTag({content:fs.readFileSync(path.join(root,'extension/media',f),'utf8')});
  await page.addStyleTag({content:':root{--vscode-font-family:Arial;--vscode-editor-background:#181818;--vscode-foreground:#ddd;--vscode-descriptionForeground:#aaa;--vscode-panel-border:#444;--vscode-editorWidget-background:#242424}'});
  await require('./composer-assets-browser')(page,root);
    await page.addScriptTag({content:fs.readFileSync(path.join(root,'extension/media/ui.js'),'utf8')});
  await page.evaluate(()=>{window.messages=[];window.OverseerPromptTools={modelEntry: (catalog, id) => (catalog?.models || []).find(m => m.id === id), create:()=>({refresh(){},take(){return {prompt:'fixture',options:{}}}})};});
  for(const f of ['automatic-accounts.js','workspace-choice.js','continuity-text.js','continuity.js','composer.js']) await page.addScriptTag({content:fs.readFileSync(path.join(root,'extension/media',f),'utf8')});
  await page.evaluate(()=>{window.composer=OverseerComposer.create(document.querySelector('main'),{post:m=>messages.push(m),onStarted(){}}); composer.data({trusted:true,autoRouting:true,autoEnabled:false,repos:[{name:'A project with a deliberately long name',path:'/fixture'}],continuity:{settings:{enabled:true},connection:{state:'online'},local:{ollama:{running:true},pick:{tag:'qwen3-coder:30b',context:65536},models:[{tag:'qwen3-coder:30b',installed:true,verified:'passed',fit:{status:'fits',context:65536,bytes:20000000000}},{tag:'too-large:200b',installed:true,fit:{status:'too_big'}}]}},harnesses:[{harness:'codex',installed:true},{harness:'claude',installed:true},{harness:'opencode',installed:true},{harness:'generic',installed:true}],accounts:[{id:'codex-personal',name:'Personal Codex',signedIn:true,harnesses:['codex'],modelCatalog:{models:[{id:'gpt-6-luna',label:'GPT-6 Luna',isDefault:true},{id:'gpt-5.6-sol',label:'GPT-5.6 Sol'}]}},{id:'claude-personal',name:'Personal Claude',signedIn:true,harnesses:['claude'],modelCatalog:{models:[{id:'',label:'Default',isDefault:true,resolved:'claude-fixture-default'},{id:'haiku',label:'haiku',resolved:'claude-fixture-haiku'}]}},{id:'open-personal',name:'OpenCode local',signedIn:true,harnesses:['opencode']}],defaults:{harness:'codex',account:'codex-personal'},sendTo:'agent'});});
  assert(await page.locator('.cont-mark,.auto-routing-mark').evaluateAll(es=>es.length===2&&es.every(e=>getComputedStyle(e).maskImage.includes('data:image/svg+xml;base64'))),'both policy marks resolve to shipped fixture assets');
  assert.equal(await page.locator('[data-chip=agent]:visible,[data-chip=model]:visible').count(),0,'only one agent/model control');
  await page.locator('[data-chip=target]').click();
  assert.equal(await page.getByRole('menuitem',{name:'Automatic selection',exact:true}).count(),0,'experimental availability does not offer Auto while it is off');
  await page.keyboard.press('Escape');
  const autoChip=page.locator('[data-chip=auto]');
  assert(await autoChip.isVisible(),'Auto control is visible while off');
  assert((await autoChip.innerText()).includes('Auto routing off'));
  await autoChip.click();
  const autoDialog=page.getByRole('dialog',{name:'Auto routing settings'});
  assert(await autoDialog.isVisible());
  const autoSwitch=autoDialog.getByRole('button',{name:'Turn Auto routing on',exact:true});
  assert(await autoSwitch.isVisible());
  assert.equal(await autoDialog.getByText('Auto routing',{exact:true}).count(),0,'no duplicate title row');
  const accounts=autoDialog.getByRole('checkbox');assert.equal(await accounts.count(),3);
  assert(await accounts.first().isChecked(),'Added accounts are allowed by default');
  await accounts.first().click();
  assert(await accounts.first().isChecked(),'permission stays confirmed while saving');
  assert(await accounts.first().isDisabled(),'pending account choice is disabled');
  assert.deepEqual(await page.evaluate(()=>messages.find(m=>m.type==='composerAutoAccount')), {type:'composerAutoAccount',id:'codex-personal',allowed:false});
  await autoSwitch.click();assert.deepEqual(await page.evaluate(()=>messages.find(m=>m.type==='composerAutoRouting')),{type:'composerAutoRouting',enabled:true});
  await page.evaluate(()=>composer.notice({kind:'autoRouting',enabled:true}));assert((await autoChip.innerText()).includes('Auto routing on'));assert(await autoDialog.getByRole('button',{name:'Turn Auto routing off',exact:true}).isVisible());
  await page.evaluate(()=>composer.notice({kind:'autoRouting',enabled:false}));assert((await autoChip.innerText()).includes('Auto routing off'));
  await autoDialog.getByRole('button',{name:'Close Auto routing settings'}).click();assert(!(await autoDialog.isVisible()));
  await autoChip.click();await page.keyboard.press('Escape');assert(!(await autoDialog.isVisible()));
  const picker=page.locator('[data-chip=target]'); await picker.click();
  const codex=page.getByRole('menuitem',{name:'Codex',exact:true}); await codex.hover();
  assert.equal(await codex.getAttribute('aria-expanded'),'false','hover must not expand');
  await codex.click(); assert.equal(await codex.getAttribute('aria-expanded'),'true');
  await codex.click(); assert.equal(await codex.getAttribute('aria-expanded'),'false','second click collapses');
  await codex.click();
  assert.equal(await page.getByRole('menuitem',{name:'Program',exact:true}).count(),0,'one-off programs stay outside the agent picker');
  assert.equal(await page.getByRole('menuitemradio',{name:'gpt-5.6',exact:true}).count(),0,'no guessed model IDs');
  assert.equal(await page.locator('.menu-group:not([hidden]) .codicon-package').count(),2,'software box on unselected model rows; selected Default keeps its checkmark');
  const modelNames=await page.locator('.menu-group:not([hidden]) button').allTextContents();
  assert(modelNames.findIndex(s=>s.includes('Default model')) < modelNames.findIndex(s=>s.startsWith('GPT-6 Luna')));
  await page.getByRole('menuitemradio',{name:'Personal Codex',exact:true}).click();
  await page.getByRole('menuitemradio',{name:/^GPT-5\.6 Luna/}).click();
  assert((await picker.innerText()).includes('Codex · GPT-6 Luna'));
  await picker.click(); await page.getByRole('menuitem',{name:'Claude Code',exact:true}).focus(); await page.keyboard.press('ArrowRight');
  await page.getByRole('menuitemradio',{name:/^haiku/}).click();
  assert((await picker.innerText()).includes('Claude Code · haiku'));
  await picker.click(); await page.getByRole('menuitem',{name:'OpenCode',exact:true}).click();
  await page.getByRole('menuitemradio',{name:'Default model',exact:true}).click();
  assert((await picker.innerText()).includes('OpenCode · Default model'));
  await picker.click(); await page.getByRole('menuitem',{name:'OpenCode',exact:true}).click();
  assert(await page.getByRole('menuitemradio',{name:/^too-large:200b/}).isDisabled());
  await page.getByRole('menuitemradio',{name:/^qwen3-coder:30b/}).click(); assert((await picker.innerText()).includes('OpenCode · qwen3-coder:30b'));
  await picker.click(); await page.getByRole('menuitem',{name:'OpenCode',exact:true}).click(); await page.getByRole('menuitemradio',{name:/^Best fit/}).click(); assert((await picker.innerText()).includes('OpenCode · Best fit · qwen3-coder:30b'));
  await picker.click(); await page.getByRole('menuitem',{name:'Claude Code',exact:true}).focus(); await page.keyboard.press('ArrowRight'); await page.keyboard.press('ArrowLeft'); assert.equal(await page.getByRole('menuitem',{name:'Claude Code',exact:true}).getAttribute('aria-expanded'),'false'); await page.keyboard.press('Escape'); assert.equal(await picker.getAttribute('aria-expanded'),'false');

  await picker.click(); await page.getByRole('menuitemradio',{name:/^Overseer/}).click(); assert.equal(await picker.innerText(),'Overseer'); assert(await autoChip.isVisible(),'Auto stays on Overseer home');
  await picker.click(); await page.getByRole('menuitem',{name:'Codex',exact:true}).click(); await page.getByRole('menuitemradio',{name:/^GPT-5\.6 Luna/}).click();
  for(const width of [1000,900,640,480,360]) {await page.setViewportSize({width,height:850});assert(await page.locator('[data-chip=repo]').isVisible());assert(await picker.evaluate(e=>{const l=e.querySelector('.chip-label');return l.scrollWidth<=l.clientWidth+1}));assert(await page.locator('[data-chip=repo]').evaluate(e=>{const l=e.querySelector('.chip-label');return l.scrollWidth<=l.clientWidth+1}));assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)); assert(await page.evaluate(()=>new Set([...document.querySelectorAll('.composer-choices [data-chip], .composer-choices .cont-head')].filter(e=>e.offsetParent).map(e=>Math.round(e.getBoundingClientRect().top))).size<=2),'at most two choice rows including Continuity'); assert(await page.evaluate(()=>{const rows=new Map();for(const e of new Set(document.querySelectorAll('.composer-choices .chip, .composer-choices .cont-head'))){if(!e.checkVisibility())continue;const b=e.getBoundingClientRect(),top=Math.round(b.top);rows.set(top,[...(rows.get(top)||[]),b.height]);}return [...rows.values()].every(h=>Math.max(...h)-Math.min(...h)<=1)}),'controls in each row have matching heights'); await picker.click(); await page.getByRole('menuitem',{name:'OpenCode',exact:true}).click(); assert(await page.locator('.menu-agent').evaluate(e=>e.scrollWidth<=e.clientWidth)); await page.keyboard.press('Escape');}
  await page.locator('#task').fill('fixture task');await page.locator('#start').click(); const start=await page.evaluate(()=>messages.find(m=>m.type==='start')); assert.equal(start.form.harness,'codex');assert.equal(start.form.account,'codex-personal');assert.equal(start.form.model,'gpt-6-luna');assert.equal(start.form.repo,'/fixture');
  console.log('PASS: grouped picker, account/model switching, click toggles, no hover expansion, keyboard, Overseer, full labels at wide/narrow widths, correct start payload');
 } finally {await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
