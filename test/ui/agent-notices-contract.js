// Exact original native predicates shared by the browser migration and folded smoke.
const comparison = (mode, state) => state.scope === 'comparison' && state.visible === ['diffs', 'follow'].includes(mode);
const action = state => state.scope === 'action' && state.visible && /requested action/.test(state.text);
const embedded = tile => tile.mode === 'audit' && tile.scope === 'comparison' && !tile.visible;
const readNotice = () => {const n=document.querySelector('#notice');return {text:n.textContent,scope:n.dataset.scope,visible:!n.hidden&&getComputedStyle(n).display!=='none',view:document.body.dataset.view,mode:document.body.dataset.view};};
module.exports = { comparison, action, embedded, readNotice };
