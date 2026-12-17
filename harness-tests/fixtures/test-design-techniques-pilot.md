# Test design techniques pilot

Two fresh Codex agents reviewed the same three existing synthetic stories and
selected cases independently. Both received the same request to recommend reuse,
updates or additional checks with setup, actions, observable outcomes and missing
decisions. The baseline read the skill at `4fc576be4238282d2e26026de79e673bb0ca9c17`.
The candidate read the revised skill and its applicable reference. A third agent
graded both responses against the same source snapshots from that commit.

| Source | Baseline response | Candidate response | Independent finding |
| --- | --- | --- | --- |
| [STORY-123 r7, D7 AC1 and AC2](impact-analysis/evidence.md#identity-sources) | Retain CASE-12 at 11 and CASE-13 at 12. Retire CASE-10's old 8-character success expectation. Reuse invitation CASE-15 at 12 and add rejection at 11. | Retain the same boundary and invitation checks. Keep the 7-character rejection and update CASE-10 to reject at 8. | Both find the same invitation gap. The baseline better targets D7 because 7 and 8 add no stated risk or partition beyond the direct-registration check at 11. |
| [CHK r7, AC-1, AC-2 and BR-1](test-planning/inputs/checkout.md#sourcecheckout-r7--accepted-scope) | Reuse Chrome and extend to Firefox for AC-1. Clear postcode for CASE-102, check the required error and confirm the saved address after reload. Add the separate denied cross-cart check for BR-1. | Same AC-1 coverage. Change another address field before clearing postcode and verify the original address on reopening. For BR-1 use a valid changed address on the other cart to control for invalid input. | AC-2 gains a concrete partial-save check. An implementation could keep the postcode and still save a changed street. Retain the baseline's blocked-save and post-reload checks. Both assert denial and unchanged target data for BR-1. |
| [S1 r3, first scenario](bug-report-model-outputs.json) | Reuse the cancellation reproduction and check the same paid invoice remains listed. Add a separate pending-order check for release of all reserved stock for the order and SKU. | Reuse the invoice check. Extend cancellation with an order-linked stock reservation before the action and verify release afterward. | Both surface the same missing stock check. The baseline's full-quantity expectation detects a partial release. One cancellation can supply both observations when the fixture supports both. |

Retain the reference based on the AC-2 partial-save finding. The stock readout,
availability and timing remain unresolved. This pilot compared one design response
per version. It supplies no live execution results or measure of repeatability.
