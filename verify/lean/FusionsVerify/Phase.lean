/-!
# Phase derivation of the durable plan → implement → review → fix run

Model of `deriveStateFromOutputs` (`src/engine.ts`). The engine stores no
session blob: every CLI call re-derives the run's phase, pending approval gate
and status from the rows smithers persisted. A wrong derivation strands a run or
reports a failed review as success, so this is the function the suite proves the
most about.

The model abstracts each persisted row to the facts the TypeScript reads:

* a synthesizer row is present or absent (`Bool`); a review row also carries
  `lgtm === true` (`Option Bool`);
* a gate row is absent (`undecided`), or present with `approved === true`
  (`approved`) or anything else (`denied`).

`verify/diff/lean_ts_diff.ts` checks this model against the real TypeScript on
random row sets, so the abstraction itself is tested, not assumed.
-/

namespace Fusions

inductive Gate where
  | undecided
  | approved
  | denied
  deriving DecidableEq, Repr

inductive Phase where
  | plan
  | implement
  | review
  | fix
  | done
  | stopped
  | exhausted
  deriving DecidableEq, Repr

/-- `TERMINAL_PHASES` / `isTerminalPhase`. -/
def Phase.terminal : Phase → Bool
  | .done => true
  | .stopped => true
  | .exhausted => true
  | _ => false

/-- An approval node of the pipeline: `plan-gate`, `impl-gate`, `review-k-gate`, `fix-k-gate`. -/
inductive GateId where
  | plan
  | impl
  | review (k : Nat)
  | fix (k : Nat)
  deriving DecidableEq, Repr

/-- Which persisted synthesizer row `EngineState.output` surfaces. -/
inductive Src where
  | none
  | plan
  | impl
  | review (k : Nat)
  | fix (k : Nat)
  deriving DecidableEq, Repr

/-- The rows of review→fix iteration `k`. -/
structure Iter where
  review : Option Bool
  reviewGate : Gate
  fix : Bool
  fixGate : Gate

/-- Every row `deriveStateFromOutputs` reads. -/
structure Outs where
  plan : Bool
  planGate : Gate
  impl : Bool
  implGate : Gate
  iters : Nat → Iter

/-- The phase-level result, before the lifecycle status is attached. -/
structure Core where
  phase : Phase
  gate : Option GateId
  iteration : Nat
  lgtm : Option Bool
  src : Src
  deriving DecidableEq, Repr

/-- One pass of the `for (let k = 0; k < MAX_REVIEW_ITERATIONS; k++)` body.
`none` means "fall through to iteration `k + 1`". -/
def step (i : Iter) (k : Nat) : Option Core :=
  match i.review with
  | none => some ⟨.review, none, k, none, if k = 0 then .impl else .fix (k - 1)⟩
  | some l =>
    match i.reviewGate with
    | .undecided => some ⟨.review, some (.review k), k, some l, .review k⟩
    | .denied => some ⟨.stopped, none, k, some l, .review k⟩
    | .approved =>
      if l then some ⟨.done, none, k, some true, .review k⟩
      else if i.fix then
        match i.fixGate with
        | .undecided => some ⟨.fix, some (.fix k), k, some false, .fix k⟩
        | .denied => some ⟨.stopped, none, k, some false, .fix k⟩
        | .approved => none
      else some ⟨.fix, none, k, some false, .review k⟩

/-- The result after the loop runs out: the review→fix budget is spent. -/
def exhaustedCore (max : Nat) : Core :=
  ⟨.exhausted, none, max, some false, if max = 0 then .none else .fix (max - 1)⟩

/-- The review→fix loop from iteration `k` with `fuel` iterations left. -/
def loopGo (it : Nat → Iter) (max : Nat) : Nat → Nat → Core
  | 0, _ => exhaustedCore max
  | fuel + 1, k =>
    match step (it k) k with
    | some c => c
    | none => loopGo it max fuel (k + 1)

def core (max : Nat) (o : Outs) : Core :=
  if o.plan then
    match o.planGate with
    | .undecided => ⟨.plan, some .plan, 0, none, .plan⟩
    | .denied => ⟨.stopped, none, 0, none, .plan⟩
    | .approved =>
      if o.impl then
        match o.implGate with
        | .undecided => ⟨.implement, some .impl, 0, none, .impl⟩
        | .denied => ⟨.stopped, none, 0, none, .impl⟩
        | .approved => loopGo o.iters max max 0
      else ⟨.implement, none, 0, none, .plan⟩
  else ⟨.plan, none, 0, none, .none⟩

/-- The smithers `RunStatus` union. -/
inductive Status where
  | running
  | finished
  | failed
  | cancelled
  | continued
  | waitingApproval
  | waitingEvent
  | waitingTimer
  deriving DecidableEq, Repr

/-- `isTerminalRunStatus`. -/
def terminalRun : Option Status → Bool
  | some .finished => true
  | some .failed => true
  | some .cancelled => true
  | _ => false

/-- `lifecycleStatus`. -/
def lifecycle (phase : Phase) (pending : Bool) (real : Option Status) : Status :=
  match real with
  | some .failed => .failed
  | some .cancelled => .cancelled
  | _ =>
    match phase with
    | .done => .finished
    | .exhausted => .finished
    | .stopped => real.getD .finished
    | _ =>
      if pending then .waitingApproval
      else
        match real with
        | some .finished => .finished
        | _ => .running

/-- The `EngineState` fields the model tracks. -/
structure State where
  status : Status
  phase : Phase
  gate : Option GateId
  needsResume : Bool
  iteration : Nat
  lgtm : Option Bool
  src : Src
  deriving DecidableEq, Repr

/-- The `mk` closure: attach `needsResume` and the lifecycle status. -/
def finish (real : Option Status) (c : Core) : State :=
  let needs := c.gate.isNone && !c.phase.terminal
  let dead := needs && terminalRun real
  { status := if dead then .failed else lifecycle c.phase c.gate.isSome real
    phase := c.phase
    gate := c.gate
    needsResume := if dead then false else needs
    iteration := c.iteration
    lgtm := c.lgtm
    src := c.src }

/-- `deriveStateFromOutputs` for a review budget of `max` iterations. -/
def derive (max : Nat) (real : Option Status) (o : Outs) : State :=
  finish real (core max o)

/-- `MAX_REVIEW_ITERATIONS` (`src/pipeline.ts`); pinned by `verify/smt/model_pins.json`. -/
def maxReviewIterations : Nat := 16

/-! ## One loop iteration -/

/-- Everything a non-falling-through iteration guarantees. -/
def StepOk (k : Nat) (c : Core) : Prop :=
  c.iteration = k ∧
  c.phase ≠ .exhausted ∧ c.phase ≠ .plan ∧ c.phase ≠ .implement ∧
  (c.phase = .done → c.lgtm = some true) ∧
  (c.phase.terminal = true → c.gate = none) ∧
  (c.phase = .fix → c.lgtm = some false) ∧
  (∀ g, c.gate = some g → g = .review k ∨ g = .fix k)

theorem step_ok {i : Iter} {k : Nat} {c : Core} (h : step i k = some c) : StepOk k c := by
  rcases i with ⟨r, rg, f, fg⟩
  cases r with
  | none =>
    simp [step] at h
    subst h
    simp [StepOk, Phase.terminal]
  | some l =>
    cases l <;> cases rg <;> cases f <;> cases fg <;> simp [step] at h <;>
      (subst h; simp [StepOk, Phase.terminal])

/-- An iteration falls through exactly when a non-LGTM review and its fix were both approved. -/
theorem step_none_iff (i : Iter) (k : Nat) :
    step i k = none ↔
      i.review = some false ∧ i.reviewGate = .approved ∧ i.fix = true ∧ i.fixGate = .approved := by
  rcases i with ⟨r, rg, f, fg⟩
  cases r with
  | none => simp [step]
  | some l => cases l <;> cases rg <;> cases f <;> cases fg <;> simp [step]

/-- A pending review gate is really undecided, and its review row exists. -/
theorem step_review_gate {i : Iter} {k : Nat} {c : Core}
    (h : step i k = some c) (hg : c.gate = some (.review k)) :
    i.reviewGate = .undecided ∧ ∃ l, i.review = some l := by
  rcases i with ⟨r, rg, f, fg⟩
  cases r with
  | none => simp [step] at h; subst h; simp at hg
  | some l =>
    cases l <;> cases rg <;> cases f <;> cases fg <;> simp [step] at h <;>
      (subst h; simp at hg) <;> simp

/-- A pending fix gate is really undecided, behind an approved non-LGTM review. -/
theorem step_fix_gate {i : Iter} {k : Nat} {c : Core}
    (h : step i k = some c) (hg : c.gate = some (.fix k)) :
    i.review = some false ∧ i.reviewGate = .approved ∧ i.fix = true ∧ i.fixGate = .undecided := by
  rcases i with ⟨r, rg, f, fg⟩
  cases r with
  | none => simp [step] at h; subst h; simp at hg
  | some l =>
    cases l <;> cases rg <;> cases f <;> cases fg <;> simp [step] at h <;>
      (subst h; simp at hg) <;> simp

theorem step_deny_review (l : Bool) (f : Bool) (fg : Gate) (k : Nat) :
    step ⟨some l, .denied, f, fg⟩ k = some ⟨.stopped, none, k, some l, .review k⟩ := by
  simp [step]

theorem step_deny_fix (k : Nat) :
    step ⟨some false, .approved, true, .denied⟩ k = some ⟨.stopped, none, k, some false, .fix k⟩ := by
  simp [step]

theorem step_approve_review (l : Bool) (f : Bool) (fg : Gate) (k : Nat) (c : Core)
    (h : step ⟨some l, .approved, f, fg⟩ k = some c) : c.gate ≠ some (.review k) := by
  cases l <;> cases f <;> cases fg <;> simp [step] at h <;> (subst h; simp)

theorem step_approve_fix (k : Nat) : step ⟨some false, .approved, true, .approved⟩ k = none := by
  simp [step]

/-! ## The loop -/

/-- Induction principle for the loop: a property of every non-falling-through
iteration in `[k, max)` and of the exhausted result holds of the loop's result. -/
theorem loopGo_inv (P : Core → Prop) (it : Nat → Iter) (max : Nat)
    (hex : P (exhaustedCore max)) :
    ∀ fuel k, k + fuel = max →
      (∀ j c, k ≤ j → j < max → step (it j) j = some c → P c) →
      P (loopGo it max fuel k) := by
  intro fuel
  induction fuel with
  | zero =>
    intro k _ _
    simp only [loopGo]
    exact hex
  | succ n ih =>
    intro k hk hleaf
    simp only [loopGo]
    cases hs : step (it k) k with
    | some c => exact hleaf k c (Nat.le_refl k) (by omega) hs
    | none =>
      exact ih (k + 1) (by omega) (fun j c hj hlt h => hleaf j c (by omega) hlt h)

theorem loopGo_iteration_le (it : Nat → Iter) (max : Nat) :
    (loopGo it max max 0).iteration ≤ max := by
  refine loopGo_inv (fun c => c.iteration ≤ max) it max ?_ max 0 (by omega) ?_
  · simp [exhaustedCore]
  · intro j c _ hlt h
    have := (step_ok h).1
    omega

/-- A pending gate reported from iteration `k` onward names an iteration `j ≥ k`
below the budget, and that gate's row is really undecided. -/
theorem loopGo_gate (it : Nat → Iter) (max : Nat) :
    ∀ fuel k, k + fuel = max → ∀ g, (loopGo it max fuel k).gate = some g →
      (∃ j, k ≤ j ∧ j < max ∧ g = .review j ∧ (it j).reviewGate = .undecided) ∨
      (∃ j, k ≤ j ∧ j < max ∧ g = .fix j ∧ (it j).fixGate = .undecided) := by
  intro fuel k hk
  refine loopGo_inv
    (fun c => ∀ g, c.gate = some g →
      (∃ j, k ≤ j ∧ j < max ∧ g = .review j ∧ (it j).reviewGate = .undecided) ∨
      (∃ j, k ≤ j ∧ j < max ∧ g = .fix j ∧ (it j).fixGate = .undecided)) it max ?_ fuel k hk ?_
  · intro g hg
    simp [exhaustedCore] at hg
  · intro j c hj hlt h g hg
    have hok := step_ok h
    rcases hok.2.2.2.2.2.2.2 g hg with hr | hf
    · subst hr
      exact Or.inl ⟨j, hj, hlt, rfl, (step_review_gate h hg).1⟩
    · subst hf
      exact Or.inr ⟨j, hj, hlt, rfl, (step_fix_gate h hg).2.2.2⟩

/-- Record a decision on a review/fix gate (what `approveNode`/`denyNode` persist). -/
def decideIter (it : Nat → Iter) (g : GateId) (v : Gate) : Nat → Iter :=
  match g with
  | .review j => fun i =>
    if i = j then ⟨(it i).review, v, (it i).fix, (it i).fixGate⟩ else it i
  | .fix j => fun i =>
    if i = j then ⟨(it i).review, (it i).reviewGate, (it i).fix, v⟩ else it i
  | _ => it

theorem decideIter_review_ne (it : Nat → Iter) (j i : Nat) (v : Gate) (h : i ≠ j) :
    decideIter it (.review j) v i = it i := by
  simp [decideIter, h]

theorem decideIter_fix_ne (it : Nat → Iter) (j i : Nat) (v : Gate) (h : i ≠ j) :
    decideIter it (.fix j) v i = it i := by
  simp [decideIter, h]

/-- Loop-level effect of denying the pending gate `g`: the run stops. -/
theorem loopGo_deny (it : Nat → Iter) (max : Nat) (g : GateId) :
    ∀ fuel k, k + fuel = max → (loopGo it max fuel k).gate = some g →
      (loopGo (decideIter it g .denied) max fuel k).phase = .stopped ∧
        (loopGo (decideIter it g .denied) max fuel k).gate = none := by
  intro fuel
  induction fuel with
  | zero =>
    intro k _ h
    simp [loopGo, exhaustedCore] at h
  | succ n ih =>
    intro k hk h
    simp only [loopGo] at h
    cases hs : step (it k) k with
    | none =>
      rw [hs] at h
      simp only at h
      -- The pending gate lies at an iteration after `k`, so iteration `k` is untouched.
      have hlater := loopGo_gate it max n (k + 1) (by omega) g h
      have hsame : decideIter it g .denied k = it k := by
        rcases hlater with ⟨j, hj, _, hgj, _⟩ | ⟨j, hj, _, hgj, _⟩
        · subst hgj; exact decideIter_review_ne it j k .denied (by omega)
        · subst hgj; exact decideIter_fix_ne it j k .denied (by omega)
      have hrec := ih (k + 1) (by omega) h
      simp only [loopGo, hsame, hs]
      exact hrec
    | some c =>
      rw [hs] at h
      simp only at h
      rcases (step_ok hs).2.2.2.2.2.2.2 g h with hr | hf
      · subst hr
        obtain ⟨_, l, hl⟩ := step_review_gate hs h
        have hden : decideIter it (.review k) .denied k =
            ⟨some l, .denied, (it k).fix, (it k).fixGate⟩ := by
          simp [decideIter, hl]
        simp [loopGo, hden, step_deny_review]
      · subst hf
        obtain ⟨h1, h2, h3, _⟩ := step_fix_gate hs h
        have hden : decideIter it (.fix k) .denied k = ⟨some false, .approved, true, .denied⟩ := by
          simp [decideIter, h1, h2, h3]
        simp [loopGo, hden, step_deny_fix]

/-! ## The whole derivation -/

/-- Invariants of `core` that every theorem about `derive` reuses. -/
def CoreOk (max : Nat) (c : Core) : Prop :=
  c.iteration ≤ max ∧
  (c.phase = .done → c.lgtm = some true) ∧
  (c.phase = .exhausted → c.lgtm = some false ∧ c.iteration = max) ∧
  (c.phase.terminal = true → c.gate = none)

theorem core_ok (max : Nat) (o : Outs) : CoreOk max (core max o) := by
  unfold core
  split
  · split
    · simp [CoreOk, Phase.terminal]
    · simp [CoreOk, Phase.terminal]
    · split
      · split
        · simp [CoreOk, Phase.terminal]
        · simp [CoreOk, Phase.terminal]
        · refine loopGo_inv (CoreOk max) o.iters max ?_ max 0 (by omega) ?_
          · simp [CoreOk, exhaustedCore, Phase.terminal]
          · intro j c _ hlt h
            have hok := step_ok h
            refine ⟨by have := hok.1; omega, hok.2.2.2.2.1, ?_, hok.2.2.2.2.2.1⟩
            intro hex
            exact absurd hex hok.2.1
      · simp [CoreOk, Phase.terminal]
  · simp [CoreOk, Phase.terminal]

/-- With a gate pending, a non-terminal phase reports `waiting-approval`
unless the runtime reported the run failed or cancelled. -/
theorem lifecycle_pending (p : Phase) (real : Option Status) (h : p.terminal = false) :
    lifecycle p true real = .waitingApproval ∨ lifecycle p true real = .failed ∨
      lifecycle p true real = .cancelled := by
  rcases real with _ | r
  · cases p <;> simp_all [lifecycle, Phase.terminal]
  · cases p <;> cases r <;> simp_all [lifecycle, Phase.terminal]

/-- With no gate pending and a live runtime, a non-terminal phase reports `running`. -/
theorem lifecycle_running (p : Phase) (real : Option Status) (h : p.terminal = false)
    (hr : terminalRun real = false) : lifecycle p false real = .running := by
  rcases real with _ | r
  · cases p <;> simp_all [lifecycle, Phase.terminal]
  · cases p <;> cases r <;> simp_all [lifecycle, Phase.terminal, terminalRun]

/-- The iteration counter never exceeds the review budget. -/
theorem derive_iteration_le (max : Nat) (real : Option Status) (o : Outs) :
    (derive max real o).iteration ≤ max :=
  (core_ok max o).1

/-- `done` is only ever reported with an LGTM verdict. -/
theorem derive_done_lgtm (max : Nat) (real : Option Status) (o : Outs)
    (h : (derive max real o).phase = .done) : (derive max real o).lgtm = some true :=
  (core_ok max o).2.1 h

/-- Spending the whole review budget is never reported as success. -/
theorem derive_exhausted_not_lgtm (max : Nat) (real : Option Status) (o : Outs)
    (h : (derive max real o).phase = .exhausted) :
    (derive max real o).lgtm = some false ∧ (derive max real o).iteration = max :=
  (core_ok max o).2.2.1 h

/-- A terminal phase has no pending gate and never asks to be resumed. -/
theorem derive_terminal_inert (max : Nat) (real : Option Status) (o : Outs)
    (h : (derive max real o).phase.terminal = true) :
    (derive max real o).gate = none ∧ (derive max real o).needsResume = false := by
  have hp : (core max o).phase.terminal = true := h
  have hg : (core max o).gate = none := (core_ok max o).2.2.2 hp
  simp [derive, finish, hg, hp]

/-- A run waiting at a gate is never also flagged for resume, and its status is
`waiting-approval` unless the runtime reported the run failed or cancelled. -/
theorem derive_gate_waiting (max : Nat) (real : Option Status) (o : Outs) (g : GateId)
    (h : (derive max real o).gate = some g) :
    (derive max real o).needsResume = false ∧
      ((derive max real o).status = .waitingApproval ∨
        (derive max real o).status = .failed ∨ (derive max real o).status = .cancelled) := by
  have hg : (core max o).gate = some g := h
  have hnt : (core max o).phase.terminal = false := by
    cases ht : (core max o).phase.terminal with
    | false => rfl
    | true =>
      have hnone := (core_ok max o).2.2.2 ht
      rw [hnone] at hg
      cases hg
  have hres : (derive max real o).needsResume = false := by simp [derive, finish, hg]
  have hstat : (derive max real o).status = lifecycle (core max o).phase true real := by
    simp [derive, finish, hg]
  refine ⟨hres, ?_⟩
  rw [hstat]
  exact lifecycle_pending _ real hnt

/-- `needsResume` is sound: no gate, a non-terminal phase, a live runtime, status `running`. -/
theorem derive_needsResume_sound (max : Nat) (real : Option Status) (o : Outs)
    (h : (derive max real o).needsResume = true) :
    (derive max real o).gate = none ∧ (derive max real o).phase.terminal = false ∧
      terminalRun real = false ∧ (derive max real o).status = .running := by
  cases hg : (core max o).gate with
  | some g => simp [derive, finish, hg] at h
  | none =>
    cases ht : (core max o).phase.terminal with
    | true => simp [derive, finish, hg, ht] at h
    | false =>
      cases hr : terminalRun real with
      | true => simp [derive, finish, hg, ht, hr] at h
      | false =>
        have hstat : (derive max real o).status = lifecycle (core max o).phase false real := by
          simp [derive, finish, hg, ht, hr]
        refine ⟨by simp [derive, finish, hg], by simp [derive, finish, ht], rfl, ?_⟩
        rw [hstat]
        exact lifecycle_running _ real ht hr

/-- No silent dead end: every derived state is waiting at a gate, resumable,
terminal, or reported `failed`. -/
theorem derive_classified (max : Nat) (real : Option Status) (o : Outs) :
    (derive max real o).gate.isSome = true ∨ (derive max real o).needsResume = true ∨
      (derive max real o).phase.terminal = true ∨ (derive max real o).status = .failed := by
  cases hg : (core max o).gate with
  | some g => exact Or.inl (by simp [derive, finish, hg])
  | none =>
    cases ht : (core max o).phase.terminal with
    | true => exact Or.inr (Or.inr (Or.inl (by simp [derive, finish, ht])))
    | false =>
      cases hr : terminalRun real with
      | true => exact Or.inr (Or.inr (Or.inr (by simp [derive, finish, hg, ht, hr])))
      | false => exact Or.inr (Or.inl (by simp [derive, finish, hg, ht, hr]))

/-- A runtime-reported failure is never masked by the derived phase. -/
theorem derive_failed_preserved (max : Nat) (o : Outs) :
    (derive max (some .failed) o).status = .failed := by
  simp [derive, finish, lifecycle]

/-- A pending gate is one the pipeline rendered (every earlier gate approved)
and nobody has decided yet. -/
theorem core_gate_undecided (max : Nat) (o : Outs) (g : GateId) (h : (core max o).gate = some g) :
    match g with
    | .plan => o.plan = true ∧ o.planGate = .undecided
    | .impl => o.plan = true ∧ o.planGate = .approved ∧ o.impl = true ∧ o.implGate = .undecided
    | .review j =>
      o.plan = true ∧ o.planGate = .approved ∧ o.impl = true ∧ o.implGate = .approved ∧
        j < max ∧ (o.iters j).reviewGate = .undecided
    | .fix j =>
      o.plan = true ∧ o.planGate = .approved ∧ o.impl = true ∧ o.implGate = .approved ∧
        j < max ∧ (o.iters j).fixGate = .undecided := by
  unfold core at h
  split at h
  next hp =>
    split at h
    next hpg => simp at h; subst h; exact ⟨hp, hpg⟩
    next => simp at h
    next hpg =>
      split at h
      next hi =>
        split at h
        next hig => simp at h; subst h; exact ⟨hp, hpg, hi, hig⟩
        next => simp at h
        next hig =>
          rcases loopGo_gate o.iters max max 0 (by omega) g h with
            ⟨j, _, hlt, hgj, hu⟩ | ⟨j, _, hlt, hgj, hu⟩
          · subst hgj; exact ⟨hp, hpg, hi, hig, hlt, hu⟩
          · subst hgj; exact ⟨hp, hpg, hi, hig, hlt, hu⟩
      next => simp at h
  next => simp at h

/-- Record a decision on gate `g` in the persisted rows. -/
def decideGate (o : Outs) (g : GateId) (v : Gate) : Outs :=
  match g with
  | .plan => { o with planGate := v }
  | .impl => { o with implGate := v }
  | .review j => { o with iters := decideIter o.iters (.review j) v }
  | .fix j => { o with iters := decideIter o.iters (.fix j) v }

/-- **Approve makes progress.** Once gate `g` is approved, `g` is never the
pending gate again: `advance` cannot loop on the same gate. -/
theorem approve_progress (max : Nat) (o : Outs) (g : GateId) :
    (core max (decideGate o g .approved)).gate ≠ some g := by
  intro hc
  have hu := core_gate_undecided max (decideGate o g .approved) g hc
  cases g with
  | plan => simp [decideGate] at hu
  | impl => simp [decideGate] at hu
  | review j => simp [decideGate, decideIter] at hu
  | fix j => simp [decideGate, decideIter] at hu

/-- **Deny stops.** Denying the pending gate always yields `stopped` with no gate. -/
theorem deny_stops (max : Nat) (o : Outs) (g : GateId) (h : (core max o).gate = some g) :
    (core max (decideGate o g .denied)).phase = .stopped ∧
      (core max (decideGate o g .denied)).gate = none := by
  have hu := core_gate_undecided max o g h
  cases g with
  | plan => simp [core, decideGate, hu.1]
  | impl => simp [core, decideGate, hu.1, hu.2.1, hu.2.2.1]
  | review j =>
    obtain ⟨hp, hpg, hi, hig, _, _⟩ := hu
    have hloop : (loopGo o.iters max max 0).gate = some (.review j) := by
      simpa [core, hp, hpg, hi, hig] using h
    have hden := loopGo_deny o.iters max (.review j) max 0 (by omega) hloop
    simpa [core, decideGate, hp, hpg, hi, hig] using hden
  | fix j =>
    obtain ⟨hp, hpg, hi, hig, _, _⟩ := hu
    have hloop : (loopGo o.iters max max 0).gate = some (.fix j) := by
      simpa [core, hp, hpg, hi, hig] using h
    have hden := loopGo_deny o.iters max (.fix j) max 0 (by omega) hloop
    simpa [core, decideGate, hp, hpg, hi, hig] using hden

/-! ## Non-vacuity: every phase is reachable under the production budget -/

def blankIter : Iter := ⟨none, .undecided, false, .undecided⟩
def stubbornIter : Iter := ⟨some false, .approved, true, .approved⟩
def lgtmIter : Iter := ⟨some true, .approved, false, .undecided⟩

def freshRun : Outs := ⟨false, .undecided, false, .undecided, fun _ => blankIter⟩
def plannedRun : Outs := ⟨true, .undecided, false, .undecided, fun _ => blankIter⟩
def implementingRun : Outs := ⟨true, .approved, false, .undecided, fun _ => blankIter⟩
def reviewingRun : Outs := ⟨true, .approved, true, .approved, fun _ => blankIter⟩
def fixingRun : Outs :=
  ⟨true, .approved, true, .approved, fun _ => ⟨some false, .approved, false, .undecided⟩⟩
def lgtmRun : Outs := ⟨true, .approved, true, .approved, fun _ => lgtmIter⟩
def deniedRun : Outs := ⟨true, .denied, false, .undecided, fun _ => blankIter⟩
def stubbornRun : Outs := ⟨true, .approved, true, .approved, fun _ => stubbornIter⟩

theorem witness_plan :
    derive maxReviewIterations none freshRun = ⟨.running, .plan, none, true, 0, none, .none⟩ := rfl

theorem witness_plan_gate :
    derive maxReviewIterations (some .waitingApproval) plannedRun =
      ⟨.waitingApproval, .plan, some .plan, false, 0, none, .plan⟩ := rfl

theorem witness_implement :
    (derive maxReviewIterations none implementingRun).phase = .implement := rfl

theorem witness_review :
    (derive maxReviewIterations none reviewingRun).phase = .review := rfl

theorem witness_fix :
    derive maxReviewIterations none fixingRun =
      ⟨.running, .fix, none, true, 0, some false, .review 0⟩ := rfl

theorem witness_done :
    derive maxReviewIterations (some .finished) lgtmRun =
      ⟨.finished, .done, none, false, 0, some true, .review 0⟩ := rfl

theorem witness_stopped :
    (derive maxReviewIterations (some .finished) deniedRun).phase = .stopped := rfl

theorem witness_exhausted :
    derive maxReviewIterations (some .finished) stubbornRun =
      ⟨.finished, .exhausted, none, false, 16, some false, .fix 15⟩ := rfl

/-- A crash before the first gate is reported `failed`, not as a resumable run. -/
theorem witness_dead_before_gate :
    derive maxReviewIterations (some .finished) freshRun =
      ⟨.failed, .plan, none, false, 0, none, .none⟩ := rfl

end Fusions
