# Canonical gate and native evidence consumer

Implemented against the actual `scripts/release-receipt.js` API at
`c4c31b227d4eb2ef2be47cfe065eeb3af173eac0`, exact reader SHA256
`b54130dee7d9b3f3050143443134095765b52dbdc83f41a978af7c5b7779f5a3`.
This interface pin is not adoption, a green run or a release qualification.
No producer, gate runner or new gate schema is copied here. The adapter exposes only the canonical
read/validation functions from an explicitly selected, hash-checked shared source checkout.

After implementation freeze and explicit verification authorization:

```
scripts/standalone qualify --full --root /absolute/standalone-BUILD \
  --shared-source-root /absolute/canonical-shared-checkout \
  --shared-gate-receipt /absolute/qualified-three-run-envelope.json \
  --vsix /absolute/exact-input.vsix \
  --native-source-root /absolute/reviewed-native-driver-checkout \
  --native-map /absolute/reviewed-native-driver-checkout/standalone/native-receipt-map.js \
  --host-receipt /absolute/host-proof.json [...] --output /absolute/new-report-folder
```

This command only consumes evidence. It cannot run tests, build, launch apps, generate a qualified
gate envelope or turn a failure into success. Validation finishes before report output is created.
A changed API file requires explicit interface review; completion flags cannot substitute for raw
canonical receipts. Native maps are parsed as literal JSON data, never executed from a report.

## Validation retained

- Canonical `validateQualification` validates the exact three consecutive complete green runs,
  unchanged source/config/toolchain/inventories, no retries/omissions, each wall time under600s,
  immutable raw stage/check/log/member references and successful checked zero-process cleanup.
- Every consumed shared runtime/test path is freshly fingerprinted from the explicit shared root.
  The supplied immutable VSIX must match the target native build's container SHA and the qualified
  gate's full normalized member payload. Recipe commit and qualified payload commit are reported
  separately; a supplied VSIX or12-character daemon stamp never asserts full-source equivalence.
- The current map has102 ordinary UI identities and10 normal-parallel browser cohorts. B01 notices
  and B02 review-width browser cells are new compared with the old eight-cohort map. Corresponding
  native UI/embedding/focus/window obligations remain mapped; no UI case becomes shared by default.
  Missing/extra/duplicate IDs, unknown hosts, absent checks, pending review and unresolved obligations
  fail closed. Other gate configurations need a reviewed exact inventory map.
- Every required native host needs a complete single-attempt typed proof. Actual runtime modules,
  explicit driver source, actual native executable/product identity and **all observed original bundled extension bytes/modes** are bound;
  extra/missing/tampered members are refused. Only the two declared native isolation additions are
  permitted. A matching package manifest alone cannot hide stale Agent JS/CSS/daemon code.
- Native raw process completion must be status0 with no signal/spawn error; result errors,
  cancelled captures and failed/missing/duplicate check names fail. Referenced result, process,
  logs and canonical checked-process cleanup records are rehashed, not trusted as bare flags.
- Consumer source and reader API fingerprint are recorded separately from the native driver/map
  source. Native-only mapping does not force another unchanged shared suite; actual shared consumed
  inputs must still match. Historical driver reuse needs explicit reviewed equivalence, not a
  blanket source or screenshot claim.
- Release publication revalidates these actual evidence inputs before signing any feed, in
  addition to all14 criteria, source/artifact/candidate identity and Apple trust checks. An explicitly
  incomplete/ineligible partial report cannot be promoted by changing only `complete`.

## Current eligibility and actual incompatibilities

No qualifying three-run envelope exists; the gate is unadopted. The checked-in native map remains
`pending` and preserves its unresolved host/physical/performance gaps. Qualification is therefore
ineligible. These are actual evidence dependencies, not missing consumer code.

Signing records the actual signed executable digest; native proofs must bind that exact artifact,
not silently reuse a different ad-hoc executable identity.

Historical native raw receipts are not automatically current typed host proofs: the earlier
partial three-member runtime binding is insufficient; old cleanup must supply the actual canonical
checked-process record, and a raw terminal process result is now required. Missing historical driver
files must be supplied through an explicit reviewed native source root rather than silently
substituting this checkout's current observer. Any reused proof must retain its original source,
artifact, failures and scope while demonstrating actual dependency equality.

Even successful evidence consumption returns `complete:false`, `eligibleForRelease:false` and
`fullParityVerified:false`. It validates shared/native fixture evidence; it cannot infer performance,
physical display/Mac restart, personal-account or real signing/notarization Verify clauses.

## Focused future checks (not executed)

Positive: canonical three-run envelope and exact current payload/source/native map/proofs.
Negatives: missing/tampered/skipped/failed/scoped/retried/cancelled/over-budget envelope; changed API,
shared runtime/test/config/toolchain/case inventory; changed target container/member/mode, extra or
missing installed JS/CSS/daemon; omitted B01/B02 or duplicate UI case; pending map/unresolved host;
missing driver source or unreviewed driver hash; failed native terminal/error after passing checks;
partial logs/capture, duplicate/missing check name, nonzero/failed process census; executable map
content; stale completed report/candidate source/hash. None of these checks has run on this branch.
