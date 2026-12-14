# Contributing to Live2D From Image

Thanks for your interest in contributing to **live2d-from-image**!

This repository packages an Agent Skill and its supporting CLI scripts (Node.js ESM + Python 3.12 via `uv`) for turning illustrations into rigged Live2D Cubism 5 models with PSD2Live. See [SKILL.md](../SKILL.md) and [references/studio.md](../references/studio.md) for the workflow and CLI contract.

## Prerequisites

- **Node.js 24+** (`engines.node >=24`)
- **pnpm 12.14.0+**, managed via Corepack (`corepack enable`) — do not use `npm`
- **[uv](https://docs.astral.sh/uv/) 0.9.17+** (required for `--exclude-newer P7D` and ephemeral Python 3.12 environments)
- Optional for live end-to-end tests: Playwright Chromium (`pnpm exec playwright install chromium`), [PSD2Live](https://github.com/tsunehimatoi/psd2live/releases), or [See-through](https://github.com/shitagaki-lab/see-through)

## Local Setup

```bash
git clone https://github.com/shino369/live2d-from-image.git
cd live2d-from-image
corepack enable
pnpm install --frozen-lockfile
pnpm check
```

## Making Changes

1. **Branch from `main`** using `<type>/<brief-description>` (for example, `fix/studio-mask-check` or `feat/vertex-adapter`). Never commit directly on `main`.
2. **Write tests alongside code changes under `scripts/`.** Both the Vitest suite (`scripts/*.{js,mjs}`) and the pytest suite (`live2d_pipeline`, `rig_tools`, `studio`, `nb3_parts`) require at least **95% coverage** (statements, branches, functions, and lines).
3. **Keep dependencies minimal and safe.** `pnpm-workspace.yaml` enforces a 7-day `minimumReleaseAge` and restricts build scripts. Any `uv run` command or executable example must pin versions and use `--no-project --no-config --no-build --exclude-newer P7D --python 3.12` with isolated Python (`python -I -B -X utf8`).
4. **Standalone adapters live under `examples/`.** Keep the built-in `--gemini` path in `scripts/studio.py` scoped to one backend; implement other providers or auth flows as `--adapter` examples following the [Studio adapter contract](../references/studio.md#nb3-jobs-and-local-replay), with no automatic retries or redirects on paid APIs and a README covering setup, permissions, and cost.
5. **Keep docs scoped cleanly.** Document CLI and workflow details under `references/` (such as `references/studio.md`). Leave the top-level trilingual READMEs (`README.md`, `README.ja.md`, `README.zh-TW.md`) untouched unless updating all three in sync.
6. **Never commit artwork, models, logs, or secrets.** `work/`, `*.psd`, `*.psd2live`, `*.moc3`, `*.p2lrt`, `_mcp_*`, `.env*`, `*.key`, and `*.pem` must stay untracked.

## Quality Gate

Before opening a pull request, run the full check suite and verify it passes cleanly:

```bash
pnpm check
```

(`pnpm check` runs `pnpm format:check`, `pnpm test:coverage`, and `pnpm test:python:live2d`.)

You can also run the offline Studio replay check without an account or artwork:

```bash
pnpm fixture work/source
pnpm studio nb3 work/source/parts.json work/replay
```

## Commit & Pull Request Conventions

- **Conventional Commits**:
  - Format: `<type>(<scope>): <description>` (for example, `feat(examples): add a Vertex AI adapter` or `fix(rig): preserve neck alpha floor`)
  - Types: `feat`, `fix`, `refactor`, `docs`, `test`, `chore`, `style`, `perf`, `ci`, `build`
  - Description: imperative mood, lowercase, ≤50 characters, no trailing period
- Do not add attribution lines (`Co-Authored-By`, `Generated with …`) to commits or PRs.
- Use a Conventional Commit title for your PR and fill out the pull request template (what/why, how to verify, breaking changes).

## Security

To report a security issue, please follow [.github/SECURITY.md](./SECURITY.md) instead of opening a public issue.
