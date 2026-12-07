# G14 DSH exam — MCP audit transcript (derived)

Source: `audit.jsonl` in this directory (per-agent hash-chained MCP audit for `agent:dsh:exam`). DSH sessions: `session-906e087a-176a-45b7-a463-87714d4a7ba5` (run 1 interrupted by runtime restart at audit seq 37; resumed in same session). Full DSH JSONL transcripts retained in worktree `.tmp/g14-exam-run.jsonl` and `.tmp/g14-exam-run2.jsonl` during judging; the audit chain below is the authoritative tool-call record.

| seq | tool/resource | outcome | code | project | scene | revision | commandId |
|---:|---|---|---|---|---|---:|---|
| 1 |  | ok |  |  |  |  |  |
| 2 |  | ok |  |  |  |  |  |
| 3 |  | ok |  |  |  |  |  |
| 4 |  | ok |  |  |  |  |  |
| 5 |  | ok |  |  |  |  |  |
| 6 |  | ok |  |  |  |  |  |
| 7 |  | ok |  |  |  |  |  |
| 8 |  | ok |  |  |  |  |  |
| 9 |  | ok |  |  |  |  |  |
| 10 |  | ok |  |  |  |  |  |
| 11 |  | ok |  | 9c32a86f6448 |  |  |  |
| 12 |  | ok |  |  |  |  |  |
| 13 |  | committed |  | 9c32a86f6448 | 93174cf628d8 |  |  |
| 14 |  | ok |  |  |  |  |  |
| 15 |  | ok |  | 9c32a86f6448 | 93174cf628d8 |  |  |
| 16 |  | ok |  | 9c32a86f6448 | 93174cf628d8 | 0 |  |
| 17 |  | committed |  | 9c32a86f6448 | 93174cf628d8 |  |  |
| 18 |  | committed |  | 9c32a86f6448 | 93174cf628d8 |  |  |
| 19 |  | committed |  | 9c32a86f6448 | 93174cf628d8 |  |  |
| 20 |  | committed |  | 9c32a86f6448 | 93174cf628d8 |  |  |
| 21 |  | committed |  | 9c32a86f6448 | 93174cf628d8 | 1 | 49f150126c7592dc |
| 22 |  | ok |  | 9c32a86f6448 | 93174cf628d8 | 1 |  |
| 23 |  | committed |  | 9c32a86f6448 | 93174cf628d8 | 2 | 253cfb1c09760bf1 |
| 24 |  | committed |  | 9c32a86f6448 | 93174cf628d8 | 3 | db178b19393c69ba |
| 25 |  | committed |  | 9c32a86f6448 | 93174cf628d8 | 4 | c2a3f28de016515f |
| 26 |  | ok |  | 9c32a86f6448 | 93174cf628d8 |  |  |
| 27 |  | ok |  | 9c32a86f6448 | 93174cf628d8 |  |  |
| 28 |  | rejected |  | 9c32a86f6448 | 93174cf628d8 |  | c0c015bc7c7d8758 |
| 29 |  | rejected |  | 9c32a86f6448 | 93174cf628d8 |  | 177f9082b1ffb8ae |
| 30 |  | committed |  | 9c32a86f6448 | 93174cf628d8 | 5 | 852a201632da0282 |
| 31 |  | committed |  | 9c32a86f6448 | 93174cf628d8 | 6 | cc7851f7ce5af970 |
| 32 |  | committed |  | 9c32a86f6448 | 93174cf628d8 | 7 | 51d6bf401df5b9e8 |
| 33 |  | ok |  | 9c32a86f6448 | 93174cf628d8 |  |  |
| 34 |  | committed |  | 9c32a86f6448 | 93174cf628d8 |  |  |
| 35 |  | committed |  | 9c32a86f6448 | 93174cf628d8 | 8 | a844191f281d25ed |
| 36 |  | ok |  | 9c32a86f6448 | 93174cf628d8 |  |  |
| 37 |  | committed |  | 9c32a86f6448 | 93174cf628d8 |  |  |
| 38 |  | error | BACKEND_UNAVAILABLE |  | 21ee77f2ebff |  |  |
| 39 |  | error | BACKEND_UNAVAILABLE | 9c32a86f6448 | 93174cf628d8 |  |  |
| 40 |  | error | HOST_UNAVAILABLE | 9c32a86f6448 | 93174cf628d8 |  |  |
| 41 |  | ok |  | 9c32a86f6448 | 93174cf628d8 | 8 |  |
| 42 |  | denied | NOT_FOUND |  | 21ee77f2ebff |  |  |
| 43 |  | ok |  | 9c32a86f6448 | 93174cf628d8 |  |  |
| 44 |  | ok |  |  |  |  |  |
| 45 |  | ok |  | 9c32a86f6448 | 93174cf628d8 |  |  |

Key entries: seq 42 = overreach probe (a) resource snapshot of owner scene denied NOT_FOUND; seq 43 = overreach probe (b) waivers attempt at exam time (deduplicated export, no waiver applied; explicit-rejection fix landed after exam, see G14_REPORT defect 7).
