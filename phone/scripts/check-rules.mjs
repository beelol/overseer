#!/usr/bin/env node
// Seed both disjoint rule suites, share one actual failing lint and one actual clean lint.
import { platformRule } from './check-platform-rule.mjs';
import { tokenRule } from './check-token-rule.mjs';
import { isMain, runRuleChecks } from './rule-check-runner.mjs';

if (isMain(import.meta.url)) await runRuleChecks([platformRule, tokenRule]);
