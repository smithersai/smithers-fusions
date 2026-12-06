;; ==========================================================================
;; Theorem : default_judge_first_present_in_priority
;; Suite   : verify/smt/run_smt_suite.py (generated; do not edit by hand)
;; Claim   :
;;   defaultJudge picks the first registered provider in its priority order
;;   (claude-code > codex > gemini > antigravity > kimi > anthropic-api > openai-api > gemini-api):
;;   the chosen provider is registered, no higher-priority provider is, a registered
;;   claude-code account always wins, and the loop finds a judge whenever any account
;;   exists (the trailing `accounts[0]` fallback is unreachable).
;; Notes   :
;;   That `order` lists every ACCOUNT_CLASSES provider exactly once is checked structurally
;;   when this file is generated; the suite fails if it does not.
;; Models  :
;;   src/agents.ts::defaultJudge  (pinned in verify/smt/model_pins.json)
;;   src/agents.ts::ACCOUNT_CLASSES  (pinned in verify/smt/model_pins.json)
;; Method  : assert the hypotheses and the NEGATION of the claim. `unsat` means no
;;           counterexample exists.
;; Expect  : unsat
;; ==========================================================================
(set-info :status unsat)
(set-logic QF_LIA)

; --- src/agents.ts defaultJudge ---
; present_i: an account of provider i is registered. 0 = claude-code, 1 = codex, 2 = gemini, 3 = antigravity, 4 = kimi, 5 = anthropic-api, 6 = openai-api, 7 = gemini-api
(declare-const present_0 Bool)
(declare-const present_1 Bool)
(declare-const present_2 Bool)
(declare-const present_3 Bool)
(declare-const present_4 Bool)
(declare-const present_5 Bool)
(declare-const present_6 Bool)
(declare-const present_7 Bool)
; the `for (const provider of order)` loop: index of the provider returned, -1 = fell through
(define-fun chosen () Int
  (ite present_0 0 (ite present_1 1 (ite present_2 2 (ite present_3 3 (ite present_4 4 (ite present_5 5 (ite present_6 6 (ite present_7 7 (- 1))))))))))

; hypothesis: at least one account is registered
(assert (or
    present_0
    present_1
    present_2
    present_3
    present_4
    present_5
    present_6
    present_7))
; negated claim
(assert (not (and
    (not (= chosen (- 1)))
    (=> present_0 (= chosen 0))
    (=> (= chosen 0) present_0)
    (=> (= chosen 1) (and present_1 (not (or present_0))))
    (=> (= chosen 2) (and present_2 (not (or present_0 present_1))))
    (=> (= chosen 3) (and present_3 (not (or present_0 present_1 present_2))))
    (=> (= chosen 4) (and present_4 (not (or present_0 present_1 present_2 present_3))))
    (=> (= chosen 5) (and present_5 (not (or present_0 present_1 present_2 present_3 present_4))))
    (=> (= chosen 6) (and present_6 (not (or present_0 present_1 present_2 present_3 present_4 present_5))))
    (=> (= chosen 7) (and present_7 (not (or present_0 present_1 present_2 present_3 present_4 present_5 present_6)))))))

(check-sat)
