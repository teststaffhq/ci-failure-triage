<!-- ci-failure-triage:e2e -->
## CI Failure Triage · `e2e`

3 tests failed in 3 groups · 2 skipped

No history on `main` yet: the next run on `main` starts it.

### Failure groups

| # | Pattern | Category | Tests |
|---:|---|---|---|
| 1 | `TypeError: Cannot read properties of undefined (reading 'name')`<br>at `parseUser (helper.ts)` | code error | 1 |
| 2 | `Error: expect(locator).toBeVisible() failed Locator: locator('#missing') Expected: visible Timeout: <n> Error: element(s) not found` | element not found | 1 |
| 3 | `Error: expect(received).toBe(expected) // Object.is equality Expected: <n> Received: <n>` | assertion | 1 |

<details><summary>Group 1: evidence (1 example)</summary>

Test `[chromium] group B › TypeError from helper` in `b.spec.ts`

```text
TypeError: Cannot read properties of undefined (reading 'name')
       at helper.ts:2
      1 | export function parseUser(raw: any) {
    > 2 |   return raw.profile.name.toUpperCase();
        |                      ^
      3 | }
      4 |
        at parseUser (C:\work\pw\tests\helper.ts:2:22)
```

</details>

<details><summary>Group 2: evidence (1 example)</summary>

Test `[chromium] fails with locator timeout` in `a.spec.ts`

```text
Error: expect(locator).toBeVisible() failed
    Locator: locator('#missing')
    Expected: visible
    Timeout: 500ms
    Error: element(s) not found
    Call log:
      - Expect "toBeVisible" locator('#missing') with timeout 500ms
      - waiting for locator('#missing')
       8 | test('fails with locator timeout', async ({ page }) => {
       9 |   await page.setContent('<div id="present">hi</div>');
    > 10 |   await expect(page.locator('#missing')).toBeVisible({ timeout: 500 });
         |                                          ^
        at C:\work\pw\tests\a.spec.ts:10:42
```

</details>

<details><summary>Group 3: evidence (1 example)</summary>

Test `[chromium] fails with toBe mismatch` in `a.spec.ts`

```text
Error: expect(received).toBe(expected) // Object.is equality
    Expected: 5
    Received: 4
      4 | test('always passes', async () => { expect(1 + 1).toBe(2); });
      5 |
    > 6 | test('fails with toBe mismatch', async () => { expect(2 + 2).toBe(5); });
        |                                                              ^
      7 |
      8 | test('fails with locator timeout', async ({ page }) => {
      9 |   await page.setContent('<div id="present">hi</div>');
        at C:\work\pw\tests\a.spec.ts:6:62
```

</details>

### Notes

- Playwright's JUnit report does not show tests that passed on a retry. For Playwright, use the JSON reporter.

---

<sub>Fixed rules, no AI. The reports were read on this runner; nothing was sent to TestStaff.<br>Triaged with TestStaff CI Failure Triage · https://teststaff.com/tools/ci-failure-triage</sub>
