# Updating one existing item

Use `npx --no itestflow-harness execute update-bug <exec> --input update.json` only
when requested. “Update results” means `{"comment":true}`. For evidence alone
supply `attachments` with selected `runId`, `id`, `sha256` and true `privacy`,
`relevance` and, for screenshots, `pixels` after inspecting the actual bytes.
Reject sensitive, unverified or irrelevant artifacts. Never change protected originals.

For a requested transition include `transition` with `intent` (close, resolve,
reopen or reactivate). Use metadata to select the actual Jira transition ID
or exact Azure state as `id`. Supply required native `fields` and expected Jira
`resolution` ID or null. Resolve ambiguous choices and all problems together.
Check the semantic purpose including project resolution rules. No inferred
alternative or remaining action without explicit intent.

Show one concrete preview including destination, identity, original revision,
before/after values, exact comment, files, exclusions, validation limits and
ordered writes. Obtain explicit approval, then repeat with
`--execute --approval <fingerprint>`. Cancellation means no execution.
On interruption use the same command for receipt recovery. Report verified,
rejected, uncertain and unsent effects. Never resend uncertain writes, substitute
an ID by name or compensate automatically. Reassess changes and renew approval.
A new execution cannot clear pending effects on the same item. Resume the
owning execution with the original approval. If evidence changed, read back
acknowledged effects only. For `review-required`, preview and approve the
remaining actions separately. Transitions require a reviewed attempt in this execution.
Regenerate the local report to see confirmed changes across approvals.
