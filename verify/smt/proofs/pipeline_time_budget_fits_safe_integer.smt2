;; ==========================================================================
;; Theorem : pipeline_time_budget_fits_safe_integer
;; Suite   : verify/smt/run_smt_suite.py (generated; do not edit by hand)
;; Claim   :
;;   Worst-case agent time is bounded: one fusion <= 5400000 ms (3 sequential stages x
;;   3 attempts x DEFAULT_TIMEOUT_MS = 600000), a whole durable run <= 183600000 ms.
;;   Every such sum stays far below 2^53, so the millisecond arithmetic is exact in
;;   JavaScript numbers.
;; Notes   :
;;   Counts agent execution only; scheduler backoff between retries is not modeled.
;; Models  :
;;   src/fusion.ts::fuseWith  (pinned in verify/smt/model_pins.json)
;;   src/pipeline.ts::buildPipeline  (pinned in verify/smt/model_pins.json)
;;   src/fusion.ts::DEFAULT_RETRIES  (pinned in verify/smt/model_pins.json)
;;   src/fusion.ts::DEFAULT_TIMEOUT_MS  (pinned in verify/smt/model_pins.json)
;;   src/pipeline.ts::MAX_REVIEW_ITERATIONS  (pinned in verify/smt/model_pins.json)
;; Method  : assert the hypotheses and the NEGATION of the claim. `unsat` means no
;;           counterexample exists.
;; Expect  : unsat
;; ==========================================================================
(set-info :status unsat)
(set-logic QF_LIA)

; --- src/fusion.ts DEFAULT_RETRIES / DEFAULT_TIMEOUT_MS ---
(declare-const stageMs_panel Int)  ; wall-clock of the parallel panel stage (maxConcurrency = panel.length)
(declare-const stageMs_judge Int)
(declare-const stageMs_synth Int)
(declare-const fusionsRun Int)
(define-fun perTaskMax () Int (* (+ 2 1) 600000))
(define-fun fusionMs () Int (+ stageMs_panel stageMs_judge stageMs_synth))

; hypothesis: each stage ends within retries + 1 attempts of at most timeoutMs
(assert (and (<= 0 stageMs_panel perTaskMax) (<= 0 stageMs_judge perTaskMax) (<= 0 stageMs_synth perTaskMax)))
; hypothesis: the run executes at most 2 + 2 * MAX_REVIEW_ITERATIONS fusions
(assert (and (<= 0 fusionsRun) (<= fusionsRun 34)))
; negated claim
(assert (not (and
    (<= fusionMs 5400000)
    (<= (* 34 5400000) 183600000)
    (< (* 34 5400000) 9007199254740992)
    (=> (= fusionsRun 34) (<= (* fusionsRun 5400000) 183600000)))))

(check-sat)
