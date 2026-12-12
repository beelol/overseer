# Phone remote

13 stories: 12 Partly, 1 Needs the owner/live.

The phone app is Overseer Remote. In the test run, each phone screen is checked against a fake Mac, and the Mac is checked with a stand-in phone written for the tests. Nothing in the run joins the real phone app to a real Mac: `phone/integration` and `phone/e2e` do that, but nothing runs them. So almost every story here is Partly.

### Turn on phone access and pair a phone
**As the owner, I** pair my phone by scanning a code and approving it on the Mac.
**Steps:**
1. In Overseer's chat, open More options (…) → Phone Access… → Pair a Phone….
2. Scan the code in Overseer Remote and keep the phone's name.
3. On the Mac, click Pair.
**Expected:**
- The window shows a code that works once and expires after two minutes, with New code.
- Nothing pairs until I click Pair. Don't Pair pairs nothing.
- Then the phone is listed as connected, with Full control.

**Covered by:** Partly — the Mac's side is checked in the real app, with a stand-in phone. The phone app's pairing screen is checked only against a fake Mac. The test turns phone access on for the local network from the command palette; the owner's app uses Tailscale by default, and no test presses "Turn On and Pair". `test/ui/scenario-phone-access.js`; `test/ui/scenario-phone-tailnet-approval.js`; `daemon/tests/gateway.rs::ac117_pairing_needs_the_mac`; `phone/src/screens/__tests__/PairScreen.test.tsx`.

### Pair once: the phone reconnects by itself
**As the owner, I** pair my phone once and never pair it again.
**Steps:**
1. Close and reopen the phone app. Restart or update Overseer on the Mac. Turn phone access off and on.
**Expected:**
- The phone reconnects by itself, as the same device, with no code and no question.
- The Mac shows it as "last seen …" while away and "connected" when back.

**Covered by:** Partly — the daemon and the Mac's list are checked. The phone app's own reconnecting is checked only against a fake Mac. `daemon/tests/gateway.rs::ac141_a_phone_pairs_once`; `test/ui/scenario-phone-access.js`; `phone/core/test/client-pair-once.test.ts`.

### A phone on Tailscale waits for my OK
**As the owner, I** allow my phone's Tailscale address on the Mac before it can connect from outside my Wi-Fi.
**Steps:**
1. The phone tries to connect over Tailscale.
2. On the Mac, open Phone Access and choose "Allow 100.64.0.2". Then pair as usual.
**Expected:**
- Before I allow it, the phone is refused and the Mac shows one request with an Allow button.
- Allow adds exactly that address. Pairing still needs my Pair.
- The allowed address survives a restart.

**Covered by:** Partly — the address is faked and phone access is turned on through the daemon. What the phone shows while refused is not checked. A real Tailscale network is the owner's check. `test/ui/scenario-phone-tailnet-approval.js`; `daemon/tests/gateway.rs::ac116_peers_outside_the_local_network_are_refused`.

### See every agent on the phone
**As the owner, I** open the phone app and see all my agents the way the Mac lists them.
**Steps:**
1. Open the phone app and tap Agents. Use the filters or search.
**Expected:**
- Every agent, grouped by repository, with the ones that need me first.
- Each row names its account. Changes on the Mac show without a refresh.
- When the Mac can't be reached, the last list stays, marked with its age.

**Covered by:** Partly — the phone's list is compared with the Mac's and drawn against a fake Mac; no test opens it against a real daemon. The comparison is with the old VS Code side bar's code. `phone/model/test/agents-parity.test.ts`; `phone/src/screens/__tests__/AgentsScreen.test.tsx`; `daemon/tests/gateway.rs`.

### Read an agent's chat and review its changes on the phone
**As the owner, I** open an agent on the phone to read its conversation and look at its changes.
**Steps:**
1. Tap an agent. Read the conversation. Tap Changes, open a file, and accept or reject a change.
**Expected:**
- The conversation matches the Mac's, and new output arrives live.
- Changes lists the files. Accept and reject change the files on the Mac.

**Covered by:** Partly — the daemon's review answers to a phone are checked, and the screens only against a fake Mac. `daemon/tests/phone_methods.rs::ac126_review_on_the_phone`; `phone/model/test/conversation-parity.test.ts`; `phone/src/screens/__tests__/ConversationScreen.test.tsx`, `ChangesScreen.test.tsx`.

### Reply to an agent, answer it or stop it from the phone
**As the owner, I** send a message, answer a permission request or stop an agent from my phone, and it happens exactly once.
**Steps:**
1. Open an agent, type a message and send it.
2. Tap Allow or Deny on a request.
3. Tap Stop.
**Expected:**
- The message goes once, even if the connection drops or the phone retries.
- If the Mac answered first, the phone shows that answer. Only one answer reaches the agent.
- The agent's chat on the Mac shows "Stopped from <phone name>".

**Covered by:** Partly — "exactly once" is checked in the daemon and in the phone's connection code against a fake Mac. The Mac shows a phone's Stop. The phone's own screens are checked only against a fake Mac. `daemon/tests/gateway.rs::ac122_a_request_sent_again_acts_once`, `::ac125_two_surfaces_answering_one_request_give_one_answer`; `test/ui/scenario-phone-access.js`; `phone/core/test/client-exactly-once.test.ts`; `phone/src/screens/__tests__/ConversationComposer.test.tsx`.

### Start a new agent from the phone
**As the owner, I** start a new agent from my phone in one of my repositories.
**Steps:**
1. Agents → New agent. Pick the repository, the tool, the account and model, type the task and tap Start.
**Expected:**
- Only repositories Overseer knows are offered, with the account's own models.
- Start sends one request and opens the new agent. An account in a group that is off is refused with a reason.

**Covered by:** Partly — the daemon starts agents for a phone and refuses what it should. The form is checked only against a fake Mac. `daemon/tests/gateway.rs`; `daemon/tests/account_groups.rs::ac320_the_phone_switches_groups_through_the_daemon_and_sees_the_macs_switches`; `phone/src/screens/__tests__/NewAgentScreen.test.tsx`.

### Talk to Overseer from the phone
**As the owner, I** continue my conversation with Overseer from the phone.
**Steps:**
1. Open the phone app on Overseer. Send a message, answer a proposal, and change Overseer's permission mode.
**Expected:**
- It is the same conversation as on the Mac, and my message is recorded once, from the phone.
- A mode change on the phone shows on the Mac, and the other way round.

**Covered by:** Partly — the daemon side is checked with a stand-in phone. No test checks that the Mac's chat shows the phone's message; the phone screen is checked only against a fake Mac. `daemon/tests/phone_methods.rs::ac128_the_phone_continues_overseers_daemon_owned_conversation`; `phone/src/screens/__tests__/OverseerScreen.test.tsx`.

### Accounts and groups on the phone
**As the owner, I** see my accounts and usage on the phone, and switch accounts or groups on or off.
**Steps:**
1. Open Accounts on the phone. Switch a group off, then on. Sign in a Codex account with a code.
**Expected:**
- The same groups, accounts, plans and usage as the Mac. A switch on either side shows on the other.
- A Claude account says "Sign in on the Mac". No login ever reaches the phone.

**Covered by:** Partly — the daemon side is checked with a stand-in phone; the screen only against a fake Mac. `daemon/tests/phone_methods.rs::ac127_everything_else_overseer_has`; `daemon/tests/account_groups.rs`; `phone/src/screens/__tests__/AccountsScreen.test.tsx`.

### Make a phone watch-only, or remove it
**As the owner, I** limit a phone to watching, or remove it, from the Mac.
**Steps:**
1. Open Phone Access on the Mac. On the phone's row choose Watch only, Rename… or Revoke….
**Expected:**
- A watch-only phone still reads everything, but every change is refused, and it shows no buttons that change things.
- Revoke asks first, ends the phone's session at once, and its key never works again. The phone offers pairing again.

**Covered by:** Partly — the Mac side is checked in the real app with a stand-in phone. What the phone app shows is checked only against a fake Mac. `test/ui/scenario-phone-access.js` (section 7); `daemon/tests/gateway.rs::ac119_devices_scopes_and_revoking`; `phone/src/session/__tests__/session.test.ts`.

### Phone notifications when an agent needs me
**As the owner, I** get a phone notification when an agent needs me, and can tap Allow on it.
**Steps:**
1. Allow notifications on the phone. An agent asks for permission while I'm away from the Mac. Tap the notification or its Allow.
**Expected:**
- A notification within 5 seconds, such as "Claude · shop-api — Needs your permission", with no private text unless I turned it on.
- Tapping opens that agent. Allow unblocks it.
- None for an agent I'm looking at on the Mac.

**Covered by:** Partly — the daemon's sending is checked with notifications written to a folder instead of Apple's service. Real delivery and tapping need a device. `daemon/tests/phone_methods.rs::ac129_needs_you_notifications_you_can_switch`; `test/ui/scenario-phone-access.js`; `phone/src/notifications/__tests__/routing.test.tsx`.

### Merge, open a pull request or clean up from the phone
**As the owner, I** finish an agent's work from the phone.
**Steps:**
1. Open a finished agent → More → Merge back, Pull request or Clean up.
**Expected:**
- Merge back shows its plan first, then merges or cancels cleanly.
- Pull request pushes and opens the pull request with the Mac's GitHub sign-in.
- Clean up names files that would be lost and keeps them unless I confirm.

**Covered by:** Partly — the daemon side is checked with a stand-in phone; the screens only against a fake Mac. `daemon/tests/phone_methods.rs::ac127_everything_else_overseer_has`; `phone/src/screens/__tests__/MergeScreen.test.tsx`, `PullRequestScreen.test.tsx`.

### The phone app looks like Overseer
**As the owner, I** see the same Overseer mark and themes on the phone as on the Mac.
**Steps:**
1. Look at the app icon, the launch screen and the screens, in light and dark mode.
**Expected:**
- The icon, launch image and header use Overseer's own mark.
- Screens use Overseer Light or Overseer Dark and follow the phone's setting.

**Covered by:** Needs the owner/live. The rules are checked by `phone/scripts/__tests__/brand-marks.test.ts` and `phone/src/theme/__tests__/useTheme.test.tsx`; how it looks on a real phone is the owner's check.
