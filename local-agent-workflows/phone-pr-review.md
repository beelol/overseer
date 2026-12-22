# Open PR on the phone

**React Native test renderer · Synthetic store project**

The test rendered Overseer’s pull request screen, pressed Open and captured the request in a test connection. No GitHub submission was made. This records text, layout order and accessibility labels. It does not measure native appearance or screen reader behavior.

## Before Open

The screen has a header, a scrollable review and a separate footer. Rows show text in render order. Where the spoken label differs, the next line gives the exact accessibility label. Decorative icons are omitted.

```text
RNCSafeAreaView
  Button     Back
  Heading    Pull request
  Text       Sales summary
RCTScrollView
  Heading    PLAN
  Row        Branch   ·   overseer/sales
  Row        Base   ·   main
  Row        Remote   ·   example/store   ·   origin
    Spoken label     Remote, origin, example/store
  Row        Commits   ·   2
  Row        Sum completed orders
  Row        Test an empty cart
  Text       GitHub receives the full history, including author emails and files deleted later. This list shows commit subjects and final file changes.
  Heading    CHANGED FILES
  Row        total.ts
  Row        orders.ts → sales.ts
  Text       Title
  Field      Title = "Show the sales total"
  Text       The title is also the commit message for 1 file.
  Text       Description and evidence
  Multiline  Description and evidence = ""
  Text       Include only public evidence. Check for personal details, secrets and local links. A blank description stays blank.
RNCSafeAreaView
  Text       Pushes overseer/sales to origin and opens a pull request on example/store. Nothing is merged.
  Button     Open
    Spoken label     Open. Pushes overseer/sales to origin and opens a pull request on example/store. Nothing is merged.
```

## What Open sent

Both cases used a task with a separate private prompt. The test checked the complete outgoing request. Neither request included the original prompt. The blank description remained empty and the edited description matched the owner’s words exactly. The reviewed title became the commit message for the pending file.

These are the three content fields captured by the test connection. Internal workspace and review identifiers are omitted.

### Blank description

```json
{
  "title": "Show the sales total",
  "message": "Show the sales total",
  "body": ""
}
```

### Owner-written description

```json
{
  "title": "Show the sales total",
  "message": "Show the sales total",
  "body": "Checked completed orders and an empty cart. Both tests passed."
}
```

This check covers the phone request. Review the branch, files and full Git history separately because they can already contain private material.
