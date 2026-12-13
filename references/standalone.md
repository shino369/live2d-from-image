# From separated artwork to measured motion

Run the `pnpm` examples from the skill directory. If you installed the skill, use `pnpm --dir "<skill directory>" rig …` and pass absolute paths to your artwork and output. The tools use uv with isolated Python 3.12. Use a fresh output folder for every iteration. The exporter clears its own prior export directories, MCP store and pose sheets when you reuse a path.

## Prepare one look

Start with a transparent reference of one outfit in its neutral pose. For [NB3](nano-banana-workflow.md), skip the empty background file. Keep the original returned PNGs and a map alongside them. This small example assumes the two images together form the entire reference.

```json
{
  "name": "first_look",
  "reference": "front.png",
  "layers": [
    { "id": "face", "file": "head.png", "tags": ["face"] },
    {
      "id": "fringe",
      "file": "fringe.png",
      "origin": [123, 42],
      "tags": ["hair", "front"]
    }
  ]
}
```

Order rows back to front. Use unique lower-case ASCII IDs starting with a letter. Keep files in the plan directory or its subdirectories. A full-canvas PNG starts at (0, 0). A crop needs its original top-left `origin` in integer canvas pixels, including any padding. If a landmark is at (150, 50) on the source and (27, 8) in the crop, use (123, 42). Check a second landmark. Disagreement indicates a scale or shape problem. Resolve it before import.

```sh
pnpm rig register /art/parts.json /work/layers
```

- `layout.json` and padded `parts/` crops retain the canvas placements. The importer does no generation, scale fitting or automatic background removal. Register alternate looks separately and merge only approved shared parts and switches in your builder.
- `composite.png` is the layer stack at rest. IoU compares both silhouettes at alpha 128. RGB mean absolute error uses premultiplied values on a 0–255 scale over their union. Low error can coexist with a wrong iris, jaw or pin.
- `overlap.png` marks pixels where two or more layers have alpha ≥128. Expected underpainting also appears here. Hide each foreground layer to distinguish coverage from duplicated strokes. Never erase every overlap.

For an independent test, `pnpm fixture work/source` writes a complete synthetic set with a head, eyelids, separate irises, hair, neck and torso.

## Export and inspect

```sh
pnpm l2d run-p2l --layout /work/layers/layout.json --out /work/rig-01 --name avatar --p2l-dir "/path/to/PSD2Live" --app-version 3.10.0
```

The PSD route takes `--psd` in place of `--layout`. Set the version to the installed binary. The older command default is 3.8.4. A saved `.psd2live` needs PSD2Live's project-open operation or GUI. Reimporting a layout generates a new rig and discards edits made only inside that project.

Inspect `overview.json` and `export_report.json`. Start with [post_rig.json](../examples/post_rig.json) for the fixture. Rename its layer targets and review its disabled modifiers for real artwork. In particular, disabling automatic hair physics requires replacing each desired chain. The example seeds just one. Add expressions separately with [the MCP schema](psd2live-mcp.md).

The 3.10.0 fixture produced 54 deformer ID warnings across the native targets and 16 approximations across all targets. Counts vary. Read the actual compiler messages. The default gate rejects all dropped records and unmatched physics destinations. `--allow-deformer-renames` accepts only the recognized 64-byte deformer ID truncation messages, retaining them in the totals. Inspect names and check every consumer before opting in. Parameter, drawable and physics failures still fail this gate. `--allow-export-losses` is a broader diagnostic override. Avoid it for routine delivery.

## Fit an eye correction

Use [the eye measurement protocol](motion-diagnostics.md#measure-the-eyes-in-the-faces-coordinate-system) with roll removed. Record the exact baseline key. On separate copies, nudge one authored axis at a time, export and divide each measured XY displacement by its input nudge. Use those two vectors as columns in the response matrix. Residual is target minus measured, in pixels.

```sh
pnpm rig fit examples/eye-fit.json
```

The sample response maps a horizontal edit to (2, 0) and a vertical edit to (1, 4). A (5, 4) error at half correction returns `[1, 0.5]` in authored units. Clamp to your safe editing range and remeasure. A singular response means the chosen handles cannot solve this correction. Check parent transforms, clamped angles and the active key before trying again.

## Author a strand key

```sh
pnpm rig swing examples/strand.json
```

Supply neutral XY vertices in authoring mesh order and a normalized arc distance per vertex. Assign both sides of a cross-section the same distance. Pin the root interval, then increase travel as `u^1.76` along the rest of the strand. Positive lift moves up in canvas coordinates. Travel and lift are measured in the same units as the vertices.

The result contains up to 16 translation operations. It quantizes horizontal offsets to eight bits and vertical offsets to seven. Replace `operations` on one matching `author_axes` shape in your own [recipe](../examples/post_rig.json). Use a second request with negative travel for the opposite key. Keep the lift positive for both swings. The sample indices belong only to the six-vertex toy strand. Compare the authoring mesh with the export before reusing indices and measure the actual gain after applying the key.

## Measure a turn

In a trusted Node workspace with Playwright and its Chromium installed, run these commands. Point the script paths at the skill if it lives elsewhere. Use trusted local exports because the browser executes the export's JavaScript. The capture tool expects the standard PSD2Live files `p2l.js`, `p2l_runtime.wasm` and `layout.p2lrt`.

```sh
node scripts/verify_web.mjs --dir work/probe/rig/export_web --json
node e2e/capture.e2e.mjs work/probe/rig/export_web
node e2e/capture.e2e.mjs work/probe/rig/export_web ArtMeshFrontHair ParamFringeX work/turn
pnpm rig audit work/turn/trace.json
```

The first command is a smoke test. The second lists mesh IDs and ranges. Substitute the actual IDs in the third command. An optional last argument such as `'{"ParamOutfit":2}'` holds parameters for a specific variant. Select a visible mesh and confirm the outfit in `turns.png`. The probe bypasses viewer scripts, disables procedural behaviors, warms up for 90 frames and evaluates a four-second yaw sweep at 60 fps. It records evaluated yaw, driver, triangle indices and vertex positions. Browser-only foot locks and pointer filters do not run here.

Audit exit 1 flags a triangle whose sign changed or whose absolute area fell below 5% of its neutral value. Exit 2 indicates bad data. Frame numbers start at zero. `max_travel_px` includes head travel in model coordinates. `longest_limit_s` measures consecutive samples within the outer 1% of either normalized driver endpoint. A zero value can mean a dead driver. Inspect the recorded `actual` values and compare the root and tip relative to their moving parent. Check transitions and gaps visually even after a clean audit.

## VTube Studio inputs

VTube Studio tracks the face and drives the parameters in the compiled model. Its [input mappings](https://github.com/DenchiSoft/VTubeStudio/wiki/VTS-Model-Settings) live in `.vtube.json`. The browser's MediaPipe runtime stays in the web viewer.

Studio and the example recipe enable `"vts_tracking": true`. Set this top-level flag in a custom post-rig recipe to opt in, or set it to `false` in a Studio profile to retain the stock export. The pass runs on a fresh, validated single-model export with matching filenames. It leaves existing output assignments and hotkeys intact. Check `vts_validation.added_mappings` in `export_report.json`. An empty list means no assignments were added.

- **Vowels.** Each available `ParamA/I/U/E/O` uses its matching `VoiceA/I/U/E/O` input. Optional `ParamRoundU` and `ParamRoundO` use the corresponding voice inputs too. Enable and calibrate [microphone lip sync](https://github.com/DenchiSoft/VTubeStudio/wiki/Lipsync) in VTube Studio. Check silence, speech and the existing camera mouth opening for double motion.
- **Knees.** A rigged `ParamKnee` uses a clamped, smoothed `FaceAngleY` mapping. The starting preset assumes negative pitch down, with 0 at −4° and 0.86 at −19°. Test level turns, looking up and a slow bow. Adjust the range if your tracker or rig uses different units or direction. This is a single-input approximation of the web viewer's delayed torso response. Foot anchoring still depends on your rig.

Use a separate test folder. Back up any installed model settings before replacing them. Manifest checks cannot verify tracking or rendering in the desktop app.

## Keep secondary motion coherent

- **Knees.** Give thigh, knee, shin and all leg coverings a shared bend axis. Weight lateral motion around the knee and ease it out above the ankle. For negative pitch down, one tested viewer used `u = clamp((min(-headY, -bodyY/0.30) - 4)/15, 0, 1)` and `bend = 0.86*u*u*(3-2*u)` in degrees. Test level turns, glances and a sustained bow. If the body does not follow pitch, this formula will hold the knees straight. A viewer may offset the camera by evaluated foot travel after each reset to its base transform. A native host needs its own tested input mapping.
- **Shirt hem.** Leave the shoulders fixed. Increase travel toward the lower edge with the same canvas-space field on front and rear cloth. Bind both to one output. Start with 70% body yaw and 30% body roll into a two-segment chain. Test reversals and a stationary hold. Verify the rear centre at zero body yaw, the space between the legs and the outer silhouette. Idle oscillation can conceal a disconnected chain.
- **Speech.** For an opening with a skin-coloured fang, add paired inner and outer contour landmarks at the notch. Key the shared speech mesh at 0, .05, .15, .30, .50, .75 and 1. Combine resting roundness, opening and form across the grid. Keep the round silhouette at rest and converge on the same two-tone endpoint. Hide the original guides during speech. Check the tongue override on every vowel with and without blush.

These values are starting points. Preserve the original character's shape, parameter ranges and scale. Keep screenshots and motion traces local unless you have permission to share them.
