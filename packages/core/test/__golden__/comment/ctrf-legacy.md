<!-- ci-failure-triage:e2e -->
## CI Failure Triage · `e2e`

1 test failed in 1 group · 1 skipped · 1 flaky test

No history on `main` yet: the next run on `main` starts it.

### Failure groups

| # | Pattern | Category | Tests |
|---:|---|---|---|
| 1 | ``AssertionError: Timed out retrying after <n>: Expected to find element: `[data-cy=locked]`, but never found it.`` | element not found | 1 |
| 2 | `AssertionError: Timed out retrying after <n>: expected '<div.error>' to be 'visible'` | timeout | 1, 1 retry flake |

<details><summary>Group 1: evidence (1 example)</summary>

Test `locks the account`

```text
AssertionError: Timed out retrying after 4000ms: Expected to find element: `[data-cy=locked]`, but never found it.
    at Context.eval (webpack:///./cypress/e2e/login.cy.ts:31:8)
```

</details>

<details><summary>Group 2: evidence (1 example)</summary>

Test `shows an error for a wrong password`

```text
AssertionError: Timed out retrying after 4000ms: expected '<div.error>' to be 'visible'
```

</details>

### Flaky tests

| Test | Why | Flaky | Last 1 run |
|---|---|---|---|
| `shows an error for a wrong password` | passed on a retry | 1 of 1 run | `⬒` |

□ passed, ⬒ passed on a retry, ■ failed, · not run; oldest first, this run last.

---

<sub>Fixed rules, no AI. The reports were read on this runner; nothing was sent to TestStaff.<br>Triaged with TestStaff CI Failure Triage · https://teststaff.com/tools/ci-failure-triage</sub>
