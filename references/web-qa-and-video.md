# WebGL Viewer Upgrade, Automated QA & 60fps Showcase Video

## 1. Independent ON/OFF Toggle Web Viewer (`patch-web`)

PSD2Live's stock `export_web/index.html` exposes a single `<select id="expression">` dropdown, so selecting a prop expression (`exp_sketchbook`) cancels the active facial expression (`exp_cry`).

Include a `"web_ui"` section in `post_rig.json` (or run `live2d_pipeline.py patch-web <index.html> --config web_ui.json`) to upgrade the viewer with independent toggle buttons backed by `P2LPlayer.setParameter()` re-asserted inside `player.update(dt)`:

```json
{
  "title": "Character Live2D Viewer",
  "prop_expression_ids": [
    "exp_no_headdress",
    "exp_sketchbook",
    "exp_sheep_book"
  ],
  "toggles": [
    {
      "id": "no_headdress",
      "label": "Headdress OFF",
      "parameter": "ParamHeaddress",
      "on_value": 0.0,
      "off_value": 1.0
    },
    {
      "id": "sketchbook",
      "label": "Sketchbook",
      "parameter": "ParamArmPose",
      "on_value": 3.0,
      "off_value": 0.0,
      "exclusive_group": "arm"
    },
    {
      "id": "sketch_text",
      "label": "SketchText",
      "parameter": "ParamSketchText",
      "on_value": 1.0,
      "off_value": 0.0,
      "requires": "sketchbook"
    },
    {
      "id": "sheep_book",
      "label": "SheepAndBook",
      "parameter": "ParamArmPose",
      "on_value": 4.0,
      "off_value": 0.0,
      "exclusive_group": "arm"
    }
  ]
}
```

- `prop_expression_ids`: hidden from the facial Expression dropdown so props are controlled solely via toggle buttons.
- `exclusive_group`: turns off sibling toggles sharing the same parameter (e.g., mutually exclusive arm poses).
- `requires`: automatically enables a prerequisite toggle (e.g., enabling `SketchText` turns on `Sketchbook`, and turning off `Sketchbook` turns off `SketchText`).

### Camera tracking

Studio and [the sample recipe](../examples/post_rig.json) include **Start camera**. Set `"camera": false` at the top of a Studio profile to omit it. Custom post-rig recipes opt in with `"web_ui": { "camera": true, "sliders": true }`. For `patch-web`, give `--config` just the inner object alongside any existing toggles. Back up custom HTML first. Keep the skill's `scripts/tracking.mjs` and `scripts/viewer/camera.mjs` beside the exporter in their original locations. It embeds both in the HTML.

1. Serve the generated folder with `python -m http.server 8000 --bind 127.0.0.1 --directory export_web` and open `http://127.0.0.1:8000/`. Use HTTPS on other devices.
2. Under **Controls**, choose **Start camera**. Look straight ahead, eyes open and lips relaxed. Select **Center** after changing your seat or camera position. If you blink during calibration the eye reference waits for both eyes to open.
3. Adjust **Sensitivity** for turns, gaze and lean. Uncheck **Body follow** for facial tracking alone. Open **Parameters** and release any held sliders before judging the response. A held slider takes priority. Channels assigned to pose toggles are reserved.
4. Camera mode suspends clips, expressions, automatic movement and the manual mouth control. **Stop camera** restores the selections. Hiding the tab stops the camera. Losing the face eases driven channels back to their defaults.

**Privacy and dependencies.** Start requests video only. After permission, the browser fetches integrity-checked MediaPipe Tasks Vision 0.10.32 assets from jsDelivr and Face Landmarker float16 v1 from Google Storage. The hosts receive asset requests. Frames and landmark data stay in the browser. The first load needs a network connection. A restrictive content security policy may block downloads, blob scripts or WebAssembly. If startup fails, check permissions and network access. Pointer and manual controls still work.

**Rig requirements.** The viewer checks runtime IDs and clamps values to their declared ranges. It expects standard Live2D units and orientation. An existing parameter can still have no visible effect if the mesh has no keyforms.

| Input                | Supported channels (omit the `Param` prefix here)                        |
| -------------------- | ------------------------------------------------------------------------ |
| Head, lean and torso | `AngleX/Y/Z`, `BodyAngleX/Y/Z`, `Knee`                                   |
| Blink, wink and gaze | `EyeLOpen`, `EyeROpen`, `EyeBallX/Y`                                     |
| Brows and smile      | `BrowLY/RY`, `BrowLAngle/RAngle`, `MouthForm`, `MouthCornerL/R`, `Cheek` |
| Lips                 | `MouthOpenY`, `A`, `I`, `U`, `E`, `O`, `RoundU`, `RoundO`                |

Vowel weights approximate visible lip shapes without listening to speech. Check a closed mouth, a wide smile, a small U and a larger O. A rig with only `ParamMouthOpenY` gets opening and closing. For a wink, check the closed eyelid on the mirrored side and confirm the other eye still tracks.

**Diagnosing a weak nod.** Compare `ParamAngleY`, `ParamBodyAngleY` and `ParamKnee` during a slow bow. The projected eye-to-nose distance can barely change during a real nod. Use the fitted 3D rotation with a calibrated landmark-depth fallback. Subtract neutral values from the same signal source. A 17° downward test at 1× produces about −18° head pitch and −5° body pitch after settling on a standard rig. The [knee mapping](standalone.md) needs both pitch axes and a rigged knee channel. Test a small nod, diagonal bow, upward glance and level turn. Verify the feet and clothing visually. Tracking cannot create a missing bend or anchor the feet of an arbitrary rig.

Run `node e2e/camera.e2e.mjs` after installing Playwright Chromium and the project dependencies. This browser regression uses simulated camera and detector inputs. Also exercise a real export before delivery. Web preview settings do not configure native VTube Studio tracking.

### Parameter sliders

The exported viewer opens on **Controls**. Select expressions, motions and configured pose switches here. Choose a background, zoom in or use **Hide controls** for a larger stage. Press Escape or **Show controls** to return. On portrait phones the panel sits below the model. Existing exports keep their original interface until you re-export or run `patch-web` again.

Add `"sliders": true` (or `{"groups": {...}, "hide": [...]}`) to `web_ui` for a **Parameters** side panel that works on every PSD2Live web export:

```json
"sliders": { "groups": { "Outfit": ["ParamOutfit"] }, "hide": ["ParamBreath"] }
```

- One slider per `player.parameterRanges()` entry (min, max, default), grouped by id prefix: Angle, Eye, Brow, Mouth, Body, Hair, then Other. `groups` maps a label to exact ids and comes first; `hide` drops ids.
- A touched slider is held: `update(dt)` re-asserts it after the toggles. Clicking a toggle releases the held sliders on the parameters that click changes and moves them to the toggle's value, so the later write wins. Double-click a slider to release it. **Release all** clears every hold. While the panel is open, numbers and free sliders track evaluated parameters. A held thumb keeps its target while the number shows the actual result, including physics.
- **Auto motion** switches blink, breathing, and gaze (`player.behaviors(7)` / `0`). The runtime applies behaviors on top of `setParameter`, so untick it to pose angles and eyes.
- **Physics reset** calls `resetSimulation()`. **Copy JSON** writes the held values as `{"ParamX": v}` into the panel (and the clipboard), ready for `expressions.json` entries or `extra_poses.json`.
- The viewer sets `globalThis.p2lPlayer` for QA scripts.

## 2. Automated Headless WebGL QA (`scripts/verify_web.mjs`)

Run against any `export_web` directory (requires `playwright` in the calling workspace):

```bash
node .agents/skills/live2d-from-image/scripts/verify_web.mjs \
  --dir "<out_dir>/export_web" \
  --expression "exp_cry" \
  --toggle "Headdress OFF" \
  --toggle "SheepAndBook" \
  --slider ParamAngleX=20 \
  --channel chrome \
  --screenshot "<out_dir>/verify_web_live.png" \
  --json
```

Exits `0` only when:

- Local static HTTP server loads `p2l_runtime.wasm` and `layout.p2lrt` cleanly.
- Requested expression and toggles activate with expected `aria-pressed="true"` state.
- Each `--slider <ParamId>=<value>` (repeatable; needs `web_ui.sliders`) is set through the Parameters panel with Auto motion off, and `parameterValues()` reads it back within 0.001 after the viewer has run frames.
- Pointer gaze movement completes without WebGL/JS runtime errors (`errors.length === 0` and `#error` is empty).

## 3. Deterministic 60fps Showcase / 3:4 Portrait Video Rendering

Real-time screen recording drops frames and produces jittery physics. For cinema-smooth 60fps H.264 showcase videos (e.g., 1080×1440 3:4 portrait or 1920×1080 landscape):

1. **Serve a custom renderer HTML page** alongside `export_web/` (`p2l.js`, `p2l_runtime.wasm`, `layout.p2lrt`) using a local Node HTTP server and open it in Playwright Chromium (`--use-gl=angle` / GPU acceleration when available).
2. **Drive `P2LPlayer` deterministically instead of `requestAnimationFrame`:**
   - Call `player.stop()` right after `P2LPlayer.create(...)`.
   - For each output frame (`dt = 1 / 60`), step internal physics in `SUBSTEPS = 2` (120Hz) so hair and ribbon pendulums stay silky with zero numerical instability.
   - Smooth camera `zoom`, `focusY`, and gaze `lookAt(x, y)` through an analytical **C2 critically-damped 2nd-order spring** (`x' = target + (dx + (v + w*dx)*dt)*exp(-w*dt)`) so velocity and acceleration have zero abrupt kinks.
3. **Real-time live cross-dissolve for discrete prop/arm switches:**
   - Because `ParamArmPose` switches discrete sprite layers (0→1→2→3→4), abrupt single-frame cuts look harsh.
   - During a 0.34s transition window, render the **same live animated frame** twice onto an offscreen canvas—once at `fromPose` and once at `toPose`—and composite `toPose` with `globalAlpha = smootherstep(u)` over `fromPose`. Hair, eyes, breathing, and physics continue moving seamlessly throughout the dissolve.
4. **Stream raw RGBA frames directly into `ffmpeg` (`imageio-ffmpeg` via `uv`, from a trusted folder):**
   - Resolve `ffmpeg` via `uv run --no-project --no-config --no-build --exclude-newer P7D --python 3.12 --with imageio-ffmpeg==0.8.1 python -I -c "import imageio_ffmpeg; print(imageio_ffmpeg.get_ffmpeg_exe())"`.
   - Pipe `1080x1440` (or `1920x1080`) raw RGBA frames (`-f rawvideo -pix_fmt rgba -s WxH -r 60 -i -`) into `libx264 -crf 17 -preset slow -pix_fmt yuv420p -colorspace bt709 -color_primaries bt709 -color_trc bt709 -movflags +faststart`.
   - Save 6–9 keyframe PNGs at chapter timestamps during rendering and visually inspect them for framing, clipping, and expression accuracy.
5. **Optional lossless BGM muxing:**
   - Extract the desired slice with matching fade-in/fade-out (`afade=t=in:st=0:d=0.7,afade=t=out:st=29.0:d=1.0`, 48kHz stereo AAC 192k), then mux losslessly (`-c:v copy -c:a copy -shortest`) so video quality is untouched.

## 4. Demo Video Notes

- Keep at least ~70 % of the canvas height in frame; close-ups hide the body motion.
- Switch expressions with `expression(id)`. The runtime cross-fades for 0.5 s, so shut mouth shapes must step, not fade ([polish-playbook.md](polish-playbook.md) §3). Hold each shut mouth silent for 1–3 s so it is seen.
- Drive lip sync from the voice-only track with the viewer's analysis (level and vowel weights), about 0.06 s ahead of the audio, and snap low openings ([polish-playbook.md](polish-playbook.md) §2).
- Make the eyes follow a pointer: `lookAt(clamp((p.x − face.x) / 520), clamp((face.y − p.y) / 520))` with positions in rig pixels.
- Set toggles with `setParameter` every frame. A switch parameter changes in one frame: time it on a beat, or use the cross-dissolve in §3.
- Render a few chosen frames as stills to check timing before the full render, then check frames pulled from the final MP4.
