// Seed only synthetic completed history in an isolated Session database.
// Keep live launches for the scenarios that exercise Git, harnesses, or cleanup.
const { execFileSync } = require('node:child_process');
const path = require('node:path');

function seedCompletedHistory(session, repo, { except = [], prompts = false } = {}) {
  // VS Code sessions keep their fixture daemon in <root>/overseer-home; a standalone session's
  // private daemon lives in its own profile (standalonePaths), still inside this fixture.
  const isolated = session.home === path.join(session.root, 'overseer-home') ||
    (session.standalone && session.home === session.standalone.home && session.home.startsWith(session.root + path.sep));
  if (!isolated) {
    throw new Error('History seeding requires an isolated fixture daemon');
  }
  const input = JSON.stringify({ repo, except, prompts, now: Date.now() });
  execFileSync('python3', ['-c', `
import json, sqlite3, sys
data = json.load(sys.stdin)
repo, now = data['repo'], data['now']
workspace = 'w-fixture-history'
with sqlite3.connect(sys.argv[1], timeout=5) as db:
    db.execute('PRAGMA foreign_keys=ON')
    db.execute("INSERT INTO workspaces(id,path,repo_root,common_dir,kind,created_ms) VALUES (?,?,?,?,?,?)",
               (workspace, repo, repo, repo + '/.git', 'current', now))
    for i in range(300):
        if i in data['except']:
            continue
        number = f'{i:03d}'
        task, run = f't-fixture-history-{number}', f'r-fixture-history-{number}'
        title = f'History task {number}'
        prompt = f'prompt word pw{number}' if data['prompts'] else ''
        created = now - (300 - i)
        db.execute("INSERT INTO tasks(id,title,prompt,repo_root,workspace_id,created_ms) VALUES (?,?,?,?,?,?)",
                   (task, title, prompt, repo, workspace, created))
        db.execute("INSERT INTO runs(id,task_id,harness,workspace_id,status,created_ms,ended_ms,title) VALUES (?,?,?,?,?,?,?,?)",
                   (run, task, 'generic', workspace, 'completed', created, created, title))
        db.execute("INSERT INTO events(ts,task_id,run_id,kind,source,confidence,payload) VALUES (?,?,?,?,?,?,?)",
                   (created, task, run, 'output', 'harness', 'exact',
                    json.dumps({'role': 'assistant', 'text': f'needle-{number} output line'})))
`, path.join(session.home, 'overseer.sqlite')], { input });
}

module.exports = { seedCompletedHistory };
