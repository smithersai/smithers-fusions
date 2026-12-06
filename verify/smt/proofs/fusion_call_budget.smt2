;; ==========================================================================
;; Theorem : fusion_call_budget
;; Suite   : verify/smt/run_smt_suite.py (generated; do not edit by hand)
;; Claim   :
;;   With the default panel cap (5) and DEFAULT_RETRIES = 2, one fusion makes at most
;;   21 model calls, and a whole durable run (plan + implement + 16 review/fix pairs =
;;   34 fusions) at most 714. smithers' own default is unbounded retries; these
;;   ceilings exist only because fuseWith/buildPipeline pass `retries` to every task.
;; Notes   :
;;   Assumes smithers runs a task with `retries: r` at most r + 1 times (the semantics
;;   documented at DEFAULT_RETRIES). `iterations <= MAX_REVIEW_ITERATIONS` is proved in
;;   engine_iteration_and_lgtm_consistent.
;; Models  :
;;   src/fusion.ts::fuseWith  (pinned in verify/smt/model_pins.json)
;;   src/pipeline.ts::buildPipeline  (pinned in verify/smt/model_pins.json)
;;   src/fusion.ts::DEFAULT_RETRIES  (pinned in verify/smt/model_pins.json)
;;   src/agents.ts::MAX_DEFAULT_PANEL  (pinned in verify/smt/model_pins.json)
;;   src/pipeline.ts::MAX_REVIEW_ITERATIONS  (pinned in verify/smt/model_pins.json)
;; Method  : assert the hypotheses and the NEGATION of the claim. `unsat` means no
;;           counterexample exists.
;; Expect  : unsat
;; ==========================================================================
(set-info :status unsat)
(set-logic QF_LIA)

; --- src/fusion.ts fuseWith / src/pipeline.ts buildPipeline ---
(declare-const panel Int)       ; panel members
(declare-const iterations Int)  ; review->fix iterations the run used
; attempts per task = DEFAULT_RETRIES + 1 = 3
(define-fun tasks () Int (+ panel 2))                    ; panelists + judge + synthesizer
(define-fun fusionCalls () Int (* tasks 3))
(define-fun fusions () Int (+ 2 (* 2 iterations)))       ; plan, implement, review/fix per iteration
(define-fun runCalls () Int (* fusions 21))

; hypothesis: the panel is non-empty and within the default cap
(assert (and (<= 1 panel) (<= panel 5)))
; hypothesis: the run used at most MAX_REVIEW_ITERATIONS iterations
(assert (and (<= 0 iterations) (<= iterations 16)))
; negated claim
(assert (not (and
    (<= fusionCalls 21)
    (<= fusions 34)
    (<= runCalls 714)
    (>= fusionCalls 9))))

(check-sat)
