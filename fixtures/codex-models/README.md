# Codex `model/list` at the pinned version

`model-list-0.165.0-alpha.1.2.json` is what the pinned Codex app server (`0.165.0-alpha.1.2`,
`daemon/harness-pins.json`) answers to `model/list` for a ChatGPT sign-in when it uses its
bundled catalog, derived field by field from openai/codex at tag `rust-v0.165.0-alpha.1.2`
(commit `720fec862a608ae1e5878d1eecb04fb93192e93c`):

- the catalog: `codex-rs/models-manager/models.json`;
- order and default: `codex-rs/models-manager/src/manager.rs` `build_available_models` (sorted by
  `priority`) and `codex-rs/protocol/src/openai_models.rs` `mark_default_by_picker_visibility`
  (the first model with `visibility: "list"` is the default);
- fields: `openai_models.rs` `From<ModelInfo> for ModelPreset` and
  `codex-rs/app-server/src/models.rs` `supported_models` / `model_from_preset` (hidden models
  are left out of the default listing).

A signed-in account's server catalog can differ (more models, other defaults); route picking
reads whatever the account's own `model/list` says (`daemon/src/auto_route.rs`). The daemon's
test `the_pinned_codex_catalog_becomes_the_refreshed_route_list` reads this file.
