# Sources

Repository facts are from `smithersai/smithers-fusions` at `2e4bc9553d5e3002624bd484335065acb3ce7e23` (18 December 2026).
Registry facts were read on 25 December 2026; the exact time is `fetchedAt` in `data/state.json`.

| Claim | Primary source |
| --- | --- |
| 50 commits in June, 9 in December | `git log` on main, by author date |
| npm serves 0.1.0, published 2026-06-17 | https://registry.npmjs.org/smithers-fusions |
| main is 0.1.1, dated 2026-12-18 | `package.json`, `CHANGELOG.md` |
| Download and dependent counts, all packages | https://registry.npmjs.org/-/v1/search (`downloads`, `dependents`) |
| Peer descriptions | same search records, kept in `data/state.json` |
| 0.1.0 returns an empty judgment | own run in `data/trace-npm-0.1.0.json`; cause in `CHANGELOG.md` 0.1.1 |
| 190 tests, 40 audit scopes, clean type check | own runs, `data/checks.json` |
| 73 theorems, 420,000 vectors, 186,040 fuzz inputs | `README.md`, project-reported for 2026-12-06 |
| Commands, 16-round limit, skill and MCP server | `README.md`, `src/pipeline.ts` |
| Tutorial outputs | own run, `data/loop.json` |
| Request trace | own run, `data/trace.json` |
| Code excerpts, retry and timeout defaults | `src/fusion.ts`, `src/coerce.ts` |

Not available: active users, GitHub stars and issues (API refused in the recording environment), daily download
history (npm downloads API refused), and any usage split between commands.
