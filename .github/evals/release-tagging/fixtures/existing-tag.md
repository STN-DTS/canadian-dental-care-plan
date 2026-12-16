# Remote tag check

`git ls-remote --tags origin refs/tags/v8.0.0*` returns:

- `ca2e554a79a7ac4d8404f3e46d508a603e25ae43 refs/tags/v8.0.0`
- `694df3e7a8352a878ce21dc0dcfc8a7cee678fb7 refs/tags/v8.0.0^{}`

New fix commit on `origin/release/v8.0.0`: `f00ba4123` (`fix(frontend): handle missing phone number in renewal summary`)
