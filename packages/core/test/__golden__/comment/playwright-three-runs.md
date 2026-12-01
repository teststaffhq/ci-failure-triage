<!-- ci-failure-triage:e2e -->
## CI Failure Triage · `e2e`

3 tests failed in 3 groups · 2 skipped · 1 flaky test

No history on `main` yet: the next run on `main` starts it.

### Failure groups

| # | Pattern | Category | Tests |
|---:|---|---|---|
| 1 | `Error: expect(received).toBe(expected) // Object.is equality Expected: <n> Received: <n>` | assertion | 1 |
| 2 | `TypeError: Cannot read properties of undefined (reading 'name')`<br>at `parseUser (helper.ts)` | code error | 1 |
| 3 | `Error: expect(locator).toBeVisible() failed Locator: locator('#missing') Expected: visible Timeout: <n> Error: element(s) not found` | element not found | 1 |
| 4 | `Error: first attempt fails expect(received).toBeGreaterThan(expected) Expected: > <n> Received: <n>` | assertion | 1, 1 retry flake |

<details><summary>Group 1: evidence (1 example)</summary>

Test `[chromium] fails with toBe mismatch` in `a.spec.ts`

```text
Error: expect(received).toBe(expected) // Object.is equality
Expected: 5
Received: 4
    at C:\work\pw\tests\a.spec.ts:6:62
```

</details>

<details><summary>Group 2: evidence (1 example)</summary>

Test `[chromium] group B › TypeError from helper` in `b.spec.ts`

```text
TypeError: Cannot read properties of undefined (reading 'name')
    at parseUser (C:\work\pw\tests\helper.ts:2:22)
```

</details>

<details><summary>Group 3: evidence (1 example)</summary>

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
    at C:\work\pw\tests\a.spec.ts:10:42
```

</details>

### Flaky tests

| Test | Why | Flaky | Last 1 run |
|---|---|---|---|
| `[chromium] flaky: fails first attempt then passes` | passed on a retry | 1 of 1 run | `⬒` |

□ passed, ⬒ passed on a retry, ■ failed, · not run; oldest first, this run last.

### Notes

- Some tests appear more than once in this run; their entries were read as attempts of one test \(1 test\).

---

<sub>Fixed rules, no AI. The reports were read on this runner; nothing was sent to TestStaff.<br>Triaged with TestStaff CI Failure Triage · https://teststaff.com/tools/ci-failure-triage</sub>
