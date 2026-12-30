// PSD2Live web player: plays a .p2lrt rig with the PSD2Live runtime (WebAssembly) on a WebGL canvas.
// MIT License.
//
//   import { P2LPlayer } from "./p2l.js";
//   const player = await P2LPlayer.create(canvas, "p2l_runtime.wasm", "model.p2lrt");
//   player.play("Idle"); player.lookAt(0.5, 0.2); player.lipSync(0.8);
//
// Drawing follows the runtime header's rules (p2l_runtime.h, "Drawing") on premultiplied color, WebGL 1:
// - Normal under over and Cubism's add and multiply use blend functions. Every other pair of a color blend
//   mode (W3C blend functions) and an alpha blend mode (over, atop, out, conjoint and disjoint over) reads
//   the destination: the pixels under the mesh are copied into a texture and a shader composites onto them.
// - Isolated groups (p2l_render_commands) draw their meshes into a cleared layer texture, then composite
//   the layer with the group's opacity, multiply and screen colors, masks and blend modes.
// - Masks retain their texture alpha. Overlapping masks combine by source-over, and inverted masks use
//   the complement of the combined coverage. Coverage scales both premultiplied color and opacity.
// Without layer framebuffers isolated groups draw as their meshes alone.

const BLINK = 1, BREATH = 2, LOOK = 4, LIP_SYNC = 8;

const VERTEX = `
attribute vec2 position;
attribute vec2 uv;
uniform vec4 view; // scale x, scale y, offset x, offset y
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position * view.xy + view.zw, 0.0, 1.0);
}`;

// A quad over the whole target; the scissor limits it to the pixels a layer holds.
const QUAD_VERTEX = `
attribute vec2 position;
void main() {
  gl_Position = vec4(position, 0.0, 1.0);
}`;

const PRECISION = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
`;

const MASK_COVERAGE = `
uniform sampler2D maskTexture;
uniform vec2 targetSize;
uniform int maskMode; // 0: none, 1: regular, 2: inverted

float maskCoverage() {
  if (maskMode == 0) return 1.0;
  float coverage = texture2D(maskTexture, gl_FragCoord.xy / targetSize).a;
  return maskMode == 2 ? 1.0 - coverage : coverage;
}
`;

const MASK = `
uniform sampler2D tex;
varying vec2 vUv;
void main() {
  gl_FragColor = vec4(0.0, 0.0, 0.0, texture2D(tex, vUv).a);
}`;

// The header's compositing of a premultiplied source s over the destination d.
const COMPOSITE = `
uniform sampler2D destination;
uniform int colorBlend;
uniform int alphaBlend;

float lum(vec3 c) { return dot(c, vec3(0.3, 0.59, 0.11)); }

vec3 clipColor(vec3 c) {
  float l = lum(c);
  float n = min(c.r, min(c.g, c.b));
  float x = max(c.r, max(c.g, c.b));
  if (n < 0.0) c = l + (c - l) * l / (l - n);
  if (x > 1.0) c = l + (c - l) * (1.0 - l) / (x - l);
  return c;
}

vec3 setLum(vec3 c, float l) { return clipColor(c + (l - lum(c))); }

float sat(vec3 c) { return max(c.r, max(c.g, c.b)) - min(c.r, min(c.g, c.b)); }

vec3 setSat(vec3 c, float s) {
  float lo = min(c.r, min(c.g, c.b));
  float hi = max(c.r, max(c.g, c.b));
  return hi > lo ? (c - lo) * s / (hi - lo) : vec3(0.0);
}

// W3C HardLight(Cb, Cs): multiply below one half, screen above.
float hardLight(float b, float s) {
  if (s <= 0.5) return b * 2.0 * s;
  float t = 2.0 * s - 1.0;
  return b + t - b * t;
}

float softLightD(float b) { return b <= 0.25 ? ((16.0 * b - 12.0) * b + 4.0) * b : sqrt(b); }

// The separable blend function B(Cb, Cs) of the color blend mode.
float separable(float b, float s) {
  if (colorBlend == 1 || colorBlend == 3 || colorBlend == 4) return min(1.0, b + s);
  if (colorBlend == 2 || colorBlend == 6) return b * s;
  if (colorBlend == 5) return min(b, s);
  if (colorBlend == 7) return b >= 1.0 ? 1.0 : (s <= 0.0 ? 0.0 : 1.0 - min(1.0, (1.0 - b) / s));
  if (colorBlend == 8) return max(0.0, b + s - 1.0);
  if (colorBlend == 9) return max(b, s);
  if (colorBlend == 10) return b + s - b * s;
  if (colorBlend == 11) return b <= 0.0 ? 0.0 : (s >= 1.0 ? 1.0 : min(1.0, b / (1.0 - s)));
  if (colorBlend == 12) return hardLight(s, b);
  if (colorBlend == 13) return s <= 0.5 ? b - (1.0 - 2.0 * s) * b * (1.0 - b) : b + (2.0 * s - 1.0) * (softLightD(b) - b);
  if (colorBlend == 14) return hardLight(b, s);
  if (colorBlend == 15) return clamp(b + 2.0 * s - 1.0, 0.0, 1.0);
  return s;
}

vec3 blendColor(vec3 b, vec3 s) {
  if (colorBlend == 16) return setLum(setSat(s, sat(b)), lum(b));
  if (colorBlend == 17) return setLum(s, lum(b));
  return vec3(separable(b.r, s.r), separable(b.g, s.g), separable(b.b, s.b));
}

vec4 composite(vec4 s) {
  vec4 d = texture2D(destination, gl_FragCoord.xy / targetSize);
  vec4 o;
  if (colorBlend == 1) {
    o = vec4(s.rgb + d.rgb, d.a);
  } else if (colorBlend == 2) {
    o = vec4(s.rgb * d.rgb + d.rgb * (1.0 - s.a), d.a);
  } else if (colorBlend == 0 && alphaBlend == 0) {
    o = s + d * (1.0 - s.a);
  } else {
    float sa = s.a, da = d.a;
    vec3 cs = sa > 0.0 ? clamp(s.rgb / sa, 0.0, 1.0) : vec3(0.0);
    vec3 cb = da > 0.0 ? clamp(d.rgb / da, 0.0, 1.0) : vec3(0.0);
    // How much of the source overlaps the destination, by the alpha mode's coverage model.
    float p = alphaBlend == 3 ? min(sa, da) : (alphaBlend == 4 ? max(sa + da - 1.0, 0.0) : sa * da);
    float w = sa > 0.0 ? p / sa : 0.0;
    vec3 m = (1.0 - w) * cs + w * blendColor(cb, cs);
    // Porter-Duff factors: over, atop, out (the source erases), conjoint and disjoint over.
    float fa = 1.0, fb = 1.0 - sa;
    if (alphaBlend == 1) fa = da;
    else if (alphaBlend == 2) fa = 0.0;
    else if (alphaBlend == 3) fb = (da <= 0.0 || sa >= da) ? 0.0 : 1.0 - sa / da;
    else if (alphaBlend == 4) fb = da <= 0.0 ? 0.0 : min(1.0, (1.0 - sa) / da);
    o = vec4(sa * fa * m + da * fb * cb, sa * fa + da * fb);
  }
  return clamp(o, 0.0, 1.0);
}
`;

// A mesh's fragment on premultiplied texels: multiply, then screen, then opacity.
const MESH = `
uniform sampler2D tex;
uniform vec3 multiply;
uniform vec3 screen;
uniform float opacity;
varying vec2 vUv;
void main() {
  vec4 c = texture2D(tex, vUv);
  c.rgb *= multiply;
  c.rgb += screen * c.a - c.rgb * screen;
  c *= opacity * maskCoverage();
#ifdef COMPOSITE
  if (c.a <= 0.0) discard;
  gl_FragColor = composite(c);
#else
  gl_FragColor = c;
#endif
}`;

// An isolated group's layer pixel: unpremultiplied, multiply, then screen; alpha scaled by the opacity.
const GROUP = `
uniform sampler2D layer;
uniform vec3 multiply;
uniform vec3 screen;
uniform float opacity;
void main() {
  vec4 l = texture2D(layer, gl_FragCoord.xy / targetSize) * (opacity * maskCoverage());
  vec3 c = l.a > 0.0 ? clamp(l.rgb / l.a, 0.0, 1.0) : vec3(0.0);
  c *= multiply;
  c = c + screen - c * screen;
  vec4 s = vec4(c * l.a, l.a);
#ifdef COMPOSITE
  if (s.a <= 0.0) discard;
  gl_FragColor = composite(s);
#else
  gl_FragColor = s;
#endif
}`;

/** Whether the pair of a color and an alpha blend mode composites with blend functions. */
function fixedFunction(blend, alphaBlend) {
  return blend === 1 || blend === 2 || (blend === 0 && alphaBlend === 0);
}

export class P2LPlayer {
  /** Loads the runtime and a rig and starts drawing on [canvas]. */
  static async create(canvas, wasmUrl, rigUrl) {
    const [wasm, rig] = await Promise.all([
      fetch(wasmUrl).then((r) => r.arrayBuffer()),
      fetch(rigUrl).then((r) => r.arrayBuffer()),
    ]);
    const { instance } = await WebAssembly.instantiate(wasm, {});
    const player = new P2LPlayer(canvas, instance.exports, new Uint8Array(rig));
    await player.loadTextures();
    player.start();
    return player;
  }

  /** A player on an instantiated [runtime] (whose exports several players may share) for [bytes] of a rig; not started. */
  static async fromBytes(canvas, runtime, bytes) {
    const player = new P2LPlayer(canvas, runtime, bytes);
    await player.loadTextures();
    return player;
  }

  constructor(canvas, runtime, bytes) {
    this.canvas = canvas;
    this.rt = runtime;
    const at = runtime.p2l_alloc(bytes.length);
    new Uint8Array(runtime.memory.buffer, at, bytes.length).set(bytes);
    const error = runtime.p2l_alloc(512);
    this.rig = runtime.p2l_rig_load(at, bytes.length, error, 512);
    runtime.p2l_dealloc(at, bytes.length);
    if (!this.rig) {
      const message = this.string(error);
      runtime.p2l_dealloc(error, 512);
      throw new Error("The rig could not be loaded: " + message);
    }
    runtime.p2l_dealloc(error, 512);
    runtime.p2l_behaviors(this.rig, BLINK | BREATH | LOOK);

    const width = runtime.p2l_alloc(8);
    runtime.p2l_canvas(this.rig, width, width + 4);
    [this.width, this.height] = new Float32Array(runtime.memory.buffer, width, 2);
    runtime.p2l_dealloc(width, 8);

    this.clips = this.list(runtime.p2l_clip_count, runtime.p2l_clip_id);
    this.parameters = this.list(runtime.p2l_parameter_count, runtime.p2l_parameter_id);
    this.expressions = this.list(runtime.p2l_expression_count, runtime.p2l_expression_id);
    this.hitAreas = this.list(runtime.p2l_hit_area_count, runtime.p2l_hit_area_id);
    /** What advanced mode the file offers: 1 skinning, 2 exact links, 4 live simulation, 8 collision. */
    this.advancedFeatures = runtime.p2l_advanced_available(this.rig);
    this.meshes = [];
    const count = runtime.p2l_mesh_count(this.rig);
    const scratch = runtime.p2l_alloc(16);
    for (let m = 0; m < count; m++) {
      const vertices = runtime.p2l_mesh_vertex_count(this.rig, m);
      const indexPointer = runtime.p2l_mesh_indices(this.rig, m, scratch);
      const indexCount = new Uint32Array(runtime.memory.buffer, scratch, 1)[0];
      const blend = runtime.p2l_mesh_blend(this.rig, m, scratch + 4);
      const culling = new Uint8Array(runtime.memory.buffer, scratch + 4, 1)[0] !== 0;
      const alphaBlend = runtime.p2l_mesh_alpha_blend(this.rig, m);
      const masks = this.indices((out, capacity, inverted) => runtime.p2l_mesh_masks(this.rig, m, out, capacity, inverted), true);
      this.meshes.push({
        vertices,
        uvs: new Float32Array(new Float32Array(runtime.memory.buffer, runtime.p2l_mesh_uvs(this.rig, m), vertices * 2)),
        indices: new Uint32Array(new Uint32Array(runtime.memory.buffer, indexPointer, indexCount)),
        texture: runtime.p2l_mesh_texture(this.rig, m),
        blend,
        alphaBlend,
        culling,
        fixed: fixedFunction(blend, alphaBlend),
        masks: masks.list,
        invertMask: masks.inverted,
      });
    }
    // Each part's isolated group: its blend modes, mask inversion and masks.
    this.groups = [];
    const parts = runtime.p2l_part_count(this.rig);
    for (let p = 0; p < parts; p++) {
      runtime.p2l_part_group(this.rig, p, scratch, scratch + 4, scratch + 8);
      const [blend, alphaBlend] = new Int32Array(runtime.memory.buffer, scratch, 2);
      const invertMask = new Uint8Array(runtime.memory.buffer, scratch + 8, 1)[0] !== 0;
      const masks = this.indices((out, capacity) => runtime.p2l_part_masks(this.rig, p, out, capacity), false).list;
      this.groups.push({ blend, alphaBlend, invertMask, masks, fixed: fixedFunction(blend, alphaBlend) });
    }
    runtime.p2l_dealloc(scratch, 16);
    // Every mesh, and each isolated group's opening and closing.
    this.commandCapacity = count + 2 * parts;
    this.commandsPointer = runtime.p2l_alloc(this.commandCapacity * 4 + 4);
    this.colors = runtime.p2l_alloc(28);
    this.meshIds = this.list(runtime.p2l_mesh_count, runtime.p2l_mesh_id);
    this.bones = this.list(runtime.p2l_bone_count, runtime.p2l_bone_id);
    /** Zoom over the fitted view and a pan in element pixels. */
    this.view = { zoom: 1, x: 0, y: 0 };
    this.setupGl();
  }

  /**
   * Indices the runtime writes through [read](out, capacity, flag): counted first, then filled; [withFlag]
   * reads the bool it writes after them too.
   */
  indices(read, withFlag) {
    const rt = this.rt;
    const n = read(0, 0, 0);
    const out = rt.p2l_alloc(n * 4 + 4);
    read(out, n, withFlag ? out + n * 4 : 0);
    const list = Array.from(new Uint32Array(rt.memory.buffer, out, n));
    const inverted = withFlag && new Uint8Array(rt.memory.buffer, out + n * 4, 1)[0] !== 0;
    rt.p2l_dealloc(out, n * 4 + 4);
    return { list, inverted };
  }

  /** Each parameter's id with its range and default. */
  parameterRanges() {
    const rt = this.rt;
    const out = rt.p2l_alloc(12);
    const ranges = this.parameters.map((id, i) => {
      rt.p2l_parameter_range(this.rig, i, out, out + 4, out + 8);
      const [min, max, value] = new Float32Array(rt.memory.buffer, out, 3);
      return { id, min, max, default: value };
    });
    rt.p2l_dealloc(out, 12);
    return ranges;
  }

  /** The value every parameter had in the last evaluation, after clips, expressions, behaviors and physics. */
  parameterValues() {
    return Array.from(new Float32Array(this.rt.memory.buffer, this.rt.p2l_parameter_current(this.rig), this.parameters.length));
  }

  /** Mesh [m]'s vertices in canvas pixels at the last evaluation. */
  meshVertices(m) {
    return new Float32Array(this.rt.memory.buffer, this.rt.p2l_mesh_vertices(this.rig, m), this.meshes[m].vertices * 2);
  }

  /** The mesh indices hit area [i] covers. */
  hitAreaMeshes(i) {
    const n = this.rt.p2l_hit_area_meshes(this.rig, i, 0, 0);
    const out = this.rt.p2l_alloc(n * 4 + 4);
    this.rt.p2l_hit_area_meshes(this.rig, i, out, n);
    const meshes = Array.from(new Uint32Array(this.rt.memory.buffer, out, n));
    this.rt.p2l_dealloc(out, n * 4 + 4);
    return meshes;
  }

  /** Every bone's canvas frame [a, b, c, d, tx, ty] at the last evaluation, by id. */
  boneFrames() {
    const out = this.rt.p2l_alloc(24);
    const frames = [];
    this.bones.forEach((id, i) => {
      if (this.rt.p2l_bone_transform(this.rig, i, out)) frames.push({ id, m: Array.from(new Float32Array(this.rt.memory.buffer, out, 6)) });
    });
    this.rt.p2l_dealloc(out, 24);
    return frames;
  }

  /** The simulations' colliders as the last update placed them: [ax, ay, bx, by, radiusA, radiusB] in canvas pixels. */
  colliders() {
    const n = this.rt.p2l_sim_colliders(this.rig, 0, 0);
    if (n === 0) return [];
    const out = this.rt.p2l_alloc(n * 24);
    this.rt.p2l_sim_colliders(this.rig, out, n);
    const flat = Array.from(new Float32Array(this.rt.memory.buffer, out, n * 6));
    this.rt.p2l_dealloc(out, n * 24);
    return Array.from({ length: n }, (_, i) => flat.slice(i * 6, i * 6 + 6));
  }

  /** How many parts each pose group switches between. */
  poseGroups() {
    return Array.from({ length: this.rt.p2l_pose_group_count(this.rig) }, (_, g) => this.rt.p2l_pose_group_size(this.rig, g));
  }

  /** Shows part [entry] of pose group [group], fading the others out. */
  showPose(group, entry) {
    return this.rt.p2l_pose_show(this.rig, group, entry);
  }

  /** Starts the simulations again at rest. */
  resetSimulation() {
    this.rt.p2l_sim_reset(this.rig);
  }

  /** Wind besides the scenes' own, canvas pixels per second² (x right, y down). */
  wind(x, y) {
    this.rt.p2l_sim_wind(this.rig, x, y);
  }

  /** Behaviors: 1 blink, 2 breathing, 4 gaze, 8 lip sync. */
  behaviors(flags) {
    this.rt.p2l_behaviors(this.rig, flags);
  }

  /** The scale and offset that place the rig's canvas in the element (CSS pixels): x' = x * scale + left. */
  layout() {
    const r = this.canvas.getBoundingClientRect();
    const scale = Math.min(r.width / this.width, r.height / this.height) * this.view.zoom;
    return { scale, left: r.width / 2 + this.view.x - (this.width / 2) * scale, top: r.height / 2 + this.view.y - (this.height / 2) * scale, rect: r };
  }

  /** Frees the rig and its GPU objects; the player is unusable afterwards. */
  dispose() {
    this.stop();
    const gl = this.gl;
    for (const t of this.textures || []) gl.deleteTexture(t);
    for (const m of this.meshes) { gl.deleteBuffer(m.uvBuffer); gl.deleteBuffer(m.indexBuffer); }
    gl.deleteBuffer(this.positionBuffer);
    gl.deleteBuffer(this.quadBuffer);
    for (const layer of this.layers) { gl.deleteFramebuffer(layer.framebuffer); gl.deleteTexture(layer.texture); }
    if (this.maskSurface) {
      gl.deleteFramebuffer(this.maskSurface.framebuffer);
      gl.deleteTexture(this.maskSurface.texture);
    }
    gl.deleteTexture(this.destination);
    for (const p of Object.values(this.programs)) gl.deleteProgram(p.program);
    this.rt.p2l_dealloc(this.commandsPointer, this.commandCapacity * 4 + 4);
    this.rt.p2l_dealloc(this.colors, 28);
    this.rt.p2l_rig_free(this.rig);
    this.rig = 0;
  }

  string(pointer) {
    const bytes = new Uint8Array(this.rt.memory.buffer, pointer);
    let end = 0;
    while (bytes[end] !== 0) end++;
    return new TextDecoder().decode(bytes.subarray(0, end));
  }

  list(count, id) {
    return Array.from({ length: count(this.rig) }, (_, i) => this.string(id(this.rig, i)));
  }

  setupGl() {
    // Premultiplied throughout, as the page composites the canvas.
    const gl = this.canvas.getContext("webgl", { alpha: true, premultipliedAlpha: true });
    if (!gl) throw new Error("WebGL is not available");
    // 32-bit indices where available; otherwise meshes past 65535 vertices cannot draw.
    const wide = gl.getExtension("OES_element_index_uint") != null;
    this.indexType = wide ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT;
    if (!wide) {
      for (const mesh of this.meshes) {
        const indices = mesh.indices;
        for (let i = 0; i < indices.length; i++) {
          if (indices[i] > 65535) throw new Error("This model needs 32-bit mesh indices, which this browser's WebGL does not provide");
        }
        mesh.indices = new Uint16Array(indices);
      }
    }
    this.gl = gl;
    const shader = (type, source) => {
      const s = gl.createShader(type);
      gl.shaderSource(s, source);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
      return s;
    };
    const link = (vertex, fragment, composite) => {
      const program = gl.createProgram();
      gl.attachShader(program, shader(gl.VERTEX_SHADER, vertex));
      const coverage = fragment === MASK ? "" : MASK_COVERAGE;
      const blend = composite ? "#define COMPOSITE\n" + COMPOSITE : "";
      gl.attachShader(program, shader(gl.FRAGMENT_SHADER, PRECISION + coverage + blend + fragment));
      // Every program reads positions at 0 and texture coordinates at 1.
      gl.bindAttribLocation(program, 0, "position");
      if (vertex === VERTEX) gl.bindAttribLocation(program, 1, "uv");
      gl.linkProgram(program);
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program));
      const loc = {};
      const names = ["view", "tex", "multiply", "screen", "opacity", "maskTexture", "maskMode", "layer", "destination", "targetSize", "colorBlend", "alphaBlend"];
      for (const name of names) loc[name] = gl.getUniformLocation(program, name);
      gl.useProgram(program);
      if (loc.tex) gl.uniform1i(loc.tex, 0);
      if (loc.layer) gl.uniform1i(loc.layer, 0);
      if (loc.destination) gl.uniform1i(loc.destination, 1);
      if (loc.maskTexture) gl.uniform1i(loc.maskTexture, 2);
      return { program, loc };
    };
    this.programs = {
      mesh: link(VERTEX, MESH, false),
      meshComposite: link(VERTEX, MESH, true),
      group: link(QUAD_VERTEX, GROUP, false),
      groupComposite: link(QUAD_VERTEX, GROUP, true),
      mask: link(VERTEX, MASK, false),
    };
    gl.enableVertexAttribArray(0);
    this.positionBuffer = gl.createBuffer();
    this.quadBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quadBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    for (const mesh of this.meshes) {
      mesh.uvBuffer = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, mesh.uvBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, mesh.uvs, gl.STATIC_DRAW);
      mesh.indexBuffer = gl.createBuffer();
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, mesh.indexBuffer);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, mesh.indices, gl.STATIC_DRAW);
    }
    // The destination copy, isolated groups' layers and mask coverage, sized with the canvas.
    this.destination = this.targetTexture();
    this.maskSurface = null;
    this.layers = [];
    this.targetWidth = 0;
    this.targetHeight = 0;
    this.isolation = true;
  }

  /** A texture to render into or copy pixels to, sampled pixel for pixel. */
  targetTexture() {
    const gl = this.gl;
    const texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return texture;
  }

  /** Sizes the destination copy, the layers and mask coverage to [w] × [h]. */
  resizeTargets(w, h) {
    const gl = this.gl;
    this.targetWidth = w;
    this.targetHeight = h;
    const size = (texture) => {
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    };
    size(this.destination);
    if (this.maskSurface) size(this.maskSurface.texture);
    for (const layer of this.layers) {
      size(layer.texture);
      layer.used = null;
    }
  }

  /** Creates a canvas-sized color attachment, or null if the context cannot render into it. */
  colorSurface() {
    const gl = this.gl;
    const texture = this.targetTexture();
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, this.targetWidth, this.targetHeight, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    const framebuffer = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
    const complete = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    if (complete) return { texture, framebuffer };
    gl.deleteFramebuffer(framebuffer);
    gl.deleteTexture(texture);
    return null;
  }

  /** The layer at nesting [depth], created on first use; null when the context cannot render into textures. */
  layer(depth) {
    if (!this.isolation) return null;
    while (this.layers.length <= depth) {
      const surface = this.colorSurface();
      if (!surface) {
        this.isolation = false;
        return null;
      }
      // used: the pixels drawn since the layer was last cleared, to clear before its next group.
      this.layers.push({ ...surface, used: null });
    }
    return this.layers[depth];
  }

  async loadTextures() {
    const gl = this.gl;
    const rt = this.rt;
    const out = rt.p2l_alloc(16);
    this.textures = [];
    // Uploaded premultiplied, so bilinear sampling mixes premultiplied texels, and without color management
    // (an ImageBitmap carries both itself; the store flags cover browsers that read them).
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
    for (let i = 0; i < rt.p2l_texture_count(this.rig); i++) {
      const pointer = rt.p2l_texture_png(this.rig, i, out, out + 8, out + 12);
      const length = new Uint32Array(rt.memory.buffer, out, 1)[0];
      const png = new Uint8Array(rt.memory.buffer, pointer, length).slice();
      const image = await createImageBitmap(new Blob([png], { type: "image/png" }), { premultiplyAlpha: "premultiply", colorSpaceConversion: "none" });
      const texture = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      this.textures.push(texture);
    }
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    rt.p2l_dealloc(out, 16);
  }

  /** Plays a clip by id, cross-fading; null stops. */
  play(id) {
    this.rt.p2l_play(this.rig, id == null ? -1 : this.clips.indexOf(id));
  }

  /** Fades an expression in by id, the last one out; null fades it out to none. */
  expression(id) {
    this.rt.p2l_expression(this.rig, id == null ? -1 : this.expressions.indexOf(id));
  }

  /** Turns advanced mode's [features] on (0 is the Cubism-equivalent rig); returns those now on. */
  setAdvanced(features) {
    return this.rt.p2l_set_advanced(this.rig, features);
  }

  /** The rig's canvas point under a point of the page, as the canvas element draws it. */
  toRig(clientX, clientY) {
    const { scale, left, top, rect } = this.layout();
    return [(clientX - rect.left - left) / scale, (clientY - rect.top - top) / scale];
  }

  /** The hit area (e.g. "HitAreaHead") under a point of the page, or null. */
  hitTest(clientX, clientY) {
    const [x, y] = this.toRig(clientX, clientY);
    const i = this.rt.p2l_hit_test(this.rig, x, y);
    return i < 0 ? null : this.hitAreas[i];
  }

  /** Where to look, each axis -1..1 (x right, y up). */
  lookAt(x, y) {
    this.rt.p2l_look_at(this.rig, x, y);
  }

  /** Mouth opening 0..1; switches lip sync on. */
  lipSync(level) {
    this.rt.p2l_behaviors(this.rig, BLINK | BREATH | LOOK | LIP_SYNC);
    this.rt.p2l_lip_sync(this.rig, level);
  }

  /** Sets a parameter by id under clips and behaviors. */
  setParameter(id, value) {
    const i = this.parameters.indexOf(id);
    if (i >= 0) this.rt.p2l_set_parameter(this.rig, i, value);
  }

  start() {
    let last = performance.now();
    const frame = (now) => {
      this.update(Math.min((now - last) / 1000, 0.1));
      last = now;
      this.draw();
      this.animation = requestAnimationFrame(frame);
    };
    this.animation = requestAnimationFrame(frame);
  }

  stop() {
    if (this.animation) cancelAnimationFrame(this.animation);
    this.animation = 0;
  }

  update(dt) {
    this.rt.p2l_update(this.rig, dt);
  }

  draw() {
    const gl = this.gl;
    const rt = this.rt;
    const canvas = this.canvas;
    const ratio = window.devicePixelRatio || 1;
    const w = Math.round(canvas.clientWidth * ratio), h = Math.round(canvas.clientHeight * ratio);
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    if (w === 0 || h === 0) return;
    if (this.targetWidth !== w || this.targetHeight !== h) this.resizeTargets(w, h);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, w, h);
    gl.disable(gl.SCISSOR_TEST);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    // Fit the rig's canvas into the element, y down, then zoom and pan it.
    const fit = Math.min(w / this.width, h / this.height) * this.view.zoom;
    const sx = (2 * fit) / w, sy = (-2 * fit) / h;
    const px = (2 * this.view.x * ratio) / w, py = (-2 * this.view.y * ratio) / h;
    this.transform = [sx, sy, -this.width * sx / 2 + px, -this.height * sy / 2 + py];
    for (const p of Object.values(this.programs)) {
      gl.useProgram(p.program);
      if (p.loc.view) gl.uniform4f(p.loc.view, ...this.transform);
      if (p.loc.targetSize) gl.uniform2f(p.loc.targetSize, w, h);
    }
    this.current = null;
    // Clockwise faces in canvas coordinates are counter-clockwise once y points up.
    gl.frontFace(gl.CCW);
    gl.cullFace(gl.BACK);
    gl.enable(gl.SCISSOR_TEST);

    const count = rt.p2l_render_commands(this.rig, this.commandsPointer, this.commandCapacity);
    const commands = new Int32Array(rt.memory.buffer, this.commandsPointer, Math.min(count, this.commandCapacity)).slice();
    // The targets being drawn into: the canvas, then each open group's layer.
    const stack = [{ framebuffer: null, used: null }];
    for (const command of commands) {
      const top = stack[stack.length - 1];
      if (command >= 0) {
        this.drawCommand(command, top);
      } else if (command <= -2) {
        const layer = this.layer(stack.length - 1);
        // Without layers the group's meshes draw where they are.
        if (!layer) {
          gl.bindFramebuffer(gl.FRAMEBUFFER, top.framebuffer);
          stack.push({ pass: true, framebuffer: top.framebuffer, used: top.used });
          continue;
        }
        gl.bindFramebuffer(gl.FRAMEBUFFER, layer.framebuffer);
        if (layer.used) {
          this.scissor(layer.used);
          gl.clear(gl.COLOR_BUFFER_BIT);
        }
        layer.used = null;
        layer.part = -2 - command;
        stack.push(layer);
      } else if (stack.length > 1) {
        const layer = stack.pop();
        const parent = stack[stack.length - 1];
        if (layer.pass) { parent.used = layer.used; continue; }
        gl.bindFramebuffer(gl.FRAMEBUFFER, parent.framebuffer);
        this.compositeGroup(layer, parent);
      }
    }
    gl.disable(gl.SCISSOR_TEST);
    gl.disable(gl.CULL_FACE);
  }

  /** Uses [name]'s program. */
  use(name) {
    const p = this.programs[name];
    if (this.current !== p) {
      this.gl.useProgram(p.program);
      this.current = p;
    }
    return p.loc;
  }

  /** Limits drawing to [r] = [x0, y0, x1, y1] in framebuffer pixels (y up). */
  scissor(r) {
    this.gl.scissor(r[0], r[1], r[2] - r[0], r[3] - r[1]);
  }

  /** The framebuffer pixels mesh [m] can cover as [x0, y0, x1, y1], or null when none. */
  meshRect(m) {
    const v = this.meshVertices(m);
    const [sx, sy, ox, oy] = this.transform;
    const w = this.targetWidth, h = this.targetHeight;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (let i = 0; i < v.length; i += 2) {
      const x = v[i], y = v[i + 1];
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
    if (!(x0 <= x1 && y0 <= y1)) return v.length > 0 && v.some((c) => !Number.isFinite(c)) ? [0, 0, w, h] : null;
    // Canvas pixels to framebuffer pixels (y up), a pixel wider each way for rounding.
    const fx = (x) => ((x * sx + ox + 1) / 2) * w, fy = (y) => ((y * sy + oy + 1) / 2) * h;
    const ax = fx(x0), bx = fx(x1), ay = fy(y0), by = fy(y1);
    return this.clip([Math.floor(Math.min(ax, bx)) - 1, Math.floor(Math.min(ay, by)) - 1, Math.ceil(Math.max(ax, bx)) + 1, Math.ceil(Math.max(ay, by)) + 1]);
  }

  /** [r] within the framebuffer, or null when it is empty there. */
  clip(r) {
    const x0 = Math.max(0, r[0]), y0 = Math.max(0, r[1]);
    const x1 = Math.min(this.targetWidth, r[2]), y1 = Math.min(this.targetHeight, r[3]);
    return x0 < x1 && y0 < y1 ? [x0, y0, x1, y1] : null;
  }

  /** Adds [r] to the pixels [target] holds. */
  touch(target, r) {
    const u = target.used;
    target.used = u ? [Math.min(u[0], r[0]), Math.min(u[1], r[1]), Math.max(u[2], r[2]), Math.max(u[3], r[3])] : r.slice();
  }

  /** Copies the pixels [r] of the bound framebuffer into the destination texture blend modes read. */
  copyDestination(r) {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.destination);
    gl.copyTexSubImage2D(gl.TEXTURE_2D, 0, r[0], r[1], r[0], r[1], r[2] - r[0], r[3] - r[1]);
    gl.activeTexture(gl.TEXTURE0);
  }

  /** Blend functions for the pairs that need no destination read: normal over, Cubism's add and multiply. */
  blendFunction(mode) {
    const gl = this.gl;
    gl.enable(gl.BLEND);
    if (mode === 1) gl.blendFuncSeparate(gl.ONE, gl.ONE, gl.ZERO, gl.ONE);
    else if (mode === 2) gl.blendFuncSeparate(gl.DST_COLOR, gl.ONE_MINUS_SRC_ALPHA, gl.ZERO, gl.ONE);
    else gl.blendFuncSeparate(gl.ONE, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  }

  /** Draws the masks' texture alpha within [r], then returns to [framebuffer] to sample it. */
  drawMaskCoverage(masks, framebuffer, r) {
    const gl = this.gl;
    if (!this.maskSurface) this.maskSurface = this.colorSurface();
    if (!this.maskSurface) throw new Error("WebGL mask coverage target is unavailable");
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.maskSurface.framebuffer);
    this.scissor(r);
    gl.clear(gl.COLOR_BUFFER_BIT);
    this.blendFunction(0);
    this.use("mask");
    for (const mask of masks) {
      if (this.meshes[mask]?.culling) gl.enable(gl.CULL_FACE); else gl.disable(gl.CULL_FACE);
      this.drawMesh(mask);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.maskSurface.texture);
    gl.activeTexture(gl.TEXTURE0);
  }

  /** Draws mesh [m] onto [target], the bound framebuffer. */
  drawCommand(m, target) {
    const gl = this.gl;
    const rt = this.rt;
    const mesh = this.meshes[m];
    const opacity = rt.p2l_mesh_opacity(this.rig, m);
    if (!(opacity > 0) || !mesh || !this.textures[mesh.texture] || mesh.vertices === 0) return;
    const r = this.meshRect(m);
    if (!r) return;
    if (mesh.masks.length > 0) this.drawMaskCoverage(mesh.masks, target.framebuffer, r);
    this.scissor(r);
    let loc;
    if (mesh.fixed) {
      loc = this.use("mesh");
      this.blendFunction(mesh.blend);
    } else {
      this.copyDestination(r);
      loc = this.use("meshComposite");
      gl.disable(gl.BLEND);
      gl.uniform1i(loc.colorBlend, mesh.blend);
      gl.uniform1i(loc.alphaBlend, mesh.alphaBlend);
    }
    if (mesh.culling) gl.enable(gl.CULL_FACE); else gl.disable(gl.CULL_FACE);
    rt.p2l_mesh_colors(this.rig, m, this.colors, this.colors + 12);
    const colors = new Float32Array(rt.memory.buffer, this.colors, 6);
    gl.uniform3f(loc.multiply, colors[0], colors[1], colors[2]);
    gl.uniform3f(loc.screen, colors[3], colors[4], colors[5]);
    gl.uniform1f(loc.opacity, Math.min(opacity, 1));
    gl.uniform1i(loc.maskMode, mesh.masks.length === 0 ? 0 : mesh.invertMask ? 2 : 1);
    this.drawMesh(m);
    this.touch(target, r);
  }

  /** Composites [layer], an isolated group's drawing, onto [parent], the bound framebuffer. */
  compositeGroup(layer, parent) {
    const gl = this.gl;
    const rt = this.rt;
    const r = layer.used;
    const group = this.groups[layer.part];
    if (!r || !group) return;
    const c = this.colors;
    if (!rt.p2l_part_composite(this.rig, layer.part, c, c + 4, c + 16)) return;
    const values = new Float32Array(rt.memory.buffer, c, 7);
    const opacity = Math.min(values[0], 1);
    if (!(opacity > 0)) return;
    if (group.masks.length > 0) this.drawMaskCoverage(group.masks, parent.framebuffer, r);
    gl.disable(gl.CULL_FACE);
    this.scissor(r);
    let loc;
    if (group.fixed) {
      loc = this.use("group");
      this.blendFunction(group.blend);
    } else {
      this.copyDestination(r);
      loc = this.use("groupComposite");
      gl.disable(gl.BLEND);
      gl.uniform1i(loc.colorBlend, group.blend);
      gl.uniform1i(loc.alphaBlend, group.alphaBlend);
    }
    gl.uniform1f(loc.opacity, opacity);
    gl.uniform1i(loc.maskMode, group.masks.length === 0 ? 0 : group.invertMask ? 2 : 1);
    gl.uniform3f(loc.multiply, values[1], values[2], values[3]);
    gl.uniform3f(loc.screen, values[4], values[5], values[6]);
    gl.bindTexture(gl.TEXTURE_2D, layer.texture);
    gl.disableVertexAttribArray(1);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quadBuffer);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    this.touch(parent, r);
  }

  drawMesh(m) {
    const gl = this.gl;
    const mesh = this.meshes[m];
    const texture = mesh && this.textures[mesh.texture];
    if (!texture || mesh.vertices === 0) return;
    const pointer = this.rt.p2l_mesh_vertices(this.rig, m);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.positionBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(this.rt.memory.buffer, pointer, mesh.vertices * 2), gl.STREAM_DRAW);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.enableVertexAttribArray(1);
    gl.bindBuffer(gl.ARRAY_BUFFER, mesh.uvBuffer);
    gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, mesh.indexBuffer);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.drawElements(gl.TRIANGLES, mesh.indices.length, this.indexType, 0);
  }
}


const emma = new URLSearchParams(location.search).get('model') === 'emma';
const modelName = emma ? 'Emma' : 'E-chan';
const startFace = emma ? '' : 'smug';
const blushId = emma ? 'ParamCheek' : 'ParamBlush';
const WEB_UI = emma ? {"sliders":{"groups":{"Angles":["ParamAngleX","ParamAngleY","ParamAngleZ","ParamBodyAngleZ","ParamBodyAngleX","ParamBodyAngleY"],"Pose":["ParamGesture","ParamDizzy","ParamSpin","ParamPout","ParamRestLip","ParamCheek"],"Dragon":["ParamEarFlap","ParamWingFlap","ParamTailDrive","ParamTailTip"]},"hide":["ParamOutfit"]},"toggles":[{"id":"cover","label":"Laugh","parameter":"ParamGesture","off_value":0,"on_value":1,"exclusive_group":"hands"},{"id":"heart","label":"Relief","parameter":"ParamGesture","off_value":0,"on_value":-1,"exclusive_group":"hands"},{"id":"wings","label":"Spread wings","parameter":"ParamWingFlap","off_value":0,"on_value":1},{"id":"ears","label":"Perk ears","parameter":"ParamEarFlap","off_value":0,"on_value":1}]} : {"title":"Live2D From Image","sliders":{"groups":{"Angles":["ParamAngleX","ParamAngleY","ParamAngleZ","ParamBodyAngleZ","ParamBodyAngleX","ParamBodyAngleY"],"Pose":["ParamEyeExpr","ParamTongue","ParamBlush","ParamArmPose","ParamPaws"],"Ears":["ParamEarTilt","ParamEarDroop"]},"hide":["ParamOutfit"]},"prop_expression_ids":["exp_moe_sleeve","exp_tongue_toggle","exp_droop_ears","outfit_kareshirt","outfit_pop","exp_paws"],"toggles":[{"id":"moe_sleeve","label":"Hands up","parameter":"ParamArmPose","on_value":1,"off_value":0},{"id":"shirt_paws","label":"Sleeve paws","parameter":"ParamPaws","on_value":1,"off_value":0,"requires":"moe_sleeve"},{"id":"tongue_out","label":"Tongue out","parameter":"ParamTongue","on_value":1,"off_value":0},{"id":"droop_ears","label":"Droop ears","parameter":"ParamEarDroop","on_value":1,"off_value":0}]};
const actions = [{"id":"modifier:m29:6d6f74696f6e","name":"Idle","duration":12,"loop":true},{"id":"modifier:m30:6d6f74696f6e","name":"Blink","duration":1.2,"loop":false},{"id":"modifier:m31:6d6f74696f6e","name":"Nod","duration":1.58,"loop":false},{"id":"modifier:m32:6d6f74696f6e","name":"Shake","duration":1.67,"loop":false},{"id":"modifier:m33:6d6f74696f6e","name":"Talk","duration":6.0399995,"loop":false}];
const emmaFaces = {
  "emma_Wink": {
    "EyeLOpen": 0,
    "EyeLSmile": 1,
    "EyeROpen": 1,
    "EyeRSmile": 0,
    "BrowLY": 0.22,
    "MouthForm": 0.75
  },
  "emma_Joy": {
    "EyeLSmile": 1,
    "EyeRSmile": 1,
    "EyeLOpen": 0,
    "EyeROpen": 0,
    "MouthForm": 0,
    "BrowLY": 0.12,
    "BrowRY": 0.12,
    "EarFlap": 0.22
  },
  "emma_Confused": {
    "Dizzy": 1,
    "Pout": 0,
    "RestLip": 1,
    "EyeLOpen": 1.9,
    "EyeROpen": 1.9,
    "EyeLSmile": 0,
    "EyeRSmile": 0,
    "EyeBallX": 0,
    "EyeBallY": 0,
    "BrowLY": 0.16,
    "BrowRY": 0.13,
    "BrowLAngle": 0.83,
    "BrowRAngle": 0.83,
    "Cheek": 0.95
  },
  "emma_Huffy": {
    "Dizzy": 0,
    "Pout": 1,
    "RestLip": -1,
    "EyeLOpen": 0.74,
    "EyeROpen": 0.74,
    "EyeLSmile": 0,
    "EyeRSmile": 0,
    "BrowLY": -0.68,
    "BrowRY": -0.86,
    "BrowLAngle": -1,
    "BrowRAngle": -1,
    "Cheek": 0.95,
    "CheekPuff": 0.67
  }
};
document.querySelector('[data-character=' + (emma ? 'emma' : 'echan') + ']').setAttribute('aria-current', 'page');
document.body.classList.toggle('emma', emma);
document.title = modelName + ' · Live2D From Image';
document.querySelector('.studio').setAttribute('aria-label', modelName + ' preview');
document.querySelector('#stage').setAttribute('aria-label', modelName + '. Move the pointer or drag to turn her head.');
document.querySelector('#loading').textContent = 'Loading ' + modelName + '…';
if (emma) document.querySelector('.hint').textContent = 'Emma in Lily · Move your pointer to guide her gaze.';
const canvas=document.querySelector("#stage");
try {
 const player=await P2LPlayer.create(canvas,"./player.wasm",emma ? './emma-lily.p2lrt?v=123' : './echan-demo.p2lrt?v=21');
  if (emma) actions.forEach((action,i) => { action.id = player.clips[i] });
  const select = document.getElementById("clip");
  for (const id of player.clips) select.add(new Option(id, id));
  select.onchange = () => player.play(select.value || null);

  const hideInExpr = new Set(WEB_UI.prop_expression_ids || []);
  const expression = document.getElementById("expression");
  for (const id of player.expressions) {
    if (!hideInExpr.has(id)) expression.add(new Option(id, id));
  }
  expression.onchange = () => {if(mode!=='camera')player.expression(expression.value || null)};

  const togglesEl = document.getElementById("toggles");
  const buttons = [];
  const activeState = new Map();
  const enforceRequires = () => {
    let changed = true;
    while (changed) {
      changed = false;
      for (const t of WEB_UI.toggles || []) {
        if (t.requires && activeState.get(t.id) && !activeState.get(t.requires)) {
          activeState.set(t.id, false);
          changed = true;
        }
      }
    }
  };
  const applyParams = () => {

    enforceRequires();
    const paramVals = new Map([['ParamOutfit',emma?0:1]]);
    for (const t of WEB_UI.toggles || []) {
      if (!paramVals.has(t.parameter)) paramVals.set(t.parameter, t.off_value);
    }
    for (const t of WEB_UI.toggles || []) {
      if (activeState.get(t.id)) paramVals.set(t.parameter, t.on_value);
    }
    for (const [pid, val] of paramVals.entries()) {
      player.setParameter(pid, val);
    }
    return paramVals;
  };
  const held = new Map();
  const sliderOf = new Map();
  // A toggle click is the later write: release held sliders on the parameters it changed.
  const release = (pid, value) => {
    held.delete(pid);
    const el = sliderOf.get(pid);
    if (el) {
      el[0].value = String(value);
      el[1].textContent = value.toFixed(2);
    }
  };
  const syncButtons = () => {
    enforceRequires();
    for (const [b, spec] of buttons) {

      b.setAttribute("aria-pressed", activeState.get(spec.id) ? "true" : "false");
    }
  };
  for (const t of WEB_UI.toggles || []) {
    activeState.set(t.id, false);
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "toggle-btn";
    btn.textContent = t.label;
    btn.setAttribute("aria-pressed", "false");
    btn.onclick = () => {
      const before = new Map(activeState);
      const next = !activeState.get(t.id);
      if (next) {
        const visited = new Set([t.id]);
        let reqId = t.requires;
        while (reqId && !visited.has(reqId)) {
          visited.add(reqId);
          activeState.set(reqId, true);
          const reqSpec = (WEB_UI.toggles || []).find((x) => x.id === reqId);
          if (reqSpec && reqSpec.exclusive_group) {
            for (const other of WEB_UI.toggles || []) {
              if (other.id !== reqSpec.id && other.exclusive_group === reqSpec.exclusive_group) {
                activeState.set(other.id, false);
              }
            }
          }
          reqId = reqSpec ? reqSpec.requires : null;
        }
      }
      if (next && t.exclusive_group) {
        for (const other of WEB_UI.toggles || []) {
          if (other.id !== t.id && other.exclusive_group === t.exclusive_group) {
            activeState.set(other.id, false);
          }
        }
      }
      activeState.set(t.id, next);
      syncButtons();
      const vals = applyParams();
      for (const other of WEB_UI.toggles || []) {
        if (before.get(other.id) !== activeState.get(other.id)) release(other.parameter, vals.get(other.parameter));
      }
    };
    buttons.push([btn, t]);
    togglesEl.appendChild(btn);
  }
  let autoMotion = true;
  if (WEB_UI.sliders) {
    const cfg = WEB_UI.sliders === true ? {} : WEB_UI.sliders;
    const hide = new Set(cfg.hide || []);
    const custom = cfg.groups || {};
    const customOf = new Map();
    for (const [label, ids] of Object.entries(custom)) for (const id of ids) customOf.set(id, label);
    const PREFIXES = ["Angle", "Eye", "Brow", "Mouth", "Body", "Hair"];
    const groupOf = (id) => customOf.get(id) ?? PREFIXES.find((p) => id.replace(/^Param/, "").startsWith(p)) ?? "Other";
    const ranges = player.parameterRanges().filter((r) => !hide.has(r.id));
    const groupsEl = document.getElementById("params-groups");
    const sliderEls = [];
    for (const name of new Set([...Object.keys(custom), ...PREFIXES, "Other"])) {
      const inGroup = ranges.filter((r) => groupOf(r.id) === name);
      if (inGroup.length === 0) continue;
      const fieldset = document.createElement("fieldset");
      const legend = document.createElement("legend");
      legend.textContent = name;
      fieldset.appendChild(legend);
      for (const r of inGroup) {
        const row = document.createElement("label");
        row.className = "slider";
        const name = document.createElement("span");
        name.textContent = r.id;
        const input = document.createElement("input");
        input.type = "range";
        input.min = String(r.min);
        input.max = String(r.max);
        input.step = "any";
        input.value = String(r.default);
        input.dataset.param = r.id;
        const out = document.createElement("output");
        out.textContent = r.default.toFixed(2);
        input.oninput = () => {
          const v = Number(input.value);
          held.set(r.id, v);
          out.textContent = v.toFixed(2);
        };
        row.appendChild(name);
        row.appendChild(input);
        row.appendChild(out);
        fieldset.appendChild(row);
        sliderEls.push([input, out, r]);
        sliderOf.set(r.id, [input, out]);
      }
      groupsEl.appendChild(fieldset);
    }
    const panel = document.getElementById("params");
    const panelBtn = document.getElementById("params-btn");
    const jsonEl = document.getElementById("params-json");
    panelBtn.hidden = false;
    panelBtn.onclick = () => {
      panel.hidden = !panel.hidden;
      panelBtn.setAttribute("aria-pressed", panel.hidden ? "false" : "true");
    };
    document.getElementById("params-reset").onclick = () => {
      for (const [, , r] of sliderEls) if (held.has(r.id)) player.setParameter(r.id, r.default);
      held.clear();
      for (const [input, out, r] of sliderEls) {
        input.value = String(r.default);
        out.textContent = r.default.toFixed(2);
      }
    };
    document.getElementById("auto-motion").onchange = (e) => {
      autoMotion = e.target.checked;
      player.behaviors(mode==='camera'?0:autoMotion ? 5 : 0);
    };
    document.getElementById("physics-reset").onclick = () => player.resetSimulation();

  }
  
  const $ = id=>document.getElementById(id);
  const VOWELS = ['a', 'i', 'u', 'e', 'o'];
      const VOWEL_PARAM = {
        a: 'ParamA',
        i: 'ParamI',
        u: 'ParamU',
        e: 'ParamE',
        o: 'ParamO',
      };
      // how far each vowel opens the jaw (lip sync level) in the talk demo
      const VOWEL_OPEN = emma ? {a:.9605,i:.2465,u:.4845,e:.5525,o:.7905,n:0} : { a: 0.95, i: 0.45, u: 0.5, e: 0.6, o: 0.75, n: 0.0 };
      // "za-ko za-ko, o-ji-sa-n" (ざこざこ、おじさん) as (vowel, seconds)
      const BABBLE = [
        ['a', 0.16],
        ['o', 0.18],
        ['a', 0.16],
        ['o', 0.22],
        ['n', 0.16],
        ['o', 0.17],
        ['i', 0.15],
        ['a', 0.2],
        ['n', 0.45],
        ['e', 0.16],
        ['e', 0.2],
        ['u', 0.18],
        ['n', 0.5],
      ];
      // body share of head turn on top of the runtime's own look behaviour (which already adds
      // BodyAngleX = 0.12 x AngleX, nothing on Z), so X totals 0.4 like the VTS mapping
      // (FaceAngle +-30 -> Angle +-25 and BodyAngle +-10)
      const BODY_SHARE = { X: 0.28, Y: 0.3, Z: 0.33 };
      const BODY_LAG = 0.18; // seconds

      // ---- microphone vowel lip sync (LPC formants, after Gemini's Keshin2D-inspired version) ----
      const BASE_FORMANTS = {
        a: [780, 1250],
        i: [290, 2300],
        u: [330, 1350],
        e: [480, 1900],
        o: [480, 850],
      };
      function lpc(x, P) {
        const n = x.length,
          R = new Float64Array(P + 1);
        for (let k = 0; k <= P; k++) {
          let s = 0;
          for (let i = k; i < n; i++) s += x[i] * x[i - k];
          R[k] = s;
        }
        if (R[0] < 1e-9) return null;
        R[0] *= 1.0001;
        const a = new Float64Array(P + 1),
          t = new Float64Array(P + 1);
        a[0] = 1;
        let E = R[0];
        for (let i = 1; i <= P; i++) {
          let acc = R[i];
          for (let j = 1; j < i; j++) acc += a[j] * R[i - j];
          const k = -acc / E;
          t.set(a);
          for (let j = 1; j < i; j++) a[j] = t[j] + k * t[i - j];
          a[i] = k;
          E *= 1 - k * k;
          if (E <= 0) return null;
        }
        return a;
      }
      function findFormants(a, fs) {
        const P = a.length - 1,
          pk = [];
        let p2 = 0,
          p1 = 0;
        for (let f = 150; f <= 3600; f += 25) {
          const w = (2 * Math.PI * f) / fs;
          let re = 1,
            im = 0;
          for (let k = 1; k <= P; k++) {
            re += a[k] * Math.cos(k * w);
            im -= a[k] * Math.sin(k * w);
          }
          const p = 1 / (re * re + im * im);
          if (p1 > p2 && p1 >= p && f > 200) pk.push([f - 25, p1]);
          p2 = p1;
          p1 = p;
        }
        return pk;
      }
      const ids = player.parameters;
        const idx = (id) => ids.indexOf(id);
        const iAng = {
          X: idx('ParamAngleX'),
          Y: idx('ParamAngleY'),
          Z: idx('ParamAngleZ'),
        };
        const body = { X: 0, Y: 0, Z: 0 };
        const vowelW = { a: 0, i: 0, u: 0, e: 0, o: 0 };
        let open = 0;

        function babble(dt) {
          talk.t += dt;
          const total = BABBLE.reduce((s, [, d]) => s + d, 0);
          let t = talk.t % total,
            i = 0;
          while (t > BABBLE[i][1]) {
            t -= BABBLE[i][1];
            i++;
          }
          const [v, d] = BABBLE[i];
          const env = Math.sin(Math.PI * Math.min(1, t / d));
          return {
            open: VOWEL_OPEN[v] * (0.35 + 0.65 * env),
            vowel: v === 'n' ? '' : v,
          };
        }

        
  let talk=null, mic=null, vowel='', sweep=0;
  const pressed=(id,v)=>$(id).setAttribute('aria-pressed',String(!!v));
  const micButton=$('mic'),micStatus=$('mic-status'),stopAudio=$('stop-mic')
  const meter=$('mic-level')
  function micState(state,text){
    const pending=state==='pending',active=state==='active'
    micButton.textContent=pending?'Cancel mic':active?'Stop mic':'Start mic'
    pressed('mic',active||pending)
    micStatus.dataset.state=state
    micStatus.textContent=text
    stopAudio.hidden=!(pending||active)
    stopAudio.textContent=pending?'Cancel mic':'Stop mic'
    meter.hidden=!active
    if(!active)meter.value=0
  }
  function stopMic(reason=''){
    const old=mic
    mic=null
    old?.stream?.getTracks().forEach(t=>t.stop())
    old?.context?.close().catch(()=>{})
    micState(reason?'error':'off',reason||'Optional · on-device lip sync')
  }
  // A media stream source feeds only the analyser. No monitor, recording or upload.
  function voiceReader(context,stream){
    const source=context.createMediaStreamSource(stream)
    const meterNode=context.createAnalyser()
    const rate=context.sampleRate
    meterNode.fftSize=rate>64000?4096:rate>32000?2048:1024
    source.connect(meterNode)
    const raw=new Float32Array(meterNode.fftSize)
    const stride=Math.max(1,Math.round(rate/11025)),fs=rate/stride
    const x=new Float64Array(Math.floor(raw.length/stride))
    const windowing=x.map((_,i)=>.54-.46*Math.cos(2*Math.PI*i/(x.length-1)))
    let previous=-1,last=null
    return ()=>{
      if(context.state!=='running'||stream.getAudioTracks()[0].muted){
        meter.value=0
        return null
      }
      if(context.currentTime-previous<.018)return last
      previous=context.currentTime
      last=null
      meterNode.getFloatTimeDomainData(raw)
      let energy=0,crossings=0
      for(let i=0;i<raw.length;i++){
        energy+=raw[i]*raw[i]
        if(i&&(raw[i]>=0)!==(raw[i-1]>=0))crossings++
      }
      const rms=Math.sqrt(energy/raw.length)
      meter.value=sat(rms*7)
      if(rms<.009||crossings*rate/(2*raw.length)>3200)return null
      let prev=0
      for(let i=0;i<x.length;i++){
        let s=0
        for(let j=0;j<stride;j++)s+=raw[i*stride+j]
        s/=stride
        x[i]=(s-.97*prev)*windowing[i]
        prev=s
      }
      const a=lpc(x,Math.round(fs/1000)+3)
      if(!a)return null
      const peaks=findFormants(a,fs)
      const first=peaks.find(([f])=>f>=220&&f<=1150)
      if(!first)return null
      const second=peaks.filter(([f])=>f>=Math.max(650,first[0]+250)&&f<=3000)
        .sort((a,b)=>b[1]-a[1])[0]
      if(!second)return null
      const weights={}
      let sum=0,jaw=0
      for(const v of VOWELS){
        const [f1,f2]=BASE_FORMANTS[v]
        const d=Math.log(first[0]/f1)**2+Math.log(second[0]/f2)**2
        const w=Math.exp(-d/(2*.205**2))
        sum+=w;jaw+=w*VOWEL_OPEN[v];weights[v]=w
      }
      if(sum<.07)return null
      for(const v of VOWELS)weights[v]/=sum
      const strength=ramp(rms,.009,.036)
      last={weights,open:jaw/sum*strength,confidence:strength*sat(sum*2)}
      return last
    }
  }
  micButton.onclick=async()=>{
    if(mic){stopMic();return}
    if(document.hidden)return
    if(!navigator.mediaDevices?.getUserMedia||!window.AudioContext){
      stopMic('Mic unavailable in this browser.');return
    }
    const session={}
    mic=session
    micState('pending','Waiting for microphone access…')
    const fail=message=>{if(mic===session)stopMic(message)}
    try{
      const context=session.context=new AudioContext()
      const ready=context.resume().catch(()=>fail('Could not start audio.'))
      const stream=await navigator.mediaDevices.getUserMedia({
        audio:{echoCancellation:true,noiseSuppression:true,channelCount:1},video:false
      })
      if(mic!==session){stream.getTracks().forEach(t=>t.stop());return}
      session.stream=stream
      const track=stream.getAudioTracks()[0]
      track.onended=()=>fail('Microphone disconnected.')
      await ready
      if(mic!==session)return
      if(track.readyState!=='live'||context.state!=='running'){
        fail('Microphone unavailable.');return
      }
      session.read=voiceReader(context,stream)
      demo(false);$('mouth').value=0;held.delete('ParamMouthOpenY')
      micState('active','Live · on device')
    }catch(e){
      fail(e.name==='NotAllowedError'?'Mic access blocked.':'Microphone unavailable.')
    }
  }
  stopAudio.onclick=()=>stopMic()
  new IntersectionObserver(([entry])=>{
    stopAudio.classList.toggle('inline-visible',entry.intersectionRatio>.95)
  },{threshold:.95}).observe(micButton)
  const demo=v=>{talk=v?{t:0}:null;pressed('talk',v);};


  $('mouth').oninput=()=>{stopMic();demo(false);held.delete('ParamMouthOpenY')};
  for(const v of VOWELS){
    const b=document.createElement('button');
    b.textContent=v.toUpperCase();b.className='vowel';
    const down=()=>{vowel=v;b.setAttribute('aria-pressed','true')};
    const up=()=>{if(vowel===v)vowel='';b.setAttribute('aria-pressed','false')};
    b.onpointerdown=e=>{b.setPointerCapture(e.pointerId);down()};
    b.onkeydown=e=>{if([' ','Enter'].includes(e.key))down()};
    b.onkeyup=b.onlostpointercapture=b.onpointercancel=b.onblur=up;
    $('vowels').append(b);
  }
  $('bg').onchange=()=>{
    canvas.parentNode.style.background=$('bg').value;
    canvas.parentNode.classList.toggle('plain',!!$('bg').value);
  };
  const fit=()=>{
    const w=canvas.clientWidth,h=canvas.clientHeight;
    if(w*h===0)return;
    const [spanX,spanY,cx,cy]=(emma ? {full:[1840,2670,1006,1280],face:[590,860,1006,503],bust:[1020,1440,1006,759]} : {tail:[1570,2000,752,956],full:[1560,2770,765,1360],face:[720,940,715,450],bust:[1250,1390,712,650]})[$('frame').value];
    const s=Math.min(w/(spanX+({face:270,bust:260,tail:130,full:100}[$('frame').value])),h/spanY);
    Object.assign(player.view,{zoom:s/Math.min(w/player.width,h/player.height),x:(player.width/2-cx)*s,y:(player.height/2-cy)*s});
  };
  new ResizeObserver(fit).observe(canvas);
  $('frame').onchange=fit;fit();
  const resetPose=()=>{for(const axis of 'XYZ')player.setParameter('ParamAngle'+axis,0)};
  function scan(v){
    sweep=v?performance.now():0;pressed('sweep',v);
    if(v){select.value='';player.play(null)}
    else resetPose();
  }
  $('sweep').onclick=()=>scan(!sweep);
  select.onchange=()=>{scan(false);player.play(select.value||null)};
  // Read the evaluated pose after physics and expressions. Never feed the
  // readout back into held, which only contains the user's manual inputs.
  const paramPanel=$('params');
  const liveRows=[];
  for(const [i,id] of player.parameters.entries()){
    const pair=sliderOf.get(id);
    if(!pair)continue;
    const [input,out]=pair;
    out.setAttribute('aria-live','off');
    input.previousElementSibling.title=id;
    liveRows.push({i,id,input,out});
  }
  const syncParameters=()=>{
    if(paramPanel.hidden)return;
    const values=player.parameterValues();
    for(const {i,id,input,out} of liveRows){
      const v=values[i];
      if(!Number.isFinite(v))continue;
      if(input.valueAsNumber!==v&&!input.matches(':active'))input.valueAsNumber=v;
      const text=Math.abs(v)<.005?'0.00':v.toFixed(2);
      if(out.textContent!==text)out.textContent=text;
      input.parentElement.classList.toggle('held',held.has(id));
    }
  };
  $('params-btn').addEventListener('click',syncParameters);
  syncButtons();
  const tint=$('blush');
  const defaultTint=emma?.12:.76;
  tint.oninput=()=>{release(blushId,Number(tint.value))};

  expression.value=startFace;player.expression(startFace||null);
  // AngleY is negative below the horizon. The lagged torso limits how far
// the knees follow a quick glance. Both must be down to sustain a bend.
function kneeFromPose(pitch,bodyPitch) {
 const down=Math.min(-pitch,-bodyPitch/.30);
 const f=Math.min(1,Math.max(0,(down-4)/15));
 return .86*f*f*(3-2*f);
}

  let breathTime=0;
  const foot=player.meshIds.indexOf(emma?'ArtMeshFootwearL3':'ArtMeshFootwear2');
  const centre=()=>{const a=player.meshVertices(foot);let x=0,y=0;for(let j=0;j<a.length;j+=2){x+=a[j];y+=a[j+1]}return [x*2/a.length,y*2/a.length]};
  const origin=centre();

  // Unpack MediaPipe's column-major rotation. In selfie view a nod and
  // a turn toward the image's right map to negative model Y and X.
  function readRotation(detection,f,w,h,dx,dy){
    const m=detection.facialTransformationMatrixes?.[0]?.data
    const deg=180/Math.PI
    const pose={}
    if(m?.length===16&&[m[0],m[1],m[2],m[6],m[10]].every(Number.isFinite)&&
       Math.hypot(m[6],m[10])>.25){
      pose.matrix={pitch:Math.atan2(-m[6],m[10])*deg,
        yaw:Math.atan2(m[2],Math.hypot(m[0],m[1]))*deg}
    }
    // Use the forehead and nose base (not the moving jaw) if the
    // detector returns landmarks alone. Unroll before projecting.
    const span=Math.hypot(dx,dy)
    const vertical=((f[2].y-f[10].y)*h*dx-(f[2].x-f[10].x)*w*dy)/span
    const depth=(f[10].z-f[2].z)*w
    const across=(f[33].z-f[263].z)*w
    if(vertical>span*.2&&Number.isFinite(depth)&&Number.isFinite(across)){
      pose.depth={pitch:Math.atan2(depth,vertical)*deg,yaw:Math.atan2(across,span)*deg}
    }
    return pose
  }
  function turnFromCamera(now,base){
    // Subtract only like-for-like signals. The depth estimate has a
    // different neutral offset from the fitted rotation matrix.
    for(const key of ['matrix','depth']){
      const a=now.rotation[key],b=base.rotation[key]
      if(a&&b)return {
        X:limit(dead(a.yaw-b.yaw,1.4)*1.08,30),
        Y:limit(dead(a.pitch-b.pitch,1.5)*1.15,24)
      }
    }
    return {X:limit(dead(now.yaw-base.yaw,.025)*93,30),
      Y:limit(dead(now.pitch-base.pitch,.01)*270,24)}
  }
  // Normalize distances by eye width in pixels, using the head's own axes.
  // The unmirrored camera's image-left eye maps to E-chan's screen-right eye (L).
  const sat = x => Math.min(1,Math.max(0,x))
  const ramp = (v,lo,hi) => sat((v-lo)/(hi-lo))
  const zone = (v,z) => Math.abs(v)<=z ? 0 : v-Math.sign(v)*z
  function readFace(f,blend,w,h){
    const d=(a,b)=>Math.hypot((f[a].x-f[b].x)*w,(f[a].y-f[b].y)*h)
    const span=Math.max(1,d(33,263))
    const ux=(f[263].x-f[33].x)*w/span,uy=(f[263].y-f[33].y)*h/span
    const score=Object.fromEntries((blend?.categories||[]).map(c=>[c.categoryName,c.score]))
    function eye(a,b,top,bottom,pupil,inner,outer){
      const width=Math.max(d(a,b),.18*span)
      const x=(i,j)=>((f[i].x-f[j].x)*w*ux+(f[i].y-f[j].y)*h*uy)/width
      const y=(i,j)=>((f[i].y-f[j].y)*h*ux-(f[i].x-f[j].x)*w*uy)/width
      const brow=i=>(y(a,i)+y(b,i))/2
      return {gap:y(bottom,top),x:f[pupil]?(x(pupil,a)+x(pupil,b))/2:0,
        y:f[pupil]?(y(pupil,top)+y(pupil,bottom))/2:0,
        height:(brow(inner)+brow(outer))/2,slope:brow(inner)-brow(outer)}
    }
    return {L:eye(33,133,159,145,468,107,70),R:eye(362,263,386,374,473,336,300),
      gap:d(13,14)/span,width:d(61,291)/span,score}
  }
  // A blink during startup or Center is not a usable iris reference.
  // Keep pose and mouth calibration independent of the eyes.
  function openEyes(face){
    const {L,R,score}=face
    if(Math.min(L.gap,R.gap)<.12 ||
       Math.max(score.eyeBlinkLeft||0,score.eyeBlinkRight||0)>.5)return null
    return face
  }
  function calibratedFace(face,base){
    base.eyes??=openEyes(face)
    const eyes=base.eyes||face
    return solveFace(face,{...base.face,L:eyes.L,R:eyes.R,score:{...base.face.score,
      ...Object.fromEntries(Object.entries(eyes.score).filter(([name])=>name.startsWith('eye')))}})
  }
  function solveFace(a,b){
    const clamp=v=>Math.max(-1,Math.min(1,v))
    const delta=(k,max=.5)=>(a.score[k]||0)-Math.min(max,b.score[k]||0)
    const mean=(k,max)=>.5*(delta(k+'Left',max)+delta(k+'Right',max))
    // The subject's right cheek is on the model's left in the mirrored view.
    const corner=side=>ramp(delta('mouthSmile'+side,.32),.045,.78)
    const cornerL=corner('Right'),cornerR=corner('Left')
    const smile=(cornerL+cornerR)*.5
    function lid(side,other){
      const ratio=a[side].gap/Math.max(.125,b[side].gap)
      // Reject false closures on the open side of a wink.
      const blink=ramp(delta('eyeBlink'+other,.23),.08,.62)*(1-ramp(ratio,.68,.94))
      const closed=Math.max(blink,1-ramp(ratio,.35,.92))
      return closed>.9?0:1-closed+Math.min(.21,Math.max(0,ratio-1.1)*.57)
    }
    const L=lid('L','Right'),R=lid('R','Left')
    const gaze=(k,mute,gain)=>{
      const l=L>.52?L:0,r=R>.52?R:0
      if(!l&&!r)return 0
      const shift=((b.L[k]-a.L[k])*l+(b.R[k]-a.R[k])*r)/(l+r)
      const iris=clamp(zone(shift,mute)*gain)
      // Fuse independent iris and lid-relative estimates, excluding the closed eye.
      const look=side=>{
        const score=dir=>delta('eyeLook'+dir+side,1)
        if(k==='y')return score('Up')-score('Down')
        return (score('Out')-score('In'))*(side==='Right'?1:-1)
      }
      const direction=(look('Right')*l+look('Left')*r)/(l+r)
      const mix=ramp(Math.abs(direction),.04,.22)*.35
      return iris*(1-mix)+clamp(direction*1.9)*mix
    }
    const brow=s=>clamp(zone(a[s].height-b[s].height,.025)*2.1)
    const tilt=s=>clamp(zone(a[s].slope-b[s].slope,.033)*2.3)
    const gap=Math.max(0,a.gap-Math.min(.024,b.gap))
    const jaw=delta('jawOpen',.09)
    const round=Math.max(ramp(delta('mouthPucker',.22),.16,.75),
      ramp(delta('mouthFunnel',.18),.14,.64),ramp(b.width-a.width,.042,.108))
    const wide=Math.max(ramp(a.width-b.width,.022,.113),ramp(mean('mouthStretch'),.055,.37),smile*.86)
    const aperture=Math.max(ramp(gap,.009,.173),ramp(jaw,.06,.6))
    const speak=ramp(gap,.005,.031)
    const big=ramp(aperture,.34,.74),spread=ramp(aperture,.22,.58)
    const weights={a:(1-round)*(1-wide),i:(1-round)*wide*(1-spread),
      u:round*(1-big),e:(1-round)*wide*spread,o:round*big}
    const open=speak*Math.min(1,aperture*(1-.16*round)+.16*round)
    return {L,R,x:gaze('x',.015,7.6),y:gaze('y',.015,16),bL:brow('L'),bR:brow('R'),
      aL:tilt('L'),aR:tilt('R'),smile,cornerL,cornerR,open,weights}
  }

  const cameraLooks={"smug":{"EyeLOpen":0.8,"EyeROpen":0.8,"EyeExpr":0,"BrowLAngle":-0.35,"BrowRAngle":-0.35,"EarTilt":0.25,"Cheek":0.25,"MouthForm":1},"smile":{"MouthForm":1,"EyeLOpen":1.13,"EyeROpen":1.13,"BrowLY":0.3,"BrowRY":0.3,"BrowLAngle":0.2,"BrowRAngle":0.2,"Cheek":0.5,"EarTilt":0.35},"shy":{"Cheek":1,"MouthForm":0.4,"EyeBallY":-0.4,"BrowLAngle":0.5,"BrowRAngle":0.5,"EarTilt":-0.7},"angry":{"EyeTilt":1,"BrowLY":-0.7,"BrowRY":-0.7,"BrowLAngle":-0.9,"BrowRAngle":-0.9,"EarTilt":-0.55,"MouthForm":-0.55,"MouthShrug":0.22},"surprised":{"BrowLY":0.9,"BrowRY":0.9,"EarTilt":1,"MouthRestO":1},"teasing":{"EyeExpr":1,"EarTilt":0.45,"Cheek":0.3,"MouthForm":1,"BrowLY":0.52,"BrowLAngle":0.71,"BrowRY":0.34,"BrowRAngle":0.71},"sleepy":{"EyeLOpen":0.64,"EyeROpen":0.64,"BrowLY":-0.45,"BrowRY":-0.45,"EarTilt":-0.55,"MouthPuckerWiden":-0.25},"flustered":{"EyeExpr":2,"EarTilt":-0.95,"BrowLY":0.16,"BrowLAngle":0.94,"BrowRY":0.16,"BrowRAngle":0.94,"MouthRestO":1,"MouthForm":0},"sad":{"EyeTilt":-1,"BrowLY":-0.45,"BrowRY":-0.45,"BrowLAngle":0.85,"BrowRAngle":0.85,"EarTilt":-0.85,"MouthForm":-0.35,"MouthPuckerWiden":-0.25}}

  if (emma) Object.assign(cameraLooks, emmaFaces, {
    sad: { BrowLY:-.5, BrowRY:-.5, BrowLAngle:.9, BrowRAngle:.9, BrowLForm:.4, BrowRForm:.4, MouthForm:-.5 },
    angry: { BrowLY:-.8, BrowRY:-.8, BrowLAngle:-.8, BrowRAngle:-.8, MouthForm:-1 }
  })
  const restFace={L:1,R:1,x:0,y:0,bL:0,bR:0,aL:0,aR:0,smile:0,cornerL:0,cornerR:0,open:0,weights:{}}
  let aimFace=restFace
  const currentFace={...restFace}
  const faceParams=new Set(['EyeLOpen','EyeROpen','EyeBallX','EyeBallY','BrowLY','BrowRY',
    'BrowLAngle','BrowRAngle','MouthCornerL','MouthCornerR','MouthForm','Cheek',
    ...Object.values(cameraLooks).flatMap(values=>Object.keys(values))])
  function endFace(){
    aimFace=restFace
    Object.assign(currentFace,restFace)
    for(const key of faceParams)player.setParameter('Param'+key,/^Eye[LR]Open$/.test(key)?1:0)
    player.expression(expression.value||null)
  }
  function driveFace(dt){
    const q=currentFace
    for(const k of Object.keys(restFace)){
      if(k==='weights')continue
      const eye=(k==='L'||k==='R')
      const moving=ramp(Math.abs(aimFace[k]-q[k]),.05,.38)
      const tau=eye ? (aimFace[k]<q[k] ? .013 : .039) : .085-.056*moving
      q[k]+=(aimFace[k]-q[k])*(1-Math.exp(-dt/tau))
    }
    // Preserve each preset's neutral shape while layering the tracked deltas.
    const v={...cameraLooks[expression.value]}
    for(const side of ['L','R']){
      const eye='Eye'+side+'Open',brow='Brow'+side
      v[eye]=(v[eye]??1)*(q[side]<.065?0:q[side])
      v[brow+'Y']=limit((v[brow+'Y']||0)+q['b'+side]*.78,1)
      v[brow+'Angle']=limit((v[brow+'Angle']||0)+q['a'+side]*.65,1)
      v['MouthCorner'+side]=.55*q['corner'+side]
    }
    v.EyeBallX=q.x;v.EyeBallY=limit(q.y+(v.EyeBallY||0),1)
    v.MouthForm=(v.MouthForm||0)+(1-(v.MouthForm||0))*q.smile
    v.Cheek=sat((v.Cheek||0)+q.smile*.32)
    if(emma){
      Object.assign(v,emmaFaces[expression.value]||{})
      if(expression.value==='angry'&&q.open<.05)v.MouthForm=-1
      v.Cheek=Math.max(v.Cheek||0,Number(tint.value))
    }
    for(const key of faceParams)player.setParameter('Param'+key,v[key]??0)
  }

  const tracking=$('tracking'),cam=$('camera'),center=$('center')
  const video=document.createElement('video')
  video.muted=true;video.playsInline=true
  let mode='',token=0,tracker=null,stream=null,baseline=null,latest=null
  let lastFrame=-1,lastDetection=-Infinity,lastGood=-Infinity,phase=0
  let videoCallback=null,frameReady=false,lastVideoSignal=-Infinity
  function watchFrames(version){
    if(!video.requestVideoFrameCallback)return
    videoCallback=video.requestVideoFrameCallback(()=>{
      if(token!==version)return
      lastVideoSignal=performance.now()
      frameReady=true
      watchFrames(version)
    })
  }
  let targetPose={X:0,Y:0,Z:0,lean:0},pose={X:0,Y:0,Z:0,lean:0}
  const hint=document.querySelector('.hint'),pointerHint=hint.textContent
  function status(state,text){
    hint.textContent=state==='test'?'Watch the head tilt and shoulders follow.':mode==='camera'?text:pointerHint
    if(tracking.dataset.state===state&&tracking.textContent===text)return
    tracking.dataset.state=state;tracking.textContent=text
    center.disabled=state!=='active'
  }
  const limit=(v,max)=>Math.max(-max,Math.min(max,v))
  const dead=(v,t)=>Math.sign(v)*Math.max(0,Math.abs(v)-t)
  function stopFollow(){
    if(!mode)return
    if(mode==='camera'){stopMic();endFace()}
    mode='';token++;$('stop-camera').hidden=true;select.options[0].text='Follow pointer'
    if(videoCallback!==null)video.cancelVideoFrameCallback?.(videoCallback)
    videoCallback=null;frameReady=false;lastVideoSignal=-Infinity
    stream?.getTracks().forEach(t=>t.stop());stream=null
    video.pause();video.srcObject=null
    tracker?.close();tracker=null
    latest=baseline=null;lastGood=-Infinity;lastFrame=-1;lastDetection=-1
    targetPose={X:0,Y:0,Z:0,lean:0};pose={...targetPose}
    pressed('camera',false);pressed('lean-test',false)
    cam.textContent='Start camera';status('off','Head, eyes and mouth · on-device tracking')
    resetPose();player.lookAt(0,0)
  }
  function beginFollow(next){
    stopFollow()
    select.value='';player.play(null);scan(false)
    activeClip=null;$('replay').disabled=true;mode=next;phase=0;player.lookAt(0,0);$('params-reset').click()
    select.options[0].text=next==='test'?'Side lean':'Camera tracking'
    $('stop-camera').hidden=next!=='camera'
    return ++token
  }
  $('lean-test').onclick=()=>{
    if(mode==='test'){stopFollow();return}
    beginFollow('test');pressed('lean-test',true)
    status('test','Leaning side to side. Tap Lean to stop.')
  }
  async function makeTracker(){
    const {FaceLandmarker}=await import('./vision.js')
    const response=await fetch('https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task',{credentials:'omit',referrerPolicy:'no-referrer',integrity:'sha256-ZBhOIpsmMQe8K4BMZiXbE0H/K7cxh0sLzC/mVE4Lyf8='})
    if(!response.ok)throw Error('Could not load face model')
    return FaceLandmarker.createFromOptions({
      wasmLoaderPath:new URL('./loader.js',location.href).href,
      wasmBinaryPath:new URL('./vision.wasm',location.href).href
    },{baseOptions:{modelAssetBuffer:new Uint8Array(await response.arrayBuffer()),delegate:'CPU'},runningMode:'VIDEO',numFaces:1,outputFaceBlendshapes:true,outputFacialTransformationMatrixes:true})
  }
  function failCamera(e){
    stopFollow()
    status('error',e.name==='NotAllowedError'?'Camera access blocked. Check browser permissions.':e.name==='NotFoundError'?'No camera found.':'Camera unavailable. Try Lean instead.')
    console.warn('Camera tracking',e.name,e.message.slice(0,140))
  }
  cam.onclick=async()=>{
    if(mode==='camera'){stopFollow();return}
    const version=beginFollow('camera')
    player.expression(null);demo(false);$('mouth').value=0
    pressed('camera',true);cam.textContent='Stop camera';status('loading','Starting on-device tracking…')
    try{
      const media=await navigator.mediaDevices.getUserMedia({video:{facingMode:'user',width:{ideal:640},height:{ideal:480}},audio:false})
      if(token!==version){media.getTracks().forEach(t=>t.stop());return}
      stream=media
      media.getVideoTracks()[0].onended=()=>{if(token===version)stopFollow()}
      video.srcObject=media
      await video.play()
      if(token!==version)return
      const t=await makeTracker()
      if(token!==version){t.close();return}
      tracker=t;watchFrames(version);status('waiting','Look at the camera to center.')
    }catch(e){if(version===token)failCamera(e)}
  }
  $('stop-camera').onclick=stopFollow
  new IntersectionObserver(([entry])=>{
    $('stop-camera').classList.toggle('inline-visible',entry.intersectionRatio>.95)
  },{threshold:.95}).observe(cam)
  center.onclick=()=>{if(latest){baseline={...latest,eyes:openEyes(latest.face)};aimFace=restFace;targetPose={X:0,Y:0,Z:0,lean:0}}}
  function stopMedia(){
    if(mode==='camera')stopFollow()
    else stopMic()
  }
  addEventListener('pagehide',stopMedia)
  document.addEventListener('visibilitychange',()=>{if(document.hidden)stopMedia()})
  function cameraStep(now){
    if(!tracker)return
    // Consume at most one new frame per draw. Some mobile browsers stall
    // frame callbacks for an offscreen video, so retain a clock fallback.
    const elapsed=now-lastDetection
    const fallback=now-lastVideoSignal>67&&video.currentTime!==lastFrame
    if(video.readyState>=2&&elapsed>=28&&(frameReady||fallback)){
      frameReady=false;lastFrame=video.currentTime;lastDetection=now
      const detection=tracker.detectForVideo(video,now)
      const f=detection.faceLandmarks[0]
      if(f){
        const a=f[33],b=f[263],n=f[1],w=video.videoWidth,h=video.videoHeight
        const dx=(b.x-a.x)*w,dy=(b.y-a.y)*h,l2=dx*dx+dy*dy
        if(l2>400){
          const cx=(b.x+a.x)*.5,cy=(b.y+a.y)*.5
          const nx=(n.x-cx)*w,ny=(n.y-cy)*h
          latest={x:cx,roll:-Math.atan2(dy,dx)*180/Math.PI,rotation:readRotation(detection,f,w,h,dx,dy),yaw:-(nx*dx+ny*dy)/l2,pitch:(nx*dy-ny*dx)/l2}
          latest.face=readFace(f,detection.faceBlendshapes?.[0],w,h)
          baseline??={...latest}
          aimFace=calibratedFace(latest.face,baseline)
          const roll=dead(latest.roll-baseline.roll,1.1)
          const shift=dead(baseline.x-latest.x,.016)
          targetPose={
            ...turnFromCamera(latest,baseline),
            Z:limit(roll*.61,16),
            lean:limit(roll*.41+shift*39,10)
          }
          lastGood=now;status('active','Tracking eyes, mouth and pose. Center with a relaxed face.')
        }
      }
    }
    if(now-lastGood>380){
      targetPose={X:0,Y:0,Z:0,lean:0}
      aimFace=restFace;latest=null;status('waiting','Looking for a face…')
    }
  }
  function stepFollow(dt){
    if(!mode)return
    if(mode==='camera'){
      try{cameraStep(performance.now())}catch(e){failCamera(e);return}
    }else{
      phase+=dt
      const a=Math.sin(phase*1.28)
      targetPose={X:3*a,Y:-3*a*a,Z:14*a,lean:10*a}
    }
    for(const key of ['X','Y','Z','lean']){
      const motion=ramp(Math.abs(targetPose[key]-pose[key]),.6,7)
      const factor=1-Math.exp(-dt/(.095-.064*motion))
      pose[key]+=(targetPose[key]-pose[key])*factor
      if(key!=='lean')player.setParameter('ParamAngle'+key,pose[key])
    }
  }

  const p=player, vowelMesh=p.meshIds.indexOf(emma?'ArtMeshMouthOpen':'ArtMeshObjects5')
  const shapes=[[.99,1.04,.3,0],[1.15,.72,1.2,0],[.78,.58,0,.97],[1.11,.84,1.1,0],[.88,.91,0,.9]]
  // Apply once to the freshly evaluated vertices, in the head's local axes.
  function shapeSpeech(manual,fade){
    if(vowelMesh<0)return
    const pts=p.meshVertices(vowelMesh)
    if(pts.length!==(emma?88:74))return
    let sx=1,sy=1,curve=0,round=0,slant=0
    if(emma){
      for(let i=0;i<VOWELS.length;i++){
        const w=manual?Number(vowel===VOWELS[i]):vowelW[VOWELS[i]]*fade
        const [x,y,lift,radius]=shapes[i]
        sx+=(x-1)*w;sy+=(y-1)*w;curve+=lift*w;round+=radius*w
      }
    }else{
      // The visible E-chan speech mesh has native U/O controls only.
      sx+=fade*(.14*vowelW.i+.09*vowelW.e)
      sy-=fade*(.18*vowelW.i+.08*vowelW.e)
      slant=fade*.08*(currentFace.cornerR-currentFace.cornerL)
    }
    // Vertices on the two lip edges include both the head and torso roll.
    // Keep the original unrotated reference for the neutral vowel buttons.
    const [l,r]=emma?[42,18]:[32,10]
    const roll=manual&&!mode&&!held.has('ParamAngleZ')&&!held.has('ParamBodyAngleZ')
      ?0:Math.atan2(pts[r+1]-pts[l+1],pts[r]-pts[l])
    const c=Math.cos(roll),s=Math.sin(roll)
    let left=Infinity,right=-Infinity,top=Infinity,bottom=-Infinity
    for(let j=0;j<pts.length;j+=2){
      const x=pts[j]*c+pts[j+1]*s,y=pts[j+1]*c-pts[j]*s
      left=Math.min(left,x);right=Math.max(right,x)
      top=Math.min(top,y);bottom=Math.max(bottom,y)
    }
    if(!(right>left&&bottom>top))return
    const cx=(left+right)/2,cy=(top+bottom)/2
    for(let j=0;j<pts.length;j+=2){
      const dx=pts[j]*c+pts[j+1]*s-cx,dy=pts[j+1]*c-pts[j]*s-cy
      const u=dx*2/(right-left),v=dy*2/(bottom-top)
      const k=j<52?1+round*(1/Math.max(.5,Math.hypot(u,v))-1):1
      const x=cx+dx*sx*k,y=cy+dy*sy*k+curve*(.36-u*u)+dx*slant
      pts[j]=x*c-y*s;pts[j+1]=x*s+y*c
    }
  }

  const origUpdate=player.update.bind(player);
  player.update=dt=>{
    applyParams();
    if(held.has(blushId))tint.value=held.get(blushId);
    player.setParameter(blushId,Number(tint.value));
    stepFollow(dt);
    let level=Number($('mouth').value),weights={};
    // Continue metering while the user temporarily overrides the mouth.
    let voice=null
    try{voice=mic?.read?.()}catch{stopMic('Microphone unavailable.')}
    const trackingMouth=!vowel&&!talk&&level===0&&(mode==='camera'||!!mic?.read)
    if(vowel){level=VOWEL_OPEN[vowel];weights[vowel]=1}
    else if(talk){const r=babble(dt);level=r.open;if(r.vowel)weights[r.vowel]=1}
    else if(trackingMouth){
      const face=mode==='camera'&&latest?aimFace:null
      level=face?.open??0;weights=face?.weights??{}
      if(voice){
        if(face){
          // Keep real lip closures and silent expressions. Speech refines
          // the vowel more strongly than the jaw to preserve articulation.
          const mix=.76*voice.confidence
          level+=.32*voice.confidence*ramp(level,.015,.12)*(voice.open-level)
          weights=Object.fromEntries(VOWELS.map(v=>[v,(weights[v]||0)*(1-mix)+voice.weights[v]*mix]))
        }else{
          level=voice.open;weights=voice.weights
        }
      }
    }
    const k=1-Math.exp(-dt/.043);
    open+=(level-open)*k;
    const tongue=activeState.get('tongue_out')||held.get('ParamTongue')>=.5;
    // Below this point the first open-lip triangles can invert. Keep the
    // smoother running through the transition but draw the closed pose.
    const jaw=(trackingMouth||level===0)&&open<.07?0:open
    player.setParameter('ParamMouthOpenY',tongue?0:jaw);
    player.setParameter('ParamMouthPressLipOpen',tongue?-1:0);

    const vals=player.parameterValues(),ko=1-Math.exp(-dt/BODY_LAG);
    for(const axis of 'XYZ'){
      const target=$('body-follow').checked?(mode&&axis==='Z'&&!held.has('ParamAngleZ')?pose.lean:vals[iAng[axis]]*BODY_SHARE[axis]):0;
      body[axis]+=(target-body[axis])*ko;
      player.setParameter('ParamBodyAngle'+axis,body[axis]);
    }
    if(sweep){
      const t=(performance.now()-sweep)*Math.PI/4100;
      for(const [p,v] of Object.entries({AngleX:30*Math.sin(t),AngleY:20*Math.sin(.5*t),AngleZ:13*Math.sin(t*1.5),EyeBallX:.45*Math.sin(t),EyeBallY:.22*Math.sin(.5*t)}))player.setParameter('Param'+p,v);
    } else if(!held.has('ParamEyeBallX')&&!held.has('ParamEyeBallY')){
      player.setParameter('ParamEyeBallX',0);player.setParameter('ParamEyeBallY',0);
    }

    // The runtime BREATH flag also drives head roll and body angle.
    // Supply just the breathing parameter and keep blink and pointer tracking.
    if(autoMotion)breathTime+=dt;
    player.setParameter('ParamBreath',autoMotion?.5-.5*Math.cos(2*Math.PI*breathTime/4.8):0);
    const pitch=held.get('ParamAngleY')??vals[iAng.Y];
    const torso=held.get('ParamBodyAngleY')??body.Y;
    player.setParameter('ParamKnee',$('body-follow').checked?kneeFromPose(pitch,torso):0);
    if(mode==='camera')driveFace(dt);
    if(emma){
      player.setParameter('ParamSpin',(breathTime/1.2)%1);
      player.setParameter('ParamTailDrive',.45*Math.sin(1.85*breathTime));
      if(!activeState.get('wings')) player.setParameter('ParamWingFlap',.25*Math.sin(2.08*breathTime));
      if(!activeState.get('ears')) player.setParameter('ParamEarFlap',.16*Math.sin(2.08*breathTime));
    }
    for(const [id,v] of held)player.setParameter(id,v);
    // The fitted lip fades with vowel weight. Release the vowel as the
    // shared opening closes, even if a mic or held key is still active.
    const voiced=tongue?0:Math.min(1,Math.max(0,held.get('ParamMouthOpenY')??jaw)/.05);
    for(const v of VOWELS){
      vowelW[v]+=((weights[v]||0)-vowelW[v])*k;
      const id=VOWEL_PARAM[v];
      const amount=(held.get(id)??vowelW[v])*voiced
      player.setParameter(id,amount)
      if(v==='u'||v==='o'){
        const shape='ParamRound'+v.toUpperCase()
        player.setParameter(shape,held.get(shape)??amount)
      }
    }
    if(tongue)player.setParameter('ParamMouthPressLipOpen',-1);
    player.behaviors(mode==='camera'?0:autoMotion ? ((held.has('ParamEyeLOpen')||held.has('ParamEyeROpen')||select.value&&!sweep?0:1) | (mode||sweep||select.value||[...held.keys()].some(k=>/^Param(Angle|EyeBall)/.test(k))?0:4)) : 0);
    origUpdate(dt);
    const manualVowel=emma&&vowel
    if(manualVowel||(trackingMouth&&!tongue&&jaw>0&&!held.has('ParamMouthOpenY')&&
        !VOWELS.some(v=>held.has(VOWEL_PARAM[v])))){
      shapeSpeech(manualVowel,ramp(open,.065,.16))
    }
    if($('frame').value==='full'){
      fit();
      const a=centre(),s=player.view.zoom*Math.min(canvas.clientWidth/player.width,canvas.clientHeight/player.height);
      player.view.x-=(a[0]-origin[0])*s;
      player.view.y-=(a[1]-origin[1])*s;
    }
    syncParameters();
  };
  if(!emma) buttons.find(([,t])=>t.id==='shirt_paws')[0].click();
if (player.advancedFeatures) {
    document.getElementById("advanced-label").hidden = false;
    document.getElementById("advanced").onchange = (e) => player.setAdvanced(e.target.checked ? player.advancedFeatures : 0);
  }
  canvas.onpointermove = (e) => {
    const r = canvas.getBoundingClientRect();
    player.lookAt(((e.clientX - r.left) / r.width) * 2 - 1, 1 - ((e.clientY - r.top) / r.height) * 2);
  };
  canvas.onpointerleave = () => player.lookAt(0, 0);
  globalThis.p2lPlayer=player;
const motionNames=['Idle','Blink','Nod','Shake head','Talk']
for(const [i,o] of Array.from(select.options).slice(1).entries()){
 const action=actions.find(a=>a.id===o.value)
 o.textContent=action?.name==='Shake'?'Shake head':(action?.name||motionNames[i])
}
select.add(new Option('Head sweep','sweep'))
let activeClip=null,elapsed=0
function chooseMotion(id){
 stopFollow()
 scan(false)
 select.value=id
 activeClip=actions.find(m=>m.id===id)
 elapsed=0
 player.play(activeClip?.id||null)
 if(id==='sweep'){scan(true);select.value=id}
 $('replay').disabled=!activeClip
 if(id){demo(false);player.lookAt(0,0);$('params-reset').click()}
}
select.onchange=()=>chooseMotion(select.value)
$('replay').onclick=()=>chooseMotion(select.value)
chooseMotion('')
const originalTick=player.update
player.update=dt=>{
 originalTick(dt)
 if(activeClip&&!activeClip.loop&&(elapsed+=dt)>=activeClip.duration)chooseMotion('')
}
const exprs=emma?['','emma_Joy','emma_Wink','emma_Confused','emma_Huffy','shy','surprised','sleepy','sad','angry']:['smug','smile','shy','angry','surprised','teasing','sleepy','flustered','sad','']
const names=emma?['Neutral','Smile','Wink','Dizzy','Pout','Shy','Surprised','Sleepy','Sad','Angry']:['Smug','Smile','Shy','Angry','Surprised','Teasing','Sleepy','Flustered','Sad','Neutral']
const setFace=name=>{
 expression.value=name
 expression.onchange()
 for(const b of $('expressions').children)b.setAttribute('aria-pressed',String(b.dataset.id===name))
}
for(const [i,id] of exprs.entries()){
 const b=document.createElement('button')
 b.dataset.id=id
 const icon=document.createElement('span')
 icon.style.backgroundPosition=(100*i/9)+'% center'
 b.append(icon,names[i])
 b.onclick=()=>setFace(id)
 $('expressions').append(b)
}
setFace(startFace)
const setShot=val=>{
 canvas.classList.toggle('full',val==='full')
 $('frame').value=val;fit()
 for(const b of document.querySelectorAll('[data-shot]'))b.setAttribute('aria-pressed',String(b.dataset.shot===val))
}
for(const b of document.querySelectorAll('[data-shot]'))b.onclick=()=>setShot(b.dataset.shot)
const switchPanel=show=>{
 paramPanel.hidden=!show
 $('controls').hidden=show
 pressed('params-btn',show);pressed('controls-btn',!show)
 syncParameters()
}
$('params-btn').onclick=()=>switchPanel(true)
$('controls-btn').onclick=()=>switchPanel(false)
for(const {input,id} of liveRows){
 input.ondblclick=()=>{held.delete(id);player.setParameter(id,player.parameterRanges().find(x=>x.id===id).default)}
 input.onkeydown=e=>{if(e.key==='Escape')input.ondblclick()}
}
const resetAll=()=>{
 $('params-reset').click();$('physics-reset').click()
 chooseMotion('');setFace(startFace);setShot('bust')
 $('bg').value='';$('bg').onchange()
 $('mouth').value=0;$('mouth').oninput()
 tint.value=defaultTint;tint.oninput()
 $('body-follow').checked=true
 for(const [b,t] of buttons)activeState.set(t.id,['shirt_paws','moe_sleeve'].includes(t.id))
 syncButtons();applyParams();resetPose();player.lookAt(0,0)
 autoMotion=$('auto-motion').checked=!matchMedia('(prefers-reduced-motion: reduce)').matches
}
$('reset').onclick=resetAll
const focusStage=()=>{
 const full=document.body.classList.toggle('focus')
 const title=full?'Show controls':'Hide controls'
 $('focus').title=title;$('focus').setAttribute('aria-label',title)
}
$('focus').onclick=focusStage
window.addEventListener('keydown',e=>{if(e.key==='Escape'&&document.body.classList.contains('focus'))focusStage()})
canvas.addEventListener('pointerdown',e=>{
 if(select.value)chooseMotion('')
 if(!autoMotion){autoMotion=true;$('auto-motion').checked=true}
 canvas.setPointerCapture(e.pointerId);canvas.onpointermove(e)
})
canvas.addEventListener('pointerup',e=>{if(e.pointerType!=='mouse')player.lookAt(0,0)})
const look=canvas.onpointermove
canvas.onpointermove=e=>{if(!mode&&!select.value)look(e)}
$('talk').onclick=()=>{stopMic();if(!mode)chooseMotion('');demo(!talk)}
resetAll()
$('loading').hidden=true
if(matchMedia('(pointer:coarse)').matches)document.querySelector('.hint').textContent='Drag on the stage to guide her gaze.'
  // for verify_web.mjs --slider
  document.documentElement.dataset.p2lReady = "1";
} catch (e) {
  console.error(e); document.getElementById('loading').textContent='Unable to load '+modelName+'. Enable WebGL and reload.'; document.getElementById('loading').hidden=false; document.getElementById('error').textContent = String(e) + (location.protocol === "file:" ? "" : "");
  document.documentElement.dataset.p2lReady = "error";
}
