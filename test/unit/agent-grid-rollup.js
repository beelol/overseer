// The owner removed the counts line ("1 working · 2 needs you · …") from the grid's header and the side bar.
const assert=require('assert'),fs=require('fs'),path=require('path');
const grid=fs.readFileSync(path.join(__dirname,'../../extension/media/agent-grid.js'),'utf8');
const views=fs.readFileSync(path.join(__dirname,'../../extension/src/views.js'),'utf8');
const css=fs.readFileSync(path.join(__dirname,'../../extension/media/dashboard.css'),'utf8');
assert(!/grid-rollup|OverseerRollup\.(parts|text)/.test(grid),'the grid draws no counts line');
assert(!/rollupRow|section:rollup/.test(views),'the side bar has no counts row');
assert(!/grid-rollup|rollup-part/.test(css),'no styles remain for the counts line');
console.log('agent-grid-rollup: ok');
