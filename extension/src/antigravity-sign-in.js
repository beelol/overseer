// Signs in an Antigravity account without a terminal. agy's own `acp --login` prints a Google link and
// waits for the code Google shows at the end; Overseer opens the link and hands agy the code the
// person pastes into the sign-in window (sign-in-window.js). The code works only for that one agy process, and Overseer keeps it nowhere. agy does
// the sign-in and stores it.
const { spawn } = require('child_process');

// The one page Overseer opens: Google's sign-in. Never another link agy may print, such as its request
// to verify an account.
const SIGN_IN = /https:\/\/accounts\.google\.com\/o\/oauth2\/\S+/;
const ENV = ['HOME', 'USER', 'LOGNAME', 'SHELL', 'PATH', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TMPDIR'];

/** Starts agy's sign-in. `link` is the page to open, or undefined if agy ended without one; `ended` is agy's exit code. */
function start(command) {
  const own = Object.fromEntries(ENV.filter(key => process.env[key] !== undefined).map(key => [key, process.env[key]]));
  const child = spawn(command.program, command.args, { env: { ...own, ...command.env }, stdio: ['pipe', 'pipe', 'ignore'] });
  child.stdin.on('error', () => {}); // it ended before the code

  const ended = new Promise(resolve => {
    child.on('error', () => resolve(-1));
    child.on('close', code => resolve(code ?? -1));
  });

  const link = new Promise(resolve => {
    let printed = '';
    child.stdout.on('data', chunk => {
      printed = (printed + chunk).slice(-64 * 1024);
      // Whole only once something follows it.
      const found = SIGN_IN.exec(printed);
      if (found && printed.length > found.index + found[0].length) resolve(found[0]);
    });
    ended.then(() => resolve(undefined));
  });

  return { link, ended, enter: code => child.stdin.end(`${code}\n`), stop: () => child.kill() };
}

/** Opens the page in the person's browser, as the other agent programs' own sign-ins do: without asking first. */
function openPage(link) {
  const child = spawn(process.env.BROWSER || '/usr/bin/open', [link], { stdio: 'ignore' });

  return new Promise(resolve => {
    child.on('error', () => resolve(false));
    child.on('close', code => resolve(code === 0));
  });
}

/**
 * One sign-in. `open(link)` shows Google's page (false: it could not) and `askCode(ended)` resolves to the code, or to
 * undefined if the person gives up. Resolves to 'signed-in', 'cancelled' or 'failed'.
 */
async function signIn(command, { open = openPage, askCode }) {
  const agy = start(command);

  try {
    const link = await agy.link;
    if (!link) return 'failed';

    if (await open(link) === false) return 'failed';
    const code = (await askCode(agy.ended))?.trim();
    if (!code) return 'cancelled';

    agy.enter(code);
    return await agy.ended === 0 ? 'signed-in' : 'failed';
  } finally {
    agy.stop();
  }
}

module.exports = { signIn, openPage };
