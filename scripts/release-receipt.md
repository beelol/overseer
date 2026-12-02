# Release receipt API (schema 1)

This module checks the runner's pinned source contracts and actual reporter evidence. It does not
introspect every arbitrary assertion or authenticate a malicious runner. The runner owns the complete
required inventory and upfront contracts; the standalone consumer uses this same validator.

```js
const receipt = require('./release-receipt');
const reservation = receipt.reserve({historyDir, sourceRoot, sourceCommit,
  inputs: {runtime: receipt.fingerprintFiles(sourceRoot, runtimePaths),
           test: receipt.fingerprintFiles(sourceRoot, testPaths)},
  config: {mode:'release-full', full:true, scoped:false, noUi:false,
           cancelled:false, retries:0, only:[], live:false, perf:false, ...actualWorkerSettings},
  startedMs: commandLaunchWallClockMs});
// Compile/discover exact Rust inventory; source/unit lanes may already run concurrently.
const run = receipt.start({...reservation, toolchain:{node,rustc,cargo,nextest,platform,arch},
                           inventory});
await run.recordArtifact(actualConsumedVsixPath);
run.recordStage({id, resultPath, coveragePath, checkPaths: [observedChecksJson]});
const final = run.finalize({finishedMs, exitCode, cleanupPath, cancelled:false});
// finalize always retains a failure; completeGreen=false is never a qualified run.
await receipt.qualify({historyDir, output: qualificationEnvelopePath});
await receipt.validateQualification(qualificationEnvelopePath, {expected});
```

`reserve` writes a pending numeric history entry at command launch. Failed/cancelled preparation
without a final run blocks new qualification; it cannot be skipped. `start` seals exact compiled
inventories once, checks reservation source/time/config/input identity and rechecks actual inputs.
Calling `start` without a reservation still reserves internally. `finalize` with omitted finishedMs
samples its real finish after source/copy/hash validation, immediately before writing run.json; an
explicit finishedMs remains available for deterministic synthetic tests.

`inventory` is `{stages:[IDs], contracts:{[ID]:contract}, cases:{rust:[],rustIgnored:[],
unit:[],ui:[],browser:[]}, partitions:{ordinary:[],exclusive:[]}}`. All lists are unique.
Rust partitions must be disjoint and exactly cover runnable Rust IDs; ignored IDs are separate.
Each contract supplies `sourcePaths` present in the consumed source manifest and either an actual
`marker:{stream:'stdout'|'stderr'|'combined',includes:'reporter text'}` or `exitOnly:true` for a
silent compiler/syntax stage. Exit-only stages cannot carry cases. Set `requireChecks:true` for
stages whose existing reporter emits checks JSON, so omitting that artifact cannot pass. Use existing reported units:
Rust package/binary/test, unit filename, UI scenario, and named migrated browser cohort/cell.

`resultPath` is the existing stage writer's result.json, beside stdout.log/stderr.log.
Status0, no signal/spawn error, complete capture, timestamps and actual byte counts are required.
`coveragePath` is `{schema:1,stageId,sourceCommit,cases:[{kind,id,status,attempts,partition?}]}`.
Passed runnable cases have attempts1; explicitly ignored Rust cases have status ignored/attempts0.
No case may be missing, extra, duplicated, retried or in the wrong Rust partition. Raw output must
match the upfront marker. Observed checks JSON accepts actual `{name,ok:true}` or `{name,passed:true}` formats;
conflicting false or nonboolean fields fail. It is retained/hashes checked, not invented assertion IDs.

`cleanupPath` contains `{schema:1,kind:'checked-process-census',ps:{status:0,selfObserved:true,
captureComplete:true},lsof:{status:0,selfObserved:true,captureComplete:true},ownedProcesses:[],
checkedAtMs}` from the runner's actual successful census after cleanup, inside the measured run.
The metadata is not a replacement for performing the census.

Stage raw files and the consumed VSIX are copied into private run evidence before temporaries can
be removed. The normalized artifact records EVERY member's bytes, mode, attributes and creator;
ZIP timestamps/order/compression may vary, member content/modes cannot. Source files are verified
at start and re-fingerprinted at finalization. There is no source-drift or output-truncation pass.

`qualify` selects the history's latest three sequential runs, requiring each complete green
with identical source/inputs/toolchain/config/inventory/artifact payload. The owner removed the
absolute ten-minute target; launch-through-cleanup timing is still recorded and validated. A
failed/cancelled/missing run cannot be skipped. A previously issued immutable envelope remains
usable for its exact inputs even after later experiments; its three referenced runs remain adjacent
and all evidence is rehashed/revalidated. Container ZIP digests are retained per run, never equated
when merely the payload matches. No `passed:true` shortcut exists.
