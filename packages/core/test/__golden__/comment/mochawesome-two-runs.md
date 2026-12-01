<!-- ci-failure-triage:e2e -->
## CI Failure Triage · `e2e`

2 tests failed in 2 groups · 2 skipped

No history on `main` yet: the next run on `main` starts it.

### Failure groups

| # | Pattern | Category | Tests |
|---:|---|---|---|
| 1 | `TypeError: Cannot read properties of null (reading 'x')` | code error | 1 |
| 2 | `AssertionError: Expected values to be strictly deep-equal: + actual - expected { + a: <n>, - a: <n>, b: [` | assertion | 1 |

<details><summary>Group 1: evidence (1 example)</summary>

Test `suite A › nested › TypeError` in `test/a.spec.js`

```text
TypeError: Cannot read properties of null (reading 'x')
    at Context.<anonymous> (test\a.spec.js:9:71)
```

</details>

<details><summary>Group 2: evidence (1 example)</summary>

Test `suite A › fails with deepEqual diff` in `test/a.spec.js`

```text
AssertionError: Expected values to be strictly deep-equal:
+ actual - expected
  {
+   a: 1,
-   a: 2,
    b: [
      1,
+     2
-     3
    ]
  }
    at Context.<anonymous> (test\a.spec.js:5:56)
```

</details>

### Notes

- Mochawesome does not record retries, so retry flakes are not visible in this report.
- Some tests appear more than once in this run; their entries were read as attempts of one test \(6 tests\).

---

<sub>Fixed rules, no AI. The reports were read on this runner; nothing was sent to TestStaff.<br>Triaged with TestStaff CI Failure Triage · https://teststaff.com/tools/ci-failure-triage</sub>
