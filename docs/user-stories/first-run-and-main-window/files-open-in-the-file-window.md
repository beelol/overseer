# As the owner, I open a file and it goes to one separate File window, while my main window stays as it was.

**Steps:**
1. In an agent's Code tab, click a file, then ⌘-click a file.
2. Use Open beside, press ⌘N, open Settings and Show Daemon Log.
3. Close File window tabs, then restart the app.

**Expected:**
- A plain click shows the file inside the Agent view.
- Everything else opens as a tab in the File window, named after its agent, for example "main.ts · Fix sign-in".
- In the File window, TypeScript errors are underlined and hover and go-to-definition work.
- Tabs close with × or a middle-click. After a restart the File window's files are still open, and nothing lands in the main window.

**Covered by:** Covered. `test/ui/scenario-standalone-file-window.js` (every route, with a watcher for stray editors; TypeScript checks; tabs; restart); `test/ui/scenario-capabilities-window.js` (a read-only page opens and closes there).
