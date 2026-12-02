// Exercise the actual CDP command helper's input boundary without launching VS Code.
const assert = require('assert');
const vm = require('vm');
const { Cdp } = require('../ui/cdp');
const title = 'Overseer: Toggle Agent Grid';
function fixture({ commandOpensPicker = false, commandStaysOpen = false, loseFocus = false, ignoreSelectAll = false, afterInsertLoseFocus = false, staleList = false, loseFocusAtRows = false, changeQueryAtRows = false, occluded = false, inputOccluded = false, needsNativeHandoff = false, exactSecond = false, wrongTitle = false, sameQuery = false, neverFilters = false, moveDuringFrames = false, selectionOnly = false, preInputMutation = false, displayedTitle, requestedTitle = title } = {}) {
  const events = [], body = { matches: () => false };
  const makeRow = (label, top, selectable = true) => {
    const entry = {}, row = {textContent:label,top,selectable,getAttribute:name=>name==='aria-label'?label:null,
      getBoundingClientRect(){return {left:1,top:this.top,width:100,height:20};},
      querySelector:selector=>{if(selector==='.label-name')return {textContent:label};assert.equal(selector,'.quick-input-list-entry:not(.quick-input-list-separator-as-item)');return selectable?entry:null;},contains:target=>target===entry};
    row.entry=entry;return row;
  };
  const row=makeRow(wrongTitle?'Overseer: Applied Mods':displayedTitle??requestedTitle,staleList?82:exactSecond?22:2),separator=makeRow('recently used',-18,false),unrelated=makeRow('Unrelated prior command',2),alternative=makeRow(exactSecond?'Overseer: Applied Mods':'A fuzzy alternative',102);
  let nativeInputOwner=!needsNativeHandoff;
  let rows=staleList?[separator,unrelated,row]:[separator,row];
  const input = { value: sameQuery?'>'+requestedTitle:'>Previous command', selectionStart: 1, selectionEnd: 4, matches: selector => selector === '.quick-input-widget input', getClientRects: () => [{}], getBoundingClientRect:()=>({left:10,top:30,width:200,height:20}),
    // Monaco may restore its remembered native selection after a direct DOM mutation.
    setSelectionRange() { this.selectionStart = 1; this.selectionEnd = 4; events.push('restored DOM selection'); } };
  let inputListener, mutationCallback, observerStopped=false, listenerRemoved=false;
  const widget = { addEventListener(name,fn,capture){assert.equal(name,'input');assert.equal(capture,true);inputListener=fn;}, removeEventListener(name,fn,capture){assert.equal(name,'input');assert.equal(fn,inputListener);assert.equal(capture,true);listenerRemoved=true;}, style: {}, querySelector: selector => selector === 'input' ? input : { textContent: 'Command Palette' }, querySelectorAll: () => rows };
  const document = { activeElement: body, elementFromPoint:(x,y)=>y===40?(inputOccluded?body:input):occluded?body:rows.find(r=>r.selectable&&y>=r.top&&y<r.top+20)?.entry, querySelector: selector => selector === '.quick-input-widget input' ? input : selector === '.quick-input-widget' ? widget : null };
  const cdp = Object.create(Cdp.prototype);
  cdp.workbench = 'native';
  cdp.focusWorkbench = async () => {};
  const fnMutation=()=>mutationCallback([{type:'childList',target:{closest:()=>widget}}]);
  const MutationObserver=class {constructor(fn){mutationCallback=fn;}observe(target,options){assert.equal(target,widget);assert(options.subtree&&options.childList&&options.characterData&&options.attributes);if(preInputMutation)fnMutation();}takeRecords(){events.push('old mutation records discarded');return [];}disconnect(){observerStopped=true;}};
  let frame=0;
  const requestAnimationFrame=fn=>queueMicrotask(()=>{if(moveDuringFrames&&++frame===1)row.top+=20;fn();});
  const filteredMutation=()=>mutationCallback([{target:{closest:selector=>{assert.equal(selector,'.monaco-list');return widget;}}}]);
  cdp.evalWorkbench = async expression => vm.runInNewContext(expression, { document, MutationObserver, requestAnimationFrame });
  cdp.waitFor = async (expression, timeout, label) => {
    assert.equal(timeout, 5000);
    if(label.startsWith('command result ')){
      if(loseFocusAtRows)document.activeElement=body;
      if(changeQueryAtRows)input.value='>A different query';
      if(staleList){
        // Counterexample to the prior any-matching-row predicate: the requested
        // command is present, but its old index will change when filtering ends.
        const oldCandidate=rows.find(r=>(r.getAttribute('aria-label')||r.textContent||'').includes(requestedTitle));
        assert.strictEqual(oldCandidate,row,'the old predicate accepts this unsafe unfiltered state');
        const before=await cdp.evalWorkbench(expression);assert(!before,'actual readiness rejects the pre-input old list despite an exact nonfirst command');
        events.push('old nonfirst row rejected');row.top=2;alternative.top=22;rows=[separator,row,alternative];filteredMutation();
      }
    }
    const value = await cdp.evalWorkbench(expression); if (!value) throw Error('Timed out waiting for ' + label); return value;
  };
  cdp.key = async (key, modifiers) => {
    events.push({ key, modifiers });
    if (key === 'p') document.activeElement = input;
    if (key === 'a') {
      assert.deepEqual(modifiers, process.platform === 'darwin' ? { meta: true } : { ctrl: true });
      if (!ignoreSelectAll && nativeInputOwner) { input.selectionStart = 0; input.selectionEnd = input.value.length; }
      if (loseFocus) document.activeElement = body;
    }
  };
  cdp.type = async text => {
    events.push({ insert: text }); assert.equal(document.activeElement, input);
    input.value = input.value.slice(0, input.selectionStart) + text + input.value.slice(input.selectionEnd);
    assert(inputListener,'input observer must exist before actual insertion');
    inputListener({target:input}); // Capture runs before the filter's listener mutates list rows.
    if(exactSecond){alternative.top=2;rows=[separator,alternative,row];}
    if(selectionOnly)mutationCallback([{type:'attributes',attributeName:'aria-selected',target:{closest:()=>widget}}]);
    else if(!sameQuery&&!staleList&&!neverFilters&&!preInputMutation)filteredMutation();
    if (afterInsertLoseFocus) document.activeElement = body;
  };
  cdp.click = async (x, y) => { const preparatory=y===40;events.push({ click:[x,y],preparatory });if(preparatory){nativeInputOwner=true;document.activeElement=input;}else { document.activeElement=body; if (commandOpensPicker) input.value = ''; else if (!commandStaysOpen) widget.style.display = 'none'; } };
  return { cdp, input, events, observerCleaned:()=>observerStopped&&listenerRemoved&&!widget.__overseerCommandFilter };
}
(async () => {
  const normal = fixture();
  assert.equal(await normal.cdp.command(title), title);
  assert.equal(normal.input.value, '>' + title, 'native selection replaces the remembered query exactly once');
  assert.equal(normal.events.filter(e => e.insert).length, 1);
  assert.equal(normal.events.filter(e => e.click&&!e.preparatory).length, 1, 'execution still uses the actual result-row pointer action');
  assert.equal(normal.events.includes('restored DOM selection'), false, 'replacement never depends on DOM-only selection');
  assert(normal.observerCleaned(),'successful execution disconnects its read-only observer/listener');
  const ranked=fixture({exactSecond:true,requestedTitle:'Overseer: Mods'});
  assert.equal(await ranked.cdp.command('Overseer: Mods'),'Overseer: Mods','actual filtered exact command may rank behind Applied Mods/fuzzy alternatives');
  assert.deepEqual(ranked.events.filter(e=>e.click&&!e.preparatory).map(e=>e.click),[[51,32]],'single real pointer executes exact second row');
  for (const displayedTitle of ['Overseer: Switch Agent…', 'Overseer: Switch Agent...']) {
    const caption=fixture({requestedTitle:'Overseer: Switch Agent',displayedTitle});
    assert.equal(await caption.cdp.command('Overseer: Switch Agent'),displayedTitle,'terminal dialog ellipsis does not change exact command identity');
    assert.equal(caption.events.filter(e=>e.click&&!e.preparatory).length,1);
  }
  const extended=fixture({requestedTitle:'Overseer: Switch Agent',displayedTitle:'Overseer: Switch Agent and Overseer'});
  await assert.rejects(extended.cdp.command('Overseer: Switch Agent'),/command result.*filtered command diagnostics/);
  assert.equal(extended.events.filter(e=>e.click&&!e.preparatory).length,0,'a different command sharing the prefix is still rejected');
  const unchanged=fixture({sameQuery:true});assert.equal(await unchanged.cdp.command(title),title,'same-query existing list needs no artificial mutation');
  assert(unchanged.observerCleaned());
  for(const options of [{neverFilters:true},{selectionOnly:true},{preInputMutation:true},{wrongTitle:true,requestedTitle:'Overseer: Mods'},{moveDuringFrames:true}]){
    const rejected=fixture(options);await assert.rejects(rejected.cdp.command(options.requestedTitle||title),/command result.*filtered command diagnostics/);
    assert.equal(rejected.events.filter(e=>e.click&&!e.preparatory).length,0,'stale filter, fuzzy title and moving row cannot execute');
    assert(rejected.observerCleaned(),'failure disconnects observer/listener');
  }
  for (const options of [{ loseFocus: true }, { ignoreSelectAll: true }]) {
    const rejected = fixture(options);
    await assert.rejects(rejected.cdp.command(title), /lost focus or selection.*Toggle Agent Grid/);
    assert.equal(rejected.events.filter(e => e.insert || e.click&&!e.preparatory).length, 0, 'lost ownership aborts before typing or executing');
  }
  // Execute the actual helper with only the new preparatory pointer step
  // removed: this is the previous protocol, rather than a mirrored selector.
  const previousProtocol=Cdp.prototype.paletteCommand.toString().replace(/    \/\/ A focused DOM input[\s\S]*?    await this\.click\(inputPoint\.x, inputPoint\.y\);\n/,'');
  assert.notEqual(previousProtocol,Cdp.prototype.paletteCommand.toString(),'counterexample removes exactly the added handoff');
  const oldCommand=vm.runInNewContext(`({${previousProtocol}}).paletteCommand`,{process,delay:async()=>{}});
  const oldRouted=fixture({needsNativeHandoff:true});
  await assert.rejects(oldCommand.call(oldRouted.cdp,title),/lost focus or selection/,'previous DOM-focused protocol cannot route native Select All');
  assert.equal(oldRouted.events.filter(e=>e.insert||e.click).length,0,'old protocol fails before executing');
  const routed=fixture({needsNativeHandoff:true});
  // This actual native-key simulation has DOM focus but no native keyboard owner.
  await routed.cdp.key('p');await routed.cdp.key('a',process.platform==='darwin'?{meta:true}:{ctrl:true});
  assert.notEqual(routed.input.selectionEnd,routed.input.value.length,'DOM focus alone leaves native Select All ineffective');
  routed.events.length=0;
  assert.equal(await routed.cdp.command(title),title);
  assert.deepEqual(routed.events.filter(e=>e.click).map(e=>({point:e.click,preparatory:e.preparatory})),[{point:[110,40],preparatory:true},{point:[51,12],preparatory:false}],'one input ownership handoff precedes exactly one execution-row click');
  assert.equal(routed.events.filter(e=>e.insert).length,1,'native handoff does not retry typing');
  const coveredInput=fixture({inputOccluded:true});
  await assert.rejects(coveredInput.cdp.command(title),/not focused and hit-testable/);
  assert.equal(coveredInput.events.filter(e=>e.insert||e.click).length,0,'covered input fails before preparatory or execution action');
  const changed = fixture({ afterInsertLoseFocus: true });
  await assert.rejects(changed.cdp.command(title), /command query.*observed palette:.*Toggle Agent Grid/);
  assert.equal(changed.events.filter(e => e.insert).length, 1, 'query failure never retries input');
  assert.equal(changed.events.filter(e => e.click&&!e.preparatory).length, 0, 'query failure cannot execute a stale result');
  const filtered=fixture({staleList:true});
  assert.equal(await filtered.cdp.command(title),title);assert(filtered.events.includes('old nonfirst row rejected'));
  assert.deepEqual(filtered.events.filter(e=>e.click&&!e.preparatory).map(e=>e.click),[[51,12]],'native pointer uses the filtered first-row coordinates after category separator');
  assert.equal(filtered.events.filter(e=>e.insert).length,1,'waiting for filtering never retypes or retries the action');
  for(const options of [{loseFocusAtRows:true},{changeQueryAtRows:true},{occluded:true}]){
    const rejected=fixture(options);await assert.rejects(rejected.cdp.command(title),/command result/);
    assert.equal(rejected.events.filter(e=>e.click&&!e.preparatory).length,0,'lost focused query or covered target cannot execute a stale row');
  }
  const picker = fixture({commandOpensPicker:true});
  assert.equal(await picker.cdp.command(title), title,
    'a command opening its own quick pick is accepted without waiting for that new picker to close');
  for (const [requestedTitle, message, accepts] of [
    ['Developer: Reload Window', 'Inspected target navigated or closed', true],
    [title, 'Inspected target navigated or closed', false],
    ['Developer: Reload Window', 'Unrelated transport failure', false],
  ]) {
    const reload = fixture({requestedTitle});
    const click = reload.cdp.click;
    reload.cdp.click = async (x,y) => {
      await click(x,y);
      if (y !== 40) throw Error(message);
    };
    if (accepts) assert.equal(await reload.cdp.command(requestedTitle), requestedTitle);
    else await assert.rejects(reload.cdp.command(requestedTitle), new RegExp(message));
    assert.equal(reload.events.filter(e=>e.click&&!e.preparatory).length,1,'navigation handling never repeats command execution');
  }
  const noComposer = fixture({requestedTitle:'Overseer: New Agent'}); noComposer.cdp.webviews=async()=>[]; noComposer.cdp.webview=async()=>{throw Error('Missing unique primary composer after New Agent')};
  await assert.rejects(noComposer.cdp.command('Overseer: New Agent'),/Missing unique primary composer/,'palette closure is not asynchronous New Agent completion');
  assert.equal(noComposer.events.filter(e=>e.click&&!e.preparatory).length,1,'missing completion never repeats native command input');
  const unaccepted = fixture({commandStaysOpen:true});
  await assert.rejects(unaccepted.cdp.command(title), /command accepted/,
    'a click without palette acceptance cannot be reported as an executed command');
  assert.equal(unaccepted.events.filter(e => e.click && !e.preparatory).length, 1,
    'waiting for acceptance never retries the command');
  console.log('PASS native palette selection replaces remembered queries once and rejects lost focus/selection');
})().catch(error => { console.error(error); process.exitCode = 1; });
