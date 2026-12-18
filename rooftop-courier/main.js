'use strict';

const canvas = document.getElementById('game');
const ctx = canvas.getContext('2d');
const yt = window.ytgame && window.ytgame.IN_PLAYABLES_ENV ? window.ytgame : null;

// Frame indexes into sprites.png, left to right. The order matches sprites.mjs.
const SHEET = {
  src: 'sprites.png',
  tile: 16,
  frames: { run0: 0, run1: 1, jump: 2, hit: 3, chimneyLow: 4, chimneyHigh: 5, roof: 6, letter: 7 },
  run: [0, 1],
};
const sprites = new Image();
sprites.src = SHEET.src;
const spritesReady = sprites.decode();

// Lengths are in world units: half the shorter screen side, rounded so one art
// pixel is a whole number of device pixels (see layout). x is measured from the
// screen center and y is the height above the roof, so a resize or any aspect
// ratio keeps the game state. vy is the vertical speed, t the elapsed time that
// drives animation, and scroll the distance the background has moved.
const GRAVITY = 5.5;
const JUMP_SPEED = 2.6;
const AIR_TIME = (2 * JUMP_SPEED) / GRAVITY;
const RUN_FPS = 10;
const ROOF_Y = 0.55; // roof top, below the screen center
const HEDGEHOG_SIZE = 0.42;
const HEDGEHOG_X = -0.35;
const ART_PX = HEDGEHOG_SIZE / 16; // world units per art pixel
const RESTART_DELAY = 0.6;
const SPAWN_MARGIN = 0.9; // chimneys appear this far past the screen edge; room for a letter 0.55 behind one
const HIGH_FROM_SCORE = 1;
const HIGH_CHANCE = 0.5;
const LETTER_CHANCE = 0.5; // per chimney
const LETTER_Y = 0.72; // pickup tile bottom, high enough that only a jump reaches it
const LETTER_DX = [0.4, 0.55]; // distance from the chimney center, before or after it
const LETTER_POINTS = 2;

// Art pixels. The hedgehog's collision box sits inside its 16x16 tile, and its
// tile sinks one art pixel into the roof so the feet touch the roof line.
const HITBOX = { x: 3, y: 4, w: 10, h: 11 };
const SINK = 1;
const CHIMNEYS = {
  low: { frame: 'chimneyLow', w: 10, h: 8 },
  high: { frame: 'chimneyHigh', w: 10, h: 12 },
};

// World units per second; the cap keeps a high chimney clearable.
const speedAt = (passed) => Math.min(1.3 + 0.04 * passed, 2.1);

const COLORS = {
  sky: '#0b1026',
  far: '#161d3f',
  farChimney: '#12183a',
  roof: '#232b52',
  roofEdge: '#3a4476',
  chimney: '#1b2145',
  window: '#ffd98a',
  star: '#dfe6ff',
  text: '#ffffff',
  button: '#ffd25a',
  buttonText: '#0b1026',
  flash: '#ff5a6e',
  dust: '#b9c2e6',
  letter: '#ffd25a',
  hit: ['#8a5a3a', '#4a2e1e', '#d63a3a', '#ffffff'],
};

// Fixed sky positions in world units from the screen center, y up from there.
const STARS = [
  [-0.9, 0.95], [-0.5, 0.7], [-0.2, 0.9], [0.3, 0.75], [0.7, 0.95], [0.95, 0.55], [-0.75, 0.4],
  [0.05, 0.5], [0.55, 0.35], [-0.35, 0.2], [0.85, 0.15], [-1.0, 0.1], [1.0, 1.4], [-0.6, 1.5],
  [0.2, 1.3], [-0.1, 1.8], [0.6, 1.9], [-0.95, 1.1],
];

// phase: 'title' -> 'playing' -> 'over' -> 'playing' ...
// Only game state lives here; playtests snapshot it and must not see effects.
const state = { phase: 'title', y: 0, vy: 0, t: 0, scroll: 0, chimneys: [], letters: [], nextIn: 0, passed: 0, score: 0, best: 0, overFor: 0 };
const view = { width: 0, height: 0, paused: false };

// Effects only. Particles and flyers use world units (y up from the roof);
// shake is in world units and flash is 0..1.
const MAX_PARTICLES = 200;
const fx = { particles: [], flyers: [], shake: 0, flash: 0 };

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

// ZzFX parameter lists, same order as above.
const SOUNDS = {
  start: [.5, 0, 330, .02, .08, .12, 0, 1, 8],
  jump: [.35, .05, 300, 0, .04, .1, 1, 1.5, 12],
  score: [.5, .05, 1100, 0, .04, .2, 1, 1, 0, 0, 500, .05],
  letter: [.45, .05, 1500, 0, .05, .25, 0, 1, 0, 0, 700, .06],
  hit: [.7, 0, 200, 0, .08, .45, 2, 1.5, -.6, 0, 0, 0, 0, .6],
};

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

// Particle burst; half spreads over the upper half circle only (dust).
function burst(x, y, count, speed, size, colors, half) {
  for (let i = 0; i < count && fx.particles.length < MAX_PARTICLES; i++) {
    const a = Math.random() * Math.PI * (half ? 1 : 2);
    const v = speed * (0.4 + Math.random() * 0.6);
    const life = 0.3 + Math.random() * 0.35;
    fx.particles.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, life, max: life, size, color: colors[i % colors.length] });
  }
}

function updateFx(dt, worldSpeed) {
  for (const p of fx.particles) {
    p.x += p.vx * dt;
    p.y += p.vy * dt;
    p.vx *= 1 - 3 * dt;
    p.vy = p.vy * (1 - 3 * dt) - 1.5 * dt;
    p.life -= dt;
  }
  fx.particles = fx.particles.filter((p) => p.life > 0 && p.y > -0.05);
  for (const f of fx.flyers) {
    f.x -= worldSpeed * dt;
    f.y += 0.45 * dt;
    f.life -= dt;
  }
  fx.flyers = fx.flyers.filter((f) => f.life > 0);
  fx.shake = Math.max(0, fx.shake - dt * 0.12);
  fx.flash = Math.max(0, fx.flash - dt * 2.5);
}

const px = (v, dpr) => Math.round(v * dpr) / dpr;

// The one place that maps art pixels to the screen. scale is whole device
// pixels per art pixel, and u is the CSS px per world unit derived from it, so
// sprites, chimneys, jump height and hitboxes all agree and stay crisp at any
// devicePixelRatio. hedgehog is its destination rect in CSS px.
function layout() {
  const dpr = window.devicePixelRatio || 1;
  const half = Math.min(view.width, view.height) / 2;
  const scale = Math.max(1, Math.round((HEDGEHOG_SIZE * half * dpr) / SHEET.tile));
  const u = scale / dpr / ART_PX;
  const cx = view.width / 2;
  const roofTop = px(view.height / 2 + ROOF_Y * u, dpr);
  const size = (SHEET.tile * scale) / dpr;
  return {
    dpr, scale, u, cx, roofTop,
    hedgehog: { x: px(cx + HEDGEHOG_X * u - size / 2, dpr), y: roofTop - size + (SINK * scale) / dpr - px(state.y * u, dpr), size },
  };
}

function hedgehogBox() {
  const left = HEDGEHOG_X - HEDGEHOG_SIZE / 2 + HITBOX.x * ART_PX;
  const bottom = state.y - (SHEET.tile - HITBOX.y - HITBOX.h - SINK) * ART_PX;
  return { l: left, r: left + HITBOX.w * ART_PX, b: bottom, t: bottom + HITBOX.h * ART_PX };
}

function chimneyBox(c) {
  const k = CHIMNEYS[c.kind];
  return { l: c.x - (k.w / 2) * ART_PX, r: c.x + (k.w / 2) * ART_PX, b: 0, t: k.h * ART_PX };
}

// The art is 12x8 px at columns 2..13, rows 4..11 of the tile; l is the pickup.
function letterBox(l) {
  return { l: l.x - 6 * ART_PX, r: l.x + 6 * ART_PX, b: l.y + 4 * ART_PX, t: l.y + 12 * ART_PX };
}

function startRun() {
  state.phase = 'playing';
  state.y = 0;
  state.vy = 0;
  state.chimneys = [];
  state.letters = [];
  state.nextIn = 0; // the first chimney spawns at once and arrives in about 1.7 s
  state.passed = 0;
  state.score = 0;
  state.overFor = 0;
  fx.flyers = [];
  sfx('start');
}

function press() {
  if (view.paused) return;
  if (state.phase === 'title') startRun();
  else if (state.phase === 'playing') {
    if (state.y > 0) return;
    state.vy = JUMP_SPEED;
    state.y = 1e-6;
    sfx('jump');
    burst(HEDGEHOG_X, 0, 6, 0.5, 1, [COLORS.dust], true);
  } else if (state.overFor >= RESTART_DELAY) startRun();
}

// A chimney spawns just past the screen edge, but never less than gapMin
// behind the last one: after the screen narrows, an older chimney can still
// wait beyond the new edge.
function spawnChimney(halfWidth) {
  const high = state.passed >= HIGH_FROM_SCORE && Math.random() < HIGH_CHANCE;
  const gapMin = speedAt(state.passed) * AIR_TIME + 0.1;
  const last = state.chimneys.at(-1);
  const x = Math.max(halfWidth + SPAWN_MARGIN, last ? last.x + gapMin : -Infinity);
  state.chimneys.push({ x, kind: high ? 'high' : 'low', scored: false });
  if (Math.random() < LETTER_CHANCE) {
    const dx = LETTER_DX[0] + Math.random() * (LETTER_DX[1] - LETTER_DX[0]);
    state.letters.push({ x: x + (Math.random() < 0.5 ? -dx : dx), y: LETTER_Y });
  }
  state.nextIn = gapMin + Math.random() * 0.9;
}

function overlaps(a, b) {
  return a.l < b.r && a.r > b.l && a.b < b.t && a.t > b.b;
}

function update(dt) {
  state.t += dt;
  if (state.phase === 'title') {
    state.scroll += speedAt(0) * dt;
    updateFx(dt, 0);
    return;
  }
  if (state.phase === 'over') {
    state.overFor += dt;
    updateFx(dt, 0);
    return;
  }

  const speed = speedAt(state.passed);
  updateFx(dt, speed);
  state.scroll += speed * dt;
  if (state.y > 0) {
    state.vy -= GRAVITY * dt;
    state.y += state.vy * dt;
    if (state.y <= 0) {
      state.y = 0;
      state.vy = 0;
      burst(HEDGEHOG_X, 0, 4, 0.4, 1, [COLORS.dust], true);
    }
  }

  const { u, cx } = layout();
  const halfWidth = cx / u;
  state.nextIn -= speed * dt;
  if (state.nextIn <= 0) spawnChimney(halfWidth);
  for (const c of state.chimneys) c.x -= speed * dt;
  state.chimneys = state.chimneys.filter((c) => c.x + 0.3 > -halfWidth);
  for (const l of state.letters) l.x -= speed * dt;
  state.letters = state.letters.filter((l) => l.x + 0.3 > -halfWidth);

  const hb = hedgehogBox();
  for (const c of state.chimneys) {
    const cb = chimneyBox(c);
    if (overlaps(hb, cb)) {
      state.phase = 'over';
      state.overFor = 0;
      sfx('hit');
      burst(HEDGEHOG_X, state.y + 0.12, 40, 1.4, 2, COLORS.hit);
      fx.shake = 0.04;
      fx.flash = 1;
      if (state.score > state.best) {
        state.best = state.score;
        saveBest();
      }
      return;
    }
    if (!c.scored && cb.r < hb.l) {
      c.scored = true;
      state.passed++;
      state.score++;
      sfx('score');
      burst(c.x, cb.t, 10, 1, 2, [COLORS.letter], true);
    }
  }

  state.letters = state.letters.filter((l) => {
    if (!overlaps(hb, letterBox(l))) return true;
    state.score += LETTER_POINTS;
    sfx('letter');
    fx.flyers.push({ x: l.x, y: l.y, life: 0.9, max: 0.9 });
    burst(l.x, l.y + 0.1, 10, 1, 2, [COLORS.letter]);
    return false;
  });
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

// Rect with both edges snapped to whole device pixels.
function fillSnap(color, x, y, w, h, dpr) {
  const x0 = Math.round(x * dpr);
  const y0 = Math.round(y * dpr);
  ctx.fillStyle = color;
  ctx.fillRect(x0 / dpr, y0 / dpr, (Math.round((x + w) * dpr) - x0) / dpr, (Math.round((y + h) * dpr) - y0) / dpr);
}

function drawFrame(index, x, y, size) {
  ctx.drawImage(sprites, index * SHEET.tile, 0, SHEET.tile, SHEET.tile, x, y, size, size);
}

function draw() {
  const { width, height } = view;
  const L = layout();
  const { dpr, scale, u, cx, roofTop } = L;
  const cy = height / 2;
  const halfWidth = cx / u;
  const art = scale / dpr; // CSS px per art pixel
  const tileCss = SHEET.tile * art;
  const ready = sprites.complete && sprites.naturalWidth;
  const shakeX = fx.shake > 0 ? px((Math.random() * 2 - 1) * fx.shake * u, dpr) : 0;
  const shakeY = fx.shake > 0 ? px((Math.random() * 2 - 1) * fx.shake * u, dpr) : 0;
  const wx = (x) => cx + x * u; // world x to CSS x

  ctx.fillStyle = COLORS.sky;
  ctx.fillRect(0, 0, width, height);

  ctx.save();
  ctx.translate(shakeX, shakeY);

  for (let i = 0; i < STARS.length; i++) {
    const [x, y] = STARS[i];
    ctx.globalAlpha = 0.3 + 0.7 * (0.5 + 0.5 * Math.sin(state.t * 2 + i * 1.7));
    fillSnap(COLORS.star, wx(x), cy - y * u, art, art, dpr);
  }
  ctx.globalAlpha = 1;

  // Far skyline: blocks with chimneys, slower than the roof for depth.
  const farPeriod = 1.6;
  const farShift = (state.scroll * 0.35) % farPeriod;
  for (let x = -halfWidth - farPeriod - farShift; x < halfWidth + farPeriod; x += farPeriod) {
    const X = wx(x);
    fillSnap(COLORS.far, X, roofTop - 0.55 * u, farPeriod * 0.62 * u, 0.55 * u, dpr);
    fillSnap(COLORS.far, X + farPeriod * 0.62 * u, roofTop - 0.32 * u, farPeriod * 0.38 * u, 0.32 * u, dpr);
    fillSnap(COLORS.farChimney, X + farPeriod * 0.12 * u, roofTop - 0.68 * u, 0.09 * u, 0.13 * u, dpr);
    fillSnap(COLORS.window, X + farPeriod * 0.3 * u, roofTop - 0.4 * u, 0.05 * u, 0.07 * u, dpr);
    fillSnap(COLORS.window, X + farPeriod * 0.78 * u, roofTop - 0.2 * u, 0.05 * u, 0.07 * u, dpr);
  }

  // Near chimney silhouettes standing behind the roof's front edge.
  const nearPeriod = 2.1;
  const nearShift = state.scroll % nearPeriod;
  for (let x = -halfWidth - nearPeriod - nearShift; x < halfWidth + nearPeriod; x += nearPeriod) {
    const X = wx(x + nearPeriod * 0.55);
    fillSnap(COLORS.chimney, X, roofTop - 0.2 * u, 0.16 * u, 0.2 * u, dpr);
    fillSnap(COLORS.chimney, X - 0.02 * u, roofTop - 0.23 * u, 0.2 * u, 0.04 * u, dpr);
  }

  // Roof: the shingle tile repeated on whole device pixels, scrolling with the world.
  ctx.fillStyle = COLORS.roof;
  ctx.fillRect(0, roofTop, width, height - roofTop);
  if (ready) {
    const tilePx = SHEET.tile * scale;
    const off = Math.round(state.scroll * u * dpr) % tilePx;
    for (let y = Math.round(roofTop * dpr); y < height * dpr; y += tilePx) {
      for (let x = -off; x < width * dpr; x += tilePx) drawFrame(SHEET.frames.roof, x / dpr, y / dpr, tileCss);
    }
  }
  fillSnap(COLORS.roofEdge, 0, roofTop, width, art, dpr);

  if (ready) {
    for (const c of state.chimneys) {
      drawFrame(SHEET.frames[CHIMNEYS[c.kind].frame], px(wx(c.x - HEDGEHOG_SIZE / 2), dpr), roofTop - tileCss, tileCss);
    }
    for (const l of state.letters) {
      const bob = Math.round(Math.sin(state.t * 4 + l.x * 3)) * art;
      drawFrame(SHEET.frames.letter, px(wx(l.x - HEDGEHOG_SIZE / 2), dpr), px(roofTop - l.y * u - tileCss, dpr) + bob, tileCss);
    }
    const frame = state.phase === 'over' ? SHEET.frames.hit
      : state.y > 0 ? SHEET.frames.jump
        : SHEET.run[Math.floor(state.t * RUN_FPS) % SHEET.run.length];
    drawFrame(frame, L.hedgehog.x, L.hedgehog.y, L.hedgehog.size);

    for (const f of fx.flyers) {
      ctx.globalAlpha = Math.min(1, (f.life / f.max) * 1.5);
      const fx0 = px(wx(f.x - HEDGEHOG_SIZE / 2), dpr);
      const fy0 = px(roofTop - f.y * u - tileCss, dpr);
      drawFrame(SHEET.frames.letter, fx0, fy0, tileCss);
      text(`+${LETTER_POINTS}`, fx0 + tileCss / 2, fy0 - u * 0.04, u * 0.07, COLORS.text);
    }
    ctx.globalAlpha = 1;
  }

  for (const p of fx.particles) {
    ctx.globalAlpha = p.life / p.max;
    const s = p.size * art;
    fillSnap(p.color, wx(p.x) - s / 2, roofTop - p.y * u - s / 2, s, s, dpr);
  }
  ctx.globalAlpha = 1;
  ctx.restore();

  const hudY = Math.max(u * 0.12, cy - 0.85 * u);
  if (state.phase === 'title') {
    if (state.best > 0) text(`Best ${state.best}`, cx, hudY, u * 0.09, COLORS.text);
    text('Rooftop Courier', cx, cy - 0.5 * u, u * 0.17, COLORS.text);
    text('Tap, click, or press Space', cx, cy - 0.22 * u, u * 0.08, COLORS.text);
    text('to start and to jump', cx, cy - 0.1 * u, u * 0.07, COLORS.text);
    text(`Grab letters for +${LETTER_POINTS}`, cx, cy + 0.02 * u, u * 0.07, COLORS.text);
  } else {
    text(String(state.score), cx, hudY, u * 0.14, COLORS.text);
  }

  if (state.phase === 'over') {
    ctx.fillStyle = '#00000070';
    ctx.fillRect(0, 0, width, height);
    text('Game over', cx, cy - 0.5 * u, u * 0.14, COLORS.text);
    text(`Score ${state.score}   Best ${state.best}`, cx, cy - 0.3 * u, u * 0.08, COLORS.text);
    ctx.globalAlpha = state.overFor >= RESTART_DELAY ? 1 : 0.4;
    ctx.fillStyle = COLORS.button;
    ctx.beginPath();
    ctx.roundRect(cx - 0.45 * u, cy - 0.15 * u, 0.9 * u, 0.24 * u, 0.12 * u);
    ctx.fill();
    text('Play again', cx, cy - 0.03 * u, u * 0.09, COLORS.buttonText);
    ctx.globalAlpha = 1;
  }

  if (fx.flash > 0) {
    ctx.globalAlpha = fx.flash * 0.45;
    ctx.fillStyle = COLORS.flash;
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
resize();
draw();
if (yt) {
  yt.game.firstFrameReady();
  Promise.all([spritesReady, loaded]).then(() => yt.game.gameReady(), (err) => console.error('sprites failed to load', err));
}
rafId = requestAnimationFrame(frame);
