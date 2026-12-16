# Element Locators — Playbook

Numbered practices for finding, naming, and declaring locators in this
Playwright/TypeScript framework. Examples illustrate the convention; named page files are illustrative consumer paths.
Shared law: [design-conventions](../../pom-architecture/references/design-conventions.md).

---

## 1. Name every locator `camelCaseName_typeSuffix`

The name describes the element *and* names its type via a lowercase postfix from the
§2 vocabulary (`button`, `input`, `link`, `header`, `txt`, `img`, `icon`, `checkbox`,
`radio`, `dropdown`, `list`, `table`, `row`, `cell`, `form`, `msg`, `tab`, `card`,
`modal`, `section`). A reviewer must know what the element is without opening the DOM.

✅ Canonical (`src/pages/HeaderPage.ts`, `src/pages/HomePage.ts`):

```ts
readonly cart_link: Locator;
readonly testCases_link: Locator;
readonly logo_img: Locator;
readonly fullFledged_txt: Locator;
```

❌ Legacy — capitalized suffixes and mixed casing (`src/pages/LoginPage.ts`):

```ts
readonly login_Button: Locator;        // canonical: login_button
readonly loginEmail_Input: Locator;    // canonical: loginEmail_input
readonly login_Error_Message: Locator; // canonical: loginError_msg
```

❌ The real failure modes (illustrative counterexample — `src/pages/ContactUsFormPage.ts`,
`src/pages/ProductQuantityPage.ts`):

```ts
readonly file: Locator;                  // → uploadFile_input — the name must survive without reading the selector
readonly submitButton: Locator;          // → submit_button — the type lives in the suffix, nowhere else
readonly viewProductBtn_button: Locator; // → viewProduct_button — the type is stated once
readonly hoverBtn_button: Locator;       // targets the quantity <input> → quantity_input — name the element, not the gesture performed on it
```

When migrating legacy suffixes, map them onto the §2 vocabulary — which is **closed**:
extending it is a design-conventions change, never a per-file invention.

| Legacy suffix | Canonical |
|---|---|
| `_Text` / `_Label` | `txt` — or `msg` when the element is a feedback message |
| `_Title` | `header` |
| `_CheckBox` | `checkbox` |
| `_radioButton` | `radio` |
| `_image` | `img` |
| `_TextArea` | `input` — the §2 `input` covers every fillable control, textarea included |

Per §2's legacy note: match the local style when editing an existing file; do not
mass-rename working code. New files use the lowercase suffix, always.

## 2. Declare locators `private readonly` — they never leave the page class

Encapsulation is iron law §4.2: specs and other classes interact only through action
and validation methods. `private` blocks the leak at compile time; `readonly` blocks
reassignment.

✅ Canonical for any **new** page class:

```ts
// Locators
private readonly acceptCookies_button: Locator;
```

The existing `readonly` (public) fields in `src/pages/LoginPage.ts`, `src/pages/HomePage.ts`,
and `src/pages/HeaderPage.ts` are legacy per §5 — tighten to `private readonly` only when
you are already editing that file for another reason.

❌ Never do this in a spec, whatever the visibility allows:

```ts
await loginPage.login_Button.click(); // spec reaching into a page class — push it into an action method
```

## 3. Choose the selector by the evaluation order

Start with the owning page or component. Reuse its verified locator when it still
targets the intended element, even if a higher tier is now available. Leave other
working selectors alone.

For a new or repaired single control, inspect the current DOM or accessibility
evidence in the supported locale. Establish the correct page state, frame, dialog,
component and record first. Choose the **first eligible strategy that uniquely
identifies the target in that scope**. Verify the intended action or assertion.
A match count alone cannot show you found the right control.

| Priority | Strategy | Eligibility and example |
|---|---|---|
| 1 | Stable, author-written ID | Verify uniqueness and stability across visits or renders. Use CSS `page.locator('#checkout')`. Skip generated IDs such as `mat-input-3`. Never use the `id=` engine prefix. |
| 2 | Role with exact accessible name, or exact associated label | Use the observed name in the supported locale, e.g. `page.getByRole('button', { name: 'Checkout', exact: true })`. For a labelled form control use `page.getByLabel('Password', { exact: true })`. |
| 3 | Team-owned test attribute | Use `page.getByTestId('country')` for the configured attribute or `page.locator('[data-qa="country"]')` for an existing explicit contract. |
| 4 | Stable HTML `name` | Use `page.locator('[name="email"]')`. Narrow to the owning form or component when necessary. |
| 5 | Short, scoped relative CSS | Use a stable attribute or relationship, e.g. `this.orders_section.locator('a[href="/invoice"]')`. |
| 6 | Handcrafted relative XPath | Use a verified relationship only when higher tiers cannot identify the target reliably (practice 4). |

For Checkout, an authored `#checkout` wins over its accessible name and test hook.
If the ID changes on rerender, use the exact role and name. A password input with
an associated label can use that label even without a suitable role. When one
locator must span locales whose accessible names or labels differ, skip those
locale-dependent matches. Without a stable ID, prefer the team hook over HTML
`name`. Never guess a translation or invent a test attribute.

If the page and its open dialog both have a Save button, use the verified dialog
as the search root. For duplicate controls across frames, start from the owning
`frameLocator`. Declare the locator in the page class as usual.

```ts
this.editOrder_modal = page.getByRole('dialog', { name: 'Edit order', exact: true });
this.save_button = this.editOrder_modal.getByRole('button', { name: 'Save', exact: true });
```

### Diagnose before replacing a locator

For a missing, ambiguous or failing match, recheck readiness, frame, active dialog,
component, locale and exact record identity against current evidence. Correct a
state or scope mistake before changing a selector. If two candidates remain
indistinguishable in scope, report the ambiguity and stop before acting. Never
try alternate targets automatically or mask a product failure.

Verify a replacement against the original scenario, environment and browser
target with unchanged assertions. Follow the
[reviewed page-map repair procedure](../../automate-test/references/page-map.md#verified-locator-repairs).
Record the old selector, replacement and cause. Publish the replacement and drift
entry only after independent review and two independent scoped green runs.

## 4. Handcraft relative XPath — never copy from devtools, never absolute

When CSS can express the same stable relationship, use CSS. As a last resort,
a relative XPath can compare two attributes in the current component. Here the
selected key on the enclosing list uniquely identifies the matching button value.

```ts
this.select_button = this.options_section.locator('xpath=.//button[@value=ancestor::ul/@data-selected-key]');
```

Keep one locator per element. Two fields such as `accountCreated_txt` and
`accountCreated_header` pointing at the same selector duplicate the contract.

❌ Anti-patterns (from the team locator SOP):

```ts
page.locator('/html/body/section/div/div[2]/div/ul/li[3]/a'); // absolute path — forbidden
page.locator('//*[@id="header"]/div/div/div/div[2]/div/ul/li[4]/a'); // devtools copy-paste — forbidden
page.locator('//div/div/ul/li/a/i/span'); // tree chaining > 4 tags — restructure the anchor
```

## 5. Prefer exact matches; use `contains()` only for a class token among many

`contains()` widens the match surface — every use is a chance to catch the wrong
element. It is justified exactly when you match one CSS class token inside a
multi-class attribute; when you know the full stable value, match it exactly.

For a verified XPath fallback, match a whole class token with
`contains(concat(' ', normalize-space(@class), ' '), ' cart ')`. A substring
such as `contains(@class, 'cart')` also matches `cartoon`. Prefer the CSS token
`button.cart` when it uniquely identifies the control.

When matching by class, match the minimal **semantic** token — never
styling-framework chains, which belong to the stylesheet, not the element:

```ts
✅ page.locator('button.cart');                // 'cart' is the element's own semantic class
❌ page.locator('.btn.btn-default.check_out'); // (illustrative counterexample) btn/btn-default are Bootstrap theme classes — a restyle kills the locator without the element changing
```

Legacy tolerance: `src/pages/LoginPage.ts` uses the exact-attribute form
`page.locator("div[class='login-form'] h2")`, which breaks if any class is added to the
element. Canonical CSS for class matching is the token selector (`.login-form h2`).
Fix opportunistically when already editing the file.

Hygiene: write attribute names lowercase and consistently. `src/pages/HeaderPage.ts` has a
legacy `//ul//i[@Class="fa fa-shopping-cart"]//parent::a` — the capitalized `@Class` is
non-portable across selector engines; new code writes `@class`.

## 6. Build dynamic locators as parameterized `Locator`-returning methods

When the target depends on runtime data (a product name, a row key), a constructor
field cannot express it. Write a method that returns a `Locator`, named exactly like a
locator field (`name_typeSuffix`), placed after the constructor per §3 anatomy.

Scope the button to a card whose identifying heading has the exact product
name. A title appearing only in another card's description cannot select it.

```ts
private viewProduct_button(productName: string): Locator {
  const title = this.page.getByRole('heading', { name: productName, exact: true });
  return this.productCards_list.filter({ has: title })
    .getByRole('button', { name: 'View', exact: true });
}
```

Action methods consume the method just like a field.

```ts
async clickViewProduct(productName: string) {
  await step(`Click View Product for ${productName}`, async () => {
    await this.ui.click(this.viewProduct_button(productName));
  });
}
```

❌ Anti-pattern — string-interpolated XPath for the same job:

```ts
page.locator(`//div[contains(text(),'${productName}')]/../..//a`); // brittle text + blind ancestor hops
```

Clarification: interpolating the parameter into a stable **attribute value** is legal —
what stays forbidden is interpolating text content or structure into CSS or XPath.
Use locator filters as above. Attribute interpolation assumes the parameter contains no
quotes. ✅ Sound (illustrative counterexample, `src/pages/ProductsPage.ts`):

```ts
return this.page.locator('a[href="/product_details/' + productId + '"]');
// new code writes it as a template literal: `a[href="/product_details/${productId}"]`
```

In new page classes declare these methods `private`, same as fields (practice 2).

For list-record targeting under [§4b](../../pom-architecture/references/design-conventions.md#4b-record-targeting-on-list-pages), a string `hasText` filter is only a partial match. Anchor an exact literal comparison to the identity cell inside the row/card (escape regex metacharacters when using an anchored `hasText` regex), and scope known secondary identifiers to that same container. Do not interpolate raw text into XPath/CSS or weaken strictness with `.first()`/`.nth()`. Hidden or unmaterialized virtual rows do not count as search coverage.

## 7. Distinguish accessible names, record identity and expected messages

- **Controls.** Use an exact accessible name with its observed role, including
  `getByRole('link', { name: 'Cart', exact: true })`, or an exact associated
  label for a form control (practice 3). Plain or partial navigation text is unsafe.
- **Records.** Match the exact identifying field inside the row or card (practice 6).
  A partial match across the entire container can also find unrelated descriptions.
- **Messages.** Locate the message independently of the expected copy. Assert the
  full expected message supplied by test data with
  `await expectToHaveText('the login error message', this.loginError_msg, expectedMessage)`.
  Using the expected message to locate the element can hide a copy regression.

❌ Anti-patterns:

```ts
page.locator('text=Logout');            // link-text navigation — forbidden (SOP: no link/partial-link text)
page.getByText('Signup / Login');       // same failure mode, different API
page.locator('//a[contains(text(),"Cart")]'); // partial text on navigation — forbidden
```

## 8. Respect strict mode — make the selector unique, don't paper over it

Playwright single-target actions throw on multiple matches. Follow practice 3
before acting. Never use an index to hide ambiguity.

Indexing (`.first()`, `.nth(n)`, `//div[3]`) is allowed only **deliberately, on a
static structured collection**, where position *is* the identity. `src/pages/HomePage.ts`
does this on the carousel, whose slides are fixed markup:

```ts
await expectToHaveText('the first slide', this.fullFledged_txt.first(), expectedText);
```

❌ Anti-pattern — index as a bug-silencer:

```ts
page.locator('div.product-image-wrapper a').nth(3); // which product? unknowable in review
```

Sibling-combinator ladders and `:nth-child()`/`:nth-of-type()` on dynamic content are
the CSS twins of `//div[3]` — position as identity. ❌ (illustrative counterexample,
`src/pages/ProductDetailsPage.ts`):

```ts
this.productAvailability = page.locator('.product-information span + p');
this.productCondition = page.locator('.product-information span + p + p');
this.productBrand = page.locator('.product-information span + p + p + p');
```

If two fields differ only by one more positional hop, neither identifies its element —
anchor each on its own feature or escalate to a `data-qa` attribute.

If you reach for `.nth()` on dynamic data, you needed a parameterized locator method
(practice 6) instead.

## 9. Reserve class-only and tag-only selectors for collections

A bare class or tag selector (`page.locator('.product-image-wrapper')`,
`page.locator('tr')`) legitimately matches many elements — that is its job. Use it when
the action or validation genuinely targets the collection (counting rows, iterating
cards via a `utils/` helper), and pair it with a plural-reading name
(`productCards_list`, `userRows_row`). For a single element, a bare class/tag selector
is an under-specified locator — climb back up the evaluation order (practice 3).

## 10. End every locator on the interactive element

The element you act on is the `<a>`, `<button>`, or `<input>` — never anchor on or
terminate at a bare decoration tag (`u`, `b`, a styling `span`) inside or above it.
Terminating on decoration clicks the wrong element; routing through it adds only
fragility.

❌ Both from the illustrative counterexample:

```ts
page.locator("//p[@class='text-center']/a[@href='/view_cart']/u"); // the click targets the underline element (src/pages/ProductQuantityPage.ts)
page.locator('//u//parent::a[@href="/login"]');                    // ends on the <a>, but the <u> detour adds only fragility (src/pages/CartPage.ts)
```

If higher tiers are unavailable, target the link directly by a stable href such as `a[href="/view_cart"]`.

## 11. File uploads target the raw `<input type="file">`

`setInputFiles()` operates on the `<input type="file">` itself, never the styled
button in front of it. Playwright can set files on a visually hidden input.
Apply practice 3 to the input itself and name it `<purpose>_input`. A stable ID
on the styled button does not qualify. Use an observed associated label such as
`page.getByLabel('Attachment', { exact: true })` if it uniquely identifies the
input and the input lacks a stable ID. With no higher tier, use scoped CSS such
as `this.contact_form.locator('input[type="file"]')` and verify the upload.

## 12. Full anti-pattern list (team SOP + this playbook — all forbidden)

- Raw or partial link text for navigation (`text=`, `getByText`, XPath `text()`).
- Inline locator construction in action or validation bodies. Use named fields
  and private dynamic locator methods (practices 2 and 6).
- Selectors copy-pasted from browser devtools.
- Absolute paths starting `/html/body/...`.
- Playwright's `id=` selector-engine prefix — id selectors use the CSS `#` form
  (practice 3).
- Styling-framework class chains like `.btn.btn-default.check_out` — match the
  minimal semantic token (practice 5).
- Over-indexing (`//div[3]`, casual `.nth()`, sibling-combinator ladders,
  `:nth-child()`/`:nth-of-type()` on dynamic content) except deliberately on static
  structured collections (practice 8).
- Locators that terminate on or route through decoration tags (`u`, `b`, styling
  `span`) (practice 10).
- Locator trees chaining more than 4 tags.
- Excessive `contains()` when a cleaner exact or token match exists (practice 5).

---

## Boundaries

This skill does **not** cover:

- Where locator fields and dynamic locator methods sit in the class file, the
  `// Locators` banner, or constructor wiring → [page-classes](../../page-classes/SKILL.md)
- Action-method bodies, Allure step titles, or what to do after locating
  → [action-methods](../../action-methods/SKILL.md)
- Web-first assertions run against located elements
  → [validation-methods](../../validation-methods/SKILL.md)
- `<op>_serviceName` / `<op>_query` string fields in `apis/`/`dbs/` classes (same
  postfix convention, different layer) → [service-classes](../../service-classes/SKILL.md)
- Where expected texts and inputs live → [test-data](../../test-data/SKILL.md)

## Review checklist — locators

- [ ] Every locator named `camelCaseName_typeSuffix` with a lowercase suffix from the closed §2 vocabulary (legacy suffixes mapped per practice 1); the name states the type once and describes the element, not the gesture
- [ ] New page classes declare locators (and dynamic locator methods) `private readonly` / `private`; no locator or `Locator` value escapes the page class
- [ ] Reuse a verified locator from its owner. For new or repaired controls, justify the first eligible unique strategy in practice 3 from current evidence, including scope, stability and locale.
- [ ] Confirm the intended action or assertion. Report unresolved ambiguity before acting. For repairs, preserve the original scenario, environment, target and two-run review workflow.
- [ ] Keep locator calls in fields, constructor wiring or dynamic methods, outside action and validation bodies.
- [ ] No devtools-copied selectors, no absolute `/html/body/...` paths, no chains longer than 4 tags
- [ ] XPath is relative and handcrafted; `contains()` used only for a class token among many; attribute names lowercase
- [ ] Class matching uses the minimal semantic token — no styling-framework chains (`.btn.btn-default...`)
- [ ] When using role or label, match exactly. Verify scoped record identity and assert exact messages independently using test data.
- [ ] No `.first()`/`.nth()`/`[n]`, sibling-combinator ladder, or `:nth-child()` masking a non-unique selector; deliberate indexes only on static structured collections
- [ ] Every locator ends on the interactive element — no decoration-tag (`u`, `b`, styling `span`) targets or detours
- [ ] File uploads call `setInputFiles()` on the raw `<input type="file">`, named `<purpose>_input`
- [ ] Bare class/tag selectors used only for genuine collections, named as plurals
- [ ] One element = one locator field — no second field with the same selector under another name
- [ ] Runtime-dependent targets use parameterized `Locator`-returning methods; interpolation only into stable attribute values (quote-free parameters), never into text or structure
