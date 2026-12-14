## What & Why

<!-- Summarize what changed and why it is needed. Link related issues if any (e.g. Closes #123). -->

## How to Verify

<!-- List the commands run or manual steps needed to verify this change (e.g. offline replay, live export, or browser check). -->

- `pnpm check`

## Breaking Changes

<!-- Describe any breaking changes and migration steps, or leave as "None." -->

None.

## Checklist

- [ ] PR title follows Conventional Commits (`<type>(<scope>): <description>`)
- [ ] `pnpm check` passes locally
- [ ] New `uv run` entrypoints follow the repo's supply-chain and isolation flags (`--no-project --no-config --no-build --exclude-newer P7D --python 3.12 ... python -I`)
- [ ] No source artwork, generated models, logs, or credentials are committed (`work/`, `*.psd`, `*.psd2live`, `*.moc3`, `.env*`, `*.key`, `*.pem`)
