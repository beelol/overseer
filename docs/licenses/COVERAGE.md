# Licence coverage

Written by `scripts/release/licenses` every time it runs, from the tools' own output. Each source's
expected count comes from its lockfile or from git, not from the tool that writes the notices, so a
package the notices leave out shows up as missing. Missing, without a licence text and not allowed must
all be 0.

This committed copy lists every shipped package. For the files it keeps the verdict only, so adding or
removing a file never makes it stale: each run writes its full report, with the counts and a row for
every file, to `target/licenses/COVERAGE.md`, and CI keeps that report as the `licence-coverage` artifact.

| Source | Expected | Covered | Missing | Without a licence text | Not allowed | Gate | Result |
| --- | ---: | ---: | ---: | ---: | ---: | --- | --- |
| Rust: desktop-open | 14 | 14 | 0 | 0 | 0 | cargo-deny ok | ok |
| Rust: overseer-listener | 47 | 47 | 0 | 0 | 0 | cargo-deny ok | ok |
| Rust: overseer-shared | 0 | 0 | 0 | 0 | 0 | cargo-deny ok | ok |
| Rust: overseer-tui | 78 | 78 | 0 | 0 | 0 | cargo-deny ok | ok |
| Rust: overseerd | 161 | 161 | 0 | 0 | 0 | cargo-deny ok | ok |
| npm: extension/branch-diff/tooling/review | 4 | 4 | 0 | 0 | 0 | licensee ok | ok |
| npm: phone | 735 | 735 | 0 | 0 | 0 | licensee ok | ok |
| npm: phone/core | 3 | 3 | 0 | 0 | 0 | licensee ok | ok |
| Files (REUSE) | every file | all | 0 | 0 | 0 | reuse lint ok | ok |

**PASS**: every package and file is in the notices with a licence text, and every licence is allowed.

Expected: Rust from `cargo tree` (normal and build dependencies for the targets in `about.toml`); npm from
`package-lock.json` (the entries an install without dev dependencies gets on darwin/arm64); files from
`git ls-files` (without the files the REUSE specification exempts). Not allowed: cargo-deny (`deny.toml`) and
licensee (each `.licensee.json`); a file's licence is the one its `REUSE.toml` annotation names, so there
it counts licences that are not valid or are deprecated SPDX ids.

<!-- licenses:rust -->
## Rust crates

| Ecosystem | Crate | Version | Licence (declared → taken) | Text | Upstream | Used by | Status |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Rust | adler2 | 2.0.1 | 0BSD OR MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-adler2-2.0.1) | [crates.io](https://crates.io/crates/adler2/2.0.1) | overseerd | ok |
| Rust | aead | 0.6.1 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-aead-0.6.1) | [crates.io](https://crates.io/crates/aead/0.6.1) | overseerd | ok |
| Rust | aes-gcm | 0.11.1 | Apache-2.0 OR MIT → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-aes-gcm-0.11.1) | [crates.io](https://crates.io/crates/aes-gcm/0.11.1) | overseerd | ok |
| Rust | aes | 0.9.4 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-aes-0.9.4) | [crates.io](https://crates.io/crates/aes/0.9.4) | overseerd | ok |
| Rust | agent-link-core | 0.1.0 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-agent-link-core-0.1.0) | [git](https://github.com/beelol/agent-engine) | overseerd | ok |
| Rust | aho-corasick | 1.1.5 | Unlicense OR MIT → MIT | [text](../../THIRD_PARTY_NOTICES.md#rust-aho-corasick-1.1.5) | [crates.io](https://crates.io/crates/aho-corasick/1.1.5) | overseerd | ok |
| Rust | allocator-api2 | 0.2.21 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-allocator-api2-0.2.21) | [crates.io](https://crates.io/crates/allocator-api2/0.2.21) | overseer-tui | ok |
| Rust | anyhow | 1.0.104 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-anyhow-1.0.104) | [crates.io](https://crates.io/crates/anyhow/1.0.104) | desktop-open, overseer-listener, overseer-tui, overseerd | ok |
| Rust | arrayvec | 0.7.8 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-arrayvec-0.7.8) | [crates.io](https://crates.io/crates/arrayvec/0.7.8) | overseerd | ok |
| Rust | base64 | 0.22.1 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-base64-0.22.1) | [crates.io](https://crates.io/crates/base64/0.22.1) | overseer-listener, overseerd | ok |
| Rust | bindgen | 0.72.1 | BSD-3-Clause → BSD-3-Clause | [text](../../THIRD_PARTY_NOTICES.md#rust-bindgen-0.72.1) | [crates.io](https://crates.io/crates/bindgen/0.72.1) | overseer-listener | ok |
| Rust | bitflags | 2.13.2 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-bitflags-2.13.2) | [crates.io](https://crates.io/crates/bitflags/2.13.2) | overseer-listener, overseer-tui, overseerd | ok |
| Rust | blake2 | 0.11.0 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-blake2-0.11.0) | [crates.io](https://crates.io/crates/blake2/0.11.0) | overseerd | ok |
| Rust | blake3 | 1.8.7 | CC0-1.0 OR Apache-2.0 OR Apache-2.0 WITH LLVM-exception → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-blake3-1.8.7) | [crates.io](https://crates.io/crates/blake3/1.8.7) | overseerd | ok |
| Rust | block-buffer | 0.10.4 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-block-buffer-0.10.4) | [crates.io](https://crates.io/crates/block-buffer/0.10.4) | overseerd | ok |
| Rust | block-buffer | 0.12.1 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-block-buffer-0.12.1) | [crates.io](https://crates.io/crates/block-buffer/0.12.1) | overseerd | ok |
| Rust | bytes | 1.12.1 | MIT → MIT | [text](../../THIRD_PARTY_NOTICES.md#rust-bytes-1.12.1) | [crates.io](https://crates.io/crates/bytes/1.12.1) | overseerd | ok |
| Rust | castaway | 0.2.4 | MIT → MIT | [text](../../THIRD_PARTY_NOTICES.md#rust-castaway-0.2.4) | [crates.io](https://crates.io/crates/castaway/0.2.4) | overseer-tui | ok |
| Rust | cc | 1.4.7 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-cc-1.4.7) | [crates.io](https://crates.io/crates/cc/1.4.7) | overseer-listener, overseerd | ok |
| Rust | cexpr | 0.6.0 | Apache-2.0 OR MIT → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-cexpr-0.6.0) | [crates.io](https://crates.io/crates/cexpr/0.6.0) | overseer-listener | ok |
| Rust | cfg-if | 1.0.5 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-cfg-if-1.0.5) | [crates.io](https://crates.io/crates/cfg-if/1.0.5) | overseer-listener, overseer-tui, overseerd | ok |
| Rust | chacha20 | 0.10.2 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-chacha20-0.10.2) | [crates.io](https://crates.io/crates/chacha20/0.10.2) | overseerd | ok |
| Rust | chacha20poly1305 | 0.11.0 | Apache-2.0 OR MIT → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-chacha20poly1305-0.11.0) | [crates.io](https://crates.io/crates/chacha20poly1305/0.11.0) | overseerd | ok |
| Rust | cipher | 0.5.2 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-cipher-0.5.2) | [crates.io](https://crates.io/crates/cipher/0.5.2) | overseerd | ok |
| Rust | clang-sys | 1.9.1 | Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-clang-sys-1.9.1) | [crates.io](https://crates.io/crates/clang-sys/1.9.1) | overseer-listener | ok |
| Rust | cmake | 0.1.58 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-cmake-0.1.58) | [crates.io](https://crates.io/crates/cmake/0.1.58) | overseer-listener | ok |
| Rust | cmov | 0.5.4 | Apache-2.0 OR MIT → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-cmov-0.5.4) | [crates.io](https://crates.io/crates/cmov/0.5.4) | overseerd | ok |
| Rust | compact_str | 0.9.1 | MIT → MIT | [text](../../THIRD_PARTY_NOTICES.md#rust-compact_str-0.9.1) | [crates.io](https://crates.io/crates/compact_str/0.9.1) | overseer-tui | ok |
| Rust | const-oid | 0.10.2 | Apache-2.0 OR MIT → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-const-oid-0.10.2) | [crates.io](https://crates.io/crates/const-oid/0.10.2) | overseerd | ok |
| Rust | constant_time_eq | 0.4.2 | CC0-1.0 OR MIT-0 OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-constant_time_eq-0.4.2) | [crates.io](https://crates.io/crates/constant_time_eq/0.4.2) | overseerd | ok |
| Rust | convert_case | 0.10.0 | MIT → MIT | [text](../../THIRD_PARTY_NOTICES.md#rust-convert_case-0.10.0) | [crates.io](https://crates.io/crates/convert_case/0.10.0) | overseer-tui | ok |
| Rust | cpubits | 0.1.1 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-cpubits-0.1.1) | [crates.io](https://crates.io/crates/cpubits/0.1.1) | overseerd | ok |
| Rust | cpufeatures | 0.2.17 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-cpufeatures-0.2.17) | [crates.io](https://crates.io/crates/cpufeatures/0.2.17) | overseerd | ok |
| Rust | cpufeatures | 0.3.1 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-cpufeatures-0.3.1) | [crates.io](https://crates.io/crates/cpufeatures/0.3.1) | overseerd | ok |
| Rust | crc32fast | 1.5.2 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-crc32fast-1.5.2) | [crates.io](https://crates.io/crates/crc32fast/1.5.2) | overseerd | ok |
| Rust | critical-section | 1.2.0 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-critical-section-1.2.0) | [crates.io](https://crates.io/crates/critical-section/1.2.0) | overseer-tui | ok |
| Rust | crossterm | 0.29.0 | MIT → MIT | [text](../../THIRD_PARTY_NOTICES.md#rust-crossterm-0.29.0) | [crates.io](https://crates.io/crates/crossterm/0.29.0) | overseer-tui | ok |
| Rust | crypto-common | 0.1.7 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-crypto-common-0.1.7) | [crates.io](https://crates.io/crates/crypto-common/0.1.7) | overseerd | ok |
| Rust | crypto-common | 0.2.2 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-crypto-common-0.2.2) | [crates.io](https://crates.io/crates/crypto-common/0.2.2) | overseerd | ok |
| Rust | ctr | 0.10.1 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-ctr-0.10.1) | [crates.io](https://crates.io/crates/ctr/0.10.1) | overseerd | ok |
| Rust | ctutils | 0.4.8 | Apache-2.0 OR MIT → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-ctutils-0.4.8) | [crates.io](https://crates.io/crates/ctutils/0.4.8) | overseerd | ok |
| Rust | curve25519-dalek-derive | 0.1.1 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-curve25519-dalek-derive-0.1.1) | [crates.io](https://crates.io/crates/curve25519-dalek-derive/0.1.1) | overseerd | ok |
| Rust | curve25519-dalek | 5.1.0 | BSD-3-Clause → BSD-3-Clause | [text](../../THIRD_PARTY_NOTICES.md#rust-curve25519-dalek-5.1.0) | [crates.io](https://crates.io/crates/curve25519-dalek/5.1.0) | overseerd | ok |
| Rust | darling | 0.24.1 | MIT → MIT | [text](../../THIRD_PARTY_NOTICES.md#rust-darling-0.24.1) | [crates.io](https://crates.io/crates/darling/0.24.1) | overseer-tui | ok |
| Rust | darling_core | 0.24.1 | MIT → MIT | [text](../../THIRD_PARTY_NOTICES.md#rust-darling_core-0.24.1) | [crates.io](https://crates.io/crates/darling_core/0.24.1) | overseer-tui | ok |
| Rust | darling_macro | 0.24.1 | MIT → MIT | [text](../../THIRD_PARTY_NOTICES.md#rust-darling_macro-0.24.1) | [crates.io](https://crates.io/crates/darling_macro/0.24.1) | overseer-tui | ok |
| Rust | data-encoding | 2.11.1 | MIT → MIT | [text](../../THIRD_PARTY_NOTICES.md#rust-data-encoding-2.11.1) | [crates.io](https://crates.io/crates/data-encoding/2.11.1) | overseerd | ok |
| Rust | deranged | 0.5.8 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-deranged-0.5.8) | [crates.io](https://crates.io/crates/deranged/0.5.8) | overseer-tui | ok |
| Rust | derive_more-impl | 2.1.1 | MIT → MIT | [text](../../THIRD_PARTY_NOTICES.md#rust-derive_more-impl-2.1.1) | [crates.io](https://crates.io/crates/derive_more-impl/2.1.1) | overseer-tui | ok |
| Rust | derive_more | 2.1.1 | MIT → MIT | [text](../../THIRD_PARTY_NOTICES.md#rust-derive_more-2.1.1) | [crates.io](https://crates.io/crates/derive_more/2.1.1) | overseer-tui | ok |
| Rust | digest | 0.10.7 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-digest-0.10.7) | [crates.io](https://crates.io/crates/digest/0.10.7) | overseerd | ok |
| Rust | digest | 0.11.3 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-digest-0.11.3) | [crates.io](https://crates.io/crates/digest/0.11.3) | overseerd | ok |
| Rust | displaydoc | 0.2.7 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-displaydoc-0.2.7) | [crates.io](https://crates.io/crates/displaydoc/0.2.7) | overseerd | ok |
| Rust | document-features | 0.2.12 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-document-features-0.2.12) | [crates.io](https://crates.io/crates/document-features/0.2.12) | overseer-tui | ok |
| Rust | either | 1.18.0 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-either-1.18.0) | [crates.io](https://crates.io/crates/either/1.18.0) | overseer-listener, overseer-tui | ok |
| Rust | equivalent | 1.0.2 | Apache-2.0 OR MIT → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-equivalent-1.0.2) | [crates.io](https://crates.io/crates/equivalent/1.0.2) | overseer-tui, overseerd | ok |
| Rust | errno | 0.3.14 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-errno-0.3.14) | [crates.io](https://crates.io/crates/errno/0.3.14) | overseer-listener, overseer-tui, overseerd | ok |
| Rust | fallible-iterator | 0.3.0 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-fallible-iterator-0.3.0) | [crates.io](https://crates.io/crates/fallible-iterator/0.3.0) | overseerd | ok |
| Rust | fallible-streaming-iterator | 0.1.9 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-fallible-streaming-iterator-0.1.9) | [crates.io](https://crates.io/crates/fallible-streaming-iterator/0.1.9) | overseerd | ok |
| Rust | fastrand | 2.5.0 | Apache-2.0 OR MIT → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-fastrand-2.5.0) | [crates.io](https://crates.io/crates/fastrand/2.5.0) | overseer-listener, overseerd | ok |
| Rust | filetime | 0.2.29 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-filetime-0.2.29) | [crates.io](https://crates.io/crates/filetime/0.2.29) | overseerd | ok |
| Rust | find-msvc-tools | 0.1.13 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-find-msvc-tools-0.1.13) | [crates.io](https://crates.io/crates/find-msvc-tools/0.1.13) | overseer-listener, overseerd | ok |
| Rust | flate2 | 1.1.10 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-flate2-1.1.10) | [crates.io](https://crates.io/crates/flate2/1.1.10) | overseerd | ok |
| Rust | foldhash | 0.2.0 | Zlib → Zlib | [text](../../THIRD_PARTY_NOTICES.md#rust-foldhash-0.2.0) | [crates.io](https://crates.io/crates/foldhash/0.2.0) | overseer-tui, overseerd | ok |
| Rust | form_urlencoded | 1.2.3 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-form_urlencoded-1.2.3) | [crates.io](https://crates.io/crates/form_urlencoded/1.2.3) | overseerd | ok |
| Rust | fs_extra | 1.3.0 | MIT → MIT | [text](../../THIRD_PARTY_NOTICES.md#rust-fs_extra-1.3.0) | [crates.io](https://crates.io/crates/fs_extra/1.3.0) | overseer-listener | ok |
| Rust | futures-core | 0.3.34 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-futures-core-0.3.34) | [crates.io](https://crates.io/crates/futures-core/0.3.34) | overseerd | ok |
| Rust | futures-sink | 0.3.34 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-futures-sink-0.3.34) | [crates.io](https://crates.io/crates/futures-sink/0.3.34) | overseerd | ok |
| Rust | futures-task | 0.3.34 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-futures-task-0.3.34) | [crates.io](https://crates.io/crates/futures-task/0.3.34) | overseerd | ok |
| Rust | futures-util | 0.3.34 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-futures-util-0.3.34) | [crates.io](https://crates.io/crates/futures-util/0.3.34) | overseerd | ok |
| Rust | generic-array | 0.14.7 | MIT → MIT | [text](../../THIRD_PARTY_NOTICES.md#rust-generic-array-0.14.7) | [crates.io](https://crates.io/crates/generic-array/0.14.7) | overseerd | ok |
| Rust | gethostname | 1.1.0 | Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-gethostname-1.1.0) | [crates.io](https://crates.io/crates/gethostname/1.1.0) | overseerd | ok |
| Rust | getrandom | 0.2.17 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-getrandom-0.2.17) | [crates.io](https://crates.io/crates/getrandom/0.2.17) | overseerd | ok |
| Rust | getrandom | 0.3.4 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-getrandom-0.3.4) | [crates.io](https://crates.io/crates/getrandom/0.3.4) | overseerd | ok |
| Rust | getrandom | 0.4.3 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-getrandom-0.4.3) | [crates.io](https://crates.io/crates/getrandom/0.4.3) | overseer-listener, overseerd | ok |
| Rust | ghash | 0.6.0 | Apache-2.0 OR MIT → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-ghash-0.6.0) | [crates.io](https://crates.io/crates/ghash/0.6.0) | overseerd | ok |
| Rust | glob | 0.3.4 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-glob-0.3.4) | [crates.io](https://crates.io/crates/glob/0.3.4) | overseer-listener | ok |
| Rust | hashbrown | 0.16.1 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-hashbrown-0.16.1) | [crates.io](https://crates.io/crates/hashbrown/0.16.1) | overseer-tui | ok |
| Rust | hashbrown | 0.17.1 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-hashbrown-0.17.1) | [crates.io](https://crates.io/crates/hashbrown/0.17.1) | overseer-tui, overseerd | ok |
| Rust | hashlink | 0.12.2 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-hashlink-0.12.2) | [crates.io](https://crates.io/crates/hashlink/0.12.2) | overseerd | ok |
| Rust | heck | 0.5.0 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-heck-0.5.0) | [crates.io](https://crates.io/crates/heck/0.5.0) | overseer-tui | ok |
| Rust | hex | 0.4.3 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-hex-0.4.3) | [crates.io](https://crates.io/crates/hex/0.4.3) | overseerd | ok |
| Rust | http | 1.5.0 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-http-1.5.0) | [crates.io](https://crates.io/crates/http/1.5.0) | overseerd | ok |
| Rust | httparse | 1.10.1 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-httparse-1.10.1) | [crates.io](https://crates.io/crates/httparse/1.10.1) | overseerd | ok |
| Rust | hybrid-array | 0.4.15 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-hybrid-array-0.4.15) | [crates.io](https://crates.io/crates/hybrid-array/0.4.15) | overseerd | ok |
| Rust | icu_collections | 2.3.0 | Unicode-3.0 → Unicode-3.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-icu_collections-2.3.0) | [crates.io](https://crates.io/crates/icu_collections/2.3.0) | overseerd | ok |
| Rust | icu_locale_core | 2.3.0 | Unicode-3.0 → Unicode-3.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-icu_locale_core-2.3.0) | [crates.io](https://crates.io/crates/icu_locale_core/2.3.0) | overseerd | ok |
| Rust | icu_normalizer | 2.3.0 | Unicode-3.0 → Unicode-3.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-icu_normalizer-2.3.0) | [crates.io](https://crates.io/crates/icu_normalizer/2.3.0) | overseerd | ok |
| Rust | icu_normalizer_data | 2.3.0 | Unicode-3.0 → Unicode-3.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-icu_normalizer_data-2.3.0) | [crates.io](https://crates.io/crates/icu_normalizer_data/2.3.0) | overseerd | ok |
| Rust | icu_properties | 2.3.0 | Unicode-3.0 → Unicode-3.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-icu_properties-2.3.0) | [crates.io](https://crates.io/crates/icu_properties/2.3.0) | overseerd | ok |
| Rust | icu_properties_data | 2.3.0 | Unicode-3.0 → Unicode-3.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-icu_properties_data-2.3.0) | [crates.io](https://crates.io/crates/icu_properties_data/2.3.0) | overseerd | ok |
| Rust | icu_provider | 2.3.1 | Unicode-3.0 → Unicode-3.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-icu_provider-2.3.1) | [crates.io](https://crates.io/crates/icu_provider/2.3.1) | overseerd | ok |
| Rust | ident_case | 1.0.1 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-ident_case-1.0.1) | [crates.io](https://crates.io/crates/ident_case/1.0.1) | overseer-tui | ok |
| Rust | idna | 1.1.0 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-idna-1.1.0) | [crates.io](https://crates.io/crates/idna/1.1.0) | overseerd | ok |
| Rust | idna_adapter | 1.2.2 | Apache-2.0 OR MIT → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-idna_adapter-1.2.2) | [crates.io](https://crates.io/crates/idna_adapter/1.2.2) | overseerd | ok |
| Rust | if-addrs | 0.15.0 | MIT OR BSD-3-Clause → MIT | [text](../../THIRD_PARTY_NOTICES.md#rust-if-addrs-0.15.0) | [crates.io](https://crates.io/crates/if-addrs/0.15.0) | overseerd | ok |
| Rust | indexmap | 2.14.2 | Apache-2.0 OR MIT → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-indexmap-2.14.2) | [crates.io](https://crates.io/crates/indexmap/2.14.2) | overseerd | ok |
| Rust | indoc | 2.0.7 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-indoc-2.0.7) | [crates.io](https://crates.io/crates/indoc/2.0.7) | overseer-tui | ok |
| Rust | inout | 0.2.6 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-inout-0.2.6) | [crates.io](https://crates.io/crates/inout/0.2.6) | overseerd | ok |
| Rust | instability | 0.3.14 | MIT → MIT | [text](../../THIRD_PARTY_NOTICES.md#rust-instability-0.3.14) | [crates.io](https://crates.io/crates/instability/0.3.14) | overseer-tui | ok |
| Rust | itertools | 0.13.0 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-itertools-0.13.0) | [crates.io](https://crates.io/crates/itertools/0.13.0) | overseer-listener | ok |
| Rust | itertools | 0.14.0 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-itertools-0.14.0) | [crates.io](https://crates.io/crates/itertools/0.14.0) | overseer-tui | ok |
| Rust | itoa | 1.0.18 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-itoa-1.0.18) | [crates.io](https://crates.io/crates/itoa/1.0.18) | desktop-open, overseer-listener, overseer-tui, overseerd | ok |
| Rust | kasuari | 0.4.12 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-kasuari-0.4.12) | [crates.io](https://crates.io/crates/kasuari/0.4.12) | overseer-tui | ok |
| Rust | libc | 0.2.189 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-libc-0.2.189) | [crates.io](https://crates.io/crates/libc/0.2.189) | overseer-listener, overseer-tui, overseerd | ok |
| Rust | libloading | 0.8.9 | ISC → ISC | [text](../../THIRD_PARTY_NOTICES.md#rust-libloading-0.8.9) | [crates.io](https://crates.io/crates/libloading/0.8.9) | overseer-listener | ok |
| Rust | libsqlite3-sys | 0.40.0 | MIT → MIT | [text](../../THIRD_PARTY_NOTICES.md#rust-libsqlite3-sys-0.40.0) | [crates.io](https://crates.io/crates/libsqlite3-sys/0.40.0) | overseerd | ok |
| Rust | line-clipping | 0.3.8 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-line-clipping-0.3.8) | [crates.io](https://crates.io/crates/line-clipping/0.3.8) | overseer-tui | ok |
| Rust | litemap | 0.8.3 | Unicode-3.0 → Unicode-3.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-litemap-0.8.3) | [crates.io](https://crates.io/crates/litemap/0.8.3) | overseerd | ok |
| Rust | litrs | 1.0.0 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-litrs-1.0.0) | [crates.io](https://crates.io/crates/litrs/1.0.0) | overseer-tui | ok |
| Rust | lock_api | 0.4.14 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-lock_api-0.4.14) | [crates.io](https://crates.io/crates/lock_api/0.4.14) | overseer-tui | ok |
| Rust | log | 0.4.34 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-log-0.4.34) | [crates.io](https://crates.io/crates/log/0.4.34) | overseer-listener, overseer-tui, overseerd | ok |
| Rust | lru | 0.18.5 | MIT → MIT | [text](../../THIRD_PARTY_NOTICES.md#rust-lru-0.18.5) | [crates.io](https://crates.io/crates/lru/0.18.5) | overseer-tui | ok |
| Rust | memchr | 2.8.3 | Unlicense OR MIT → MIT | [text](../../THIRD_PARTY_NOTICES.md#rust-memchr-2.8.3) | [crates.io](https://crates.io/crates/memchr/2.8.3) | desktop-open, overseer-listener, overseer-tui, overseerd | ok |
| Rust | minimal-lexical | 0.2.1 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-minimal-lexical-0.2.1) | [crates.io](https://crates.io/crates/minimal-lexical/0.2.1) | overseer-listener | ok |
| Rust | miniz_oxide | 0.9.1 | MIT OR Zlib OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-miniz_oxide-0.9.1) | [crates.io](https://crates.io/crates/miniz_oxide/0.9.1) | overseerd | ok |
| Rust | mio | 1.2.3 | MIT → MIT | [text](../../THIRD_PARTY_NOTICES.md#rust-mio-1.2.3) | [crates.io](https://crates.io/crates/mio/1.2.3) | overseer-tui, overseerd | ok |
| Rust | nom | 7.1.3 | MIT → MIT | [text](../../THIRD_PARTY_NOTICES.md#rust-nom-7.1.3) | [crates.io](https://crates.io/crates/nom/7.1.3) | overseer-listener | ok |
| Rust | num-conv | 0.2.2 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-num-conv-0.2.2) | [crates.io](https://crates.io/crates/num-conv/0.2.2) | overseer-tui | ok |
| Rust | num_threads | 0.1.7 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-num_threads-0.1.7) | [crates.io](https://crates.io/crates/num_threads/0.1.7) | overseer-tui | ok |
| Rust | once_cell | 1.21.4 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-once_cell-1.21.4) | [crates.io](https://crates.io/crates/once_cell/1.21.4) | overseer-listener, overseerd | ok |
| Rust | parking_lot | 0.12.5 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-parking_lot-0.12.5) | [crates.io](https://crates.io/crates/parking_lot/0.12.5) | overseer-tui | ok |
| Rust | parking_lot_core | 0.9.12 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-parking_lot_core-0.9.12) | [crates.io](https://crates.io/crates/parking_lot_core/0.9.12) | overseer-tui | ok |
| Rust | percent-encoding | 2.3.2 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-percent-encoding-2.3.2) | [crates.io](https://crates.io/crates/percent-encoding/2.3.2) | overseerd | ok |
| Rust | pin-project-lite | 0.2.19 | Apache-2.0 OR MIT → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-pin-project-lite-0.2.19) | [crates.io](https://crates.io/crates/pin-project-lite/0.2.19) | desktop-open, overseerd | ok |
| Rust | pkg-config | 0.3.34 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-pkg-config-0.3.34) | [crates.io](https://crates.io/crates/pkg-config/0.3.34) | overseerd | ok |
| Rust | poly1305 | 0.9.1 | Apache-2.0 OR MIT → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-poly1305-0.9.1) | [crates.io](https://crates.io/crates/poly1305/0.9.1) | overseerd | ok |
| Rust | polyval | 0.7.3 | Apache-2.0 OR MIT → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-polyval-0.7.3) | [crates.io](https://crates.io/crates/polyval/0.7.3) | overseerd | ok |
| Rust | potential_utf | 0.1.6 | Unicode-3.0 → Unicode-3.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-potential_utf-0.1.6) | [crates.io](https://crates.io/crates/potential_utf/0.1.6) | overseerd | ok |
| Rust | powerfmt | 0.2.0 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-powerfmt-0.2.0) | [crates.io](https://crates.io/crates/powerfmt/0.2.0) | overseer-tui | ok |
| Rust | prettyplease | 0.2.37 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-prettyplease-0.2.37) | [crates.io](https://crates.io/crates/prettyplease/0.2.37) | overseer-listener | ok |
| Rust | proc-macro2 | 1.0.107 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-proc-macro2-1.0.107) | [crates.io](https://crates.io/crates/proc-macro2/1.0.107) | desktop-open, overseer-listener, overseer-tui, overseerd | ok |
| Rust | quote | 1.0.47 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-quote-1.0.47) | [crates.io](https://crates.io/crates/quote/1.0.47) | desktop-open, overseer-listener, overseer-tui, overseerd | ok |
| Rust | rand | 0.10.3 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-rand-0.10.3) | [crates.io](https://crates.io/crates/rand/0.10.3) | overseerd | ok |
| Rust | rand_core | 0.10.1 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-rand_core-0.10.1) | [crates.io](https://crates.io/crates/rand_core/0.10.1) | overseerd | ok |
| Rust | ratatui-core | 0.1.2 | MIT → MIT | [text](../../THIRD_PARTY_NOTICES.md#rust-ratatui-core-0.1.2) | [crates.io](https://crates.io/crates/ratatui-core/0.1.2) | overseer-tui | ok |
| Rust | ratatui-crossterm | 0.1.2 | MIT → MIT | [text](../../THIRD_PARTY_NOTICES.md#rust-ratatui-crossterm-0.1.2) | [crates.io](https://crates.io/crates/ratatui-crossterm/0.1.2) | overseer-tui | ok |
| Rust | ratatui-macros | 0.7.2 | MIT → MIT | [text](../../THIRD_PARTY_NOTICES.md#rust-ratatui-macros-0.7.2) | [crates.io](https://crates.io/crates/ratatui-macros/0.7.2) | overseer-tui | ok |
| Rust | ratatui-widgets | 0.3.2 | MIT → MIT | [text](../../THIRD_PARTY_NOTICES.md#rust-ratatui-widgets-0.3.2) | [crates.io](https://crates.io/crates/ratatui-widgets/0.3.2) | overseer-tui | ok |
| Rust | ratatui | 0.30.2 | MIT → MIT | [text](../../THIRD_PARTY_NOTICES.md#rust-ratatui-0.30.2) | [crates.io](https://crates.io/crates/ratatui/0.30.2) | overseer-tui | ok |
| Rust | regex-automata | 0.4.18 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-regex-automata-0.4.18) | [crates.io](https://crates.io/crates/regex-automata/0.4.18) | overseer-listener, overseerd | ok |
| Rust | regex-syntax | 0.8.11 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-regex-syntax-0.8.11) | [crates.io](https://crates.io/crates/regex-syntax/0.8.11) | overseer-listener, overseerd | ok |
| Rust | regex | 1.13.1 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-regex-1.13.1) | [crates.io](https://crates.io/crates/regex/1.13.1) | overseer-listener, overseerd | ok |
| Rust | ring | 0.17.14 | Apache-2.0 AND ISC → Apache-2.0 AND ISC | [text](../../THIRD_PARTY_NOTICES.md#rust-ring-0.17.14) [+](../../THIRD_PARTY_NOTICES.md#rust-text-14) [+](../../THIRD_PARTY_NOTICES.md#rust-text-28) [+](../../THIRD_PARTY_NOTICES.md#rust-text-29) [+](../../THIRD_PARTY_NOTICES.md#rust-text-31) [+](../../THIRD_PARTY_NOTICES.md#rust-text-32) [+](../../THIRD_PARTY_NOTICES.md#rust-text-33) [+](../../THIRD_PARTY_NOTICES.md#rust-text-34) [+](../../THIRD_PARTY_NOTICES.md#rust-text-35) [+](../../THIRD_PARTY_NOTICES.md#rust-text-36) [+](../../THIRD_PARTY_NOTICES.md#rust-text-37) [+](../../THIRD_PARTY_NOTICES.md#rust-text-38) [+](../../THIRD_PARTY_NOTICES.md#rust-text-39) [+](../../THIRD_PARTY_NOTICES.md#rust-text-40) [+](../../THIRD_PARTY_NOTICES.md#rust-text-41) [+](../../THIRD_PARTY_NOTICES.md#rust-text-42) [+](../../THIRD_PARTY_NOTICES.md#rust-text-43) [+](../../THIRD_PARTY_NOTICES.md#rust-text-44) [+](../../THIRD_PARTY_NOTICES.md#rust-text-45) [+](../../THIRD_PARTY_NOTICES.md#rust-text-46) [+](../../THIRD_PARTY_NOTICES.md#rust-text-47) [+](../../THIRD_PARTY_NOTICES.md#rust-text-48) [+](../../THIRD_PARTY_NOTICES.md#rust-text-49) | [crates.io](https://crates.io/crates/ring/0.17.14) | overseerd | ok |
| Rust | rusqlite | 0.43.0 | MIT → MIT | [text](../../THIRD_PARTY_NOTICES.md#rust-rusqlite-0.43.0) | [crates.io](https://crates.io/crates/rusqlite/0.43.0) | overseerd | ok |
| Rust | rustc-hash | 2.1.3 | Apache-2.0 OR MIT → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-rustc-hash-2.1.3) | [crates.io](https://crates.io/crates/rustc-hash/2.1.3) | overseer-listener | ok |
| Rust | rustc_version | 0.4.1 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-rustc_version-0.4.1) | [crates.io](https://crates.io/crates/rustc_version/0.4.1) | overseer-tui, overseerd | ok |
| Rust | rustix | 1.1.6 | Apache-2.0 WITH LLVM-exception OR Apache-2.0 OR MIT → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-rustix-1.1.6) [+](../../THIRD_PARTY_NOTICES.md#rust-text-14) | [crates.io](https://crates.io/crates/rustix/1.1.6) | overseer-listener, overseer-tui, overseerd | ok |
| Rust | rustls-pki-types | 1.15.1 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-rustls-pki-types-1.15.1) | [crates.io](https://crates.io/crates/rustls-pki-types/1.15.1) | overseerd | ok |
| Rust | rustls-webpki | 0.103.17 | ISC → ISC | [text](../../THIRD_PARTY_NOTICES.md#rust-rustls-webpki-0.103.17) | [crates.io](https://crates.io/crates/rustls-webpki/0.103.17) | overseerd | ok |
| Rust | rustls | 0.23.46 | Apache-2.0 OR ISC OR MIT → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-rustls-0.23.46) | [crates.io](https://crates.io/crates/rustls/0.23.46) | overseerd | ok |
| Rust | rustversion | 1.0.23 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-rustversion-1.0.23) | [crates.io](https://crates.io/crates/rustversion/1.0.23) | overseer-tui | ok |
| Rust | ryu | 1.0.23 | Apache-2.0 OR BSL-1.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-ryu-1.0.23) | [crates.io](https://crates.io/crates/ryu/1.0.23) | overseer-tui | ok |
| Rust | scopeguard | 1.2.0 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-scopeguard-1.2.0) | [crates.io](https://crates.io/crates/scopeguard/1.2.0) | overseer-tui | ok |
| Rust | semver | 1.0.28 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-semver-1.0.28) | [crates.io](https://crates.io/crates/semver/1.0.28) | overseer-listener, overseer-tui, overseerd | ok |
| Rust | serde | 1.0.230 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-serde-1.0.230) | [crates.io](https://crates.io/crates/serde/1.0.230) | desktop-open, overseer-listener, overseer-tui, overseerd | ok |
| Rust | serde_core | 1.0.230 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-serde_core-1.0.230) | [crates.io](https://crates.io/crates/serde_core/1.0.230) | desktop-open, overseer-listener, overseer-tui, overseerd | ok |
| Rust | serde_derive | 1.0.230 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-serde_derive-1.0.230) | [crates.io](https://crates.io/crates/serde_derive/1.0.230) | desktop-open, overseer-listener, overseer-tui, overseerd | ok |
| Rust | serde_json | 1.0.157 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-serde_json-1.0.157) | [crates.io](https://crates.io/crates/serde_json/1.0.157) | desktop-open, overseer-listener, overseer-tui, overseerd | ok |
| Rust | serde_spanned | 0.6.9 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-serde_spanned-0.6.9) | [crates.io](https://crates.io/crates/serde_spanned/0.6.9) | overseerd | ok |
| Rust | sha1 | 0.11.0 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-sha1-0.11.0) | [crates.io](https://crates.io/crates/sha1/0.11.0) | overseerd | ok |
| Rust | sha2 | 0.10.9 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-sha2-0.10.9) | [crates.io](https://crates.io/crates/sha2/0.10.9) | overseerd | ok |
| Rust | sha2 | 0.11.3 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-sha2-0.11.3) | [crates.io](https://crates.io/crates/sha2/0.11.3) | overseerd | ok |
| Rust | shlex | 1.3.0 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-shlex-1.3.0) | [crates.io](https://crates.io/crates/shlex/1.3.0) | overseer-listener | ok |
| Rust | shlex | 2.0.1 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-shlex-2.0.1) | [crates.io](https://crates.io/crates/shlex/2.0.1) | overseer-listener, overseerd | ok |
| Rust | signal-hook-mio | 0.2.5 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-signal-hook-mio-0.2.5) | [crates.io](https://crates.io/crates/signal-hook-mio/0.2.5) | overseer-tui | ok |
| Rust | signal-hook-registry | 1.4.8 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-signal-hook-registry-1.4.8) | [crates.io](https://crates.io/crates/signal-hook-registry/1.4.8) | overseer-tui, overseerd | ok |
| Rust | signal-hook | 0.3.18 | Apache-2.0 OR MIT → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-signal-hook-0.3.18) | [crates.io](https://crates.io/crates/signal-hook/0.3.18) | overseer-tui | ok |
| Rust | simd-adler32 | 0.3.10 | MIT → MIT | [text](../../THIRD_PARTY_NOTICES.md#rust-simd-adler32-0.3.10) | [crates.io](https://crates.io/crates/simd-adler32/0.3.10) | overseerd | ok |
| Rust | slab | 0.4.12 | MIT → MIT | [text](../../THIRD_PARTY_NOTICES.md#rust-slab-0.4.12) | [crates.io](https://crates.io/crates/slab/0.4.12) | overseerd | ok |
| Rust | smallvec | 1.16.1 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-smallvec-1.16.1) | [crates.io](https://crates.io/crates/smallvec/1.16.1) | overseer-tui, overseerd | ok |
| Rust | snow | 0.10.2 | Apache-2.0 OR MIT → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-snow-0.10.2) | [crates.io](https://crates.io/crates/snow/0.10.2) | overseerd | ok |
| Rust | socket2 | 0.6.5 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-socket2-0.6.5) | [crates.io](https://crates.io/crates/socket2/0.6.5) | overseerd | ok |
| Rust | stable_deref_trait | 1.2.1 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-stable_deref_trait-1.2.1) | [crates.io](https://crates.io/crates/stable_deref_trait/1.2.1) | overseerd | ok |
| Rust | static_assertions | 1.1.0 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-static_assertions-1.1.0) | [crates.io](https://crates.io/crates/static_assertions/1.1.0) | overseer-tui | ok |
| Rust | strsim | 0.11.1 | MIT → MIT | [text](../../THIRD_PARTY_NOTICES.md#rust-strsim-0.11.1) | [crates.io](https://crates.io/crates/strsim/0.11.1) | overseer-tui | ok |
| Rust | strum | 0.28.0 | MIT → MIT | [text](../../THIRD_PARTY_NOTICES.md#rust-strum-0.28.0) | [crates.io](https://crates.io/crates/strum/0.28.0) | overseer-tui | ok |
| Rust | strum_macros | 0.28.0 | MIT → MIT | [text](../../THIRD_PARTY_NOTICES.md#rust-strum_macros-0.28.0) | [crates.io](https://crates.io/crates/strum_macros/0.28.0) | overseer-tui | ok |
| Rust | subtle | 2.6.1 | BSD-3-Clause → BSD-3-Clause | [text](../../THIRD_PARTY_NOTICES.md#rust-subtle-2.6.1) | [crates.io](https://crates.io/crates/subtle/2.6.1) | overseerd | ok |
| Rust | syn | 2.0.119 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-syn-2.0.119) | [crates.io](https://crates.io/crates/syn/2.0.119) | overseer-listener, overseer-tui, overseerd | ok |
| Rust | syn | 3.0.6 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-syn-3.0.6) | [crates.io](https://crates.io/crates/syn/3.0.6) | desktop-open, overseer-listener, overseer-tui, overseerd | ok |
| Rust | synstructure | 0.14.0 | MIT → MIT | [text](../../THIRD_PARTY_NOTICES.md#rust-synstructure-0.14.0) | [crates.io](https://crates.io/crates/synstructure/0.14.0) | overseerd | ok |
| Rust | tar | 0.4.46 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-tar-0.4.46) | [crates.io](https://crates.io/crates/tar/0.4.46) | overseerd | ok |
| Rust | tempfile | 3.27.0 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-tempfile-3.27.0) | [crates.io](https://crates.io/crates/tempfile/3.27.0) | overseer-listener, overseerd | ok |
| Rust | thiserror-impl | 2.0.21 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-thiserror-impl-2.0.21) | [crates.io](https://crates.io/crates/thiserror-impl/2.0.21) | overseer-tui, overseerd | ok |
| Rust | thiserror | 2.0.21 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-thiserror-2.0.21) | [crates.io](https://crates.io/crates/thiserror/2.0.21) | overseer-tui, overseerd | ok |
| Rust | time-core | 0.1.9 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-time-core-0.1.9) | [crates.io](https://crates.io/crates/time-core/0.1.9) | overseer-tui | ok |
| Rust | time | 0.3.55 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-time-0.3.55) | [crates.io](https://crates.io/crates/time/0.3.55) | overseer-tui | ok |
| Rust | tinystr | 0.8.4 | Unicode-3.0 → Unicode-3.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-tinystr-0.8.4) | [crates.io](https://crates.io/crates/tinystr/0.8.4) | overseerd | ok |
| Rust | tokio-macros | 2.7.2 | MIT → MIT | [text](../../THIRD_PARTY_NOTICES.md#rust-tokio-macros-2.7.2) | [crates.io](https://crates.io/crates/tokio-macros/2.7.2) | overseerd | ok |
| Rust | tokio-tungstenite | 0.30.0 | MIT → MIT | [text](../../THIRD_PARTY_NOTICES.md#rust-tokio-tungstenite-0.30.0) | [crates.io](https://crates.io/crates/tokio-tungstenite/0.30.0) | overseerd | ok |
| Rust | tokio | 1.54.1 | MIT → MIT | [text](../../THIRD_PARTY_NOTICES.md#rust-tokio-1.54.1) | [crates.io](https://crates.io/crates/tokio/1.54.1) | desktop-open, overseerd | ok |
| Rust | toml | 0.8.23 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-toml-0.8.23) | [crates.io](https://crates.io/crates/toml/0.8.23) | overseerd | ok |
| Rust | toml_datetime | 0.6.11 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-toml_datetime-0.6.11) | [crates.io](https://crates.io/crates/toml_datetime/0.6.11) | overseerd | ok |
| Rust | toml_edit | 0.22.27 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-toml_edit-0.22.27) | [crates.io](https://crates.io/crates/toml_edit/0.22.27) | overseerd | ok |
| Rust | toml_write | 0.1.2 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-toml_write-0.1.2) | [crates.io](https://crates.io/crates/toml_write/0.1.2) | overseerd | ok |
| Rust | tungstenite | 0.30.0 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-tungstenite-0.30.0) | [crates.io](https://crates.io/crates/tungstenite/0.30.0) | overseerd | ok |
| Rust | typenum | 1.20.1 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-typenum-1.20.1) | [crates.io](https://crates.io/crates/typenum/1.20.1) | overseerd | ok |
| Rust | unicode-ident | 1.0.26 | (MIT OR Apache-2.0) AND Unicode-3.0 → Apache-2.0 AND Unicode-3.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-unicode-ident-1.0.26) [+](../../THIRD_PARTY_NOTICES.md#rust-text-81) | [crates.io](https://crates.io/crates/unicode-ident/1.0.26) | desktop-open, overseer-listener, overseer-tui, overseerd | ok |
| Rust | unicode-segmentation | 1.13.3 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-unicode-segmentation-1.13.3) | [crates.io](https://crates.io/crates/unicode-segmentation/1.13.3) | overseer-tui | ok |
| Rust | unicode-truncate | 2.0.1 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-unicode-truncate-2.0.1) | [crates.io](https://crates.io/crates/unicode-truncate/2.0.1) | overseer-tui | ok |
| Rust | unicode-width | 0.2.2 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-unicode-width-0.2.2) | [crates.io](https://crates.io/crates/unicode-width/0.2.2) | overseer-tui | ok |
| Rust | universal-hash | 0.6.1 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-universal-hash-0.6.1) | [crates.io](https://crates.io/crates/universal-hash/0.6.1) | overseerd | ok |
| Rust | untrusted | 0.9.0 | ISC → ISC | [text](../../THIRD_PARTY_NOTICES.md#rust-untrusted-0.9.0) | [crates.io](https://crates.io/crates/untrusted/0.9.0) | overseerd | ok |
| Rust | ureq | 2.12.1 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-ureq-2.12.1) [+](../../THIRD_PARTY_NOTICES.md#rust-text-14) | [crates.io](https://crates.io/crates/ureq/2.12.1) | overseerd | ok |
| Rust | url | 2.5.9 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-url-2.5.9) | [crates.io](https://crates.io/crates/url/2.5.9) | overseerd | ok |
| Rust | utf8_iter | 1.0.4 | Apache-2.0 OR MIT → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-utf8_iter-1.0.4) | [crates.io](https://crates.io/crates/utf8_iter/1.0.4) | overseerd | ok |
| Rust | uuid | 1.26.1 | Apache-2.0 OR MIT → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-uuid-1.26.1) | [crates.io](https://crates.io/crates/uuid/1.26.1) | overseerd | ok |
| Rust | vcpkg | 0.2.15 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-vcpkg-0.2.15) | [crates.io](https://crates.io/crates/vcpkg/0.2.15) | overseerd | ok |
| Rust | version_check | 0.9.5 | MIT OR Apache-2.0 → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-version_check-0.9.5) | [crates.io](https://crates.io/crates/version_check/0.9.5) | overseerd | ok |
| Rust | webpki-roots | 0.26.11 | CDLA-Permissive-2.0 → CDLA-Permissive-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-webpki-roots-0.26.11) | [crates.io](https://crates.io/crates/webpki-roots/0.26.11) | overseerd | ok |
| Rust | webpki-roots | 1.0.12 | CDLA-Permissive-2.0 → CDLA-Permissive-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-webpki-roots-1.0.12) | [crates.io](https://crates.io/crates/webpki-roots/1.0.12) | overseerd | ok |
| Rust | whisper-rs-sys | 0.15.0 | Unlicense → Unlicense | [text](../../THIRD_PARTY_NOTICES.md#rust-whisper-rs-sys-0.15.0) | [crates.io](https://crates.io/crates/whisper-rs-sys/0.15.0) | overseer-listener | ok |
| Rust | whisper-rs | 0.16.0 | Unlicense → Unlicense | [text](../../THIRD_PARTY_NOTICES.md#rust-whisper-rs-0.16.0) | [crates.io](https://crates.io/crates/whisper-rs/0.16.0) | overseer-listener | ok |
| Rust | winnow | 0.7.15 | MIT → MIT | [text](../../THIRD_PARTY_NOTICES.md#rust-winnow-0.7.15) | [crates.io](https://crates.io/crates/winnow/0.7.15) | overseerd | ok |
| Rust | writeable | 0.6.4 | Unicode-3.0 → Unicode-3.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-writeable-0.6.4) | [crates.io](https://crates.io/crates/writeable/0.6.4) | overseerd | ok |
| Rust | yoke-derive | 0.8.4 | Unicode-3.0 → Unicode-3.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-yoke-derive-0.8.4) | [crates.io](https://crates.io/crates/yoke-derive/0.8.4) | overseerd | ok |
| Rust | yoke | 0.8.3 | Unicode-3.0 → Unicode-3.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-yoke-0.8.3) | [crates.io](https://crates.io/crates/yoke/0.8.3) | overseerd | ok |
| Rust | zerofrom-derive | 0.1.8 | Unicode-3.0 → Unicode-3.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-zerofrom-derive-0.1.8) | [crates.io](https://crates.io/crates/zerofrom-derive/0.1.8) | overseerd | ok |
| Rust | zerofrom | 0.1.8 | Unicode-3.0 → Unicode-3.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-zerofrom-0.1.8) | [crates.io](https://crates.io/crates/zerofrom/0.1.8) | overseerd | ok |
| Rust | zeroize | 1.9.0 | Apache-2.0 OR MIT → Apache-2.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-zeroize-1.9.0) | [crates.io](https://crates.io/crates/zeroize/1.9.0) | overseerd | ok |
| Rust | zerotrie | 0.2.5 | Unicode-3.0 → Unicode-3.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-zerotrie-0.2.5) | [crates.io](https://crates.io/crates/zerotrie/0.2.5) | overseerd | ok |
| Rust | zerovec-derive | 0.11.6 | Unicode-3.0 → Unicode-3.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-zerovec-derive-0.11.6) | [crates.io](https://crates.io/crates/zerovec-derive/0.11.6) | overseerd | ok |
| Rust | zerovec | 0.11.8 | Unicode-3.0 → Unicode-3.0 | [text](../../THIRD_PARTY_NOTICES.md#rust-zerovec-0.11.8) | [crates.io](https://crates.io/crates/zerovec/0.11.8) | overseerd | ok |
| Rust | zmij | 1.0.23 | MIT → MIT | [text](../../THIRD_PARTY_NOTICES.md#rust-zmij-1.0.23) | [crates.io](https://crates.io/crates/zmij/1.0.23) | desktop-open, overseer-listener, overseer-tui, overseerd | ok |
<!-- /licenses:rust -->

<!-- licenses:npm-1 -->
## npm: extension/branch-diff/tooling/review

| Ecosystem | Package | Version | Licence | Text | Upstream | Status |
| --- | --- | --- | --- | --- | --- | --- |
| npm | @types/trusted-types | 2.0.7 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@types/trusted-types-2.0.7) | [npm](https://www.npmjs.com/package/@types/trusted-types/v/2.0.7) | ok |
| npm | dompurify | 3.5.1 | (MPL-2.0 OR Apache-2.0) | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-dompurify-3.5.1) | [npm](https://www.npmjs.com/package/dompurify/v/3.5.1) | ok |
| npm | marked | 14.0.0 | MIT | [LICENSE.md](../../THIRD_PARTY_NOTICES.md#npm-marked-14.0.0) | [npm](https://www.npmjs.com/package/marked/v/14.0.0) | ok |
| npm | monaco-editor | 0.56.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-monaco-editor-0.56.0) | [npm](https://www.npmjs.com/package/monaco-editor/v/0.56.0) | ok |
<!-- /licenses:npm-1 -->

<!-- licenses:npm-2 -->
## npm: phone

| Ecosystem | Package | Version | Licence | Text | Upstream | Status |
| --- | --- | --- | --- | --- | --- | --- |
| npm | 2g | 1.0.1 | MIT | [LICENSE.md](../../THIRD_PARTY_NOTICES.md#npm-2g-1.0.1) | [npm](https://www.npmjs.com/package/2g/v/1.0.1) | ok |
| npm | @babel/code-frame | 7.29.7 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@babel/code-frame-7.29.7) | [npm](https://www.npmjs.com/package/@babel/code-frame/v/7.29.7) | ok |
| npm | @babel/compat-data | 7.29.7 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@babel/compat-data-7.29.7) | [npm](https://www.npmjs.com/package/@babel/compat-data/v/7.29.7) | ok |
| npm | @babel/core | 7.29.7 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@babel/core-7.29.7) | [npm](https://www.npmjs.com/package/@babel/core/v/7.29.7) | ok |
| npm | @babel/generator | 7.29.15 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@babel/generator-7.29.15) | [npm](https://www.npmjs.com/package/@babel/generator/v/7.29.15) | ok |
| npm | @babel/helper-annotate-as-pure | 7.29.7 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@babel/helper-annotate-as-pure-7.29.7) | [npm](https://www.npmjs.com/package/@babel/helper-annotate-as-pure/v/7.29.7) | ok |
| npm | @babel/helper-compilation-targets | 7.29.7 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@babel/helper-compilation-targets-7.29.7) | [npm](https://www.npmjs.com/package/@babel/helper-compilation-targets/v/7.29.7) | ok |
| npm | @babel/helper-create-class-features-plugin | 7.29.13 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@babel/helper-create-class-features-plugin-7.29.13) | [npm](https://www.npmjs.com/package/@babel/helper-create-class-features-plugin/v/7.29.13) | ok |
| npm | @babel/helper-create-regexp-features-plugin | 7.29.7 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@babel/helper-create-regexp-features-plugin-7.29.7) | [npm](https://www.npmjs.com/package/@babel/helper-create-regexp-features-plugin/v/7.29.7) | ok |
| npm | @babel/helper-define-polyfill-provider | 0.6.8 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@babel/helper-define-polyfill-provider-0.6.8) | [npm](https://www.npmjs.com/package/@babel/helper-define-polyfill-provider/v/0.6.8) | ok |
| npm | @babel/helper-globals | 7.29.7 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@babel/helper-globals-7.29.7) | [npm](https://www.npmjs.com/package/@babel/helper-globals/v/7.29.7) | ok |
| npm | @babel/helper-member-expression-to-functions | 7.29.7 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@babel/helper-member-expression-to-functions-7.29.7) | [npm](https://www.npmjs.com/package/@babel/helper-member-expression-to-functions/v/7.29.7) | ok |
| npm | @babel/helper-module-imports | 7.29.7 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@babel/helper-module-imports-7.29.7) | [npm](https://www.npmjs.com/package/@babel/helper-module-imports/v/7.29.7) | ok |
| npm | @babel/helper-module-transforms | 7.29.7 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@babel/helper-module-transforms-7.29.7) | [npm](https://www.npmjs.com/package/@babel/helper-module-transforms/v/7.29.7) | ok |
| npm | @babel/helper-optimise-call-expression | 7.29.7 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@babel/helper-optimise-call-expression-7.29.7) | [npm](https://www.npmjs.com/package/@babel/helper-optimise-call-expression/v/7.29.7) | ok |
| npm | @babel/helper-plugin-utils | 7.29.7 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@babel/helper-plugin-utils-7.29.7) | [npm](https://www.npmjs.com/package/@babel/helper-plugin-utils/v/7.29.7) | ok |
| npm | @babel/helper-remap-async-to-generator | 7.29.7 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@babel/helper-remap-async-to-generator-7.29.7) | [npm](https://www.npmjs.com/package/@babel/helper-remap-async-to-generator/v/7.29.7) | ok |
| npm | @babel/helper-replace-supers | 7.29.7 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@babel/helper-replace-supers-7.29.7) | [npm](https://www.npmjs.com/package/@babel/helper-replace-supers/v/7.29.7) | ok |
| npm | @babel/helper-skip-transparent-expression-wrappers | 7.29.13 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@babel/helper-skip-transparent-expression-wrappers-7.29.13) | [npm](https://www.npmjs.com/package/@babel/helper-skip-transparent-expression-wrappers/v/7.29.13) | ok |
| npm | @babel/helper-string-parser | 7.29.15 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@babel/helper-string-parser-7.29.15) | [npm](https://www.npmjs.com/package/@babel/helper-string-parser/v/7.29.15) | ok |
| npm | @babel/helper-validator-identifier | 7.29.7 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@babel/helper-validator-identifier-7.29.7) | [npm](https://www.npmjs.com/package/@babel/helper-validator-identifier/v/7.29.7) | ok |
| npm | @babel/helper-validator-option | 7.29.7 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@babel/helper-validator-option-7.29.7) | [npm](https://www.npmjs.com/package/@babel/helper-validator-option/v/7.29.7) | ok |
| npm | @babel/helper-wrap-function | 7.29.7 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@babel/helper-wrap-function-7.29.7) | [npm](https://www.npmjs.com/package/@babel/helper-wrap-function/v/7.29.7) | ok |
| npm | @babel/helpers | 7.29.7 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@babel/helpers-7.29.7) | [npm](https://www.npmjs.com/package/@babel/helpers/v/7.29.7) | ok |
| npm | @babel/parser | 7.29.15 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@babel/parser-7.29.15) | [npm](https://www.npmjs.com/package/@babel/parser/v/7.29.15) | ok |
| npm | @babel/plugin-proposal-decorators | 7.29.7 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@babel/plugin-proposal-decorators-7.29.7) | [npm](https://www.npmjs.com/package/@babel/plugin-proposal-decorators/v/7.29.7) | ok |
| npm | @babel/plugin-proposal-export-default-from | 7.29.7 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@babel/plugin-proposal-export-default-from-7.29.7) | [npm](https://www.npmjs.com/package/@babel/plugin-proposal-export-default-from/v/7.29.7) | ok |
| npm | @babel/plugin-syntax-async-generators | 7.8.4 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@babel/plugin-syntax-async-generators-7.8.4) | [npm](https://www.npmjs.com/package/@babel/plugin-syntax-async-generators/v/7.8.4) | ok |
| npm | @babel/plugin-syntax-bigint | 7.8.3 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@babel/plugin-syntax-bigint-7.8.3) | [npm](https://www.npmjs.com/package/@babel/plugin-syntax-bigint/v/7.8.3) | ok |
| npm | @babel/plugin-syntax-class-properties | 7.12.13 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@babel/plugin-syntax-class-properties-7.12.13) | [npm](https://www.npmjs.com/package/@babel/plugin-syntax-class-properties/v/7.12.13) | ok |
| npm | @babel/plugin-syntax-class-static-block | 7.14.5 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@babel/plugin-syntax-class-static-block-7.14.5) | [npm](https://www.npmjs.com/package/@babel/plugin-syntax-class-static-block/v/7.14.5) | ok |
| npm | @babel/plugin-syntax-decorators | 7.29.7 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@babel/plugin-syntax-decorators-7.29.7) | [npm](https://www.npmjs.com/package/@babel/plugin-syntax-decorators/v/7.29.7) | ok |
| npm | @babel/plugin-syntax-dynamic-import | 7.8.3 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@babel/plugin-syntax-dynamic-import-7.8.3) | [npm](https://www.npmjs.com/package/@babel/plugin-syntax-dynamic-import/v/7.8.3) | ok |
| npm | @babel/plugin-syntax-export-default-from | 7.29.7 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@babel/plugin-syntax-export-default-from-7.29.7) | [npm](https://www.npmjs.com/package/@babel/plugin-syntax-export-default-from/v/7.29.7) | ok |
| npm | @babel/plugin-syntax-flow | 7.29.7 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@babel/plugin-syntax-flow-7.29.7) | [npm](https://www.npmjs.com/package/@babel/plugin-syntax-flow/v/7.29.7) | ok |
| npm | @babel/plugin-syntax-import-attributes | 7.29.7 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@babel/plugin-syntax-import-attributes-7.29.7) | [npm](https://www.npmjs.com/package/@babel/plugin-syntax-import-attributes/v/7.29.7) | ok |
| npm | @babel/plugin-syntax-import-meta | 7.10.4 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@babel/plugin-syntax-import-meta-7.10.4) | [npm](https://www.npmjs.com/package/@babel/plugin-syntax-import-meta/v/7.10.4) | ok |
| npm | @babel/plugin-syntax-json-strings | 7.8.3 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@babel/plugin-syntax-json-strings-7.8.3) | [npm](https://www.npmjs.com/package/@babel/plugin-syntax-json-strings/v/7.8.3) | ok |
| npm | @babel/plugin-syntax-jsx | 7.29.7 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@babel/plugin-syntax-jsx-7.29.7) | [npm](https://www.npmjs.com/package/@babel/plugin-syntax-jsx/v/7.29.7) | ok |
| npm | @babel/plugin-syntax-logical-assignment-operators | 7.10.4 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@babel/plugin-syntax-logical-assignment-operators-7.10.4) | [npm](https://www.npmjs.com/package/@babel/plugin-syntax-logical-assignment-operators/v/7.10.4) | ok |
| npm | @babel/plugin-syntax-nullish-coalescing-operator | 7.8.3 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@babel/plugin-syntax-nullish-coalescing-operator-7.8.3) | [npm](https://www.npmjs.com/package/@babel/plugin-syntax-nullish-coalescing-operator/v/7.8.3) | ok |
| npm | @babel/plugin-syntax-numeric-separator | 7.10.4 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@babel/plugin-syntax-numeric-separator-7.10.4) | [npm](https://www.npmjs.com/package/@babel/plugin-syntax-numeric-separator/v/7.10.4) | ok |
| npm | @babel/plugin-syntax-object-rest-spread | 7.8.3 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@babel/plugin-syntax-object-rest-spread-7.8.3) | [npm](https://www.npmjs.com/package/@babel/plugin-syntax-object-rest-spread/v/7.8.3) | ok |
| npm | @babel/plugin-syntax-optional-catch-binding | 7.8.3 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@babel/plugin-syntax-optional-catch-binding-7.8.3) | [npm](https://www.npmjs.com/package/@babel/plugin-syntax-optional-catch-binding/v/7.8.3) | ok |
| npm | @babel/plugin-syntax-optional-chaining | 7.8.3 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@babel/plugin-syntax-optional-chaining-7.8.3) | [npm](https://www.npmjs.com/package/@babel/plugin-syntax-optional-chaining/v/7.8.3) | ok |
| npm | @babel/plugin-syntax-private-property-in-object | 7.14.5 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@babel/plugin-syntax-private-property-in-object-7.14.5) | [npm](https://www.npmjs.com/package/@babel/plugin-syntax-private-property-in-object/v/7.14.5) | ok |
| npm | @babel/plugin-syntax-top-level-await | 7.14.5 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@babel/plugin-syntax-top-level-await-7.14.5) | [npm](https://www.npmjs.com/package/@babel/plugin-syntax-top-level-await/v/7.14.5) | ok |
| npm | @babel/plugin-syntax-typescript | 7.29.7 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@babel/plugin-syntax-typescript-7.29.7) | [npm](https://www.npmjs.com/package/@babel/plugin-syntax-typescript/v/7.29.7) | ok |
| npm | @babel/plugin-transform-arrow-functions | 7.29.7 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@babel/plugin-transform-arrow-functions-7.29.7) | [npm](https://www.npmjs.com/package/@babel/plugin-transform-arrow-functions/v/7.29.7) | ok |
| npm | @babel/plugin-transform-async-generator-functions | 7.29.7 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@babel/plugin-transform-async-generator-functions-7.29.7) | [npm](https://www.npmjs.com/package/@babel/plugin-transform-async-generator-functions/v/7.29.7) | ok |
| npm | @babel/plugin-transform-async-to-generator | 7.29.7 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@babel/plugin-transform-async-to-generator-7.29.7) | [npm](https://www.npmjs.com/package/@babel/plugin-transform-async-to-generator/v/7.29.7) | ok |
| npm | @babel/plugin-transform-block-scoping | 7.29.7 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@babel/plugin-transform-block-scoping-7.29.7) | [npm](https://www.npmjs.com/package/@babel/plugin-transform-block-scoping/v/7.29.7) | ok |
| npm | @babel/plugin-transform-class-properties | 7.29.7 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@babel/plugin-transform-class-properties-7.29.7) | [npm](https://www.npmjs.com/package/@babel/plugin-transform-class-properties/v/7.29.7) | ok |
| npm | @babel/plugin-transform-class-static-block | 7.29.14 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@babel/plugin-transform-class-static-block-7.29.14) | [npm](https://www.npmjs.com/package/@babel/plugin-transform-class-static-block/v/7.29.14) | ok |
| npm | @babel/plugin-transform-classes | 7.29.7 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@babel/plugin-transform-classes-7.29.7) | [npm](https://www.npmjs.com/package/@babel/plugin-transform-classes/v/7.29.7) | ok |
| npm | @babel/plugin-transform-destructuring | 7.29.7 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@babel/plugin-transform-destructuring-7.29.7) | [npm](https://www.npmjs.com/package/@babel/plugin-transform-destructuring/v/7.29.7) | ok |
| npm | @babel/plugin-transform-export-namespace-from | 7.29.15 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@babel/plugin-transform-export-namespace-from-7.29.15) | [npm](https://www.npmjs.com/package/@babel/plugin-transform-export-namespace-from/v/7.29.15) | ok |
| npm | @babel/plugin-transform-flow-strip-types | 7.29.7 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@babel/plugin-transform-flow-strip-types-7.29.7) | [npm](https://www.npmjs.com/package/@babel/plugin-transform-flow-strip-types/v/7.29.7) | ok |
| npm | @babel/plugin-transform-for-of | 7.29.7 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@babel/plugin-transform-for-of-7.29.7) | [npm](https://www.npmjs.com/package/@babel/plugin-transform-for-of/v/7.29.7) | ok |
| npm | @babel/plugin-transform-logical-assignment-operators | 7.29.7 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@babel/plugin-transform-logical-assignment-operators-7.29.7) | [npm](https://www.npmjs.com/package/@babel/plugin-transform-logical-assignment-operators/v/7.29.7) | ok |
| npm | @babel/plugin-transform-modules-commonjs | 7.29.7 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@babel/plugin-transform-modules-commonjs-7.29.7) | [npm](https://www.npmjs.com/package/@babel/plugin-transform-modules-commonjs/v/7.29.7) | ok |
| npm | @babel/plugin-transform-named-capturing-groups-regex | 7.29.7 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@babel/plugin-transform-named-capturing-groups-regex-7.29.7) | [npm](https://www.npmjs.com/package/@babel/plugin-transform-named-capturing-groups-regex/v/7.29.7) | ok |
| npm | @babel/plugin-transform-nullish-coalescing-operator | 7.29.7 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@babel/plugin-transform-nullish-coalescing-operator-7.29.7) | [npm](https://www.npmjs.com/package/@babel/plugin-transform-nullish-coalescing-operator/v/7.29.7) | ok |
| npm | @babel/plugin-transform-object-rest-spread | 7.29.7 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@babel/plugin-transform-object-rest-spread-7.29.7) | [npm](https://www.npmjs.com/package/@babel/plugin-transform-object-rest-spread/v/7.29.7) | ok |
| npm | @babel/plugin-transform-optional-catch-binding | 7.29.7 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@babel/plugin-transform-optional-catch-binding-7.29.7) | [npm](https://www.npmjs.com/package/@babel/plugin-transform-optional-catch-binding/v/7.29.7) | ok |
| npm | @babel/plugin-transform-optional-chaining | 7.29.7 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@babel/plugin-transform-optional-chaining-7.29.7) | [npm](https://www.npmjs.com/package/@babel/plugin-transform-optional-chaining/v/7.29.7) | ok |
| npm | @babel/plugin-transform-parameters | 7.29.7 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@babel/plugin-transform-parameters-7.29.7) | [npm](https://www.npmjs.com/package/@babel/plugin-transform-parameters/v/7.29.7) | ok |
| npm | @babel/plugin-transform-private-methods | 7.29.7 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@babel/plugin-transform-private-methods-7.29.7) | [npm](https://www.npmjs.com/package/@babel/plugin-transform-private-methods/v/7.29.7) | ok |
| npm | @babel/plugin-transform-private-property-in-object | 7.29.7 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@babel/plugin-transform-private-property-in-object-7.29.7) | [npm](https://www.npmjs.com/package/@babel/plugin-transform-private-property-in-object/v/7.29.7) | ok |
| npm | @babel/plugin-transform-react-display-name | 7.29.7 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@babel/plugin-transform-react-display-name-7.29.7) | [npm](https://www.npmjs.com/package/@babel/plugin-transform-react-display-name/v/7.29.7) | ok |
| npm | @babel/plugin-transform-react-jsx-development | 7.29.7 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@babel/plugin-transform-react-jsx-development-7.29.7) | [npm](https://www.npmjs.com/package/@babel/plugin-transform-react-jsx-development/v/7.29.7) | ok |
| npm | @babel/plugin-transform-react-jsx-self | 7.29.7 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@babel/plugin-transform-react-jsx-self-7.29.7) | [npm](https://www.npmjs.com/package/@babel/plugin-transform-react-jsx-self/v/7.29.7) | ok |
| npm | @babel/plugin-transform-react-jsx-source | 7.29.7 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@babel/plugin-transform-react-jsx-source-7.29.7) | [npm](https://www.npmjs.com/package/@babel/plugin-transform-react-jsx-source/v/7.29.7) | ok |
| npm | @babel/plugin-transform-react-jsx | 7.29.7 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@babel/plugin-transform-react-jsx-7.29.7) | [npm](https://www.npmjs.com/package/@babel/plugin-transform-react-jsx/v/7.29.7) | ok |
| npm | @babel/plugin-transform-react-pure-annotations | 7.29.7 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@babel/plugin-transform-react-pure-annotations-7.29.7) | [npm](https://www.npmjs.com/package/@babel/plugin-transform-react-pure-annotations/v/7.29.7) | ok |
| npm | @babel/plugin-transform-regenerator | 7.29.8 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@babel/plugin-transform-regenerator-7.29.8) | [npm](https://www.npmjs.com/package/@babel/plugin-transform-regenerator/v/7.29.8) | ok |
| npm | @babel/plugin-transform-runtime | 7.29.7 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@babel/plugin-transform-runtime-7.29.7) | [npm](https://www.npmjs.com/package/@babel/plugin-transform-runtime/v/7.29.7) | ok |
| npm | @babel/plugin-transform-shorthand-properties | 7.29.7 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@babel/plugin-transform-shorthand-properties-7.29.7) | [npm](https://www.npmjs.com/package/@babel/plugin-transform-shorthand-properties/v/7.29.7) | ok |
| npm | @babel/plugin-transform-template-literals | 7.29.7 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@babel/plugin-transform-template-literals-7.29.7) | [npm](https://www.npmjs.com/package/@babel/plugin-transform-template-literals/v/7.29.7) | ok |
| npm | @babel/plugin-transform-typescript | 7.29.9 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@babel/plugin-transform-typescript-7.29.9) | [npm](https://www.npmjs.com/package/@babel/plugin-transform-typescript/v/7.29.9) | ok |
| npm | @babel/plugin-transform-unicode-regex | 7.29.7 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@babel/plugin-transform-unicode-regex-7.29.7) | [npm](https://www.npmjs.com/package/@babel/plugin-transform-unicode-regex/v/7.29.7) | ok |
| npm | @babel/preset-typescript | 7.29.7 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@babel/preset-typescript-7.29.7) | [npm](https://www.npmjs.com/package/@babel/preset-typescript/v/7.29.7) | ok |
| npm | @babel/runtime | 7.29.7 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@babel/runtime-7.29.7) | [npm](https://www.npmjs.com/package/@babel/runtime/v/7.29.7) | ok |
| npm | @babel/template | 7.29.7 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@babel/template-7.29.7) | [npm](https://www.npmjs.com/package/@babel/template/v/7.29.7) | ok |
| npm | @babel/traverse | 7.29.15 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@babel/traverse-7.29.15) | [npm](https://www.npmjs.com/package/@babel/traverse/v/7.29.15) | ok |
| npm | @babel/types | 7.29.15 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@babel/types-7.29.15) | [npm](https://www.npmjs.com/package/@babel/types/v/7.29.15) | ok |
| npm | @bcoe/v8-coverage | 0.2.3 | MIT | [LICENSE.md](../../THIRD_PARTY_NOTICES.md#npm-@bcoe/v8-coverage-0.2.3) | [npm](https://www.npmjs.com/package/@bcoe/v8-coverage/v/0.2.3) | ok |
| npm | @egjs/hammerjs | 2.0.17 | MIT | [LICENSE.md](../../THIRD_PARTY_NOTICES.md#npm-@egjs/hammerjs-2.0.17) | [npm](https://www.npmjs.com/package/@egjs/hammerjs/v/2.0.17) | ok |
| npm | @expo-google-fonts/material-symbols | 0.4.48 | MIT AND Apache-2.0 | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@expo-google-fonts/material-symbols-0.4.48) | [npm](https://www.npmjs.com/package/@expo-google-fonts/material-symbols/v/0.4.48) | ok |
| npm | @expo/cli | 57.0.35 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@expo/cli-57.0.35) | [npm](https://www.npmjs.com/package/@expo/cli/v/57.0.35) | ok |
| npm | @expo/code-signing-certificates | 0.0.6 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@expo/code-signing-certificates-0.0.6) | [npm](https://www.npmjs.com/package/@expo/code-signing-certificates/v/0.0.6) | ok |
| npm | @expo/config-plugins | 57.0.13 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@expo/config-plugins-57.0.13) | [npm](https://www.npmjs.com/package/@expo/config-plugins/v/57.0.13) | ok |
| npm | @expo/config-types | 57.0.2 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@expo/config-types-57.0.2) | [npm](https://www.npmjs.com/package/@expo/config-types/v/57.0.2) | ok |
| npm | @expo/config | 57.0.12 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@expo/config-57.0.12) | [npm](https://www.npmjs.com/package/@expo/config/v/57.0.12) | ok |
| npm | @expo/devcert | 1.2.2 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@expo/devcert-1.2.2) | [npm](https://www.npmjs.com/package/@expo/devcert/v/1.2.2) | ok |
| npm | @expo/devtools | 57.0.1 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@expo/devtools-57.0.1) | [npm](https://www.npmjs.com/package/@expo/devtools/v/57.0.1) | ok |
| npm | @expo/dom-webview | 57.0.1 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@expo/dom-webview-57.0.1) | [npm](https://www.npmjs.com/package/@expo/dom-webview/v/57.0.1) | ok |
| npm | @expo/env | 2.4.4 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@expo/env-2.4.4) | [npm](https://www.npmjs.com/package/@expo/env/v/2.4.4) | ok |
| npm | @expo/env | 2.6.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@expo/env-2.6.0) | [npm](https://www.npmjs.com/package/@expo/env/v/2.6.0) | ok |
| npm | @expo/expo-modules-macros-plugin | 0.6.1 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@expo/expo-modules-macros-plugin-0.6.1) | [npm](https://www.npmjs.com/package/@expo/expo-modules-macros-plugin/v/0.6.1) | ok |
| npm | @expo/fingerprint | 0.20.17 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@expo/fingerprint-0.20.17) | [npm](https://www.npmjs.com/package/@expo/fingerprint/v/0.20.17) | ok |
| npm | @expo/image-utils | 0.11.7 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@expo/image-utils-0.11.7) | [npm](https://www.npmjs.com/package/@expo/image-utils/v/0.11.7) | ok |
| npm | @expo/inline-modules | 0.1.10 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@expo/inline-modules-0.1.10) | [npm](https://www.npmjs.com/package/@expo/inline-modules/v/0.1.10) | ok |
| npm | @expo/json-file | 11.0.1 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@expo/json-file-11.0.1) | [npm](https://www.npmjs.com/package/@expo/json-file/v/11.0.1) | ok |
| npm | @expo/json-file | 11.2.1 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@expo/json-file-11.2.1) | [npm](https://www.npmjs.com/package/@expo/json-file/v/11.2.1) | ok |
| npm | @expo/local-build-cache-provider | 57.0.10 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@expo/local-build-cache-provider-57.0.10) | [npm](https://www.npmjs.com/package/@expo/local-build-cache-provider/v/57.0.10) | ok |
| npm | @expo/log-box | 57.0.5 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@expo/log-box-57.0.5) | [npm](https://www.npmjs.com/package/@expo/log-box/v/57.0.5) | ok |
| npm | @expo/metro-config | 57.0.14 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@expo/metro-config-57.0.14) | [npm](https://www.npmjs.com/package/@expo/metro-config/v/57.0.14) | ok |
| npm | @expo/metro-file-map | 57.0.5 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@expo/metro-file-map-57.0.5) | [npm](https://www.npmjs.com/package/@expo/metro-file-map/v/57.0.5) | ok |
| npm | @expo/metro-runtime | 57.0.19 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@expo/metro-runtime-57.0.19) | [npm](https://www.npmjs.com/package/@expo/metro-runtime/v/57.0.19) | ok |
| npm | @expo/metro | 56.0.2 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@expo/metro-56.0.2) | [npm](https://www.npmjs.com/package/@expo/metro/v/56.0.2) | ok |
| npm | @expo/osascript | 2.8.1 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@expo/osascript-2.8.1) | [npm](https://www.npmjs.com/package/@expo/osascript/v/2.8.1) | ok |
| npm | @expo/package-manager | 1.14.2 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@expo/package-manager-1.14.2) | [npm](https://www.npmjs.com/package/@expo/package-manager/v/1.14.2) | ok |
| npm | @expo/plist | 0.8.2 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@expo/plist-0.8.2) | [npm](https://www.npmjs.com/package/@expo/plist/v/0.8.2) | ok |
| npm | @expo/prebuild-config | 57.0.21 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@expo/prebuild-config-57.0.21) | [npm](https://www.npmjs.com/package/@expo/prebuild-config/v/57.0.21) | ok |
| npm | @expo/require-utils | 57.0.7 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@expo/require-utils-57.0.7) | [npm](https://www.npmjs.com/package/@expo/require-utils/v/57.0.7) | ok |
| npm | @expo/router-server | 57.0.16 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@expo/router-server-57.0.16) | [npm](https://www.npmjs.com/package/@expo/router-server/v/57.0.16) | ok |
| npm | @expo/schema-utils | 57.0.3 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@expo/schema-utils-57.0.3) | [npm](https://www.npmjs.com/package/@expo/schema-utils/v/57.0.3) | ok |
| npm | @expo/sdk-runtime-versions | 1.0.0 | MIT | [standard text](../../THIRD_PARTY_NOTICES.md#npm-@expo/sdk-runtime-versions-1.0.0) | [npm](https://www.npmjs.com/package/@expo/sdk-runtime-versions/v/1.0.0) | ok |
| npm | @expo/spawn-async | 1.8.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@expo/spawn-async-1.8.0) | [npm](https://www.npmjs.com/package/@expo/spawn-async/v/1.8.0) | ok |
| npm | @expo/sudo-prompt | 9.3.2 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@expo/sudo-prompt-9.3.2) | [npm](https://www.npmjs.com/package/@expo/sudo-prompt/v/9.3.2) | ok |
| npm | @expo/ui | 57.0.26 | MIT | [standard text](../../THIRD_PARTY_NOTICES.md#npm-@expo/ui-57.0.26) | [npm](https://www.npmjs.com/package/@expo/ui/v/57.0.26) | ok |
| npm | @expo/ws-tunnel | 2.1.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@expo/ws-tunnel-2.1.0) | [npm](https://www.npmjs.com/package/@expo/ws-tunnel/v/2.1.0) | ok |
| npm | @expo/xcpretty | 4.4.7 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@expo/xcpretty-4.4.7) | [npm](https://www.npmjs.com/package/@expo/xcpretty/v/4.4.7) | ok |
| npm | @isaacs/nonrecursive-glob-match | 1.1.14 | BlueOak-1.0.0 | [LICENSE.md](../../THIRD_PARTY_NOTICES.md#npm-@isaacs/nonrecursive-glob-match-1.1.14) | [npm](https://www.npmjs.com/package/@isaacs/nonrecursive-glob-match/v/1.1.14) | ok |
| npm | @isaacs/ttlcache | 1.4.1 | ISC | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@isaacs/ttlcache-1.4.1) | [npm](https://www.npmjs.com/package/@isaacs/ttlcache/v/1.4.1) | ok |
| npm | @istanbuljs/load-nyc-config | 1.1.0 | ISC | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@istanbuljs/load-nyc-config-1.1.0) | [npm](https://www.npmjs.com/package/@istanbuljs/load-nyc-config/v/1.1.0) | ok |
| npm | @istanbuljs/schema | 0.1.6 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@istanbuljs/schema-0.1.6) | [npm](https://www.npmjs.com/package/@istanbuljs/schema/v/0.1.6) | ok |
| npm | @jest/console | 29.7.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@jest/console-29.7.0) | [npm](https://www.npmjs.com/package/@jest/console/v/29.7.0) | ok |
| npm | @jest/core | 29.7.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@jest/core-29.7.0) | [npm](https://www.npmjs.com/package/@jest/core/v/29.7.0) | ok |
| npm | @jest/create-cache-key-function | 29.7.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@jest/create-cache-key-function-29.7.0) | [npm](https://www.npmjs.com/package/@jest/create-cache-key-function/v/29.7.0) | ok |
| npm | @jest/diff-sequences | 30.5.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@jest/diff-sequences-30.5.0) | [npm](https://www.npmjs.com/package/@jest/diff-sequences/v/30.5.0) | ok |
| npm | @jest/environment | 29.7.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@jest/environment-29.7.0) | [npm](https://www.npmjs.com/package/@jest/environment/v/29.7.0) | ok |
| npm | @jest/expect-utils | 29.7.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@jest/expect-utils-29.7.0) | [npm](https://www.npmjs.com/package/@jest/expect-utils/v/29.7.0) | ok |
| npm | @jest/expect | 29.7.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@jest/expect-29.7.0) | [npm](https://www.npmjs.com/package/@jest/expect/v/29.7.0) | ok |
| npm | @jest/fake-timers | 29.7.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@jest/fake-timers-29.7.0) | [npm](https://www.npmjs.com/package/@jest/fake-timers/v/29.7.0) | ok |
| npm | @jest/get-type | 30.5.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@jest/get-type-30.5.0) | [npm](https://www.npmjs.com/package/@jest/get-type/v/30.5.0) | ok |
| npm | @jest/globals | 29.7.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@jest/globals-29.7.0) | [npm](https://www.npmjs.com/package/@jest/globals/v/29.7.0) | ok |
| npm | @jest/reporters | 29.7.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@jest/reporters-29.7.0) | [npm](https://www.npmjs.com/package/@jest/reporters/v/29.7.0) | ok |
| npm | @jest/schemas | 29.6.3 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@jest/schemas-29.6.3) | [npm](https://www.npmjs.com/package/@jest/schemas/v/29.6.3) | ok |
| npm | @jest/schemas | 30.5.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@jest/schemas-30.5.0) | [npm](https://www.npmjs.com/package/@jest/schemas/v/30.5.0) | ok |
| npm | @jest/source-map | 29.6.3 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@jest/source-map-29.6.3) | [npm](https://www.npmjs.com/package/@jest/source-map/v/29.6.3) | ok |
| npm | @jest/test-result | 29.7.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@jest/test-result-29.7.0) | [npm](https://www.npmjs.com/package/@jest/test-result/v/29.7.0) | ok |
| npm | @jest/test-sequencer | 29.7.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@jest/test-sequencer-29.7.0) | [npm](https://www.npmjs.com/package/@jest/test-sequencer/v/29.7.0) | ok |
| npm | @jest/transform | 29.7.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@jest/transform-29.7.0) | [npm](https://www.npmjs.com/package/@jest/transform/v/29.7.0) | ok |
| npm | @jest/types | 29.6.3 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@jest/types-29.6.3) | [npm](https://www.npmjs.com/package/@jest/types/v/29.6.3) | ok |
| npm | @jridgewell/gen-mapping | 0.3.13 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@jridgewell/gen-mapping-0.3.13) | [npm](https://www.npmjs.com/package/@jridgewell/gen-mapping/v/0.3.13) | ok |
| npm | @jridgewell/remapping | 2.3.5 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@jridgewell/remapping-2.3.5) | [npm](https://www.npmjs.com/package/@jridgewell/remapping/v/2.3.5) | ok |
| npm | @jridgewell/resolve-uri | 3.1.2 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@jridgewell/resolve-uri-3.1.2) | [npm](https://www.npmjs.com/package/@jridgewell/resolve-uri/v/3.1.2) | ok |
| npm | @jridgewell/source-map | 0.3.11 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@jridgewell/source-map-0.3.11) | [npm](https://www.npmjs.com/package/@jridgewell/source-map/v/0.3.11) | ok |
| npm | @jridgewell/sourcemap-codec | 1.6.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@jridgewell/sourcemap-codec-1.6.0) | [npm](https://www.npmjs.com/package/@jridgewell/sourcemap-codec/v/1.6.0) | ok |
| npm | @jridgewell/trace-mapping | 0.3.31 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@jridgewell/trace-mapping-0.3.31) | [npm](https://www.npmjs.com/package/@jridgewell/trace-mapping/v/0.3.31) | ok |
| npm | @noble/ciphers | 2.4.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@noble/ciphers-2.4.0) | [npm](https://www.npmjs.com/package/@noble/ciphers/v/2.4.0) | ok |
| npm | @noble/curves | 2.4.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@noble/curves-2.4.0) | [npm](https://www.npmjs.com/package/@noble/curves/v/2.4.0) | ok |
| npm | @noble/hashes | 2.4.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@noble/hashes-2.4.0) | [npm](https://www.npmjs.com/package/@noble/hashes/v/2.4.0) | ok |
| npm | @radix-ui/primitive | 1.1.7 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@radix-ui/primitive-1.1.7) | [npm](https://www.npmjs.com/package/@radix-ui/primitive/v/1.1.7) | ok |
| npm | @radix-ui/primitive | 1.2.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@radix-ui/primitive-1.2.0) | [npm](https://www.npmjs.com/package/@radix-ui/primitive/v/1.2.0) | ok |
| npm | @radix-ui/react-collection | 1.1.15 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@radix-ui/react-collection-1.1.15) | [npm](https://www.npmjs.com/package/@radix-ui/react-collection/v/1.1.15) | ok |
| npm | @radix-ui/react-compose-refs | 1.1.5 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@radix-ui/react-compose-refs-1.1.5) | [npm](https://www.npmjs.com/package/@radix-ui/react-compose-refs/v/1.1.5) | ok |
| npm | @radix-ui/react-context | 1.2.2 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@radix-ui/react-context-1.2.2) | [npm](https://www.npmjs.com/package/@radix-ui/react-context/v/1.2.2) | ok |
| npm | @radix-ui/react-context | 1.3.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@radix-ui/react-context-1.3.0) | [npm](https://www.npmjs.com/package/@radix-ui/react-context/v/1.3.0) | ok |
| npm | @radix-ui/react-dialog | 1.3.1 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@radix-ui/react-dialog-1.3.1) | [npm](https://www.npmjs.com/package/@radix-ui/react-dialog/v/1.3.1) | ok |
| npm | @radix-ui/react-direction | 1.1.4 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@radix-ui/react-direction-1.1.4) | [npm](https://www.npmjs.com/package/@radix-ui/react-direction/v/1.1.4) | ok |
| npm | @radix-ui/react-dismissable-layer | 1.2.1 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@radix-ui/react-dismissable-layer-1.2.1) | [npm](https://www.npmjs.com/package/@radix-ui/react-dismissable-layer/v/1.2.1) | ok |
| npm | @radix-ui/react-focus-guards | 1.2.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@radix-ui/react-focus-guards-1.2.0) | [npm](https://www.npmjs.com/package/@radix-ui/react-focus-guards/v/1.2.0) | ok |
| npm | @radix-ui/react-focus-scope | 1.3.1 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@radix-ui/react-focus-scope-1.3.1) | [npm](https://www.npmjs.com/package/@radix-ui/react-focus-scope/v/1.3.1) | ok |
| npm | @radix-ui/react-id | 1.1.4 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@radix-ui/react-id-1.1.4) | [npm](https://www.npmjs.com/package/@radix-ui/react-id/v/1.1.4) | ok |
| npm | @radix-ui/react-portal | 1.2.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@radix-ui/react-portal-1.2.0) | [npm](https://www.npmjs.com/package/@radix-ui/react-portal/v/1.2.0) | ok |
| npm | @radix-ui/react-presence | 1.1.10 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@radix-ui/react-presence-1.1.10) | [npm](https://www.npmjs.com/package/@radix-ui/react-presence/v/1.1.10) | ok |
| npm | @radix-ui/react-presence | 1.1.11 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@radix-ui/react-presence-1.1.11) | [npm](https://www.npmjs.com/package/@radix-ui/react-presence/v/1.1.11) | ok |
| npm | @radix-ui/react-primitive | 2.1.10 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@radix-ui/react-primitive-2.1.10) | [npm](https://www.npmjs.com/package/@radix-ui/react-primitive/v/2.1.10) | ok |
| npm | @radix-ui/react-primitive | 2.2.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@radix-ui/react-primitive-2.2.0) | [npm](https://www.npmjs.com/package/@radix-ui/react-primitive/v/2.2.0) | ok |
| npm | @radix-ui/react-roving-focus | 1.1.19 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@radix-ui/react-roving-focus-1.1.19) | [npm](https://www.npmjs.com/package/@radix-ui/react-roving-focus/v/1.1.19) | ok |
| npm | @radix-ui/react-slot | 1.3.3 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@radix-ui/react-slot-1.3.3) | [npm](https://www.npmjs.com/package/@radix-ui/react-slot/v/1.3.3) | ok |
| npm | @radix-ui/react-slot | 1.5.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@radix-ui/react-slot-1.5.0) | [npm](https://www.npmjs.com/package/@radix-ui/react-slot/v/1.5.0) | ok |
| npm | @radix-ui/react-tabs | 1.1.21 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@radix-ui/react-tabs-1.1.21) | [npm](https://www.npmjs.com/package/@radix-ui/react-tabs/v/1.1.21) | ok |
| npm | @radix-ui/react-use-callback-ref | 1.1.4 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@radix-ui/react-use-callback-ref-1.1.4) | [npm](https://www.npmjs.com/package/@radix-ui/react-use-callback-ref/v/1.1.4) | ok |
| npm | @radix-ui/react-use-callback-ref | 1.1.5 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@radix-ui/react-use-callback-ref-1.1.5) | [npm](https://www.npmjs.com/package/@radix-ui/react-use-callback-ref/v/1.1.5) | ok |
| npm | @radix-ui/react-use-controllable-state | 1.2.6 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@radix-ui/react-use-controllable-state-1.2.6) | [npm](https://www.npmjs.com/package/@radix-ui/react-use-controllable-state/v/1.2.6) | ok |
| npm | @radix-ui/react-use-controllable-state | 1.3.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@radix-ui/react-use-controllable-state-1.3.0) | [npm](https://www.npmjs.com/package/@radix-ui/react-use-controllable-state/v/1.3.0) | ok |
| npm | @radix-ui/react-use-effect-event | 0.0.5 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@radix-ui/react-use-effect-event-0.0.5) | [npm](https://www.npmjs.com/package/@radix-ui/react-use-effect-event/v/0.0.5) | ok |
| npm | @radix-ui/react-use-is-hydrated | 0.1.3 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@radix-ui/react-use-is-hydrated-0.1.3) | [npm](https://www.npmjs.com/package/@radix-ui/react-use-is-hydrated/v/0.1.3) | ok |
| npm | @radix-ui/react-use-layout-effect | 1.1.4 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@radix-ui/react-use-layout-effect-1.1.4) | [npm](https://www.npmjs.com/package/@radix-ui/react-use-layout-effect/v/1.1.4) | ok |
| npm | @react-native-masked-view/masked-view | 0.3.2 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@react-native-masked-view/masked-view-0.3.2) | [npm](https://www.npmjs.com/package/@react-native-masked-view/masked-view/v/0.3.2) | ok |
| npm | @react-native/assets-registry | 0.86.3 | MIT | [standard text](../../THIRD_PARTY_NOTICES.md#npm-@react-native/assets-registry-0.86.3) | [npm](https://www.npmjs.com/package/@react-native/assets-registry/v/0.86.3) | ok |
| npm | @react-native/babel-plugin-codegen | 0.86.3 | MIT | [standard text](../../THIRD_PARTY_NOTICES.md#npm-@react-native/babel-plugin-codegen-0.86.3) | [npm](https://www.npmjs.com/package/@react-native/babel-plugin-codegen/v/0.86.3) | ok |
| npm | @react-native/babel-preset | 0.86.3 | MIT | [standard text](../../THIRD_PARTY_NOTICES.md#npm-@react-native/babel-preset-0.86.3) | [npm](https://www.npmjs.com/package/@react-native/babel-preset/v/0.86.3) | ok |
| npm | @react-native/codegen | 0.86.3 | MIT | [standard text](../../THIRD_PARTY_NOTICES.md#npm-@react-native/codegen-0.86.3) | [npm](https://www.npmjs.com/package/@react-native/codegen/v/0.86.3) | ok |
| npm | @react-native/community-cli-plugin | 0.86.3 | MIT | [standard text](../../THIRD_PARTY_NOTICES.md#npm-@react-native/community-cli-plugin-0.86.3) | [npm](https://www.npmjs.com/package/@react-native/community-cli-plugin/v/0.86.3) | ok |
| npm | @react-native/debugger-frontend | 0.86.3 | BSD-3-Clause | [standard text](../../THIRD_PARTY_NOTICES.md#npm-@react-native/debugger-frontend-0.86.3) | [npm](https://www.npmjs.com/package/@react-native/debugger-frontend/v/0.86.3) | ok |
| npm | @react-native/debugger-shell | 0.86.3 | MIT | [standard text](../../THIRD_PARTY_NOTICES.md#npm-@react-native/debugger-shell-0.86.3) | [npm](https://www.npmjs.com/package/@react-native/debugger-shell/v/0.86.3) | ok |
| npm | @react-native/dev-middleware | 0.86.3 | MIT | [standard text](../../THIRD_PARTY_NOTICES.md#npm-@react-native/dev-middleware-0.86.3) | [npm](https://www.npmjs.com/package/@react-native/dev-middleware/v/0.86.3) | ok |
| npm | @react-native/gradle-plugin | 0.86.3 | MIT | [standard text](../../THIRD_PARTY_NOTICES.md#npm-@react-native/gradle-plugin-0.86.3) | [npm](https://www.npmjs.com/package/@react-native/gradle-plugin/v/0.86.3) | ok |
| npm | @react-native/jest-preset | 0.86.3 | MIT | [standard text](../../THIRD_PARTY_NOTICES.md#npm-@react-native/jest-preset-0.86.3) | [npm](https://www.npmjs.com/package/@react-native/jest-preset/v/0.86.3) | ok |
| npm | @react-native/js-polyfills | 0.86.3 | MIT | [standard text](../../THIRD_PARTY_NOTICES.md#npm-@react-native/js-polyfills-0.86.3) | [npm](https://www.npmjs.com/package/@react-native/js-polyfills/v/0.86.3) | ok |
| npm | @react-native/metro-babel-transformer | 0.86.3 | MIT | [standard text](../../THIRD_PARTY_NOTICES.md#npm-@react-native/metro-babel-transformer-0.86.3) | [npm](https://www.npmjs.com/package/@react-native/metro-babel-transformer/v/0.86.3) | ok |
| npm | @react-native/metro-config | 0.86.3 | MIT | [standard text](../../THIRD_PARTY_NOTICES.md#npm-@react-native/metro-config-0.86.3) | [npm](https://www.npmjs.com/package/@react-native/metro-config/v/0.86.3) | ok |
| npm | @react-native/normalize-colors | 0.86.3 | MIT | [standard text](../../THIRD_PARTY_NOTICES.md#npm-@react-native/normalize-colors-0.86.3) | [npm](https://www.npmjs.com/package/@react-native/normalize-colors/v/0.86.3) | ok |
| npm | @react-native/virtualized-lists | 0.86.3 | MIT | [standard text](../../THIRD_PARTY_NOTICES.md#npm-@react-native/virtualized-lists-0.86.3) | [npm](https://www.npmjs.com/package/@react-native/virtualized-lists/v/0.86.3) | ok |
| npm | @shopify/flash-list | 2.0.2 | MIT | [LICENSE.md](../../THIRD_PARTY_NOTICES.md#npm-@shopify/flash-list-2.0.2) | [npm](https://www.npmjs.com/package/@shopify/flash-list/v/2.0.2) | ok |
| npm | @sinclair/typebox | 0.27.12 | MIT | [license](../../THIRD_PARTY_NOTICES.md#npm-@sinclair/typebox-0.27.12) | [npm](https://www.npmjs.com/package/@sinclair/typebox/v/0.27.12) | ok |
| npm | @sinclair/typebox | 0.34.52 | MIT | [license](../../THIRD_PARTY_NOTICES.md#npm-@sinclair/typebox-0.34.52) | [npm](https://www.npmjs.com/package/@sinclair/typebox/v/0.34.52) | ok |
| npm | @sinonjs/commons | 3.0.1 | BSD-3-Clause | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@sinonjs/commons-3.0.1) | [npm](https://www.npmjs.com/package/@sinonjs/commons/v/3.0.1) | ok |
| npm | @sinonjs/fake-timers | 10.3.0 | BSD-3-Clause | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@sinonjs/fake-timers-10.3.0) | [npm](https://www.npmjs.com/package/@sinonjs/fake-timers/v/10.3.0) | ok |
| npm | @testing-library/react-native | 14.0.1 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@testing-library/react-native-14.0.1) | [npm](https://www.npmjs.com/package/@testing-library/react-native/v/14.0.1) | ok |
| npm | @types/babel__core | 7.20.5 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@types/babel__core-7.20.5) | [npm](https://www.npmjs.com/package/@types/babel__core/v/7.20.5) | ok |
| npm | @types/babel__generator | 7.27.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@types/babel__generator-7.27.0) | [npm](https://www.npmjs.com/package/@types/babel__generator/v/7.27.0) | ok |
| npm | @types/babel__template | 7.4.4 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@types/babel__template-7.4.4) | [npm](https://www.npmjs.com/package/@types/babel__template/v/7.4.4) | ok |
| npm | @types/babel__traverse | 7.28.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@types/babel__traverse-7.28.0) | [npm](https://www.npmjs.com/package/@types/babel__traverse/v/7.28.0) | ok |
| npm | @types/emscripten | 1.41.6 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@types/emscripten-1.41.6) | [npm](https://www.npmjs.com/package/@types/emscripten/v/1.41.6) | ok |
| npm | @types/graceful-fs | 4.1.9 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@types/graceful-fs-4.1.9) | [npm](https://www.npmjs.com/package/@types/graceful-fs/v/4.1.9) | ok |
| npm | @types/hammerjs | 2.0.46 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@types/hammerjs-2.0.46) | [npm](https://www.npmjs.com/package/@types/hammerjs/v/2.0.46) | ok |
| npm | @types/istanbul-lib-coverage | 2.0.6 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@types/istanbul-lib-coverage-2.0.6) | [npm](https://www.npmjs.com/package/@types/istanbul-lib-coverage/v/2.0.6) | ok |
| npm | @types/istanbul-lib-report | 3.0.3 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@types/istanbul-lib-report-3.0.3) | [npm](https://www.npmjs.com/package/@types/istanbul-lib-report/v/3.0.3) | ok |
| npm | @types/istanbul-reports | 3.0.4 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@types/istanbul-reports-3.0.4) | [npm](https://www.npmjs.com/package/@types/istanbul-reports/v/3.0.4) | ok |
| npm | @types/node | 24.19.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@types/node-24.19.0) | [npm](https://www.npmjs.com/package/@types/node/v/24.19.0) | ok |
| npm | @types/react-reconciler | 0.33.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@types/react-reconciler-0.33.0) | [npm](https://www.npmjs.com/package/@types/react-reconciler/v/0.33.0) | ok |
| npm | @types/react-test-renderer | 19.3.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@types/react-test-renderer-19.3.0) | [npm](https://www.npmjs.com/package/@types/react-test-renderer/v/19.3.0) | ok |
| npm | @types/react | 19.2.18 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@types/react-19.2.18) | [npm](https://www.npmjs.com/package/@types/react/v/19.2.18) | ok |
| npm | @types/stack-utils | 2.0.3 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@types/stack-utils-2.0.3) | [npm](https://www.npmjs.com/package/@types/stack-utils/v/2.0.3) | ok |
| npm | @types/yargs-parser | 21.0.3 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@types/yargs-parser-21.0.3) | [npm](https://www.npmjs.com/package/@types/yargs-parser/v/21.0.3) | ok |
| npm | @types/yargs | 17.0.35 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@types/yargs-17.0.35) | [npm](https://www.npmjs.com/package/@types/yargs/v/17.0.35) | ok |
| npm | @ungap/structured-clone | 1.4.0 | ISC | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@ungap/structured-clone-1.4.0) | [npm](https://www.npmjs.com/package/@ungap/structured-clone/v/1.4.0) | ok |
| npm | @xmldom/xmldom | 0.8.15 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@xmldom/xmldom-0.8.15) | [npm](https://www.npmjs.com/package/@xmldom/xmldom/v/0.8.15) | ok |
| npm | @xmldom/xmldom | 0.9.12 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@xmldom/xmldom-0.9.12) | [npm](https://www.npmjs.com/package/@xmldom/xmldom/v/0.9.12) | ok |
| npm | abort-controller | 3.0.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-abort-controller-3.0.0) | [npm](https://www.npmjs.com/package/abort-controller/v/3.0.0) | ok |
| npm | accepts | 1.3.8 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-accepts-1.3.8) | [npm](https://www.npmjs.com/package/accepts/v/1.3.8) | ok |
| npm | accepts | 2.0.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-accepts-2.0.0) | [npm](https://www.npmjs.com/package/accepts/v/2.0.0) | ok |
| npm | acorn | 8.18.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-acorn-8.18.0) | [npm](https://www.npmjs.com/package/acorn/v/8.18.0) | ok |
| npm | agent-base | 7.1.4 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-agent-base-7.1.4) | [npm](https://www.npmjs.com/package/agent-base/v/7.1.4) | ok |
| npm | agent-cli-detector | 0.1.8 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-agent-cli-detector-0.1.8) | [npm](https://www.npmjs.com/package/agent-cli-detector/v/0.1.8) | ok |
| npm | anser | 1.4.10 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-anser-1.4.10) | [npm](https://www.npmjs.com/package/anser/v/1.4.10) | ok |
| npm | ansi-escapes | 4.3.2 | MIT | [license](../../THIRD_PARTY_NOTICES.md#npm-ansi-escapes-4.3.2) | [npm](https://www.npmjs.com/package/ansi-escapes/v/4.3.2) | ok |
| npm | ansi-regex | 4.1.1 | MIT | [license](../../THIRD_PARTY_NOTICES.md#npm-ansi-regex-4.1.1) | [npm](https://www.npmjs.com/package/ansi-regex/v/4.1.1) | ok |
| npm | ansi-regex | 5.0.1 | MIT | [license](../../THIRD_PARTY_NOTICES.md#npm-ansi-regex-5.0.1) | [npm](https://www.npmjs.com/package/ansi-regex/v/5.0.1) | ok |
| npm | ansi-styles | 3.2.1 | MIT | [license](../../THIRD_PARTY_NOTICES.md#npm-ansi-styles-3.2.1) | [npm](https://www.npmjs.com/package/ansi-styles/v/3.2.1) | ok |
| npm | ansi-styles | 4.3.0 | MIT | [license](../../THIRD_PARTY_NOTICES.md#npm-ansi-styles-4.3.0) | [npm](https://www.npmjs.com/package/ansi-styles/v/4.3.0) | ok |
| npm | ansi-styles | 5.2.0 | MIT | [license](../../THIRD_PARTY_NOTICES.md#npm-ansi-styles-5.2.0) | [npm](https://www.npmjs.com/package/ansi-styles/v/5.2.0) | ok |
| npm | anymatch | 3.1.3 | ISC | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-anymatch-3.1.3) | [npm](https://www.npmjs.com/package/anymatch/v/3.1.3) | ok |
| npm | arg | 5.0.2 | MIT | [LICENSE.md](../../THIRD_PARTY_NOTICES.md#npm-arg-5.0.2) | [npm](https://www.npmjs.com/package/arg/v/5.0.2) | ok |
| npm | argparse | 1.0.10 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-argparse-1.0.10) | [npm](https://www.npmjs.com/package/argparse/v/1.0.10) | ok |
| npm | argparse | 2.0.1 | Python-2.0 | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-argparse-2.0.1) | [npm](https://www.npmjs.com/package/argparse/v/2.0.1) | ok |
| npm | aria-hidden | 1.2.6 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-aria-hidden-1.2.6) | [npm](https://www.npmjs.com/package/aria-hidden/v/1.2.6) | ok |
| npm | asap | 2.0.6 | MIT | [LICENSE.md](../../THIRD_PARTY_NOTICES.md#npm-asap-2.0.6) | [npm](https://www.npmjs.com/package/asap/v/2.0.6) | ok |
| npm | await-lock | 2.2.2 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-await-lock-2.2.2) | [npm](https://www.npmjs.com/package/await-lock/v/2.2.2) | ok |
| npm | babel-jest | 29.7.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-babel-jest-29.7.0) | [npm](https://www.npmjs.com/package/babel-jest/v/29.7.0) | ok |
| npm | babel-plugin-istanbul | 6.1.1 | BSD-3-Clause | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-babel-plugin-istanbul-6.1.1) | [npm](https://www.npmjs.com/package/babel-plugin-istanbul/v/6.1.1) | ok |
| npm | babel-plugin-jest-hoist | 29.6.3 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-babel-plugin-jest-hoist-29.6.3) | [npm](https://www.npmjs.com/package/babel-plugin-jest-hoist/v/29.6.3) | ok |
| npm | babel-plugin-polyfill-corejs2 | 0.4.17 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-babel-plugin-polyfill-corejs2-0.4.17) | [npm](https://www.npmjs.com/package/babel-plugin-polyfill-corejs2/v/0.4.17) | ok |
| npm | babel-plugin-polyfill-corejs3 | 0.13.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-babel-plugin-polyfill-corejs3-0.13.0) | [npm](https://www.npmjs.com/package/babel-plugin-polyfill-corejs3/v/0.13.0) | ok |
| npm | babel-plugin-polyfill-regenerator | 0.6.8 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-babel-plugin-polyfill-regenerator-0.6.8) | [npm](https://www.npmjs.com/package/babel-plugin-polyfill-regenerator/v/0.6.8) | ok |
| npm | babel-plugin-react-compiler | 1.0.0 | MIT | [standard text](../../THIRD_PARTY_NOTICES.md#npm-babel-plugin-react-compiler-1.0.0) | [npm](https://www.npmjs.com/package/babel-plugin-react-compiler/v/1.0.0) | ok |
| npm | babel-plugin-react-native-web | 0.21.4 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-babel-plugin-react-native-web-0.21.4) | [npm](https://www.npmjs.com/package/babel-plugin-react-native-web/v/0.21.4) | ok |
| npm | babel-plugin-syntax-hermes-parser | 0.36.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-babel-plugin-syntax-hermes-parser-0.36.0) | [npm](https://www.npmjs.com/package/babel-plugin-syntax-hermes-parser/v/0.36.0) | ok |
| npm | babel-plugin-transform-flow-enums | 0.0.2 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-babel-plugin-transform-flow-enums-0.0.2) | [npm](https://www.npmjs.com/package/babel-plugin-transform-flow-enums/v/0.0.2) | ok |
| npm | babel-preset-current-node-syntax | 1.2.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-babel-preset-current-node-syntax-1.2.0) | [npm](https://www.npmjs.com/package/babel-preset-current-node-syntax/v/1.2.0) | ok |
| npm | babel-preset-expo | 57.0.17 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-babel-preset-expo-57.0.17) | [npm](https://www.npmjs.com/package/babel-preset-expo/v/57.0.17) | ok |
| npm | babel-preset-jest | 29.6.3 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-babel-preset-jest-29.6.3) | [npm](https://www.npmjs.com/package/babel-preset-jest/v/29.6.3) | ok |
| npm | badgin | 1.2.3 | MIT | [standard text](../../THIRD_PARTY_NOTICES.md#npm-badgin-1.2.3) | [npm](https://www.npmjs.com/package/badgin/v/1.2.3) | ok |
| npm | balanced-match | 1.0.2 | MIT | [LICENSE.md](../../THIRD_PARTY_NOTICES.md#npm-balanced-match-1.0.2) | [npm](https://www.npmjs.com/package/balanced-match/v/1.0.2) | ok |
| npm | balanced-match | 4.0.4 | MIT | [LICENSE.md](../../THIRD_PARTY_NOTICES.md#npm-balanced-match-4.0.4) | [npm](https://www.npmjs.com/package/balanced-match/v/4.0.4) | ok |
| npm | barcode-detector | 3.2.2 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-barcode-detector-3.2.2) | [npm](https://www.npmjs.com/package/barcode-detector/v/3.2.2) | ok |
| npm | base64-js | 1.5.1 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-base64-js-1.5.1) | [npm](https://www.npmjs.com/package/base64-js/v/1.5.1) | ok |
| npm | baseline-browser-mapping | 2.11.26 | Apache-2.0 | [LICENSE.txt](../../THIRD_PARTY_NOTICES.md#npm-baseline-browser-mapping-2.11.26) | [npm](https://www.npmjs.com/package/baseline-browser-mapping/v/2.11.26) | ok |
| npm | big-integer | 1.6.52 | Unlicense | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-big-integer-1.6.52) | [npm](https://www.npmjs.com/package/big-integer/v/1.6.52) | ok |
| npm | boolbase | 1.0.0 | ISC | [standard text](../../THIRD_PARTY_NOTICES.md#npm-boolbase-1.0.0) | [npm](https://www.npmjs.com/package/boolbase/v/1.0.0) | ok |
| npm | bplist-creator | 0.1.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-bplist-creator-0.1.0) | [npm](https://www.npmjs.com/package/bplist-creator/v/0.1.0) | ok |
| npm | bplist-parser | 0.3.1 | MIT | [standard text](../../THIRD_PARTY_NOTICES.md#npm-bplist-parser-0.3.1) | [npm](https://www.npmjs.com/package/bplist-parser/v/0.3.1) | ok |
| npm | brace-expansion | 1.1.21 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-brace-expansion-1.1.21) | [npm](https://www.npmjs.com/package/brace-expansion/v/1.1.21) | ok |
| npm | brace-expansion | 5.1.6 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-brace-expansion-5.1.6) | [npm](https://www.npmjs.com/package/brace-expansion/v/5.1.6) | ok |
| npm | braces | 3.0.3 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-braces-3.0.3) | [npm](https://www.npmjs.com/package/braces/v/3.0.3) | ok |
| npm | browserslist | 4.29.1 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-browserslist-4.29.1) | [npm](https://www.npmjs.com/package/browserslist/v/4.29.1) | ok |
| npm | bser | 2.1.1 | Apache-2.0 | [standard text](../../THIRD_PARTY_NOTICES.md#npm-bser-2.1.1) | [npm](https://www.npmjs.com/package/bser/v/2.1.1) | ok |
| npm | buffer-from | 1.1.2 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-buffer-from-1.1.2) | [npm](https://www.npmjs.com/package/buffer-from/v/1.1.2) | ok |
| npm | bytes | 3.1.2 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-bytes-3.1.2) | [npm](https://www.npmjs.com/package/bytes/v/3.1.2) | ok |
| npm | callsites | 3.1.0 | MIT | [license](../../THIRD_PARTY_NOTICES.md#npm-callsites-3.1.0) | [npm](https://www.npmjs.com/package/callsites/v/3.1.0) | ok |
| npm | camelcase | 5.3.1 | MIT | [license](../../THIRD_PARTY_NOTICES.md#npm-camelcase-5.3.1) | [npm](https://www.npmjs.com/package/camelcase/v/5.3.1) | ok |
| npm | camelcase | 6.3.0 | MIT | [license](../../THIRD_PARTY_NOTICES.md#npm-camelcase-6.3.0) | [npm](https://www.npmjs.com/package/camelcase/v/6.3.0) | ok |
| npm | caniuse-lite | 1.0.30001812 | CC-BY-4.0 | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-caniuse-lite-1.0.30001812) | [npm](https://www.npmjs.com/package/caniuse-lite/v/1.0.30001812) | ok |
| npm | chalk | 2.4.2 | MIT | [license](../../THIRD_PARTY_NOTICES.md#npm-chalk-2.4.2) | [npm](https://www.npmjs.com/package/chalk/v/2.4.2) | ok |
| npm | chalk | 4.1.2 | MIT | [license](../../THIRD_PARTY_NOTICES.md#npm-chalk-4.1.2) | [npm](https://www.npmjs.com/package/chalk/v/4.1.2) | ok |
| npm | char-regex | 1.0.2 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-char-regex-1.0.2) | [npm](https://www.npmjs.com/package/char-regex/v/1.0.2) | ok |
| npm | chrome-launcher | 0.15.2 | Apache-2.0 | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-chrome-launcher-0.15.2) | [npm](https://www.npmjs.com/package/chrome-launcher/v/0.15.2) | ok |
| npm | chromium-edge-launcher | 0.3.0 | Apache-2.0 | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-chromium-edge-launcher-0.3.0) | [npm](https://www.npmjs.com/package/chromium-edge-launcher/v/0.3.0) | ok |
| npm | ci-info | 2.0.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-ci-info-2.0.0) | [npm](https://www.npmjs.com/package/ci-info/v/2.0.0) | ok |
| npm | ci-info | 3.9.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-ci-info-3.9.0) | [npm](https://www.npmjs.com/package/ci-info/v/3.9.0) | ok |
| npm | cjs-module-lexer | 1.4.3 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-cjs-module-lexer-1.4.3) | [npm](https://www.npmjs.com/package/cjs-module-lexer/v/1.4.3) | ok |
| npm | cli-cursor | 2.1.0 | MIT | [license](../../THIRD_PARTY_NOTICES.md#npm-cli-cursor-2.1.0) | [npm](https://www.npmjs.com/package/cli-cursor/v/2.1.0) | ok |
| npm | cli-spinners | 2.9.2 | MIT | [license](../../THIRD_PARTY_NOTICES.md#npm-cli-spinners-2.9.2) | [npm](https://www.npmjs.com/package/cli-spinners/v/2.9.2) | ok |
| npm | client-only | 0.0.1 | MIT | [standard text](../../THIRD_PARTY_NOTICES.md#npm-client-only-0.0.1) | [npm](https://www.npmjs.com/package/client-only/v/0.0.1) | ok |
| npm | cliui | 8.0.1 | ISC | [LICENSE.txt](../../THIRD_PARTY_NOTICES.md#npm-cliui-8.0.1) | [npm](https://www.npmjs.com/package/cliui/v/8.0.1) | ok |
| npm | clone | 1.0.4 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-clone-1.0.4) | [npm](https://www.npmjs.com/package/clone/v/1.0.4) | ok |
| npm | co | 4.6.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-co-4.6.0) | [npm](https://www.npmjs.com/package/co/v/4.6.0) | ok |
| npm | collect-v8-coverage | 1.0.3 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-collect-v8-coverage-1.0.3) | [npm](https://www.npmjs.com/package/collect-v8-coverage/v/1.0.3) | ok |
| npm | color-convert | 1.9.3 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-color-convert-1.9.3) | [npm](https://www.npmjs.com/package/color-convert/v/1.9.3) | ok |
| npm | color-convert | 2.0.1 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-color-convert-2.0.1) | [npm](https://www.npmjs.com/package/color-convert/v/2.0.1) | ok |
| npm | color-name | 1.1.3 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-color-name-1.1.3) | [npm](https://www.npmjs.com/package/color-name/v/1.1.3) | ok |
| npm | color-name | 1.1.4 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-color-name-1.1.4) | [npm](https://www.npmjs.com/package/color-name/v/1.1.4) | ok |
| npm | color-string | 1.9.1 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-color-string-1.9.1) | [npm](https://www.npmjs.com/package/color-string/v/1.9.1) | ok |
| npm | color | 4.2.3 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-color-4.2.3) | [npm](https://www.npmjs.com/package/color/v/4.2.3) | ok |
| npm | commander | 12.1.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-commander-12.1.0) | [npm](https://www.npmjs.com/package/commander/v/12.1.0) | ok |
| npm | commander | 2.20.3 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-commander-2.20.3) | [npm](https://www.npmjs.com/package/commander/v/2.20.3) | ok |
| npm | commander | 7.2.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-commander-7.2.0) | [npm](https://www.npmjs.com/package/commander/v/7.2.0) | ok |
| npm | compressible | 2.0.18 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-compressible-2.0.18) | [npm](https://www.npmjs.com/package/compressible/v/2.0.18) | ok |
| npm | compression | 1.8.2 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-compression-1.8.2) | [npm](https://www.npmjs.com/package/compression/v/1.8.2) | ok |
| npm | concat-map | 0.0.1 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-concat-map-0.0.1) | [npm](https://www.npmjs.com/package/concat-map/v/0.0.1) | ok |
| npm | connect | 3.7.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-connect-3.7.0) | [npm](https://www.npmjs.com/package/connect/v/3.7.0) | ok |
| npm | content-type | 2.1.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-content-type-2.1.0) | [npm](https://www.npmjs.com/package/content-type/v/2.1.0) | ok |
| npm | convert-source-map | 2.0.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-convert-source-map-2.0.0) | [npm](https://www.npmjs.com/package/convert-source-map/v/2.0.0) | ok |
| npm | core-js-compat | 3.50.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-core-js-compat-3.50.0) | [npm](https://www.npmjs.com/package/core-js-compat/v/3.50.0) | ok |
| npm | create-jest | 29.7.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-create-jest-29.7.0) | [npm](https://www.npmjs.com/package/create-jest/v/29.7.0) | ok |
| npm | cross-spawn | 7.1.2 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-cross-spawn-7.1.2) | [npm](https://www.npmjs.com/package/cross-spawn/v/7.1.2) | ok |
| npm | css-select | 5.2.2 | BSD-2-Clause | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-css-select-5.2.2) | [npm](https://www.npmjs.com/package/css-select/v/5.2.2) | ok |
| npm | css-tree | 1.1.3 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-css-tree-1.1.3) | [npm](https://www.npmjs.com/package/css-tree/v/1.1.3) | ok |
| npm | css-what | 6.2.2 | BSD-2-Clause | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-css-what-6.2.2) | [npm](https://www.npmjs.com/package/css-what/v/6.2.2) | ok |
| npm | csstype | 3.2.3 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-csstype-3.2.3) | [npm](https://www.npmjs.com/package/csstype/v/3.2.3) | ok |
| npm | debug | 2.6.9 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-debug-2.6.9) | [npm](https://www.npmjs.com/package/debug/v/2.6.9) | ok |
| npm | debug | 3.2.7 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-debug-3.2.7) | [npm](https://www.npmjs.com/package/debug/v/3.2.7) | ok |
| npm | debug | 4.4.3 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-debug-4.4.3) | [npm](https://www.npmjs.com/package/debug/v/4.4.3) | ok |
| npm | decode-uri-component | 0.2.2 | MIT | [license](../../THIRD_PARTY_NOTICES.md#npm-decode-uri-component-0.2.2) | [npm](https://www.npmjs.com/package/decode-uri-component/v/0.2.2) | ok |
| npm | dedent | 1.7.2 | MIT | [LICENSE.md](../../THIRD_PARTY_NOTICES.md#npm-dedent-1.7.2) | [npm](https://www.npmjs.com/package/dedent/v/1.7.2) | ok |
| npm | deepmerge | 4.3.1 | MIT | [license.txt](../../THIRD_PARTY_NOTICES.md#npm-deepmerge-4.3.1) | [npm](https://www.npmjs.com/package/deepmerge/v/4.3.1) | ok |
| npm | defaults | 1.0.4 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-defaults-1.0.4) | [npm](https://www.npmjs.com/package/defaults/v/1.0.4) | ok |
| npm | depd | 2.0.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-depd-2.0.0) | [npm](https://www.npmjs.com/package/depd/v/2.0.0) | ok |
| npm | destroy | 1.2.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-destroy-1.2.0) | [npm](https://www.npmjs.com/package/destroy/v/1.2.0) | ok |
| npm | detect-libc | 2.1.2 | Apache-2.0 | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-detect-libc-2.1.2) | [npm](https://www.npmjs.com/package/detect-libc/v/2.1.2) | ok |
| npm | detect-newline | 3.1.0 | MIT | [license](../../THIRD_PARTY_NOTICES.md#npm-detect-newline-3.1.0) | [npm](https://www.npmjs.com/package/detect-newline/v/3.1.0) | ok |
| npm | detect-node-es | 1.1.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-detect-node-es-1.1.0) | [npm](https://www.npmjs.com/package/detect-node-es/v/1.1.0) | ok |
| npm | diff-sequences | 29.6.3 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-diff-sequences-29.6.3) | [npm](https://www.npmjs.com/package/diff-sequences/v/29.6.3) | ok |
| npm | dnssd-advertise | 1.1.6 | MIT | [LICENSE.md](../../THIRD_PARTY_NOTICES.md#npm-dnssd-advertise-1.1.6) | [npm](https://www.npmjs.com/package/dnssd-advertise/v/1.1.6) | ok |
| npm | dom-serializer | 2.0.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-dom-serializer-2.0.0) | [npm](https://www.npmjs.com/package/dom-serializer/v/2.0.0) | ok |
| npm | domelementtype | 2.3.0 | BSD-2-Clause | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-domelementtype-2.3.0) | [npm](https://www.npmjs.com/package/domelementtype/v/2.3.0) | ok |
| npm | domhandler | 5.0.3 | BSD-2-Clause | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-domhandler-5.0.3) | [npm](https://www.npmjs.com/package/domhandler/v/5.0.3) | ok |
| npm | domutils | 3.2.2 | BSD-2-Clause | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-domutils-3.2.2) | [npm](https://www.npmjs.com/package/domutils/v/3.2.2) | ok |
| npm | ee-first | 1.1.1 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-ee-first-1.1.1) | [npm](https://www.npmjs.com/package/ee-first/v/1.1.1) | ok |
| npm | electron-to-chromium | 1.5.439 | ISC | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-electron-to-chromium-1.5.439) | [npm](https://www.npmjs.com/package/electron-to-chromium/v/1.5.439) | ok |
| npm | emittery | 0.13.1 | MIT | [license](../../THIRD_PARTY_NOTICES.md#npm-emittery-0.13.1) | [npm](https://www.npmjs.com/package/emittery/v/0.13.1) | ok |
| npm | emoji-regex | 8.0.0 | MIT | [LICENSE-MIT.txt](../../THIRD_PARTY_NOTICES.md#npm-emoji-regex-8.0.0) | [npm](https://www.npmjs.com/package/emoji-regex/v/8.0.0) | ok |
| npm | encodeurl | 1.0.2 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-encodeurl-1.0.2) | [npm](https://www.npmjs.com/package/encodeurl/v/1.0.2) | ok |
| npm | encodeurl | 2.0.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-encodeurl-2.0.0) | [npm](https://www.npmjs.com/package/encodeurl/v/2.0.0) | ok |
| npm | entities | 4.5.0 | BSD-2-Clause | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-entities-4.5.0) | [npm](https://www.npmjs.com/package/entities/v/4.5.0) | ok |
| npm | error-ex | 1.3.4 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-error-ex-1.3.4) | [npm](https://www.npmjs.com/package/error-ex/v/1.3.4) | ok |
| npm | error-stack-parser | 2.1.4 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-error-stack-parser-2.1.4) | [npm](https://www.npmjs.com/package/error-stack-parser/v/2.1.4) | ok |
| npm | es-errors | 1.3.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-es-errors-1.3.0) | [npm](https://www.npmjs.com/package/es-errors/v/1.3.0) | ok |
| npm | escalade | 3.2.0 | MIT | [license](../../THIRD_PARTY_NOTICES.md#npm-escalade-3.2.0) | [npm](https://www.npmjs.com/package/escalade/v/3.2.0) | ok |
| npm | escape-html | 1.0.3 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-escape-html-1.0.3) | [npm](https://www.npmjs.com/package/escape-html/v/1.0.3) | ok |
| npm | escape-string-regexp | 1.0.5 | MIT | [license](../../THIRD_PARTY_NOTICES.md#npm-escape-string-regexp-1.0.5) | [npm](https://www.npmjs.com/package/escape-string-regexp/v/1.0.5) | ok |
| npm | escape-string-regexp | 2.0.0 | MIT | [license](../../THIRD_PARTY_NOTICES.md#npm-escape-string-regexp-2.0.0) | [npm](https://www.npmjs.com/package/escape-string-regexp/v/2.0.0) | ok |
| npm | escape-string-regexp | 4.0.0 | MIT | [license](../../THIRD_PARTY_NOTICES.md#npm-escape-string-regexp-4.0.0) | [npm](https://www.npmjs.com/package/escape-string-regexp/v/4.0.0) | ok |
| npm | esprima | 4.0.1 | BSD-2-Clause | [LICENSE.BSD](../../THIRD_PARTY_NOTICES.md#npm-esprima-4.0.1) | [npm](https://www.npmjs.com/package/esprima/v/4.0.1) | ok |
| npm | etag | 1.8.1 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-etag-1.8.1) | [npm](https://www.npmjs.com/package/etag/v/1.8.1) | ok |
| npm | event-target-shim | 5.0.1 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-event-target-shim-5.0.1) | [npm](https://www.npmjs.com/package/event-target-shim/v/5.0.1) | ok |
| npm | execa | 5.1.1 | MIT | [license](../../THIRD_PARTY_NOTICES.md#npm-execa-5.1.1) | [npm](https://www.npmjs.com/package/execa/v/5.1.1) | ok |
| npm | exit | 0.1.2 | MIT | [LICENSE-MIT](../../THIRD_PARTY_NOTICES.md#npm-exit-0.1.2) | [npm](https://www.npmjs.com/package/exit/v/0.1.2) | ok |
| npm | expect | 29.7.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-expect-29.7.0) | [npm](https://www.npmjs.com/package/expect/v/29.7.0) | ok |
| npm | expo-application | 57.0.3 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-expo-application-57.0.3) | [npm](https://www.npmjs.com/package/expo-application/v/57.0.3) | ok |
| npm | expo-asset | 57.0.22 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-expo-asset-57.0.22) | [npm](https://www.npmjs.com/package/expo-asset/v/57.0.22) | ok |
| npm | expo-build-properties | 57.0.24 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-expo-build-properties-57.0.24) | [npm](https://www.npmjs.com/package/expo-build-properties/v/57.0.24) | ok |
| npm | expo-camera | 57.0.6 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-expo-camera-57.0.6) | [npm](https://www.npmjs.com/package/expo-camera/v/57.0.6) | ok |
| npm | expo-clipboard | 57.0.2 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-expo-clipboard-57.0.2) | [npm](https://www.npmjs.com/package/expo-clipboard/v/57.0.2) | ok |
| npm | expo-constants | 57.0.25 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-expo-constants-57.0.25) | [npm](https://www.npmjs.com/package/expo-constants/v/57.0.25) | ok |
| npm | expo-crypto | 57.0.4 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-expo-crypto-57.0.4) | [npm](https://www.npmjs.com/package/expo-crypto/v/57.0.4) | ok |
| npm | expo-device | 57.0.2 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-expo-device-57.0.2) | [npm](https://www.npmjs.com/package/expo-device/v/57.0.2) | ok |
| npm | expo-file-system | 57.0.7 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-expo-file-system-57.0.7) | [npm](https://www.npmjs.com/package/expo-file-system/v/57.0.7) | ok |
| npm | expo-font | 57.0.4 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-expo-font-57.0.4) | [npm](https://www.npmjs.com/package/expo-font/v/57.0.4) | ok |
| npm | expo-glass-effect | 57.0.5 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-expo-glass-effect-57.0.5) | [npm](https://www.npmjs.com/package/expo-glass-effect/v/57.0.5) | ok |
| npm | expo-haptics | 57.0.3 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-expo-haptics-57.0.3) | [npm](https://www.npmjs.com/package/expo-haptics/v/57.0.3) | ok |
| npm | expo-image-loader | 57.0.1 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-expo-image-loader-57.0.1) | [npm](https://www.npmjs.com/package/expo-image-loader/v/57.0.1) | ok |
| npm | expo-image-manipulator | 57.0.23 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-expo-image-manipulator-57.0.23) | [npm](https://www.npmjs.com/package/expo-image-manipulator/v/57.0.23) | ok |
| npm | expo-image-picker | 57.0.22 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-expo-image-picker-57.0.22) | [npm](https://www.npmjs.com/package/expo-image-picker/v/57.0.22) | ok |
| npm | expo-keep-awake | 57.0.2 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-expo-keep-awake-57.0.2) | [npm](https://www.npmjs.com/package/expo-keep-awake/v/57.0.2) | ok |
| npm | expo-linear-gradient | 57.0.2 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-expo-linear-gradient-57.0.2) | [npm](https://www.npmjs.com/package/expo-linear-gradient/v/57.0.2) | ok |
| npm | expo-linking | 57.0.14 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-expo-linking-57.0.14) | [npm](https://www.npmjs.com/package/expo-linking/v/57.0.14) | ok |
| npm | expo-local-authentication | 57.0.3 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-expo-local-authentication-57.0.3) | [npm](https://www.npmjs.com/package/expo-local-authentication/v/57.0.3) | ok |
| npm | expo-modules-autolinking | 57.0.18 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-expo-modules-autolinking-57.0.18) | [npm](https://www.npmjs.com/package/expo-modules-autolinking/v/57.0.18) | ok |
| npm | expo-modules-core | 57.0.26 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-expo-modules-core-57.0.26) | [npm](https://www.npmjs.com/package/expo-modules-core/v/57.0.26) | ok |
| npm | expo-modules-jsi | 57.1.3 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-expo-modules-jsi-57.1.3) | [npm](https://www.npmjs.com/package/expo-modules-jsi/v/57.1.3) | ok |
| npm | expo-network | 57.0.3 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-expo-network-57.0.3) | [npm](https://www.npmjs.com/package/expo-network/v/57.0.3) | ok |
| npm | expo-notifications | 57.0.26 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-expo-notifications-57.0.26) | [npm](https://www.npmjs.com/package/expo-notifications/v/57.0.26) | ok |
| npm | expo-router | 57.0.32 | MIT | [standard text](../../THIRD_PARTY_NOTICES.md#npm-expo-router-57.0.32) | [npm](https://www.npmjs.com/package/expo-router/v/57.0.32) | ok |
| npm | expo-secure-store | 57.0.4 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-expo-secure-store-57.0.4) | [npm](https://www.npmjs.com/package/expo-secure-store/v/57.0.4) | ok |
| npm | expo-server | 57.0.3 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-expo-server-57.0.3) | [npm](https://www.npmjs.com/package/expo-server/v/57.0.3) | ok |
| npm | expo-splash-screen | 57.0.12 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-expo-splash-screen-57.0.12) | [npm](https://www.npmjs.com/package/expo-splash-screen/v/57.0.12) | ok |
| npm | expo-sqlite | 57.0.7 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-expo-sqlite-57.0.7) | [npm](https://www.npmjs.com/package/expo-sqlite/v/57.0.7) | ok |
| npm | expo-status-bar | 57.0.1 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-expo-status-bar-57.0.1) | [npm](https://www.npmjs.com/package/expo-status-bar/v/57.0.1) | ok |
| npm | expo-symbols | 57.0.3 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-expo-symbols-57.0.3) | [npm](https://www.npmjs.com/package/expo-symbols/v/57.0.3) | ok |
| npm | expo-system-ui | 57.0.4 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-expo-system-ui-57.0.4) | [npm](https://www.npmjs.com/package/expo-system-ui/v/57.0.4) | ok |
| npm | expo | 57.0.34 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-expo-57.0.34) | [npm](https://www.npmjs.com/package/expo/v/57.0.34) | ok |
| npm | exponential-backoff | 3.1.3 | Apache-2.0 | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-exponential-backoff-3.1.3) | [npm](https://www.npmjs.com/package/exponential-backoff/v/3.1.3) | ok |
| npm | fast-deep-equal | 3.1.3 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-fast-deep-equal-3.1.3) | [npm](https://www.npmjs.com/package/fast-deep-equal/v/3.1.3) | ok |
| npm | fast-json-stable-stringify | 2.1.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-fast-json-stable-stringify-2.1.0) | [npm](https://www.npmjs.com/package/fast-json-stable-stringify/v/2.1.0) | ok |
| npm | fb-dotslash | 0.5.8 | (MIT OR Apache-2.0) | [standard text](../../THIRD_PARTY_NOTICES.md#npm-fb-dotslash-0.5.8) | [npm](https://www.npmjs.com/package/fb-dotslash/v/0.5.8) | ok |
| npm | fb-watchman | 2.0.2 | Apache-2.0 | [standard text](../../THIRD_PARTY_NOTICES.md#npm-fb-watchman-2.0.2) | [npm](https://www.npmjs.com/package/fb-watchman/v/2.0.2) | ok |
| npm | fdir | 6.5.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-fdir-6.5.0) | [npm](https://www.npmjs.com/package/fdir/v/6.5.0) | ok |
| npm | fetch-nodeshim | 0.4.11 | MIT | [LICENSE.md](../../THIRD_PARTY_NOTICES.md#npm-fetch-nodeshim-0.4.11) | [npm](https://www.npmjs.com/package/fetch-nodeshim/v/0.4.11) | ok |
| npm | fill-range | 7.1.1 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-fill-range-7.1.1) | [npm](https://www.npmjs.com/package/fill-range/v/7.1.1) | ok |
| npm | filter-obj | 1.1.0 | MIT | [license](../../THIRD_PARTY_NOTICES.md#npm-filter-obj-1.1.0) | [npm](https://www.npmjs.com/package/filter-obj/v/1.1.0) | ok |
| npm | finalhandler | 1.1.2 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-finalhandler-1.1.2) | [npm](https://www.npmjs.com/package/finalhandler/v/1.1.2) | ok |
| npm | find-up | 4.1.0 | MIT | [license](../../THIRD_PARTY_NOTICES.md#npm-find-up-4.1.0) | [npm](https://www.npmjs.com/package/find-up/v/4.1.0) | ok |
| npm | flow-enums-runtime | 0.0.6 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-flow-enums-runtime-0.0.6) | [npm](https://www.npmjs.com/package/flow-enums-runtime/v/0.0.6) | ok |
| npm | fontfaceobserver | 2.3.0 | BSD-2-Clause | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-fontfaceobserver-2.3.0) | [npm](https://www.npmjs.com/package/fontfaceobserver/v/2.3.0) | ok |
| npm | fresh | 0.5.2 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-fresh-0.5.2) | [npm](https://www.npmjs.com/package/fresh/v/0.5.2) | ok |
| npm | fs.realpath | 1.0.0 | ISC | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-fs.realpath-1.0.0) | [npm](https://www.npmjs.com/package/fs.realpath/v/1.0.0) | ok |
| npm | fsevents | 2.3.3 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-fsevents-2.3.3) | [npm](https://www.npmjs.com/package/fsevents/v/2.3.3) | ok |
| npm | function-bind | 1.1.2 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-function-bind-1.1.2) | [npm](https://www.npmjs.com/package/function-bind/v/1.1.2) | ok |
| npm | gensync | 1.0.0-beta.2 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-gensync-1.0.0-beta.2) | [npm](https://www.npmjs.com/package/gensync/v/1.0.0-beta.2) | ok |
| npm | get-caller-file | 2.0.5 | ISC | [LICENSE.md](../../THIRD_PARTY_NOTICES.md#npm-get-caller-file-2.0.5) | [npm](https://www.npmjs.com/package/get-caller-file/v/2.0.5) | ok |
| npm | get-nonce | 1.0.1 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-get-nonce-1.0.1) | [npm](https://www.npmjs.com/package/get-nonce/v/1.0.1) | ok |
| npm | get-package-type | 0.1.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-get-package-type-0.1.0) | [npm](https://www.npmjs.com/package/get-package-type/v/0.1.0) | ok |
| npm | get-stream | 6.0.1 | MIT | [license](../../THIRD_PARTY_NOTICES.md#npm-get-stream-6.0.1) | [npm](https://www.npmjs.com/package/get-stream/v/6.0.1) | ok |
| npm | getenv | 2.0.0 | MIT | [LICENSE.md](../../THIRD_PARTY_NOTICES.md#npm-getenv-2.0.0) | [npm](https://www.npmjs.com/package/getenv/v/2.0.0) | ok |
| npm | glob | 14.0.6 | BlueOak-1.0.0 | [LICENSE.md](../../THIRD_PARTY_NOTICES.md#npm-glob-14.0.6) | [npm](https://www.npmjs.com/package/glob/v/14.0.6) | ok |
| npm | glob | 7.2.3 | ISC | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-glob-7.2.3) | [npm](https://www.npmjs.com/package/glob/v/7.2.3) | ok |
| npm | graceful-fs | 4.2.11 | ISC | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-graceful-fs-4.2.11) | [npm](https://www.npmjs.com/package/graceful-fs/v/4.2.11) | ok |
| npm | has-flag | 3.0.0 | MIT | [license](../../THIRD_PARTY_NOTICES.md#npm-has-flag-3.0.0) | [npm](https://www.npmjs.com/package/has-flag/v/3.0.0) | ok |
| npm | has-flag | 4.0.0 | MIT | [license](../../THIRD_PARTY_NOTICES.md#npm-has-flag-4.0.0) | [npm](https://www.npmjs.com/package/has-flag/v/4.0.0) | ok |
| npm | hasown | 2.0.4 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-hasown-2.0.4) | [npm](https://www.npmjs.com/package/hasown/v/2.0.4) | ok |
| npm | hermes-compiler | 250829098.0.17 | MIT | [standard text](../../THIRD_PARTY_NOTICES.md#npm-hermes-compiler-250829098.0.17) | [npm](https://www.npmjs.com/package/hermes-compiler/v/250829098.0.17) | ok |
| npm | hermes-estree | 0.35.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-hermes-estree-0.35.0) | [npm](https://www.npmjs.com/package/hermes-estree/v/0.35.0) | ok |
| npm | hermes-estree | 0.36.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-hermes-estree-0.36.0) | [npm](https://www.npmjs.com/package/hermes-estree/v/0.36.0) | ok |
| npm | hermes-estree | 0.36.1 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-hermes-estree-0.36.1) | [npm](https://www.npmjs.com/package/hermes-estree/v/0.36.1) | ok |
| npm | hermes-parser | 0.35.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-hermes-parser-0.35.0) | [npm](https://www.npmjs.com/package/hermes-parser/v/0.35.0) | ok |
| npm | hermes-parser | 0.36.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-hermes-parser-0.36.0) | [npm](https://www.npmjs.com/package/hermes-parser/v/0.36.0) | ok |
| npm | hermes-parser | 0.36.1 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-hermes-parser-0.36.1) | [npm](https://www.npmjs.com/package/hermes-parser/v/0.36.1) | ok |
| npm | hoist-non-react-statics | 3.3.2 | BSD-3-Clause | [LICENSE.md](../../THIRD_PARTY_NOTICES.md#npm-hoist-non-react-statics-3.3.2) | [npm](https://www.npmjs.com/package/hoist-non-react-statics/v/3.3.2) | ok |
| npm | hosted-git-info | 7.0.2 | ISC | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-hosted-git-info-7.0.2) | [npm](https://www.npmjs.com/package/hosted-git-info/v/7.0.2) | ok |
| npm | html-escaper | 2.0.2 | MIT | [LICENSE.txt](../../THIRD_PARTY_NOTICES.md#npm-html-escaper-2.0.2) | [npm](https://www.npmjs.com/package/html-escaper/v/2.0.2) | ok |
| npm | http-errors | 2.0.1 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-http-errors-2.0.1) | [npm](https://www.npmjs.com/package/http-errors/v/2.0.1) | ok |
| npm | https-proxy-agent | 7.0.6 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-https-proxy-agent-7.0.6) | [npm](https://www.npmjs.com/package/https-proxy-agent/v/7.0.6) | ok |
| npm | human-signals | 2.1.0 | Apache-2.0 | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-human-signals-2.1.0) | [npm](https://www.npmjs.com/package/human-signals/v/2.1.0) | ok |
| npm | ignore | 5.3.2 | MIT | [LICENSE-MIT](../../THIRD_PARTY_NOTICES.md#npm-ignore-5.3.2) | [npm](https://www.npmjs.com/package/ignore/v/5.3.2) | ok |
| npm | import-local | 3.2.0 | MIT | [license](../../THIRD_PARTY_NOTICES.md#npm-import-local-3.2.0) | [npm](https://www.npmjs.com/package/import-local/v/3.2.0) | ok |
| npm | imurmurhash | 0.1.4 | MIT | [standard text](../../THIRD_PARTY_NOTICES.md#npm-imurmurhash-0.1.4) | [npm](https://www.npmjs.com/package/imurmurhash/v/0.1.4) | ok |
| npm | indent-string | 4.0.0 | MIT | [license](../../THIRD_PARTY_NOTICES.md#npm-indent-string-4.0.0) | [npm](https://www.npmjs.com/package/indent-string/v/4.0.0) | ok |
| npm | inflight | 1.0.6 | ISC | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-inflight-1.0.6) | [npm](https://www.npmjs.com/package/inflight/v/1.0.6) | ok |
| npm | inherits | 2.0.4 | ISC | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-inherits-2.0.4) | [npm](https://www.npmjs.com/package/inherits/v/2.0.4) | ok |
| npm | invariant | 2.2.4 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-invariant-2.2.4) | [npm](https://www.npmjs.com/package/invariant/v/2.2.4) | ok |
| npm | is-arrayish | 0.2.1 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-is-arrayish-0.2.1) | [npm](https://www.npmjs.com/package/is-arrayish/v/0.2.1) | ok |
| npm | is-arrayish | 0.3.4 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-is-arrayish-0.3.4) | [npm](https://www.npmjs.com/package/is-arrayish/v/0.3.4) | ok |
| npm | is-core-module | 2.17.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-is-core-module-2.17.0) | [npm](https://www.npmjs.com/package/is-core-module/v/2.17.0) | ok |
| npm | is-docker | 2.2.1 | MIT | [license](../../THIRD_PARTY_NOTICES.md#npm-is-docker-2.2.1) | [npm](https://www.npmjs.com/package/is-docker/v/2.2.1) | ok |
| npm | is-fullwidth-code-point | 3.0.0 | MIT | [license](../../THIRD_PARTY_NOTICES.md#npm-is-fullwidth-code-point-3.0.0) | [npm](https://www.npmjs.com/package/is-fullwidth-code-point/v/3.0.0) | ok |
| npm | is-generator-fn | 2.1.0 | MIT | [license](../../THIRD_PARTY_NOTICES.md#npm-is-generator-fn-2.1.0) | [npm](https://www.npmjs.com/package/is-generator-fn/v/2.1.0) | ok |
| npm | is-number | 7.0.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-is-number-7.0.0) | [npm](https://www.npmjs.com/package/is-number/v/7.0.0) | ok |
| npm | is-stream | 2.0.1 | MIT | [license](../../THIRD_PARTY_NOTICES.md#npm-is-stream-2.0.1) | [npm](https://www.npmjs.com/package/is-stream/v/2.0.1) | ok |
| npm | is-wsl | 2.2.0 | MIT | [license](../../THIRD_PARTY_NOTICES.md#npm-is-wsl-2.2.0) | [npm](https://www.npmjs.com/package/is-wsl/v/2.2.0) | ok |
| npm | isexe | 2.0.0 | ISC | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-isexe-2.0.0) | [npm](https://www.npmjs.com/package/isexe/v/2.0.0) | ok |
| npm | istanbul-lib-coverage | 3.2.2 | BSD-3-Clause | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-istanbul-lib-coverage-3.2.2) | [npm](https://www.npmjs.com/package/istanbul-lib-coverage/v/3.2.2) | ok |
| npm | istanbul-lib-instrument | 5.2.1 | BSD-3-Clause | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-istanbul-lib-instrument-5.2.1) | [npm](https://www.npmjs.com/package/istanbul-lib-instrument/v/5.2.1) | ok |
| npm | istanbul-lib-instrument | 6.0.3 | BSD-3-Clause | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-istanbul-lib-instrument-6.0.3) | [npm](https://www.npmjs.com/package/istanbul-lib-instrument/v/6.0.3) | ok |
| npm | istanbul-lib-report | 3.0.1 | BSD-3-Clause | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-istanbul-lib-report-3.0.1) | [npm](https://www.npmjs.com/package/istanbul-lib-report/v/3.0.1) | ok |
| npm | istanbul-lib-source-maps | 4.0.1 | BSD-3-Clause | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-istanbul-lib-source-maps-4.0.1) | [npm](https://www.npmjs.com/package/istanbul-lib-source-maps/v/4.0.1) | ok |
| npm | istanbul-reports | 3.2.0 | BSD-3-Clause | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-istanbul-reports-3.2.0) | [npm](https://www.npmjs.com/package/istanbul-reports/v/3.2.0) | ok |
| npm | jest-changed-files | 29.7.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-jest-changed-files-29.7.0) | [npm](https://www.npmjs.com/package/jest-changed-files/v/29.7.0) | ok |
| npm | jest-circus | 29.7.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-jest-circus-29.7.0) | [npm](https://www.npmjs.com/package/jest-circus/v/29.7.0) | ok |
| npm | jest-cli | 29.7.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-jest-cli-29.7.0) | [npm](https://www.npmjs.com/package/jest-cli/v/29.7.0) | ok |
| npm | jest-config | 29.7.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-jest-config-29.7.0) | [npm](https://www.npmjs.com/package/jest-config/v/29.7.0) | ok |
| npm | jest-diff | 29.7.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-jest-diff-29.7.0) | [npm](https://www.npmjs.com/package/jest-diff/v/29.7.0) | ok |
| npm | jest-diff | 30.5.2 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-jest-diff-30.5.2) | [npm](https://www.npmjs.com/package/jest-diff/v/30.5.2) | ok |
| npm | jest-docblock | 29.7.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-jest-docblock-29.7.0) | [npm](https://www.npmjs.com/package/jest-docblock/v/29.7.0) | ok |
| npm | jest-each | 29.7.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-jest-each-29.7.0) | [npm](https://www.npmjs.com/package/jest-each/v/29.7.0) | ok |
| npm | jest-environment-node | 29.7.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-jest-environment-node-29.7.0) | [npm](https://www.npmjs.com/package/jest-environment-node/v/29.7.0) | ok |
| npm | jest-get-type | 29.6.3 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-jest-get-type-29.6.3) | [npm](https://www.npmjs.com/package/jest-get-type/v/29.6.3) | ok |
| npm | jest-haste-map | 29.7.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-jest-haste-map-29.7.0) | [npm](https://www.npmjs.com/package/jest-haste-map/v/29.7.0) | ok |
| npm | jest-leak-detector | 29.7.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-jest-leak-detector-29.7.0) | [npm](https://www.npmjs.com/package/jest-leak-detector/v/29.7.0) | ok |
| npm | jest-matcher-utils | 29.7.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-jest-matcher-utils-29.7.0) | [npm](https://www.npmjs.com/package/jest-matcher-utils/v/29.7.0) | ok |
| npm | jest-matcher-utils | 30.5.2 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-jest-matcher-utils-30.5.2) | [npm](https://www.npmjs.com/package/jest-matcher-utils/v/30.5.2) | ok |
| npm | jest-message-util | 29.7.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-jest-message-util-29.7.0) | [npm](https://www.npmjs.com/package/jest-message-util/v/29.7.0) | ok |
| npm | jest-mock | 29.7.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-jest-mock-29.7.0) | [npm](https://www.npmjs.com/package/jest-mock/v/29.7.0) | ok |
| npm | jest-pnp-resolver | 1.2.3 | MIT | [standard text](../../THIRD_PARTY_NOTICES.md#npm-jest-pnp-resolver-1.2.3) | [npm](https://www.npmjs.com/package/jest-pnp-resolver/v/1.2.3) | ok |
| npm | jest-regex-util | 29.6.3 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-jest-regex-util-29.6.3) | [npm](https://www.npmjs.com/package/jest-regex-util/v/29.6.3) | ok |
| npm | jest-resolve-dependencies | 29.7.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-jest-resolve-dependencies-29.7.0) | [npm](https://www.npmjs.com/package/jest-resolve-dependencies/v/29.7.0) | ok |
| npm | jest-resolve | 29.7.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-jest-resolve-29.7.0) | [npm](https://www.npmjs.com/package/jest-resolve/v/29.7.0) | ok |
| npm | jest-runner | 29.7.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-jest-runner-29.7.0) | [npm](https://www.npmjs.com/package/jest-runner/v/29.7.0) | ok |
| npm | jest-runtime | 29.7.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-jest-runtime-29.7.0) | [npm](https://www.npmjs.com/package/jest-runtime/v/29.7.0) | ok |
| npm | jest-snapshot | 29.7.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-jest-snapshot-29.7.0) | [npm](https://www.npmjs.com/package/jest-snapshot/v/29.7.0) | ok |
| npm | jest-util | 29.7.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-jest-util-29.7.0) | [npm](https://www.npmjs.com/package/jest-util/v/29.7.0) | ok |
| npm | jest-validate | 29.7.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-jest-validate-29.7.0) | [npm](https://www.npmjs.com/package/jest-validate/v/29.7.0) | ok |
| npm | jest-watcher | 29.7.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-jest-watcher-29.7.0) | [npm](https://www.npmjs.com/package/jest-watcher/v/29.7.0) | ok |
| npm | jest-worker | 29.7.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-jest-worker-29.7.0) | [npm](https://www.npmjs.com/package/jest-worker/v/29.7.0) | ok |
| npm | jest | 29.7.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-jest-29.7.0) | [npm](https://www.npmjs.com/package/jest/v/29.7.0) | ok |
| npm | jimp-compact | 0.16.1 | MIT | [standard text](../../THIRD_PARTY_NOTICES.md#npm-jimp-compact-0.16.1) | [npm](https://www.npmjs.com/package/jimp-compact/v/0.16.1) | ok |
| npm | js-tokens | 4.0.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-js-tokens-4.0.0) | [npm](https://www.npmjs.com/package/js-tokens/v/4.0.0) | ok |
| npm | js-yaml | 3.15.2 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-js-yaml-3.15.2) | [npm](https://www.npmjs.com/package/js-yaml/v/3.15.2) | ok |
| npm | js-yaml | 4.3.2 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-js-yaml-4.3.2) | [npm](https://www.npmjs.com/package/js-yaml/v/4.3.2) | ok |
| npm | jsc-safe-url | 0.2.4 | 0BSD | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-jsc-safe-url-0.2.4) | [npm](https://www.npmjs.com/package/jsc-safe-url/v/0.2.4) | ok |
| npm | jsesc | 3.1.0 | MIT | [LICENSE-MIT.txt](../../THIRD_PARTY_NOTICES.md#npm-jsesc-3.1.0) | [npm](https://www.npmjs.com/package/jsesc/v/3.1.0) | ok |
| npm | json-parse-even-better-errors | 2.3.1 | MIT | [LICENSE.md](../../THIRD_PARTY_NOTICES.md#npm-json-parse-even-better-errors-2.3.1) | [npm](https://www.npmjs.com/package/json-parse-even-better-errors/v/2.3.1) | ok |
| npm | json5 | 2.2.3 | MIT | [LICENSE.md](../../THIRD_PARTY_NOTICES.md#npm-json5-2.2.3) | [npm](https://www.npmjs.com/package/json5/v/2.2.3) | ok |
| npm | kleur | 3.0.3 | MIT | [license](../../THIRD_PARTY_NOTICES.md#npm-kleur-3.0.3) | [npm](https://www.npmjs.com/package/kleur/v/3.0.3) | ok |
| npm | lan-network | 0.2.1 | MIT | [LICENSE.md](../../THIRD_PARTY_NOTICES.md#npm-lan-network-0.2.1) | [npm](https://www.npmjs.com/package/lan-network/v/0.2.1) | ok |
| npm | leven | 3.1.0 | MIT | [license](../../THIRD_PARTY_NOTICES.md#npm-leven-3.1.0) | [npm](https://www.npmjs.com/package/leven/v/3.1.0) | ok |
| npm | lighthouse-logger | 1.4.2 | Apache-2.0 | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-lighthouse-logger-1.4.2) | [npm](https://www.npmjs.com/package/lighthouse-logger/v/1.4.2) | ok |
| npm | lightningcss-darwin-arm64 | 1.33.0 | MPL-2.0 | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-lightningcss-darwin-arm64-1.33.0) | [npm](https://www.npmjs.com/package/lightningcss-darwin-arm64/v/1.33.0) | ok |
| npm | lightningcss | 1.33.0 | MPL-2.0 | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-lightningcss-1.33.0) | [npm](https://www.npmjs.com/package/lightningcss/v/1.33.0) | ok |
| npm | lines-and-columns | 1.2.4 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-lines-and-columns-1.2.4) | [npm](https://www.npmjs.com/package/lines-and-columns/v/1.2.4) | ok |
| npm | locate-path | 5.0.0 | MIT | [license](../../THIRD_PARTY_NOTICES.md#npm-locate-path-5.0.0) | [npm](https://www.npmjs.com/package/locate-path/v/5.0.0) | ok |
| npm | lodash.debounce | 4.0.8 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-lodash.debounce-4.0.8) | [npm](https://www.npmjs.com/package/lodash.debounce/v/4.0.8) | ok |
| npm | lodash.throttle | 4.1.1 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-lodash.throttle-4.1.1) | [npm](https://www.npmjs.com/package/lodash.throttle/v/4.1.1) | ok |
| npm | log-symbols | 2.2.0 | MIT | [license](../../THIRD_PARTY_NOTICES.md#npm-log-symbols-2.2.0) | [npm](https://www.npmjs.com/package/log-symbols/v/2.2.0) | ok |
| npm | loose-envify | 1.4.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-loose-envify-1.4.0) | [npm](https://www.npmjs.com/package/loose-envify/v/1.4.0) | ok |
| npm | lru-cache | 10.4.3 | ISC | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-lru-cache-10.4.3) | [npm](https://www.npmjs.com/package/lru-cache/v/10.4.3) | ok |
| npm | lru-cache | 11.5.3 | BlueOak-1.0.0 | [LICENSE.md](../../THIRD_PARTY_NOTICES.md#npm-lru-cache-11.5.3) | [npm](https://www.npmjs.com/package/lru-cache/v/11.5.3) | ok |
| npm | lru-cache | 5.1.1 | ISC | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-lru-cache-5.1.1) | [npm](https://www.npmjs.com/package/lru-cache/v/5.1.1) | ok |
| npm | make-dir | 4.0.0 | MIT | [license](../../THIRD_PARTY_NOTICES.md#npm-make-dir-4.0.0) | [npm](https://www.npmjs.com/package/make-dir/v/4.0.0) | ok |
| npm | makeerror | 1.0.12 | BSD-3-Clause | [license](../../THIRD_PARTY_NOTICES.md#npm-makeerror-1.0.12) | [npm](https://www.npmjs.com/package/makeerror/v/1.0.12) | ok |
| npm | marky | 1.3.0 | Apache-2.0 | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-marky-1.3.0) | [npm](https://www.npmjs.com/package/marky/v/1.3.0) | ok |
| npm | mdn-data | 2.0.14 | CC0-1.0 | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-mdn-data-2.0.14) | [npm](https://www.npmjs.com/package/mdn-data/v/2.0.14) | ok |
| npm | memoize-one | 5.2.1 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-memoize-one-5.2.1) | [npm](https://www.npmjs.com/package/memoize-one/v/5.2.1) | ok |
| npm | merge-stream | 2.0.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-merge-stream-2.0.0) | [npm](https://www.npmjs.com/package/merge-stream/v/2.0.0) | ok |
| npm | metro-babel-transformer | 0.84.5 | MIT | [standard text](../../THIRD_PARTY_NOTICES.md#npm-metro-babel-transformer-0.84.5) | [npm](https://www.npmjs.com/package/metro-babel-transformer/v/0.84.5) | ok |
| npm | metro-cache-key | 0.84.5 | MIT | [standard text](../../THIRD_PARTY_NOTICES.md#npm-metro-cache-key-0.84.5) | [npm](https://www.npmjs.com/package/metro-cache-key/v/0.84.5) | ok |
| npm | metro-cache | 0.84.5 | MIT | [standard text](../../THIRD_PARTY_NOTICES.md#npm-metro-cache-0.84.5) | [npm](https://www.npmjs.com/package/metro-cache/v/0.84.5) | ok |
| npm | metro-config | 0.84.5 | MIT | [standard text](../../THIRD_PARTY_NOTICES.md#npm-metro-config-0.84.5) | [npm](https://www.npmjs.com/package/metro-config/v/0.84.5) | ok |
| npm | metro-core | 0.84.5 | MIT | [standard text](../../THIRD_PARTY_NOTICES.md#npm-metro-core-0.84.5) | [npm](https://www.npmjs.com/package/metro-core/v/0.84.5) | ok |
| npm | metro-file-map | 0.84.5 | MIT | [standard text](../../THIRD_PARTY_NOTICES.md#npm-metro-file-map-0.84.5) | [npm](https://www.npmjs.com/package/metro-file-map/v/0.84.5) | ok |
| npm | metro-minify-terser | 0.84.5 | MIT | [standard text](../../THIRD_PARTY_NOTICES.md#npm-metro-minify-terser-0.84.5) | [npm](https://www.npmjs.com/package/metro-minify-terser/v/0.84.5) | ok |
| npm | metro-resolver | 0.84.5 | MIT | [standard text](../../THIRD_PARTY_NOTICES.md#npm-metro-resolver-0.84.5) | [npm](https://www.npmjs.com/package/metro-resolver/v/0.84.5) | ok |
| npm | metro-runtime | 0.84.5 | MIT | [standard text](../../THIRD_PARTY_NOTICES.md#npm-metro-runtime-0.84.5) | [npm](https://www.npmjs.com/package/metro-runtime/v/0.84.5) | ok |
| npm | metro-source-map | 0.84.5 | MIT | [standard text](../../THIRD_PARTY_NOTICES.md#npm-metro-source-map-0.84.5) | [npm](https://www.npmjs.com/package/metro-source-map/v/0.84.5) | ok |
| npm | metro-symbolicate | 0.84.5 | MIT | [standard text](../../THIRD_PARTY_NOTICES.md#npm-metro-symbolicate-0.84.5) | [npm](https://www.npmjs.com/package/metro-symbolicate/v/0.84.5) | ok |
| npm | metro-transform-plugins | 0.84.5 | MIT | [standard text](../../THIRD_PARTY_NOTICES.md#npm-metro-transform-plugins-0.84.5) | [npm](https://www.npmjs.com/package/metro-transform-plugins/v/0.84.5) | ok |
| npm | metro-transform-worker | 0.84.5 | MIT | [standard text](../../THIRD_PARTY_NOTICES.md#npm-metro-transform-worker-0.84.5) | [npm](https://www.npmjs.com/package/metro-transform-worker/v/0.84.5) | ok |
| npm | metro | 0.84.5 | MIT | [standard text](../../THIRD_PARTY_NOTICES.md#npm-metro-0.84.5) | [npm](https://www.npmjs.com/package/metro/v/0.84.5) | ok |
| npm | micromatch | 4.0.8 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-micromatch-4.0.8) | [npm](https://www.npmjs.com/package/micromatch/v/4.0.8) | ok |
| npm | mime-db | 1.52.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-mime-db-1.52.0) | [npm](https://www.npmjs.com/package/mime-db/v/1.52.0) | ok |
| npm | mime-db | 1.54.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-mime-db-1.54.0) | [npm](https://www.npmjs.com/package/mime-db/v/1.54.0) | ok |
| npm | mime-types | 2.1.35 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-mime-types-2.1.35) | [npm](https://www.npmjs.com/package/mime-types/v/2.1.35) | ok |
| npm | mime-types | 3.0.2 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-mime-types-3.0.2) | [npm](https://www.npmjs.com/package/mime-types/v/3.0.2) | ok |
| npm | mime | 1.6.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-mime-1.6.0) | [npm](https://www.npmjs.com/package/mime/v/1.6.0) | ok |
| npm | mimic-fn | 1.2.0 | MIT | [license](../../THIRD_PARTY_NOTICES.md#npm-mimic-fn-1.2.0) | [npm](https://www.npmjs.com/package/mimic-fn/v/1.2.0) | ok |
| npm | mimic-fn | 2.1.0 | MIT | [license](../../THIRD_PARTY_NOTICES.md#npm-mimic-fn-2.1.0) | [npm](https://www.npmjs.com/package/mimic-fn/v/2.1.0) | ok |
| npm | min-indent | 1.0.1 | MIT | [license](../../THIRD_PARTY_NOTICES.md#npm-min-indent-1.0.1) | [npm](https://www.npmjs.com/package/min-indent/v/1.0.1) | ok |
| npm | minimatch | 11.0.31 | BlueOak-1.0.0 | [LICENSE.md](../../THIRD_PARTY_NOTICES.md#npm-minimatch-11.0.31) | [npm](https://www.npmjs.com/package/minimatch/v/11.0.31) | ok |
| npm | minimatch | 3.1.5 | ISC | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-minimatch-3.1.5) | [npm](https://www.npmjs.com/package/minimatch/v/3.1.5) | ok |
| npm | minipass | 7.1.3 | BlueOak-1.0.0 | [LICENSE.md](../../THIRD_PARTY_NOTICES.md#npm-minipass-7.1.3) | [npm](https://www.npmjs.com/package/minipass/v/7.1.3) | ok |
| npm | mkdirp | 1.0.4 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-mkdirp-1.0.4) | [npm](https://www.npmjs.com/package/mkdirp/v/1.0.4) | ok |
| npm | ms | 2.0.0 | MIT | [license.md](../../THIRD_PARTY_NOTICES.md#npm-ms-2.0.0) | [npm](https://www.npmjs.com/package/ms/v/2.0.0) | ok |
| npm | ms | 2.1.3 | MIT | [license.md](../../THIRD_PARTY_NOTICES.md#npm-ms-2.1.3) | [npm](https://www.npmjs.com/package/ms/v/2.1.3) | ok |
| npm | multitars | 1.0.3 | MIT | [LICENSE.md](../../THIRD_PARTY_NOTICES.md#npm-multitars-1.0.3) | [npm](https://www.npmjs.com/package/multitars/v/1.0.3) | ok |
| npm | nanoid | 3.3.20 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-nanoid-3.3.20) | [npm](https://www.npmjs.com/package/nanoid/v/3.3.20) | ok |
| npm | natural-compare | 1.4.0 | MIT | [standard text](../../THIRD_PARTY_NOTICES.md#npm-natural-compare-1.4.0) | [npm](https://www.npmjs.com/package/natural-compare/v/1.4.0) | ok |
| npm | negotiator | 0.6.3 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-negotiator-0.6.3) | [npm](https://www.npmjs.com/package/negotiator/v/0.6.3) | ok |
| npm | negotiator | 0.6.4 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-negotiator-0.6.4) | [npm](https://www.npmjs.com/package/negotiator/v/0.6.4) | ok |
| npm | negotiator | 1.1.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-negotiator-1.1.0) | [npm](https://www.npmjs.com/package/negotiator/v/1.1.0) | ok |
| npm | node-forge | 1.6.0 | (BSD-3-Clause OR GPL-2.0) | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-node-forge-1.6.0) | [npm](https://www.npmjs.com/package/node-forge/v/1.6.0) | ok |
| npm | node-int64 | 0.4.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-node-int64-0.4.0) | [npm](https://www.npmjs.com/package/node-int64/v/0.4.0) | ok |
| npm | node-releases | 2.0.57 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-node-releases-2.0.57) | [npm](https://www.npmjs.com/package/node-releases/v/2.0.57) | ok |
| npm | normalize-path | 3.0.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-normalize-path-3.0.0) | [npm](https://www.npmjs.com/package/normalize-path/v/3.0.0) | ok |
| npm | npm-package-arg | 11.0.3 | ISC | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-npm-package-arg-11.0.3) | [npm](https://www.npmjs.com/package/npm-package-arg/v/11.0.3) | ok |
| npm | npm-run-path | 4.0.1 | MIT | [license](../../THIRD_PARTY_NOTICES.md#npm-npm-run-path-4.0.1) | [npm](https://www.npmjs.com/package/npm-run-path/v/4.0.1) | ok |
| npm | nth-check | 2.1.1 | BSD-2-Clause | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-nth-check-2.1.1) | [npm](https://www.npmjs.com/package/nth-check/v/2.1.1) | ok |
| npm | nullthrows | 1.1.1 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-nullthrows-1.1.1) | [npm](https://www.npmjs.com/package/nullthrows/v/1.1.1) | ok |
| npm | ob1 | 0.84.5 | MIT | [standard text](../../THIRD_PARTY_NOTICES.md#npm-ob1-0.84.5) | [npm](https://www.npmjs.com/package/ob1/v/0.84.5) | ok |
| npm | on-finished | 2.3.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-on-finished-2.3.0) | [npm](https://www.npmjs.com/package/on-finished/v/2.3.0) | ok |
| npm | on-finished | 2.4.1 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-on-finished-2.4.1) | [npm](https://www.npmjs.com/package/on-finished/v/2.4.1) | ok |
| npm | on-headers | 1.1.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-on-headers-1.1.0) | [npm](https://www.npmjs.com/package/on-headers/v/1.1.0) | ok |
| npm | once | 1.4.0 | ISC | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-once-1.4.0) | [npm](https://www.npmjs.com/package/once/v/1.4.0) | ok |
| npm | onetime | 2.0.1 | MIT | [license](../../THIRD_PARTY_NOTICES.md#npm-onetime-2.0.1) | [npm](https://www.npmjs.com/package/onetime/v/2.0.1) | ok |
| npm | onetime | 5.1.2 | MIT | [license](../../THIRD_PARTY_NOTICES.md#npm-onetime-5.1.2) | [npm](https://www.npmjs.com/package/onetime/v/5.1.2) | ok |
| npm | open | 7.4.2 | MIT | [license](../../THIRD_PARTY_NOTICES.md#npm-open-7.4.2) | [npm](https://www.npmjs.com/package/open/v/7.4.2) | ok |
| npm | ora | 3.4.0 | MIT | [license](../../THIRD_PARTY_NOTICES.md#npm-ora-3.4.0) | [npm](https://www.npmjs.com/package/ora/v/3.4.0) | ok |
| npm | p-limit | 2.3.0 | MIT | [license](../../THIRD_PARTY_NOTICES.md#npm-p-limit-2.3.0) | [npm](https://www.npmjs.com/package/p-limit/v/2.3.0) | ok |
| npm | p-limit | 3.1.0 | MIT | [license](../../THIRD_PARTY_NOTICES.md#npm-p-limit-3.1.0) | [npm](https://www.npmjs.com/package/p-limit/v/3.1.0) | ok |
| npm | p-locate | 4.1.0 | MIT | [license](../../THIRD_PARTY_NOTICES.md#npm-p-locate-4.1.0) | [npm](https://www.npmjs.com/package/p-locate/v/4.1.0) | ok |
| npm | p-try | 2.2.0 | MIT | [license](../../THIRD_PARTY_NOTICES.md#npm-p-try-2.2.0) | [npm](https://www.npmjs.com/package/p-try/v/2.2.0) | ok |
| npm | parse-json | 5.2.0 | MIT | [license](../../THIRD_PARTY_NOTICES.md#npm-parse-json-5.2.0) | [npm](https://www.npmjs.com/package/parse-json/v/5.2.0) | ok |
| npm | parse-png | 2.1.0 | MIT | [license](../../THIRD_PARTY_NOTICES.md#npm-parse-png-2.1.0) | [npm](https://www.npmjs.com/package/parse-png/v/2.1.0) | ok |
| npm | parseurl | 1.3.3 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-parseurl-1.3.3) | [npm](https://www.npmjs.com/package/parseurl/v/1.3.3) | ok |
| npm | path-exists | 4.0.0 | MIT | [license](../../THIRD_PARTY_NOTICES.md#npm-path-exists-4.0.0) | [npm](https://www.npmjs.com/package/path-exists/v/4.0.0) | ok |
| npm | path-is-absolute | 1.0.1 | MIT | [license](../../THIRD_PARTY_NOTICES.md#npm-path-is-absolute-1.0.1) | [npm](https://www.npmjs.com/package/path-is-absolute/v/1.0.1) | ok |
| npm | path-key | 3.1.1 | MIT | [license](../../THIRD_PARTY_NOTICES.md#npm-path-key-3.1.1) | [npm](https://www.npmjs.com/package/path-key/v/3.1.1) | ok |
| npm | path-parse | 1.0.7 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-path-parse-1.0.7) | [npm](https://www.npmjs.com/package/path-parse/v/1.0.7) | ok |
| npm | path-scurry | 3.0.0 | BlueOak-1.0.0 | [LICENSE.md](../../THIRD_PARTY_NOTICES.md#npm-path-scurry-3.0.0) | [npm](https://www.npmjs.com/package/path-scurry/v/3.0.0) | ok |
| npm | picocolors | 1.1.1 | ISC | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-picocolors-1.1.1) | [npm](https://www.npmjs.com/package/picocolors/v/1.1.1) | ok |
| npm | picomatch | 2.3.2 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-picomatch-2.3.2) | [npm](https://www.npmjs.com/package/picomatch/v/2.3.2) | ok |
| npm | picomatch | 4.0.7 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-picomatch-4.0.7) | [npm](https://www.npmjs.com/package/picomatch/v/4.0.7) | ok |
| npm | pirates | 4.0.7 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-pirates-4.0.7) | [npm](https://www.npmjs.com/package/pirates/v/4.0.7) | ok |
| npm | pkg-dir | 4.2.0 | MIT | [license](../../THIRD_PARTY_NOTICES.md#npm-pkg-dir-4.2.0) | [npm](https://www.npmjs.com/package/pkg-dir/v/4.2.0) | ok |
| npm | plist | 3.1.1 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-plist-3.1.1) | [npm](https://www.npmjs.com/package/plist/v/3.1.1) | ok |
| npm | pngjs | 3.4.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-pngjs-3.4.0) | [npm](https://www.npmjs.com/package/pngjs/v/3.4.0) | ok |
| npm | postcss | 8.5.33 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-postcss-8.5.33) | [npm](https://www.npmjs.com/package/postcss/v/8.5.33) | ok |
| npm | pretty-format | 29.7.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-pretty-format-29.7.0) | [npm](https://www.npmjs.com/package/pretty-format/v/29.7.0) | ok |
| npm | pretty-format | 30.5.1 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-pretty-format-30.5.1) | [npm](https://www.npmjs.com/package/pretty-format/v/30.5.1) | ok |
| npm | proc-log | 4.2.0 | ISC | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-proc-log-4.2.0) | [npm](https://www.npmjs.com/package/proc-log/v/4.2.0) | ok |
| npm | progress | 2.0.3 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-progress-2.0.3) | [npm](https://www.npmjs.com/package/progress/v/2.0.3) | ok |
| npm | promise | 8.3.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-promise-8.3.0) | [npm](https://www.npmjs.com/package/promise/v/8.3.0) | ok |
| npm | prompts | 2.4.2 | MIT | [license](../../THIRD_PARTY_NOTICES.md#npm-prompts-2.4.2) | [npm](https://www.npmjs.com/package/prompts/v/2.4.2) | ok |
| npm | pure-rand | 6.1.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-pure-rand-6.1.0) | [npm](https://www.npmjs.com/package/pure-rand/v/6.1.0) | ok |
| npm | query-string | 7.1.3 | MIT | [license](../../THIRD_PARTY_NOTICES.md#npm-query-string-7.1.3) | [npm](https://www.npmjs.com/package/query-string/v/7.1.3) | ok |
| npm | range-parser | 1.2.1 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-range-parser-1.2.1) | [npm](https://www.npmjs.com/package/range-parser/v/1.2.1) | ok |
| npm | react-devtools-core | 6.1.5 | MIT | [standard text](../../THIRD_PARTY_NOTICES.md#npm-react-devtools-core-6.1.5) | [npm](https://www.npmjs.com/package/react-devtools-core/v/6.1.5) | ok |
| npm | react-dom | 19.2.3 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-react-dom-19.2.3) | [npm](https://www.npmjs.com/package/react-dom/v/19.2.3) | ok |
| npm | react-fast-compare | 3.2.2 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-react-fast-compare-3.2.2) | [npm](https://www.npmjs.com/package/react-fast-compare/v/3.2.2) | ok |
| npm | react-freeze | 1.0.4 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-react-freeze-1.0.4) | [npm](https://www.npmjs.com/package/react-freeze/v/1.0.4) | ok |
| npm | react-is | 16.13.1 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-react-is-16.13.1) | [npm](https://www.npmjs.com/package/react-is/v/16.13.1) | ok |
| npm | react-is | 18.3.1 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-react-is-18.3.1) | [npm](https://www.npmjs.com/package/react-is/v/18.3.1) | ok |
| npm | react-is | 19.3.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-react-is-19.3.0) | [npm](https://www.npmjs.com/package/react-is/v/19.3.0) | ok |
| npm | react-native-drawer-layout | 4.2.13 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-react-native-drawer-layout-4.2.13) | [npm](https://www.npmjs.com/package/react-native-drawer-layout/v/4.2.13) | ok |
| npm | react-native-gesture-handler | 2.32.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-react-native-gesture-handler-2.32.0) | [npm](https://www.npmjs.com/package/react-native-gesture-handler/v/2.32.0) | ok |
| npm | react-native-is-edge-to-edge | 1.3.1 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-react-native-is-edge-to-edge-1.3.1) | [npm](https://www.npmjs.com/package/react-native-is-edge-to-edge/v/1.3.1) | ok |
| npm | react-native-reanimated | 4.5.1 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-react-native-reanimated-4.5.1) | [npm](https://www.npmjs.com/package/react-native-reanimated/v/4.5.1) | ok |
| npm | react-native-safe-area-context | 5.7.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-react-native-safe-area-context-5.7.0) | [npm](https://www.npmjs.com/package/react-native-safe-area-context/v/5.7.0) | ok |
| npm | react-native-screens | 4.26.2 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-react-native-screens-4.26.2) | [npm](https://www.npmjs.com/package/react-native-screens/v/4.26.2) | ok |
| npm | react-native-svg | 15.15.4 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-react-native-svg-15.15.4) | [npm](https://www.npmjs.com/package/react-native-svg/v/15.15.4) | ok |
| npm | react-native-worklets | 0.10.1 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-react-native-worklets-0.10.1) | [npm](https://www.npmjs.com/package/react-native-worklets/v/0.10.1) | ok |
| npm | react-native | 0.86.3 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-react-native-0.86.3) | [npm](https://www.npmjs.com/package/react-native/v/0.86.3) | ok |
| npm | react-reconciler | 0.34.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-react-reconciler-0.34.0) | [npm](https://www.npmjs.com/package/react-reconciler/v/0.34.0) | ok |
| npm | react-refresh | 0.14.2 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-react-refresh-0.14.2) | [npm](https://www.npmjs.com/package/react-refresh/v/0.14.2) | ok |
| npm | react-remove-scroll-bar | 2.3.8 | MIT | [standard text](../../THIRD_PARTY_NOTICES.md#npm-react-remove-scroll-bar-2.3.8) | [npm](https://www.npmjs.com/package/react-remove-scroll-bar/v/2.3.8) | ok |
| npm | react-remove-scroll | 2.7.2 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-react-remove-scroll-2.7.2) | [npm](https://www.npmjs.com/package/react-remove-scroll/v/2.7.2) | ok |
| npm | react-style-singleton | 2.2.3 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-react-style-singleton-2.2.3) | [npm](https://www.npmjs.com/package/react-style-singleton/v/2.2.3) | ok |
| npm | react | 19.2.3 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-react-19.2.3) | [npm](https://www.npmjs.com/package/react/v/19.2.3) | ok |
| npm | redent | 3.0.0 | MIT | [license](../../THIRD_PARTY_NOTICES.md#npm-redent-3.0.0) | [npm](https://www.npmjs.com/package/redent/v/3.0.0) | ok |
| npm | regenerate-unicode-properties | 10.2.2 | MIT | [LICENSE-MIT.txt](../../THIRD_PARTY_NOTICES.md#npm-regenerate-unicode-properties-10.2.2) | [npm](https://www.npmjs.com/package/regenerate-unicode-properties/v/10.2.2) | ok |
| npm | regenerate | 1.4.2 | MIT | [LICENSE-MIT.txt](../../THIRD_PARTY_NOTICES.md#npm-regenerate-1.4.2) | [npm](https://www.npmjs.com/package/regenerate/v/1.4.2) | ok |
| npm | regenerator-runtime | 0.13.11 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-regenerator-runtime-0.13.11) | [npm](https://www.npmjs.com/package/regenerator-runtime/v/0.13.11) | ok |
| npm | regexpu-core | 6.4.0 | MIT | [LICENSE-MIT.txt](../../THIRD_PARTY_NOTICES.md#npm-regexpu-core-6.4.0) | [npm](https://www.npmjs.com/package/regexpu-core/v/6.4.0) | ok |
| npm | regjsgen | 0.8.0 | MIT | [LICENSE-MIT.txt](../../THIRD_PARTY_NOTICES.md#npm-regjsgen-0.8.0) | [npm](https://www.npmjs.com/package/regjsgen/v/0.8.0) | ok |
| npm | regjsparser | 0.13.3 | BSD-2-Clause | [LICENSE.BSD](../../THIRD_PARTY_NOTICES.md#npm-regjsparser-0.13.3) | [npm](https://www.npmjs.com/package/regjsparser/v/0.13.3) | ok |
| npm | require-directory | 2.1.1 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-require-directory-2.1.1) | [npm](https://www.npmjs.com/package/require-directory/v/2.1.1) | ok |
| npm | resolve-cwd | 3.0.0 | MIT | [license](../../THIRD_PARTY_NOTICES.md#npm-resolve-cwd-3.0.0) | [npm](https://www.npmjs.com/package/resolve-cwd/v/3.0.0) | ok |
| npm | resolve-from | 5.0.0 | MIT | [license](../../THIRD_PARTY_NOTICES.md#npm-resolve-from-5.0.0) | [npm](https://www.npmjs.com/package/resolve-from/v/5.0.0) | ok |
| npm | resolve-workspace-root | 2.0.1 | MIT | [LICENSE.md](../../THIRD_PARTY_NOTICES.md#npm-resolve-workspace-root-2.0.1) | [npm](https://www.npmjs.com/package/resolve-workspace-root/v/2.0.1) | ok |
| npm | resolve.exports | 2.0.3 | MIT | [license](../../THIRD_PARTY_NOTICES.md#npm-resolve.exports-2.0.3) | [npm](https://www.npmjs.com/package/resolve.exports/v/2.0.3) | ok |
| npm | resolve | 1.22.12 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-resolve-1.22.12) | [npm](https://www.npmjs.com/package/resolve/v/1.22.12) | ok |
| npm | restore-cursor | 2.0.0 | MIT | [license](../../THIRD_PARTY_NOTICES.md#npm-restore-cursor-2.0.0) | [npm](https://www.npmjs.com/package/restore-cursor/v/2.0.0) | ok |
| npm | safe-buffer | 5.2.1 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-safe-buffer-5.2.1) | [npm](https://www.npmjs.com/package/safe-buffer/v/5.2.1) | ok |
| npm | sandbox-cli-detector | 0.2.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-sandbox-cli-detector-0.2.0) | [npm](https://www.npmjs.com/package/sandbox-cli-detector/v/0.2.0) | ok |
| npm | sax | 1.6.1 | BlueOak-1.0.0 | [LICENSE.md](../../THIRD_PARTY_NOTICES.md#npm-sax-1.6.1) | [npm](https://www.npmjs.com/package/sax/v/1.6.1) | ok |
| npm | scheduler | 0.27.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-scheduler-0.27.0) | [npm](https://www.npmjs.com/package/scheduler/v/0.27.0) | ok |
| npm | scheduler | 0.28.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-scheduler-0.28.0) | [npm](https://www.npmjs.com/package/scheduler/v/0.28.0) | ok |
| npm | semver | 6.3.2 | ISC | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-semver-6.3.2) | [npm](https://www.npmjs.com/package/semver/v/6.3.2) | ok |
| npm | semver | 7.8.6 | ISC | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-semver-7.8.6) | [npm](https://www.npmjs.com/package/semver/v/7.8.6) | ok |
| npm | send | 0.19.2 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-send-0.19.2) | [npm](https://www.npmjs.com/package/send/v/0.19.2) | ok |
| npm | serialize-error | 2.1.0 | MIT | [license](../../THIRD_PARTY_NOTICES.md#npm-serialize-error-2.1.0) | [npm](https://www.npmjs.com/package/serialize-error/v/2.1.0) | ok |
| npm | serve-static | 1.16.3 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-serve-static-1.16.3) | [npm](https://www.npmjs.com/package/serve-static/v/1.16.3) | ok |
| npm | server-only | 0.0.1 | MIT | [standard text](../../THIRD_PARTY_NOTICES.md#npm-server-only-0.0.1) | [npm](https://www.npmjs.com/package/server-only/v/0.0.1) | ok |
| npm | setprototypeof | 1.2.0 | ISC | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-setprototypeof-1.2.0) | [npm](https://www.npmjs.com/package/setprototypeof/v/1.2.0) | ok |
| npm | sf-symbols-typescript | 2.2.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-sf-symbols-typescript-2.2.0) | [npm](https://www.npmjs.com/package/sf-symbols-typescript/v/2.2.0) | ok |
| npm | shallowequal | 1.1.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-shallowequal-1.1.0) | [npm](https://www.npmjs.com/package/shallowequal/v/1.1.0) | ok |
| npm | shebang-command | 2.0.0 | MIT | [license](../../THIRD_PARTY_NOTICES.md#npm-shebang-command-2.0.0) | [npm](https://www.npmjs.com/package/shebang-command/v/2.0.0) | ok |
| npm | shebang-regex | 3.0.0 | MIT | [license](../../THIRD_PARTY_NOTICES.md#npm-shebang-regex-3.0.0) | [npm](https://www.npmjs.com/package/shebang-regex/v/3.0.0) | ok |
| npm | shell-quote | 1.12.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-shell-quote-1.12.0) | [npm](https://www.npmjs.com/package/shell-quote/v/1.12.0) | ok |
| npm | signal-exit | 3.0.7 | ISC | [LICENSE.txt](../../THIRD_PARTY_NOTICES.md#npm-signal-exit-3.0.7) | [npm](https://www.npmjs.com/package/signal-exit/v/3.0.7) | ok |
| npm | simple-plist | 1.3.1 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-simple-plist-1.3.1) | [npm](https://www.npmjs.com/package/simple-plist/v/1.3.1) | ok |
| npm | simple-swizzle | 0.2.4 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-simple-swizzle-0.2.4) | [npm](https://www.npmjs.com/package/simple-swizzle/v/0.2.4) | ok |
| npm | sisteransi | 1.0.5 | MIT | [license](../../THIRD_PARTY_NOTICES.md#npm-sisteransi-1.0.5) | [npm](https://www.npmjs.com/package/sisteransi/v/1.0.5) | ok |
| npm | slash | 3.0.0 | MIT | [license](../../THIRD_PARTY_NOTICES.md#npm-slash-3.0.0) | [npm](https://www.npmjs.com/package/slash/v/3.0.0) | ok |
| npm | slugify | 1.6.9 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-slugify-1.6.9) | [npm](https://www.npmjs.com/package/slugify/v/1.6.9) | ok |
| npm | source-map-js | 1.2.4 | BSD-3-Clause | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-source-map-js-1.2.4) | [npm](https://www.npmjs.com/package/source-map-js/v/1.2.4) | ok |
| npm | source-map-support | 0.5.13 | MIT | [LICENSE.md](../../THIRD_PARTY_NOTICES.md#npm-source-map-support-0.5.13) | [npm](https://www.npmjs.com/package/source-map-support/v/0.5.13) | ok |
| npm | source-map-support | 0.5.21 | MIT | [LICENSE.md](../../THIRD_PARTY_NOTICES.md#npm-source-map-support-0.5.21) | [npm](https://www.npmjs.com/package/source-map-support/v/0.5.21) | ok |
| npm | source-map | 0.5.7 | BSD-3-Clause | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-source-map-0.5.7) | [npm](https://www.npmjs.com/package/source-map/v/0.5.7) | ok |
| npm | source-map | 0.6.1 | BSD-3-Clause | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-source-map-0.6.1) | [npm](https://www.npmjs.com/package/source-map/v/0.6.1) | ok |
| npm | split-on-first | 1.1.0 | MIT | [license](../../THIRD_PARTY_NOTICES.md#npm-split-on-first-1.1.0) | [npm](https://www.npmjs.com/package/split-on-first/v/1.1.0) | ok |
| npm | sprintf-js | 1.0.3 | BSD-3-Clause | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-sprintf-js-1.0.3) | [npm](https://www.npmjs.com/package/sprintf-js/v/1.0.3) | ok |
| npm | stack-utils | 2.0.6 | MIT | [LICENSE.md](../../THIRD_PARTY_NOTICES.md#npm-stack-utils-2.0.6) | [npm](https://www.npmjs.com/package/stack-utils/v/2.0.6) | ok |
| npm | stackframe | 1.3.4 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-stackframe-1.3.4) | [npm](https://www.npmjs.com/package/stackframe/v/1.3.4) | ok |
| npm | stacktrace-parser | 0.1.11 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-stacktrace-parser-0.1.11) | [npm](https://www.npmjs.com/package/stacktrace-parser/v/0.1.11) | ok |
| npm | standard-navigation | 0.0.5 | MIT | [standard text](../../THIRD_PARTY_NOTICES.md#npm-standard-navigation-0.0.5) | [npm](https://www.npmjs.com/package/standard-navigation/v/0.0.5) | ok |
| npm | statuses | 1.5.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-statuses-1.5.0) | [npm](https://www.npmjs.com/package/statuses/v/1.5.0) | ok |
| npm | statuses | 2.0.2 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-statuses-2.0.2) | [npm](https://www.npmjs.com/package/statuses/v/2.0.2) | ok |
| npm | stream-buffers | 2.2.0 | Unlicense | [standard text](../../THIRD_PARTY_NOTICES.md#npm-stream-buffers-2.2.0) | [npm](https://www.npmjs.com/package/stream-buffers/v/2.2.0) | ok |
| npm | strict-uri-encode | 2.0.0 | MIT | [license](../../THIRD_PARTY_NOTICES.md#npm-strict-uri-encode-2.0.0) | [npm](https://www.npmjs.com/package/strict-uri-encode/v/2.0.0) | ok |
| npm | string-length | 4.0.2 | MIT | [license](../../THIRD_PARTY_NOTICES.md#npm-string-length-4.0.2) | [npm](https://www.npmjs.com/package/string-length/v/4.0.2) | ok |
| npm | string-width | 4.2.3 | MIT | [license](../../THIRD_PARTY_NOTICES.md#npm-string-width-4.2.3) | [npm](https://www.npmjs.com/package/string-width/v/4.2.3) | ok |
| npm | strip-ansi | 5.2.0 | MIT | [license](../../THIRD_PARTY_NOTICES.md#npm-strip-ansi-5.2.0) | [npm](https://www.npmjs.com/package/strip-ansi/v/5.2.0) | ok |
| npm | strip-ansi | 6.0.1 | MIT | [license](../../THIRD_PARTY_NOTICES.md#npm-strip-ansi-6.0.1) | [npm](https://www.npmjs.com/package/strip-ansi/v/6.0.1) | ok |
| npm | strip-bom | 4.0.0 | MIT | [license](../../THIRD_PARTY_NOTICES.md#npm-strip-bom-4.0.0) | [npm](https://www.npmjs.com/package/strip-bom/v/4.0.0) | ok |
| npm | strip-final-newline | 2.0.0 | MIT | [license](../../THIRD_PARTY_NOTICES.md#npm-strip-final-newline-2.0.0) | [npm](https://www.npmjs.com/package/strip-final-newline/v/2.0.0) | ok |
| npm | strip-indent | 3.0.0 | MIT | [license](../../THIRD_PARTY_NOTICES.md#npm-strip-indent-3.0.0) | [npm](https://www.npmjs.com/package/strip-indent/v/3.0.0) | ok |
| npm | strip-json-comments | 3.1.1 | MIT | [license](../../THIRD_PARTY_NOTICES.md#npm-strip-json-comments-3.1.1) | [npm](https://www.npmjs.com/package/strip-json-comments/v/3.1.1) | ok |
| npm | structured-headers | 0.4.1 | MIT | [standard text](../../THIRD_PARTY_NOTICES.md#npm-structured-headers-0.4.1) | [npm](https://www.npmjs.com/package/structured-headers/v/0.4.1) | ok |
| npm | supports-color | 5.5.0 | MIT | [license](../../THIRD_PARTY_NOTICES.md#npm-supports-color-5.5.0) | [npm](https://www.npmjs.com/package/supports-color/v/5.5.0) | ok |
| npm | supports-color | 7.2.0 | MIT | [license](../../THIRD_PARTY_NOTICES.md#npm-supports-color-7.2.0) | [npm](https://www.npmjs.com/package/supports-color/v/7.2.0) | ok |
| npm | supports-color | 8.1.1 | MIT | [license](../../THIRD_PARTY_NOTICES.md#npm-supports-color-8.1.1) | [npm](https://www.npmjs.com/package/supports-color/v/8.1.1) | ok |
| npm | supports-hyperlinks | 2.3.0 | MIT | [license](../../THIRD_PARTY_NOTICES.md#npm-supports-hyperlinks-2.3.0) | [npm](https://www.npmjs.com/package/supports-hyperlinks/v/2.3.0) | ok |
| npm | supports-preserve-symlinks-flag | 1.0.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-supports-preserve-symlinks-flag-1.0.0) | [npm](https://www.npmjs.com/package/supports-preserve-symlinks-flag/v/1.0.0) | ok |
| npm | tagged-tag | 1.0.0 | MIT | [license](../../THIRD_PARTY_NOTICES.md#npm-tagged-tag-1.0.0) | [npm](https://www.npmjs.com/package/tagged-tag/v/1.0.0) | ok |
| npm | terminal-link | 2.1.1 | MIT | [license](../../THIRD_PARTY_NOTICES.md#npm-terminal-link-2.1.1) | [npm](https://www.npmjs.com/package/terminal-link/v/2.1.1) | ok |
| npm | terser | 5.51.4 | BSD-2-Clause | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-terser-5.51.4) | [npm](https://www.npmjs.com/package/terser/v/5.51.4) | ok |
| npm | test-exclude | 6.0.0 | ISC | [LICENSE.txt](../../THIRD_PARTY_NOTICES.md#npm-test-exclude-6.0.0) | [npm](https://www.npmjs.com/package/test-exclude/v/6.0.0) | ok |
| npm | test-renderer | 1.3.0 | MIT | [standard text](../../THIRD_PARTY_NOTICES.md#npm-test-renderer-1.3.0) | [npm](https://www.npmjs.com/package/test-renderer/v/1.3.0) | ok |
| npm | throat | 5.0.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-throat-5.0.0) | [npm](https://www.npmjs.com/package/throat/v/5.0.0) | ok |
| npm | tinyglobby | 0.2.17 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-tinyglobby-0.2.17) | [npm](https://www.npmjs.com/package/tinyglobby/v/0.2.17) | ok |
| npm | tmpl | 1.0.5 | BSD-3-Clause | [license](../../THIRD_PARTY_NOTICES.md#npm-tmpl-1.0.5) | [npm](https://www.npmjs.com/package/tmpl/v/1.0.5) | ok |
| npm | to-regex-range | 5.0.1 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-to-regex-range-5.0.1) | [npm](https://www.npmjs.com/package/to-regex-range/v/5.0.1) | ok |
| npm | toidentifier | 1.0.1 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-toidentifier-1.0.1) | [npm](https://www.npmjs.com/package/toidentifier/v/1.0.1) | ok |
| npm | toqr | 0.1.1 | MIT | [LICENSE.md](../../THIRD_PARTY_NOTICES.md#npm-toqr-0.1.1) | [npm](https://www.npmjs.com/package/toqr/v/0.1.1) | ok |
| npm | tslib | 2.8.1 | 0BSD | [LICENSE.txt](../../THIRD_PARTY_NOTICES.md#npm-tslib-2.8.1) | [npm](https://www.npmjs.com/package/tslib/v/2.8.1) | ok |
| npm | type-detect | 4.0.8 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-type-detect-4.0.8) | [npm](https://www.npmjs.com/package/type-detect/v/4.0.8) | ok |
| npm | type-fest | 0.21.3 | (MIT OR CC0-1.0) | [license](../../THIRD_PARTY_NOTICES.md#npm-type-fest-0.21.3) | [npm](https://www.npmjs.com/package/type-fest/v/0.21.3) | ok |
| npm | type-fest | 0.7.1 | (MIT OR CC0-1.0) | [license](../../THIRD_PARTY_NOTICES.md#npm-type-fest-0.7.1) | [npm](https://www.npmjs.com/package/type-fest/v/0.7.1) | ok |
| npm | type-fest | 5.10.0 | (MIT OR CC0-1.0) | [license-cc0](../../THIRD_PARTY_NOTICES.md#npm-type-fest-5.10.0) | [npm](https://www.npmjs.com/package/type-fest/v/5.10.0) | ok |
| npm | typescript | 6.0.3 | Apache-2.0 | [LICENSE.txt](../../THIRD_PARTY_NOTICES.md#npm-typescript-6.0.3) | [npm](https://www.npmjs.com/package/typescript/v/6.0.3) | ok |
| npm | ua-parser-js | 0.7.42 | MIT | [license.md](../../THIRD_PARTY_NOTICES.md#npm-ua-parser-js-0.7.42) | [npm](https://www.npmjs.com/package/ua-parser-js/v/0.7.42) | ok |
| npm | undici-types | 7.24.6 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-undici-types-7.24.6) | [npm](https://www.npmjs.com/package/undici-types/v/7.24.6) | ok |
| npm | unicode-canonical-property-names-ecmascript | 2.0.1 | MIT | [LICENSE-MIT.txt](../../THIRD_PARTY_NOTICES.md#npm-unicode-canonical-property-names-ecmascript-2.0.1) | [npm](https://www.npmjs.com/package/unicode-canonical-property-names-ecmascript/v/2.0.1) | ok |
| npm | unicode-match-property-ecmascript | 2.0.0 | MIT | [LICENSE-MIT.txt](../../THIRD_PARTY_NOTICES.md#npm-unicode-match-property-ecmascript-2.0.0) | [npm](https://www.npmjs.com/package/unicode-match-property-ecmascript/v/2.0.0) | ok |
| npm | unicode-match-property-value-ecmascript | 2.2.1 | MIT | [LICENSE-MIT.txt](../../THIRD_PARTY_NOTICES.md#npm-unicode-match-property-value-ecmascript-2.2.1) | [npm](https://www.npmjs.com/package/unicode-match-property-value-ecmascript/v/2.2.1) | ok |
| npm | unicode-property-aliases-ecmascript | 2.2.0 | MIT | [LICENSE-MIT.txt](../../THIRD_PARTY_NOTICES.md#npm-unicode-property-aliases-ecmascript-2.2.0) | [npm](https://www.npmjs.com/package/unicode-property-aliases-ecmascript/v/2.2.0) | ok |
| npm | unpipe | 1.0.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-unpipe-1.0.0) | [npm](https://www.npmjs.com/package/unpipe/v/1.0.0) | ok |
| npm | update-browserslist-db | 1.3.3 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-update-browserslist-db-1.3.3) | [npm](https://www.npmjs.com/package/update-browserslist-db/v/1.3.3) | ok |
| npm | use-callback-ref | 1.3.3 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-use-callback-ref-1.3.3) | [npm](https://www.npmjs.com/package/use-callback-ref/v/1.3.3) | ok |
| npm | use-latest-callback | 0.2.6 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-use-latest-callback-0.2.6) | [npm](https://www.npmjs.com/package/use-latest-callback/v/0.2.6) | ok |
| npm | use-sidecar | 1.1.3 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-use-sidecar-1.1.3) | [npm](https://www.npmjs.com/package/use-sidecar/v/1.1.3) | ok |
| npm | utils-merge | 1.0.1 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-utils-merge-1.0.1) | [npm](https://www.npmjs.com/package/utils-merge/v/1.0.1) | ok |
| npm | v8-to-istanbul | 9.3.0 | ISC | [LICENSE.txt](../../THIRD_PARTY_NOTICES.md#npm-v8-to-istanbul-9.3.0) | [npm](https://www.npmjs.com/package/v8-to-istanbul/v/9.3.0) | ok |
| npm | validate-npm-package-name | 5.0.1 | ISC | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-validate-npm-package-name-5.0.1) | [npm](https://www.npmjs.com/package/validate-npm-package-name/v/5.0.1) | ok |
| npm | vary | 1.1.2 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-vary-1.1.2) | [npm](https://www.npmjs.com/package/vary/v/1.1.2) | ok |
| npm | vaul | 1.1.2 | MIT | [LICENSE.md](../../THIRD_PARTY_NOTICES.md#npm-vaul-1.1.2) | [npm](https://www.npmjs.com/package/vaul/v/1.1.2) | ok |
| npm | vlq | 1.0.1 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-vlq-1.0.1) | [npm](https://www.npmjs.com/package/vlq/v/1.0.1) | ok |
| npm | walker | 1.0.8 | Apache-2.0 | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-walker-1.0.8) | [npm](https://www.npmjs.com/package/walker/v/1.0.8) | ok |
| npm | warn-once | 0.1.1 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-warn-once-0.1.1) | [npm](https://www.npmjs.com/package/warn-once/v/0.1.1) | ok |
| npm | wcwidth | 1.0.1 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-wcwidth-1.0.1) | [npm](https://www.npmjs.com/package/wcwidth/v/1.0.1) | ok |
| npm | whatwg-fetch | 3.6.20 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-whatwg-fetch-3.6.20) | [npm](https://www.npmjs.com/package/whatwg-fetch/v/3.6.20) | ok |
| npm | whatwg-url-minimum | 0.1.2 | MIT | [LICENSE.md](../../THIRD_PARTY_NOTICES.md#npm-whatwg-url-minimum-0.1.2) | [npm](https://www.npmjs.com/package/whatwg-url-minimum/v/0.1.2) | ok |
| npm | which | 2.0.2 | ISC | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-which-2.0.2) | [npm](https://www.npmjs.com/package/which/v/2.0.2) | ok |
| npm | wrap-ansi | 7.0.0 | MIT | [license](../../THIRD_PARTY_NOTICES.md#npm-wrap-ansi-7.0.0) | [npm](https://www.npmjs.com/package/wrap-ansi/v/7.0.0) | ok |
| npm | wrappy | 1.0.2 | ISC | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-wrappy-1.0.2) | [npm](https://www.npmjs.com/package/wrappy/v/1.0.2) | ok |
| npm | write-file-atomic | 4.0.2 | ISC | [LICENSE.md](../../THIRD_PARTY_NOTICES.md#npm-write-file-atomic-4.0.2) | [npm](https://www.npmjs.com/package/write-file-atomic/v/4.0.2) | ok |
| npm | ws | 7.5.14 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-ws-7.5.14) | [npm](https://www.npmjs.com/package/ws/v/7.5.14) | ok |
| npm | ws | 8.23.1 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-ws-8.23.1) | [npm](https://www.npmjs.com/package/ws/v/8.23.1) | ok |
| npm | xcode | 4.0.0 | Apache-2.0 | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-xcode-4.0.0) | [npm](https://www.npmjs.com/package/xcode/v/4.0.0) | ok |
| npm | xml2js | 0.6.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-xml2js-0.6.0) | [npm](https://www.npmjs.com/package/xml2js/v/0.6.0) | ok |
| npm | xmlbuilder | 11.0.1 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-xmlbuilder-11.0.1) | [npm](https://www.npmjs.com/package/xmlbuilder/v/11.0.1) | ok |
| npm | xmlbuilder | 15.1.1 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-xmlbuilder-15.1.1) | [npm](https://www.npmjs.com/package/xmlbuilder/v/15.1.1) | ok |
| npm | y18n | 5.0.8 | ISC | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-y18n-5.0.8) | [npm](https://www.npmjs.com/package/y18n/v/5.0.8) | ok |
| npm | yallist | 3.1.1 | ISC | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-yallist-3.1.1) | [npm](https://www.npmjs.com/package/yallist/v/3.1.1) | ok |
| npm | yaml | 2.9.1 | ISC | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-yaml-2.9.1) | [npm](https://www.npmjs.com/package/yaml/v/2.9.1) | ok |
| npm | yargs-parser | 21.1.1 | ISC | [LICENSE.txt](../../THIRD_PARTY_NOTICES.md#npm-yargs-parser-21.1.1) | [npm](https://www.npmjs.com/package/yargs-parser/v/21.1.1) | ok |
| npm | yargs | 17.7.3 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-yargs-17.7.3) | [npm](https://www.npmjs.com/package/yargs/v/17.7.3) | ok |
| npm | yocto-queue | 0.1.0 | MIT | [license](../../THIRD_PARTY_NOTICES.md#npm-yocto-queue-0.1.0) | [npm](https://www.npmjs.com/package/yocto-queue/v/0.1.0) | ok |
| npm | zxing-wasm | 3.1.3 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-zxing-wasm-3.1.3) | [npm](https://www.npmjs.com/package/zxing-wasm/v/3.1.3) | ok |
<!-- /licenses:npm-2 -->

<!-- licenses:npm-3 -->
## npm: phone/core

| Ecosystem | Package | Version | Licence | Text | Upstream | Status |
| --- | --- | --- | --- | --- | --- | --- |
| npm | @noble/ciphers | 2.4.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@noble/ciphers-2.4.0) | [npm](https://www.npmjs.com/package/@noble/ciphers/v/2.4.0) | ok |
| npm | @noble/curves | 2.4.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@noble/curves-2.4.0) | [npm](https://www.npmjs.com/package/@noble/curves/v/2.4.0) | ok |
| npm | @noble/hashes | 2.4.0 | MIT | [LICENSE](../../THIRD_PARTY_NOTICES.md#npm-@noble/hashes-2.4.0) | [npm](https://www.npmjs.com/package/@noble/hashes/v/2.4.0) | ok |
<!-- /licenses:npm-3 -->
