// B7: an agent's worktree must not show up in Source Control as a repository of its own. The daemon
// names its folder `agents-…` (VS Code's Git files such a worktree under its repository and keeps it
// out of the list); the review opens that repository first so the worktree has its parent.
const assert=require('assert'),Module=require('module'),fs=require('fs'),path=require('path');
const Uri={file:fsPath=>({fsPath,scheme:'file'})};
const load=Module._load;Module._load=function(name,...args){return name==='vscode'?{Uri}:load.call(this,name,...args);};
const {Review}=require('../../extension/src/review');Module._load=load;
// The rule VS Code's Git (1.143+) applies, kept here as the contract the daemon's prefix relies on.
const hiddenByVsCode=root=>/^(copilot|agents)-/.test(path.basename(root));
(async()=>{
 const opened=[],repositories=[];
 const git={repositories,openRepository:async uri=>{opened.push(uri.fsPath);const repo={rootUri:Uri.file(uri.fsPath)};repositories.push(repo);return repo;}};
 const review=Object.create(Review.prototype);review.gitApi=async()=>git;
 const user='/private/fixture/my-app',tree='/private/fixture/state/worktrees/my-app-1a2b3c4d/agents-add-a--health-route';
 const repo=await review.repoFor(tree,user);
 assert.strictEqual(repo.rootUri.fsPath,tree);
 assert.deepStrictEqual(opened,[user,tree],'the user\'s repository is open before its agent worktree');
 assert(hiddenByVsCode(tree),'the daemon\'s worktree folder is one VS Code keeps out of Source Control');
 await review.repoFor(tree.replace('health-route','other'),user);
 assert.deepStrictEqual(opened.slice(2),[tree.replace('health-route','other')],'an open repository is not opened again');
 // A checkout of the user's own ("Current checkout") and the user's own worktrees stay as they are.
 await review.repoFor('/private/fixture/elsewhere',undefined);
 assert.strictEqual(opened.at(-1),'/private/fixture/elsewhere');assert(!hiddenByVsCode('/private/fixture/my-app-feature'),'a worktree the owner made is listed as before');
 const source=fs.readFileSync(path.join(__dirname,'../../extension/src/review.js'),'utf8');
 assert.strictEqual((source.match(/this\.repoFor\(ws\.path, ws\.kind === 'worktree' \? ws\.repo_root : undefined(, run)?\)/g)||[]).length,3,'every review lookup names the worktree\'s repository');
 const daemon=fs.readFileSync(path.join(__dirname,'../../daemon/src/git.rs'),'utf8');
 assert(/pub const WORKTREE_DIR_PREFIX: &str = "agents-";/.test(daemon),'the daemon names worktree folders agents-…');
 console.log('Agent worktrees: named agents-… and opened under their repository, so Source Control lists only the user\'s PASS');
})().catch(error=>{console.error(error);process.exitCode=1;});
