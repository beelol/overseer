// The visible Reset driver's unsaved-text order (AC-305), read from its source: no app, GUI or process.
// Unsaved Diffs text and the Overseer chat draft are typed and proved unsaved before anything pops out,
// both are read again in the popped-out window and after Reset, and a.txt on disk is compared each time.
// The driver never opens a plain editor (Quick Open now opens the Agent view) and never saves.
const assert=require('assert'),fs=require('fs'),path=require('path');
const source=fs.readFileSync(path.join(__dirname,'../standalone/scenario-reset-visible.js'),'utf8');
const at=text=>{const i=source.indexOf(text);assert(i>=0,'missing step: '+text);return i;};
const typed=at("check('unsaved text typed into the Agent view\\'s Diffs editor"),draft=at("check('an unsent draft typed into Overseer chat'");
const popped=at("check('the Agent view pops out into its own window'"),stillOut=at("check('the popped-out Agent view still shows the unsaved Diffs text'");
const reset=at("overseer.resetLayout"),diffsAfter=at("check('the unsaved Diffs text is unchanged after Reset"),draftAfter=at("check('the Overseer chat draft is unchanged after Reset'");
const prompts=at("check('nothing asked to save"),sideBar=at("check('the side bar keeps its saved width");
assert(typed<popped&&draft<popped,'unsaved text and the draft exist before anything pops out');
assert(popped<stillOut&&stillOut<reset,'the popped-out window shows the unsaved text before Reset');
assert(reset<diffsAfter&&reset<draftAfter&&reset<prompts&&reset<sideBar,'every preservation check follows Reset');
assert((source.match(/fs\.readFileSync\(file,'utf8'\)===onDisk/g)||[]).length>=2,'a.txt on disk is compared before and after Reset');
assert(!/workbench\.action\.quickOpen|workbench\.action\.files\.save|key\('s',\s*\{\s*meta/.test(source),'no Quick Open plain editor and no save');
console.log('visible Reset driver proves unsaved text before pop-out and checks it in the popped-out window and after Reset, without saving: PASS');
