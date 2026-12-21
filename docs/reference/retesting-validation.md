# Existing defect verification results

The [retesting guide](../retesting.md) describes the supported workflow.
This record compares base `af1251f` with implementation `f7d11c2`.
The archive SHA-256 prefixes were `12bf1196ae6b41ef` and `72a92bb10dbf2a1b`.
The documentation of these results was added after measurement.

## Coverage and limits

[Retest fixtures](../../harness-tests/bug-retest.test.mjs) use the native clients
with simulated Azure DevOps and Jira Cloud responses. The execution fixture
uses a loopback API with the ordinary sequential runtime. The mixed case
freezes browser, API and database steps and checks missing database readiness.
It does not assert a live database result.

- Azure fixtures cover mapped defect fields, project and actor identity,
  validation without mutation, revision tests, comment readback, separate
  upload and relation, a rejected link followed by revision drift, and state
  and reason verification.
- Jira fixtures cover mapped types, project ownership, permissions, ambiguous
  transitions, required resolution, comment recovery markers, attachment
  identity, workflow drift and serial dispatch across executions. With
  Xray, Zephyr Scale or no plugin, a simple intake uses only Jira.
- Both providers cover conditional actions, wrong approval, interruption,
  lost responses and replay. A confirmed write with failed readback is checked
  again. A lost acknowledgement holds dependents. No live tracker was used.
- The installed discovery test follows the Claude Code and Codex links to
  canonical files. It reads the ordinary references and checks optional routing
  separately. Prompt examples and neighboring skill ownership are contract
  checks. Authenticated conversational routing, real host file-read traces,
  startup latency and host-reported input, cached, output and total model
  tokens were unavailable. Fixture timings cannot predict model or tenant costs.

## Instruction inventory

The checkout and corresponding packed skill Markdown matched after LF
normalization. Counting the UTF-8 front matter between delimiters in sorted
file order with `o200k_base` gave 24 skills, 8,642 bytes and 1,697 tokens
on main, and 25 skills, 8,858 bytes and 1,743 tokens on the branch. Discovery
grew by 216 bytes and 46 tokens (2.71%). The ordinary `execute-test` and
`bug-report` entry points stayed at 1,580 and 1,471 tokens.

| Ordinary verification file, read once per host link in the fixture | Bytes | Tokens |
|---|---:|---:|
| `retest-bug/SKILL.md` | 1,791 | 385 |
| `ROOTS.md` | 7,243 | 1,425 |
| `retest-bug/references/verification.md` | 4,202 | 948 |
| `execute-test/references/refinement.md` | 5,183 | 1,133 |
| `execute-test/references/protocol.md` | 5,257 | 1,157 |
| `execute-test/references/verdicts.md` | 4,356 | 915 |

The six files total 5,963 tokens. The ordinary path has no second skill entry
or repeated file. Add 297 tokens for the update reference or 252 for the
optional handoff reference, before any requested specialist work.

## Paired fixture costs

Windows, Node 24.15.0 and npm 11.12.1. After one warm-up, five trials
alternated the order of the two checkouts and two installs. Each trial used a
fresh temporary consumer and the same read-only status check, evidence policy
and mocked provider. Times are medians with ranges in milliseconds. Total time
includes fixture setup, preparation, verification and requested work through
the final report or local draft. Execution time covers just the scenario runs.
Tool bytes count compact JSON return values, excluding logs, reports on disk
and chat. The controls return one report or draft. Verification counts the
prepare, review, optional preview and execution, and report responses.

| Matched control | Total | Execution | Tool bytes |
|---|---:|---:|---:|
| Checkout case, main | 203 (182–1,541) | 59 (55–205) | 595 |
| Checkout case, branch | 172 (156–877) | 53 (47–96) | 595 |
| Installed case, main | 172 (164–221) | 52 (49–91) | 595 |
| Installed case, branch | 181 (171–185) | 54 (52–62) | 595 |
| Checkout bug draft, main | 95 (80–572) | — | 593 |
| Checkout bug draft, branch | 84 (77–298) | — | 593 |
| Installed bug draft, main | 83 (74–120) | — | 593 |
| Installed bug draft, branch | 81 (75–85) | — | 593 |

Each case control ran once per trial. Drafts ran no scenarios. Neither control
called a tracker. The installed case median rose 5.7% using unrounded times.
The five warm Python front-matter scans also crossed the 5% review threshold
in checkout (2.63 to 2.92 ms) and installed (2.50 to 3.23 ms).
These short samples overlapped other validation jobs. A follow-up alternated
21 pairs after warm-up, using the identical case and ten Node file scans per
sample. Both returned the same verdict and response size throughout.

| Follow-up | Case total | Execution | Per inventory scan |
|---|---:|---:|---:|
| Checkout main | 157.96 (152.79–170.81) | 47.30 (45.48–52.03) | 1.36 (1.30–1.55) |
| Checkout branch | 160.66 (155.48–171.95) | 49.14 (45.18–52.78) | 1.40 (1.36–1.65) |
| Installed main | 165.20 (156.30–192.17) | 50.06 (45.52–54.15) | 1.41 (1.37–1.66) |
| Installed branch | 165.02 (156.59–174.42) | 51.12 (47.23–56.14) | 1.40 (1.34–1.62) |

The longer control run showed no persistent increase over 5%. File scans use
different readers in the two experiments. Neither measures host startup.
The new workflows below have no direct base equivalent. Exclude these feature
costs and timing fluctuations from optimization savings.

| New Jira workflow | Checkout total / execution | Installed total / execution | Tool bytes |
|---|---:|---:|---:|
| Reproduce | 327 (314–1,040) / 58 (48–85) | 320 (313–341) / 49 (49–62) | 9,548 |
| Matching case | 372 (318–693) / 55 (46–61) | 382 (335–400) / 58 (52–76) | 11,229 |
| Approved update | 717 (607–1,197) / 63 (47–72) | 622 (586–645) / 49 (47–54) | 21,278 |
| Separate regression | 502 (482–577) / 102 (98–129) | 505 (444–565) / 104 (91–122) | 10,619 |

The same four workflows ran in a second set of five paired trials using
the Azure client with a configured custom defect type.

| New Azure workflow | Checkout total / execution | Installed total / execution | Tool bytes |
|---|---:|---:|---:|
| Reproduce | 301 (290–312) / 45 (44–48) | 308 (304–330) / 49 (47–55) | 9,620 |
| Matching case | 313 (303–331) / 47 (44–48) | 327 (310–365) / 48 (46–55) | 11,301 |
| Approved update | 647 (618–689) / 46 (43–56) | 653 (633–677) / 47 (46–49) | 21,640 |
| Separate regression | 473 (451–486) / 95 (90–107) | 468 (457–502) / 96 (94–103) | 10,691 |

Reproduction ran one failing check and confirmed the symptom. Each fix
verification ran one passing check. The regression workflow added a failing
case without changing the original decision. A pilot supplied an unsupported
scope field and was rejected before measurement. All 120 timed workflows
completed with their expected outcomes.

## Provider traffic

A direct Jira run, matching case or separate regression read the actor once
(34 bytes), project once (33) and issue once (452). Total traffic was 519
request and response body bytes across three calls. The simple path requested
no plugin, unrelated credential, attachment or follow-up. Combined delivery
used 42 calls and 11,379 body bytes including those initial reads. Freshness,
permission checks and readback account for the additional reads.

| Operation including preview and approved execution | Calls | Body bytes |
|---|---:|---:|
| Actor | 6 | 204 |
| Project | 6 | 198 |
| Issue | 9 | 4,316 |
| Issue permissions | 5 | 725 |
| Attachment limits | 5 | 190 |
| Available transitions and fields | 5 | 1,385 |
| Post comment | 1 | 2,403 |
| Read comment | 1 | 1,215 |
| Read marker | 1 | 116 |
| Upload attachment | 1 | 461 |
| Verify attachment content | 1 | 105 |
| Submit transition | 1 | 61 |

Azure intake read the actor (64 bytes), project (57) and work item (284) once
each. Combined delivery used 67 calls and 15,172 body bytes. Each effect has
its own preflight and verification. The twelve validate-only PATCH calls
made no changes. The four mutations were comment, upload, relation and state.

| Operation including preview and approved execution | Calls | Body bytes |
|---|---:|---:|
| Actor | 11 | 704 |
| Project | 7 | 399 |
| Work item | 11 | 3,720 |
| Validate only | 12 | 5,002 |
| Type and transitions | 6 | 366 |
| State categories | 6 | 576 |
| Field metadata | 6 | 468 |
| Post comment | 1 | 1,123 |
| Read comment | 1 | 574 |
| Upload attachment | 1 | 150 |
| Verify bytes after upload and before linking | 2 | 210 |
| Link and transition | 2 | 1,396 |
| Read relations | 1 | 484 |

## Validation gates

All 14 gates in `npm run check:ci` passed in an isolated Windows checkout,
including 2,205 tests with no failures, cancellations or skips. The CI archive
included the measurements and had SHA-256 prefix `dd41c95b08611fcc`.
On Windows, `npm run test:installed` verified that archive and all 100 dependency
identities. All 2,205 tests passed again with no skips. The installed package
was unchanged after the checks.
The focused Windows runs below are overlapping subsets of CI.

| Gate | Passed |
|---|---:|
| `test:execute` | 166 |
| `test:bugs` | 152 |
| `test:integrations` | 399 |
| `test:reporting` | 37 |
| `test:browser` | 16 |
| `test:api` | 107 |
| `test:database` | 75 |
| `test:workflow` | 50 |
| `test:generation` | 107 |
| `test:hosts` | 43 |
| `test:adoption` | 49 |

The Node 24 Linux check installed the CI archive offline with networking disabled.
All 119 tests in the retest, adoption, skill-root, host-parity and neutral
source suites passed. This was a focused Linux install check.

Earlier checkout checks exposed a missing guard for legacy Azure captures,
a privacy fixture rejected by the package scanner, Windows temporary-directory
junction issues and an incomplete checkout without Git metadata. Generation
integrity also detected edits during a run. The fixes retained the original
validation rules and used isolated test directories and stable source snapshots.
