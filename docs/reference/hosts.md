# Hosts, discovery and parity

Claude Code and Codex use one maintained convention library and the same deterministic
runtimes. Native packaging, discovery and hooks adapt interfaces without forking
POM rules or domain execution. See [architecture](../architecture.md) and
[getting started](../getting-started.md) for ownership and adoption.

## Canonical skills and roots

Package `.agents/skills/` is canonical. Claude metadata points to it; consumer
`.claude/skills/` and `.agents/skills/` link to the same content. Resolve links before
following relative references. Use the name actually discovered by the host; Codex
may report a qualified name such as `itestflow-harness:element-locators`.

`resolveSkillRoots({packageRoot, projectRoot, runRoot})` in `scripts/lib/skill-roots.mjs`
requires explicit absolute roots. Consumer run storage stays outside immutable package
content, even when installed within node_modules. Resolved links must preserve
containment. Custom skills/instructions/settings are preserved; conflicts require
review. Mutable sources, knowledge and evidence belong to the consumer.
See [ROOTS.md](../../.agents/skills/ROOTS.md).

Both hosts expose canonical `project-context`, `context-update` and `context-qa` skills. They share
the same [context contract](../project-context.md), provider-scoped Azure or Jira
selection and hash-bound file-reader receipts for selected documents. Reader availability varies by host; unsupported or
partial extraction stays visible. Source retrieval and refresh are explicit workflows;
explicitly invoked Q&A reads saved snapshots without fetching references.
The managed instructions activate `context-qa` only on explicit user invocation.
Claude Code uses `disable-model-invocation: true` in the canonical skill frontmatter;
Codex uses `policy.allow_implicit_invocation: false` in its `agents/openai.yaml`.
Ordinary project, Git, business and general questions use normal workflows. The
[captured-only Q&A boundary](../context-qa.md) covers only the invoked request and
necessary clarifications; another snapshot-only answer requires reinvocation.

Discovery alone is not behavioral proof. A host must actually load/read the canonical
skill and references, execute the requested task and leave package content unchanged.
Final prose claiming reads does not replace successful native receipts with contents.

## Optional Graphify evaluation

A consumer project may evaluate standalone Graphify for cross-file relationship
questions that remain costly with focused source search. Compare the same real tasks:
find a business method to reuse, identify callers affected by a change, and trace a
test through its business methods to utilities. Check source references, missed
relationships, setup effort and graph refresh effort.

For an evaluation, follow the
[official setup guidance](https://github.com/Graphify-Labs/graphify#install), selecting
project-scoped registration and reviewing its instruction and hook changes. Verify
graph results against current files. Generated indexes are not approved knowledge;
review and sanitization are required before promoting any facts. POM conventions and
review/execution gates continue to apply.

Graphify's absence never affects harness installation or readiness. Harness setup
does not install Graphify or configure an adapter or hooks for it.

## Optional hooks and permissions

[host.mjs](../../scripts/hooks/host.mjs) translates native events into the advisory
guard. Claude shell/edit/failure events differ from Codex command/text/apply_patch
payloads; unknown events claim no action. Configure only requested hooks in the
consumer using installed paths while preserving settings. Setup enables none.

The guard is advisory and fail-open, not an execution-policy security boundary.
Codex pre-command denial uses structured `permissionDecision: "deny"` at exit 0;
Claude uses its native exit-2 denial. Proof must show the denied command did not run.
Post-tool hooks cannot undo effects. Sandboxing, approval and trust remain host-native;
equal harness capabilities do not make host controls equivalent.

Permitted ordinary CRUD needs no repeated harness prompt; host controls still apply.
Codex proof hooks need native trust. Use `--reviewed-hooks` only for a person-authorized
one-run proof after review, or trust hooks in the native interface. This does not bypass
approval/sandboxing. See official [Codex hooks](https://learn.chatgpt.com/docs/hooks)
and [Claude hooks](https://code.claude.com/docs/en/hooks).

## Semantic parity

[host-parity.mjs](../../scripts/lib/host-parity.mjs) reconstructs frozen inputs and
reassesses evidence. Saved verdicts disagreeing with validated records are rejected.
Comparison retains scenario intent, definition/source versions, capabilities, policy,
assertions, outcomes/stability, failure classes, attempts, output producers, effects,
lifecycle and required evidence. IDs normalize by relationships; generated values
normalize only through declared producer slots. Equal business numbers do not
automatically become equivalent generated IDs.

Timestamps/durations and evidence paths/hashes are excluded from semantic equality;
each run verifies its own files. Only ephemeral loopback ports normalize. Remote
destinations, database/schema scope, credential references, limits, knowledge and
stable definitions remain comparable. Protected values stay opaque. Missing, empty,
duplicate or reordered scope fails. Equivalent controlled failures can prove parity
while remaining failed test results.

## Native proofs

Development proofs need Node 24 and authenticated native host executables. Sign-in
stays with the hosts, never arguments, fixtures or public receipts. Use the host's
configured model unless explicitly selecting a supported model. Windows Claude proofs
use its native executable rather than an npm shim.

```powershell
node scripts/prove-skill.mjs prepare-library
# Use the returned private stateFile as $state.
node scripts/prove-skill.mjs discover $state
node scripts/prove-skill.mjs codex $state
node scripts/prove-skill.mjs claude $state $claudeExecutable
node scripts/prove-skill.mjs assess $state
```

`prepare` checks the locator skill alone. `prepare-library` also requires full
discovery. For a disposable fresh or upgraded consumer, use
`node scripts/prove-skill.mjs prepare-library "<project root>"` instead to test
the existing installation and links. This adds the synthetic locator fixture
and a private run directory. Keep raw host output local. Both hosts use the same prepared state and the same
[14 locator cases](../../harness-tests/fixtures/locator-proof.json). Start each
new attempt with fresh preparation. Codex receives literal paths from the
prepared package and project roots for full reads with `Get-Content -Raw`
on Windows or `cat` on POSIX. The standalone package is a sibling of the
consumer. The installed package lives under the consumer's `node_modules`.

The proof checks reuse, authored and generated IDs, exact role/name and label,
a cross-locale test attribute, HTML `name`, relative CSS and XPath, dialog and
frame scope, unresolved ambiguity, dynamic cards, collections and file inputs.
Each choice records the strategy, search scope, exact name or label matching,
field name, visibility, index use and reason. An ambiguous target has no locator
name. Both hosts must read the canonical skill, references and fixture, choose
the expected strategy in scope and agree on the structured decisions. Review
the explanations for the proposed expressions.

Report authenticated native proof separately from `test:roots` and
`test:skill-proof`. Those tests validate filesystem behavior and simulated host
events. They cannot establish authenticated parity.

Execution `probe:hosts` additionally needs Docker, locked dependencies, pinned browser
and disposable databases. Separate consumer workspaces and exact installed-file/link
inventories are checked before and after. Native startup, chronological paired commands,
edits and harmless denial must agree in one session with actual resulting digest/count.
Drift, refusals and unavailable prerequisites fail, not pass. Owned cleanup is mandatory.

The fixture covers API, both databases, browser, effects/retention, partial setup,
assertion/cleanup failures, recovery, uncertain mutations, missing responses, capability
refusal and restoration conflicts. Full generation/review/two-run workflow proof is
separate. Commands and platform prerequisites live in [contributing](../contributing.md).
Archived [skill proof](../archive/milestones/M2-SKILL-PROOF.md) and
[host parity](../archive/milestones/M11-HOST-PARITY.md) retain exact reproduction;
their validation records identify tested host/platform versions rather than claiming
universal parity.
