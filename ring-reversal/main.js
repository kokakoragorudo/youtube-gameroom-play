'use strict';

const canvas = document.getElementById('game');
const ctx = canvas.getContext('2d');
const yt = window.ytgame && window.ytgame.IN_PLAYABLES_ENV ? window.ytgame : null;

// Lengths are in units of half the shorter screen side, measured from the
// screen center, so a resize or any aspect ratio keeps the game state.
const ORBIT = 0.55;
const PLAYER_R = 0.06;
const CORE_R = 0.12;
const SPAWN_R = 1.25;
const RESTART_DELAY = 0.6;

const COLORS = {
  bg: '#141826',
  orbit: '#ffffff26',
  player: '#4fd1ff',
  core: '#ffcc33',
  block: '#ff5a6e',
  text: '#ffffff',
  button: '#4fd1ff',
  buttonText: '#141826',
};

// phase: 'title' -> 'playing' -> 'over' -> 'playing' ...
const state = {
  phase: 'title',
  angle: -Math.PI / 2,
  dir: 1,
  blocks: [],
  score: 0,
  best: 0,
  spawnIn: 0,
  overFor: 0,
  pulse: 0,
};
const view = { width: 0, height: 0, paused: false };

// ZzFX parameter lists: volume, randomness, frequency, attack, sustain,
// release, shape, shapeCurve, slide, deltaSlide, pitchJump, pitchJumpTime,
// repeatTime, noise.
const SOUNDS = {
  start: [.5, 0, 330, .02, .08, .12, 0, 1, 8],
  turn: [.25, .05, 620, 0, .01, .04, 1, 2],
  score: [.5, .05, 1100, 0, .04, .2, 1, 1, 0, 0, 500, .05],
  over: [.7, 0, 200, 0, .08, .45, 2, 1.5, -.6, 0, 0, 0, 0, .6],
};

// Only effects live here; playtests snapshot `state` and must not see them.
// Positions and speeds use the same units as the constants above.
const MAX_PARTICLES = 200;
const fx = { particles: [], shake: 0, flash: 0 };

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

function burst(x, y, count, speed, size, colors) {
  for (let i = 0; i < count && fx.particles.length < MAX_PARTICLES; i++) {
    const a = Math.random() * Math.PI * 2;
    const v = speed * (0.4 + Math.random() * 0.6);
    const life = 0.35 + Math.random() * 0.35;
    fx.particles.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, life, max: life, size, color: colors[i % colors.length] });
  }
}

function updateFx(dt) {
  for (const p of fx.particles) {
    p.x += p.vx * dt;
    p.y += p.vy * dt;
    p.vx *= 1 - 3 * dt;
    p.vy *= 1 - 3 * dt;
    p.life -= dt;
  }
  fx.particles = fx.particles.filter((p) => p.life > 0);
  fx.shake = Math.max(0, fx.shake - dt * 0.12);
  fx.flash = Math.max(0, fx.flash - dt * 2.5);
}

// Every difficulty knob grows with score and stops at a cap.
function difficulty(score) {
  return {
    blockSpeed: Math.min(0.45 + 0.02 * score, 1.1),
    spawnEvery: Math.max(1.1 - 0.025 * score, 0.38),
    orbitSpeed: Math.min(2.2 + 0.02 * score, 3.2),
  };
}

function startRun() {
  state.phase = 'playing';
  state.angle = -Math.PI / 2;
  state.dir = 1;
  state.blocks = [];
  state.score = 0;
  state.spawnIn = 0.8;
  state.pulse = 0;
  sfx('start');
}

function press() {
  if (view.paused) return;
  if (state.phase === 'title') startRun();
  else if (state.phase === 'playing') {
    state.dir = -state.dir;
    sfx('turn');
    burst(Math.cos(state.angle) * ORBIT, Math.sin(state.angle) * ORBIT, 6, 0.5, 0.012, [COLORS.player]);
  }
  else if (state.overFor >= RESTART_DELAY) startRun();
}

function spawnBlock(d) {
  state.blocks.push({
    angle: Math.random() * Math.PI * 2,
    r: SPAWN_R,
    speed: d.blockSpeed * (0.85 + Math.random() * 0.3),
    half: 0.05 + Math.random() * 0.03,
    spin: Math.random() * Math.PI,
  });
}

function update(dt) {
  updateFx(dt);
  state.pulse = Math.max(0, state.pulse - dt * 3);
  if (state.phase === 'over') { state.overFor += dt; return; }
  if (state.phase !== 'playing') { state.angle += dt * 0.8; return; }

  const d = difficulty(state.score);
  state.angle += state.dir * d.orbitSpeed * dt;
  state.spawnIn -= dt;
  if (state.spawnIn <= 0) {
    spawnBlock(d);
    state.spawnIn += d.spawnEvery;
  }

  const px = Math.cos(state.angle) * ORBIT;
  const py = Math.sin(state.angle) * ORBIT;
  for (const b of state.blocks) {
    b.r -= b.speed * dt;
    b.spin += dt * 2;
    if (Math.hypot(Math.cos(b.angle) * b.r - px, Math.sin(b.angle) * b.r - py) < b.half + PLAYER_R * 0.85) {
      state.phase = 'over';
      state.overFor = 0;
      sfx('over');
      burst(px, py, 40, 1.6, 0.02, [COLORS.player, COLORS.block, COLORS.text]);
      fx.shake = 0.04;
      fx.flash = 1;
      if (state.score > state.best) {
        state.best = state.score;
        saveBest();
      }
      return;
    }
  }
  const before = state.blocks.length;
  state.blocks = state.blocks.filter((b) => b.r > CORE_R);
  if (state.blocks.length < before) {
    state.score += before - state.blocks.length;
    state.pulse = 1;
    sfx('score');
    burst(0, 0, 18, 1.8, 0.018, [COLORS.core]);
  }
}

function resize() {
  const dpr = window.devicePixelRatio || 1;
  view.width = canvas.clientWidth;
  view.height = canvas.clientHeight;
  canvas.width = Math.round(view.width * dpr);
  canvas.height = Math.round(view.height * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
}

function circle(x, y, r, color) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fill();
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
  const u = Math.min(width, height) / 2;
  const cx = width / 2;
  const cy = height / 2;

  ctx.fillStyle = COLORS.bg;
  ctx.fillRect(0, 0, width, height);

  ctx.save();
  if (fx.shake > 0) ctx.translate((Math.random() * 2 - 1) * fx.shake * u, (Math.random() * 2 - 1) * fx.shake * u);

  ctx.strokeStyle = COLORS.orbit;
  ctx.lineWidth = Math.max(2, u * 0.01);
  ctx.beginPath();
  ctx.arc(cx, cy, ORBIT * u, 0, Math.PI * 2);
  ctx.stroke();

  circle(cx, cy, CORE_R * u * (1 + state.pulse * 0.25), COLORS.core);

  ctx.fillStyle = COLORS.block;
  for (const b of state.blocks) {
    const s = b.half * u;
    ctx.save();
    ctx.globalAlpha = Math.min(1, (SPAWN_R - b.r) * 4);
    ctx.translate(cx + Math.cos(b.angle) * b.r * u, cy + Math.sin(b.angle) * b.r * u);
    ctx.rotate(b.spin);
    ctx.fillRect(-s, -s, s * 2, s * 2);
    ctx.restore();
  }

  circle(cx + Math.cos(state.angle) * ORBIT * u, cy + Math.sin(state.angle) * ORBIT * u, PLAYER_R * u, COLORS.player);

  for (const p of fx.particles) {
    ctx.globalAlpha = p.life / p.max;
    circle(cx + p.x * u, cy + p.y * u, p.size * u, p.color);
  }
  ctx.restore();

  if (state.phase === 'title') {
    if (state.best > 0) text(`Best ${state.best}`, cx, Math.max(u * 0.12, cy - 0.85 * u), u * 0.09, COLORS.text);
    text('Tap, click, or press Space', cx, cy + 0.8 * u, u * 0.09, COLORS.text);
    text('to start and to turn around', cx, cy + 0.92 * u, u * 0.07, COLORS.text);
  } else {
    text(String(state.score), cx, Math.max(u * 0.12, cy - 0.85 * u), u * 0.14, COLORS.text);
  }

  if (state.phase === 'over') {
    ctx.fillStyle = '#000000a0';
    ctx.fillRect(0, 0, width, height);
    text('Game over', cx, cy - 0.38 * u, u * 0.14, COLORS.text);
    text(`Score ${state.score}   Best ${state.best}`, cx, cy - 0.16 * u, u * 0.08, COLORS.text);
    ctx.globalAlpha = state.overFor >= RESTART_DELAY ? 1 : 0.4;
    ctx.fillStyle = COLORS.button;
    ctx.beginPath();
    ctx.roundRect(cx - 0.45 * u, cy + 0.08 * u, 0.9 * u, 0.24 * u, 0.12 * u);
    ctx.fill();
    text('Play again', cx, cy + 0.2 * u, u * 0.09, COLORS.buttonText);
    ctx.globalAlpha = 1;
  }

  if (fx.flash > 0) {
    ctx.globalAlpha = fx.flash * 0.45;
    ctx.fillStyle = COLORS.block;
    ctx.fillRect(0, 0, width, height);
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
// about 80 ms. Loading it after the load event keeps that off the first frame,
// and the Test Suite resets its checks when the frame's load event comes after
// gameReady.
window.addEventListener('load', () => {
  const script = document.createElement('script');
  script.src = 'zzfx.js';
  script.onload = syncAudio;
  document.body.append(script);
});

window.addEventListener('resize', () => { resize(); draw(); });
resize();
draw();
if (yt) {
  yt.game.firstFrameReady();
  loaded.then(() => yt.game.gameReady());
}
rafId = requestAnimationFrame(frame);
