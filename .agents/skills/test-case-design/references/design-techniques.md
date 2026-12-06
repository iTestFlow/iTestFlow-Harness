# Test design techniques

Choose the technique that fits the accepted rule and its risk. Inspect the actual
inputs, steps and expectations of existing cases before adding any checks. Map
new checks to the accepted rule through the existing case and step mappings.

## Equivalence partitioning

Use when input groups are expected to behave alike within each group. A delivery
reference requires exactly five ASCII digits. Rejection preserves the saved value.
Save `12345` and verify it is stored. Start each invalid attempt with `12345` saved.
Try `1234`, `123456`, `12A45` and the fullwidth digits `１２３４５` individually.
Verify each is rejected and leaves `12345` saved. Length checks alone can miss
acceptance of letters or non-ASCII digits.
For grouped field checks, keep other fields valid and restore the starting state
between checks.

## Boundary value analysis

Use at the edge of an ordered partition. For an accepted integer quantity of
1–10 inclusive, use `0` rejected, `1` accepted, `10` accepted and `11` rejected
for two-value coverage of both edges. Checking three values around each accepted
limit adds `2` and `9`, both accepted. If the scope also includes three-value
coverage around the adjacent invalid boundaries (`0` and `11`), add `-1` and
`12` as rejected inputs when the interface can represent them. Testing only a
middle value and an obviously invalid value can miss rejection of `10`.

## Decision tables

Use when conditions interact. A delivery fee is waived only for a loyalty member
with a subtotal of at least 50. The fee is 5 in all other cases. Hold other
inputs fixed and verify the displayed fee for each supported combination.

| Loyalty member | Subtotal | Expected fee |
| --- | ---: | ---: |
| Yes | 50 | 0 |
| Yes | 40 | 5 |
| No | 50 | 5 |
| No | 40 | 5 |

Checking only the first and last combinations could miss a waiver granted when
just one condition is met. Record an unresolved decision if the requirements
leave a feasible combination's outcome or error precedence unspecified.

## State transitions

Use when an action's outcome depends on the current state. The accepted rule
allows Submit from Draft, producing Submitted. Cancel changes Draft to Cancelled,
and Submit from Cancelled is rejected and leaves the order Cancelled. Submit one
draft and verify Submitted. Cancel another draft and verify Cancelled, then submit
it and verify rejection and that the order remains Cancelled. The successful path
alone would miss an order that can still be submitted after cancellation.

For technique definitions, see the ISTQB Certified Tester Foundation Level
syllabus v4.0.1, sections 4.2.1–4.2.4.
