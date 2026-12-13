// Pure tracker math. Also embedded directly in the generated module.
const trackedId =
  /^Param(Angle[XYZ]|BodyAngle[XYZ]|Eye[LR]Open|EyeBall[XY]|Brow[LR](Y|Angle)|Mouth(OpenY|Form|Corner[LR])|Cheek|[AIUEO]|Round[UO])$/;

export function cameraDriver(ranges, reserved) {
  const free = ranges.filter((r) => !reserved.has(r.id));
  const axes = free.filter((r) => trackedId.test(r.id));
  const defaults = new Map(axes.map((r) => [r.id, r.default]));
  const knee = free.find((r) => r.id === 'ParamKnee');
  if (knee && defaults.has('ParamAngleY') && defaults.has('ParamBodyAngleY')) {
    axes.push(knee);
    defaults.set(knee.id, knee.default);
  }
  const values = new Map(defaults);
  function step(target, dt, body, held) {
    for (const r of axes) {
      const name = r.id.slice(5);
      const torso = name.startsWith('Body');
      const before = values.get(r.id);
      let to = target[name] ?? r.default;
      if (torso && !body) to = r.default;
      const eye = /^Eye[LR]Open$/.test(name);
      const tau = torso ? 0.18 : eye ? (to < before ? 0.013 : 0.039) : 0.055;
      let next = before + (to - before) * (1 - Math.exp(-dt / tau));
      if (name === 'Knee' && target.AngleY !== undefined) {
        const head = held.get('ParamAngleY') ?? values.get('ParamAngleY');
        const pitch =
          held.get('ParamBodyAngleY') ?? values.get('ParamBodyAngleY');
        next = body ? kneeBend(head, pitch) : r.default;
      }
      values.set(r.id, Math.max(r.min, Math.min(r.max, next)));
    }
    return values;
  }
  return { defaults, step };
}
const limit = (x, bound) => Math.max(-bound, Math.min(x, bound));

// Unpack MediaPipe's column-major rotation. In selfie view a nod and
// a turn toward the image's right map to negative model Y and X.
function readRotation(detection, f, w, h, dx, dy) {
  const m = detection.facialTransformationMatrixes?.[0]?.data;
  const deg = 180 / Math.PI;
  const pose = {};
  if (
    m?.length === 16 &&
    [m[0], m[1], m[2], m[6], m[10]].every(Number.isFinite) &&
    Math.hypot(m[6], m[10]) > 0.25
  ) {
    pose.matrix = {
      pitch: Math.atan2(-m[6], m[10]) * deg,
      yaw: Math.atan2(m[2], Math.hypot(m[0], m[1])) * deg,
    };
  }
  // Use the forehead and nose base (not the moving jaw) if the
  // detector returns landmarks alone. Unroll before projecting.
  const span = Math.hypot(dx, dy);
  const vertical =
    ((f[2].y - f[10].y) * h * dx - (f[2].x - f[10].x) * w * dy) / span;
  const depth = (f[10].z - f[2].z) * w;
  const across = (f[33].z - f[263].z) * w;
  if (
    vertical > span * 0.2 &&
    Number.isFinite(depth) &&
    Number.isFinite(across)
  ) {
    pose.depth = {
      pitch: Math.atan2(depth, vertical) * deg,
      yaw: Math.atan2(across, span) * deg,
    };
  }
  return pose;
}
function turnFromCamera(now, base, gain) {
  // Subtract only like-for-like signals. The depth estimate has a
  // different neutral offset from the fitted rotation matrix.
  for (const key of ['matrix', 'depth']) {
    const a = now.rotation[key],
      b = base.rotation[key];
    if (a && b)
      return {
        X: limit(zone(a.yaw - b.yaw, 1.4) * 1.08 * gain, 30),
        Y: limit(zone(a.pitch - b.pitch, 1.5) * 1.15 * gain, 24),
      };
  }
  return { X: 0, Y: 0 };
}
// Normalize distances by eye width in pixels, using the head's own axes.
// The unmirrored camera's image-left eye maps to the avatar's screen-right eye (L).
const sat = (x) => Math.min(1, Math.max(0, x));
const ramp = (v, lo, hi) => sat((v - lo) / (hi - lo));
const zone = (v, z) => (Math.abs(v) <= z ? 0 : v - Math.sign(v) * z);
function readFace(f, blend, w, h) {
  const d = (a, b) => Math.hypot((f[a].x - f[b].x) * w, (f[a].y - f[b].y) * h);
  const span = Math.max(1, d(33, 263));
  const ux = ((f[263].x - f[33].x) * w) / span,
    uy = ((f[263].y - f[33].y) * h) / span;
  const score = Object.fromEntries(
    (blend?.categories || []).map((c) => [c.categoryName, c.score])
  );
  function eye(a, b, top, bottom, pupil, inner, outer) {
    const width = Math.max(d(a, b), 0.18 * span);
    const x = (i, j) =>
      ((f[i].x - f[j].x) * w * ux + (f[i].y - f[j].y) * h * uy) / width;
    const y = (i, j) =>
      ((f[i].y - f[j].y) * h * ux - (f[i].x - f[j].x) * w * uy) / width;
    const brow = (i) => (y(a, i) + y(b, i)) / 2;
    return {
      gap: y(bottom, top),
      x: f[pupil] ? (x(pupil, a) + x(pupil, b)) / 2 : 0,
      y: f[pupil] ? (y(pupil, top) + y(pupil, bottom)) / 2 : 0,
      height: (brow(inner) + brow(outer)) / 2,
      slope: brow(inner) - brow(outer),
    };
  }
  return {
    L: eye(33, 133, 159, 145, 468, 107, 70),
    R: eye(362, 263, 386, 374, 473, 336, 300),
    gap: d(13, 14) / span,
    width: d(61, 291) / span,
    score,
  };
}
// A blink during startup or Center is not a usable iris reference.
// Keep pose and mouth calibration independent of the eyes.
function openEyes(face) {
  const { L, R, score } = face;
  if (
    Math.min(L.gap, R.gap) < 0.12 ||
    Math.max(score.eyeBlinkLeft || 0, score.eyeBlinkRight || 0) > 0.5
  )
    return null;
  return face;
}
function calibratedFace(face, base) {
  base.eyes ??= openEyes(face);
  const eyes = base.eyes || face;
  return solveFace(face, {
    ...base.face,
    L: eyes.L,
    R: eyes.R,
    score: {
      ...base.face.score,
      eyeBlinkLeft: eyes.score.eyeBlinkLeft,
      eyeBlinkRight: eyes.score.eyeBlinkRight,
    },
  });
}
function solveFace(a, b) {
  const clamp = (v) => Math.max(-1, Math.min(1, v));
  const delta = (k, max = 0.5) =>
    (a.score[k] || 0) - Math.min(max, b.score[k] || 0);
  const mean = (k, max) =>
    0.5 * (delta(k + 'Left', max) + delta(k + 'Right', max));
  const smile = ramp(mean('mouthSmile', 0.32), 0.045, 0.78);
  function lid(side, other) {
    const ratio = a[side].gap / Math.max(0.125, b[side].gap);
    // Reject false closures on the open side of a wink.
    const blink =
      ramp(delta('eyeBlink' + other, 0.23), 0.08, 0.62) *
      (1 - ramp(ratio, 0.68, 0.94));
    const closed = Math.max(blink, 1 - ramp(ratio, 0.35, 0.92));
    return closed > 0.9
      ? 0
      : 1 - closed + Math.min(0.21, Math.max(0, ratio - 1.1) * 0.57);
  }
  const L = lid('L', 'Right'),
    R = lid('R', 'Left');
  const gaze = (k, mute, gain) => {
    const l = L > 0.52 ? L : 0,
      r = R > 0.52 ? R : 0;
    if (!l && !r) return 0;
    const shift = ((b.L[k] - a.L[k]) * l + (b.R[k] - a.R[k]) * r) / (l + r);
    return clamp(zone(shift, mute) * gain);
  };
  const brow = (s) => clamp(zone(a[s].height - b[s].height, 0.025) * 2.1);
  const tilt = (s) => clamp(zone(a[s].slope - b[s].slope, 0.033) * 2.3);
  const gap = Math.max(0, a.gap - Math.min(0.024, b.gap));
  const jaw = delta('jawOpen', 0.09);
  const round = Math.max(
    ramp(delta('mouthPucker', 0.22), 0.16, 0.75),
    ramp(delta('mouthFunnel', 0.18), 0.14, 0.64),
    ramp(b.width - a.width, 0.042, 0.108)
  );
  const wide = Math.max(
    ramp(a.width - b.width, 0.022, 0.113),
    ramp(mean('mouthStretch'), 0.055, 0.37),
    smile * 0.86
  );
  const aperture = Math.max(ramp(gap, 0.009, 0.173), ramp(jaw, 0.06, 0.6));
  const speak = ramp(gap, 0.005, 0.031);
  const big = ramp(aperture, 0.34, 0.74),
    spread = ramp(aperture, 0.22, 0.58);
  const weights = {
    a: (1 - round) * (1 - wide),
    i: (1 - round) * wide * (1 - spread),
    u: round * (1 - big),
    e: (1 - round) * wide * spread,
    o: round * big,
  };
  const open =
    speak * Math.min(1, aperture * (1 - 0.16 * round) + 0.16 * round);
  return {
    L,
    R,
    x: gaze('x', 0.015, 7.6),
    y: gaze('y', 0.015, 16),
    bL: brow('L'),
    bR: brow('R'),
    aL: tilt('L'),
    aR: tilt('R'),
    smile,
    open,
    weights,
  };
}

export function cameraSample(detection, w, h) {
  const f = detection.faceLandmarks[0];
  if (!f || f.length < 468) return null;
  const dx = (f[263].x - f[33].x) * w,
    dy = (f[263].y - f[33].y) * h;
  if (Math.hypot(dx, dy) < 20) return null;
  const face = readFace(f, detection.faceBlendshapes?.[0], w, h);
  return {
    face,
    eyes: openEyes(face),
    rotation: readRotation(detection, f, w, h, dx, dy),
    roll: (-Math.atan2(dy, dx) * 180) / Math.PI,
    x: (f[263].x + f[33].x) / 2,
  };
}

export function kneeBend(head, body) {
  const down = Math.min(-head, -body / 0.3);
  const t = ramp(down, 4, 19);
  return 0.86 * t * t * (3 - 2 * t);
}

export function cameraTargets(sample, reference, gain) {
  const { X, Y } = turnFromCamera(sample, reference, gain);
  const roll = zone(sample.roll - reference.roll, 1.1) * gain;
  const shift = zone(reference.x - sample.x, 0.016) * gain;
  const q = calibratedFace(sample.face, reference);
  const voiced = sat(q.open / 0.05);
  const v = q.weights;
  return {
    AngleX: X,
    AngleY: Y,
    AngleZ: limit(roll * 0.61, 16),
    BodyAngleX: X * 0.28,
    BodyAngleY: Y * 0.3,
    BodyAngleZ: limit(roll * 0.41 + shift * 39, 10),
    EyeLOpen: q.L,
    EyeROpen: q.R,
    EyeBallX: limit(q.x * gain, 1),
    EyeBallY: limit(q.y * gain, 1),
    BrowLY: q.bL * 0.78,
    BrowRY: q.bR * 0.78,
    BrowLAngle: q.aL * 0.65,
    BrowRAngle: q.aR * 0.65,
    MouthOpenY: q.open,
    MouthForm: q.smile,
    MouthCornerL: q.smile * 0.55,
    MouthCornerR: q.smile * 0.55,
    Cheek: q.smile * 0.32,
    A: v.a * voiced,
    I: v.i * voiced,
    U: v.u * voiced,
    E: v.e * voiced,
    O: v.o * voiced,
    RoundU: v.u * voiced,
    RoundO: v.o * voiced,
  };
}
