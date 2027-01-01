import Std.Data.String.ToNat

/-!
# Panel ids, default panel, default judge

Models of `assignPanelIds`, `defaultPanel` and `defaultJudge` (`src/agents.ts`).

* Panel ids become smithers task ids (`panelist-<id>`), so each input must
  receive a distinct id using the first available name.
* The default panel is capped and prefers subscription accounts, so a fusion
  never silently bills an API key while a subscription is registered.
* The default judge follows a fixed provider priority, so the same registry
  always yields the same judge.
-/

namespace Fusions

/-! ## Panel ids -/

section Ids

variable {α : Type} [DecidableEq α]

/-- The first candidate `cand base n`, `cand base (n + 1)`, … not in `used`. -/
def fresh (cand : α → Nat → α) (used : List α) (base : α) : Nat → Nat → Option α
  | 0, _ => none
  | fuel + 1, n =>
    if cand base n ∈ used then fresh cand used base fuel (n + 1) else some (cand base n)

/-- One step of `assignPanelIds`: keep `base` if free, else the first free `base#n`, `n ≥ 2`. -/
def pick (cand : α → Nat → α) (used : List α) (base : α) : Option α :=
  if base ∈ used then fresh cand used base (used.length + 1) 2 else some base

/-- `assignPanelIds`, given the ids already `used`. -/
def assign (cand : α → Nat → α) : List α → List α → Option (List α)
  | _, [] => some []
  | used, b :: bs =>
    match pick cand used b with
    | none => none
    | some id =>
      match assign cand (id :: used) bs with
      | none => none
      | some rest => some (id :: rest)

theorem fresh_not_mem (cand : α → Nat → α) (used : List α) (base : α) :
    ∀ fuel n id, fresh cand used base fuel n = some id → id ∉ used := by
  intro fuel
  induction fuel with
  | zero => intro n id h; simp [fresh] at h
  | succ k ih =>
    intro n id h
    simp only [fresh] at h
    split at h
    next => exact ih (n + 1) id h
    next hfree =>
      simp at h
      subst h
      exact hfree

/-- A chosen id is never one already in use. -/
theorem pick_not_mem (cand : α → Nat → α) (used : List α) (base id : α)
    (h : pick cand used base = some id) : id ∉ used := by
  unfold pick at h
  split at h
  next => exact fresh_not_mem cand used base _ _ id h
  next hfree =>
    simp at h
    subst h
    exact hfree

/-- A spec whose id is still free keeps it unchanged. -/
theorem pick_free (cand : α → Nat → α) (used : List α) (base : α) (h : base ∉ used) :
    pick cand used base = some base := by
  simp [pick, h]

/-- Assigned ids are distinct from each other and from every id already in use. -/
theorem assign_sound (cand : α → Nat → α) :
    ∀ (bs used out : List α), assign cand used bs = some out →
      out.Nodup ∧ out.length = bs.length ∧ ∀ x, x ∈ out → x ∉ used := by
  intro bs
  induction bs with
  | nil =>
    intro used out h
    simp [assign] at h
    subst h
    simp
  | cons b bs ih =>
    intro used out h
    simp only [assign] at h
    cases hp : pick cand used b with
    | none => rw [hp] at h; simp at h
    | some id =>
      rw [hp] at h
      simp only at h
      cases hr : assign cand (id :: used) bs with
      | none => rw [hr] at h; simp at h
      | some rest =>
        rw [hr] at h
        simp at h
        subst h
        obtain ⟨hnd, hlen, hfresh⟩ := ih (id :: used) rest hr
        refine ⟨List.nodup_cons.mpr ⟨?_, hnd⟩, by simp [hlen], ?_⟩
        · intro hin
          exact hfresh id hin (List.mem_cons_self)
        · intro x hx hused
          rw [List.mem_cons] at hx
          rcases hx with hxid | hx
          · subst hxid
            exact pick_not_mem cand used b _ hp hused
          · exact hfresh x hx (List.mem_cons_of_mem _ hused)

/-- **Panel ids are pairwise distinct**, one per panel member, for any suffix scheme. -/
theorem panel_ids_distinct (cand : α → Nat → α) (bs out : List α)
    (h : assign cand [] bs = some out) : out.Nodup ∧ out.length = bs.length :=
  ⟨(assign_sound cand bs [] out h).1, (assign_sound cand bs [] out h).2.1⟩

/-- Keep a free base, or use a suffix only after every earlier candidate was taken. -/
def FirstAvailable (cand : α → Nat → α) (used : List α) (base id : α) : Prop :=
  id ∉ used ∧ (id = base ∨
    (base ∈ used ∧ ∃ n, 2 ≤ n ∧ n ≤ used.length + 1 ∧ id = cand base n ∧
      ∀ m, 2 ≤ m → m < n → cand base m ∈ used))

/-- The search passes only occupied slots, up to its answer or the end of its fuel. -/
private theorem fresh_search (cand : α → Nat → α) (used : List α) (base : α) :
    ∀ fuel start, ∃ n, start ≤ n ∧
      (∀ m, start ≤ m → m < n → cand base m ∈ used) ∧
      (fresh cand used base fuel start = some (cand base n) ∨ n = start + fuel) := by
  intro fuel
  induction fuel with
  | zero => intro start; exact ⟨start, Nat.le_refl _, by intros; omega, Or.inr rfl⟩
  | succ fuel ih =>
    intro start
    by_cases h : cand base start ∈ used
    · obtain ⟨n, lo, prior, result⟩ := ih (start + 1)
      refine ⟨n, by omega, ?_, ?_⟩
      · intro m hlow hhigh
        by_cases hm : m = start
        · exact hm.symm ▸ h
        · exact prior m (by omega) hhigh
      · rcases result with found | exhausted
        · exact Or.inl (by simp [fresh, h, found])
        · exact Or.inr (by omega)
    · exact ⟨start, Nat.le_refl _, by intros; omega, Or.inl (by simp [fresh, h])⟩

/-- To reach suffix n, the base and suffixes 2 through n-1 must already occupy
n-1 distinct slots. Even a panel of identical names needs at most suffix i+1
at zero-based position i. -/
private theorem pick_first (cand : α → Nat → α) (used : List α) (base : α)
    (hinj : Function.Injective (cand base)) (hne : ∀ m, cand base m ≠ base) :
    ∃ id, pick cand used base = some id ∧ FirstAvailable cand used base id := by
  by_cases h : base ∈ used
  · obtain ⟨n, lo, prior, result⟩ := fresh_search cand used base (used.length + 1) 2
    have distinct : (base :: (List.range' 2 (n - 2)).map (cand base)).Nodup := by
      refine List.nodup_cons.mpr ⟨?_, ?_⟩
      · intro hb
        obtain ⟨m, _, heq⟩ := List.mem_map.mp hb
        exact hne m heq
      · exact List.Pairwise.map _ (fun _ _ hdiff heq => hdiff (hinj heq)) (List.nodup_range' 1)
    have bound := distinct.length_le_of_subset (l₂ := used) (by
      intro id hid
      rcases List.mem_cons.mp hid with rfl | hid
      · exact h
      · obtain ⟨m, hm, rfl⟩ := List.mem_map.mp hid
        obtain ⟨hlo, hhi⟩ := List.mem_range'_1.mp hm
        exact prior m hlo (by omega))
    simp only [List.length_cons, List.length_map, List.length_range'] at bound
    rcases result with found | exhausted
    · have hp : pick cand used base = some (cand base n) := by simp [pick, h, found]
      exact ⟨_, hp, pick_not_mem cand used base _ hp, Or.inr ⟨h, n, lo, by omega, rfl, prior⟩⟩
    · omega
  · exact ⟨base, pick_free cand used base h, h, Or.inl rfl⟩

/-- `assign` prepends each chosen id to `used`, so the prefix at position i
appears in reverse order ahead of the initially occupied ids. -/
private theorem assign_first (cand : α → Nat → α) (hinj : ∀ b, Function.Injective (cand b))
    (hne : ∀ b m, cand b m ≠ b) (bs used : List α) :
    ∃ out, assign cand used bs = some out ∧
      ∀ i b, bs[i]? = some b →
        ∃ id, out[i]? = some id ∧ FirstAvailable cand ((out.take i).reverse ++ used) b id := by
  induction bs generalizing used with
  | nil => exact ⟨[], rfl, by simp⟩
  | cons b bs ih =>
    obtain ⟨id, hp, first⟩ := pick_first cand used b (hinj b) (hne b)
    obtain ⟨rest, hr, tail⟩ := ih (id :: used)
    refine ⟨id :: rest, by simp [assign, hp, hr], ?_⟩
    intro i base hb
    cases i with
    | zero =>
      simp at hb
      subst base
      exact ⟨id, rfl, by simpa using first⟩
    | succ i => simpa using tail i base hb

/-- For the oracle's decimal `base#n` scheme, assignment always succeeds. At each
position only the preceding output ids matter, including literal suffixes. -/
theorem panel_ids_first_available (bs : List String) :
    let suffix := fun (b : String) (n : Nat) => b ++ "#" ++ toString n
    ∃ out, assign suffix [] bs = some out ∧ out.Nodup ∧ out.length = bs.length ∧
      ∀ i b, bs[i]? = some b →
        ∃ id, out[i]? = some id ∧ FirstAvailable suffix (out.take i) b id := by
  intro suffix
  have hinj : ∀ b, Function.Injective (suffix b) := by
    intro b m n h
    exact Nat.repr_injective ((String.append_right_inj _).mp h)
  have hne : ∀ b m, suffix b m ≠ b := by
    intro b m h
    have len := congrArg String.length h
    simp only [suffix, String.length_append, show "#".length = 1 from rfl] at len
    omega
  obtain ⟨out, ha, first⟩ := assign_first suffix hinj hne bs []
  obtain ⟨nd, len⟩ := panel_ids_distinct suffix bs out ha
  exact ⟨out, ha, nd, len, by simpa [FirstAvailable] using first⟩

end Ids

/-! ## Default panel and judge -/

/-- `AccountProvider` of `@smithers-orchestrator/accounts`. -/
inductive AcctProvider where
  | claudeCode
  | codex
  | antigravity
  | kimi
  | anthropicApi
  | openaiApi
  | geminiApi
  deriving DecidableEq, Repr

/-- `SUBSCRIPTION_PROVIDERS`: accounts that run on a CLI login, not an API key. -/
def AcctProvider.isSubscription : AcctProvider → Bool
  | .anthropicApi => false
  | .openaiApi => false
  | .geminiApi => false
  | _ => true

structure Account where
  label : Nat
  provider : AcctProvider
  deriving DecidableEq, Repr

/-- `MAX_DEFAULT_PANEL`; pinned by `verify/smt/model_pins.json`. -/
def maxDefaultPanel : Nat := 5

/-- The pool `defaultPanel` draws from: subscriptions if any exist, else every account. -/
def panelPool (accts : List Account) : List Account :=
  if (accts.filter (fun a => a.provider.isSubscription)).isEmpty then accts
  else accts.filter (fun a => a.provider.isSubscription)

/-- `defaultPanel`; `none` is the `NoModelsError`. -/
def defaultPanel (accts : List Account) : Option (List Account) :=
  if (panelPool accts).isEmpty then none else some ((panelPool accts).take maxDefaultPanel)

theorem panelPool_subset (accts : List Account) : ∀ a, a ∈ panelPool accts → a ∈ accts := by
  intro a ha
  unfold panelPool at ha
  split at ha
  · exact ha
  · exact (List.mem_filter.mp ha).1

theorem panelPool_nil_iff (accts : List Account) : panelPool accts = [] ↔ accts = [] := by
  constructor
  · intro h
    unfold panelPool at h
    split at h
    · exact h
    next hne => simp [h] at hne
  · intro h
    subst h
    rfl

/-- The default panel fails exactly when no account is registered. -/
theorem defaultPanel_none_iff (accts : List Account) : defaultPanel accts = none ↔ accts = [] := by
  unfold defaultPanel
  constructor
  · intro h
    split at h
    next he => exact (panelPool_nil_iff accts).mp (List.isEmpty_iff.mp he)
    next => simp at h
  · intro h
    subst h
    rfl

/-- The default panel holds between 1 and `MAX_DEFAULT_PANEL` registered accounts. -/
theorem defaultPanel_bounds (accts panel : List Account) (h : defaultPanel accts = some panel) :
    0 < panel.length ∧ panel.length ≤ maxDefaultPanel ∧ ∀ a, a ∈ panel → a ∈ accts := by
  unfold defaultPanel at h
  split at h
  next => simp at h
  next hne =>
    simp at h
    subst h
    refine ⟨?_, ?_, ?_⟩
    · cases hp : panelPool accts with
      | nil => simp [hp] at hne
      | cons a as => simp [maxDefaultPanel]
    · simp [List.length_take]
      omega
    · intro a ha
      exact panelPool_subset accts a ((List.take_sublist _ _).subset ha)

/-- **Subscriptions first.** While any subscription account is registered, the
default panel never includes an API-billed account. -/
theorem defaultPanel_prefers_subscriptions (accts panel : List Account)
    (h : defaultPanel accts = some panel)
    (hsub : ∃ a, a ∈ accts ∧ a.provider.isSubscription = true) :
    ∀ a, a ∈ panel → a.provider.isSubscription = true := by
  obtain ⟨s, hs, hsp⟩ := hsub
  have hfilter : (accts.filter (fun a => a.provider.isSubscription)).isEmpty = false := by
    cases hf : accts.filter (fun a => a.provider.isSubscription) with
    | nil =>
      have : s ∈ accts.filter (fun a => a.provider.isSubscription) :=
        List.mem_filter.mpr ⟨hs, hsp⟩
      rw [hf] at this
      cases this
    | cons x xs => rfl
  unfold defaultPanel at h
  split at h
  next => simp at h
  next =>
    simp at h
    subst h
    intro a ha
    have hpool : a ∈ panelPool accts := (List.take_sublist _ _).subset ha
    unfold panelPool at hpool
    rw [hfilter] at hpool
    simp only [Bool.false_eq_true, ite_false] at hpool
    exact (List.mem_filter.mp hpool).2

/-- The `order` array of `defaultJudge`. -/
def judgeOrder : List AcctProvider :=
  [.claudeCode, .codex, .antigravity, .kimi, .anthropicApi, .openaiApi, .geminiApi]

/-- The `for (const provider of order)` loop: the first account of the first present provider. -/
def firstOf (accts : List Account) : List AcctProvider → Option Account
  | [] => none
  | p :: ps =>
    match accts.find? (fun a => a.provider = p) with
    | some a => some a
    | none => firstOf accts ps

/-- `defaultJudge`; `none` is the `NoModelsError`. -/
def defaultJudge (accts : List Account) : Option Account :=
  match firstOf accts judgeOrder with
  | some a => some a
  | none => accts.head?

/-- The priority list names every provider, so the trailing `accounts[0]` fallback is dead code. -/
theorem judgeOrder_complete (p : AcctProvider) : p ∈ judgeOrder := by
  cases p <;> simp [judgeOrder]

/-- What the loop returns: an account whose provider sits in the order, with
no account of any earlier provider present. -/
theorem firstOf_some (accts : List Account) :
    ∀ (ps : List AcctProvider) (a : Account), firstOf accts ps = some a →
      a ∈ accts ∧ ∃ pre post, ps = pre ++ a.provider :: post ∧
        ∀ b, b ∈ accts → b.provider ∉ pre := by
  intro ps
  induction ps with
  | nil => intro a h; simp [firstOf] at h
  | cons p ps ih =>
    intro a h
    simp only [firstOf] at h
    cases hf : accts.find? (fun a => a.provider = p) with
    | some x =>
      rw [hf] at h
      simp at h
      subst h
      have hx : x.provider = p := by simpa using List.find?_some hf
      exact ⟨List.mem_of_find?_eq_some hf, [], ps, by simp [hx], by simp⟩
    | none =>
      rw [hf] at h
      simp only at h
      obtain ⟨hmem, pre, post, hps, hpre⟩ := ih a h
      refine ⟨hmem, p :: pre, post, by simp [hps], ?_⟩
      intro b hb hin
      rw [List.mem_cons] at hin
      rcases hin with hbp | hin
      · have := List.find?_eq_none.mp hf b hb
        simp [hbp] at this
      · exact hpre b hb hin

theorem firstOf_none (accts : List Account) :
    ∀ (ps : List AcctProvider), firstOf accts ps = none → ∀ b, b ∈ accts → b.provider ∉ ps := by
  intro ps
  induction ps with
  | nil => intro _ b _ hin; cases hin
  | cons p ps ih =>
    intro h b hb hin
    simp only [firstOf] at h
    cases hf : accts.find? (fun a => a.provider = p) with
    | some x => rw [hf] at h; simp at h
    | none =>
      rw [hf] at h
      simp only at h
      rw [List.mem_cons] at hin
      rcases hin with hbp | hin
      · have := List.find?_eq_none.mp hf b hb
        simp [hbp] at this
      · exact ih h b hb hin

/-- The default judge fails exactly when no account is registered. -/
theorem defaultJudge_none_iff (accts : List Account) : defaultJudge accts = none ↔ accts = [] := by
  constructor
  · intro h
    unfold defaultJudge at h
    cases hf : firstOf accts judgeOrder with
    | some a => rw [hf] at h; simp at h
    | none =>
      cases accts with
      | nil => rfl
      | cons b bs =>
        exact absurd (judgeOrder_complete b.provider)
          (firstOf_none (b :: bs) judgeOrder hf b (List.mem_cons_self))
  · intro h
    subst h
    rfl

/-- **Deterministic judge priority.** The judge is a registered account, and no
registered account has a provider earlier in the priority order. -/
theorem defaultJudge_priority (accts : List Account) (j : Account)
    (h : defaultJudge accts = some j) :
    j ∈ accts ∧ ∃ pre post, judgeOrder = pre ++ j.provider :: post ∧
      ∀ b, b ∈ accts → b.provider ∉ pre := by
  unfold defaultJudge at h
  cases hf : firstOf accts judgeOrder with
  | some a =>
    rw [hf] at h
    simp at h
    subst h
    exact firstOf_some accts judgeOrder a hf
  | none =>
    rw [hf] at h
    simp only at h
    cases accts with
    | nil => simp at h
    | cons b bs =>
      exact absurd (judgeOrder_complete b.provider)
        (firstOf_none (b :: bs) judgeOrder hf b (List.mem_cons_self))

/-- A registered `claude-code` account is always the judge. -/
theorem defaultJudge_prefers_claude (accts : List Account)
    (hc : ∃ a, a ∈ accts ∧ a.provider = .claudeCode) :
    ∃ j, defaultJudge accts = some j ∧ j.provider = .claudeCode := by
  obtain ⟨a, ha, hap⟩ := hc
  cases hf : accts.find? (fun a => a.provider = .claudeCode) with
  | none =>
    have := List.find?_eq_none.mp hf a ha
    simp [hap] at this
  | some x =>
    have hx : x.provider = .claudeCode := by simpa using List.find?_some hf
    exact ⟨x, by simp [defaultJudge, judgeOrder, firstOf, hf], hx⟩

end Fusions
