# Contributing

```sh
pnpm install
pnpm typecheck
pnpm test

# Python lab
uv venv sdk/python/.venv && source sdk/python/.venv/bin/activate
uv pip install -e "sdk/python[dev]"
pytest sdk/python
```

Before you open a pull request:

- Add a test that fails without your change.
- Keep the rules in [ARCHITECTURE.md](ARCHITECTURE.md#rules-that-must-hold). A change to one of them needs a decision record in `docs/decisions`.
- Explain why a new dependency is worth it.
- Use invented data only. No customer data, and no keys, not even expired ones.
- Give the hardware and the method with any performance number.
- If you change the viewer or the website, check light and dark, a 390 px width, and keyboard use.

By contributing you agree to license your work under Apache-2.0.
