# Nano Banana 3 on Vertex AI

This example implements the [Studio adapter contract](../../references/studio.md#nb3-jobs-and-local-replay) for split and repair jobs. It uses the active Google Cloud CLI account and a short-lived access token. It does not require an API key or change the default gcloud project.

## Setup

- Use a billing-enabled project with the Vertex AI API (`aiplatform.googleapis.com`) enabled and access to `gemini-nano-banana-3` at the `global` location. This example does not restrict processing to a specific region.
- The caller needs permission to invoke the model and use the project for quota. Vertex AI User (`roles/aiplatform.user`) and Service Usage Consumer (`roles/serviceusage.serviceUsageConsumer`) are example project roles.
- Install the Google Cloud CLI and Studio prerequisites, including uv. The executable uses a Unix shebang with `env -S`. uv installs Pillow in an isolated environment.

## Run from the repository root

**Confirm upload permission and cost first.** Each split uploads the reference for up to six missing layers. Each missing repair adds a separate paid request with the isolated part, mask and reference. Failed validation can still incur charges. The adapter never retries or follows redirects.

```sh
gcloud auth login
export GOOGLE_CLOUD_PROJECT=your-project-id
pnpm studio nb3 art/job.json work/vertex --adapter "$PWD/examples/vertex-ai/adapter.py"
```

Use a fresh output directory and a supported canvas ratio such as 3:4. The adapter requests 2K PNGs, saves original returns with a `raw_` prefix and resizes transparent layers to the input canvas. Inspect alignment, layer order and mask boundaries before rigging. Check usage before repeating a failed job.
