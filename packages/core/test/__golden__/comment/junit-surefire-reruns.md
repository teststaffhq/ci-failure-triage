<!-- ci-failure-triage:e2e -->
## CI Failure Triage · `e2e`

2 tests failed in 2 groups · 1 skipped · 2 flaky tests

No history on `main` yet: the next run on `main` starts it.

### Failure groups

| # | Pattern | Category | Tests |
|---:|---|---|---|
| 1 | `Connection refused: <host>/<ip>`<br>at `PaymentClient.charge (PaymentClient.java)` | network | 2, 1 retry flake |
| 2 | `expected: <<n>> but was: <<n>>` | assertion | 2, 1 retry flake |

<details><summary>Group 1: evidence (3 examples)</summary>

Test `com.example.shop.CartServiceTest › checksOutWithSavedCard` in `com.example.shop.CartServiceTest`

```text
Connection refused: payments.internal.example.com/10.0.4.17:8443
	at com.example.shop.payments.PaymentClient.charge(PaymentClient.java:88)
```

Test `com.example.shop.CartServiceTest › refundsOrder` in `com.example.shop.CartServiceTest`

```text
Connection refused: payments.internal.example.com/10.0.4.17:8443
	at com.example.shop.payments.PaymentClient.refund(PaymentClient.java:112)
```

Test `com.example.shop.CartServiceTest › checksOutWithSavedCard` in `com.example.shop.CartServiceTest`

```text
Connection refused: payments.internal.example.com/10.0.4.18:8443
	at com.example.shop.payments.PaymentClient.charge(PaymentClient.java:88)
```

</details>

<details><summary>Group 2: evidence (2 examples)</summary>

Test `com.example.shop.CartServiceTest › appliesDiscountCode` in `com.example.shop.CartServiceTest`

```text
expected: <90.00> but was: <100.00>
	at com.example.shop.CartServiceTest.appliesDiscountCode(CartServiceTest.java:58)
```

Test `com.example.shop.CartServiceTest › computesTax` in `com.example.shop.CartServiceTest`

```text
expected: <8.25> but was: <8.00>
	at com.example.shop.CartServiceTest.computesTax(CartServiceTest.java:131)
```

</details>

### Flaky tests

| Test | Why | Flaky | Last 1 run |
|---|---|---|---|
| `com.example.shop.CartServiceTest › appliesDiscountCode` | passed on a retry | 1 of 1 run | `⬒` |
| `com.example.shop.CartServiceTest › refundsOrder` | passed on a retry | 1 of 1 run | `⬒` |

□ passed, ⬒ passed on a retry, ■ failed, · not run; oldest first, this run last.

---

<sub>Fixed rules, no AI. The reports were read on this runner; nothing was sent to TestStaff.<br>Triaged with TestStaff CI Failure Triage · https://teststaff.com/tools/ci-failure-triage</sub>
