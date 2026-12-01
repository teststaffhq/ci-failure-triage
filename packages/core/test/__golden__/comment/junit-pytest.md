<!-- ci-failure-triage:e2e -->
## CI Failure Triage · `e2e`

5 tests failed in 4 groups · 1 skipped

No history on `main` yet: the next run on `main` starts it.

### Failure groups

| # | Pattern | Category | Tests |
|---:|---|---|---|
| 1 | `failed on setup: requests.exceptions.ConnectionError: HTTPSConnectionPool(host='<host>', port=<n>): Max retries exceeded with url: /v1/session (Caused by NameResolutionError(<str>))`<br>at `connect (api.py)` | setup or teardown hook | 2 |
| 2 | `KeyError: 'suggestions'` | code error | 1 |
| 3 | `assert <n> == <n> + where <n> = total([<n>, <n>])` | assertion | 1 |
| 4 | `AssertionError: assert <n> == <n> + where <n> = apply_discount(<n>, 'SPRING5')` | assertion | 1 |

<details><summary>Group 1: evidence (2 examples)</summary>

Test `tests.test_api › test_orders` in `tests.test_api`

```text
failed on setup: requests.exceptions.ConnectionError: HTTPSConnectionPool(host='api.staging.example.internal', port=443): Max retries exceeded with url: /v1/session (Caused by NameResolutionError("<urllib3.connection.HTTPSConnection object at 0x7f3a2c1c4e20>: Failed to resolve 'api.staging.example.internal'"))
tests/conftest.py:14:
```

Test `tests.test_api › test_profile` in `tests.test_api`

```text
failed on setup: requests.exceptions.ConnectionError: HTTPSConnectionPool(host='api.staging.example.internal', port=443): Max retries exceeded with url: /v1/session (Caused by NameResolutionError("<urllib3.connection.HTTPSConnection object at 0x7f3a2c1b9d90>: Failed to resolve 'api.staging.example.internal'"))
tests/conftest.py:14:
```

</details>

<details><summary>Group 2: evidence (1 example)</summary>

Test `tests.test_search › test_suggest` in `tests.test_search`

```text
KeyError: 'suggestions'
tests/test_search.py:9: KeyError
```

</details>

<details><summary>Group 3: evidence (1 example)</summary>

Test `tests.test_cart › test_total` in `tests.test_cart`

```text
assert 2 == 3
+  where 2 = total([1, 1])
tests/test_cart.py:12: AssertionError
```

</details>

---

<sub>Fixed rules, no AI. The reports were read on this runner; nothing was sent to TestStaff.<br>Triaged with TestStaff CI Failure Triage · https://teststaff.com/tools/ci-failure-triage</sub>
