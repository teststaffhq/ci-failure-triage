<!-- ci-failure-triage:e2e -->
## CI Failure Triage · `e2e`

1 test failed in 1 group · 3 skipped · 1 flaky test

No history on `main` yet: the next run on `main` starts it.

### Failure groups

| # | Pattern | Category | Tests |
|---:|---|---|---|
| 1 | `Error: expect(locator).toHaveText(expected) failed Locator: getByTestId('order-total') Expected: "$<n>" Received: <str> Timeout: <n>` | assertion | 1 |
| 2 | `Test timeout of <n> exceeded.` | timeout | 1, 1 retry flake |

<details><summary>Group 1: evidence (1 example)</summary>

Test `checkout shows total` in `tests/checkout.spec.ts`

```text
Error: expect(locator).toHaveText(expected) failed
Locator: getByTestId('order-total')
Expected: "$90.00"
Received: "$100.00"
Timeout: 5000ms
    at /work/shop/tests/checkout.spec.ts:44:41
```

</details>

<details><summary>Group 2: evidence (1 example)</summary>

Test `user can reset password` in `tests/auth.spec.ts`

```text
Test timeout of 30000ms exceeded.
    at /work/shop/tests/auth.spec.ts:27:16
```

</details>

### Flaky tests

| Test | Why | Flaky | Last 1 run |
|---|---|---|---|
| `user can reset password` | passed on a retry | 1 of 1 run | `⬒` |

□ passed, ⬒ passed on a retry, ■ failed, · not run; oldest first, this run last.

---

<sub>Fixed rules, no AI. The reports were read on this runner; nothing was sent to TestStaff.<br>Triaged with TestStaff CI Failure Triage · https://teststaff.com/tools/ci-failure-triage</sub>
