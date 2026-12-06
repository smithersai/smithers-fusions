;; ==========================================================================
;; Theorem : status_waiting_and_resume_exclusive
;; Suite   : verify/smt/run_smt_suite.py (generated; do not edit by hand)
;; Claim   :
;;   A pending gate and needsResume never hold together. With a gate pending the status
;;   is waiting-approval unless the runtime reported failed/cancelled. needsResume
;;   implies status = running and a live (non-terminal) run status.
;; Notes   :
;;   Rows are abstracted to what the code reads: a synthesizer row exists or not; a review row
;;   is r_lgtm when `lgtm === true`, else r_issues; a gate row is absent (undecided), or has
;;   `approved === true` (approved), or anything else (denied). The claim is checked over ALL
;;   3^34 * 2^18 * 3^16 row combinations, including ones no real run can produce.
;; Models  :
;;   src/engine.ts::deriveStateFromOutputs  (pinned in verify/smt/model_pins.json)
;;   src/engine.ts::lifecycleStatus  (pinned in verify/smt/model_pins.json)
;;   src/engine.ts::isTerminalRunStatus  (pinned in verify/smt/model_pins.json)
;;   src/engine.ts::TERMINAL_PHASES  (pinned in verify/smt/model_pins.json)
;;   src/pipeline.ts::MAX_REVIEW_ITERATIONS  (pinned in verify/smt/model_pins.json)
;; Method  : assert the hypotheses and the NEGATION of the claim. `unsat` means no
;;           counterexample exists.
;; Expect  : unsat
;; ==========================================================================
(set-info :status unsat)
(set-logic ALL)

(declare-datatypes ((Gate 0)) (((undecided) (approved) (denied))))
(declare-datatypes ((Review 0)) (((r_none) (r_lgtm) (r_issues))))
(declare-datatypes ((Phase 0)) (((p_plan) (p_implement) (p_review) (p_fix) (p_done) (p_stopped) (p_exhausted))))
(declare-datatypes ((Status 0)) (((s_absent) (s_running) (s_finished) (s_failed) (s_cancelled) (s_continued) (s_waiting_approval) (s_waiting_event) (s_waiting_timer))))
(declare-const plan Bool)        ; plan-synth row exists
(declare-const planGate Gate)    ; plan-gate row: absent / approved === true / otherwise
(declare-const impl Bool)        ; impl-synth row exists
(declare-const implGate Gate)
(declare-const review_0 Review) (declare-const reviewGate_0 Gate) (declare-const fix_0 Bool) (declare-const fixGate_0 Gate)
(declare-const review_1 Review) (declare-const reviewGate_1 Gate) (declare-const fix_1 Bool) (declare-const fixGate_1 Gate)
(declare-const review_2 Review) (declare-const reviewGate_2 Gate) (declare-const fix_2 Bool) (declare-const fixGate_2 Gate)
(declare-const review_3 Review) (declare-const reviewGate_3 Gate) (declare-const fix_3 Bool) (declare-const fixGate_3 Gate)
(declare-const review_4 Review) (declare-const reviewGate_4 Gate) (declare-const fix_4 Bool) (declare-const fixGate_4 Gate)
(declare-const review_5 Review) (declare-const reviewGate_5 Gate) (declare-const fix_5 Bool) (declare-const fixGate_5 Gate)
(declare-const review_6 Review) (declare-const reviewGate_6 Gate) (declare-const fix_6 Bool) (declare-const fixGate_6 Gate)
(declare-const review_7 Review) (declare-const reviewGate_7 Gate) (declare-const fix_7 Bool) (declare-const fixGate_7 Gate)
(declare-const review_8 Review) (declare-const reviewGate_8 Gate) (declare-const fix_8 Bool) (declare-const fixGate_8 Gate)
(declare-const review_9 Review) (declare-const reviewGate_9 Gate) (declare-const fix_9 Bool) (declare-const fixGate_9 Gate)
(declare-const review_10 Review) (declare-const reviewGate_10 Gate) (declare-const fix_10 Bool) (declare-const fixGate_10 Gate)
(declare-const review_11 Review) (declare-const reviewGate_11 Gate) (declare-const fix_11 Bool) (declare-const fixGate_11 Gate)
(declare-const review_12 Review) (declare-const reviewGate_12 Gate) (declare-const fix_12 Bool) (declare-const fixGate_12 Gate)
(declare-const review_13 Review) (declare-const reviewGate_13 Gate) (declare-const fix_13 Bool) (declare-const fixGate_13 Gate)
(declare-const review_14 Review) (declare-const reviewGate_14 Gate) (declare-const fix_14 Bool) (declare-const fixGate_14 Gate)
(declare-const review_15 Review) (declare-const reviewGate_15 Gate) (declare-const fix_15 Bool) (declare-const fixGate_15 Gate)
; --- src/engine.ts deriveStateFromOutputs, unrolled for MAX_REVIEW_ITERATIONS = 16 ---
; gate: -1 = null, 0 = plan-gate, 1 = impl-gate, 2+2k = review-k-gate, 3+2k = fix-k-gate
; lgtm: -1 = null, 0 = false, 1 = true
; loopK_*: the result when the review->fix loop enters iteration K (loop16_* = budget spent)
(define-fun loop16_phase () Phase p_exhausted)
(define-fun loop16_gate () Int (- 1))
(define-fun loop16_iter () Int 16)
(define-fun loop16_lgtm () Int 0)
(define-fun loop15_phase () Phase (ite (= review_15 r_none) p_review (ite (= reviewGate_15 undecided) p_review (ite (not (= reviewGate_15 approved)) p_stopped (ite (= review_15 r_lgtm) p_done (ite (not fix_15) p_fix (ite (= fixGate_15 undecided) p_fix (ite (not (= fixGate_15 approved)) p_stopped loop16_phase))))))))
(define-fun loop15_gate () Int (ite (= review_15 r_none) (- 1) (ite (= reviewGate_15 undecided) 32 (ite (not (= reviewGate_15 approved)) (- 1) (ite (= review_15 r_lgtm) (- 1) (ite (not fix_15) (- 1) (ite (= fixGate_15 undecided) 33 (ite (not (= fixGate_15 approved)) (- 1) loop16_gate))))))))
(define-fun loop15_iter () Int (ite (= review_15 r_none) 15 (ite (= reviewGate_15 undecided) 15 (ite (not (= reviewGate_15 approved)) 15 (ite (= review_15 r_lgtm) 15 (ite (not fix_15) 15 (ite (= fixGate_15 undecided) 15 (ite (not (= fixGate_15 approved)) 15 loop16_iter))))))))
(define-fun loop15_lgtm () Int (ite (= review_15 r_none) (- 1) (ite (= reviewGate_15 undecided) (ite (= review_15 r_lgtm) 1 0) (ite (not (= reviewGate_15 approved)) (ite (= review_15 r_lgtm) 1 0) (ite (= review_15 r_lgtm) 1 (ite (not fix_15) 0 (ite (= fixGate_15 undecided) 0 (ite (not (= fixGate_15 approved)) 0 loop16_lgtm))))))))
(define-fun loop14_phase () Phase (ite (= review_14 r_none) p_review (ite (= reviewGate_14 undecided) p_review (ite (not (= reviewGate_14 approved)) p_stopped (ite (= review_14 r_lgtm) p_done (ite (not fix_14) p_fix (ite (= fixGate_14 undecided) p_fix (ite (not (= fixGate_14 approved)) p_stopped loop15_phase))))))))
(define-fun loop14_gate () Int (ite (= review_14 r_none) (- 1) (ite (= reviewGate_14 undecided) 30 (ite (not (= reviewGate_14 approved)) (- 1) (ite (= review_14 r_lgtm) (- 1) (ite (not fix_14) (- 1) (ite (= fixGate_14 undecided) 31 (ite (not (= fixGate_14 approved)) (- 1) loop15_gate))))))))
(define-fun loop14_iter () Int (ite (= review_14 r_none) 14 (ite (= reviewGate_14 undecided) 14 (ite (not (= reviewGate_14 approved)) 14 (ite (= review_14 r_lgtm) 14 (ite (not fix_14) 14 (ite (= fixGate_14 undecided) 14 (ite (not (= fixGate_14 approved)) 14 loop15_iter))))))))
(define-fun loop14_lgtm () Int (ite (= review_14 r_none) (- 1) (ite (= reviewGate_14 undecided) (ite (= review_14 r_lgtm) 1 0) (ite (not (= reviewGate_14 approved)) (ite (= review_14 r_lgtm) 1 0) (ite (= review_14 r_lgtm) 1 (ite (not fix_14) 0 (ite (= fixGate_14 undecided) 0 (ite (not (= fixGate_14 approved)) 0 loop15_lgtm))))))))
(define-fun loop13_phase () Phase (ite (= review_13 r_none) p_review (ite (= reviewGate_13 undecided) p_review (ite (not (= reviewGate_13 approved)) p_stopped (ite (= review_13 r_lgtm) p_done (ite (not fix_13) p_fix (ite (= fixGate_13 undecided) p_fix (ite (not (= fixGate_13 approved)) p_stopped loop14_phase))))))))
(define-fun loop13_gate () Int (ite (= review_13 r_none) (- 1) (ite (= reviewGate_13 undecided) 28 (ite (not (= reviewGate_13 approved)) (- 1) (ite (= review_13 r_lgtm) (- 1) (ite (not fix_13) (- 1) (ite (= fixGate_13 undecided) 29 (ite (not (= fixGate_13 approved)) (- 1) loop14_gate))))))))
(define-fun loop13_iter () Int (ite (= review_13 r_none) 13 (ite (= reviewGate_13 undecided) 13 (ite (not (= reviewGate_13 approved)) 13 (ite (= review_13 r_lgtm) 13 (ite (not fix_13) 13 (ite (= fixGate_13 undecided) 13 (ite (not (= fixGate_13 approved)) 13 loop14_iter))))))))
(define-fun loop13_lgtm () Int (ite (= review_13 r_none) (- 1) (ite (= reviewGate_13 undecided) (ite (= review_13 r_lgtm) 1 0) (ite (not (= reviewGate_13 approved)) (ite (= review_13 r_lgtm) 1 0) (ite (= review_13 r_lgtm) 1 (ite (not fix_13) 0 (ite (= fixGate_13 undecided) 0 (ite (not (= fixGate_13 approved)) 0 loop14_lgtm))))))))
(define-fun loop12_phase () Phase (ite (= review_12 r_none) p_review (ite (= reviewGate_12 undecided) p_review (ite (not (= reviewGate_12 approved)) p_stopped (ite (= review_12 r_lgtm) p_done (ite (not fix_12) p_fix (ite (= fixGate_12 undecided) p_fix (ite (not (= fixGate_12 approved)) p_stopped loop13_phase))))))))
(define-fun loop12_gate () Int (ite (= review_12 r_none) (- 1) (ite (= reviewGate_12 undecided) 26 (ite (not (= reviewGate_12 approved)) (- 1) (ite (= review_12 r_lgtm) (- 1) (ite (not fix_12) (- 1) (ite (= fixGate_12 undecided) 27 (ite (not (= fixGate_12 approved)) (- 1) loop13_gate))))))))
(define-fun loop12_iter () Int (ite (= review_12 r_none) 12 (ite (= reviewGate_12 undecided) 12 (ite (not (= reviewGate_12 approved)) 12 (ite (= review_12 r_lgtm) 12 (ite (not fix_12) 12 (ite (= fixGate_12 undecided) 12 (ite (not (= fixGate_12 approved)) 12 loop13_iter))))))))
(define-fun loop12_lgtm () Int (ite (= review_12 r_none) (- 1) (ite (= reviewGate_12 undecided) (ite (= review_12 r_lgtm) 1 0) (ite (not (= reviewGate_12 approved)) (ite (= review_12 r_lgtm) 1 0) (ite (= review_12 r_lgtm) 1 (ite (not fix_12) 0 (ite (= fixGate_12 undecided) 0 (ite (not (= fixGate_12 approved)) 0 loop13_lgtm))))))))
(define-fun loop11_phase () Phase (ite (= review_11 r_none) p_review (ite (= reviewGate_11 undecided) p_review (ite (not (= reviewGate_11 approved)) p_stopped (ite (= review_11 r_lgtm) p_done (ite (not fix_11) p_fix (ite (= fixGate_11 undecided) p_fix (ite (not (= fixGate_11 approved)) p_stopped loop12_phase))))))))
(define-fun loop11_gate () Int (ite (= review_11 r_none) (- 1) (ite (= reviewGate_11 undecided) 24 (ite (not (= reviewGate_11 approved)) (- 1) (ite (= review_11 r_lgtm) (- 1) (ite (not fix_11) (- 1) (ite (= fixGate_11 undecided) 25 (ite (not (= fixGate_11 approved)) (- 1) loop12_gate))))))))
(define-fun loop11_iter () Int (ite (= review_11 r_none) 11 (ite (= reviewGate_11 undecided) 11 (ite (not (= reviewGate_11 approved)) 11 (ite (= review_11 r_lgtm) 11 (ite (not fix_11) 11 (ite (= fixGate_11 undecided) 11 (ite (not (= fixGate_11 approved)) 11 loop12_iter))))))))
(define-fun loop11_lgtm () Int (ite (= review_11 r_none) (- 1) (ite (= reviewGate_11 undecided) (ite (= review_11 r_lgtm) 1 0) (ite (not (= reviewGate_11 approved)) (ite (= review_11 r_lgtm) 1 0) (ite (= review_11 r_lgtm) 1 (ite (not fix_11) 0 (ite (= fixGate_11 undecided) 0 (ite (not (= fixGate_11 approved)) 0 loop12_lgtm))))))))
(define-fun loop10_phase () Phase (ite (= review_10 r_none) p_review (ite (= reviewGate_10 undecided) p_review (ite (not (= reviewGate_10 approved)) p_stopped (ite (= review_10 r_lgtm) p_done (ite (not fix_10) p_fix (ite (= fixGate_10 undecided) p_fix (ite (not (= fixGate_10 approved)) p_stopped loop11_phase))))))))
(define-fun loop10_gate () Int (ite (= review_10 r_none) (- 1) (ite (= reviewGate_10 undecided) 22 (ite (not (= reviewGate_10 approved)) (- 1) (ite (= review_10 r_lgtm) (- 1) (ite (not fix_10) (- 1) (ite (= fixGate_10 undecided) 23 (ite (not (= fixGate_10 approved)) (- 1) loop11_gate))))))))
(define-fun loop10_iter () Int (ite (= review_10 r_none) 10 (ite (= reviewGate_10 undecided) 10 (ite (not (= reviewGate_10 approved)) 10 (ite (= review_10 r_lgtm) 10 (ite (not fix_10) 10 (ite (= fixGate_10 undecided) 10 (ite (not (= fixGate_10 approved)) 10 loop11_iter))))))))
(define-fun loop10_lgtm () Int (ite (= review_10 r_none) (- 1) (ite (= reviewGate_10 undecided) (ite (= review_10 r_lgtm) 1 0) (ite (not (= reviewGate_10 approved)) (ite (= review_10 r_lgtm) 1 0) (ite (= review_10 r_lgtm) 1 (ite (not fix_10) 0 (ite (= fixGate_10 undecided) 0 (ite (not (= fixGate_10 approved)) 0 loop11_lgtm))))))))
(define-fun loop9_phase () Phase (ite (= review_9 r_none) p_review (ite (= reviewGate_9 undecided) p_review (ite (not (= reviewGate_9 approved)) p_stopped (ite (= review_9 r_lgtm) p_done (ite (not fix_9) p_fix (ite (= fixGate_9 undecided) p_fix (ite (not (= fixGate_9 approved)) p_stopped loop10_phase))))))))
(define-fun loop9_gate () Int (ite (= review_9 r_none) (- 1) (ite (= reviewGate_9 undecided) 20 (ite (not (= reviewGate_9 approved)) (- 1) (ite (= review_9 r_lgtm) (- 1) (ite (not fix_9) (- 1) (ite (= fixGate_9 undecided) 21 (ite (not (= fixGate_9 approved)) (- 1) loop10_gate))))))))
(define-fun loop9_iter () Int (ite (= review_9 r_none) 9 (ite (= reviewGate_9 undecided) 9 (ite (not (= reviewGate_9 approved)) 9 (ite (= review_9 r_lgtm) 9 (ite (not fix_9) 9 (ite (= fixGate_9 undecided) 9 (ite (not (= fixGate_9 approved)) 9 loop10_iter))))))))
(define-fun loop9_lgtm () Int (ite (= review_9 r_none) (- 1) (ite (= reviewGate_9 undecided) (ite (= review_9 r_lgtm) 1 0) (ite (not (= reviewGate_9 approved)) (ite (= review_9 r_lgtm) 1 0) (ite (= review_9 r_lgtm) 1 (ite (not fix_9) 0 (ite (= fixGate_9 undecided) 0 (ite (not (= fixGate_9 approved)) 0 loop10_lgtm))))))))
(define-fun loop8_phase () Phase (ite (= review_8 r_none) p_review (ite (= reviewGate_8 undecided) p_review (ite (not (= reviewGate_8 approved)) p_stopped (ite (= review_8 r_lgtm) p_done (ite (not fix_8) p_fix (ite (= fixGate_8 undecided) p_fix (ite (not (= fixGate_8 approved)) p_stopped loop9_phase))))))))
(define-fun loop8_gate () Int (ite (= review_8 r_none) (- 1) (ite (= reviewGate_8 undecided) 18 (ite (not (= reviewGate_8 approved)) (- 1) (ite (= review_8 r_lgtm) (- 1) (ite (not fix_8) (- 1) (ite (= fixGate_8 undecided) 19 (ite (not (= fixGate_8 approved)) (- 1) loop9_gate))))))))
(define-fun loop8_iter () Int (ite (= review_8 r_none) 8 (ite (= reviewGate_8 undecided) 8 (ite (not (= reviewGate_8 approved)) 8 (ite (= review_8 r_lgtm) 8 (ite (not fix_8) 8 (ite (= fixGate_8 undecided) 8 (ite (not (= fixGate_8 approved)) 8 loop9_iter))))))))
(define-fun loop8_lgtm () Int (ite (= review_8 r_none) (- 1) (ite (= reviewGate_8 undecided) (ite (= review_8 r_lgtm) 1 0) (ite (not (= reviewGate_8 approved)) (ite (= review_8 r_lgtm) 1 0) (ite (= review_8 r_lgtm) 1 (ite (not fix_8) 0 (ite (= fixGate_8 undecided) 0 (ite (not (= fixGate_8 approved)) 0 loop9_lgtm))))))))
(define-fun loop7_phase () Phase (ite (= review_7 r_none) p_review (ite (= reviewGate_7 undecided) p_review (ite (not (= reviewGate_7 approved)) p_stopped (ite (= review_7 r_lgtm) p_done (ite (not fix_7) p_fix (ite (= fixGate_7 undecided) p_fix (ite (not (= fixGate_7 approved)) p_stopped loop8_phase))))))))
(define-fun loop7_gate () Int (ite (= review_7 r_none) (- 1) (ite (= reviewGate_7 undecided) 16 (ite (not (= reviewGate_7 approved)) (- 1) (ite (= review_7 r_lgtm) (- 1) (ite (not fix_7) (- 1) (ite (= fixGate_7 undecided) 17 (ite (not (= fixGate_7 approved)) (- 1) loop8_gate))))))))
(define-fun loop7_iter () Int (ite (= review_7 r_none) 7 (ite (= reviewGate_7 undecided) 7 (ite (not (= reviewGate_7 approved)) 7 (ite (= review_7 r_lgtm) 7 (ite (not fix_7) 7 (ite (= fixGate_7 undecided) 7 (ite (not (= fixGate_7 approved)) 7 loop8_iter))))))))
(define-fun loop7_lgtm () Int (ite (= review_7 r_none) (- 1) (ite (= reviewGate_7 undecided) (ite (= review_7 r_lgtm) 1 0) (ite (not (= reviewGate_7 approved)) (ite (= review_7 r_lgtm) 1 0) (ite (= review_7 r_lgtm) 1 (ite (not fix_7) 0 (ite (= fixGate_7 undecided) 0 (ite (not (= fixGate_7 approved)) 0 loop8_lgtm))))))))
(define-fun loop6_phase () Phase (ite (= review_6 r_none) p_review (ite (= reviewGate_6 undecided) p_review (ite (not (= reviewGate_6 approved)) p_stopped (ite (= review_6 r_lgtm) p_done (ite (not fix_6) p_fix (ite (= fixGate_6 undecided) p_fix (ite (not (= fixGate_6 approved)) p_stopped loop7_phase))))))))
(define-fun loop6_gate () Int (ite (= review_6 r_none) (- 1) (ite (= reviewGate_6 undecided) 14 (ite (not (= reviewGate_6 approved)) (- 1) (ite (= review_6 r_lgtm) (- 1) (ite (not fix_6) (- 1) (ite (= fixGate_6 undecided) 15 (ite (not (= fixGate_6 approved)) (- 1) loop7_gate))))))))
(define-fun loop6_iter () Int (ite (= review_6 r_none) 6 (ite (= reviewGate_6 undecided) 6 (ite (not (= reviewGate_6 approved)) 6 (ite (= review_6 r_lgtm) 6 (ite (not fix_6) 6 (ite (= fixGate_6 undecided) 6 (ite (not (= fixGate_6 approved)) 6 loop7_iter))))))))
(define-fun loop6_lgtm () Int (ite (= review_6 r_none) (- 1) (ite (= reviewGate_6 undecided) (ite (= review_6 r_lgtm) 1 0) (ite (not (= reviewGate_6 approved)) (ite (= review_6 r_lgtm) 1 0) (ite (= review_6 r_lgtm) 1 (ite (not fix_6) 0 (ite (= fixGate_6 undecided) 0 (ite (not (= fixGate_6 approved)) 0 loop7_lgtm))))))))
(define-fun loop5_phase () Phase (ite (= review_5 r_none) p_review (ite (= reviewGate_5 undecided) p_review (ite (not (= reviewGate_5 approved)) p_stopped (ite (= review_5 r_lgtm) p_done (ite (not fix_5) p_fix (ite (= fixGate_5 undecided) p_fix (ite (not (= fixGate_5 approved)) p_stopped loop6_phase))))))))
(define-fun loop5_gate () Int (ite (= review_5 r_none) (- 1) (ite (= reviewGate_5 undecided) 12 (ite (not (= reviewGate_5 approved)) (- 1) (ite (= review_5 r_lgtm) (- 1) (ite (not fix_5) (- 1) (ite (= fixGate_5 undecided) 13 (ite (not (= fixGate_5 approved)) (- 1) loop6_gate))))))))
(define-fun loop5_iter () Int (ite (= review_5 r_none) 5 (ite (= reviewGate_5 undecided) 5 (ite (not (= reviewGate_5 approved)) 5 (ite (= review_5 r_lgtm) 5 (ite (not fix_5) 5 (ite (= fixGate_5 undecided) 5 (ite (not (= fixGate_5 approved)) 5 loop6_iter))))))))
(define-fun loop5_lgtm () Int (ite (= review_5 r_none) (- 1) (ite (= reviewGate_5 undecided) (ite (= review_5 r_lgtm) 1 0) (ite (not (= reviewGate_5 approved)) (ite (= review_5 r_lgtm) 1 0) (ite (= review_5 r_lgtm) 1 (ite (not fix_5) 0 (ite (= fixGate_5 undecided) 0 (ite (not (= fixGate_5 approved)) 0 loop6_lgtm))))))))
(define-fun loop4_phase () Phase (ite (= review_4 r_none) p_review (ite (= reviewGate_4 undecided) p_review (ite (not (= reviewGate_4 approved)) p_stopped (ite (= review_4 r_lgtm) p_done (ite (not fix_4) p_fix (ite (= fixGate_4 undecided) p_fix (ite (not (= fixGate_4 approved)) p_stopped loop5_phase))))))))
(define-fun loop4_gate () Int (ite (= review_4 r_none) (- 1) (ite (= reviewGate_4 undecided) 10 (ite (not (= reviewGate_4 approved)) (- 1) (ite (= review_4 r_lgtm) (- 1) (ite (not fix_4) (- 1) (ite (= fixGate_4 undecided) 11 (ite (not (= fixGate_4 approved)) (- 1) loop5_gate))))))))
(define-fun loop4_iter () Int (ite (= review_4 r_none) 4 (ite (= reviewGate_4 undecided) 4 (ite (not (= reviewGate_4 approved)) 4 (ite (= review_4 r_lgtm) 4 (ite (not fix_4) 4 (ite (= fixGate_4 undecided) 4 (ite (not (= fixGate_4 approved)) 4 loop5_iter))))))))
(define-fun loop4_lgtm () Int (ite (= review_4 r_none) (- 1) (ite (= reviewGate_4 undecided) (ite (= review_4 r_lgtm) 1 0) (ite (not (= reviewGate_4 approved)) (ite (= review_4 r_lgtm) 1 0) (ite (= review_4 r_lgtm) 1 (ite (not fix_4) 0 (ite (= fixGate_4 undecided) 0 (ite (not (= fixGate_4 approved)) 0 loop5_lgtm))))))))
(define-fun loop3_phase () Phase (ite (= review_3 r_none) p_review (ite (= reviewGate_3 undecided) p_review (ite (not (= reviewGate_3 approved)) p_stopped (ite (= review_3 r_lgtm) p_done (ite (not fix_3) p_fix (ite (= fixGate_3 undecided) p_fix (ite (not (= fixGate_3 approved)) p_stopped loop4_phase))))))))
(define-fun loop3_gate () Int (ite (= review_3 r_none) (- 1) (ite (= reviewGate_3 undecided) 8 (ite (not (= reviewGate_3 approved)) (- 1) (ite (= review_3 r_lgtm) (- 1) (ite (not fix_3) (- 1) (ite (= fixGate_3 undecided) 9 (ite (not (= fixGate_3 approved)) (- 1) loop4_gate))))))))
(define-fun loop3_iter () Int (ite (= review_3 r_none) 3 (ite (= reviewGate_3 undecided) 3 (ite (not (= reviewGate_3 approved)) 3 (ite (= review_3 r_lgtm) 3 (ite (not fix_3) 3 (ite (= fixGate_3 undecided) 3 (ite (not (= fixGate_3 approved)) 3 loop4_iter))))))))
(define-fun loop3_lgtm () Int (ite (= review_3 r_none) (- 1) (ite (= reviewGate_3 undecided) (ite (= review_3 r_lgtm) 1 0) (ite (not (= reviewGate_3 approved)) (ite (= review_3 r_lgtm) 1 0) (ite (= review_3 r_lgtm) 1 (ite (not fix_3) 0 (ite (= fixGate_3 undecided) 0 (ite (not (= fixGate_3 approved)) 0 loop4_lgtm))))))))
(define-fun loop2_phase () Phase (ite (= review_2 r_none) p_review (ite (= reviewGate_2 undecided) p_review (ite (not (= reviewGate_2 approved)) p_stopped (ite (= review_2 r_lgtm) p_done (ite (not fix_2) p_fix (ite (= fixGate_2 undecided) p_fix (ite (not (= fixGate_2 approved)) p_stopped loop3_phase))))))))
(define-fun loop2_gate () Int (ite (= review_2 r_none) (- 1) (ite (= reviewGate_2 undecided) 6 (ite (not (= reviewGate_2 approved)) (- 1) (ite (= review_2 r_lgtm) (- 1) (ite (not fix_2) (- 1) (ite (= fixGate_2 undecided) 7 (ite (not (= fixGate_2 approved)) (- 1) loop3_gate))))))))
(define-fun loop2_iter () Int (ite (= review_2 r_none) 2 (ite (= reviewGate_2 undecided) 2 (ite (not (= reviewGate_2 approved)) 2 (ite (= review_2 r_lgtm) 2 (ite (not fix_2) 2 (ite (= fixGate_2 undecided) 2 (ite (not (= fixGate_2 approved)) 2 loop3_iter))))))))
(define-fun loop2_lgtm () Int (ite (= review_2 r_none) (- 1) (ite (= reviewGate_2 undecided) (ite (= review_2 r_lgtm) 1 0) (ite (not (= reviewGate_2 approved)) (ite (= review_2 r_lgtm) 1 0) (ite (= review_2 r_lgtm) 1 (ite (not fix_2) 0 (ite (= fixGate_2 undecided) 0 (ite (not (= fixGate_2 approved)) 0 loop3_lgtm))))))))
(define-fun loop1_phase () Phase (ite (= review_1 r_none) p_review (ite (= reviewGate_1 undecided) p_review (ite (not (= reviewGate_1 approved)) p_stopped (ite (= review_1 r_lgtm) p_done (ite (not fix_1) p_fix (ite (= fixGate_1 undecided) p_fix (ite (not (= fixGate_1 approved)) p_stopped loop2_phase))))))))
(define-fun loop1_gate () Int (ite (= review_1 r_none) (- 1) (ite (= reviewGate_1 undecided) 4 (ite (not (= reviewGate_1 approved)) (- 1) (ite (= review_1 r_lgtm) (- 1) (ite (not fix_1) (- 1) (ite (= fixGate_1 undecided) 5 (ite (not (= fixGate_1 approved)) (- 1) loop2_gate))))))))
(define-fun loop1_iter () Int (ite (= review_1 r_none) 1 (ite (= reviewGate_1 undecided) 1 (ite (not (= reviewGate_1 approved)) 1 (ite (= review_1 r_lgtm) 1 (ite (not fix_1) 1 (ite (= fixGate_1 undecided) 1 (ite (not (= fixGate_1 approved)) 1 loop2_iter))))))))
(define-fun loop1_lgtm () Int (ite (= review_1 r_none) (- 1) (ite (= reviewGate_1 undecided) (ite (= review_1 r_lgtm) 1 0) (ite (not (= reviewGate_1 approved)) (ite (= review_1 r_lgtm) 1 0) (ite (= review_1 r_lgtm) 1 (ite (not fix_1) 0 (ite (= fixGate_1 undecided) 0 (ite (not (= fixGate_1 approved)) 0 loop2_lgtm))))))))
(define-fun loop0_phase () Phase (ite (= review_0 r_none) p_review (ite (= reviewGate_0 undecided) p_review (ite (not (= reviewGate_0 approved)) p_stopped (ite (= review_0 r_lgtm) p_done (ite (not fix_0) p_fix (ite (= fixGate_0 undecided) p_fix (ite (not (= fixGate_0 approved)) p_stopped loop1_phase))))))))
(define-fun loop0_gate () Int (ite (= review_0 r_none) (- 1) (ite (= reviewGate_0 undecided) 2 (ite (not (= reviewGate_0 approved)) (- 1) (ite (= review_0 r_lgtm) (- 1) (ite (not fix_0) (- 1) (ite (= fixGate_0 undecided) 3 (ite (not (= fixGate_0 approved)) (- 1) loop1_gate))))))))
(define-fun loop0_iter () Int (ite (= review_0 r_none) 0 (ite (= reviewGate_0 undecided) 0 (ite (not (= reviewGate_0 approved)) 0 (ite (= review_0 r_lgtm) 0 (ite (not fix_0) 0 (ite (= fixGate_0 undecided) 0 (ite (not (= fixGate_0 approved)) 0 loop1_iter))))))))
(define-fun loop0_lgtm () Int (ite (= review_0 r_none) (- 1) (ite (= reviewGate_0 undecided) (ite (= review_0 r_lgtm) 1 0) (ite (not (= reviewGate_0 approved)) (ite (= review_0 r_lgtm) 1 0) (ite (= review_0 r_lgtm) 1 (ite (not fix_0) 0 (ite (= fixGate_0 undecided) 0 (ite (not (= fixGate_0 approved)) 0 loop1_lgtm))))))))
(define-fun e_phase () Phase (ite (not plan) p_plan (ite (= planGate undecided) p_plan (ite (not (= planGate approved)) p_stopped (ite (not impl) p_implement (ite (= implGate undecided) p_implement (ite (not (= implGate approved)) p_stopped loop0_phase)))))))
(define-fun e_gate () Int (ite (not plan) (- 1) (ite (= planGate undecided) 0 (ite (not (= planGate approved)) (- 1) (ite (not impl) (- 1) (ite (= implGate undecided) 1 (ite (not (= implGate approved)) (- 1) loop0_gate)))))))
(define-fun e_iter () Int (ite (not plan) 0 (ite (= planGate undecided) 0 (ite (not (= planGate approved)) 0 (ite (not impl) 0 (ite (= implGate undecided) 0 (ite (not (= implGate approved)) 0 loop0_iter)))))))
(define-fun e_lgtm () Int (ite (not plan) (- 1) (ite (= planGate undecided) (- 1) (ite (not (= planGate approved)) (- 1) (ite (not impl) (- 1) (ite (= implGate undecided) (- 1) (ite (not (= implGate approved)) (- 1) loop0_lgtm)))))))
; src/engine.ts TERMINAL_PHASES
(define-fun terminalPhase ((p Phase)) Bool (or (= p p_done) (= p p_stopped) (= p p_exhausted)))
; real: the run status smithers reports (`realStatus`); s_absent = undefined
(declare-const real Status)
; src/engine.ts isTerminalRunStatus
(define-fun terminalRun () Bool (or (= real s_finished) (= real s_failed) (= real s_cancelled)))
(define-fun needs () Bool (and (= e_gate (- 1)) (not (terminalPhase e_phase))))
(define-fun terminalBeforeGate () Bool (and needs terminalRun))
; src/engine.ts lifecycleStatus
(define-fun lifecycle () Status
  (ite (= real s_failed) s_failed
  (ite (= real s_cancelled) s_cancelled
  (ite (or (= e_phase p_done) (= e_phase p_exhausted)) s_finished
  (ite (= e_phase p_stopped) (ite (= real s_absent) s_finished real)
  (ite (not (= e_gate (- 1))) s_waiting_approval
  (ite (= real s_finished) s_finished s_running)))))))
(define-fun status () Status (ite terminalBeforeGate s_failed lifecycle))
(define-fun needsResume () Bool (and needs (not terminalBeforeGate)))

; negated claim
(assert (not (and
    (not (and (not (= e_gate (- 1))) needsResume))
    (=> (not (= e_gate (- 1))) (or (= status s_waiting_approval) (= status s_failed) (= status s_cancelled)))
    (=> needsResume (and (= status s_running) (not terminalRun)))
    (=> (= status s_waiting_approval) (or (not (= e_gate (- 1))) (= e_phase p_stopped))))))

(check-sat)
