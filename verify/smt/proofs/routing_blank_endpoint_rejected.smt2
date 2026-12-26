;; ==========================================================================
;; Theorem : routing_blank_endpoint_rejected
;; Suite   : verify/smt/run_smt_suite.py (generated; do not edit by hand)
;; Claim   :
;;   For an OpenRouter or compatible object with a model, a blank explicit URL is rejected even if the provider default or environment would supply a URL.
;; Models  :
;;   src/agents.ts::agentFromNormalized  (pinned in verify/smt/model_pins.json)
;; Method  : assert the hypotheses and the NEGATION of the claim. `unsat` means no
;;           counterexample exists.
;; Expect  : unsat
;; ==========================================================================
(set-info :status unsat)
(set-logic QF_LIA)

; Boolean URL values mean non-blank after trimming.
(declare-const openRouter Bool)
(declare-const hasOverride Bool)
(declare-const overrideValid Bool)
(declare-const envValid Bool)
(define-fun fallback () Bool (or openRouter envValid))
(define-fun selected () Bool (ite hasOverride overrideValid fallback))
(define-fun route () Int (ite selected (ite openRouter 6 7) 9))

; hypothesis: a blank explicit URL
(assert (and hasOverride (not overrideValid)))
; negated claim
(assert (not (= route 9)))

(check-sat)
