# As the owner, I pop the Agent view, the Agent grid, Overseer chat or an agent's chat into its own window, and send it back later.

**Steps:**
1. Click Pop out on each piece.
2. Pick another agent in the list, and click a grid tile.
3. Click Send back in each window.

**Expected:**
- Each piece gets its own window, titled with the agent's name.
- The popped-out Agent view and agent chat follow the agent I pick. The popped-out grid keeps updating.
- The popped-out Overseer chat shows the same history, scrolled to the latest message.
- Send back puts the piece back at its width. Popping out again reuses the remembered size and place.

**Covered by:** Covered. `test/ui/scenario-standalone-popout.js` (all four pieces, following, Send back, remembered size); `test/ui/scenario-standalone-popout-history.js` (Overseer chat history).
