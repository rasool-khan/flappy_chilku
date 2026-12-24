"use client";

import { useRef, useEffect, useCallback } from "react";

/* ── constants ──────────────────────────────────────────────── */
const GROUND_H = 90;
const PIPE_W = 72;
const PIPE_GAP = 165;
const PIPE_SPACING = 220;
const PIPE_SPEED = 2.6;
const GRAVITY = 0.42;
const FLAP_STR = -7.2;

const CANVAS_W = 420;
const CANVAS_H = 700;

const TARGET_DT = 1000 / 60;
const RESTART_DELAY = 500; // ms to ignore taps after a crash
const PAUSE_COUNTDOWN = 180; // 60ths of a second
const MAX_RENDER_SCALE = 3;

/* ── types ──────────────────────────────────────────────────── */
interface Bird {
  x: number;
  y: number;
  width: number;
  height: number;
  velocity: number;
  rotation: number;
}

interface Pipe {
  x: number;
  topHeight: number;
  passed: boolean;
}

interface Meteor {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  hue: number;
  trail: { x: number; y: number }[];
}

/* ── cached glow sprites ────────────────────────────────────── */
// shadowBlur is slow on phones, so each glow is blurred once and then reused.
const spriteCache = new Map<string, HTMLCanvasElement>();

function getSprite(key: string, w: number, h: number, draw: (c: CanvasRenderingContext2D) => void) {
  let sprite = spriteCache.get(key);
  if (!sprite) {
    sprite = document.createElement("canvas");
    sprite.width = w;
    sprite.height = h;
    draw(sprite.getContext("2d")!);
    spriteCache.set(key, sprite);
  }
  return sprite;
}

const GLOW_PAD = 24;

/* ── component ──────────────────────────────────────────────── */
export default function GameCanvas({
  playerName,
  onRequestUsername,
  onScoreSubmit,
  getRank,
  muted,
  onToggleMute,
  xMode = false,
}: {
  playerName: string;
  onRequestUsername: () => void;
  onScoreSubmit: (score: number) => void;
  getRank: (score: number) => { rank: number; players: number } | null;
  muted: boolean;
  onToggleMute: () => void;
  xMode?: boolean;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  const playerNameRef = useRef(playerName);
  const onRequestUsernameRef = useRef(onRequestUsername);
  const onScoreSubmitRef = useRef(onScoreSubmit);
  const getRankRef = useRef(getRank);
  const xModeRef = useRef(xMode);
  // Set by the init effect below, where the game logic lives
  const flapFn = useRef<(() => void) | null>(null);
  const resetFn = useRef<(() => void) | null>(null);
  useEffect(() => { playerNameRef.current = playerName; }, [playerName]);
  useEffect(() => { onRequestUsernameRef.current = onRequestUsername; }, [onRequestUsername]);
  useEffect(() => { onScoreSubmitRef.current = onScoreSubmit; }, [onScoreSubmit]);
  useEffect(() => { getRankRef.current = getRank; }, [getRank]);
  useEffect(() => {
    xModeRef.current = xMode;
    // Reload best score from the appropriate key when mode changes
    const bestKey = xMode ? "xModeFlappyBest" : "customFlappyBest";
    stateRef.current.bestScore = Number(localStorage.getItem(bestKey) || 0);
    // Start over so a score only counts for the mode it was played in
    resetFn.current?.();
  }, [xMode]);

  const stateRef = useRef({
    gameStarted: false,
    gameOver: false,
    score: 0,
    bestScore: 0,
    frame: 0, // elapsed time in 60ths of a second, so it can be fractional
    gameOverAt: 0,
    rankText: "",
    pauseUsed: false,     // each run gets one pause
    pauseTimer: 0,        // 60ths of a second until play resumes, 0 when not paused
    bird: { x: 95, y: 260, width: 76, height: 76, velocity: 0, rotation: 0 } as Bird,
    pipes: [] as Pipe[],
    submitted: "",
    // X Mode state
    meteors: [] as Meteor[],
    xGravityMult: 1,      // current gravity multiplier (surges to 1.7x briefly)
    xGravityTimer: 0,     // 60ths of a second until next gravity event
    xSpeedBurst: 1,       // extra pipe speed multiplier
    xSpeedTimer: 0,       // 60ths of a second until next speed burst
    xMeteorTimer: 0,      // 60ths of a second until next meteor
  });

  const loseSoundRef = useRef<HTMLAudioElement | null>(null);
  const processedRef = useRef<HTMLCanvasElement | null>(null);
  const processedReadyRef = useRef(false);
  // Pixel-accurate collision mask from the processed bird sprite
  const birdMaskRef = useRef<{ w: number; h: number; alpha: Uint8Array } | null>(null);

  const flap = useCallback(() => { flapFn.current?.(); }, []);

  /* ── init ────────────────────────────────────────────────── */
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d")!;

    /* ── match the drawing resolution to the screen ─────────── */
    let scale = 1;
    function fitToScreen() {
      const wanted = (canvas!.clientWidth * window.devicePixelRatio) / CANVAS_W;
      const w = Math.round(CANVAS_W * Math.min(Math.max(wanted, 0.5), MAX_RENDER_SCALE));
      if (!canvas!.clientWidth || w === canvas!.width) return;
      scale = w / CANVAS_W;
      canvas!.width = w;
      canvas!.height = Math.round((w * canvas!.clientHeight) / canvas!.clientWidth);
      ctx.setTransform(scale, 0, 0, canvas!.height / CANVAS_H, 0, 0); // resizing resets it
    }
    fitToScreen();
    const resizeObserver = new ResizeObserver(fitToScreen);
    resizeObserver.observe(canvas);
    window.addEventListener("resize", fitToScreen);

    // Note: bestScore is initialised by the xMode effect (which runs first on mount)

    /* ── inner helpers (imperative game logic) ───────────────── */
    function createPipe(x: number) {
      const minTop = 80;
      const maxTop = CANVAS_H - GROUND_H - PIPE_GAP - 120;
      const topHeight = Math.random() * (maxTop - minTop) + minTop;
      stateRef.current.pipes.push({ x, topHeight, passed: false });
    }

    function resetGame() {
      const s = stateRef.current;
      s.gameStarted = false;
      s.gameOver = false;
      s.rankText = "";
      s.pauseUsed = false;
      s.pauseTimer = 0;
      s.score = 0;
      s.frame = 0;
      s.bird = { x: 95, y: 265, width: 76, height: 76, velocity: 0, rotation: 0 };
      s.pipes = [];
      s.meteors = [];
      s.xGravityMult = 1;
      s.xGravityTimer = 200;
      s.xSpeedBurst = 1;
      s.xSpeedTimer = 300;
      s.xMeteorTimer = 120;
      createPipe(CANVAS_W + 120);
      createPipe(CANVAS_W + 120 + PIPE_SPACING);
    }

    function triggerLose() {
      const s = stateRef.current;
      if (s.gameOver) return;
      s.gameOver = true;
      s.gameOverAt = performance.now();
      try {
        const snd = loseSoundRef.current;
        if (snd && !document.hidden) { snd.currentTime = 0; snd.play().catch(() => {}); }
      } catch { /* */ }
      if (s.score > s.bestScore) {
        s.bestScore = s.score;
        const bestKey = xModeRef.current ? "xModeFlappyBest" : "customFlappyBest";
        localStorage.setItem(bestKey, String(s.bestScore));
      }
      const rank = getRankRef.current(s.score);
      s.rankText = rank ? `You're #${rank.rank} of ${rank.players}` : "";
      const pName = playerNameRef.current;
      const key = `${pName}:${s.score}:${s.bestScore}`;
      if (key !== s.submitted && s.score > 0) {
        s.submitted = key;
        onScoreSubmitRef.current(s.score);
      }
    }

    flapFn.current = () => {
      if (!playerNameRef.current) { onRequestUsernameRef.current(); return; }
      const s = stateRef.current;
      if (s.gameOver && performance.now() - s.gameOverAt < RESTART_DELAY) return;
      if (s.pauseTimer > 0) return;
      if (!s.gameStarted) s.gameStarted = true;
      if (s.gameOver) { resetGame(); s.gameStarted = true; }
      s.bird.velocity = FLAP_STR;
    };

    // Load bird image & build alpha mask for pixel-perfect collision
    const birdImg = new Image();
    birdImg.crossOrigin = "anonymous";
    birdImg.src = "/bird.jpg";

    birdImg.onload = () => {
      const oc = document.createElement("canvas");
      const ox = oc.getContext("2d")!;
      oc.width = birdImg.naturalWidth;
      oc.height = birdImg.naturalHeight;
      ox.drawImage(birdImg, 0, 0);
      const id = ox.getImageData(0, 0, oc.width, oc.height);
      const d = id.data;
      for (let i = 0; i < d.length; i += 4) {
        if (d[i] + d[i + 1] + d[i + 2] < 55) d[i + 3] = 0;
      }
      ox.putImageData(id, 0, 0);
      processedRef.current = oc;
      processedReadyRef.current = true;

      // Build collision mask at the draw size
      const mw = stateRef.current.bird.width;
      const mh = stateRef.current.bird.height;
      const mc = document.createElement("canvas");
      mc.width = mw;
      mc.height = mh;
      const mx = mc.getContext("2d")!;
      mx.drawImage(oc, 0, 0, mw, mh);
      const md = mx.getImageData(0, 0, mw, mh).data;
      const alpha = new Uint8Array(mw * mh);
      for (let i = 0; i < alpha.length; i++) {
        alpha[i] = md[i * 4 + 3] > 20 ? 1 : 0;
      }
      birdMaskRef.current = { w: mw, h: mh, alpha };
    };

    const sound = new Audio("/lose.mp4");
    sound.preload = "auto";
    loseSoundRef.current = sound;

    resetFn.current = resetGame;
    resetGame();

    /* ── pixel-accurate pipe collision ─────────────────────── */
    function birdHitsPipe(b: Bird, pipe: Pipe): boolean {
      const mask = birdMaskRef.current;
      if (!mask) {
        // Fallback: tight AABB with 4px inset
        const bL = b.x - b.width / 2 + 4;
        const bR = b.x + b.width / 2 - 4;
        const bT = b.y - b.height / 2 + 4;
        const bB = b.y + b.height / 2 - 4;
        return bR > pipe.x && bL < pipe.x + PIPE_W && (bT < pipe.topHeight || bB > pipe.topHeight + PIPE_GAP);
      }

      // Bird bounding box in world coords (no rotation for collision — simpler & fairer)
      const bx0 = b.x - b.width / 2;
      const by0 = b.y - b.height / 2;
      const bx1 = bx0 + b.width;
      const by1 = by0 + b.height;

      // Quick AABB reject
      const pL = pipe.x;
      const pR = pipe.x + PIPE_W;
      if (bx1 <= pL || bx0 >= pR) return false;
      const hitsTopAABB = by0 < pipe.topHeight;
      const hitsBotAABB = by1 > pipe.topHeight + PIPE_GAP;
      if (!hitsTopAABB && !hitsBotAABB) return false;

      // Scan overlapping pixels
      const overlapL = Math.max(bx0, pL);
      const overlapR = Math.min(bx1, pR);

      // Top pipe overlap
      if (hitsTopAABB) {
        const overlapT = Math.max(by0, 0);
        const overlapB = Math.min(by1, pipe.topHeight);
        for (let y = Math.floor(overlapT); y < overlapB; y++) {
          const my = y - Math.floor(by0);
          if (my < 0 || my >= mask.h) continue;
          for (let x = Math.floor(overlapL); x < overlapR; x++) {
            const mx = x - Math.floor(bx0);
            if (mx < 0 || mx >= mask.w) continue;
            if (mask.alpha[my * mask.w + mx]) return true;
          }
        }
      }

      // Bottom pipe overlap
      if (hitsBotAABB) {
        const botY = pipe.topHeight + PIPE_GAP;
        const overlapT = Math.max(by0, botY);
        const overlapB = Math.min(by1, CANVAS_H - GROUND_H);
        for (let y = Math.floor(overlapT); y < overlapB; y++) {
          const my = y - Math.floor(by0);
          if (my < 0 || my >= mask.h) continue;
          for (let x = Math.floor(overlapL); x < overlapR; x++) {
            const mx = x - Math.floor(bx0);
            if (mx < 0 || mx >= mask.w) continue;
            if (mask.alpha[my * mask.w + mx]) return true;
          }
        }
      }

      return false;
    }

    /* ── drawing helpers ───────────────────────────────────── */

    // ── X MODE: persistent particles ──
    const xParticles: { x: number; y: number; vx: number; vy: number; life: number; maxLife: number; size: number; hue: number }[] = [];
    const xStars: { x: number; y: number; size: number; twinkleSpeed: number; brightness: number }[] = [];
    // Init stars once
    for (let i = 0; i < 60; i++) {
      xStars.push({
        x: Math.random() * CANVAS_W,
        y: Math.random() * (CANVAS_H - GROUND_H - 60),
        size: 1 + Math.random() * 2.5,
        twinkleSpeed: 0.02 + Math.random() * 0.04,
        brightness: Math.random(),
      });
    }

    function drawSky(frame: number) {
      if (xModeRef.current) return drawXSky(frame);
      // Flat banded sky — pixel art feel
      const skyH = CANVAS_H - GROUND_H;
      const bands: [number, number, string][] = [
        [0, 0.22, "#4EC0CA"],
        [0.22, 0.45, "#62C8CC"],
        [0.45, 0.65, "#78D0B8"],
        [0.65, 0.82, "#A0DDA0"],
        [0.82, 1, "#C8E890"],
      ];
      for (const [t0, t1, c] of bands) {
        ctx.fillStyle = c;
        ctx.fillRect(0, skyH * t0, CANVAS_W, skyH * (t1 - t0) + 1);
      }

      // Blocky pixel clouds (rectangles arranged in cloud shape)
      const B = 6;
      ctx.fillStyle = "rgba(255,255,255,0.6)";
      const cloudOffsets = [
        [2, 0, 4], [1, 1, 6], [0, 2, 8], [1, 3, 6],
      ];
      for (let i = 0; i < 5; i++) {
        const cx = Math.floor(((frame * 0.18 + i * 105) % (CANVAS_W + 140)) - 70);
        const cy = 40 + (i % 3) * 70 + (i % 2) * 25;
        const s = i % 2 === 0 ? 1 : 0.75;
        for (const [dx, dy, w] of cloudOffsets) {
          ctx.fillRect(cx + dx * B * s, cy + dy * B * s, w * B * s, B * s);
        }
      }

      // Blocky tree/bush silhouettes near horizon
      const silY = CANVAS_H - GROUND_H;
      ctx.fillStyle = "rgba(60,140,50,0.3)";
      for (let i = 0; i < CANVAS_W; i += 22) {
        const h = 18 + ((i * 7 + 13) % 28);
        ctx.fillRect(i, silY - h, 18, h);
        ctx.fillRect(i - 3, silY - h - 6, 24, 8);
      }
      ctx.fillStyle = "rgba(40,100,30,0.2)";
      for (let i = 6; i < CANVAS_W; i += 44) {
        ctx.fillRect(i + 6, silY - 16, 6, 16);
      }
    }

    function drawXSky(frame: number) {
      const skyH = CANVAS_H - GROUND_H;
      // Dark purple gradient bands
      const bands: [number, number, string][] = [
        [0, 0.25, "#0A0618"],
        [0.25, 0.5, "#120A28"],
        [0.5, 0.7, "#1A0F38"],
        [0.7, 0.85, "#241548"],
        [0.85, 1, "#2E1A58"],
      ];
      for (const [t0, t1, c] of bands) {
        ctx.fillStyle = c;
        ctx.fillRect(0, skyH * t0, CANVAS_W, skyH * (t1 - t0) + 1);
      }

      // Twinkling stars
      for (const star of xStars) {
        const a = 0.3 + 0.7 * (0.5 + 0.5 * Math.sin(frame * star.twinkleSpeed + star.brightness * 10));
        ctx.fillStyle = `rgba(200,180,255,${a})`;
        ctx.fillRect(Math.floor(star.x), Math.floor(star.y), Math.ceil(star.size), Math.ceil(star.size));
      }

      // Floating neon orbs (replacing clouds)
      for (let i = 0; i < 4; i++) {
        const ox = ((frame * 0.3 + i * 130) % (CANVAS_W + 100)) - 50;
        const oy = 60 + (i % 3) * 80 + Math.sin(frame * 0.02 + i) * 15;
        const r = 8 + (i % 2) * 5;
        const hue = (frame * 0.5 + i * 90) % 360;
        ctx.save();
        ctx.globalAlpha = 0.15;
        ctx.fillStyle = `hsl(${hue}, 80%, 60%)`;
        ctx.beginPath();
        ctx.arc(ox, oy, r * 2.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha = 0.4;
        ctx.fillStyle = `hsl(${hue}, 90%, 70%)`;
        ctx.beginPath();
        ctx.arc(ox, oy, r, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }

      // Glitchy scanlines
      if (frame % 120 < 8) {
        const scanY = (frame * 7) % skyH;
        ctx.fillStyle = "rgba(168,85,247,0.08)";
        ctx.fillRect(0, scanY, CANVAS_W, 3);
        ctx.fillRect(0, scanY + 40, CANVAS_W, 2);
      }

      // Silhouette: dark blocky cityscape instead of trees
      const silY = CANVAS_H - GROUND_H;
      ctx.fillStyle = "rgba(30,15,60,0.6)";
      for (let i = 0; i < CANVAS_W; i += 22) {
        const h = 22 + ((i * 7 + 13) % 32);
        ctx.fillRect(i, silY - h, 18, h);
        ctx.fillRect(i + 4, silY - h - 8, 10, 8);
      }
      // Tiny purple window lights
      ctx.fillStyle = "rgba(168,85,247,0.4)";
      for (let i = 5; i < CANVAS_W; i += 22) {
        const h = 22 + ((i * 7 + 8) % 32);
        for (let wy = silY - h + 6; wy < silY - 4; wy += 10) {
          ctx.fillRect(i + 3, wy, 3, 3);
          ctx.fillRect(i + 10, wy, 3, 3);
        }
      }
    }

    function drawPipe(x: number, topH: number) {
      if (xModeRef.current) return drawXPipe(x, topH);
      const botY = topH + PIPE_GAP;
      const botH = CANVAS_H - GROUND_H - botY;
      const pw = PIPE_W;
      const lipH = 28;
      const lipOvr = 8;
      const hlW = 10;
      const shW = 8;

      const cBody = "#3E9E23";
      const cHL   = "#6DC838";
      const cSH   = "#296B13";
      const cLip  = "#4DB52B";
      const cLipHL = "#80E040";
      const cLipSH = "#256010";
      const cDark  = "#172D09";

      const seg = (sx: number, sy: number, sw: number, sh: number) => {
        ctx.fillStyle = cBody;
        ctx.fillRect(sx, sy, sw, sh);
        ctx.fillStyle = cHL;
        ctx.fillRect(sx, sy, hlW, sh);
        ctx.fillStyle = cSH;
        ctx.fillRect(sx + sw - shW, sy, shW, sh);
      };

      const lip = (lx: number, ly: number, lw: number, lh: number) => {
        ctx.fillStyle = cLip;
        ctx.fillRect(lx, ly, lw, lh);
        ctx.fillStyle = cLipHL;
        ctx.fillRect(lx, ly, lw, 4);
        ctx.fillRect(lx, ly, hlW, lh);
        ctx.fillStyle = cLipSH;
        ctx.fillRect(lx, ly + lh - 5, lw, 5);
        ctx.fillRect(lx + lw - shW, ly, shW, lh);
        ctx.fillStyle = cDark;
        ctx.fillRect(lx, ly, lw, 2);
        ctx.fillRect(lx, ly + lh - 2, lw, 2);
        ctx.fillRect(lx, ly, 2, lh);
        ctx.fillRect(lx + lw - 2, ly, 2, lh);
      };

      seg(x, 0, pw, topH - lipH);
      lip(x - lipOvr, topH - lipH, pw + lipOvr * 2, lipH);
      lip(x - lipOvr, botY, pw + lipOvr * 2, lipH);
      seg(x, botY + lipH, pw, botH - lipH + 4);
    }

    function drawXPipe(x: number, topH: number) {
      const botY = topH + PIPE_GAP;
      const botH = CANVAS_H - GROUND_H - botY;
      const pw = PIPE_W;
      const lipH = 28;
      const lipOvr = 8;
      const hlW = 10;
      const shW = 8;
      const frame = stateRef.current.frame;

      // Pulsing hue shift
      const hueShift = Math.sin(frame * 0.03 + x * 0.01) * 20;
      const baseHue = 270 + hueShift;
      const glowHue = Math.round(baseHue / 4) * 4;

      const cBody = `hsl(${baseHue}, 60%, 25%)`;
      const cHL   = `hsl(${baseHue}, 70%, 45%)`;
      const cSH   = `hsl(${baseHue}, 55%, 15%)`;
      const cLip  = `hsl(${baseHue}, 65%, 35%)`;
      const cLipHL = `hsl(${baseHue}, 80%, 55%)`;
      const cLipSH = `hsl(${baseHue}, 50%, 12%)`;
      const cDark  = `hsl(${baseHue}, 40%, 8%)`;

      const seg = (sx: number, sy: number, sw: number, sh: number) => {
        ctx.fillStyle = cBody;
        ctx.fillRect(sx, sy, sw, sh);
        ctx.fillStyle = cHL;
        ctx.fillRect(sx, sy, hlW, sh);
        ctx.fillStyle = cSH;
        ctx.fillRect(sx + sw - shW, sy, shW, sh);
        // Neon edge glow
        if (sh <= 0) return;
        const edge = getSprite(`edge${glowHue}`, 2 + GLOW_PAD * 2, CANVAS_H, (c) => {
          c.shadowColor = c.fillStyle = `hsl(${glowHue}, 100%, 60%)`;
          c.shadowBlur = 8;
          c.fillRect(GLOW_PAD, -GLOW_PAD, 2, CANVAS_H + GLOW_PAD * 2);
        });
        ctx.save();
        ctx.globalAlpha = 0.3 + 0.2 * Math.sin(frame * 0.05);
        ctx.drawImage(edge, 0, 0, edge.width, sh, sx - GLOW_PAD, sy, edge.width, sh);
        ctx.drawImage(edge, 0, 0, edge.width, sh, sx + sw - 2 - GLOW_PAD, sy, edge.width, sh);
        ctx.restore();
      };

      const lip = (lx: number, ly: number, lw: number, lh: number) => {
        ctx.fillStyle = cLip;
        ctx.fillRect(lx, ly, lw, lh);
        ctx.fillStyle = cLipHL;
        ctx.fillRect(lx, ly, lw, 4);
        ctx.fillRect(lx, ly, hlW, lh);
        ctx.fillStyle = cLipSH;
        ctx.fillRect(lx, ly + lh - 5, lw, 5);
        ctx.fillRect(lx + lw - shW, ly, shW, lh);
        ctx.fillStyle = cDark;
        ctx.fillRect(lx, ly, lw, 2);
        ctx.fillRect(lx, ly + lh - 2, lw, 2);
        ctx.fillRect(lx, ly, 2, lh);
        ctx.fillRect(lx + lw - 2, ly, 2, lh);
        // Neon glow border
        const border = getSprite(`lip${glowHue}`, lw + GLOW_PAD * 2, lh + GLOW_PAD * 2, (c) => {
          c.shadowColor = `hsl(${glowHue}, 100%, 70%)`;
          c.shadowBlur = 12;
          c.strokeStyle = `hsl(${glowHue}, 100%, 60%)`;
          c.lineWidth = 2;
          c.strokeRect(GLOW_PAD, GLOW_PAD, lw, lh);
        });
        ctx.save();
        ctx.globalAlpha = 0.25;
        ctx.drawImage(border, lx - GLOW_PAD, ly - GLOW_PAD);
        ctx.restore();
      };

      seg(x, 0, pw, topH - lipH);
      lip(x - lipOvr, topH - lipH, pw + lipOvr * 2, lipH);
      lip(x - lipOvr, botY, pw + lipOvr * 2, lipH);
      seg(x, botY + lipH, pw, botH - lipH + 4);

      // Random energy bolts on pipes
      if (frame % 30 < 3) {
        ctx.save();
        ctx.globalAlpha = 0.5;
        ctx.strokeStyle = `hsl(${(baseHue + 60) % 360}, 100%, 70%)`;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        const boltX = x + Math.random() * pw;
        const boltY1 = Math.random() * topH;
        ctx.moveTo(boltX, boltY1);
        for (let i = 0; i < 4; i++) {
          ctx.lineTo(boltX + (Math.random() - 0.5) * 20, boltY1 + (i + 1) * 8);
        }
        ctx.stroke();
        ctx.restore();
      }
    }

    function drawGround(frame: number) {
      if (xModeRef.current) return drawXGround(frame);
      const gY = CANVAS_H - GROUND_H;
      const px = 4;

      ctx.fillStyle = "#5BA829";
      ctx.fillRect(0, gY, CANVAS_W, 14);
      ctx.fillStyle = "#7FCC3C";
      ctx.fillRect(0, gY, CANVAS_W, px);
      ctx.fillStyle = "#4B8F22";
      ctx.fillRect(0, gY + 14 - px, CANVAS_W, px);

      ctx.fillStyle = "#DED895";
      ctx.fillRect(0, gY + 14, CANVAS_W, GROUND_H - 14);

      ctx.fillStyle = "#4B8F22";
      const scrollX = Math.floor(frame * 1.2) % 14;
      for (let i = -14; i < CANVAS_W + 14; i += 14) {
        ctx.fillRect(i - scrollX, gY + 5, 6, px);
      }

      ctx.fillStyle = "#C8C07A";
      ctx.fillRect(0, gY + 22, CANVAS_W, 3);
      ctx.fillRect(0, gY + 38, CANVAS_W, 3);
      ctx.fillRect(0, gY + 54, CANVAS_W, 3);

      ctx.fillStyle = "#C0B870";
      const sandScroll = Math.floor(frame * 1.5) % 18;
      for (let i = -18; i < CANVAS_W + 18; i += 18) {
        ctx.fillRect(i - sandScroll, gY + 28, px, px);
        ctx.fillRect(i - sandScroll + 9, gY + 44, px, px);
      }
    }

    function drawXGround(frame: number) {
      const gY = CANVAS_H - GROUND_H;

      // Dark base
      ctx.fillStyle = "#0D0620";
      ctx.fillRect(0, gY, CANVAS_W, GROUND_H);

      // Neon grid top edge
      ctx.fillStyle = "#A855F7";
      ctx.fillRect(0, gY, CANVAS_W, 3);
      ctx.fillStyle = "#7C3AED";
      ctx.fillRect(0, gY + 3, CANVAS_W, 2);

      // Scrolling neon grid lines
      const scrollX = Math.floor(frame * 2) % 30;
      ctx.strokeStyle = "rgba(168,85,247,0.2)";
      ctx.lineWidth = 1;
      for (let i = -30; i < CANVAS_W + 30; i += 30) {
        ctx.beginPath();
        ctx.moveTo(i - scrollX, gY + 5);
        ctx.lineTo(i - scrollX - 20, gY + GROUND_H);
        ctx.stroke();
      }
      // Horizontal perspective lines
      ctx.strokeStyle = "rgba(168,85,247,0.15)";
      for (let y = gY + 15; y < gY + GROUND_H; y += 15) {
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(CANVAS_W, y);
        ctx.stroke();
      }

      // Pulsing edge glow
      ctx.save();
      ctx.globalAlpha = 0.15 + 0.1 * Math.sin(frame * 0.06);
      const edge = getSprite("ground", CANVAS_W, 2 + GLOW_PAD * 2, (c) => {
        c.shadowColor = c.fillStyle = "#A855F7";
        c.shadowBlur = 15;
        c.fillRect(0, GLOW_PAD, CANVAS_W, 2);
      });
      ctx.drawImage(edge, 0, gY - GLOW_PAD);
      ctx.restore();
    }

    function drawBird(bird: Bird, newTick: boolean) {
      ctx.save();
      ctx.translate(bird.x, bird.y);
      ctx.rotate(bird.rotation);

      if (xModeRef.current) {
        // X Mode bird: neon aura + color shift
        const f = stateRef.current.frame;
        const glowAlpha = 0.2 + 0.15 * Math.sin(f * 0.08);
        ctx.save();
        ctx.globalAlpha = glowAlpha;
        const auraR = bird.width / 2 + 6;
        const aura = getSprite("aura", (auraR + GLOW_PAD) * 2, (auraR + GLOW_PAD) * 2, (c) => {
          c.shadowColor = c.fillStyle = "#A855F7";
          c.shadowBlur = 20;
          c.beginPath();
          c.arc(auraR + GLOW_PAD, auraR + GLOW_PAD, auraR, 0, Math.PI * 2);
          c.fill();
        });
        ctx.drawImage(aura, -auraR - GLOW_PAD, -auraR - GLOW_PAD);
        ctx.restore();

        // Tinted bird image
        if (processedReadyRef.current && processedRef.current) {
          ctx.drawImage(processedRef.current, -bird.width / 2, -bird.height / 2, bird.width, bird.height);
          // Purple overlay
          ctx.save();
          ctx.globalCompositeOperation = "color";
          ctx.fillStyle = "rgba(168,85,247,0.35)";
          ctx.fillRect(-bird.width / 2, -bird.height / 2, bird.width, bird.height);
          ctx.restore();
        } else if (birdImg.complete && birdImg.naturalWidth > 0) {
          ctx.drawImage(birdImg, -bird.width / 2, -bird.height / 2, bird.width, bird.height);
        } else {
          ctx.fillStyle = "#C084FC";
          ctx.beginPath();
          ctx.ellipse(0, 0, 20, 24, 0, 0, Math.PI * 2);
          ctx.fill();
        }

        // Spawn trail particles
        if (newTick && stateRef.current.gameStarted && !stateRef.current.gameOver) {
          for (let i = 0; i < 2; i++) {
            xParticles.push({
              x: bird.x - bird.width / 2 + Math.random() * 10,
              y: bird.y + (Math.random() - 0.5) * bird.height * 0.6,
              vx: -1.5 - Math.random() * 2,
              vy: (Math.random() - 0.5) * 1.5,
              life: 1,
              maxLife: 20 + Math.random() * 20,
              size: 2 + Math.random() * 3,
              hue: 260 + Math.random() * 40,
            });
          }
        }
      } else {
        if (processedReadyRef.current && processedRef.current) {
          ctx.drawImage(processedRef.current, -bird.width / 2, -bird.height / 2, bird.width, bird.height);
        } else if (birdImg.complete && birdImg.naturalWidth > 0) {
          ctx.drawImage(birdImg, -bird.width / 2, -bird.height / 2, bird.width, bird.height);
        } else {
          ctx.fillStyle = "#f5e6d3";
          ctx.beginPath();
          ctx.ellipse(0, 0, 20, 24, 0, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      ctx.restore();
    }

    function drawXParticles(dt: number) {
      for (let i = xParticles.length - 1; i >= 0; i--) {
        const p = xParticles[i];
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.life += dt;
        const t = p.life / p.maxLife;
        if (t >= 1) { xParticles.splice(i, 1); continue; }
        ctx.save();
        ctx.globalAlpha = (1 - t) * 0.7;
        ctx.fillStyle = `hsl(${p.hue}, 80%, 65%)`;
        ctx.fillRect(p.x, p.y, p.size * (1 - t * 0.5), p.size * (1 - t * 0.5));
        ctx.restore();
      }
      // Cap particles
      if (xParticles.length > 150) xParticles.splice(0, xParticles.length - 150);
    }

    function drawMeteors(meteors: Meteor[]) {
      // Sprites are drawn at radius R and scaled to each meteor
      const R = 12;
      const size = (R + GLOW_PAD) * 2;
      const blit = (sprite: HTMLCanvasElement, x: number, y: number, r: number) => {
        const d = (size * r) / R;
        ctx.drawImage(sprite, x - d / 2, y - d / 2, d, d);
      };
      ctx.save();
      for (const m of meteors) {
        const hue = Math.round(m.hue / 10) * 10;
        const trail = getSprite(`trail${hue}`, size, size, (c) => {
          c.fillStyle = `hsl(${hue}, 90%, 65%)`;
          c.shadowColor = `hsl(${hue}, 100%, 60%)`;
          c.shadowBlur = 16;
          c.beginPath();
          c.arc(size / 2, size / 2, R, 0, Math.PI * 2);
          c.fill();
        });
        const core = getSprite(`meteor${hue}`, size, size, (c) => {
          c.shadowColor = `hsl(${hue}, 100%, 70%)`;
          c.shadowBlur = GLOW_PAD;
          c.fillStyle = `hsl(${hue}, 80%, 75%)`;
          c.beginPath();
          c.arc(size / 2, size / 2, R, 0, Math.PI * 2);
          c.fill();
          // Bright center
          c.fillStyle = "#fff";
          c.shadowBlur = 8;
          c.beginPath();
          c.arc(size / 2, size / 2, R * 0.4, 0, Math.PI * 2);
          c.fill();
        });
        for (let ti = 1; ti < m.trail.length; ti++) {
          const t = ti / m.trail.length;
          ctx.globalAlpha = t * 0.6;
          blit(trail, m.trail[ti].x, m.trail[ti].y, m.size * t * 0.9);
        }
        ctx.globalAlpha = 1;
        blit(core, m.x, m.y, m.size);
      }
      ctx.restore();
    }

    function drawXWarningOverlay(s: typeof stateRef.current) {
      // Show gravity surge warning
      if (s.xGravityMult > 1.2) {
        const surgeAlpha = 0.04 + 0.03 * Math.sin(s.frame * 0.4);
        ctx.save();
        ctx.globalAlpha = surgeAlpha;
        ctx.fillStyle = "#FF4500";
        ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);
        ctx.restore();
        // Warning text flash
        if (s.frame % 30 < 15) {
          ctx.save();
          ctx.textAlign = "center";
          ctx.font = "400 7px 'Press Start 2P', monospace";
          ctx.fillStyle = "rgba(255,100,50,0.7)";
          ctx.fillText("⚠ GRAVITY SURGE ⚠", CANVAS_W / 2, CANVAS_H - GROUND_H - 12);
          ctx.restore();
        }
      }
      // Speed burst indicator
      if (s.xSpeedBurst > 1.1) {
        if (s.frame % 20 < 10) {
          ctx.save();
          ctx.textAlign = "center";
          ctx.font = "400 7px 'Press Start 2P', monospace";
          ctx.fillStyle = "rgba(168,85,247,0.6)";
          ctx.fillText("⚡ HYPERSPEED ⚡", CANVAS_W / 2, CANVAS_H - GROUND_H - 12);
          ctx.restore();
        }
      }
    }

    // Glowing text is slow to draw, so X Mode panels are drawn once and reused
    // until their contents, the screen size or the font changes.
    const layers = new Map<string, { key: string; canvas: HTMLCanvasElement }>();
    function getLayer(name: string, content: string, height: number, draw: (ctx: CanvasRenderingContext2D) => void) {
      let layer = layers.get(name);
      if (!layer) {
        layer = { key: "", canvas: document.createElement("canvas") };
        layers.set(name, layer);
      }
      const key = `${content}:${scale}:${document.fonts.check("10px 'Press Start 2P'")}`;
      if (key !== layer.key) {
        layer.key = key;
        layer.canvas.width = CANVAS_W * scale; // also clears it
        layer.canvas.height = height * scale;
        const c = layer.canvas.getContext("2d")!;
        c.scale(scale, scale);
        c.textAlign = "center";
        draw(c);
      }
      return layer.canvas;
    }

    function drawScoreHUD(s: typeof stateRef.current) {
      ctx.save();
      ctx.textAlign = "center";

      const scoreStr = String(s.score);
      ctx.font = "400 28px 'Press Start 2P', monospace";
      ctx.lineWidth = 5;
      ctx.lineJoin = "round";

      if (xModeRef.current) {
        const hud = getLayer("hud", scoreStr, 100, (c) => {
          // Neon glow score
          c.font = "400 28px 'Press Start 2P', monospace";
          c.lineWidth = 5;
          c.lineJoin = "round";
          c.shadowColor = "#A855F7";
          c.shadowBlur = 15 * scale;
          c.strokeStyle = "rgba(60,20,100,0.7)";
          c.strokeText(scoreStr, CANVAS_W / 2, 58);
          c.fillStyle = "#E9D5FF";
          c.fillText(scoreStr, CANVAS_W / 2, 58);
          // X MODE label
          c.font = "400 7px 'Press Start 2P', monospace";
          c.fillStyle = "rgba(168,85,247,0.4)";
          c.shadowBlur = 0;
          c.fillText("⚡ X MODE ⚡", CANVAS_W / 2, 28);
        });
        ctx.drawImage(hud, 0, 0, CANVAS_W, 100);
      } else {
        ctx.strokeStyle = "rgba(20,60,10,0.6)";
        ctx.strokeText(scoreStr, CANVAS_W / 2, 58);
        ctx.fillStyle = "#fff";
        ctx.fillText(scoreStr, CANVAS_W / 2, 58);
      }

      ctx.restore();
    }

    // The page already shows the game's name, so the card greets the player
    function titleCard(maxPx: number) {
      const name = playerNameRef.current;
      const text = name ? `Ready, ${name}?` : "Flappy Chilku";
      const px = Math.min(maxPx, Math.floor(270 / text.length));
      return { text, font: `400 ${px}px 'Press Start 2P', monospace` };
    }

    function drawTitleScreen(frame: number) {
      if (xModeRef.current) return drawXTitleScreen(frame);
      ctx.save();

      const cw = 300;
      const ch = 70;
      const cx = CANVAS_W / 2 - cw / 2;
      const cy = 120;

      const pulse = 1 + Math.sin(frame * 0.04) * 0.012;
      ctx.translate(CANVAS_W / 2, cy + ch / 2);
      ctx.scale(pulse, pulse);
      ctx.translate(-CANVAS_W / 2, -(cy + ch / 2));

      ctx.fillStyle = "#4B8F22";
      ctx.fillRect(cx, cy, cw, ch);
      ctx.fillStyle = "#5EAA2B";
      ctx.fillRect(cx + 3, cy + 3, cw - 6, ch - 6);
      ctx.fillStyle = "#7FCC3C";
      ctx.fillRect(cx + 3, cy + 3, cw - 6, 3);
      ctx.fillStyle = "#3D7A1A";
      ctx.fillRect(cx + 3, cy + ch - 6, cw - 6, 3);
      ctx.strokeStyle = "#2D5016";
      ctx.lineWidth = 2;
      ctx.strokeRect(cx, cy, cw, ch);

      ctx.textAlign = "center";
      const card = titleCard(15);
      ctx.font = card.font;
      ctx.fillStyle = "rgba(20,60,10,0.4)";
      ctx.fillText(card.text, CANVAS_W / 2, cy + 44);
      ctx.fillStyle = "#fff";
      ctx.fillText(card.text, CANVAS_W / 2, cy + 42);
      ctx.restore();

      if (!playerNameRef.current) return;
      const a = 0.7 + Math.sin(frame * 0.05) * 0.3;
      ctx.save();
      ctx.globalAlpha = a;
      ctx.textAlign = "center";
      ctx.font = "400 10px 'Press Start 2P', monospace";
      ctx.lineWidth = 3;
      ctx.lineJoin = "round";
      ctx.strokeStyle = "rgba(20,60,10,0.5)";
      ctx.strokeText("Tap to Play", CANVAS_W / 2, 295);
      ctx.fillStyle = "#fff";
      ctx.fillText("Tap to Play", CANVAS_W / 2, 295);
      ctx.restore();
    }

    function drawXTitleScreen(frame: number) {
      ctx.save();

      const cw = 320;
      const ch = 80;
      const cx = CANVAS_W / 2 - cw / 2;
      const cy = 115;

      const pulse = 1 + Math.sin(frame * 0.06) * 0.02;
      ctx.translate(CANVAS_W / 2, cy + ch / 2);
      ctx.scale(pulse, pulse);
      ctx.translate(-CANVAS_W / 2, -(cy + ch / 2));

      const card = titleCard(14);
      const panel = getLayer("title", card.text, 240, (ctx) => {
        // Dark panel with neon border
        ctx.fillStyle = "#1A0A30";
        ctx.fillRect(cx, cy, cw, ch);
        ctx.fillStyle = "#220E40";
        ctx.fillRect(cx + 3, cy + 3, cw - 6, ch - 6);

        // Neon glow border
        ctx.save();
        ctx.shadowColor = "#A855F7";
        ctx.shadowBlur = 15 * scale;
        ctx.strokeStyle = "#A855F7";
        ctx.lineWidth = 2;
        ctx.strokeRect(cx, cy, cw, ch);
        ctx.restore();

        // Inner glow lines
        ctx.fillStyle = "rgba(168,85,247,0.3)";
        ctx.fillRect(cx + 3, cy + 3, cw - 6, 2);
        ctx.fillStyle = "rgba(100,40,180,0.2)";
        ctx.fillRect(cx + 3, cy + ch - 5, cw - 6, 2);

        ctx.textAlign = "center";
        ctx.font = card.font;

        // Glowing text
        ctx.save();
        ctx.shadowColor = "#C084FC";
        ctx.shadowBlur = 12 * scale;
        ctx.fillStyle = "#E9D5FF";
        ctx.fillText(card.text, CANVAS_W / 2, cy + 36);
        ctx.restore();

        ctx.font = "400 8px 'Press Start 2P', monospace";
        ctx.fillStyle = "rgba(168,85,247,0.6)";
        ctx.fillText("⚡ X MODE ⚡", CANVAS_W / 2, cy + 60);
      });
      ctx.drawImage(panel, 0, 0, CANVAS_W, 240);
      ctx.restore();

      if (!playerNameRef.current) return;
      // "Tap to Play" pulsing with neon
      const a = 0.7 + Math.sin(frame * 0.07) * 0.3;
      ctx.save();
      ctx.globalAlpha = a;
      const hint = getLayer("play", "", 340, (ctx) => {
        ctx.textAlign = "center";
        ctx.font = "400 10px 'Press Start 2P', monospace";
        ctx.shadowColor = "#A855F7";
        ctx.shadowBlur = 10 * scale;
        ctx.fillStyle = "#C084FC";
        ctx.fillText("Tap to Play", CANVAS_W / 2, 305);
      });
      ctx.drawImage(hint, 0, 0, CANVAS_W, 340);
      ctx.restore();
    }

    function drawGameOver(s: typeof stateRef.current, frame: number) {
      if (xModeRef.current) return drawXGameOver(s, frame);
      ctx.fillStyle = "rgba(0,0,0,0.35)";
      ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);

      const cx = CANVAS_W / 2;

      ctx.save();
      ctx.textAlign = "center";
      ctx.font = "400 20px 'Press Start 2P', monospace";
      ctx.lineWidth = 5;
      ctx.lineJoin = "round";
      ctx.strokeStyle = "rgba(20,60,10,0.6)";
      ctx.strokeText("Game Over", cx, 210);
      ctx.fillStyle = "#fff";
      ctx.fillText("Game Over", cx, 210);
      ctx.restore();

      const cardW = 280;
      const cardH = 164;
      const cardX = cx - cardW / 2;
      const cardY = 232;

      ctx.fillStyle = "#4B8F22";
      ctx.fillRect(cardX, cardY, cardW, cardH);
      ctx.fillStyle = "#5EAA2B";
      ctx.fillRect(cardX + 3, cardY + 3, cardW - 6, cardH - 6);
      ctx.fillStyle = "#7FCC3C";
      ctx.fillRect(cardX + 3, cardY + 3, cardW - 6, 3);
      ctx.fillStyle = "#3D7A1A";
      ctx.fillRect(cardX + 3, cardY + cardH - 6, cardW - 6, 3);
      ctx.strokeStyle = "#2D5016";
      ctx.lineWidth = 2;
      ctx.strokeRect(cardX, cardY, cardW, cardH);

      const inX = cardX + 14;
      const inY = cardY + 14;
      const inW = cardW - 28;
      const inH = cardH - 28;
      ctx.fillStyle = "#3D7A1A";
      ctx.fillRect(inX, inY, inW, inH);
      ctx.fillStyle = "#4B8F22";
      ctx.fillRect(inX + 2, inY + 2, inW - 4, inH - 4);

      ctx.textAlign = "center";

      ctx.font = "400 8px 'Press Start 2P', monospace";
      ctx.fillStyle = "#C8E890";
      ctx.fillText("SCORE", cx, inY + 24);

      ctx.font = "400 22px 'Press Start 2P', monospace";
      ctx.fillStyle = "#fff";
      ctx.fillText(String(s.score), cx, inY + 56);

      if (s.bestScore > 0) {
        ctx.font = "400 7px 'Press Start 2P', monospace";
        ctx.fillStyle = "#C8E890";
        ctx.fillText("BEST", cx, inY + 78);
        ctx.font = "400 14px 'Press Start 2P', monospace";
        ctx.fillStyle = "#fff";
        ctx.fillText(String(s.bestScore), cx, inY + 100);
      }

      if (s.score >= 5) {
        const medalX = cardX + 38;
        const medalY = inY + 48;
        const medalR = 16;
        let medalColor1: string, medalColor2: string, medalOutline: string;
        if (s.score >= 40) {
          medalColor1 = "#E8E8F0"; medalColor2 = "#B8B8D0"; medalOutline = "#8888AA";
        } else if (s.score >= 20) {
          medalColor1 = "#FFD700"; medalColor2 = "#DAA520"; medalOutline = "#B8860B";
        } else if (s.score >= 10) {
          medalColor1 = "#C0C0C0"; medalColor2 = "#A0A0A0"; medalOutline = "#808080";
        } else {
          medalColor1 = "#CD7F32"; medalColor2 = "#A0522D"; medalOutline = "#804020";
        }
        ctx.fillStyle = medalColor2;
        ctx.fillRect(medalX - medalR, medalY - medalR, medalR * 2, medalR * 2);
        ctx.fillStyle = medalColor1;
        ctx.fillRect(medalX - medalR + 3, medalY - medalR + 3, medalR * 2 - 6, medalR * 2 - 6);
        ctx.strokeStyle = medalOutline;
        ctx.lineWidth = 2;
        ctx.strokeRect(medalX - medalR, medalY - medalR, medalR * 2, medalR * 2);
        ctx.fillStyle = medalOutline;
        ctx.font = "bold 14px sans-serif";
        ctx.textAlign = "center";
        ctx.fillText("★", medalX, medalY + 5);
      }

      const a = 0.7 + Math.sin(frame * 0.06) * 0.3;
      ctx.save();
      ctx.globalAlpha = a;
      ctx.textAlign = "center";
      ctx.font = "400 9px 'Press Start 2P', monospace";
      ctx.lineWidth = 3;
      ctx.lineJoin = "round";
      ctx.strokeStyle = "rgba(20,60,10,0.5)";
      ctx.strokeText("Tap to Retry", cx, cardY + cardH + 60);
      ctx.fillStyle = "#fff";
      ctx.fillText("Tap to Retry", cx, cardY + cardH + 60);
      ctx.restore();
      ctx.globalAlpha = 1;
    }

    function drawRank(s: typeof stateRef.current) {
      if (!s.rankText) return;
      const x = xModeRef.current;
      ctx.save();
      ctx.textAlign = "center";
      ctx.font = "400 11px 'Press Start 2P', monospace";
      ctx.lineWidth = 4;
      ctx.lineJoin = "round";
      ctx.strokeStyle = x ? "rgba(60,20,100,0.7)" : "rgba(20,60,10,0.6)";
      ctx.strokeText(s.rankText, CANVAS_W / 2, 428);
      ctx.fillStyle = x ? "#E9D5FF" : "#FFE680";
      ctx.fillText(s.rankText, CANVAS_W / 2, 428);
      ctx.restore();
    }

    function drawPaused(s: typeof stateRef.current) {
      const x = xModeRef.current;
      ctx.save();
      ctx.fillStyle = x ? "rgba(10,5,25,0.6)" : "rgba(0,0,0,0.45)";
      ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);
      ctx.textAlign = "center";
      ctx.fillStyle = x ? "#E9D5FF" : "#fff";
      ctx.font = "400 18px 'Press Start 2P', monospace";
      ctx.fillText("Paused", CANVAS_W / 2, 250);
      ctx.font = "400 48px 'Press Start 2P', monospace";
      ctx.fillText(String(Math.ceil(s.pauseTimer / 60)), CANVAS_W / 2, 335);
      ctx.font = "400 9px 'Press Start 2P', monospace";
      ctx.fillStyle = x ? "#C084FC" : "#C8E890";
      ctx.fillText("Only one pause per game", CANVAS_W / 2, 385);
      ctx.fillText("Leaving again ends the run", CANVAS_W / 2, 405);
      ctx.restore();
    }

    function drawXGameOver(s: typeof stateRef.current, frame: number) {
      // Dim with purple tint
      ctx.fillStyle = "rgba(10,5,25,0.5)";
      ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);

      // Random glitch bars
      if (frame % 8 < 2) {
        for (let i = 0; i < 3; i++) {
          const gy = Math.random() * CANVAS_H;
          ctx.fillStyle = `rgba(168,85,247,${0.05 + Math.random() * 0.08})`;
          ctx.fillRect(0, gy, CANVAS_W, 2 + Math.random() * 4);
        }
      }

      const cx = CANVAS_W / 2;

      const cardY = 232;
      const cardH = 164;
      const panel = getLayer("over", `${s.score}:${s.bestScore}`, 440, (ctx) => {
        // "GAME OVER" with neon glow
        ctx.save();
        ctx.textAlign = "center";
        ctx.font = "400 20px 'Press Start 2P', monospace";
        ctx.shadowColor = "#A855F7";
        ctx.shadowBlur = 20 * scale;
        ctx.lineWidth = 5;
        ctx.lineJoin = "round";
        ctx.strokeStyle = "rgba(60,20,100,0.7)";
        ctx.strokeText("Game Over", cx, 210);
        ctx.fillStyle = "#E9D5FF";
        ctx.fillText("Game Over", cx, 210);
        ctx.restore();

        // Card with neon border
        const cardW = 280;
        const cardX = cx - cardW / 2;

        ctx.fillStyle = "#1A0A30";
        ctx.fillRect(cardX, cardY, cardW, cardH);
        ctx.fillStyle = "#220E40";
        ctx.fillRect(cardX + 3, cardY + 3, cardW - 6, cardH - 6);

        // Neon border
        ctx.save();
        ctx.shadowColor = "#A855F7";
        ctx.shadowBlur = 12 * scale;
        ctx.strokeStyle = "#A855F7";
        ctx.lineWidth = 2;
        ctx.strokeRect(cardX, cardY, cardW, cardH);
        ctx.restore();

        // Inner glow
        ctx.fillStyle = "rgba(168,85,247,0.2)";
        ctx.fillRect(cardX + 3, cardY + 3, cardW - 6, 2);

        // Recessed score area
        const inX = cardX + 14;
        const inY = cardY + 14;
        const inW = cardW - 28;
        const inH = cardH - 28;
        ctx.fillStyle = "rgba(100,40,180,0.15)";
        ctx.fillRect(inX, inY, inW, inH);
        ctx.strokeStyle = "rgba(168,85,247,0.3)";
        ctx.lineWidth = 1;
        ctx.strokeRect(inX, inY, inW, inH);

        ctx.textAlign = "center";

        // Score label
        ctx.font = "400 8px 'Press Start 2P', monospace";
        ctx.fillStyle = "#C084FC";
        ctx.fillText("SCORE", cx, inY + 24);

        // Score value with glow
        ctx.save();
        ctx.font = "400 22px 'Press Start 2P', monospace";
        ctx.shadowColor = "#A855F7";
        ctx.shadowBlur = 10 * scale;
        ctx.fillStyle = "#E9D5FF";
        ctx.fillText(String(s.score), cx, inY + 56);
        ctx.restore();

        // Best score
        if (s.bestScore > 0) {
          ctx.font = "400 7px 'Press Start 2P', monospace";
          ctx.fillStyle = "#C084FC";
          ctx.fillText("BEST", cx, inY + 78);
          ctx.save();
          ctx.font = "400 14px 'Press Start 2P', monospace";
          ctx.shadowColor = "#A855F7";
          ctx.shadowBlur = 6 * scale;
          ctx.fillStyle = "#E9D5FF";
          ctx.fillText(String(s.bestScore), cx, inY + 100);
          ctx.restore();
        }

        // Neon medal
        if (s.score >= 5) {
          const medalX = cardX + 38;
          const medalY = inY + 48;
          const medalR = 16;
          let mHue: number;
          if (s.score >= 40) mHue = 280;
          else if (s.score >= 20) mHue = 50;
          else if (s.score >= 10) mHue = 210;
          else mHue = 25;

          ctx.save();
          ctx.shadowColor = `hsl(${mHue}, 80%, 60%)`;
          ctx.shadowBlur = 10 * scale;
          ctx.fillStyle = `hsl(${mHue}, 50%, 20%)`;
          ctx.fillRect(medalX - medalR, medalY - medalR, medalR * 2, medalR * 2);
          ctx.fillStyle = `hsl(${mHue}, 60%, 40%)`;
          ctx.fillRect(medalX - medalR + 3, medalY - medalR + 3, medalR * 2 - 6, medalR * 2 - 6);
          ctx.strokeStyle = `hsl(${mHue}, 80%, 60%)`;
          ctx.lineWidth = 2;
          ctx.strokeRect(medalX - medalR, medalY - medalR, medalR * 2, medalR * 2);
          ctx.fillStyle = `hsl(${mHue}, 80%, 70%)`;
          ctx.font = "bold 14px sans-serif";
          ctx.textAlign = "center";
          ctx.fillText("★", medalX, medalY + 5);
          ctx.restore();
        }
      });
      ctx.drawImage(panel, 0, 0, CANVAS_W, 440);

      // "Tap to Retry"
      const a = 0.7 + Math.sin(frame * 0.07) * 0.3;
      ctx.save();
      ctx.globalAlpha = a;
      const hint = getLayer("retry", "", 480, (ctx) => {
        ctx.textAlign = "center";
        ctx.font = "400 9px 'Press Start 2P', monospace";
        ctx.shadowColor = "#A855F7";
        ctx.shadowBlur = 8 * scale;
        ctx.fillStyle = "#C084FC";
        ctx.fillText("Tap to Retry", cx, cardY + cardH + 60);
      });
      ctx.drawImage(hint, 0, 0, CANVAS_W, 480);
      ctx.restore();
      ctx.globalAlpha = 1;
    }

    /* ── game loop (delta-time normalised) ────────────────── */
    /* ── one pause per run, when the player leaves the tab ──── */
    const onVisibility = () => {
      const s = stateRef.current;
      if (!document.hidden || !s.gameStarted || s.gameOver || s.pauseTimer > 0) return;
      if (s.pauseUsed) { triggerLose(); return; }
      s.pauseUsed = true;
      s.pauseTimer = PAUSE_COUNTDOWN;
    };
    document.addEventListener("visibilitychange", onVisibility);

    let raf = 0;
    let prevTime = 0;

    function loop(now: number) {
      if (!prevTime) prevTime = now;
      const rawDt = now - prevTime;
      prevTime = now;
      const dt = Math.min(rawDt, 50) / TARGET_DT;

      const s = stateRef.current;
      const prevTick = Math.floor(s.frame);
      s.frame += dt;
      const newTick = Math.floor(s.frame) !== prevTick; // at most 60 times a second

      // ── physics ──
      if (s.pauseTimer > 0) {
        s.pauseTimer = Math.max(s.pauseTimer - dt, 0);
      } else if (s.gameStarted && !s.gameOver) {
        const b = s.bird;

        // X Mode: gravity surge events
        const effectiveGravity = xModeRef.current ? GRAVITY * s.xGravityMult : GRAVITY;
        // Gives the same jump at any frame rate (matches one step per frame at 60fps)
        b.y += (b.velocity + (effectiveGravity * (1 + dt)) / 2) * dt;
        b.velocity += effectiveGravity * dt;
        b.rotation = Math.min(Math.max(b.velocity * 0.08, -0.5), 1.1);

        if (b.y + b.height / 2 >= CANVAS_H - GROUND_H || b.y - b.height / 2 <= 0) {
          triggerLose();
        }

        // Speed curve: 1→2 over 0-50, 2→3 over 50-150
        const speedMult = s.score <= 50
          ? 1 + s.score * 0.02
          : Math.min(2 + (s.score - 50) * 0.01, 3.0);
        const speed = PIPE_SPEED * speedMult * (xModeRef.current ? s.xSpeedBurst : 1) * dt;
        for (let i = s.pipes.length - 1; i >= 0; i--) {
          const pipe = s.pipes[i];
          pipe.x -= speed;
          if (!pipe.passed && pipe.x + PIPE_W < b.x) { pipe.passed = true; s.score++; }
          if (birdHitsPipe(b, pipe)) triggerLose();
          if (pipe.x + PIPE_W < 0) s.pipes.splice(i, 1);
        }

        const dynSpacing = Math.min(PIPE_SPACING + s.score * 2.5, 420);
        if (s.pipes.length && s.pipes[s.pipes.length - 1].x < CANVAS_W - dynSpacing) {
          createPipe(CANVAS_W + 40);
        }

        // ── X Mode exclusive mechanics ──
        if (xModeRef.current) {
          // Gravity surge: countdown → activate surge → countdown to reset
          s.xGravityTimer -= dt;
          if (s.xGravityTimer <= 0) {
            if (s.xGravityMult > 1) {
              // End surge, wait 6 to 8.7 seconds before next
              s.xGravityMult = 1;
              s.xGravityTimer = 360 + Math.floor(Math.random() * 160);
            } else {
              // Start surge for just under a second
              s.xGravityMult = 1.7;
              s.xGravityTimer = 55;
            }
          }

          // Speed burst: countdown → activate burst → countdown to reset
          s.xSpeedTimer -= dt;
          if (s.xSpeedTimer <= 0) {
            if (s.xSpeedBurst > 1) {
              s.xSpeedBurst = 1;
              s.xSpeedTimer = 350 + Math.floor(Math.random() * 200);
            } else {
              s.xSpeedBurst = 1.3;
              s.xSpeedTimer = 35;
            }
          }

          // Meteor spawning — rate increases with score
          const meteorRate = Math.max(120 - s.score * 0.8, 55);
          s.xMeteorTimer -= dt;
          if (s.xMeteorTimer <= 0) {
            s.xMeteorTimer += meteorRate;
            const fromTop = Math.random() > 0.5;
            const mHue = 260 + Math.random() * 80; // purple-pink range
            if (fromTop) {
              // Spawn from top, falling diagonally
              s.meteors.push({
                x: 120 + Math.random() * (CANVAS_W - 60),
                y: -20,
                vx: -1 - Math.random() * 1,
                vy: 2.5 + Math.random() * 1.5,
                size: 5 + Math.random() * 6,
                hue: mHue,
                trail: [],
              });
            } else {
              // Spawn from right side, moving left-diagonally
              s.meteors.push({
                x: CANVAS_W + 20,
                y: 60 + Math.random() * (CANVAS_H - GROUND_H - 100),
                vx: -3 - Math.random() * 2,
                vy: 0.5 - Math.random() * 1,
                size: 4 + Math.random() * 5,
                hue: mHue,
                trail: [],
              });
            }
          }

          // Update meteors
          for (let i = s.meteors.length - 1; i >= 0; i--) {
            const m = s.meteors[i];
            if (newTick) {
              m.trail.push({ x: m.x, y: m.y });
              if (m.trail.length > 18) m.trail.shift();
            }
            m.x += m.vx * dt;
            m.y += m.vy * dt;

            // Collision: circle vs bird AABB (tight)
            const bL = b.x - b.width / 2 + 10;
            const bR = b.x + b.width / 2 - 10;
            const bT = b.y - b.height / 2 + 10;
            const bBo = b.y + b.height / 2 - 10;
            const nearX = Math.max(bL, Math.min(m.x, bR));
            const nearY = Math.max(bT, Math.min(m.y, bBo));
            const dx = m.x - nearX;
            const dy = m.y - nearY;
            if (dx * dx + dy * dy < m.size * m.size) {
              triggerLose();
            }

            // Remove off-screen
            if (m.x < -m.size - 20 || m.y > CANVAS_H + m.size || m.y < -m.size - 100) {
              s.meteors.splice(i, 1);
            }
          }
        }
      }

      // ── draw ──
      ctx.save();

      // X Mode: screen shake on game over
      if (xModeRef.current && s.gameOver && s.frame % 4 < 2) {
        const shakeX = (Math.random() - 0.5) * 4;
        const shakeY = (Math.random() - 0.5) * 4;
        ctx.translate(shakeX, shakeY);
      }

      ctx.clearRect(-5, -5, CANVAS_W + 10, CANVAS_H + 10);
      drawSky(s.frame);
      if (xModeRef.current) drawXParticles(dt);
      for (const pipe of s.pipes) drawPipe(pipe.x, pipe.topHeight);
      drawGround(s.frame);
      if (xModeRef.current && s.meteors.length > 0) drawMeteors(s.meteors);
      drawBird(s.bird, newTick);
      if (xModeRef.current && s.gameStarted && !s.gameOver) drawXWarningOverlay(s);
      drawScoreHUD(s);
      if (!s.gameStarted) drawTitleScreen(s.frame);
      if (s.gameOver) { drawGameOver(s, s.frame); drawRank(s); }
      if (s.pauseTimer > 0) drawPaused(s);

      ctx.restore();

      raf = requestAnimationFrame(loop);
    }

    raf = requestAnimationFrame(loop);
    return () => {
      cancelAnimationFrame(raf);
      resizeObserver.disconnect();
      window.removeEventListener("resize", fitToScreen);
      document.removeEventListener("visibilitychange", onVisibility);
      flapFn.current = null;
      resetFn.current = null;
    };
  }, []);

  useEffect(() => {
    if (loseSoundRef.current) loseSoundRef.current.muted = muted;
  }, [muted]);

  /* ── input handlers ─────────────────────────────────────── */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.code !== "Space" || e.target instanceof HTMLInputElement) return;
      e.preventDefault();
      if (!e.repeat) flap();
    };
    const canvas = canvasRef.current;
    const onMouse = (e: MouseEvent) => {
      // Without a name this focuses the name box, so stop the click taking focus back
      if (!playerNameRef.current) e.preventDefault();
      flap();
    };
    const onTouch = (e: TouchEvent) => { e.preventDefault(); flap(); };
    window.addEventListener("keydown", onKey);
    canvas?.addEventListener("mousedown", onMouse);
    canvas?.addEventListener("touchstart", onTouch, { passive: false });
    return () => {
      window.removeEventListener("keydown", onKey);
      canvas?.removeEventListener("mousedown", onMouse);
      canvas?.removeEventListener("touchstart", onTouch);
    };
  }, [flap]);

  return (
    <>
      <canvas
        ref={canvasRef}
        width={CANVAS_W}
        height={CANVAS_H}
        className="px-edge block w-full h-full cursor-pointer touch-none"
      />
      <button
        type="button"
        onClick={onToggleMute}
        aria-label="Mute sound"
        aria-pressed={muted}
        className="absolute top-3 right-3 w-10 h-10 grid place-items-center text-white bg-black/30 hover:bg-black/45 cursor-pointer"
      >
        <svg width="22" height="22" viewBox="0 0 11 11" fill="currentColor" shapeRendering="crispEdges" aria-hidden="true">
          <path d="M0 4h2V3h1V2h1V1h1v9H4V9H3V8H2V7H0z" />
          {muted ? <path d="M6 3h1v1h1v1h1V4h1V3h1v1h-1v1H9v1h1v1h1v1h-1V7H9V6H8v1H7v1H6V7h1V6h1V5H7V4H6z" /> : <path d="M6 4h1v3H6zM8 2h1v1h1v5H9v1H8V8h1V3H8z" />}
        </svg>
      </button>
    </>
  );
}
