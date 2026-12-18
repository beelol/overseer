//! What route picking knows about each tool's models beyond the tool's own list
//! (`daemon/route-models.json`): a capability tier, the effort it runs a model at, and
//! the model's published rate. The models come from the tools (Codex `model/list`,
//! Claude Code's documented aliases, OpenCode's local list); this table never adds one.

use serde::Deserialize;
use std::cmp::Ordering;
use std::collections::BTreeMap;
use std::sync::OnceLock;

use crate::auto_select::{CapabilityTier, ExpectedCost};

const SOURCE: &str = include_str!("../route-models.json");

#[derive(Clone, Debug, Deserialize)]
pub struct Rate {
    pub input: f64,
    #[serde(default)]
    pub cached_input: Option<f64>,
    pub output: f64,
}

#[derive(Clone, Debug, Deserialize)]
pub struct ModelPrior {
    pub tier: CapabilityTier,
    pub effort: String,
    #[serde(default)]
    pub rate: Option<Rate>,
    /// Claude Code only: the documented alias for daily work (`sonnet`).
    #[serde(default)]
    pub recommended: bool,
}

#[derive(Debug, Deserialize)]
struct Generation {
    value: u32,
}

#[derive(Debug, Deserialize)]
pub struct Codex {
    min_gpt_generation: Generation,
    rate_unit_id: String,
    pub models: BTreeMap<String, ModelPrior>,
}

#[derive(Debug, Deserialize)]
pub struct Claude {
    rate_unit_id: String,
    pub aliases: BTreeMap<String, ModelPrior>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct OpenWeight {
    pub tier: CapabilityTier,
    #[serde(default)]
    pub needs_reasoning: bool,
}

#[derive(Debug, Deserialize)]
pub struct OpenCode {
    pub open_weight: BTreeMap<String, OpenWeight>,
}

#[derive(Debug, Deserialize)]
pub struct RouteModels {
    pub codex: Codex,
    pub claude: Claude,
    pub opencode: OpenCode,
}

/// The checked-in table. Its own tests keep it valid, so a bad edit fails the build's tests.
pub fn get() -> &'static RouteModels {
    static TABLE: OnceLock<RouteModels> = OnceLock::new();
    TABLE.get_or_init(|| serde_json::from_str(SOURCE).expect("daemon/route-models.json is valid"))
}

fn cost(unit: &str, rate: Option<&Rate>) -> Option<ExpectedCost> {
    rate.map(|rate| ExpectedCost { unit: unit.into(), input: rate.input,
        cached_input: rate.cached_input, output: rate.output })
}

impl Codex {
    /// The owner's rule: GPT models below generation 6 are never offered.
    /// `gpt-5.6-luna` is generation 5; a name without a generation number is not a GPT
    /// generation and the rule does not apply to it.
    pub fn below_minimum(&self, model: &str) -> bool {
        let Some(rest) = model.strip_prefix("gpt-") else { return false };
        let digits: String = rest.chars().take_while(char::is_ascii_digit).collect();
        digits.parse::<u32>().is_ok_and(|generation| generation < self.min_gpt_generation.value)
    }

    pub fn expected_cost(&self, model: &str) -> Option<ExpectedCost> {
        cost(&self.rate_unit_id, self.models.get(model).and_then(|prior| prior.rate.as_ref()))
    }
}

impl Claude {
    pub fn expected_cost(&self, alias: &str) -> Option<ExpectedCost> {
        cost(&self.rate_unit_id, self.aliases.get(alias).and_then(|prior| prior.rate.as_ref()))
    }
}

impl ExpectedCost {
    /// True when both rates are in the same published unit (one provider's own price list)
    /// and this one is lower: output first, then input, then cached input where both
    /// publish it. Prices in different units are never compared.
    pub fn cheaper_than(&self, other: &ExpectedCost) -> bool {
        if self.unit != other.unit {
            return false;
        }
        let order = |a: f64, b: f64| a.partial_cmp(&b).unwrap_or(Ordering::Equal);
        let cached = match (self.cached_input, other.cached_input) {
            (Some(a), Some(b)) => order(a, b),
            _ => Ordering::Equal,
        };
        order(self.output, other.output).then(order(self.input, other.input)).then(cached) == Ordering::Less
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_checked_in_table_is_valid_and_every_rate_is_positive() {
        let table = get();
        assert!(!table.codex.models.is_empty() && !table.claude.aliases.is_empty());
        for (name, prior) in table.codex.models.iter().chain(&table.claude.aliases) {
            assert!(matches!(prior.effort.as_str(), "low" | "medium" | "high" | "xhigh" | "max"), "{name}");
            let rate = prior.rate.as_ref().unwrap_or_else(|| panic!("{name} has a published rate"));
            assert!(rate.input > 0.0 && rate.output > 0.0, "{name}");
            assert!(rate.cached_input.is_none_or(|cached| cached > 0.0 && cached <= rate.input), "{name}");
        }
        assert_eq!(table.claude.aliases.values().filter(|prior| prior.recommended).count(), 1);
    }

    #[test]
    fn no_gpt_model_below_six_is_named_and_the_rule_reads_generations() {
        let codex = &get().codex;
        for model in codex.models.keys() {
            assert!(!codex.below_minimum(model), "{model} is below GPT 6");
        }
        for old in ["gpt-5.6-luna", "gpt-5.5", "gpt-5", "gpt-4.1"] {
            assert!(codex.below_minimum(old), "{old}");
        }
        for kept in ["gpt-6-luna", "gpt-6.1-sol", "gpt-6.2-astra", "gpt-7-sol", "gpt-10", "gpt-oss-120b", "gpt-daybreak-blue-latest", "codex-auto-review"] {
            assert!(!codex.below_minimum(kept), "{kept}");
        }
    }

    #[test]
    fn rates_compare_within_one_provider_only() {
        let codex = &get().codex;
        let luna = codex.expected_cost("gpt-6-luna").unwrap();
        let sol = codex.expected_cost("gpt-6.2-sol").unwrap();
        let old_sol = codex.expected_cost("gpt-6-sol").unwrap();
        assert!(luna.cheaper_than(&sol) && !sol.cheaper_than(&luna));
        assert!(sol.cheaper_than(&old_sol), "the same output and input rate, cheaper cached input");
        assert!(!codex.expected_cost("gpt-6.3-astra").unwrap().cheaper_than(&codex.expected_cost("gpt-6.2-astra").unwrap()), "equal rates are not cheaper");
        let haiku = get().claude.expected_cost("haiku").unwrap();
        assert!(!haiku.cheaper_than(&luna) && !luna.cheaper_than(&haiku), "credits and dollars never compare");
        assert!(codex.expected_cost("new-model").is_none());
    }
}
