# As the owner, I find an agent by any word I remember, or show only one kind of agent.

**Steps:**
1. With 300 agents, click Search Agents and type a title, a word from the prompt or output, a file, a repository, an account or a status.
2. Clear the search.
3. Open the filter menu from the filter icon in the search field and pick a status.

**Expected:**
- The matches show in under 200 ms, and the header says "N matches".
- Clearing the search brings the whole list back, with the same agent selected.
- The filters are All, Working, Needs you, Done, Failed and Archived.
- An empty result says why, with a Show All Agents button. (Undecided: current behaviour)

**Covered by:** Partly — only the Failed filter is applied in a test, and it is opened by its command rather than the filter icon. `test/ui/scenario-sidebar-search.js`; `test/ui/scenario-search-empty-state.js`; `test/ui/scenario-history.js`.
