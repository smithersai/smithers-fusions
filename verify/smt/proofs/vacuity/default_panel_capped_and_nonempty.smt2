;; ==========================================================================
;; Theorem : default_panel_capped_and_nonempty  [VACUITY CHECK]
;; Suite   : verify/smt/run_smt_suite.py (generated; do not edit by hand)
;; Claim   :
;;   defaultPanel returns between 1 and MAX_DEFAULT_PANEL = 5 accounts whenever any
;;   account is registered, draws only from subscription accounts while one exists, and
;;   throws NoModelsError exactly when the registry is empty.
;; Models  :
;;   src/agents.ts::defaultPanel  (pinned in verify/smt/model_pins.json)
;;   src/agents.ts::MAX_DEFAULT_PANEL  (pinned in verify/smt/model_pins.json)
;; Method  : assert the hypotheses only. `sat` shows they are jointly satisfiable,
;;           so the main proof is not vacuous.
;; Expect  : sat
;; ==========================================================================
(set-info :status sat)
(set-logic QF_LIA)

; --- src/agents.ts defaultPanel ---
(declare-const accounts Int)  ; listAccounts().length
(declare-const subs Int)      ; accounts whose provider is in SUBSCRIPTION_PROVIDERS
(define-fun pool () Int (ite (> subs 0) subs accounts))
(define-fun throws () Bool (= pool 0))
(define-fun size () Int (ite (< pool 5) pool 5))  ; pool.slice(0, MAX_DEFAULT_PANEL).length
(define-fun apiAccountsUsed () Int (ite (> subs 0) 0 size))

; hypothesis: subscription accounts are a subset of all accounts
(assert (and (<= 0 subs) (<= subs accounts)))

(check-sat)
