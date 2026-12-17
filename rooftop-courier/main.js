'use strict';

const canvas = document.getElementById('game');
const ctx = canvas.getContext('2d');
const yt = window.ytgame && window.ytgame.IN_PLAYABLES_ENV ? window.ytgame : null;

// Frame indexes into sprites.png, left to right. The order matches sprites.mjs.
const SHEET = { src: 'sprites.png', tile: 16, frames: { run: [0, 1], jump: [2] } };
const sprites = new Image();
sprites.src = SHEET.src;
const spritesReady = sprites.decode();

// Lengths are in units of half the shorter screen side, so a resize or any
// aspect ratio keeps the game state. y is the height above the roof, vy the
// vertical speed, and t the elapsed time that drives the run cycle and scroll.
const GRAVITY = 6;
const JUMP_SPEED = 2.1;
const SCROLL_SPEED = 0.9;
const RUN_FPS = 10;
const ROOF_Y = 0.55; // roof top, below the screen center
const HEDGEHOG_SIZE = 0.42;
const HEDGEHOG_X = -0.35;

const COLORS = {
  sky: '#0b1026',
  far: '#161d3f',
  farChimney: '#12183a',
  roof: '#232b52',
  roofEdge: '#3a4476',
  chimney: '#1b2145',
  window: '#ffd98a',
};

const state = { y: 0, vy: 0, t: 0 };
const view = { width: 0, height: 0, paused: false };

// ZzFX parameter lists: volume, randomness, frequency, attack, sustain,
// release, shape, shapeCurve, slide, deltaSlide, pitchJump, pitchJumpTime,
// repeatTime, noise. Randomness stays 0 so every loop sounds the same.
// Patterns are [instrument, pan, ...notes]: note 12 is the instrument's base
// frequency, each step is a semitone, 0 holds, and each note is a 16th.
const SONG = (() => {
  const instruments = [
    [.5, 0, 55, .02, .18, .3, 0],        // bass: sine, A1 at note 12
    [.25, 0, 220, .01, .06, .35, 1, 1],  // arp: triangle, A3 at note 12
    [.12, 0, 6000, 0, .005, .03, 4, 1],  // hat: soft noise tick
  ];
  const hat = [0, 0, 12, 0, 0, 0, 12, 0, 0, 0, 12, 0, 0, 0, 12, 12];
  const bar = (bass, arp) => [
    [0, 0, ...bass],
    [1, .3, ...arp],
    [2, -.3, ...hat],
  ];
  const patterns = [
    // Am
    bar([12, 0, 0, 0, 0, 0, 0, 0, 19, 0, 0, 0, 15, 0, 0, 0],
      [12, 0, 15, 0, 19, 0, 15, 0, 24, 0, 19, 0, 15, 0, 19, 0]),
    // F
    bar([8, 0, 0, 0, 0, 0, 0, 0, 15, 0, 0, 0, 12, 0, 0, 0],
      [8, 0, 12, 0, 15, 0, 12, 0, 20, 0, 15, 0, 12, 0, 15, 0]),
    // G
    bar([10, 0, 0, 0, 0, 0, 0, 0, 17, 0, 0, 0, 14, 0, 0, 0],
      [10, 0, 14, 0, 17, 0, 14, 0, 22, 0, 17, 0, 14, 0, 17, 0]),
  ];
  return [instruments, patterns, [0, 1, 0, 2], 100]; // 4 bars of 2.4 s
})();

let audioOn = yt ? yt.system.isAudioEnabled() : true;
let audioCtx = null;

// The single gate for sound: YouTube's audio setting and the pause state.
// One context suspend covers the BGM and any later sound effects.
function syncAudio() {
  if (!audioCtx) return;
  if (audioOn && !view.paused) audioCtx.resume();
  else audioCtx.suspend();
}

function jump() {
  if (view.paused || state.y > 0) return;
  state.vy = JUMP_SPEED;
  state.y = 1e-6;
}

function update(dt) {
  state.t += dt;
  if (state.y > 0) {
    state.vy -= GRAVITY * dt;
    state.y += state.vy * dt;
    if (state.y <= 0) { state.y = 0; state.vy = 0; }
  }
}

function resize() {
  const dpr = window.devicePixelRatio || 1;
  view.width = canvas.clientWidth;
  view.height = canvas.clientHeight;
  canvas.width = Math.round(view.width * dpr);
  canvas.height = Math.round(view.height * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  // Resizing the canvas resets this, and pixel art must not be smoothed.
  ctx.imageSmoothingEnabled = false;
}

function draw() {
  const { width, height } = view;
  const dpr = window.devicePixelRatio || 1;
  const u = Math.min(width, height) / 2;
  const roofTop = Math.round((height / 2 + ROOF_Y * u) * dpr) / dpr;

  ctx.fillStyle = COLORS.sky;
  ctx.fillRect(0, 0, width, height);

  // Far skyline: blocks with chimneys, slower than the roof for depth.
  const farPeriod = u * 1.6;
  const px = u * SCROLL_SPEED;
  const farShift = (state.t * 0.35 * px) % farPeriod;
  for (let x = -farShift - farPeriod; x < width + farPeriod; x += farPeriod) {
    ctx.fillStyle = COLORS.far;
    ctx.fillRect(x, roofTop - u * 0.55, farPeriod * 0.62, u * 0.55);
    ctx.fillRect(x + farPeriod * 0.62, roofTop - u * 0.32, farPeriod * 0.38, u * 0.32);
    ctx.fillStyle = COLORS.farChimney;
    ctx.fillRect(x + farPeriod * 0.12, roofTop - u * 0.68, u * 0.09, u * 0.13);
    ctx.fillStyle = COLORS.window;
    ctx.fillRect(x + farPeriod * 0.3, roofTop - u * 0.4, u * 0.05, u * 0.07);
    ctx.fillRect(x + farPeriod * 0.78, roofTop - u * 0.2, u * 0.05, u * 0.07);
  }

  // Near roof with chimney silhouettes standing behind its front edge.
  const nearPeriod = u * 2.1;
  const nearShift = (state.t * px) % nearPeriod;
  ctx.fillStyle = COLORS.chimney;
  for (let x = -nearShift - nearPeriod; x < width + nearPeriod; x += nearPeriod) {
    ctx.fillRect(x + nearPeriod * 0.55, roofTop - u * 0.2, u * 0.16, u * 0.2);
    ctx.fillRect(x + nearPeriod * 0.55 - u * 0.02, roofTop - u * 0.23, u * 0.2, u * 0.04);
  }
  ctx.fillStyle = COLORS.roof;
  ctx.fillRect(0, roofTop, width, height - roofTop);
  ctx.fillStyle = COLORS.roofEdge;
  ctx.fillRect(0, roofTop, width, Math.max(2, u * 0.015));
  const tile = u * 0.5;
  const tileShift = (state.t * px) % tile;
  for (let x = -tileShift; x < width; x += tile) ctx.fillRect(x, roofTop + u * 0.25, u * 0.02, u * 0.12);

  if (sprites.complete && sprites.naturalWidth) {
    // Whole device pixels per source pixel keep the pixel art crisp.
    const scale = Math.max(1, Math.round((HEDGEHOG_SIZE * u * dpr) / SHEET.tile));
    const size = (SHEET.tile * scale) / dpr;
    const frames = state.y > 0 ? SHEET.frames.jump : SHEET.frames.run;
    const frame = frames[Math.floor(state.t * RUN_FPS) % frames.length];
    const x = width / 2 + HEDGEHOG_X * u - size / 2;
    const y = roofTop - size - Math.round(state.y * u * dpr) / dpr;
    ctx.drawImage(sprites, frame * SHEET.tile, 0, SHEET.tile, SHEET.tile, Math.round(x * dpr) / dpr, y, size, size);
  }
}

// Browsers keep audio locked until a user gesture, so every input retries.
// A touch counts as a gesture only when it ends, so pointerup retries too.
window.addEventListener('pointerup', syncAudio);
canvas.addEventListener('pointerdown', (e) => { e.preventDefault(); syncAudio(); jump(); });
window.addEventListener('keydown', (e) => {
  syncAudio();
  if (e.code !== 'Space') return;
  e.preventDefault();
  if (!e.repeat) jump();
});

let last = 0;
let rafId = 0;
function frame(now) {
  const dt = last ? Math.min((now - last) / 1000, 0.1) : 0;
  last = now;
  update(dt);
  draw();
  rafId = requestAnimationFrame(frame);
}

if (yt) {
  yt.system.onPause(() => {
    view.paused = true;
    syncAudio();
    cancelAnimationFrame(rafId);
  });
  yt.system.onAudioEnabledChange((on) => {
    audioOn = on;
    syncAudio();
  });
  yt.system.onResume(() => {
    if (!view.paused) return;
    view.paused = false;
    syncAudio();
    last = 0;
    rafId = requestAnimationFrame(frame);
  });
}

// ZzFX creates its AudioContext as it loads, which holds the main thread for
// about 80 ms, so it loads after the load event and stays off the first frame.
// zzfxm.js is a classic script that reads the globals zzfxG and zzfxR.
window.addEventListener('load', async () => {
  try {
    const { ZZFX } = await import('./zzfx.js');
    window.zzfxG = (...params) => ZZFX.buildSamples(...params);
    window.zzfxR = ZZFX.sampleRate;
    await new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = 'zzfxm.js';
      script.onload = resolve;
      script.onerror = () => reject(new Error('zzfxm.js failed to load'));
      document.body.append(script);
    });
    audioCtx = ZZFX.audioContext;
    // Decide the context state first so a disabled or paused game never sounds.
    syncAudio();
    ZZFX.playSamples(zzfxM(...SONG), 1, 1, 0, true);
  } catch (err) {
    console.error('BGM failed to start', err);
  }
});

window.addEventListener('resize', () => { resize(); draw(); });
resize();
draw();
if (yt) {
  yt.game.firstFrameReady();
  spritesReady.then(() => yt.game.gameReady(), (err) => console.error('sprites failed to load', err));
}
rafId = requestAnimationFrame(frame);
