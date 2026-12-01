<!-- ci-failure-triage:e2e -->
## CI Failure Triage · `e2e`

1 test failed in 1 group

No history on `main` yet: the next run on `main` starts it.

### Failure groups

| # | Pattern | Category | Tests |
|---:|---|---|---|
| 1 | `Error: expect(received).toBe(expected) // Object.is equality Expected: <n> Received: <n>` | assertion | 1 |

<details><summary>Group 1: evidence (1 example)</summary>

Test `[chromium] fails with toBe mismatch` in `a.spec.ts`

```text
Error: expect(received).toBe(expected) // Object.is equality
Expected: 5
Received: 4
    at C:\work\pw\tests\a.spec.ts:6:62
```

</details>

### Notes

- Some tests appear more than once in this run; their entries were read as attempts of one test \(1 test\).

---

<sub>Fixed rules, no AI. The reports were read on this runner; nothing was sent to TestStaff.<br>Triaged with TestStaff CI Failure Triage · https://teststaff.com/tools/ci-failure-triage</sub>
