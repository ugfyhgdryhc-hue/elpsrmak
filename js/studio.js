const $ = (selector) => document.querySelector(selector);

const video = $("#camera");
const canvas = $("#visualizer");
const ctx = canvas.getContext("2d", { alpha: true, desynchronized: true });
const stage = $("#visualStage");
const cameraBtn = $("#cameraBtn");
const soundBtn = $("#soundBtn");
const stopBtn = $("#stopBtn");
const statusText = $("#statusText");
const stagePrompt = $("#stagePrompt");
const handState = $("#handState");
const gestureHint = $("#gestureHint");
const volumeInput = $("#volume");

const PRESETS = {
  space: { base: 174.61, scale: [0, 2, 4, 7, 9], wave: "triangle", cutoff: 1800 },
  pulse: { base: 110, scale: [0, 3, 5, 7, 10], wave: "sawtooth", cutoff: 1200 },
  glass: { base: 220, scale: [0, 2, 5, 7, 11], wave: "sine", cutoff: 3200 }
};

const state = {
  mode: "easy",
  sound: "space",
  stream: null,
  tracker: null,
  audio: null,
  oscillator: null,
  filter: null,
  voiceGain: null,
  master: null,
  lfo: null,
  lfoGain: null,
  active: false,
  tracking: false,
  manual: false,
  handX: 0.5,
  handY: 0.55,
  openness: 0.32,
  volume: Number(volumeInput?.value || 55) / 100,
  lastVideoTime: -1,
  lastDetectAt: 0,
  lastUiAt: 0,
  raf: 0,
  drawRaf: 0,
  lastFrameAt: 0,
  width: 0,
  height: 0,
  dpr: 1,
  reducedMotion: matchMedia("(prefers-reduced-motion: reduce)").matches,
  cameraStarting: false
};

function setStatus(message) {
  if (statusText) statusText.textContent = message;
}

function setPrompt(title, subtitle, symbol = "✳") {
  if (!stagePrompt) return;
  stagePrompt.innerHTML = `<span class="hand-symbol">${symbol}</span><strong>${title}</strong><small>${subtitle}</small>`;
}

function setButtonState() {
  cameraBtn.textContent = state.stream ? "Kamerayı kapat" : "Kamerayı aç";
  cameraBtn.disabled = state.cameraStarting;
  soundBtn.disabled = !state.audio;
  soundBtn.textContent = state.active ? "Ses: açık" : "Ses: kapalı";
  stopBtn.disabled = !state.stream && !state.audio;
}

function resizeCanvas() {
  if (!canvas || !ctx) return;
  const rect = canvas.getBoundingClientRect();
  state.width = Math.max(1, rect.width);
  state.height = Math.max(1, rect.height);
  // Cap the backing store: high-DPI mobile screens otherwise waste GPU memory.
  state.dpr = Math.min(window.devicePixelRatio || 1, 1.5);
  canvas.width = Math.round(state.width * state.dpr);
  canvas.height = Math.round(state.height * state.dpr);
  ctx.setTransform(state.dpr, 0, 0, state.dpr, 0, 0);
}
const resizeObserver = new ResizeObserver(resizeCanvas);
resizeObserver.observe(stage);
window.addEventListener("orientationchange", resizeCanvas, { passive: true });
resizeCanvas();

function ensureAudio() {
  const AudioContextClass = window.AudioContext || window.webkitAudioContext;
  if (!AudioContextClass) {
    setStatus("Bu tarayıcı ses üretimini desteklemiyor");
    return false;
  }
  if (!state.audio) {
    const audio = new AudioContextClass({ latencyHint: "interactive" });
    const oscillator = audio.createOscillator();
    const filter = audio.createBiquadFilter();
    const voiceGain = audio.createGain();
    const master = audio.createGain();
    const lfo = audio.createOscillator();
    const lfoGain = audio.createGain();

    oscillator.type = PRESETS[state.sound].wave;
    oscillator.frequency.value = PRESETS[state.sound].base;
    filter.type = "lowpass";
    filter.frequency.value = PRESETS[state.sound].cutoff;
    voiceGain.gain.value = 0;
    master.gain.value = state.volume;
    lfo.frequency.value = 3.2;
    lfoGain.gain.value = 70;

    lfo.connect(lfoGain).connect(filter.frequency);
    oscillator.connect(filter).connect(voiceGain).connect(master).connect(audio.destination);
    oscillator.start();
    lfo.start();

    state.audio = audio;
    state.oscillator = oscillator;
    state.filter = filter;
    state.voiceGain = voiceGain;
    state.master = master;
    state.lfo = lfo;
    state.lfoGain = lfoGain;
  }
  state.audio.resume();
  setButtonState();
  return true;
}

function updateSound() {
  if (!state.audio || !state.oscillator || !state.active) return;
  const preset = PRESETS[state.sound];
  const x = state.handX;
  const y = state.handY;
  const index = Math.max(0, Math.min(preset.scale.length - 1,
    Math.round((1 - y) * (preset.scale.length - 1))));
  const semitone = preset.scale[index];
  const freeBend = state.mode === "free" ? Math.pow(2, (x - 0.5) * 1.6) : 1;
  const frequency = preset.base * Math.pow(2, semitone / 12) * freeBend;
  const now = state.audio.currentTime;

  state.oscillator.type = preset.wave;
  state.oscillator.frequency.setTargetAtTime(frequency, now, 0.045);
  state.filter.frequency.setTargetAtTime(280 + x * 4200, now, 0.07);
  state.lfoGain.gain.setTargetAtTime(18 + x * 150, now, 0.08);
  // Master volume is independent; gesture controls only the instrument envelope.
  const amount = state.tracking || state.manual ? (0.018 + state.openness * 0.105) : 0;
  state.voiceGain.gain.setTargetAtTime(amount, now, 0.055);
}

function silence() {
  if (state.audio && state.voiceGain) {
    state.voiceGain.gain.setTargetAtTime(0, state.audio.currentTime, 0.08);
  }
}

function drawVisualizer(now = 0) {
  if (document.hidden) {
    state.drawRaf = 0;
    return;
  }
  const frameInterval = state.reducedMotion ? 1000 / 20 : 1000 / 30;
  if (now - state.lastFrameAt < frameInterval) {
    state.drawRaf = requestAnimationFrame(drawVisualizer);
    return;
  }
  state.lastFrameAt = now;
  const w = state.width, h = state.height;
  ctx.clearRect(0, 0, w, h);
  const t = now * 0.001;
  const x = w * (state.tracking || state.manual ? state.handX : 0.5);
  const y = h * (state.tracking || state.manual ? state.handY : 0.53);
  const energy = (state.tracking || state.manual) ? state.openness : 0.22;
  const drift = state.reducedMotion ? 0 : Math.sin(t * 1.15) * 5;

  for (let i = 0; i < 6; i++) {
    const radius = 32 + i * 27 + drift + energy * 42;
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.strokeStyle = `rgba(109,126,77,${0.2 - i * 0.022})`;
    ctx.lineWidth = 1;
    ctx.stroke();
  }
  const dots = state.reducedMotion ? 20 : 32;
  for (let i = 0; i < dots; i++) {
    const angle = (i / dots) * Math.PI * 2 + (state.reducedMotion ? 0 : t * 0.12);
    const radius = 78 + Math.sin(t * 0.7 + i * 0.8) * (state.reducedMotion ? 0 : 9) + energy * 45;
    ctx.beginPath();
    ctx.arc(x + Math.cos(angle) * radius, y + Math.sin(angle) * radius, 1.2 + (i % 3) * 0.35, 0, Math.PI * 2);
    ctx.fillStyle = "rgba(109,126,77,.52)";
    ctx.fill();
  }
  state.drawRaf = requestAnimationFrame(drawVisualizer);
}
state.drawRaf = requestAnimationFrame(drawVisualizer);

function updateHandUi(count) {
  const now = performance.now();
  if (now - state.lastUiAt < 120) return;
  state.lastUiAt = now;
  handState.textContent = count ? `HAND: ${count} DETECTED` : "HAND: NOT DETECTED";
  gestureHint.textContent = count ? "Hareket ettikçe ses değişir" : "Elini kameranın görüş alanına getir";
}

function processLandmarks(landmarks) {
  const point = landmarks[9] || landmarks[0];
  // Mirror coordinates so movement matches the preview.
  state.handX = Math.max(0, Math.min(1, 1 - point.x));
  state.handY = Math.max(0, Math.min(1, point.y));
  const wrist = landmarks[0];
  const tips = [8, 12, 16, 20];
  let distance = 0;
  for (const index of tips) {
    const p = landmarks[index];
    distance += Math.hypot(p.x - wrist.x, p.y - wrist.y);
  }
  state.openness = Math.max(0, Math.min(1, (distance - 0.38) / 0.62));
  state.tracking = true;
  state.manual = false;
  updateHandUi(1);
  updateSound();
}

function runTrackingLoop() {
  if (!state.tracker || !state.stream || document.hidden) {
    state.raf = 0;
    return;
  }
  if (video.readyState >= 2 && video.currentTime !== state.lastVideoTime) {
    const now = performance.now();
    // 24fps cap prevents unnecessary inference work, especially on phones.
    if (now - state.lastDetectAt >= 1000 / 24) {
      state.lastVideoTime = video.currentTime;
      state.lastDetectAt = now;
      try {
        const result = state.tracker.detectForVideo(video, now);
        if (result.landmarks?.length) processLandmarks(result.landmarks[0]);
        else {
          state.tracking = false;
          state.openness = 0;
          updateHandUi(0);
          silence();
        }
      } catch (error) {
        console.warn("Hand tracking frame skipped:", error);
      }
    }
  }
  state.raf = requestAnimationFrame(runTrackingLoop);
}

async function loadTracker() {
  const version = "0.10.14";
  const cdn = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${version}`;
  const vision = await import(`${cdn}/vision_bundle.mjs`);
  const fileset = await vision.FilesetResolver.forVisionTasks(`${cdn}/wasm`);
  const baseOptions = {
    modelAssetPath: "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task",
    delegate: "GPU"
  };
  try {
    state.tracker = await vision.HandLandmarker.createFromOptions(fileset, {
      baseOptions, runningMode: "VIDEO", numHands: 1,
      minHandDetectionConfidence: 0.55,
      minHandPresenceConfidence: 0.5,
      minTrackingConfidence: 0.5
    });
  } catch (gpuError) {
    console.info("GPU delegate unavailable; using CPU fallback.", gpuError);
    state.tracker = await vision.HandLandmarker.createFromOptions(fileset, {
      baseOptions: { modelAssetPath: baseOptions.modelAssetPath, delegate: "CPU" },
      runningMode: "VIDEO", numHands: 1,
      minHandDetectionConfidence: 0.55,
      minHandPresenceConfidence: 0.5,
      minTrackingConfidence: 0.5
    });
  }
  setStatus("El takibi aktif");
  setPrompt("Harika, şimdi hareket et.", "Elini yukarı-aşağı ve sağa-sola taşı", "✳");
  runTrackingLoop();
}

async function startCamera() {
  if (state.cameraStarting) return;
  if (state.stream) {
    stopCamera();
    return;
  }
  if (!navigator.mediaDevices?.getUserMedia) {
    setStatus("Kamera için HTTPS veya localhost gerekli");
    setPrompt("Kamera kullanılamıyor", "Siteyi HTTPS üzerinden aç veya dokunmatik kontrolü dene.", "!");
    return;
  }
  state.cameraStarting = true;
  setButtonState();
  try {
    ensureAudio();
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: {
        facingMode: "user",
        width: { ideal: 480, max: 640 },
        height: { ideal: 360, max: 480 },
        frameRate: { ideal: 24, max: 30 }
      }
    });
    state.stream = stream;
    video.srcObject = stream;
    await video.play();
    video.classList.add("visible");
    setStatus("Kamera açık · el takibi yükleniyor");
    setPrompt("Elini kameraya göster", "El takibi hazırlanıyor…", "✋");
    await loadTracker();
  } catch (error) {
    console.error(error);
    stopCamera(false);
    setStatus(error?.name === "NotAllowedError" ? "Kamera izni verilmedi" : "Kamera başlatılamadı");
    setPrompt("Kamera açılamadı", "İzinleri kontrol et veya dokunmatik alanı kullan.", "!");
  } finally {
    state.cameraStarting = false;
    setButtonState();
  }
}

function stopCamera(update = true) {
  if (state.raf) cancelAnimationFrame(state.raf);
  state.raf = 0;
  if (state.stream) state.stream.getTracks().forEach(track => track.stop());
  state.stream = null;
  video.pause();
  video.srcObject = null;
  video.classList.remove("visible");
  state.tracking = false;
  state.manual = false;
  state.tracker?.close();
  state.tracker = null;
  silence();
  if (update) {
    setStatus("Kamera durduruldu");
    setPrompt("Hareketini başlat", "Kamerayı aç veya dokunmatik alanı kullan");
  }
  setButtonState();
}

function stopEverything() {
  stopCamera();
  state.active = false;
  silence();
  if (state.audio) state.audio.suspend();
  setButtonState();
}

cameraBtn.addEventListener("click", startCamera);
soundBtn.addEventListener("click", async () => {
  if (!ensureAudio()) return;
  state.active = !state.active;
  if (state.active) updateSound(); else silence();
  setButtonState();
});
stopBtn.addEventListener("click", stopEverything);

document.querySelectorAll(".mode").forEach(button => {
  button.addEventListener("click", () => {
    document.querySelectorAll(".mode").forEach(item => item.classList.toggle("active", item === button));
    state.mode = button.dataset.mode;
    $("#modeLabel").textContent = `${state.sound.toUpperCase()} / ${state.mode === "easy" ? "EASY MODE" : "FREE MODE"}`;
    $("#tip").innerHTML = state.mode === "easy"
      ? "<span>✦</span><p><b>Kolay mod</b> — Notalar aynı armoni içinde kalır. Sadece hareket et ve keşfet.</p>"
      : "<span>✦</span><p><b>Serbest mod</b> — Elinin yatay hareketi perdeyi daha geniş aralıkta değiştirir.</p>";
    updateSound();
  });
});

document.querySelectorAll(".sound-choice").forEach(button => {
  button.addEventListener("click", () => {
    document.querySelectorAll(".sound-choice").forEach(item => item.classList.toggle("selected", item === button));
    state.sound = button.dataset.sound;
    $("#soundName").textContent = button.querySelector("b").textContent.toUpperCase();
    $("#modeLabel").textContent = `${state.sound.toUpperCase()} / ${state.mode === "easy" ? "EASY MODE" : "FREE MODE"}`;
    if (state.oscillator) {
      state.oscillator.type = PRESETS[state.sound].wave;
      updateSound();
    }
  });
});

volumeInput.addEventListener("input", event => {
  state.volume = Number(event.target.value) / 100;
  $("#volumeValue").textContent = `${event.target.value}%`;
  if (state.master && state.audio) {
    state.master.gain.setTargetAtTime(state.volume, state.audio.currentTime, 0.04);
  }
});

// A touch/mouse fallback lets visitors experiment without granting camera access.
const touchPad = $("#touchPad");
let pointerDown = false;
function updateFromPointer(event) {
  const rect = touchPad.getBoundingClientRect();
  state.handX = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
  state.handY = Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height));
  state.openness = pointerDown ? 0.82 : 0.28;
  state.manual = true;
  state.tracking = false;
  handState.textContent = "TOUCH: ACTIVE";
  gestureHint.textContent = "Dokunarak sesini şekillendir";
  if (state.active) updateSound();
}
touchPad.addEventListener("pointerdown", event => {
  pointerDown = true;
  touchPad.setPointerCapture(event.pointerId);
  ensureAudio();
  state.active = true;
  setButtonState();
  updateFromPointer(event);
});
touchPad.addEventListener("pointermove", event => {
  if (pointerDown) updateFromPointer(event);
});
function endPointer() {
  pointerDown = false;
  if (state.manual) {
    state.openness = 0.28;
    updateSound();
  }
}
touchPad.addEventListener("pointerup", endPointer);
touchPad.addEventListener("pointercancel", endPointer);
touchPad.addEventListener("lostpointercapture", endPointer);

document.addEventListener("visibilitychange", () => {
  if (document.hidden) {
    if (state.raf) cancelAnimationFrame(state.raf);
    if (state.drawRaf) cancelAnimationFrame(state.drawRaf);
    state.raf = state.drawRaf = 0;
    silence();
    if (state.audio) state.audio.suspend();
  } else {
    if (state.audio && state.active) state.audio.resume();
    state.drawRaf = requestAnimationFrame(drawVisualizer);
    if (state.tracker && state.stream) runTrackingLoop();
  }
});

window.addEventListener("pagehide", () => {
  stopCamera(false);
  if (state.audio) state.audio.close();
});
setButtonState();
