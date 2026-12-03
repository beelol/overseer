#!/usr/bin/env python3
"""Records real Antigravity (agy) headless output for the adapter's tests, redacted.

  python3 fixtures/transcripts/antigravity/record.py <agy> <scratch folder>

Run it only when you mean to: each case is one paid turn on the signed-in Google account,
run once, never retried. It runs the official, unmodified agy CLI the way Overseer does (`-p`,
stream-json), in a new empty folder under the scratch folder, never in a repository.

What it writes here, for each case: `<case>.jsonl`, with what agy printed on stdout in order,
and `<case>.meta.json`, with the exit code, agy's version and its stderr. Emails, paths, times and
UUIDs are replaced, and each conversation id becomes {{CONVERSATION}}. `models.stdout.txt`
holds what `agy models` printed, which is not a turn; `models-signed-out.stderr.txt` is the same
command's answer with an empty home folder. `command-refused` is not made here: it is the end of one
turn Overseer ran, whose command agy refused. `sandbox-commit` is a whole turn Overseer ran in Auto:
two commands in agy's sandbox, in a repository under the Mac's temporary folder. `server-unavailable` is one in a worktree under
`~/Library/Application Support`: its first command ran, then the model's server answered 503. `sandbox-limits` is a whole turn in that same layout: it
wrote a file, committed it, and was stopped from adding a Git hook and from reading the daemon's database. Its
repository is {{REPO}} and the daemon's data folder {{DATA}}. `account-refused` is one turn on an account Google does not
let use Antigravity: no model ran, and {{LINK}} stands for the page agy sends the person to."""
import json, os, re, signal, subprocess, sys, time

HERE = os.path.dirname(os.path.abspath(__file__))
MODEL = 'gemini-4-hydrogen-low'
UUID = re.compile(r'[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}')
EMAIL = re.compile(r'[\w.+-]+@[\w-]+(\.[\w-]+)+')
TIME = re.compile(r'\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d[+-]\d\d:\d\d')
PATH = re.compile(r'(/private/tmp|/tmp|/Users|/var/folders)[^"\s,)]*')

# Folders a recording names, longest first, as (path, placeholder): set for a turn Overseer ran.
FOLDERS = []


def scrub(text, conversations):
    for path, name in FOLDERS:
        text = text.replace(path, name)
    for c in conversations:
        text = text.replace(c, '{{CONVERSATION}}')
    text = TIME.sub('2000-01-01T00:00:00+00:00', text)
    text = EMAIL.sub('owner@example.invalid', text)
    text = PATH.sub('{{CWD}}', text)
    return UUID.sub('00000000-0000-4000-8000-000000000000', text)


def scrub_lines(out, conversations):
    """`out` scrubbed, each step's streamed text as one piece first: a path split over several
    deltas is seen only when they are joined. The same number of deltas is written back."""
    rows = [json.loads(line) for line in out.splitlines() if line.strip()]
    steps = {}
    for row in rows:
        step = row.get('step_update') or {}
        if 'text_delta' in step:
            steps.setdefault((step.get('conversation_id'), step['step_index']), []).append(step)
    for deltas in steps.values():
        whole = ''.join(d['text_delta'] for d in deltas)
        clean = scrub(whole, conversations)
        if clean != whole:
            size = -(-len(clean) // len(deltas))
            for i, d in enumerate(deltas):
                d['text_delta'] = clean[i * size:(i + 1) * size]
    # The folder it ran in, whole: the pattern for paths stops at a space ("Application Support").
    cwd = next((r['init']['cwd'] for r in rows if r.get('event') == 'init'), None)
    if cwd:
        rows = json.loads(json.dumps(rows, ensure_ascii=False).replace(json.dumps(cwd, ensure_ascii=False)[1:-1], '{{CWD}}'))
    return ''.join(scrub(json.dumps(r, separators=(',', ':'), ensure_ascii=False), conversations) + '\n' for r in rows)


def env():
    # The Mac's own environment with no API keys: AGY uses its own Keychain sign-in.
    keep = ('HOME', 'USER', 'LOGNAME', 'SHELL', 'PATH', 'LANG', 'TMPDIR')
    e = {k: os.environ[k] for k in keep if k in os.environ}
    e['AGY_CLI_DISABLE_AUTO_UPDATE'] = 'true'
    return e


def run(agy, args, cwd, interrupt_after=None):
    p = subprocess.Popen([agy, *args], cwd=cwd, env=env(), stdin=subprocess.DEVNULL,
                         stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    if interrupt_after is not None:
        time.sleep(interrupt_after)
        p.send_signal(signal.SIGINT)
    out, err = p.communicate(timeout=600)
    return p.returncode, out, err


def conversations_in(out):
    found = []
    for line in out.splitlines():
        try:
            j = json.loads(line)
        except ValueError:
            continue
        for payload in (j, *(v for v in j.values() if isinstance(v, dict))):
            c = payload.get('conversation_id')
            if isinstance(c, str) and c and c not in found:
                found.append(c)
    return found


def save(name, code, out, err, version, conversations):
    with open(os.path.join(HERE, f'{name}.jsonl'), 'w') as f:
        f.write(scrub_lines(out, conversations))
    with open(os.path.join(HERE, f'{name}.meta.json'), 'w') as f:
        json.dump({'exit': code, 'agy_version': version, 'model': MODEL,
                   'stderr': scrub(err, conversations)}, f, indent=1)
        f.write('\n')


def turn(prompt, *more):
    return [f'--prompt={prompt}', '--output-format', 'stream-json', '--model', MODEL, *more]


def main(agy, scratch):
    work = os.path.join(scratch, 'agy-recording')
    os.makedirs(work, exist_ok=False)
    version = subprocess.run([agy, '--version'], env=env(), capture_output=True, text=True).stdout.strip()
    r = subprocess.run([agy, 'models'], cwd=work, env=env(), capture_output=True, text=True)
    with open(os.path.join(HERE, 'models.stdout.txt'), 'w') as f:
        f.write(r.stdout)
    seen = []
    # 1. A plain reply.
    code, out, err = run(agy, turn('Reply with exactly the word ready and nothing else.', '--mode', 'auto'), work)
    seen += conversations_in(out)
    first = conversations_in(out)
    save('reply', code, out, err, version, seen)
    if code != 0:
        sys.exit(f'the first turn failed (exit {code}): nothing more was run')
    # 2. The same conversation, resumed.
    if first:
        code, out, err = run(agy, turn('Which word did you reply with? Answer in one word.', '--mode', 'auto', '--conversation', first[0]), work)
        seen += [c for c in conversations_in(out) if c not in seen]
        save('resume', code, out, err, version, seen)
    # 3. A tool call that writes a file, in Accept edits.
    code, out, err = run(agy, turn('Create a file named hello.txt in the current folder containing the single line hi. Then stop.', '--mode', 'accept-edits'), work)
    seen += [c for c in conversations_in(out) if c not in seen]
    save('tool-write', code, out, err, version, seen)
    # 4. Stopped by SIGINT, as Overseer stops a turn.
    code, out, err = run(agy, turn('Count from 1 to 200, one number per line.', '--mode', 'auto'), work, interrupt_after=4)
    seen += [c for c in conversations_in(out) if c not in seen]
    save('interrupt', code, out, err, version, seen)
    # 5. A model that does not exist (AGY refuses it before any model call).
    code, out, err = run(agy, ['--prompt=hi', '--output-format', 'stream-json', '--model', 'no-such-model'], work)
    save('unknown-model', code, out, err, version, seen)
    print(json.dumps({'version': version, 'cases': ['reply', 'resume', 'tool-write', 'interrupt', 'unknown-model']}))


if __name__ == '__main__':
    main(sys.argv[1], sys.argv[2])
