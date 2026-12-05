'use client';

import React, { useEffect, useRef } from 'react';
import { useHeaderSeasonalSlot } from './use-header-seasonal-slot';

interface PatriasHeaderFireworksProps {
  intensidad: 'sutil' | 'normal';
}

interface Point {
  x: number;
  y: number;
}

interface Rocket {
  x: number;
  y: number;
  vx: number;
  vy: number;
  targetY: number;
  color: string;
  trail: Point[];
}

interface Spark {
  x: number;
  y: number;
  vx: number;
  vy: number;
  color: string;
  size: number;
  alpha: number;
  decay: number;
  drag: number;
  gravity: number;
  twinklePhase: number;
  twinkleSpeed: number;
  trail: Point[];
}

interface Flash {
  x: number;
  y: number;
  radius: number;
  alpha: number;
  color: string;
}

const FIREWORK_PALETTES = [
  { primary: '#10B981', secondary: '#FBBF24', flash: '#A7F3D0' }, // Verde + Oro
  { primary: '#EF4444', secondary: '#FFFFFF', flash: '#FECACA' }, // Rojo + Blanco
  { primary: '#FFFFFF', secondary: '#10B981', flash: '#F8FAFC' }, // Blanco + Verde
  { primary: '#FBBF24', secondary: '#EF4444', flash: '#FEF08A' }, // Oro + Rojo
  { primary: '#34D399', secondary: '#F87171', flash: '#D1FAE5' }, // Esmeralda + Carmesí
];

/**
 * Bandera de México con sombreado de pliegues, escudo estilizado y onda animada continua al viento.
 */
export function PatriasFlagSvg({ width = 56, height = 50 }: { width?: number; height?: number }) {
  const greenFrames =
    'M15 14 Q27 8, 39 12 L35 48 Q22 44, 11 50 Z;' +
    'M15 14 Q27 16, 39 16 L35 52 Q22 52, 11 50 Z;' +
    'M15 14 Q27 12, 39 10 L35 46 Q22 48, 11 50 Z;' +
    'M15 14 Q27 8, 39 12 L35 48 Q22 44, 11 50 Z';

  const whiteFrames =
    'M39 12 Q51 16, 64 17 L60 53 Q47 52, 35 48 Z;' +
    'M39 16 Q51 11, 64 11 L60 47 Q47 47, 35 52 Z;' +
    'M39 10 Q51 13, 64 17 L60 53 Q47 49, 35 46 Z;' +
    'M39 12 Q51 16, 64 17 L60 53 Q47 52, 35 48 Z';

  const redFrames =
    'M64 17 Q77 18, 90 13 L86 49 Q73 54, 60 53 Z;' +
    'M64 11 Q77 15, 90 18 L86 54 Q73 51, 60 47 Z;' +
    'M64 17 Q77 20, 90 14 L86 50 Q73 56, 60 53 Z;' +
    'M64 17 Q77 18, 90 13 L86 49 Q73 54, 60 53 Z';

  const shadeFrames =
    'M15 14 Q27 8, 39 12 Q51 16, 64 17 Q77 18, 90 13 L86 49 Q73 54, 60 53 Q47 52, 35 48 Q22 44, 11 50 Z;' +
    'M15 14 Q27 16, 39 16 Q51 11, 64 11 Q77 15, 90 18 L86 54 Q73 51, 60 47 Q47 47, 35 52 Q22 52, 11 50 Z;' +
    'M15 14 Q27 12, 39 10 Q51 13, 64 17 Q77 20, 90 14 L86 50 Q73 56, 60 53 Q47 49, 35 46 Q22 48, 11 50 Z;' +
    'M15 14 Q27 8, 39 12 Q51 16, 64 17 Q77 18, 90 13 L86 49 Q73 54, 60 53 Q47 52, 35 48 Q22 44, 11 50 Z';

  return (
    <svg width={width} height={height} viewBox="0 0 98 84" fill="none">
      <defs>
        <linearGradient id="mxWaveShade" x1="0%" y1="0%" x2="100%" y2="0%">
          <stop offset="0%" stopColor="rgba(0,0,0,0.16)" />
          <stop offset="35%" stopColor="rgba(255,255,255,0.2)">
            <animate attributeName="offset" values="0.2;0.55;0.2" dur="2.1s" repeatCount="indefinite" />
          </stop>
          <stop offset="70%" stopColor="rgba(0,0,0,0.16)">
            <animate attributeName="offset" values="0.5;0.85;0.5" dur="2.1s" repeatCount="indefinite" />
          </stop>
          <stop offset="100%" stopColor="rgba(255,255,255,0.12)" />
        </linearGradient>
        <linearGradient id="mxGoldStaff" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0%" stopColor="#92400E" />
          <stop offset="50%" stopColor="#FEF08A" />
          <stop offset="100%" stopColor="#B45309" />
        </linearGradient>
      </defs>

      {/* Paño tricolor ondeando continuamente al viento */}
      <g>
        <path d="M15 14 Q27 8, 39 12 L35 48 Q22 44, 11 50 Z" fill="#006847">
          <animate attributeName="d" values={greenFrames} dur="2.1s" repeatCount="indefinite" />
        </path>
        <path d="M39 12 Q51 16, 64 17 L60 53 Q47 52, 35 48 Z" fill="#F8FAFC">
          <animate attributeName="d" values={whiteFrames} dur="2.1s" repeatCount="indefinite" />
        </path>
        <path d="M64 17 Q77 18, 90 13 L86 49 Q73 54, 60 53 Z" fill="#CE1126">
          <animate attributeName="d" values={redFrames} dur="2.1s" repeatCount="indefinite" />
        </path>
        {/* Brillo/sombra dinámica de los pliegues */}
        <path
          d="M15 14 Q27 8, 39 12 Q51 16, 64 17 Q77 18, 90 13 L86 49 Q73 54, 60 53 Q47 52, 35 48 Q22 44, 11 50 Z"
          fill="url(#mxWaveShade)"
        >
          <animate attributeName="d" values={shadeFrames} dur="2.1s" repeatCount="indefinite" />
        </path>

        {/* Escudo central siguiendo la onda de la tela */}
        <g>
          <animateTransform
            attributeName="transform"
            type="translate"
            values="0 0; 0 -2.6; 0 1.4; 0 0"
            dur="2.1s"
            repeatCount="indefinite"
          />
          <ellipse cx="49.5" cy="31.5" rx="5.8" ry="6.2" fill="#92400E" stroke="#C5A880" strokeWidth="0.7" />
          <path d="M45.5 34 Q49.5 38 53.5 34" stroke="#15803D" strokeWidth="1.4" strokeLinecap="round" fill="none" />
          <circle cx="49.5" cy="30" r="2.2" fill="#FEF08A" opacity="0.85" />
        </g>
      </g>

      {/* Asta dorada fija */}
      <line x1="15.5" y1="8" x2="6.5" y2="75" stroke="url(#mxGoldStaff)" strokeWidth="3.4" strokeLinecap="round" />
      <circle cx="16" cy="7.5" r="3.4" fill="url(#mxGoldStaff)" />
    </svg>
  );
}

/**
 * Fuegos artificiales en Canvas 60fps con cohetes ascendentes, gravedad, estelas luminosas
 * y destellos reales confinados dentro de la franja azul superior (`h-16`).
 */
export function PatriasHeaderFireworks({ intensidad }: PatriasHeaderFireworksProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const slotRect = useHeaderSeasonalSlot();
  const badgeWidth = 56;
  const centerLeft = slotRect ? slotRect.left + slotRect.width / 2 - badgeWidth / 2 : null;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const headerHeight = 64;
    let width = window.innerWidth;
    let dpr = Math.min(window.devicePixelRatio || 1, 2);

    const resize = () => {
      width = window.innerWidth;
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(headerHeight * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${headerHeight}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    resize();
    window.addEventListener('resize', resize);

    const rockets: Rocket[] = [];
    const sparks: Spark[] = [];
    const flashes: Flash[] = [];

    const spawnRocket = () => {
      const palette = FIREWORK_PALETTES[Math.floor(Math.random() * FIREWORK_PALETTES.length)];
      const x = 32 + Math.random() * Math.max(40, width - 64);
      rockets.push({
        x,
        y: headerHeight + 2,
        vx: (Math.random() - 0.5) * 0.7,
        vy: -(1.6 + Math.random() * 0.7),
        targetY: 13 + Math.random() * 20,
        color: palette.secondary,
        trail: [],
      });
    };

    const explodeRocket = (rocket: Rocket) => {
      const palette = FIREWORK_PALETTES[Math.floor(Math.random() * FIREWORK_PALETTES.length)];
      const outerCount = intensidad === 'normal' ? 28 : 18;
      const innerCount = intensidad === 'normal' ? 14 : 9;
      const isWillow = Math.random() < 0.35;

      flashes.push({
        x: rocket.x,
        y: rocket.y,
        radius: 14,
        alpha: 0.75,
        color: palette.flash,
      });

      // Anillo exterior principal (crisantemo o sauce dorado)
      for (let i = 0; i < outerCount; i++) {
        const angle = (Math.PI * 2 * i) / outerCount + (Math.random() - 0.5) * 0.14;
        const speed = (isWillow ? 1.15 : 1.45) + Math.random() * 0.85;
        sparks.push({
          x: rocket.x,
          y: rocket.y,
          vx: Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed * 0.78,
          color: isWillow ? '#FBBF24' : palette.primary,
          size: isWillow ? 1.5 : 1.8,
          alpha: 1,
          decay: isWillow ? 0.015 + Math.random() * 0.008 : 0.02 + Math.random() * 0.012,
          drag: isWillow ? 0.945 : 0.93,
          gravity: isWillow ? 0.042 : 0.032,
          twinklePhase: Math.random() * Math.PI * 2,
          twinkleSpeed: 0.28 + Math.random() * 0.25,
          trail: [],
        });
      }

      // Corona interior contrastante
      for (let i = 0; i < innerCount; i++) {
        const angle = (Math.PI * 2 * i) / innerCount + Math.random() * 0.22;
        const speed = 0.65 + Math.random() * 0.55;
        sparks.push({
          x: rocket.x,
          y: rocket.y,
          vx: Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed * 0.8,
          color: palette.secondary,
          size: 1.45,
          alpha: 1,
          decay: 0.024 + Math.random() * 0.012,
          drag: 0.92,
          gravity: 0.026,
          twinklePhase: Math.random() * Math.PI * 2,
          twinkleSpeed: 0.35 + Math.random() * 0.2,
          trail: [],
        });
      }
    };

    // Lanzamiento inicial escalonado
    spawnRocket();
    if (intensidad === 'normal') {
      spawnRocket();
    }

    let rafId = 0;
    let lastTime = performance.now();
    let spawnTimer = 0;

    const tick = (now: number) => {
      const rawDt = (now - lastTime) / 16.6667;
      const dt = Math.min(rawDt, 2.5);
      lastTime = now;

      spawnTimer += rawDt * 16.6667;
      const spawnInterval = intensidad === 'normal' ? 420 : 820;
      if (spawnTimer >= spawnInterval) {
        spawnTimer = 0;
        if (rockets.length < (intensidad === 'normal' ? 5 : 3)) {
          spawnRocket();
        }
      }

      ctx.clearRect(0, 0, width, headerHeight);
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';

      // Destellos de ignición
      for (let i = flashes.length - 1; i >= 0; i--) {
        const f = flashes[i];
        const grad = ctx.createRadialGradient(f.x, f.y, 0, f.x, f.y, f.radius);
        grad.addColorStop(0, `rgba(255,255,255,${f.alpha})`);
        grad.addColorStop(0.5, f.color);
        grad.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.globalAlpha = f.alpha;
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(f.x, f.y, f.radius, 0, Math.PI * 2);
        ctx.fill();

        f.radius += 0.9 * dt;
        f.alpha -= 0.075 * dt;
        if (f.alpha <= 0) flashes.splice(i, 1);
      }

      // Cohetes subiendo con estela de chispa
      for (let i = rockets.length - 1; i >= 0; i--) {
        const r = rockets[i];
        r.trail.push({ x: r.x, y: r.y });
        if (r.trail.length > 5) r.trail.shift();

        r.x += r.vx * dt;
        r.y += r.vy * dt;
        r.vy *= Math.pow(0.985, dt);

        if (r.trail.length > 1) {
          for (let t = 1; t < r.trail.length; t++) {
            const p0 = r.trail[t - 1];
            const p1 = r.trail[t];
            ctx.globalAlpha = (t / r.trail.length) * 0.75;
            ctx.strokeStyle = r.color;
            ctx.lineWidth = 1.6;
            ctx.beginPath();
            ctx.moveTo(p0.x, p0.y);
            ctx.lineTo(p1.x, p1.y);
            ctx.stroke();
          }
        }

        ctx.globalAlpha = 1;
        ctx.fillStyle = '#FFFFFF';
        ctx.beginPath();
        ctx.arc(r.x, r.y, 1.7, 0, Math.PI * 2);
        ctx.fill();

        if (r.y <= r.targetY || r.vy > -0.35) {
          explodeRocket(r);
          rockets.splice(i, 1);
        }
      }

      // Chispas de explosión con estela y gravedad
      for (let i = sparks.length - 1; i >= 0; i--) {
        const s = sparks[i];
        s.trail.push({ x: s.x, y: s.y });
        if (s.trail.length > 6) s.trail.shift();

        const dragFactor = Math.pow(s.drag, dt);
        s.vx *= dragFactor;
        s.vy *= dragFactor;
        s.vy += s.gravity * dt;

        s.x += s.vx * dt;
        s.y += s.vy * dt;
        s.alpha -= s.decay * dt;
        s.twinklePhase += s.twinkleSpeed * dt;

        if (s.alpha <= 0.02 || s.y > headerHeight + 8) {
          sparks.splice(i, 1);
          continue;
        }

        const flicker = s.alpha < 0.5 ? 0.55 + 0.45 * Math.sin(s.twinklePhase) : 1;
        const effectiveAlpha = Math.max(0, Math.min(1, s.alpha * flicker));

        // Estela de luz detrás de cada chispa
        if (s.trail.length > 1) {
          for (let t = 1; t < s.trail.length; t++) {
            const p0 = s.trail[t - 1];
            const p1 = s.trail[t];
            const segRatio = t / s.trail.length;
            ctx.globalAlpha = effectiveAlpha * segRatio * 0.72;
            ctx.strokeStyle = s.color;
            ctx.lineWidth = Math.max(0.6, s.size * segRatio);
            ctx.lineCap = 'round';
            ctx.beginPath();
            ctx.moveTo(p0.x, p0.y);
            ctx.lineTo(p1.x, p1.y);
            ctx.stroke();
          }
        }

        // Cabeza brillante blanca/color
        ctx.globalAlpha = effectiveAlpha;
        ctx.fillStyle = s.color;
        ctx.beginPath();
        ctx.arc(s.x, s.y, s.size, 0, Math.PI * 2);
        ctx.fill();

        ctx.globalAlpha = effectiveAlpha * 0.85;
        ctx.fillStyle = '#FFFFFF';
        ctx.beginPath();
        ctx.arc(s.x, s.y, s.size * 0.48, 0, Math.PI * 2);
        ctx.fill();
      }

      ctx.restore();
      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);

    return () => {
      cancelAnimationFrame(rafId);
      window.removeEventListener('resize', resize);
    };
  }, [intensidad]);

  return (
    <div
      className="fixed top-0 left-0 right-0 h-16 pointer-events-none z-[55] overflow-hidden select-none"
      aria-hidden="true"
    >
      <canvas ref={canvasRef} className="absolute inset-0 block" />

      {centerLeft !== null && (
        <div
          className="absolute bottom-[4px] flex items-center justify-center"
          style={{
            left: `${centerLeft}px`,
            width: `${badgeWidth}px`,
            height: '52px',
            filter: 'drop-shadow(0 2px 6px rgba(0,0,0,0.4))',
          }}
        >
          <PatriasFlagSvg width={56} height={50} />
        </div>
      )}
    </div>
  );
}
