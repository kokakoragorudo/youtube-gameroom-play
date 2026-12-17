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
// vertical speed, t the elapsed time, and dist the distance scrolled, which
// drives the scroll offsets and the run cycle so both stop together on game over.
const GRAVITY = 6;
const JUMP_SPEED = 2.1;
const RUN_STEPS_PER_UNIT = 11;
const RESTART_DELAY = 0.6;
const FIRST_SPAWN = 1.0;
const CHIMNEY_CAP = 0.03; // cap thickness; it overhangs each side by half this
// Narrower than the sprite, so near misses feel fair. The hitbox starts at the
// hedgehog's feet, so only the height above the roof matters for a hit.
const HIT_W = 0.24;
const ROOF_Y = 0.55; // roof top, below the screen center
const HEDGEHOG_SIZE = 0.42;
const HEDGEHOG_X = -0.35;

const COLORS = {
  sky: '#0b1026',
  far: '#161d3f',
  roof: '#232b52',
  roofEdge: '#3a4476',
  chimney: '#8a4a52',
  chimneyCap: '#b0646c',
  window: '#ffd98a',
  text: '#ffffff',
  button: '#ffd98a',
  buttonText: '#0b1026',
};

const state = {
  phase: 'title',
  y: 0,
  vy: 0,
  t: 0,
  dist: 0,
  speed: 0,
  chimneys: [], // x is the center in units from screen center, h the height above the roof
  spawnIn: 0,
  score: 0,
  best: 0,
  overFor: 0,
};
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

// Every difficulty knob grows with score and stops at a cap. gapMin stays above
// the 0.7 s a jump takes, so a gap is always clearable.
function difficulty(score) {
  return {
    speed: Math.min(1.2 + 0.06 * score, 2.6),
    gapMin: 0.95,
    gapMax: Math.max(1.3, 2.2 - 0.04 * score),
  };
}

function startRun() {
  state.phase = 'playing';
  state.score = 0;
  state.chimneys = [];
  state.y = 0;
  state.vy = 0;
  state.spawnIn = FIRST_SPAWN;
}

// The save is the JSON string {"best": <int>}. Anything else, from an older
// build or a broken write, reads as no high score.
function parseBest(raw) {
  try {
    const best = JSON.parse(raw).best;
    return Number.isInteger(best) && best > 0 ? best : 0;
  } catch {
    return 0;
  }
}

// Resolves true once loadData has finished, so a save can never run before
// the load. If the load fails we never save, to avoid overwriting a higher
// stored score we could not read.
const loaded = yt
  ? yt.game.loadData().then(
      (raw) => { state.best = Math.max(state.best, parseBest(raw)); return true; },
      (err) => { console.warn('loadData failed', err); return false; },
    )
  : Promise.resolve(false);

function saveBest() {
  loaded.then((ok) => {
    if (ok) return yt.game.saveData(JSON.stringify({ best: state.best }));
  }).catch((err) => console.warn('saveData failed', err));
}

function jump() {
  if (view.paused || state.y > 0) return;
  state.vy = JUMP_SPEED;
  state.y = 1e-6;
}

function press() {
  if (view.paused) return;
  if (state.phase === 'title') startRun();
  else if (state.phase === 'playing') jump();
  else if (state.overFor >= RESTART_DELAY) startRun();
}

// Screen center to the right edge, in units.
function edgeX() {
  return view.width / Math.min(view.width, view.height);
}

function spawnChimney(d) {
  state.chimneys.push({
    x: edgeX() + 0.3,
    w: 0.12 + Math.random() * 0.06,
    h: 0.1 + Math.random() * 0.08,
    scored: false,
  });
  state.spawnIn = d.gapMin + Math.random() * (d.gapMax - d.gapMin);
}

function update(dt) {
  state.t += dt;
  if (state.y > 0) {
    state.vy -= GRAVITY * dt;
    state.y += state.vy * dt;
    if (state.y <= 0) { state.y = 0; state.vy = 0; }
  }
  if (state.phase === 'over') { state.overFor += dt; return; }

  const d = difficulty(state.phase === 'playing' ? state.score : 0);
  state.speed = d.speed;
  state.dist += state.speed * dt;
  if (state.phase !== 'playing') return;

  state.spawnIn -= dt;
  if (state.spawnIn <= 0) spawnChimney(d);
  for (const c of state.chimneys) {
    c.x -= state.speed * dt;
    if (!c.scored && c.x + c.w / 2 < HEDGEHOG_X - HIT_W / 2) {
      c.scored = true;
      state.score++;
    }
    if (Math.abs(c.x - HEDGEHOG_X) < (c.w + HIT_W) / 2 && state.y < c.h) {
      state.phase = 'over';
      state.overFor = 0;
      state.speed = 0;
      if (state.score > state.best) {
        state.best = state.score;
        saveBest();
      }
      break;
    }
  }
  state.chimneys = state.chimneys.filter((c) => c.x > -edgeX() - 0.5);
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

function text(str, x, y, size, color) {
  ctx.fillStyle = color;
  ctx.font = `bold ${Math.round(size)}px sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(str, x, y);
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
  const farShift = (state.dist * 0.35 * u) % farPeriod;
  for (let x = -farShift - farPeriod; x < width + farPeriod; x += farPeriod) {
    ctx.fillStyle = COLORS.far;
    ctx.fillRect(x, roofTop - u * 0.55, farPeriod * 0.62, u * 0.55);
    ctx.fillRect(x + farPeriod * 0.62, roofTop - u * 0.32, farPeriod * 0.38, u * 0.32);
    ctx.fillStyle = COLORS.window;
    ctx.fillRect(x + farPeriod * 0.3, roofTop - u * 0.4, u * 0.05, u * 0.07);
    ctx.fillRect(x + farPeriod * 0.78, roofTop - u * 0.2, u * 0.05, u * 0.07);
  }

  ctx.fillStyle = COLORS.roof;
  ctx.fillRect(0, roofTop, width, height - roofTop);
  ctx.fillStyle = COLORS.roofEdge;
  ctx.fillRect(0, roofTop, width, Math.max(2, u * 0.015));
  const tile = u * 0.5;
  const tileShift = (state.dist * u) % tile;
  for (let x = -tileShift; x < width; x += tile) ctx.fillRect(x, roofTop + u * 0.25, u * 0.02, u * 0.12);

  for (const c of state.chimneys) {
    const left = width / 2 + (c.x - c.w / 2) * u;
    const h = c.h * u;
    const cap = CHIMNEY_CAP * u;
    ctx.fillStyle = COLORS.chimney;
    ctx.fillRect(left, roofTop - h, c.w * u, h);
    ctx.fillStyle = COLORS.chimneyCap;
    ctx.fillRect(left - cap / 2, roofTop - h, c.w * u + cap, cap);
  }

  if (sprites.complete && sprites.naturalWidth) {
    // Whole device pixels per source pixel keep the pixel art crisp.
    const scale = Math.max(1, Math.round((HEDGEHOG_SIZE * u * dpr) / SHEET.tile));
    const size = (SHEET.tile * scale) / dpr;
    const frames = state.y > 0 ? SHEET.frames.jump : SHEET.frames.run;
    const frame = frames[Math.floor(state.dist * RUN_STEPS_PER_UNIT) % frames.length];
    const x = width / 2 + HEDGEHOG_X * u - size / 2;
    const y = roofTop - size - Math.round(state.y * u * dpr) / dpr;
    ctx.drawImage(sprites, frame * SHEET.tile, 0, SHEET.tile, SHEET.tile, Math.round(x * dpr) / dpr, y, size, size);
  }

  const cx = width / 2;
  const cy = height / 2;
  if (state.phase === 'title') {
    if (state.best > 0) text(`Best ${state.best}`, cx, Math.max(u * 0.12, cy - 0.85 * u), u * 0.09, COLORS.text);
    text('Tap, click, or press Space', cx, cy - 0.3 * u, u * 0.09, COLORS.text);
    text('to start and to jump', cx, cy - 0.18 * u, u * 0.07, COLORS.text);
  } else if (state.phase === 'playing') {
    text(String(state.score), cx, Math.max(u * 0.12, cy - 0.85 * u), u * 0.14, COLORS.text);
  }

  if (state.phase === 'over') {
    ctx.fillStyle = '#000000a0';
    ctx.fillRect(0, 0, width, height);
    text('Game over', cx, cy - 0.66 * u, u * 0.14, COLORS.text);
    text(`Score ${state.score}   Best ${state.best}`, cx, cy - 0.46 * u, u * 0.08, COLORS.text);
    ctx.globalAlpha = state.overFor >= RESTART_DELAY ? 1 : 0.4;
    ctx.fillStyle = COLORS.button;
    ctx.beginPath();
    ctx.roundRect(cx - 0.45 * u, cy - 0.32 * u, 0.9 * u, 0.24 * u, 0.12 * u);
    ctx.fill();
    text('Play again', cx, cy - 0.2 * u, u * 0.09, COLORS.buttonText);
    ctx.globalAlpha = 1;
  }
}

// Browsers keep audio locked until a user gesture, so every input retries.
// A touch counts as a gesture only when it ends, so pointerup retries too.
window.addEventListener('pointerup', syncAudio);
canvas.addEventListener('pointerdown', (e) => { e.preventDefault(); syncAudio(); press(); });
window.addEventListener('keydown', (e) => {
  syncAudio();
  if (e.code !== 'Space') return;
  e.preventDefault();
  if (!e.repeat) press();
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
  Promise.all([spritesReady, loaded]).then(() => yt.game.gameReady(), (err) => console.error('sprites failed to load', err));
}
rafId = requestAnimationFrame(frame);
