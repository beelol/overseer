# As the owner, I hear about a decision once while I review it.

**Bug:** Overseer repeats that the same agents need decisions while their cards are already available. Retrying an ask or an answer can schedule another check-in or queue another reply for the same request.

**Confirmed by code inspection:** `answer_ask` previously replaced saved answers and queued every retry. A repeated channel ask could rearm a consumed check-in. Question and blocked-request relays searched only the latest 50 session messages. Queue delivery did not check stable action identities.

Refresh and reconnect are regression scenarios. Their role in the reported incident has not been established.

**Steps:**
1. Let several agents surface decisions, then keep their cards open while reviewing them.
2. Refresh, reconnect, and receive repeated snapshots of the same requests.
3. Submit an answer twice while its delivery is queued, then reconnect.
4. Surface a different request, change an existing question materially, and send a deliberate follow-up message.

**Expected:**
- Overseer announces newly actionable decisions once, together in one short update when several surface together.
- Pending decisions keep their distinct actionable cards. Unchanged decisions do not produce repeated announcements or reminders about their count.
- A retry of the same ask does not rearm a consumed check-in. A retry of its answer keeps one saved answer and one queued reply, including after restart.
- A failed submission stays retryable. Distinct requests and deliberate follow-up messages remain separate.
- Material changes to a question can surface again. Delivery bookkeeping alone does not make a new question.

**Regression coverage:** `daemon/tests/overseer_decision_delivery.rs` covers asks and queued replies across restart, receipt recovery, unchanged check-in cards, and stable proposal identities while preserving repeated owner messages. `test/unit/notice-center-delivery.js` covers replay, snapshots, concurrent actions, changed offers, and confirmed versus uncertain delivery. `test/unit/pending-requests.js` checks that native delivery receipts reach the shared action handler. Live standalone verification and model-generated aggregation remain required before this story is fully verified.
