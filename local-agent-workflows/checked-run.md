# Example CRM with a local Swarm

A synthetic task in an isolated desktop profile. Overseer, the director and the worker used Ollama with Qwen 3.5 4B. The transcript lists assignments, assistant replies and tool inputs in event order. Times show when the app recorded each event. For instance, dispatch can finish after a worker replies. Tool outputs are summarized. Rejected requests and the final check are included. Private paths and internal references are removed.

## Assignments

### Overseer · Typed request

```text
Start a local Swarm in Example CRM. Change only Sailboat from New to Won in deals.json. Keep its single-line format. Run node check-win.cjs before finishing. Ask for approval first.
```

### Director · Approved objective and limits

```text
Direct a local Swarm in isolated worktrees. Use only the assigned Ollama model and overseer_swarm tools. No external services or other accounts.
Category: deals-update
Objective: Change only Sailboat from New to Won in deals.json. Keep single-line format. Run node check-win.cjs before finishing. Ask for approval first.
Backlog:
None supplied
Worker slots: 1. Deadline: 60 minutes.
```

### Worker · Delegated task

```text
Change Sailboat status from New to Won in deals.json, keeping single-line format. Update the deals array entry for Sailboat from "New" to "Won".
```

## Run history

### +8.3 s · Returned · Overseer · Start swarm

```text
{
  "category": "deals-update",
  "objective": "Change only Sailboat from New to Won in deals.json. Keep single-line format. Run node check-win.cjs before finishing. Ask for approval first.",
  "repo": "Example CRM"
}
```

### +8.8 s · Overseer · Reply

```text
Proposal sent, awaiting your approval. Confirm "yes" to start the swarm that will update deals.json and validate with node check-win.cjs.
```

### +13.5 s · Owner · Approved the proposed Swarm

The team started after Yes. The test first confirmed the project, revision, local model and worker limit.

### +17.2 s · Returned · Director · Plan

```text
{
  "jobs": [
    {
      "acceptance": "Sailboat status changed to Won in deals.json",
      "deps": [],
      "id": "deal-update",
      "title": "Update Sailboat status from New to Won in deals.json"
    }
  ]
}
```

### +18.4 s · Refused · Director · Dispatch

```text
{
  "brief": "Change Sailboat status from New to Won in deals.json, keeping single-line format. Update the deals array entry for Sailboat from \"New\" to \"Won\".",
  "job_id": "deal-update",
  "requirements": {
    "min_tier": "light",
    "required_tools": [
      "file_read",
      "file_write"
    ],
    "task_class": "routine_edit"
  }
}
```

```text
refused: invalid required tool
```

### +21.6 s · Returned · Director · Dispatch

```text
{
  "brief": "Change Sailboat status from New to Won in deals.json, keeping single-line format. Update the deals array entry for Sailboat from \"New\" to \"Won\".",
  "job_id": "deal-update"
}
```

### +25.4 s · Returned · Worker · Inbox

```text
{}
```

### +26.0 s · Worker · Reply

```text
I'll read deals.json to find and update the Sailboat entry.
```

### +26.6 s · Returned · Worker · Glob

```text
{
  "pattern": "deals.json"
}
```

### +27.8 s · Returned · Worker · Read

```text
{
  "filePath": "[assigned workspace]/deals.json"
}
```

### +29.6 s · Returned · Worker · Edit

```text
{
  "filePath": "[assigned workspace]/deals.json",
  "newString": "{\"name\":\"Sailboat\",\"stage\":\"Won\",\"value\":50}",
  "oldString": "{\"name\":\"Sailboat\",\"stage\":\"New\",\"value\":50}"
}
```

### +31.1 s · Returned · Worker · Patch

```text
{
  "files": [
    "deals.json"
  ],
  "summary": "Changed Sailboat status from New to Won in deals.json"
}
```

### +31.5 s · Worker · Reply

```text
Done. Sailboat status updated from New to Won in deals.json. Patch submitted for review.
```

### +36.2 s · Returned · Director · Inbox

```text
{}
```

### +37.1 s · Returned · Director · Decide

```text
{
  "decision": "accept",
  "evidence": [
    "deal-update-evidence-1"
  ],
  "job_id": "deal-update"
}
```

### +38.2 s · Returned · Director · Integrate

```text
{
  "artifact_id": "deal-update-evidence-1",
  "job_id": "deal-update"
}
```

### +41.5 s · Returned · Director · Verify

```text
{
  "argv": [
    "node",
    "check-win.cjs"
  ],
  "request_id": "verify-deal-update"
}
```

### +43.0 s · Returned · Director · Complete

```text
{
  "checks": [
    {
      "evidence": [
        "deal-update-evidence-1"
      ],
      "job_id": "deal-update",
      "outcome": "passed"
    }
  ],
  "summary": "Sailboat status changed from New to Won in deals.json. All verification checks passed including node check-win.cjs validation.",
  "verification": "node check-win.cjs returned exit_code 0 with output confirming Sailboat is Won and all three deals are in order."
}
```

### +43.3 s · Director · Reply

```text
Done. Job completed successfully.
```

## Result

### Check · Combined revision

```diff
diff --git a/deals.json b/deals.json
index 03e62ea..a30c522 100644
--- a/deals.json
+++ b/deals.json
@@ -1 +1 @@
-[{"name":"Bicycle","stage":"Won","value":65},{"name":"Sailboat","stage":"New","value":50},{"name":"Train","stage":"Won","value":110}]
+[{"name":"Bicycle","stage":"Won","value":65},{"name":"Sailboat","stage":"Won","value":50},{"name":"Train","stage":"Won","value":110}]
```

### Check · Project check passed

```text
Sailboat is Won. All three deals in order. Won total $225. One data line.
```

Node exited with code 0 on the same integrated revision. The check failed on the starting data.

### Check · Independent comparison

The combined Git change contains only deals.json. Every byte matches the starting file except Sailboat’s stage. The starting project is clean and still points to its original revision.

### Check · Use the checked change in another copy

```text
Check before exit 1 Sailboat is New
Check after exit 0 Sailboat is Won. All three deals in order. Won total $225. One data line.
Used the exact reviewed revision from Home in a throwaway local clone. Only deals.json changed. Original clean and unchanged.
```

I used a clean throwaway copy of the starting repository. I advanced it to the checked revision with Git’s fast-forward-only option and reran the test there. This last step was a separate check outside the desktop app. No additional commit was created.
