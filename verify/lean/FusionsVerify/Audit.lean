import Lean
import FusionsVerify.Phase
import FusionsVerify.Routing
import FusionsVerify.Panel
import FusionsVerify.Budget

/-!
# Axiom audit

`#audit_proof thm` fails the build when `thm` depends on any axiom outside
Lean's three standard ones. An unfinished proof elaborates to the axiom
`sorryAx`, so a proof with a hole anywhere in its dependency cone cannot pass.
-/

open Lean Elab Command in
elab "#audit_proof " id:ident : command => do
  let name ← liftCoreM <| realizeGlobalConstNoOverloadWithInfo id
  let axioms ← collectAxioms name
  let allowed : List Name := [``propext, ``Classical.choice, ``Quot.sound]
  for a in axioms do
    unless allowed.contains a do
      throwError "audit failed: {name} depends on axiom {a}"

-- Phase derivation
#audit_proof Fusions.step_ok
#audit_proof Fusions.step_none_iff
#audit_proof Fusions.loopGo_gate
#audit_proof Fusions.loopGo_deny
#audit_proof Fusions.core_ok
#audit_proof Fusions.derive_iteration_le
#audit_proof Fusions.derive_done_lgtm
#audit_proof Fusions.derive_exhausted_not_lgtm
#audit_proof Fusions.derive_terminal_inert
#audit_proof Fusions.derive_gate_waiting
#audit_proof Fusions.derive_needsResume_sound
#audit_proof Fusions.derive_classified
#audit_proof Fusions.derive_failed_preserved
#audit_proof Fusions.core_gate_undecided
#audit_proof Fusions.approve_progress
#audit_proof Fusions.deny_stops
#audit_proof Fusions.witness_exhausted
#audit_proof Fusions.witness_done
-- Routing
#audit_proof Fusions.splitColon_some
#audit_proof Fusions.splitColon_none
#audit_proof Fusions.parseSpec_id
#audit_proof Fusions.parseSpec_exclusive
#audit_proof Fusions.parseSpec_provider
#audit_proof Fusions.parseSpec_model
#audit_proof Fusions.keyword_compat_alias
#audit_proof Fusions.keyword_constructor_none
#audit_proof Fusions.keyed_requires_explicit_prefix
#audit_proof Fusions.bare_keyed_provider_needs_model
#audit_proof Fusions.unknown_text_uses_registry
#audit_proof Fusions.subscription_never_keyed
#audit_proof Fusions.blank_endpoint_rejected
-- Panel and judge
#audit_proof Fusions.panel_ids_distinct
#audit_proof Fusions.panel_ids_first_available
#audit_proof Fusions.pick_free
#audit_proof Fusions.defaultPanel_none_iff
#audit_proof Fusions.defaultPanel_bounds
#audit_proof Fusions.defaultPanel_prefers_subscriptions
#audit_proof Fusions.judgeOrder_complete
#audit_proof Fusions.defaultJudge_none_iff
#audit_proof Fusions.defaultJudge_priority
#audit_proof Fusions.defaultJudge_prefers_claude
-- Budgets
#audit_proof Fusions.default_fusion_calls
#audit_proof Fusions.fusionCalls_mono
#audit_proof Fusions.composed_fusion_calls
#audit_proof Fusions.composed_fusion_calls_bounded
#audit_proof Fusions.varying_panel_pipeline_calls
#audit_proof Fusions.default_pipeline_calls
#audit_proof Fusions.default_time_budget
#audit_proof Fusions.iteration_within_budget
#audit_proof Fusions.panel_increment
#audit_proof Fusions.retry_increment
#audit_proof Fusions.split_overhead
#audit_proof Fusions.budget_perm
#audit_proof Fusions.review_increment
