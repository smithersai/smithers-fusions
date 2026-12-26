/-!
# Model routing

Model of `parseSpecString` and `agentFromNormalized` (`src/agents.ts`): how a
string model spec (`"codex"`, `"my-account:opus"`, `"openrouter:vendor/model"`)
is split and which backend it selects.

The invariant that matters to users is "no key by default": a spec reaches an
API-billed backend only when it explicitly spells that backend's prefix and a
model. Everything else resolves through the local account registry or fails.

Specs are `List Char` so the theorems do not depend on `String` internals.
-/

namespace Fusions

abbrev Str := List Char

/-- `ModelProvider`. -/
inductive Provider where
  | claudeCode
  | codex
  | gemini
  | kimi
  | antigravity
  | anthropic
  | openai
  | openrouter
  | openaiCompatible
  deriving DecidableEq, Repr

/-- Keys of `SUBSCRIPTION_CLASSES`: local CLI harnesses that need no API key. -/
def Provider.isSubscription : Provider → Bool
  | .claudeCode => true
  | .codex => true
  | .gemini => true
  | .kimi => true
  | .antigravity => true
  | _ => false

def kwClaudeCode : Str := ['c', 'l', 'a', 'u', 'd', 'e', '-', 'c', 'o', 'd', 'e']
def kwCodex : Str := ['c', 'o', 'd', 'e', 'x']
def kwGemini : Str := ['g', 'e', 'm', 'i', 'n', 'i']
def kwKimi : Str := ['k', 'i', 'm', 'i']
def kwAntigravity : Str := ['a', 'n', 't', 'i', 'g', 'r', 'a', 'v', 'i', 't', 'y']
def kwAnthropic : Str := ['a', 'n', 't', 'h', 'r', 'o', 'p', 'i', 'c']
def kwOpenai : Str := ['o', 'p', 'e', 'n', 'a', 'i']
def kwOpenrouter : Str := ['o', 'p', 'e', 'n', 'r', 'o', 'u', 't', 'e', 'r']
def kwOpenaiCompatible : Str :=
  ['o', 'p', 'e', 'n', 'a', 'i', '-', 'c', 'o', 'm', 'p', 'a', 't', 'i', 'b', 'l', 'e']
def kwCompat : Str := ['c', 'o', 'm', 'p', 'a', 't']

/-- `PROVIDER_KEYWORDS`, own keys only. -/
def keyword (s : Str) : Option Provider :=
  if s = kwClaudeCode then some .claudeCode
  else if s = kwCodex then some .codex
  else if s = kwGemini then some .gemini
  else if s = kwKimi then some .kimi
  else if s = kwAntigravity then some .antigravity
  else if s = kwAnthropic then some .anthropic
  else if s = kwOpenai then some .openai
  else if s = kwOpenrouter then some .openrouter
  else if s = kwOpenaiCompatible then some .openaiCompatible
  else if s = kwCompat then some .openaiCompatible
  else none

/-- Split at the first `:` (`spec.indexOf(":")`, `slice(0, i)`, `slice(i + 1)`). -/
def splitColon : Str → Option (Str × Str)
  | [] => none
  | c :: cs =>
    if c = ':' then some ([], cs)
    else
      match splitColon cs with
      | some (h, m) => some (c :: h, m)
      | none => none

/-- `NormalizedModelSpec` for a string spec. -/
structure Norm where
  id : Str
  account : Option Str
  provider : Option Provider
  model : Option Str
  deriving DecidableEq, Repr

/-- `parseSpecString`. -/
def parseSpec (s : Str) : Norm :=
  match splitColon s with
  | some (h, m) =>
    match keyword h with
    | some p => ⟨s, none, some p, some m⟩
    | none => ⟨s, some h, none, some m⟩
  | none =>
    match keyword s with
    | some p => ⟨s, none, some p, none⟩
    | none => ⟨s, some s, none, none⟩

/-- What the registry and environment answer during dispatch. -/
structure Env where
  /-- `getAccount(label)` finds the named account. -/
  accountExists : Bool
  /-- `listAccounts()` holds an account of the named subscription provider. -/
  providerAccount : Bool
  /-- First defined compat endpoint is non-blank after trimming. -/
  baseUrl : Bool

/-- The backend `agentFromNormalized` selects, or the error it throws. -/
inductive Route where
  | account
  | unknown
  | subscriptionAccount
  | subscriptionCli
  | anthropic
  | openai
  | openrouter
  | compat
  | needModel
  | needBaseUrl
  deriving DecidableEq, Repr

/-- Routes billed against an API key. -/
def Route.keyed : Route → Bool
  | .anthropic => true
  | .openai => true
  | .openrouter => true
  | .compat => true
  | _ => false

/-- JavaScript truthiness of an optional string: present and non-empty. -/
def truthy : Option Str → Bool
  | some (_ :: _) => true
  | _ => false

/-- Once a model is selected, a supplied URL takes precedence even when blank.
    The booleans denote non-blank strings after trimming. A string spec cannot
    supply an override. OpenRouter has a built-in URL and compat uses the environment. -/
def endpointRoute (backend : Route) (override : Option Bool) (fallback : Bool) : Route :=
  if override.getD fallback then backend else .needBaseUrl

theorem blank_endpoint_rejected (backend : Route) (fallback : Bool) :
    endpointRoute backend (some false) fallback = .needBaseUrl := by
  rfl

/-- `agentFromNormalized`. -/
def route (n : Norm) (e : Env) : Route :=
  if truthy n.account then
    if e.accountExists then .account else .unknown
  else
    match n.provider with
    | none => .unknown
    | some p =>
      if p.isSubscription then
        if e.providerAccount then .subscriptionAccount else .subscriptionCli
      else if truthy n.model then
        match p with
        | .anthropic => .anthropic
        | .openai => .openai
        | .openrouter => endpointRoute .openrouter none true
        | _ => endpointRoute .compat none e.baseUrl
      else .needModel

/-! ## Splitting -/

/-- The split is lossless and happens at the FIRST colon. -/
theorem splitColon_some {s h m : Str} (hs : splitColon s = some (h, m)) :
    s = h ++ ':' :: m ∧ ':' ∉ h := by
  induction s generalizing h with
  | nil => simp [splitColon] at hs
  | cons c cs ih =>
    simp only [splitColon] at hs
    split at hs
    next hc =>
      simp at hs
      obtain ⟨rfl, rfl⟩ := hs
      simp [hc]
    next hc =>
      cases hr : splitColon cs with
      | none => rw [hr] at hs; simp at hs
      | some hm =>
        obtain ⟨h', m'⟩ := hm
        rw [hr] at hs
        simp at hs
        obtain ⟨rfl, rfl⟩ := hs
        obtain ⟨heq, hnot⟩ := ih hr
        refine ⟨by rw [heq]; rfl, ?_⟩
        intro hmem
        rw [List.mem_cons] at hmem
        rcases hmem with hhead | hin
        · exact hc hhead.symm
        · exact hnot hin

/-- No split means the spec holds no colon at all. -/
theorem splitColon_none {s : Str} (hs : splitColon s = none) : ':' ∉ s := by
  induction s with
  | nil => simp
  | cons c cs ih =>
    simp only [splitColon] at hs
    split at hs
    next => simp at hs
    next hc =>
      cases hr : splitColon cs with
      | some hm => obtain ⟨h', m'⟩ := hm; rw [hr] at hs; simp at hs
      | none =>
        intro hmem
        rw [List.mem_cons] at hmem
        rcases hmem with hhead | hin
        · exact hc hhead.symm
        · exact ih hr hin

/-! ## Parsing -/

theorem parseSpec_colon {s hd m : Str} (hs : splitColon s = some (hd, m)) :
    parseSpec s =
      match keyword hd with
      | some p => ⟨s, none, some p, some m⟩
      | none => ⟨s, some hd, none, some m⟩ := by
  simp [parseSpec, hs]

theorem parseSpec_bare {s : Str} (hs : splitColon s = none) :
    parseSpec s =
      match keyword s with
      | some p => ⟨s, none, some p, none⟩
      | none => ⟨s, some s, none, none⟩ := by
  simp [parseSpec, hs]

/-- The display id is always the spec, untouched. -/
theorem parseSpec_id (s : Str) : (parseSpec s).id = s := by
  cases hs : splitColon s with
  | none => rw [parseSpec_bare hs]; cases keyword s <;> rfl
  | some hm => obtain ⟨hd, m⟩ := hm; rw [parseSpec_colon hs]; cases keyword hd <;> rfl

/-- A string spec names exactly one of: a provider, or an account label. -/
theorem parseSpec_exclusive (s : Str) :
    (parseSpec s).account.isSome = !(parseSpec s).provider.isSome := by
  cases hs : splitColon s with
  | none => rw [parseSpec_bare hs]; cases keyword s <;> rfl
  | some hm => obtain ⟨hd, m⟩ := hm; rw [parseSpec_colon hs]; cases keyword hd <;> rfl

/-- A parsed provider is always the keyword the spec spelled: no other text selects one. -/
theorem parseSpec_provider {s : Str} {p : Provider} (h : (parseSpec s).provider = some p) :
    keyword s = some p ∨ ∃ hd m, s = hd ++ ':' :: m ∧ keyword hd = some p := by
  cases hs : splitColon s with
  | none =>
    rw [parseSpec_bare hs] at h
    cases hk : keyword s with
    | none => simp [hk] at h
    | some q => simp [hk] at h; subst h; exact Or.inl rfl
  | some hm =>
    obtain ⟨hd, m⟩ := hm
    rw [parseSpec_colon hs] at h
    cases hk : keyword hd with
    | none => simp [hk] at h
    | some q => simp [hk] at h; subst h; exact Or.inr ⟨hd, m, (splitColon_some hs).1, hk⟩

/-- A model override is exactly the text after the first colon. -/
theorem parseSpec_model {s m : Str} (h : (parseSpec s).model = some m) :
    ∃ hd, s = hd ++ ':' :: m ∧ ':' ∉ hd := by
  cases hs : splitColon s with
  | none => rw [parseSpec_bare hs] at h; cases hk : keyword s <;> simp [hk] at h
  | some hm =>
    obtain ⟨hd, m'⟩ := hm
    rw [parseSpec_colon hs] at h
    have hmm : m' = m := by cases hk : keyword hd <;> simpa [hk] using h
    subst hmm
    exact ⟨hd, splitColon_some hs⟩

/-- `compat` is exactly an alias of `openai-compatible`. -/
theorem keyword_compat_alias : keyword kwCompat = keyword kwOpenaiCompatible := by decide

/-- Inherited `Object.prototype` member names are not providers (regression:
`PROVIDER_KEYWORDS["constructor"]` used to answer with the `Object` function). -/
theorem keyword_constructor_none :
    keyword ['c', 'o', 'n', 's', 't', 'r', 'u', 'c', 't', 'o', 'r'] = none := by decide

/-! ## Dispatch -/

/-- A key-billed route needs a non-subscription provider and a non-empty model. -/
theorem route_keyed {n : Norm} {e : Env} (h : (route n e).keyed = true) :
    truthy n.account = false ∧
      ∃ p, n.provider = some p ∧ p.isSubscription = false ∧ truthy n.model = true := by
  rcases e with ⟨ea, ep, eb⟩
  rcases n with ⟨id, acc, prov, model⟩
  cases ha : truthy acc <;> cases hm : truthy model <;> cases ea <;> cases ep <;> cases eb <;>
    rcases prov with _ | p <;> try cases p
  all_goals simp_all [route, Route.keyed, Provider.isSubscription]

/-- **No key by default.** A key-billed backend is selected only by a spec that
spells `<keyword>:<non-empty model>` with a non-subscription keyword. -/
theorem keyed_requires_explicit_prefix (s : Str) (e : Env)
    (h : (route (parseSpec s) e).keyed = true) :
    ∃ hd m p, s = hd ++ ':' :: m ∧ ':' ∉ hd ∧ keyword hd = some p ∧
      p.isSubscription = false ∧ m ≠ [] := by
  obtain ⟨_, p, hp, hsub, hmod⟩ := route_keyed h
  cases hs : splitColon s with
  | none =>
    rw [parseSpec_bare hs] at hmod
    cases hk : keyword s <;> simp [hk, truthy] at hmod
  | some hm =>
    obtain ⟨hd, m⟩ := hm
    rw [parseSpec_colon hs] at hp hmod
    cases hk : keyword hd with
    | none => simp [hk] at hp
    | some q =>
      simp [hk] at hp hmod
      subst hp
      refine ⟨hd, m, q, (splitColon_some hs).1, (splitColon_some hs).2, hk, hsub, ?_⟩
      intro hmn
      subst hmn
      simp [truthy] at hmod

/-- A bare key-billed provider (`"anthropic"`, `"openai"`, `"openrouter"`,
`"compat"`) is rejected instead of running with the provider token as model id. -/
theorem bare_keyed_provider_needs_model (s : Str) (p : Provider) (e : Env)
    (hs : splitColon s = none) (hk : keyword s = some p) (hp : p.isSubscription = false) :
    route (parseSpec s) e = .needModel := by
  simp [parseSpec, hs, hk, route, truthy, hp]

/-- A spec that is neither a keyword nor `keyword:…` only ever reaches the
account registry: it resolves to a registered account or fails. -/
theorem unknown_text_uses_registry (s : Str) (e : Env)
    (h : (parseSpec s).provider = none) :
    route (parseSpec s) e = .account ∨ route (parseSpec s) e = .unknown := by
  cases ha : truthy (parseSpec s).account <;> cases hx : e.accountExists <;>
    simp [route, h, ha, hx]

/-- A subscription keyword never needs a model, a key, or a base URL. -/
theorem subscription_never_keyed (s : Str) (p : Provider) (e : Env)
    (h : (parseSpec s).provider = some p) (hp : p.isSubscription = true) :
    route (parseSpec s) e = .subscriptionAccount ∨ route (parseSpec s) e = .subscriptionCli := by
  have hacc : truthy (parseSpec s).account = false := by
    have hx := parseSpec_exclusive s
    rw [h] at hx
    cases ha : (parseSpec s).account with
    | none => rfl
    | some a => rw [ha] at hx; simp at hx
  cases hx : e.providerAccount <;> simp [route, h, hacc, hp, hx]

end Fusions
