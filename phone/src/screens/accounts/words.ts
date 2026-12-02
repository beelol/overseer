/** The words of Accounts, as the brief gives them (phone/docs/app-spec.md). */
export const ACCOUNTS = {
  title: 'Accounts',
  empty: 'No accounts yet.',
  signedIn: 'Signed in',
  signedOut: 'Signed out',
  checking: 'Checking…',
  notChecked: 'Not checked',
  notInstalled: 'Not installed on the Mac',
  apiKey: 'This account uses an API key. Overseer needs an account sign-in.',
  signIn: 'Sign in',
  onTheMac: 'Sign in on the Mac.',
  /** What this computer's own sign-in is: its name is its account's. */
  computerSignIn: "this computer's sign-in",
  used: (percent: number): string => `${percent}% used`,
  resets: (when: string): string => `resets ${when}`,
  limit: 'Usage limit reached',
  notReported: 'Usage not reported',
  noAccounts: 'No accounts',
  groupOff: (group: string): string => `${group} is off: its accounts can't be used`,
  isOff: (group: string): string => `${group} is off`,
  move: 'Move',
  moveTo: (name: string): string => `Move ${name} to`,
  moveTitle: 'Move to group',
  moveConfirm: 'Move',
  cancel: 'Cancel',
  pickGroup: 'Pick its group',
  sheet: {
    asking: 'Getting a code from the Mac…',
    enter: 'Enter this code on the sign-in page.',
    open: 'Open the sign-in page',
    copy: 'Copy the code',
    copied: 'Copied',
    closes: 'This closes when you have signed in.',
    failed: 'The sign-in did not start.',
    again: 'Try again',
    old: 'This code is too old.',
    newCode: 'Get a new code',
    close: 'Close',
    code: (code: string): string => `Code ${code.split('').join(' ')}`,
  },
} as const;

/** The providers by the short names VS Code lists them under (extension/src/views.js). */
export const PROVIDER_NAME: Readonly<Record<string, string>> = {
  openai: 'ChatGPT',
  anthropic: 'Claude',
  local: 'OpenCode',
};
