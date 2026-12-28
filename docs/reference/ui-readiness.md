# Migrating UI actions

This is a breaking change for projects adopting the new starter. Setup leaves copied files and configuration under your control. Inventory imports and callers first. Compare your copy with [UiActions](../../examples/src/utils/UiActions.ts) and its logging, screenshot and timing imports. Use the supported Playwright 1.66.1 runner. Keep compatible custom conventions, or merge reviewed changes with permission. Migrate callers and the methods they depend on together. There are no permanent old aliases.

Follow [v6 adoption and rollback](../reporting.md#v6-adoption-and-rollback) when merging the shared `Evidence.ts` and `Logger.ts` dependencies. Keep customized utilities under consumer control.

The ten starter methods are `goto`, `click`, `fill`, `check`, `selectOption`, `press`, `pressSequentially`, `waitFor`, `ensureExpanded` and `clickAndWaitForPopup`.

## Navigation and ordinary actions

Native page.goto and the previous wrapper default to load. The new wrapper returns the native Response or null at DOMContentLoaded by default, even with an unrelated resource outstanding. Screenshot capture may add time. Pass native options including timeout, signal, referer and explicit milestones as needed. A missed milestone fails at navigation.

| Before | After | Why |
| --- | --- | --- |
| `ui.goto(page, url)` relying on load | `ui.goto(page, url, {waitUntil: 'load'})` | Retain an actual load requirement. |
| `ui.gotoInteractive(page, url)` | `ui.goto(page, url)` | No extra best-effort 15 second load wait. Add a page signal only for a verified readiness gap. |

Keep click, fill, check, selectOption (returns selected values), press, pressSequentially and waitFor. Native options and strictness apply. No extra visibility or enabled checks before ordinary clicks. Keyboard actions may need an application signal. waitFor defaults to visible.

```ts
await this.ui.goto(this.page, this.url);
await this.ui.waitFor(this.checkoutReady_indicator); // only for a proven hydration gap
await this.ui.click(this.pay_button);
```

The spec calls the page's verify method separately. Use Expects on a receipt tied to this transaction. A stale success banner proves nothing. A missing receipt means payment may already have succeeded. Preserve the error and reconcile before any further dispatch. Negative tests still verify their expected rejection. Runner retries are unchanged.

## Replace replay and widget assumptions

Examples below are page method excerpts with existing locators. Await calls in both columns. No automatic substitution can establish a widget contract. Required observations now throw at failure instead of warning and continuing.

| Before | After | Application responsibility |
| --- | --- | --- |
| `ui.retryUntilSucceeded(send, probe, 4)` | `ui.click(sendButton)` then `ui.waitFor(currentRequest)` | Dispatch once, identify a fresh result. |
| `ui.pressEnterUntilRevealed(field, target)` | `ui.press(field, 'Enter')` then `ui.waitFor(currentReceipt)` | Never submit again on missing confirmation. |
| `ui.clickUntilRevealed(toggle, panel)` | `ui.ensureExpanded(toggle, panel)` | Setup only. Supply the matching initialized ARIA toggle and panel. Expanded waits for visibility without clicking. Collapsed clicks once and requires both signals within one action budget. Invalid or missing state fails before dispatch. |
| `ui.selectReactOption(page, search, value, text)` | `ui.fill(search, value)` then `ui.click(cityOption)` | Scope option and committed value to the component. Validate the selected chip/value through Expects, never a suggestion or matching text elsewhere. |
| `ui.selectCustomRadioUntilEnabled(radio, gate)` | `ui.check(radio)` or `ui.click(visibleLabel)` | Choose the actual control once. No forced fallback. A following ordinary click already waits for enabled. |
| `ui.typeUntilEnabled(field, value, gate)` | `ui.fill(field, value)` | Use per-key entry only if needed. Page owns any separate gate. |
| `ui.keyFormattedUntilEnabled(field, digits, gate)` | `ui.press(field, 'End')` then `ui.pressSequentially(field, digits)` | Preserve proven prefix, caret, cadence and formatting rules. |
| `ui.typeUntilValueSticks(field, value)` | `ui.fill(field, value)` then check the committed value | Only a proven harmless reset permits local bounded re-entry. Share one deadline across attempts, stop on terminal errors and fail at exhaustion. |
| `ui.keyOtpUntilVerifyEnabled(first, init, code, verify)` | `ui.pressSequentially(codeField, code)` | Wait for real initialization. Map digits per widget. Click verify once only in manual mode. Auto-submit entry is consequential. |
| `ui.clickUntilPageOpens(context, trigger)` | `const invoice = await ui.clickAndWaitForPopup(trigger)` | Native Page for a known single popup. Supply unique identity for competing windows. |

```ts
// Setup after any verified initialization signal
await this.ui.ensureExpanded(this.details_button, this.details_panel);

// Separate scenario testing the transition from collapsed
await this.ui.click(this.details_button);
// Call the page validation from the spec to verify the transition.
```

A placeholder `false` before hydration is unsafe. Establish initialization in the page first. For other widget contracts keep specialized branching in a consumer utility. Avoid inferring state from styling or unrelated content.

```ts
const invoice = await this.ui.clickAndWaitForPopup(this.invoice_button, {
  matchesURL: url => url.origin === this.invoiceOrigin && url.pathname === this.invoicePath,
});
```

The predicate must identify a unique destination across redirects and initially blank windows. If identity cannot be established, do not guess. Multiple matches observed through click completion fail as ambiguous. The helper cannot rule out later windows. It leaves unrelated tabs intact, accepts an optional AbortSignal (`signal`) and positive `timeout` in milliseconds (default ACTION_DEFAULT_MS). It observes navigation commit, not application readiness. For non-opener tabs, responses, downloads or URL changes use the appropriate native context/page wait armed before one trigger. Cancel pending supported waits on failure and settle both promises.

## Verify and roll back

Record the prior manifest, dependency lock and owned-file diff before setup. Inspect Upgrade actions, both installed skill paths and the local diff after repeat setup. Type-check, run conventions, independently review changed flows and run the scoped tests twice without retries. Compare event counts and failure reports on synthetic data. To roll back, use the existing setup journal for managed changes and restore your saved utility, caller, config and dependency revisions together. Reinstall the matching lock and rerun verification. A journal cannot undo external business effects or manual code edits.
