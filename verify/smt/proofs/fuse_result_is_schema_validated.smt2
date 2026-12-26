;; ==========================================================================
;; Theorem : fuse_result_is_schema_validated
;; Suite   : verify/smt/run_smt_suite.py (generated; do not edit by hand)
;; Claim   :
;;   fuseWith returns only when the synthesizer row exists and coerces to the requested
;;   schema; otherwise it throws FusionError. A returned result therefore always carries
;;   a schema-valid output, a schema-valid judgment (the judge's, or the empty fallback),
;;   and only schema-valid panel rows. Failed panelists and a failed judge degrade the
;;   result; a failed synthesizer never does so silently.
;; Notes   :
;;   A decision-table transcription: its value is the source pin on fuseWith and the coercers.
;; Models  :
;;   src/fusion.ts::fuseWith  (pinned in verify/smt/model_pins.json)
;;   src/fusion.ts::synthesisStorage  (pinned in verify/smt/model_pins.json)
;;   src/coerce.ts::coerceToSchema  (pinned in verify/smt/model_pins.json)
;;   src/coerce.ts::safeCoerce  (pinned in verify/smt/model_pins.json)
;; Method  : assert the hypotheses and the NEGATION of the claim. `unsat` means no
;;           counterexample exists.
;; Expect  : unsat
;; ==========================================================================
(set-info :status unsat)
(set-logic QF_LIA)

; --- src/fusion.ts fuseWith (after the run) ---
(declare-const outputRow Bool)        ; loadOutputs(...).synthesis.at(-1) !== undefined
(declare-const packed Bool)           ; strict or open object stored in a payload column
(declare-const payloadCoerces Bool)   ; coerceToSchema(schema, outputRow.payload) succeeds
(declare-const flatCoerces Bool)      ; coerceToSchema(schema, outputRow) succeeds
(define-fun outputCoerces () Bool (ite packed payloadCoerces flatCoerces))
(declare-const outputValid Bool)      ; the schema accepts the value coerceToSchema returned
(declare-const judgmentRow Bool)      ; loadOutputs(...).judgment.at(-1) !== undefined
(declare-const judgmentRecovers Bool) ; safeCoerce(judgment, row) !== undefined
(declare-const judgmentValid Bool)    ; the judgment schema accepts the recovered row
(declare-const emptyJudgmentValid Bool)
(declare-const panelRowRecovers Bool) ; safeCoerce(panelResponse, row) !== undefined, for an arbitrary row
(declare-const panelRowValid Bool)
(define-fun returns () Bool (and outputRow outputCoerces))
(define-fun throwsFusionError () Bool (not returns))
(define-fun usesJudgeRow () Bool (and judgmentRow judgmentRecovers))
(define-fun resultJudgmentValid () Bool (ite usesJudgeRow judgmentValid emptyJudgmentValid))
(define-fun panelRowKept () Bool panelRowRecovers)

; hypothesis: coerceToSchema returns schema-valid data or throws
(assert (=> outputCoerces outputValid))
; hypothesis: safeCoerce returns schema-valid data or undefined
(assert (and (=> judgmentRecovers judgmentValid) (=> panelRowRecovers panelRowValid)))
; hypothesis: the empty judgment satisfies the judgment schema (test/unit/schemas.test.ts)
(assert emptyJudgmentValid)
; negated claim
(assert (not (and
    (=> returns (and outputValid resultJudgmentValid))
    (=> panelRowKept panelRowValid)
    (=> (not outputRow) throwsFusionError)
    (=> (not outputCoerces) throwsFusionError)
    (=> (and packed (not payloadCoerces)) throwsFusionError)
    (=> (and (not packed) (not flatCoerces)) throwsFusionError)
    (=> (and outputRow outputCoerces (not judgmentRow)) returns))))

(check-sat)
