# Codex `model/list` at the pinned version

`model-list-0.179.0.json` is what the pinned Codex app server (`codex-cli 0.179.0`,
`daemon/harness-pins.json`) answers to `model/list` from its bundled catalog, recorded from the pinned
binary (npm `@openai/codex@0.179.0-darwin-arm64`, integrity
`sha512-JOzMa/uSwC1HH4qnyNtWF9Mr5cwjF1ZEyC+JlahIja13aBw8K1rEKdSJhYSUddG2aprUwlaIPHAtjs8QSQjnMg==`) by
`record.py`: an empty `CODEX_HOME`, no login and no model turn. Rerun:
`python3 -I record.py <codex> <empty dir> <out.json>`.

The list comes from openai/codex at tag `rust-v0.179.0` (commit `def35dcf1e9d26e96d542cbe87d9db15d088cb6b`):

- the catalog: `codex-rs/models-manager/models.json`;
- order and default: `codex-rs/models-manager/src/manager.rs` `build_available_models` (sorted by
  `priority`) and `codex-rs/protocol/src/openai_models.rs` `mark_default_by_picker_visibility`
  (the first model with `visibility: "list"` is the default);
- fields: `openai_models.rs` `From<ModelInfo> for ModelPreset` and
  `codex-rs/app-server/src/models.rs` `supported_models` / `model_from_preset` (hidden models
  are left out of the default listing).

What changed from 0.177.4: nothing. The same recorder run on 0.177.4 and on 0.179.0 writes byte-identical
files. From 0.174.0 to 0.177.4, `gpt-6.3-astra` joined as the new default, with one more effort
(`persistent`) and audio input; `gpt-6.2-astra` became previous-generation.

A signed-in account's server catalog can differ (more models, other defaults); route picking
reads whatever the account's own `model/list` says (`daemon/src/auto_route.rs`). The daemon's
test `the_pinned_codex_catalog_becomes_the_refreshed_route_list` reads this file.
