import {
  cameraSample,
  cameraTargets,
  kneeBend,
  cameraDriver,
} from '../tracking.mjs';

test('adapts to a partial rig, clamps, respects toggles and restores defaults', () => {
  const driver = cameraDriver(
    ['AngleX', 'EyeLOpen', 'MouthForm', 'Knee', 'Other'].map((name) => ({
      id: 'Param' + name,
      min: -5,
      max: 5,
      default: 0,
    })),
    new Set(['ParamMouthForm'])
  );
  const v = driver.step(
    { AngleX: 15, EyeLOpen: 1, MouthForm: 1 },
    1,
    true,
    new Map()
  );
  expect([...v.keys()]).toEqual(['ParamAngleX', 'ParamEyeLOpen']);
  expect(v.get('ParamAngleX')).toBeCloseTo(5);
  driver.step({ EyeLOpen: 0 }, 0.08, true, new Map());
  expect(v.get('ParamEyeLOpen')).toBeLessThan(0.01);
  expect(driver.step({}, 2, true, new Map()).get('ParamAngleX')).toBeCloseTo(0);
});

test('follows lagged body pitch and lets held values override the knee input', () => {
  const driver = cameraDriver(
    ['AngleY', 'BodyAngleY', 'Knee'].map((name) => ({
      id: 'Param' + name,
      min: -30,
      max: 30,
      default: 0,
    })),
    new Set()
  );
  const down = { AngleY: -22, BodyAngleY: -6.6 };
  const v = driver.step(down, 0.02, true, new Map());
  expect(v.get('ParamKnee')).toBe(0);
  expect(driver.step(down, 2, true, new Map()).get('ParamKnee')).toBe(0.86);
  expect(
    driver
      .step(
        down,
        2,
        true,
        new Map([
          ['ParamAngleY', 4],
          ['ParamBodyAngleY', 2],
        ])
      )
      .get('ParamKnee')
  ).toBe(0);
  expect(driver.step(down, 2, false, new Map()).get('ParamKnee')).toBe(0);
});

test('eases back to the rig knee default when tracking loses the face', () => {
  const driver = cameraDriver(
    ['AngleY', 'BodyAngleY', 'Knee'].map((name) => ({
      id: 'Param' + name,
      min: -30,
      max: 30,
      default: name === 'Knee' ? 0.2 : 0,
    })),
    new Set()
  );
  driver.step({ AngleY: -22, BodyAngleY: -6.6 }, 2, true, new Map());
  expect(driver.step({}, 2, true, new Map()).get('ParamKnee')).toBeCloseTo(0.2);
});

function sample({
  pitch = 0,
  yaw = 0,
  shift = 0,
  roll = 0,
  changes = {},
  scores = {},
  matrix = true,
  iris = true,
} = {}) {
  const f = Array.from({ length: iris ? 478 : 468 }, () => ({
    x: 0.5,
    y: 0.5,
    z: 0,
  }));
  for (const [id, x, y] of [
    [33, 140, 180],
    [133, 200, 180],
    [159, 170, 170],
    [145, 170, 190],
    [468, 170, 180],
    [263, 340, 180],
    [362, 280, 180],
    [386, 310, 170],
    [374, 310, 190],
    [473, 310, 180],
    [70, 140, 145],
    [107, 200, 145],
    [336, 280, 145],
    [300, 340, 145],
    [61, 200, 270],
    [291, 280, 270],
    [13, 240, 270],
    [14, 240, 270],
    [10, 240, 65],
    [2, 240, 265],
  ]) {
    if (id >= f.length) continue;
    const [dx, dy] = changes[id] || [0, 0];
    f[id] = { x: (x + dx + shift) / 640, y: (y + dy) / 480, z: 0 };
  }
  const rad = (x) => (x * Math.PI) / 180;
  f[10].z = (-Math.tan(rad(pitch)) * 200) / 640;
  f[263].z = (Math.tan(rad(yaw)) * 200) / 640;
  f[263].y += (Math.tan(rad(roll)) * 200) / 480;
  const data = [
    Math.cos(rad(yaw)),
    0,
    -Math.sin(rad(yaw)),
    0,
    0,
    1,
    Math.sin(rad(pitch)),
    0,
    0,
    0,
    Math.cos(rad(pitch)),
    0,
    0,
    0,
    0,
    1,
  ];
  const detection = { faceLandmarks: [f] };
  if (matrix) detection.facialTransformationMatrixes = [{ data }];
  if (scores)
    detection.faceBlendshapes = [
      {
        categories: Object.entries(scores).map(([categoryName, score]) => ({
          categoryName,
          score,
        })),
      },
    ];
  return cameraSample(detection, 640, 480);
}
const track = (opts, gain = 1, base = sample()) =>
  cameraTargets(sample(opts), base, gain);

test('tracks nods with the fitted rotation and the landmark depth fallback', () => {
  for (const matrix of [true, false]) {
    const d = track({ pitch: 17, matrix });
    expect(d.AngleY).toBeLessThan(-16);
    expect(kneeBend(d.AngleY, d.BodyAngleY)).toBeGreaterThan(0.65);
    expect(kneeBend(d.AngleY, 0)).toBe(0);
    expect(kneeBend(12, -4)).toBe(0);
    expect(kneeBend(-30, -9)).toBe(0.86);
    expect(track({ yaw: 20, matrix }).AngleX).toBeLessThan(-18);
  }
  expect(track({ pitch: 17 }, 1, sample({ pitch: 17 })).AngleY).toBe(0);
  expect(track({ pitch: 17 }, 0.5).AngleY).toBeGreaterThan(-10);
  expect(track({ roll: 20, shift: 50 }).BodyAngleZ).toBeLessThan(-5);
  expect(track({ pitch: 33 }, 2).AngleY).toBe(-24);
});
test('ignores absent, tiny and incomplete detections', () => {
  expect(cameraSample({ faceLandmarks: [] }, 640, 480)).toBeNull();
  expect(sample({ changes: { 263: [-199, 0] } })).toBeNull();
  expect(track({ iris: false, scores: null }).EyeBallX).toBe(0);
  expect(track({ changes: { 10: [0, 220] }, matrix: false }).AngleY).toBe(0);
});
test('defers calibration through a blink, then follows each eye and brow', () => {
  const blink = {
    changes: {
      159: [0, 9],
      145: [0, -9],
      386: [0, 9],
      374: [0, -9],
      468: [0, 6],
      473: [0, 6],
    },
  };
  const ref = sample(blink);
  expect(track(blink, 1, ref).EyeBallY).toBe(0);
  expect(track({}, 1, ref).EyeLOpen).toBe(1);
  expect(track(blink, 1, ref).EyeLOpen).toBe(0);
  const wink = track({
    changes: {
      159: [0, 9],
      145: [0, -9],
      473: [-8, -3],
      107: [0, -12],
      70: [0, -5],
    },
    scores: { eyeBlinkLeft: 0.94 },
  });
  expect(wink.EyeLOpen).toBe(0);
  expect(wink.EyeROpen).toBe(1);
  expect(wink.EyeBallX).toBeGreaterThan(0.5);
  expect(wink.EyeBallY).toBeGreaterThan(0.4);
  expect(wink.BrowLY).toBeGreaterThan(0.1);
  expect(wink.BrowLAngle).toBeGreaterThan(0.05);
  expect(track({ changes: { 386: [0, 9], 374: [0, -9] } }).EyeROpen).toBe(0);
  expect(
    track({ scores: { mouthSmileLeft: 0.9, mouthSmileRight: 0.9 } }).MouthForm
  ).toBeGreaterThan(0.7);
});
test('separates small U and large O, gates speech on lip opening', () => {
  const u = track({ changes: { 14: [0, 9] }, scores: { mouthPucker: 0.9 } });
  const o = track({ changes: { 14: [0, 36] }, scores: { mouthFunnel: 0.9 } });
  expect(u.RoundU).toBe(1);
  expect(o.RoundO).toBe(1);
  expect(u.MouthOpenY).toBeLessThan(o.MouthOpenY);
  expect(track({}).A).toBe(0);
  expect(track({ changes: { 14: [0, 35] } }).A).toBe(1);
  for (const [size, letter] of [
    [7, 'I'],
    [21, 'E'],
  ]) {
    expect(
      track({ changes: { 14: [0, size], 61: [-14, 0], 291: [14, 0] } })[letter]
    ).toBeGreaterThan(0.9);
  }
});
