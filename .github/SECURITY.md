# Security Policy

## Supported Versions

Security fixes are applied to the latest `0.x` release and the `main` branch.

| Version        | Supported |
| -------------- | --------- |
| `0.x` (latest) | Yes       |
| `main`         | Yes       |
| Older releases | No        |

## Reporting a Vulnerability

**Please do not report security vulnerabilities through public GitHub issues, discussions, or pull requests.**

Instead, use [GitHub Private Vulnerability Reporting](https://github.com/shino369/live2d-from-image/security/advisories/new) to submit a confidential report directly to the maintainer.

When submitting a report, please include as much of the following as you can:

- The affected script, adapter, or workflow (for example: `scripts/studio.py`, `scripts/live2d_pipeline.py`, `scripts/rig_tools.py`, `scripts/verify_web.mjs`, PSD2Live MCP handling, WebGL viewer, or `examples/` adapters)
- The commit SHA or version, OS, and Node.js / pnpm / `uv` versions
- Clear reproduction steps or a minimal proof of concept
- The potential impact and any suggested remediation

> Never include real API keys, access tokens, credentials, `.env` file contents, or private artwork in your report.

## Response Process

`live2d-from-image` is maintained on a best-effort basis. You can expect an initial acknowledgment within 7 days. Once a report is confirmed, we will work on a fix and coordinate disclosure before publishing details.
