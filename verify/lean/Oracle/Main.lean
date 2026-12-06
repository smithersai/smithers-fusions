import FusionsVerify.Phase
import FusionsVerify.Routing
import FusionsVerify.Panel

/-!
# `fusions-lean-ref`: the differential-fuzz oracle

Reads one tab-separated vector per line on stdin and prints what the proved
Lean model computes for it. `verify/diff/lean_ts_diff.ts` feeds the same
vectors to the production TypeScript and compares line by line.

    D <real> <cells>            deriveStateFromOutputs
    R <acct> <prov> <base> <spec>   resolveModelSpec + resolveAgent dispatch
    I <n> <id>...               assignPanelIds
    P <providers>               defaultPanel + defaultJudge

Only the parsing and printing here is unproved; every answer comes from the
functions the theorems in `FusionsVerify` are about.
-/

open Fusions

def gateOfChar : Char → Gate
  | 'a' => .approved
  | 'd' => .denied
  | _ => .undecided

def reviewOfChar : Char → Option Bool
  | 't' => some true
  | 'f' => some false
  | _ => none

partial def parseIters : List Char → List Iter
  | r :: rg :: f :: fg :: rest =>
    ⟨reviewOfChar r, gateOfChar rg, f == '1', gateOfChar fg⟩ :: parseIters rest
  | _ => []

def parseOuts : List Char → Outs
  | p :: pg :: i :: ig :: rest =>
    let iters := parseIters rest
    ⟨p == '1', gateOfChar pg, i == '1', gateOfChar ig, fun k => (iters[k]?).getD blankIter⟩
  | _ => freshRun

def statusOfString : String → Option Status
  | "running" => some .running
  | "finished" => some .finished
  | "failed" => some .failed
  | "cancelled" => some .cancelled
  | "continued" => some .continued
  | "waiting-approval" => some .waitingApproval
  | "waiting-event" => some .waitingEvent
  | "waiting-timer" => some .waitingTimer
  | _ => none

def statusName : Status → String
  | .running => "running"
  | .finished => "finished"
  | .failed => "failed"
  | .cancelled => "cancelled"
  | .continued => "continued"
  | .waitingApproval => "waiting-approval"
  | .waitingEvent => "waiting-event"
  | .waitingTimer => "waiting-timer"

def phaseName : Phase → String
  | .plan => "plan"
  | .implement => "implement"
  | .review => "review"
  | .fix => "fix"
  | .done => "done"
  | .stopped => "stopped"
  | .exhausted => "exhausted"

def gateName : Option GateId → String
  | none => "-"
  | some .plan => "plan-gate"
  | some .impl => "impl-gate"
  | some (.review k) => "review-" ++ toString k ++ "-gate"
  | some (.fix k) => "fix-" ++ toString k ++ "-gate"

def srcName : Src → String
  | .none => "none"
  | .plan => "plan"
  | .impl => "impl"
  | .review k => "review-" ++ toString k
  | .fix k => "fix-" ++ toString k

def lgtmName : Option Bool → String
  | none => "null"
  | some true => "true"
  | some false => "false"

def boolName (b : Bool) : String := if b then "true" else "false"

def tab (parts : List String) : String := String.intercalate "\t" parts

def answerDerive (real cells : String) : String :=
  let s := derive maxReviewIterations (statusOfString real) (parseOuts cells.toList)
  tab [statusName s.status, phaseName s.phase, gateName s.gate, boolName s.needsResume,
    toString s.iteration, lgtmName s.lgtm, srcName s.src]

def providerName : Provider → String
  | .claudeCode => "claude-code"
  | .codex => "codex"
  | .gemini => "gemini"
  | .kimi => "kimi"
  | .antigravity => "antigravity"
  | .anthropic => "anthropic"
  | .openai => "openai"
  | .openrouter => "openrouter"
  | .openaiCompatible => "openai-compatible"

def routeName : Route → String
  | .account => "account"
  | .unknown => "unknown"
  | .subscriptionAccount => "subscriptionAccount"
  | .subscriptionCli => "subscriptionCli"
  | .anthropic => "anthropic"
  | .openai => "openai"
  | .openrouter => "openrouter"
  | .compat => "compat"
  | .needModel => "needModel"
  | .needBaseUrl => "needBaseUrl"

def optName (tag : String) : Option Str → String
  | none => "-"
  | some cs => tag ++ String.ofList cs

def answerRoute (acct prov base spec : String) : String :=
  let n := parseSpec spec.toList
  let e : Env := ⟨acct == "1", prov == "1", base == "1"⟩
  tab [String.ofList n.id, optName "A" n.account,
    (match n.provider with
      | none => "-"
      | some p => "P" ++ providerName p),
    optName "M" n.model, routeName (route n e)]

/-- The production suffix scheme: `` `${baseId}#${n}` ``. -/
def suffixed (base : String) (n : Nat) : String := base ++ "#" ++ toString n

def answerIds (bases : List String) : String :=
  match assign suffixed [] bases with
  | none => "none"
  | some ids => tab ("ok" :: ids)

def acctProviderOfChar : Char → AcctProvider
  | 'c' => .claudeCode
  | 'x' => .codex
  | 'g' => .gemini
  | 'a' => .antigravity
  | 'k' => .kimi
  | 'A' => .anthropicApi
  | 'O' => .openaiApi
  | _ => .geminiApi

def mkAccounts : Nat → List Char → List Account
  | _, [] => []
  | i, c :: cs => ⟨i, acctProviderOfChar c⟩ :: mkAccounts (i + 1) cs

def answerDefaults (codes : String) : String :=
  let accts := mkAccounts 0 codes.toList
  let panel :=
    match defaultPanel accts with
    | none => "none"
    | some p => String.intercalate "," (p.map (fun a => toString a.label))
  let judge :=
    match defaultJudge accts with
    | none => "none"
    | some a => toString a.label
  tab [panel, judge]

def answer (line : String) : String :=
  match line.splitOn "\t" with
  | ["D", real, cells] => answerDerive real cells
  | ["R", acct, prov, base, spec] => answerRoute acct prov base spec
  | "I" :: _ :: bases => answerIds bases
  | ["P", codes] => answerDefaults codes
  | _ => "bad-vector"

partial def serve (stdin stdout : IO.FS.Stream) : IO Unit := do
  let line ← stdin.getLine
  if line.isEmpty then
    return ()
  let clean := String.ofList (line.toList.filter (fun c => c != '\n' && c != '\r'))
  stdout.putStrLn (answer clean)
  serve stdin stdout

def main : IO Unit := do
  let stdout ← IO.getStdout
  serve (← IO.getStdin) stdout
  stdout.flush
