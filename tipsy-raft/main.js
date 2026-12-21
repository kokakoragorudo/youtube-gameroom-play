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

// ZzFX parameter lists: volume, randomness, frequency, attack, sustain,
// release, shape, shapeCurve, slide, deltaSlide, pitchJump, pitchJumpTime,
// repeatTime, noise.
const SOUNDS = {
  land: [.6, .05, 110, 0, .02, .12, 2, 1.5, -3, 0, 0, 0, 0, .4],
  splash: [.7, .05, 500, .02, .15, .45, 0, 1, -2, 0, 0, 0, 0, 5],
};

const CARGO = {
  crate: { w: 1.0, h: 1.0, density: 1.0, color: '#c98a4b', edge: '#7a4a1e' },
  plank: { w: 2.2, h: 0.35, density: 0.8, color: '#b9a06a', edge: '#6e5a2c' },
  lantern: { w: 0.6, h: 0.9, density: 0.35, color: '#e8554e', edge: '#8c1f24' },
  pot: { w: 0.9, h: 0.7, density: 3.0, color: '#5b6275', edge: '#2a2f3d' },
};
const KINDS = Object.keys(CARGO);

const COLORS = {
  skyTop: '#070c22',
  skyBottom: '#1b2a5a',
  glow: '#ffd98a',
  raft: '#8a5a2e',
  raftEdge: '#4d2f14',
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

// phase: 'title' -> 'playing' -> 'over' -> 'playing' ...
// falling is the piece that has not touched anything yet, or null.
const state = {
  phase: 'title', score: 0, best: 0, overFor: 0, aimX: 0, aiming: false,
  next: null, bag: [], pieces: [], falling: null, waveT: 0,
};
const view = { width: 0, height: 0, dpr: 1, scale: 1, t: 0, paused: false };

let world = null;
let raft = null;
let audioOn = yt ? yt.system.isAudioEnabled() : true;

// The single gate for sound: YouTube's audio setting and the pause state.
// zzfx and zzfxX exist only once zzfx.js has loaded.
function sfx(name) {
  if (audioOn && !view.paused && typeof zzfx === 'function') zzfx(...SOUNDS[name]);
}

// zzfx() queues a sound even on a suspended context, so the context must also
// stop whenever sfx() would refuse to play.
function syncAudio() {
  if (typeof zzfxX !== 'object') return;
  if (audioOn && !view.paused) zzfxX.resume();
  else zzfxX.suspend();
}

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
    sfx('land');
    if (state.phase === 'playing') state.score += 1;
  });
}

function startRun() {
  buildWorld();
  state.phase = 'playing';
  state.score = 0;
  state.overFor = 0;
  state.aimX = 0;
  state.aiming = false;
  state.pieces = [];
  state.falling = null;
  state.waveT = 0;
  state.bag = [];
  state.next = pullKind();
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
}

function stepWorld() {
  const angle = raft.getAngle();
  raft.applyTorque(-SPRING * angle - DAMPING * raft.getAngularVelocity() + waveTorque(), true);
  world.step(STEP);
  state.waveT += STEP;
  if (state.phase !== 'playing') return;
  if (state.pieces.some((p) => p.body.getPosition().y < LOST_Y)) {
    sfx('splash');
    state.phase = 'over';
    state.overFor = 0;
    state.aiming = false;
    state.best = Math.max(state.best, state.score);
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
  view.scale = targetScale();
}

const sx = (x) => view.width / 2 + x * view.scale;
const sy = (y) => view.height - (y + WATER_BELOW) * view.scale;
const worldX = (px) => Math.max(-AIM_LIMIT, Math.min(AIM_LIMIT, (px - view.width / 2) / view.scale));

function rect(x, y, w, h, angle, fill, stroke) {
  ctx.save();
  ctx.translate(sx(x), sy(y));
  ctx.rotate(-angle);
  const pw = w * view.scale;
  const ph = h * view.scale;
  ctx.fillStyle = fill;
  ctx.fillRect(-pw / 2, -ph / 2, pw, ph);
  if (stroke) {
    ctx.strokeStyle = stroke;
    ctx.lineWidth = Math.max(1.5, view.scale * 0.06);
    ctx.strokeRect(-pw / 2, -ph / 2, pw, ph);
  }
  ctx.restore();
}

function drawKind(kind, x, y, angle) {
  const spec = CARGO[kind];
  rect(x, y, spec.w, spec.h, angle, spec.color, spec.edge);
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

  const raftAngle = state.phase === 'title' ? 0.04 * Math.sin(view.t * 1.3) : raft.getAngle();
  rect(0, 0, RAFT_HALF * 2, RAFT_HALF_THICK * 2, raftAngle, COLORS.raft, COLORS.raftEdge);
  for (const p of state.pieces) {
    const pos = p.body.getPosition();
    drawKind(p.kind, pos.x, pos.y, p.body.getAngle());
  }
  if (state.phase === 'playing' && !state.falling) {
    ctx.globalAlpha = 0.45;
    drawKind(state.next, state.aimX, stackTop() + DROP_ABOVE, 0);
    ctx.globalAlpha = 1;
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
    drawKind(state.next, 0, 0, 0);
    ctx.restore();
    drawText('NEXT', px, py - unit * 0.08, unit * 0.035, COLORS.textDim);
  }
  if (state.phase === 'title') {
    drawText('Tipsy Raft', width / 2, height * 0.3, unit * 0.14, COLORS.text);
    drawText('Tap to start', width / 2, height * 0.38, unit * 0.06, COLORS.glow);
  }
  if (state.phase === 'over') {
    drawText('Game Over', width / 2, height * 0.28, unit * 0.12, COLORS.text);
    drawText(`Score ${state.score} · Best ${state.best}`, width / 2, height * 0.36, unit * 0.06, COLORS.text);
    if (state.overFor >= RESTART_DELAY) drawText('Tap to play again', width / 2, height * 0.43, unit * 0.06, COLORS.glow);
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
  if (startInput()) return;
  state.aiming = true;
  state.aimX = worldX(e.clientX);
});
canvas.addEventListener('pointermove', (e) => {
  if (e.pointerType === 'mouse' || state.aiming) state.aimX = worldX(e.clientX);
});
window.addEventListener('pointerup', (e) => {
  syncAudio();
  if (!state.aiming) return;
  state.aiming = false;
  state.aimX = worldX(e.clientX);
  drop();
});
window.addEventListener('pointercancel', () => { state.aiming = false; });
window.addEventListener('keydown', (e) => {
  syncAudio();
  if (e.code !== 'Space') return;
  e.preventDefault();
  if (e.repeat) return;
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

// ZzFX creates its AudioContext as it loads, which holds the main thread for
// about 80 ms, so it loads after the load event and stays off the first frame.
window.addEventListener('load', () => {
  const script = document.createElement('script');
  script.src = 'zzfx.js';
  script.onload = syncAudio;
  document.body.append(script);
});

window.addEventListener('resize', () => { resize(); draw(); });
buildWorld();
resize();
draw();
if (yt) {
  yt.game.firstFrameReady();
  yt.game.gameReady();
}
rafId = requestAnimationFrame(frame);
