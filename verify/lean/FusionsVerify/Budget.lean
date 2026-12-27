import FusionsVerify.Phase
import FusionsVerify.Panel

/-!
# Worst-case call and time budgets

smithers-fusions has no cost or latency *scoring*: it does not rank models by
price or speed. What it does bound is how much a run can spend. `fuseWith` and
`buildPipeline` give every task `retries` (default `DEFAULT_RETRIES`) and
`timeoutMs` (default `DEFAULT_TIMEOUT_MS`) because smithers' own default is
unbounded retries. These theorems turn those constants into ceilings.

Assumption (smithers semantics, not proved here): a task with `retries = r` runs
at most `r + 1` attempts and each attempt is cut off at `timeoutMs`. Retry
backoff delays inserted by the scheduler are not counted.
-/

namespace Fusions

/-- `DEFAULT_RETRIES` (`src/fusion.ts`). -/
def defaultRetries : Nat := 2
/-- `DEFAULT_TIMEOUT_MS` (`src/fusion.ts`). -/
def defaultTimeoutMs : Nat := 600000

/-- Attempts of one task. -/
def attempts (retries : Nat) : Nat := retries + 1

/-- Tasks of one fusion: `panel` panelists, a judge, a synthesizer. -/
def fusionTasks (panel : Nat) : Nat := panel + 2

/-- Model calls of one fusion in the worst case. -/
def fusionCalls (panel retries : Nat) : Nat := fusionTasks panel * attempts retries

/-- Agent wall-clock of one fusion in the worst case. The panel runs with
`maxConcurrency = panel.length`, so it costs one task's worth of time. -/
def fusionMs (retries timeoutMs : Nat) : Nat := 3 * attempts retries * timeoutMs

/-- Fusions in one durable run: plan, implement, then `max` review/fix pairs. -/
def pipelineFusions (max : Nat) : Nat := 2 + 2 * max

/-- A default fusion makes at most 21 model calls. -/
theorem default_fusion_calls (panel : Nat) (h : panel ≤ maxDefaultPanel) :
    fusionCalls panel defaultRetries ≤ 21 := by
  simp only [fusionCalls, fusionTasks, attempts, defaultRetries, maxDefaultPanel] at *
  omega

/-- More panelists or more retries never make a fusion cheaper. -/
theorem fusionCalls_mono (p p' r r' : Nat) (hp : p ≤ p') (hr : r ≤ r') :
    fusionCalls p r ≤ fusionCalls p' r' := by
  simp only [fusionCalls, fusionTasks, attempts]
  exact Nat.mul_le_mul (by omega) (by omega)

/-- With one retry policy, even differently sized panels share a single attempt
    factor. Each fusion adds its own judge and synthesizer. -/
theorem composed_fusion_calls (panels : List Nat) (retries : Nat) :
    (panels.map (fun p => fusionCalls p retries)).sum =
      (panels.sum + 2 * panels.length) * attempts retries := by
  induction panels with
  | nil => simp
  | cons p ps ih =>
    rw [List.map_cons, List.sum_cons, ih, List.sum_cons, List.length_cons]
    unfold fusionCalls fusionTasks
    rw [← Nat.add_mul]
    congr 1
    omega

/-- The default attempt bound adds across independently sized panels. -/
theorem composed_fusion_calls_bounded (panels : List Nat)
    (h : ∀ p ∈ panels, p ≤ maxDefaultPanel) :
    (panels.map (fun p => fusionCalls p defaultRetries)).sum ≤ 21 * panels.length := by
  induction panels with
  | nil => simp
  | cons p ps ih =>
    have hc := default_fusion_calls p (h p (by simp))
    have ht := ih (fun q hq => h q (List.mem_cons_of_mem p hq))
    simp only [List.map_cons, List.sum_cons, List.length_cons]
    omega

/-- The same 714-call ceiling holds when the panel changes between phases
    or the pipeline stops before the final review/fix pair. -/
theorem varying_panel_pipeline_calls (panels : List Nat)
    (hp : ∀ p ∈ panels, p ≤ maxDefaultPanel)
    (hlen : panels.length ≤ pipelineFusions maxReviewIterations) :
    (panels.map (fun p => fusionCalls p defaultRetries)).sum ≤ 714 := by
  exact Nat.le_trans (composed_fusion_calls_bounded panels hp) (Nat.mul_le_mul_left 21 hlen)

/-- A default durable run makes at most 34 fusions and 714 model calls. -/
theorem default_pipeline_calls (panel : Nat) (h : panel ≤ maxDefaultPanel) :
    pipelineFusions maxReviewIterations = 34 ∧
      pipelineFusions maxReviewIterations * fusionCalls panel defaultRetries ≤ 714 := by
  have hc := default_fusion_calls panel h
  refine ⟨rfl, ?_⟩
  have h34 : pipelineFusions maxReviewIterations = 34 := rfl
  rw [h34]
  omega

/-- Worst-case agent time: 90 minutes per fusion, 51 hours per durable run,
far inside JavaScript's exact-integer range (2^53). -/
theorem default_time_budget :
    fusionMs defaultRetries defaultTimeoutMs = 5400000 ∧
      pipelineFusions maxReviewIterations * fusionMs defaultRetries defaultTimeoutMs = 183600000 ∧
      183600000 < 2 ^ 53 := by
  decide

/-- The derived review iteration never leaves the budget the call bound assumes. -/
theorem iteration_within_budget (real : Option Status) (o : Outs) :
    (derive maxReviewIterations real o).iteration ≤ maxReviewIterations :=
  derive_iteration_le maxReviewIterations real o

/-- One more panelist adds one retry budget, independent of panel width. -/
theorem panel_increment (p r : Nat) :
    fusionCalls (p+1) r = fusionCalls p r + attempts r := by
  unfold fusionCalls fusionTasks
  rw [show p + 1 + 2 = p + 2 + 1 by omega, Nat.succ_mul]

/-- Increasing retries also affects the judge and synthesizer. -/
theorem retry_increment (p r : Nat) :
    fusionCalls p (r+1) = fusionCalls p r + p + 2 := by
  unfold fusionCalls attempts fusionTasks
  rw [Nat.mul_succ, Nat.add_assoc _ p 2]

/-- Splitting a panel into two independent runs pays for a second
    judge and synthesizer, even with unequal subpanels. -/
theorem split_overhead (a b r : Nat) :
    fusionCalls a r + fusionCalls b r = fusionCalls (a+b) r + 2 * attempts r := by
  unfold fusionCalls fusionTasks
  rw [← Nat.add_mul, ← Nat.add_mul]
  congr 1
  omega

/-- Swapping panel sizes between phases preserves the overall call bound. -/
theorem budget_perm {xs ys : List Nat} (h : xs.Perm ys) (r : Nat) :
    (xs.map (fun p => fusionCalls p r)).sum = (ys.map (fun p => fusionCalls p r)).sum := by
  induction h with
  | nil => rfl
  | cons x h ih => simp only [List.map_cons, List.sum_cons, ih]
  | swap x y xs =>
    simp only [List.map_cons, List.sum_cons]
    omega
  | trans _ _ ih1 ih2 => exact ih1.trans ih2

/-- Extending the review loop by one iteration adds a review and fix. -/
theorem review_increment (m p r : Nat) :
    pipelineFusions (m+1) * fusionCalls p r =
      pipelineFusions m * fusionCalls p r + 2 * fusionCalls p r := by
  rw [← Nat.add_mul]
  congr 1

end Fusions
