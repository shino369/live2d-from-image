// Browser-only companion to tracking.mjs, embedded in opt-in exports.
async function loadFaceTracker(signal) {
  const vision =
    'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.32/';
  const model =
    'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task';
  const load = async (url, hash) => {
    const response = await fetch(url, {
      signal,
      integrity: 'sha256-' + hash,
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
    });
    if (!response.ok) throw Error('Tracker download failed');
    return response.arrayBuffer();
  };
  const [module, loader, wasm, modelAssetBuffer] = await Promise.all([
    load(
      vision + 'vision_bundle.mjs',
      '3oPEj/MpcXonrrUo1e9fR/B3xiilMC3Eg6yltRPnRks='
    ),
    load(
      vision + 'wasm/vision_wasm_internal.js',
      'b2uGUJz54WPqHP7H7cjPU3MmmcBHgeTCHFV8G6QCMQ4='
    ),
    load(
      vision + 'wasm/vision_wasm_internal.wasm',
      'yz7CACaprswqgak8JWMM61OJKX3bel8L1h3QnN5ga5s='
    ),
    load(model, 'ZBhOIpsmMQe8K4BMZiXbE0H/K7cxh0sLzC/mVE4Lyf8='),
  ]);
  const urls = [];
  function resource(data, type = 'text/javascript') {
    const url = URL.createObjectURL(new Blob([data], { type }));
    urls.push(url);
    return url;
  }
  try {
    const { FaceLandmarker } = await import(resource(module));
    signal.throwIfAborted();
    return await FaceLandmarker.createFromOptions(
      {
        wasmLoaderPath: resource(loader),
        wasmBinaryPath: resource(wasm, 'application/wasm'),
      },
      {
        baseOptions: {
          modelAssetBuffer: new Uint8Array(modelAssetBuffer),
          delegate: 'CPU',
        },
        runningMode: 'VIDEO',
        numFaces: 1,
        outputFaceBlendshapes: true,
        outputFacialTransformationMatrixes: true,
      }
    );
  } finally {
    for (const url of urls) URL.revokeObjectURL(url);
  }
}

function installCamera(player, held, reserved, automatic) {
  const el = (id) => document.getElementById(id);
  const start = el('camera'),
    stop = el('camera-stop'),
    center = el('center'),
    hint = el('tracking');
  const gain = el('sensitivity'),
    body = el('body-follow');
  const mouth = el('mouth'),
    clip = el('clip'),
    expression = el('expression');
  const ranges = player.parameterRanges();
  const driver = () => cameraDriver(ranges, reserved);
  const channels = driver().defaults;
  const status = (t) => {
    if (hint.textContent !== t) hint.textContent = t;
  };
  if (!channels.size || !navigator.mediaDevices?.getUserMedia) {
    start.disabled = true;
    status(
      !channels.size
        ? 'No supported camera parameters.'
        : 'Camera requires HTTPS or localhost and browser support.'
    );
    return;
  }
  body.parentElement.hidden = ![...channels.keys()].some((id) =>
    id.startsWith('ParamBody')
  );
  let current = null;
  // Keep Stop reachable with the panel scrolled away or hidden.
  new IntersectionObserver(
    ([entry]) => {
      stop.hidden = !current || entry.intersectionRatio >= 0.95;
    },
    { threshold: 0.95 }
  ).observe(start);
  function write(values) {
    for (const [id, value] of values)
      if (!held.has(id)) player.setParameter(id, value);
  }
  function finish(message = 'Camera off. Video stays on this device.') {
    const s = current;
    if (!s) return;
    current = null;
    s.abort.abort();
    s.stream?.getTracks().forEach((t) => t.stop());
    s.video.srcObject = null;
    s.tracker?.close();
    stop.hidden = true;
    center.disabled = true;
    start.textContent = 'Start camera';
    if (s.ready) {
      write(channels);
      for (const e of [clip, expression, mouth]) e.disabled = false;
      player.expression(expression.value || null);
      player.play(clip.value || null);
      player.lookAt(0, 0);
      const manual = mouth.dataset.manual === 'true';
      if (manual) player.lipSync(Number(mouth.value));
      player.behaviors((automatic() ? 7 : 0) | (manual ? 8 : 0));
    }
    el('gaze-hint').hidden = !automatic();
    status(message);
  }
  function fail(s, e) {
    if (s !== current) return;
    finish(
      e.name === 'NotAllowedError'
        ? 'Camera permission denied. Check browser permissions.'
        : e.name === 'NotFoundError'
          ? 'No camera found.'
          : 'Camera unavailable. Check the device and tracker download.'
    );
  }
  start.onclick = async () => {
    if (current) {
      finish();
      return;
    }
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    const s = {
      video,
      abort: new AbortController(),
      driver: driver(),
      last: -Infinity,
      time: -1,
      good: -Infinity,
    };
    current = s;
    stop.hidden = true;
    start.textContent = 'Stop camera';
    status('Allow camera access to start tracking.');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          facingMode: 'user',
          width: { ideal: 640 },
          height: { ideal: 480 },
        },
      });
      if (current !== s) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      s.stream = stream;
      stream.getVideoTracks()[0].onended = () => {
        if (current === s) finish();
      };
      video.srcObject = stream;
      await video.play();
      if (current !== s) return;
      status('Loading face tracker…');
      const tracker = await loadFaceTracker(s.abort.signal);
      if (current !== s) {
        tracker.close();
        return;
      }
      s.tracker = tracker;
      s.ready = true;
      for (const e of [clip, expression, mouth]) e.disabled = true;
      player.play(null);
      player.expression(null);
      player.lookAt(0, 0);
      player.behaviors(0);
      el('gaze-hint').hidden = true;
      status('Look straight ahead with a relaxed face.');
    } catch (e) {
      fail(s, e);
    }
  };
  stop.onclick = () => finish();
  center.onclick = () => {
    if (current?.sample) current.ref = { ...current.sample };
  };
  addEventListener('pagehide', () => finish());
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) finish();
  });
  gain.oninput = () => {
    el('sensitivity-value').textContent = Number(gain.value).toFixed(1) + '×';
  };
  return {
    get active() {
      return !!current?.ready;
    },
    update(dt) {
      const s = current;
      if (!s?.ready) return;
      try {
        const v = s.video,
          now = performance.now();
        if (
          v.readyState >= 2 &&
          now - s.last >= 38 &&
          s.time !== v.currentTime
        ) {
          s.time = v.currentTime;
          s.last = now;
          const sample = cameraSample(
            s.tracker.detectForVideo(v, now),
            v.videoWidth,
            v.videoHeight
          );
          if (sample) {
            s.good = now;
            s.sample = sample;
            s.ref ??= { ...sample };
            center.disabled = false;
            status('Tracking on device. Center with a relaxed face.');
          }
        }
        if (now - s.good > 380) {
          s.sample = null;
          center.disabled = true;
          status('Looking for a face…');
        }
        const target = s.sample
          ? cameraTargets(s.sample, s.ref, Number(gain.value))
          : {};
        write(s.driver.step(target, dt, body.checked, held));
      } catch (e) {
        fail(s, e);
      }
    },
  };
}
