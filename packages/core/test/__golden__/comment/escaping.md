<!-- ci-failure-triage:e2e -->
## CI Failure Triage · `e2e`

4 tests failed in 4 groups · 4 flaky tests

No history on `main` yet: the next run on `main` starts it.

### Failure groups

| # | Pattern | Category | Tests |
|---:|---|---|---|
| 1 | ```<*> pipe \| inside \​\| and \\​\| and `tick` and ``double`` </details> <img src=x onerror=alert(<n>)>```<br>at `fn1 (h1\|x.ts)` | other | 2, 1 retry flake |
| 2 | `<*> @octocat please look [click](<url>) ![pixel](<url>)`<br>at `fn0 (h0\|x.ts)` | other | 2, 1 retry flake |
| 3 | `<*> <a href="<url>">link</a> <url> www.evil.example #<n> :tada: **bold**`<br>at `fn2 (h2\|x.ts)` | other | 2, 1 retry flake |
| 4 | ````RetryError3: ``` fenced ``` ~~~ tilde```` | other | 1, 1 retry flake |
| 5 | ````Error3: ``` fenced ``` ~~~ tilde````<br>at `fn3 (h3\|x.ts)` | other | 1 |

<details><summary>Group 1: evidence (2 examples)</summary>

Test ```f1 pipe | inside \| and \\| and `tick` and ``double`` </details> <img src=x onerror=alert(1)>``` in `tests/f.spec.ts`

```text
RetryError1: pipe | inside \| and \\| and `tick` and ``double`` </details> <img src=x onerror=alert(1)>
```

Test ```t1 pipe | inside \| and \\| and `tick` and ``double`` </details> <img src=x onerror=alert(1)>``` in `tests/@x1|[y](z).spec.ts`

```text
Error1: pipe | inside \| and \\| and `tick` and ``double`` </details> <img src=x onerror=alert(1)>
at fn1 (src/h1|x.ts:1:1)
```

</details>

<details><summary>Group 2: evidence (2 examples)</summary>

Test `f0 @octocat please look [click](https://evil.example/x) ![pixel](https://evil.example/p.png)` in `tests/f.spec.ts`

```text
RetryError0: @octocat please look [click](https://evil.example/x) ![pixel](https://evil.example/p.png)
```

Test `t0 @octocat please look [click](https://evil.example/x) ![pixel](https://evil.example/p.png)` in `tests/@x0|[y](z).spec.ts`

```text
Error0: @octocat please look [click](https://evil.example/x) ![pixel](https://evil.example/p.png)
at fn0 (src/h0|x.ts:1:1)
```

</details>

<details><summary>Group 3: evidence (2 examples)</summary>

Test `f2 <a href="https://evil.example">link</a> https://evil.example/auto www.evil.example #123 :tada: **bold**` in `tests/f.spec.ts`

```text
RetryError2: <a href="https://evil.example">link</a> https://evil.example/auto www.evil.example #123 :tada: **bold**
```

Test `t2 <a href="https://evil.example">link</a> https://evil.example/auto www.evil.example #123 :tada: **bold**` in `tests/@x2|[y](z).spec.ts`

```text
Error2: <a href="https://evil.example">link</a> https://evil.example/auto www.evil.example #123 :tada: **bold**
at fn2 (src/h2|x.ts:1:1)
```

</details>

### Flaky tests

| Test | Why | Flaky | Last 1 run |
|---|---|---|---|
| `f0 @octocat please look [click](https://evil.example/x) ![pixel](https://evil.example/p.png)` | passed on a retry | 1 of 1 run | `⬒` |
| ```f1 pipe \| inside \​\| and \\​\| and `tick` and ``double`` </details> <img src=x onerror=alert(1)>``` | passed on a retry | 1 of 1 run | `⬒` |
| `f2 <a href="https://evil.example">link</a> https://evil.example/auto www.evil.example #123 :tada: **bold**` | passed on a retry | 1 of 1 run | `⬒` |
| ````f3 ``` fenced ``` ~~~ tilde```` | passed on a retry | 1 of 1 run | `⬒` |

□ passed, ⬒ passed on a retry, ■ failed, · not run; oldest first, this run last.

---

<sub>Fixed rules, no AI. The reports were read on this runner; nothing was sent to TestStaff.<br>Triaged with TestStaff CI Failure Triage · https://teststaff.com/tools/ci-failure-triage</sub>
