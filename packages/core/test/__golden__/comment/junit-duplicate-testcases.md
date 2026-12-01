<!-- ci-failure-triage:e2e -->
## CI Failure Triage · `e2e`

2 tests failed in 2 groups · 1 flaky test

No history on `main` yet: the next run on `main` starts it.

### Failure groups

| # | Pattern | Category | Tests |
|---:|---|---|---|
| 1 | `Timed out retrying after <n>: Expected to find element: <*> but never found it.` | element not found | 2, 1 retry flake |
| 2 | `cy.request() failed on: <url> - <n> Service Unavailable`<br>at `Context.eval (commands.ts)` | setup or teardown hook | 1 |

<details><summary>Group 1: evidence (2 examples)</summary>

Test `Checkout › pays with a saved card` in `cypress/e2e/checkout.cy.ts`

```text
Timed out retrying after 4000ms: Expected to find element: `[data-cy=pay-button]`, but never found it.
    at Context.eval (webpack:///./cypress/e2e/checkout.cy.ts:18:10)
```

Test `Checkout › shows the receipt` in `cypress/e2e/checkout.cy.ts`

```text
Timed out retrying after 4000ms: Expected to find element: `[data-cy=receipt]`, but never found it.
    at Context.eval (webpack:///./cypress/e2e/checkout.cy.ts:27:10)
```

</details>

<details><summary>Group 2: evidence (1 example)</summary>

Test `Checkout › "before each" hook for "removes a card"` in `cypress/e2e/checkout.cy.ts`

```text
cy.request() failed on: https://api.example.com/v1/cards - 503 Service Unavailable
    at Context.eval (webpack:///./cypress/support/commands.ts:12:6)
```

</details>

### Flaky tests

| Test | Why | Flaky | Last 1 run |
|---|---|---|---|
| `Checkout › pays with a saved card` | passed on a retry | 1 of 1 run | `⬒` |

□ passed, ⬒ passed on a retry, ■ failed, · not run; oldest first, this run last.

### Notes

- Some tests appear more than once in this run; their entries were read as attempts of one test \(2 tests\).

---

<sub>Fixed rules, no AI. The reports were read on this runner; nothing was sent to TestStaff.<br>Triaged with TestStaff CI Failure Triage · https://teststaff.com/tools/ci-failure-triage</sub>
