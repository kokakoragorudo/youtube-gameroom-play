'use strict';

const canvas = document.getElementById('game');
const ctx = canvas.getContext('2d');
const yt = window.ytgame && window.ytgame.IN_PLAYABLES_ENV ? window.ytgame : null;
const { Vec2, Box, World, RevoluteJoint } = planck;

// Lengths are meters, y up, water surface at y = 0, x = 0 at the raft's pivot.
const SPRING = 250;
const DAMPING = 80;
const FRICTION = 0.4;
const TILT_LIMIT = 0.45;
const DROP_ABOVE = 3;
const LOST_Y = -1.6;
const RAFT_HALF = 3;
const RAFT_HALF_THICK = 0.25;
const AIM_LIMIT = RAFT_HALF + 0.3;
const STEP = 1 / 60;
const MAX_STEPS = 5;
const RESTART_DELAY = 0.6;
const VIEW_WIDTH = 9;
const WATER_BELOW = 2.5;
const MIN_VIEW_TOP = 11;
const VIEW_MARGIN = 2.5;
// The wave is a sine torque on the raft; its strength grows with the score.
const WAVE_PERIOD = 2.8;
const WAVE_PER_POINT = 3;
const WAVE_MAX = 45;
const WAVE_K = (2 * Math.PI) / 10; // drawn wavelength of 10

const CARGO = {
  crate: { w: 1.0, h: 1.0, density: 1.0 },
  plank: { w: 2.2, h: 0.4, density: 0.8 },
  lantern: { w: 0.6, h: 0.9, density: 0.35 },
  pot: { w: 0.9, h: 0.7, density: 3.0 },
};
const KINDS = Object.keys(CARGO);

// Meters per art pixel. Every sprite is its physics size divided by this, so
// the picture is the collision box.
const ART_PX = 0.1;

// sprites.png is one row, packed left to right in this order with no gaps, each
// top-aligned at y = 0. The order and the sizes must match sprites.mjs.
const SPRITE_SIZES = [
  ['raft', RAFT_HALF * 2, RAFT_HALF_THICK * 2],
  ...KINDS.map((kind) => [kind, CARGO[kind].w, CARGO[kind].h]),
];
const SPRITES = {};
{
  let x = 0;
  for (const [name, w, h] of SPRITE_SIZES) {
    SPRITES[name] = { x, w: Math.round(w / ART_PX), h: Math.round(h / ART_PX) };
    x += SPRITES[name].w;
  }
}
const sprites = new Image();
sprites.src = 'sprites.png';
const spritesReady = sprites.decode();
let spritesLoaded = false;
spritesReady.then(() => { spritesLoaded = true; }, () => {});

const COLORS = {
  skyTop: '#070c22',
  skyBottom: '#1b2a5a',
  glow: '#ffd98a',
  water: 'rgba(20, 70, 120, 0.55)',
  waterLine: 'rgba(140, 200, 255, 0.7)',
  text: '#ffffff',
  textDim: '#aab6e0',
};

// Fixed lantern lights in the sky, as fractions of the screen.
const LIGHTS = [
  [0.12, 0.12, 3], [0.3, 0.2, 2], [0.55, 0.1, 2.5], [0.78, 0.18, 3], [0.9, 0.08, 2],
  [0.2, 0.35, 2], [0.65, 0.3, 3], [0.45, 0.4, 2], [0.85, 0.42, 2.5], [0.08, 0.5, 2],
];

// ZzFX parameter lists: volume, randomness, frequency, attack, sustain,
// release, shape, shapeCurve, slide, deltaSlide, pitchJump, pitchJumpTime,
// repeatTime, noise. Randomness stays 0 so every loop sounds the same. Every
// sound has its own length, which the playtest uses to tell them apart.
const SOUNDS = {
  start: [.5, 0, 440, .02, .1, .15, 0, 1, 0, 0, 200, .06],
  drop: [.3, 0, 180, 0, .03, .1, 0, 1, -8],
  splash: [.7, .05, 500, .02, .15, .45, 0, 1, -2, 0, 0, 0, 0, 5],
};
// One landing sound per cargo kind.
const LAND = {
  crate: [.7, 0, 90, 0, .02, .14, 0, 1, -6, 0, 0, 0, 0, .2],       // woody thunk
  plank: [.45, 0, 700, 0, .01, .05, 2, 1, -3, 0, 0, 0, 0, .4],     // clack
  lantern: [.3, 0, 2000, 0, .005, .03, 0, 1, 0, 0, 300, .01],      // light paper tick
  pot: [.6, 0, 300, 0, .03, .35, 3, 1.5, 0, 0, 120, .01],          // heavy metallic clank
};
Object.assign(SOUNDS, Object.fromEntries(KINDS.map((kind) => [`land-${kind}`, LAND[kind]])));

// ZzFXM song: [instruments, patterns, order, bpm]. Patterns are
// [instrument, pan, ...notes]: note 12 is the instrument's base frequency, each
// step is a semitone, 0 holds, and each note is a 16th. A minor pentatonic.
const SONG = (() => {
  const instruments = [
    [.45, 0, 55, .03, .25, .4, 0],          // soft bass: sine, A1 at note 12
    [.3, 0, 220, .005, .05, .5, 1, 1],      // koto-like pluck: triangle, A3 at note 12
    [.08, 0, 4000, 0, .004, .02, 4, 1],     // light percussion tick
  ];
  const tick = [0, 0, 0, 0, 12, 0, 0, 0, 0, 0, 0, 0, 12, 0, 0, 0];
  const bar = (bass, pluck) => [
    [0, 0, ...bass],
    [1, .25, ...pluck],
    [2, -.3, ...tick],
  ];
  const patterns = [
    // A
    bar([12, 0, 0, 0, 0, 0, 0, 0, 19, 0, 0, 0, 0, 0, 0, 0],
      [24, 0, 0, 0, 0, 0, 27, 0, 29, 0, 0, 0, 27, 0, 0, 0]),
    // D
    bar([17, 0, 0, 0, 0, 0, 0, 0, 24, 0, 0, 0, 0, 0, 0, 0],
      [29, 0, 0, 0, 27, 0, 0, 0, 24, 0, 0, 0, 0, 0, 22, 0]),
    // E to A
    bar([19, 0, 0, 0, 0, 0, 0, 0, 12, 0, 0, 0, 0, 0, 0, 0],
      [31, 0, 0, 0, 0, 0, 34, 0, 31, 0, 0, 0, 29, 0, 0, 0]),
  ];
  return [instruments, patterns, [0, 1, 0, 2], 85]; // 4 bars of about 2.8 s
})();

let audioOn = yt ? yt.system.isAudioEnabled() : true;
let audioCtx = null;
let ZZFX = null; // set once zzfx.js has loaded

// The single gate for sound: YouTube's audio setting and the pause state.
// One context suspend covers the BGM and any later sound effects.
function syncAudio() {
  if (!audioCtx) return;
  if (audioOn && !view.paused) audioCtx.resume();
  else audioCtx.suspend();
}

function sfx(name) {
  if (audioOn && !view.paused && ZZFX) ZZFX.play(...SOUNDS[name]);
}

// phase: 'title' -> 'playing' -> 'over' -> 'playing' ...
// falling is the piece that has not touched anything yet, or null.
const state = {
  phase: 'title', score: 0, best: 0, newBest: false, overFor: 0, aimX: 0, aiming: false,
  next: null, bag: [], pieces: [], falling: null, waveT: 0,
};
const view = { width: 0, height: 0, dpr: 1, scale: 1, t: 0, paused: false };

let world = null;
let raft = null;
const waveTorque = () => Math.min(WAVE_MAX, WAVE_PER_POINT * state.score) * Math.sin((2 * Math.PI * state.waveT) / WAVE_PERIOD);

function pullKind() {
  if (!state.bag.length) {
    state.bag = KINDS.slice();
    for (let i = state.bag.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [state.bag[i], state.bag[j]] = [state.bag[j], state.bag[i]];
    }
  }
  return state.bag.pop();
}

function buildWorld() {
  world = new World({ gravity: Vec2(0, -10) });
  const anchor = world.createBody();
  raft = world.createBody({ type: 'dynamic', position: Vec2(0, 0) });
  raft.createFixture(Box(RAFT_HALF, RAFT_HALF_THICK), { density: 2, friction: FRICTION });
  raft.setUserData('raft');
  world.createJoint(RevoluteJoint({ enableLimit: true, lowerAngle: -TILT_LIMIT, upperAngle: TILT_LIMIT }, anchor, raft, Vec2(0, 0)));
  world.on('begin-contact', (contact) => {
    const falling = state.falling;
    if (!falling) return;
    const a = contact.getFixtureA().getBody();
    const b = contact.getFixtureB().getBody();
    if (a !== falling.body && b !== falling.body) return;
    falling.landed = true;
    state.falling = null;
    if (state.phase === 'playing') {
      state.score += 1;
      sfx(`land-${falling.kind}`);
    }
  });
}

function startRun() {
  buildWorld();
  state.phase = 'playing';
  state.score = 0;
  state.newBest = false;
  state.overFor = 0;
  state.aimX = 0;
  state.aiming = false;
  state.pieces = [];
  state.falling = null;
  state.waveT = 0;
  state.bag = [];
  state.next = pullKind();
  sfx('start');
}

function pieceExtentY(piece) {
  const spec = CARGO[piece.kind];
  const a = piece.body.getAngle();
  return Math.abs(Math.cos(a)) * spec.h / 2 + Math.abs(Math.sin(a)) * spec.w / 2;
}

function stackTop() {
  let top = RAFT_HALF_THICK;
  for (const p of state.pieces) {
    if (p.landed) top = Math.max(top, p.body.getPosition().y + pieceExtentY(p));
  }
  return top;
}

function drop() {
  if (state.phase !== 'playing' || state.falling) return;
  const kind = state.next;
  const spec = CARGO[kind];
  const body = world.createBody({ type: 'dynamic', position: Vec2(state.aimX, stackTop() + DROP_ABOVE) });
  body.createFixture(Box(spec.w / 2, spec.h / 2), { density: spec.density, friction: FRICTION });
  const piece = { kind, body, landed: false };
  state.pieces.push(piece);
  state.falling = piece;
  state.next = pullKind();
  sfx('drop');
}

function stepWorld() {
  const angle = raft.getAngle();
  raft.applyTorque(-SPRING * angle - DAMPING * raft.getAngularVelocity() + waveTorque(), true);
  world.step(STEP);
  state.waveT += STEP;
  if (state.phase !== 'playing') return;
  if (state.pieces.some((p) => p.body.getPosition().y < LOST_Y)) {
    state.phase = 'over';
    state.overFor = 0;
    state.aiming = false;
    sfx('splash');
    if (state.score > state.best) {
      state.best = state.score;
      state.newBest = true;
      saveBest();
    }
  }
}

let acc = 0;
function update(dt) {
  view.t += dt;
  if (state.phase !== 'title') {
    acc += dt;
    let n = 0;
    while (acc >= STEP && n < MAX_STEPS) {
      stepWorld();
      acc -= STEP;
      n++;
    }
    if (n === MAX_STEPS) acc = 0;
  }
  if (state.phase === 'over') state.overFor += dt;
  const target = targetScale();
  view.scale += (target - view.scale) * Math.min(1, dt * 4);
}

function viewTop() {
  return Math.max(MIN_VIEW_TOP, stackTop() + DROP_ABOVE + VIEW_MARGIN);
}

function targetScale() {
  return Math.min(view.width / VIEW_WIDTH, view.height / (viewTop() + WATER_BELOW));
}

function resize() {
  view.width = window.innerWidth;
  view.height = window.innerHeight;
  view.dpr = window.devicePixelRatio || 1;
  canvas.width = Math.round(view.width * view.dpr);
  canvas.height = Math.round(view.height * view.dpr);
  ctx.imageSmoothingEnabled = false; // resizing the canvas resets it
  view.scale = targetScale();
}

const sx = (x) => view.width / 2 + x * view.scale;
const sy = (y) => view.height - (y + WATER_BELOW) * view.scale;
const worldX = (px) => Math.max(-AIM_LIMIT, Math.min(AIM_LIMIT, (px - view.width / 2) / view.scale));

// Draws a sprite centered on (x, y) meters, turned by `angle` radians.
function drawSprite(name, x, y, angle) {
  const src = SPRITES[name];
  const pw = src.w * ART_PX * view.scale;
  const ph = src.h * ART_PX * view.scale;
  ctx.save();
  ctx.translate(sx(x), sy(y));
  ctx.rotate(-angle);
  ctx.drawImage(sprites, src.x, 0, src.w, src.h, -pw / 2, -ph / 2, pw, ph);
  ctx.restore();
}

function drawText(text, x, y, size, color, weight = '700') {
  ctx.fillStyle = color;
  ctx.font = `${weight} ${size}px system-ui, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, x, y);
}

function draw() {
  const { width, height } = view;
  ctx.setTransform(view.dpr, 0, 0, view.dpr, 0, 0);
  const sky = ctx.createLinearGradient(0, 0, 0, height);
  sky.addColorStop(0, COLORS.skyTop);
  sky.addColorStop(1, COLORS.skyBottom);
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = COLORS.glow;
  for (const [fx, fy, r] of LIGHTS) {
    const flicker = 0.55 + 0.35 * Math.sin(view.t * 2 + fx * 20);
    ctx.globalAlpha = flicker;
    ctx.beginPath();
    ctx.arc(fx * width, fy * height, r, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalAlpha = 1;

  if (spritesLoaded) {
    const raftAngle = state.phase === 'title' ? 0.04 * Math.sin(view.t * 1.3) : raft.getAngle();
    drawSprite('raft', 0, 0, raftAngle);
    for (const p of state.pieces) {
      const pos = p.body.getPosition();
      drawSprite(p.kind, pos.x, pos.y, p.body.getAngle());
    }
    if (state.phase === 'playing' && !state.falling) {
      ctx.globalAlpha = 0.45;
      drawSprite(state.next, state.aimX, stackTop() + DROP_ABOVE, 0);
      ctx.globalAlpha = 1;
    }
  }

  // A standing wave whose slope at the pivot is the tilt the wave torque holds
  // the raft at, so the raft rides the drawn water.
  const crest = waveTorque() / (SPRING * WAVE_K);
  const surface = new Path2D();
  for (let px = 0; px <= width + 8; px += 8) {
    surface.lineTo(px, sy(crest * Math.sin(WAVE_K * (px - width / 2) / view.scale)));
  }
  const body = new Path2D(surface);
  body.lineTo(width, height);
  body.lineTo(0, height);
  ctx.fillStyle = COLORS.water;
  ctx.fill(body);
  ctx.strokeStyle = COLORS.waterLine;
  ctx.lineWidth = 2;
  ctx.stroke(surface);

  const unit = Math.min(width, height);
  if (state.phase !== 'title') {
    drawText(String(state.score), width / 2, unit * 0.1, unit * 0.12, COLORS.text);
  }
  if (state.phase === 'playing') {
    const spec = CARGO[state.next];
    const k = Math.min(1, (unit * 0.1) / (Math.max(spec.w, spec.h) * view.scale));
    const px = width - unit * 0.14;
    const py = unit * 0.12;
    ctx.save();
    ctx.translate(px, py);
    ctx.scale(k, k);
    ctx.translate(-sx(0), -sy(0));
    if (spritesLoaded) drawSprite(state.next, 0, 0, 0);
    ctx.restore();
    drawText('NEXT', px, py - unit * 0.08, unit * 0.035, COLORS.textDim);
  }
  if (state.phase === 'title') {
    drawText('Tipsy Raft', width / 2, height * 0.3, unit * 0.14, COLORS.text);
    drawText('Drag to aim, lift to drop', width / 2, height * 0.3 + unit * 0.13, unit * 0.05, COLORS.text);
    drawText('Keep the raft level', width / 2, height * 0.3 + unit * 0.2, unit * 0.05, COLORS.textDim);
    drawText('Tap to start', width / 2, height * 0.3 + unit * 0.29, unit * 0.06, COLORS.glow);
    if (state.best > 0) drawText(`Best ${state.best}`, width / 2, height * 0.3 + unit * 0.37, unit * 0.05, COLORS.textDim);
  }
  if (state.phase === 'over') {
    drawText('Game Over', width / 2, height * 0.28, unit * 0.12, COLORS.text);
    drawText(`Score ${state.score} · Best ${state.best}`, width / 2, height * 0.28 + unit * 0.1, unit * 0.06, COLORS.text);
    if (state.newBest) drawText('New best!', width / 2, height * 0.28 + unit * 0.17, unit * 0.06, COLORS.glow);
    if (state.overFor >= RESTART_DELAY) drawText('Tap to play again', width / 2, height * 0.28 + unit * 0.24, unit * 0.06, COLORS.glow);
  }
}

// Returns true when the input only started a run, so it must not also drop.
function startInput() {
  if (state.phase === 'title' || (state.phase === 'over' && state.overFor >= RESTART_DELAY)) {
    startRun();
    return true;
  }
  return state.phase === 'over';
}

// Browsers keep audio locked until a user gesture, so every input retries.
// A touch counts as a gesture only when it ends, so pointerup retries too.
canvas.addEventListener('pointerdown', (e) => {
  e.preventDefault();
  syncAudio();
  if (view.paused || startInput()) return;
  state.aiming = true;
  state.aimX = worldX(e.clientX);
});
canvas.addEventListener('pointermove', (e) => {
  if (view.paused) return;
  if (e.pointerType === 'mouse' || state.aiming) state.aimX = worldX(e.clientX);
});
window.addEventListener('pointerup', (e) => {
  syncAudio();
  if (view.paused || !state.aiming) return;
  state.aiming = false;
  state.aimX = worldX(e.clientX);
  drop();
});
window.addEventListener('pointercancel', () => { state.aiming = false; });
window.addEventListener('keydown', (e) => {
  syncAudio();
  if (e.code !== 'Space') return;
  e.preventDefault();
  if (e.repeat || view.paused) return;
  if (!startInput()) drop();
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

// ZzFX creates its AudioContext as it loads, which holds the main thread for
// about 80 ms, so it loads after the load event and stays off the first frame.
// zzfxm.js is a classic script that reads the globals zzfxG and zzfxR.
window.addEventListener('load', async () => {
  try {
    const mod = await import('./zzfx.js');
    window.zzfxG = (...params) => mod.ZZFX.buildSamples(...params);
    window.zzfxR = mod.ZZFX.sampleRate;
    await new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = 'zzfxm.js';
      script.onload = resolve;
      script.onerror = () => reject(new Error('zzfxm.js failed to load'));
      document.body.append(script);
    });
    audioCtx = mod.ZZFX.audioContext;
    ZZFX = mod.ZZFX;
    // Decide the context state first so a disabled or paused game never sounds.
    syncAudio();
    ZZFX.playSamples(zzfxM(...SONG), 1, 1, 0, true);
  } catch (err) {
    console.error('BGM failed to start', err);
  }
});

window.addEventListener('resize', () => { resize(); draw(); });
buildWorld();
resize();
draw();
if (yt) {
  yt.game.firstFrameReady();
  Promise.all([spritesReady, loaded]).then(() => yt.game.gameReady(), (err) => console.error('sprites failed to load', err));
}
rafId = requestAnimationFrame(frame);
