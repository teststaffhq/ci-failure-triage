<!-- ci-failure-triage:e2e -->
## CI Failure Triage · `e2e`

3 tests failed in 2 groups · 1 skipped

No history on `main` yet: the next run on `main` starts it.

### Failure groups

| # | Pattern | Category | Tests |
|---:|---|---|---|
| 1 | `TypeError: fetch failed`<br>at `fetchJson (http.ts)` | network | 2 |
| 2 | `Error: expect(received).toBe(expected) // Object.is equality Expected: <n> Received: <n>` | assertion | 1 |

<details><summary>Group 1: evidence (2 examples)</summary>

Test `api client loads the profile` in `api client`

```text
TypeError: fetch failed
    at fetchJson (/home/runner/work/shop/shop/src/lib/http.ts:22:11)
```

Test `api client retries on 503` in `api client`

```text
TypeError: fetch failed
    at fetchJson (/home/runner/work/shop/shop/src/lib/http.ts:22:11)
```

</details>

<details><summary>Group 2: evidence (1 example)</summary>

Test `cart applies a discount` in `cart`

```text
Error: expect(received).toBe(expected) // Object.is equality
Expected: 90
Received: 100
    at Object.toBe (/home/runner/work/shop/shop/src/cart.test.ts:14:27)
```

</details>

---

<sub>Fixed rules, no AI. The reports were read on this runner; nothing was sent to TestStaff.<br>Triaged with TestStaff CI Failure Triage · https://teststaff.com/tools/ci-failure-triage</sub>
