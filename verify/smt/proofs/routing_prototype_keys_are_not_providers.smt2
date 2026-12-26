;; ==========================================================================
;; Theorem : routing_prototype_keys_are_not_providers
;; Suite   : verify/smt/run_smt_suite.py (generated; do not edit by hand)
;; Claim   :
;;   A spec whose head is a name every object inherits from Object.prototype
;;   (`constructor`, `toString`, `__proto__`, ...) is an account label: it never selects
;;   a provider and only ever resolves through the registry or fails as unknown.
;;   Regression: `PROVIDER_KEYWORDS["constructor"]` used to return the Object function.
;; Notes   :
;;   The model's own-key lookup is itself checked structurally: the suite fails if
;;   `own` stops using Object.hasOwn or a table lookup stops going through `own`.
;; Models  :
;;   src/agents.ts::parseSpecString  (pinned in verify/smt/model_pins.json)
;;   src/agents.ts::agentFromNormalized  (pinned in verify/smt/model_pins.json)
;;   src/agents.ts::own  (pinned in verify/smt/model_pins.json)
;;   src/agents.ts::PROVIDER_KEYWORDS  (pinned in verify/smt/model_pins.json)
;;   src/agents.ts::SUBSCRIPTION_CLASSES  (pinned in verify/smt/model_pins.json)
;; Method  : assert the hypotheses and the NEGATION of the claim. `unsat` means no
;;           counterexample exists.
;; Expect  : unsat
;; ==========================================================================
(set-info :status unsat)
(set-logic QF_SLIA)

; --- src/agents.ts parseSpecString ---
(declare-const spec String)
(define-fun hasColon () Bool (str.contains spec ":"))
(define-fun colon () Int (str.indexof spec ":" 0))                 ; spec.indexOf(":")
(define-fun head () String (ite hasColon (str.substr spec 0 colon) spec))
(define-fun modelId () String                                        ; spec.slice(colon + 1)
  (ite hasColon (str.substr spec (+ colon 1) (- (str.len spec) (+ colon 1))) ""))
; own(PROVIDER_KEYWORDS, s): own keys only. -1 = undefined. 0 = claude-code, 1 = codex, 2 = gemini, 3 = kimi, 4 = antigravity, 5 = anthropic, 6 = openai, 7 = openrouter, 8 = openai-compatible
(define-fun keyword ((s String)) Int
  (ite (= s "claude-code") 0 (ite (= s "codex") 1 (ite (= s "gemini") 2 (ite (= s "kimi") 3 (ite (= s "antigravity") 4 (ite (= s "anthropic") 5 (ite (= s "openai") 6 (ite (= s "openrouter") 7 (ite (= s "openai-compatible") 8 (ite (= s "compat") 8 (- 1))))))))))))
(define-fun provider () Int (keyword head))
; A bare unknown token or an unknown head is an account label.
(define-fun accountLabel () String (ite (= provider (- 1)) head ""))
; --- src/agents.ts agentFromNormalized ---
(declare-const accountExists Bool)    ; getAccount(label) is defined
(declare-const providerAccount Bool)  ; a registered account of the subscription provider exists
(declare-const baseUrl Bool)          ; first defined compat endpoint is non-blank
(define-fun isSubscription ((p Int)) Bool (or (= p 0) (= p 1) (= p 2) (= p 3) (= p 4)))  ; own(SUBSCRIPTION_CLASSES, p)
; Routes: 0 account, 1 unknown-model error, 2 subscription via registered account,
;         3 subscription via default CLI login, 4 anthropic SDK, 5 openai SDK, 6 openrouter,
;         7 openai-compatible, 8 needs-a-model error, 9 needs-a-base-URL error
(define-fun route () Int
  (ite (not (= accountLabel "")) (ite accountExists 0 1)
  (ite (= provider (- 1)) 1
  (ite (isSubscription provider) (ite providerAccount 2 3)
  (ite (= modelId "") 8
  (ite (= provider 5) 4
  (ite (= provider 6) 5
  (ite (= provider 7) 6
  (ite baseUrl 7 9)))))))))
(define-fun keyed () Bool (and (<= 4 route) (<= route 7)))

; hypothesis: the head is an inherited Object.prototype name
(assert (or
    (= head "constructor")
    (= head "toString")
    (= head "toLocaleString")
    (= head "valueOf")
    (= head "hasOwnProperty")
    (= head "isPrototypeOf")
    (= head "propertyIsEnumerable")
    (= head "__proto__")
    (= head "__defineGetter__")
    (= head "__defineSetter__")
    (= head "__lookupGetter__")
    (= head "__lookupSetter__")))
; negated claim
(assert (not (and (= provider (- 1)) (or (= route 0) (= route 1)))))

(check-sat)
