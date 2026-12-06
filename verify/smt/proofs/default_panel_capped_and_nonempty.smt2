;; ==========================================================================
;; Theorem : default_panel_capped_and_nonempty
;; Suite   : verify/smt/run_smt_suite.py (generated; do not edit by hand)
;; Claim   :
;;   defaultPanel returns between 1 and MAX_DEFAULT_PANEL = 5 accounts whenever any
;;   account is registered, draws only from subscription accounts while one exists, and
;;   throws NoModelsError exactly when the registry is empty.
;; Models  :
;;   src/agents.ts::defaultPanel  (pinned in verify/smt/model_pins.json)
;;   src/agents.ts::MAX_DEFAULT_PANEL  (pinned in verify/smt/model_pins.json)
;; Method  : assert the hypotheses and the NEGATION of the claim. `unsat` means no
;;           counterexample exists.
;; Expect  : unsat
;; ==========================================================================
(set-info :status unsat)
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
; negated claim
(assert (not (and
    (= throws (= accounts 0))
    (=> (not throws) (and (<= 1 size) (<= size 5) (<= size accounts)))
    (=> (> subs 0) (and (<= size subs) (= apiAccountsUsed 0))))))

(check-sat)
