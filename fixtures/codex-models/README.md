# Codex `model/list` at the pinned version

`model-list-0.174.0.json` is what the pinned Codex app server (`codex-cli 0.174.0`,
`daemon/harness-pins.json`) answers to `model/list` from its bundled catalog, recorded from the pinned
binary (npm `@openai/codex@0.174.0-darwin-arm64`, integrity
`sha512-ie0JZzv1LN9jfbD8qNHYFSFNKdcaupfzHyxlXEyIpmyImAOq3Hf5Gj0FvQybgPIj7whAbypDM7Ym8ykf2AVANA==`) by
`record.py`: an empty `CODEX_HOME`, no login and no model turn. Rerun:
`python3 -I record.py <codex> <empty dir> <out.json>`.

The same recording made with the previous pin (0.165.0-alpha.1.2) gives exactly the JSON of the file
it replaces, which had been derived field by field from openai/codex's source for a ChatGPT sign-in
(one key order inside a `serviceTiers` entry differs). The list comes from openai/codex at tag
`rust-v0.174.0` (commit `2d42293d1d32079068f1e4ed8aa70fdbf146ec01`):

- the catalog: `codex-rs/models-manager/models.json`;
- order and default: `codex-rs/models-manager/src/manager.rs` `build_available_models` (sorted by
  `priority`) and `codex-rs/protocol/src/openai_models.rs` `mark_default_by_picker_visibility`
  (the first model with `visibility: "list"` is the default);
- fields: `openai_models.rs` `From<ModelInfo> for ModelPreset` and
  `codex-rs/app-server/src/models.rs` `supported_models` / `model_from_preset` (hidden models
  are left out of the default listing).

What changed from 0.165.0-alpha.1.2: `gpt-6.2-sol` (the new default) and `gpt-6.2-astra` join,
`gpt-6.1-terra` moves up to third, and the descriptions of the older models now call them
previous-generation or legacy.

A signed-in account's server catalog can differ (more models, other defaults); route picking
reads whatever the account's own `model/list` says (`daemon/src/auto_route.rs`). The daemon's
test `the_pinned_codex_catalog_becomes_the_refreshed_route_list` reads this file.
