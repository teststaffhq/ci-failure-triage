<!-- ci-failure-triage:e2e -->
## CI Failure Triage · `e2e`

2 tests failed in 2 groups · 1 skipped · 1 flaky test · compared with the last 8 runs on `main`

### New in this pull request

| # | Pattern | Category | Tests |
|---:|---|---|---|
| 3 | `Error: expect(received).toBe(expected) // the order service answered <n> for order <n>`<br>at `saveOrder (orders.ts)` | assertion | 1 |

<details><summary>Group 3: evidence (1 example)</summary>

Test `orders › saves the order` in `tests/orders.spec.ts`

```text
Error: expect(received).toBe(expected) // the order service answered 503 for order 98765
at saveOrder (src/orders.ts:42:7)
```

</details>

### Seen before on `main`

| # | Pattern | Category | Tests | On `main` |
|---:|---|---|---|---|
| 1 | `TypeError: Cannot read properties of undefined (reading 'total') while rendering the cart summary` | code error | 1 | 4 of 8 runs, since 7 runs ago |
| 2 | `Error: locator.click: Timeout <n> exceeded waiting for the pay button` | timeout | 1, 1 retry flake | 1 of 8 runs, since 6 runs ago |

### Flaky tests

| Test | Why | Flaky | Last 9 runs |
|---|---|---|---|
| `checkout › pays with a saved card` | passed on a retry | 2 of 9 runs | `□□⬒□□□□□⬒` |

□ passed, ⬒ passed on a retry, ■ failed, · not run; oldest first, this run last.

---

<sub>Fixed rules, no AI. The reports were read on this runner; nothing was sent to TestStaff.<br>Triaged with TestStaff CI Failure Triage · https://teststaff.com/tools/ci-failure-triage</sub>
