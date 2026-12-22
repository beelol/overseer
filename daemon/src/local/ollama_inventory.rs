//! Ollama can proxy inference through the same loopback endpoint as local
//! weights. Reject those entries before they reach a picker or memory check.
use super::{canonical, derived_tag, model_from, Model};
use anyhow::Result;
use serde_json::Value;
use std::collections::BTreeSet;

/// Match only an explicit :cloud or :<variant>-cloud suffix. The model name,
/// repository or registry can legitimately contain the word "cloud".
pub(super) fn cloud_tag(name: &str) -> bool {
    let leaf = name.rsplit('/').next().unwrap_or_default();
    let Some((_, variant)) = leaf.rsplit_once(':') else {
        return false;
    };
    variant.eq_ignore_ascii_case("cloud") || variant.to_ascii_lowercase().ends_with("-cloud")
}

fn remote(metadata: &Value) -> bool {
    [metadata, &metadata["details"]].iter().any(|part| {
        ["remote_model", "remote_host"].iter().any(|field| {
            let value = &part[*field];
            !value.is_null() && value.as_str() != Some("")
        })
    })
}

fn references(metadata: &Value) -> impl Iterator<Item = &str> {
    [
        &metadata["name"],
        &metadata["model"],
        &metadata["details"]["parent_model"],
    ]
    .into_iter()
    .filter_map(Value::as_str)
    .filter(|v| !v.is_empty())
}

fn prohibited(metadata: &Value) -> bool {
    remote(metadata) || references(metadata).any(cloud_tag)
}

/// A copy may have a different tag with the same digest. A derived model can
/// have a new digest and only point at a parent. Propagate both relationships
/// to a fixed point, including chains whose entries arrived out of order.
pub(super) fn local_models(
    tags: &Value,
    mut show: impl FnMut(&str) -> Result<Value>,
) -> Vec<Model> {
    let mut denied = BTreeSet::new();
    let mut denied_digests = BTreeSet::new();
    let mut entries = Vec::new();
    for entry in tags["models"].as_array().into_iter().flatten() {
        let Some(name) = entry["name"].as_str().filter(|s| !s.is_empty()) else {
            continue;
        };
        let listed = name;
        let name = canonical(name);
        // Never query a known cloud reference, even for its details.
        let info = if prohibited(entry) {
            Value::Null
        } else {
            show(listed).unwrap_or(Value::Null)
        };
        let digest = entry["digest"].as_str().filter(|s| !s.is_empty());
        if !info.is_object() || !info["error"].is_null() || prohibited(&info) {
            denied.insert(name.clone());
        }
        let parents: Vec<_> = references(entry)
            .chain(references(&info))
            .map(canonical)
            .filter(|parent| parent != &name)
            .collect();
        entries.push((name, digest, parents, model_from(entry, &info)));
    }
    loop {
        let before = (denied.len(), denied_digests.len());
        for (name, digest, parents, _) in &entries {
            if denied.contains(name)
                || digest.is_some_and(|d| denied_digests.contains(d))
                || parents.iter().any(|p| denied.contains(p))
            {
                denied.insert(name.clone());
                if let Some(d) = digest {
                    denied_digests.insert(*d);
                }
            }
        }
        if before == (denied.len(), denied_digests.len()) {
            break;
        }
    }
    let mut local: Vec<_> = entries
        .into_iter()
        .filter_map(|(name, _, _, model)| (!denied.contains(&name)).then_some(model))
        .collect();
    link_context_copies(&mut local, tags);
    local
}

/// The MLX runner omits parent_model. Include the source manifest version
/// in our own tag so a later pull of the same model name cannot pick up stale
/// context settings and weights. Never infer a parent from the name alone.
fn mlx_version(entry: &Value) -> Option<&str> {
    let details = &entry["details"];
    if details["runner"] != "mlx" || details["format"] != "safetensors" {
        return None;
    }
    let digest = entry["digest"].as_str()?;
    let digest = digest.strip_prefix("sha256:").unwrap_or(digest);
    if digest.len() != 64 || !digest.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    Some(&digest[..16])
}

pub(super) fn context_name(tags: &Value, base: &str, context: u64) -> String {
    let name = derived_tag(base, context);
    let source = tags["models"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|m| m["name"] == base);
    match source.and_then(mlx_version) {
        Some(version) => format!("{name}-{version}"),
        None => name,
    }
}

fn link_context_copies(models: &mut [Model], tags: &Value) {
    let entries = tags["models"].as_array().into_iter().flatten();
    let versions: Vec<_> = entries
        .filter_map(|entry| {
            let name = entry["name"].as_str()?;
            let version = mlx_version(entry)?;
            models
                .iter()
                .any(|m| m.tag == name)
                .then_some((name, version))
        })
        .collect();
    for copy in models {
        let Some(ctx) = copy.configured_context else {
            continue;
        };
        if copy.base != copy.tag || !copy.tag.starts_with("overseer/") {
            continue;
        }
        for &(base, version) in &versions {
            if format!("{}-{version}", derived_tag(base, ctx)) == copy.tag {
                copy.base = base.to_string();
                break;
            }
        }
    }
}

/// A hidden remote alias must never be overwritten by creating a context tag.
pub(super) fn require_unused(tags: &Value, name: &str) -> Result<()> {
    let list = tags["models"]
        .as_array()
        .ok_or_else(|| anyhow::anyhow!("Ollama did not list installed models"))?;
    if list
        .iter()
        .any(|entry| references(entry).any(|tag| canonical(tag) == name))
    {
        anyhow::bail!("Ollama already has a different model with the requested context name");
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{local_models, require_unused};
    use serde_json::json;

    #[test]
    fn never_overwrite_an_unlisted_or_occupied_context_tag() {
        let tags = json!({"models":[{"name":"overseer/fixture:16k","remote_model":"other"}]});
        assert!(require_unused(&tags, "overseer/fixture:16k").is_err());
        assert!(require_unused(&serde_json::Value::Null, "overseer/fixture:16k").is_err());
        assert!(require_unused(&tags, "overseer/fixture:8k").is_ok());
    }

    #[test]
    fn cloud_markers_and_remote_metadata_never_become_local_models() {
        let list = json!({"models":[
            {"name":"cloud-guide/qwen:4b"},
            {"name":"research:cloudy"},
            {"name":"research:4b-cloud-optimized"},
            {"name":"copy:4b","remote_model":"upstream"},
            {"name":"remote:13b","remote_host":"fixture"},
            {"name":"model:cloud"},
            {"name":"namespace/model:4b-cloud"},
            {"name":"custom:4B-CLOUD"},
            {"name":"model:4b:cloud"},
            {"name":"quiet:latest"},
            {"name":"other:4b"},
            {"name":"unreadable:4b","capabilities":["tools"]},
            {"name":"local:4b", "remote_model":"", "remote_host":null}
        ]});
        let mut inspected = vec![];
        let local = local_models(&list, |tag| {
            inspected.push(tag.to_string());
            Ok(match tag {
                "quiet:latest" => json!({"remote_host":"fixture"}),
                "other:4b" => json!({"remote_model":"fixture"}),
                "unreadable:4b" => anyhow::bail!("model details missing"),
                _ => json!({"capabilities":["tools"]}),
            })
        });
        let names: Vec<_> = local.iter().map(|m| m.tag.as_str()).collect();
        assert_eq!(
            names,
            [
                "cloud-guide/qwen:4b",
                "research:cloudy",
                "research:4b-cloud-optimized",
                "local:4b"
            ]
        );
        assert_eq!(
            inspected.len(),
            7,
            "known remote tags must not trigger a show request"
        );
    }

    #[test]
    fn copies_and_derived_models_are_excluded_regardless_of_inventory_order() {
        let list = json!({"models":[
            {"name":"grandchild:4b","details":{"parent_model":"child"}},
            {"name":"friend:4b","digest":"fixture-same"},
            {"name":"child:latest"},
            {"name":"renamed:4b","digest":"fixture-same","remote_model":"fixture"},
            {"name":"copy:4b","model":"other:cloud"},
            {"name":"alias:4b","details":{"parent_model":"other:8b-cloud"}},
            {"name":"local:4b","digest":"fixture-distinct"},
            {"name":"local:16k","details":{"parent_model":"local:4b"}}
        ]});
        let local = local_models(&list, |tag| {
            Ok(if tag == "child:latest" {
                json!({"details":{"parent_model":"friend:4b"}})
            } else {
                json!({"capabilities":["tools"]})
            })
        });
        assert_eq!(
            local.iter().map(|m| m.tag.as_str()).collect::<Vec<_>>(),
            ["local:4b", "local:16k"]
        );
    }
}

#[cfg(test)]
mod context_tests {
    use super::local_models;
    use serde_json::json;

    #[test]
    fn a_context_copy_without_parent_metadata_stays_bound_to_its_weights() {
        let tag = "overseer/fixture-4b:16k-0123456789abcdef";
        let list = json!({"models":[
            {"name":tag,"details":{"format":"safetensors","runner":"mlx"}},
            {"name":"fixture:4b","digest":"0123456789abcdef".repeat(4),
             "details":{"format":"safetensors","runner":"mlx"}}
        ]});
        let load = |tags: &serde_json::Value| {
            local_models(tags, |key| {
                Ok(if key == tag {
                    json!({"parameters":"num_ctx 16384"})
                } else {
                    json!({})
                })
            })
        };
        assert_eq!(load(&list)[0].base, "fixture:4b");
        let mut changed = list;
        changed["models"][1]["digest"] = json!("ab".repeat(32));
        assert_eq!(load(&changed)[0].base, tag);
    }
}
