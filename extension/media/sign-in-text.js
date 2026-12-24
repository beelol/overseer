// What the sign-in window says (extension/src/sign-in-window.js): its title, one or two plain lines
// and its actions, for each step of a sign-in. Pure text, no DOM and no VS Code. (UMD: `require` in
// Node, `window.OverseerSignInText` in the page.)
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.OverseerSignInText = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  const CLOSES = 'This window closes by itself once the account is signed in.';
  const TRY_AGAIN = { id: 'again', label: 'Try again', primary: true };
  const CLOSE = { id: 'close', label: 'Close' };

  /** "Sign in to shop-api · Claude Code". */
  const signInTitle = (session, tool) => `Sign in to ${session.name} · ${tool}`;

  /** What the tool's own prompt, beneath these lines, needs from the owner. */
  function waitingLines(session) {
    if (session.harness === 'codex' && session.device) return ['Open the link below on any device and enter the code shown with it.', CLOSES];
    return ['Finish signing in on the browser page that opened. If that page shows a code, paste it below.', `If no page opened, ⌘-click the link below. ${CLOSES}`];
  }

  /** The heading written above the tool's own prompt: the title, then its lines. */
  const promptHeading = session => [signInTitle(session, session.tool), ...waitingLines(session)];

  /** One step as the page shows it: { title, lines, actions, field }. `session` is { name, harness, tool, state, device, detail, canOpenPage }. */
  function signInView(session) {
    const view = { state: session.state, title: signInTitle(session, session.tool), lines: [], actions: [], field: null };

    if (session.state === 'choose' && session.harness === 'claude') {
      view.lines = ['Claude Code handles sign-in. API usage is billed separately from a subscription.',
        'Select API profiles manually. Overseer never asks for your key.'];
      view.actions = [{ id: 'subscription', label: 'Claude subscription', primary: true }, { id: 'console', label: 'Claude Console (API billing)' }];
    } else if (session.state === 'choose') {
      view.lines = ['Choose how to sign in.', 'A device code is entered in a browser on any device. It needs device-code sign-in turned on in ChatGPT’s security settings.'];
      view.actions = [{ id: 'browser', label: 'Sign in with ChatGPT in the browser', primary: true }, { id: 'device', label: 'Use a device code' }];
    } else if (session.state === 'waiting') {
      view.lines = waitingLines(session);
    } else if (session.state === 'opening') {
      view.lines = ['Opening Google’s sign-in page…'];
    } else if (session.state === 'code') {
      view.lines = ['Finish signing in on the Google page that opened, then paste the code it shows.'];
      view.field = { label: 'Code from Google', submit: 'Sign in' };
      if (session.canOpenPage) view.actions = [{ id: 'openPage', label: 'Open the page again' }];
    } else if (session.state === 'checking') {
      view.lines = ['Signing in…'];
    } else if (session.state === 'already') {
      view.lines = [`${session.name} is already signed in.`, 'Switching signs this account in with another Google account.'];
      view.actions = [{ id: 'switch', label: 'Switch account' }, { ...CLOSE, primary: true }];
    } else if (session.state === 'none') {
      view.lines = [`${session.tool} runs local models only. It needs no sign-in.`];
      view.actions = [{ ...CLOSE, primary: true }];
    } else if (session.state === 'failed') {
      view.lines = [`${session.name} was not signed in.`, session.detail || 'The sign-in did not finish. Try again to start over.'];
      view.actions = [TRY_AGAIN, CLOSE];
    }
    return view;
  }

  return { signInView, signInTitle, promptHeading };
});
