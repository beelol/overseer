# CRM test conversation

This example used a disposable CRM project with sample data. The first three instructions went through the Overseer daemon. The fourth was sent from Agent Chat while Diffs was open in a second window. The trial used GPT-5.6 Luna at low reasoning effort.

The transcript contains the complete visible prompts and agent replies. A machine-specific link was reduced to its filename. File changes are listed where they occurred. The four turns spanned two agent sessions.

The initial stage filter lost its effect after a search. The final turn addresses this. Browser checks went from 37 of 50 to 50 of 50 passing.

## Turn 1

**Prompt**

Build a small working CRM in a single self-contained index.html for a fictional sales team. Show 3 sample companies in Lead, Qualified and Won stages, dollar values and total. Add a deal through a form, change a stage, search by company, and persist changes in localStorage. Make it polished and usable on mobile. Use only vanilla JS, no network, packages, commits, external tools or services. Only edit index.html in this repo, keep it concise. Reply with one short sentence.

**Agent**

I’ll build the CRM directly in `index.html`, then do a quick local sanity check without touching any other files.

*File edit 1 · index.html*

**Agent**

The page is in place; I’m tightening the muted text color flagged by the design check, then verifying the file contains only the requested single-page implementation.

*File edit 2 · index.html*

**Agent**

Built the polished, mobile-friendly CRM in index.html, including persistence, search, stage changes, deal creation, totals, and accessible contrast fixes.

**Agent**

I’ll address the font finding by removing the generic Inter fallback and keeping the page on a polished native system stack, then recheck the file.

*File edit 3 · index.html*

**Agent**

Replaced Inter with a distinctive native rounded system font stack; no suppression was needed.

## Turn 2

**Prompt**

Small follow-up. Change the demo owners to Team A, Team B and Team C. Ensure company and owner names always render as literal text even with angle brackets, and use explicit form element references. Edit only index.html, no other changes or services, no tests or commits. I will test it. Keep the reply to a single line.

**Agent**

I’ll update the three demo owners, escape company/owner text before rendering, and replace implicit form globals with explicit element references in `index.html` only.

*File edit 4 · index.html*

**Agent**

Updated `index.html` with Team A/B/C owners, literal-safe company/owner rendering, and explicit form element references.

## Turn 3

**Prompt**

Make a tiny edit to this existing local CRM in index.html only. Add a compact accessible stage filter beside search with All, Lead, Qualified, Won. Combine it with company search, keep the total for all deals, fit a 390px phone and preserve saved data. Read only index.html and use apply_patch to change only that file. No external requests, packages, tests, git commands or commits. Reply in one short sentence.

**Agent**

Confirming this task will use Overtune. I’ll inspect only `index.html`, then make the smallest in-place patch.

**Agent**

I found the existing local-storage render path and will preserve it while adding one filter control and combining its value with the current company query.

*File edit 5 · index.html*

**Agent**

Confirming this task will use Overtune. Added the accessible stage filter beside search, combined filtering, preserved totals and saved data, and kept the edit to `index.html` only.

## Turn 4

**Prompt**

Fix the CRM filter bug. Select Qualified, then search for Lumen. No Lead deals should appear. Keep the selected stage active on search, add and move. Label each stage picker by company. Give Add deal a named dialog, focus Company, keep Tab inside, and restore focus when Escape closes it. Only edit index.html. No installs, network, git, tests or links. I will verify. Reply in two short sentences.

**Agent**

Confirming this task will use Overtune. I’ll patch only `index.html` to fix the combined filter state, improve picker labels, and make the dialog keyboard-safe.

*File edit 6 · index.html*

**Agent**

Fixed the stage filter so search, add, and move keep the selected stage active, and labeled each company’s stage picker. Added a named, focus-trapped dialog that focuses Company and restores focus after Escape closes it.
