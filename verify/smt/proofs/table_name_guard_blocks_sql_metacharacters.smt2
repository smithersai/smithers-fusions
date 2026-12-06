;; ==========================================================================
;; Theorem : table_name_guard_blocks_sql_metacharacters
;; Suite   : verify/smt/run_smt_suite.py (generated; do not edit by hand)
;; Claim   :
;;   Every table name assertSafeTableName accepts (/^[A-Za-z_][A-Za-z0-9_]*$/) is non-empty and
;;   contains none of the characters that could end the identifier or start another SQL
;;   token: quotes, backtick, space, tab, newline, NUL, `;` `(` `)` `-` `,` `.` `*` `/` `\` `=` `%`.
;;   readOutputs interpolates only such names into its SELECT.
;; Notes   :
;;   That readOutputs calls the guard before opening the database is checked structurally.
;; Models  :
;;   src/outputs.ts::assertSafeTableName  (pinned in verify/smt/model_pins.json)
;;   src/outputs.ts::readOutputs  (pinned in verify/smt/model_pins.json)
;; Method  : assert the hypotheses and the NEGATION of the claim. `unsat` means no
;;           counterexample exists.
;; Expect  : unsat
;; ==========================================================================
(set-info :status unsat)
(set-logic QF_SLIA)

; --- src/outputs.ts assertSafeTableName: /^[A-Za-z_][A-Za-z0-9_]*$/ ---
(declare-const table String)
(define-fun letter () RegLan (re.union (re.range "A" "Z") (re.range "a" "z") (str.to_re "_")))
(define-fun safe () RegLan (re.++ letter (re.* (re.union letter (re.range "0" "9")))))
(define-fun metachar () RegLan (re.union (str.to_re "\u{3b}") (str.to_re "\u{27}") (str.to_re "\u{22}") (str.to_re "\u{20}") (str.to_re "\u{28}") (str.to_re "\u{29}") (str.to_re "\u{2d}") (str.to_re "\u{60}") (str.to_re "\u{2c}") (str.to_re "\u{2e}") (str.to_re "\u{2a}") (str.to_re "\u{2f}") (str.to_re "\u{5c}") (str.to_re "\u{3d}") (str.to_re "\u{25}") (str.to_re "\u{a}") (str.to_re "\u{9}") (str.to_re "\u{0}")))

; hypothesis: the guard accepts the table name
(assert (str.in_re table safe))
; negated claim
(assert (not (and (>= (str.len table) 1)
    (not (str.in_re table (re.inter safe (re.++ re.all metachar re.all)))))))

(check-sat)
