;; ==========================================================================
;; Theorem : schema_fail_fast_rejects_unrecoverable_output
;; Suite   : verify/smt/run_smt_suite.py (generated; do not edit by hand)
;; Claim   :
;;   For a structured (object/array) task output under an output schema, the fail-fast
;;   wrapper has exactly two outcomes: replace the output with a schema-valid recovered
;;   value, or throw the non-retryable INVALID_OUTPUT error. It never passes an
;;   unvalidated structured output through to smithers, never throws on a recoverable
;;   one, and `_output` takes precedence over `output`.
;; Notes   :
;;   A decision-table transcription: its value is the source pin. Any edit to the wrapper,
;;   the field precedence, or safeCoerce fails the suite until this model is re-reviewed.
;; Models  :
;;   src/fusion.ts::schemaFailFastAgent  (pinned in verify/smt/model_pins.json)
;;   src/fusion.ts::structuredOutputFromResult  (pinned in verify/smt/model_pins.json)
;;   src/fusion.ts::isStructuredFailFastCandidate  (pinned in verify/smt/model_pins.json)
;;   src/coerce.ts::safeCoerce  (pinned in verify/smt/model_pins.json)
;; Method  : assert the hypotheses and the NEGATION of the claim. `unsat` means no
;;           counterexample exists.
;; Expect  : unsat
;; ==========================================================================
(set-info :status unsat)
(set-logic QF_LIA)

; --- src/fusion.ts schemaFailFastAgent / structuredOutputFromResult ---
(declare-const hasSchema Bool)         ; args.outputSchema has a safeParse
(declare-const hasUnderscore Bool)     ; result._output is neither undefined nor null
(declare-const hasOutput Bool)         ; result.output is neither undefined nor null
(declare-const candidate Bool)         ; isStructuredFailFastCandidate(value): an object or array
(declare-const recovers Bool)          ; safeCoerce(schema, value) !== undefined
(declare-const recoveredValid Bool)    ; the schema accepts the value safeCoerce returned
; field read: 0 = none, 1 = `_output`, 2 = `output`
(define-fun field () Int (ite hasUnderscore 1 (ite hasOutput 2 0)))
(define-fun present () Bool (not (= field 0)))
(define-fun guarded () Bool (and hasSchema present candidate))
; outcome: 0 = result returned untouched, 1 = structured field replaced by the recovered value, 2 = throw
(define-fun outcome () Int (ite guarded (ite recovers 1 2) 0))
(define-fun replacedField () Int (ite (= outcome 1) field 0))

; hypothesis: safeCoerce only returns schema-valid data (fuzzed: test/fuzz/coerce.fuzz.ts)
(assert (=> recovers recoveredValid))
; negated claim
(assert (not (and
    (=> guarded (or (= outcome 2) (and (= outcome 1) recoveredValid)))
    (= (= outcome 2) (and guarded (not recovers)))
    (=> hasUnderscore (= field 1))
    (=> (= outcome 1) (= replacedField field))
    (=> (not hasSchema) (= outcome 0)))))

(check-sat)
