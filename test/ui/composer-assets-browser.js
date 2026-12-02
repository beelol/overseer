// about:blank has no extension resource server. Load the shipped glyphs/masks
// explicitly so responsive geometry includes the real controls, not empty pills.
const fs=require('fs'),path=require('path'),assert=require('assert');
module.exports=async(page,root)=>{
 const media=path.join(root,'extension/media');
 const theme=JSON.parse(fs.readFileSync(path.join(root,'extension/themes/overseer-dark-color-theme.json'),'utf8'));
 await page.addStyleTag({content:':root{'+Object.entries(theme.colors).map(([key,value])=>'--vscode-'+key.replace(/\./g,'-')+':'+value).join(';')+'}'});
 const data=(file,type)=>`data:${type};base64,${fs.readFileSync(path.join(media,file)).toString('base64')}`;
 const icons=fs.readFileSync(path.join(media,'vendor/codicons/codicon.css'),'utf8');
 assert(icons.includes('./codicon.ttf?'),'expected pinned codicon font reference');
 await page.addStyleTag({content:icons.replace(/url\("\.\/codicon\.ttf\?[^"\n]+"\)/,`url("${data('vendor/codicons/codicon.ttf','font/ttf')}")`)});
 await page.addStyleTag({content:`.cont-mark{mask-image:url("${data('continuity-loops.svg','image/svg+xml')}")}.auto-routing-mark{mask-image:url("${data('auto-routing.svg','image/svg+xml')}")}`});
 assert.equal(await page.evaluate(async()=>{await document.fonts.load('16px codicon');return document.fonts.check('16px codicon')}),true,'shipped icon font is loaded');
};
