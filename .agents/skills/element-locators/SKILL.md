---
name: element-locators
description: Choose or repair Playwright POM locators, including selector priority, field naming, dynamic locators, strict-mode ambiguity, and locator review.
---

# Element Locators

Resolve this skill to its real path before following references. Read the
[package and consumer boundaries](../ROOTS.md); mutable state belongs to the consumer.

Reuse a verified locator in its owning page or component. For a new or repaired
control, inspect the current DOM or accessibility evidence and follow the
[selector order](references/playbook.md#3-choose-the-selector-by-the-evaluation-order).
Verify the intended action or assertion in scope. Stop on unresolved ambiguity.
Keep all locators inside the owning page class.

1. Read the shared law first: [design-conventions](../pom-architecture/references/design-conventions.md)
   — especially §2 (naming + suffix vocabulary), §4 law 2 (encapsulation), and §5
   (settled Java → Playwright adaptations).
2. Then read and follow [references/playbook.md](references/playbook.md) — the numbered
   practices, synthetic examples, and the locator review checklist.

## Package and project roots

Treat this skill and its references as immutable package content. Resolve the real
location of a linked skill before following relative references. Consumer page files
belong to the working project, not to this package. Runtime observations and outputs
belong to the consumer run directory; do not record them in this skill.

## Boundaries

- **Where locator fields and dynamic locator methods sit inside the class** (member
  order, `// Locators` banner, constructor wiring, when a new page class is justified)
  → [page-classes](../page-classes/SKILL.md)
- **What action methods do with locators** (click/fill flows, Allure steps)
  → [action-methods](../action-methods/SKILL.md)
- **Assertions against located elements** (`toBeVisible`, `toHaveText`)
  → [validation-methods](../validation-methods/SKILL.md)
- **`<op>_serviceName` / `<op>_query` string fields** — same postfix naming, different
  layer → [service-classes](../service-classes/SKILL.md)
