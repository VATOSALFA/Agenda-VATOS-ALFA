'use client';

import React, { useEffect, useRef } from 'react';
import { useHeaderSeasonalSlot } from './use-header-seasonal-slot';

interface NavidadHeaderSnowProps {
  intensidad: 'sutil' | 'normal';
}

interface Snowflake {
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
  alpha: number;
  phase: number;
}

const BANNER_HEIGHT = 64; // Coincide con h-16 de la franja azul superior
const BIN_WIDTH = 4;
const MAX_DRIFT_HEIGHT = 12;
const TARGET_AVG_DRIFT = 6.2;
const ACCUMULATE_MAX_MS = 20000;
const MELT_DURATION_MS = 1700;

function createSeededRng(seed: number) {
  let state = seed >>> 0;
  return () => {
    state |= 0;
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Esquina congelada realista con escarcha granulada pulverizada y micro-grietas de hielo sobre Canvas.
 */
export function NavidadFrostCornerSvg({
  corner,
  width = 210,
  height = 64,
}: {
  corner: 'tl' | 'tr' | 'bl' | 'br';
  width?: number;
  height?: number;
}) {
  const frostCanvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = frostCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.floor(width * dpr);
    canvas.height = Math.floor(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);

    ctx.save();
    if (corner === 'tr') {
      ctx.translate(width, 0);
      ctx.scale(-1, 1);
    } else if (corner === 'bl') {
      ctx.translate(0, height);
      ctx.scale(1, -1);
    } else if (corner === 'br') {
      ctx.translate(width, height);
      ctx.scale(-1, -1);
    }

    const rand = createSeededRng(
      corner.charCodeAt(0) * 131 + corner.charCodeAt(1) * 37 + width + height
    );

    // 1. Bruma helada radial sutil en la esquina
    const cornerGlow = ctx.createRadialGradient(0, 0, 1, 0, 0, Math.max(width * 0.56, height * 0.85));
    cornerGlow.addColorStop(0, 'rgba(240, 249, 255, 0.2)');
    cornerGlow.addColorStop(0.32, 'rgba(186, 230, 253, 0.09)');
    cornerGlow.addColorStop(0.68, 'rgba(147, 197, 253, 0.025)');
    cornerGlow.addColorStop(1, 'rgba(147, 197, 253, 0)');
    ctx.fillStyle = cornerGlow;
    ctx.fillRect(0, 0, width, height);

    const topRimGlow = ctx.createLinearGradient(0, 0, 0, Math.min(height, 14));
    topRimGlow.addColorStop(0, 'rgba(224, 242, 254, 0.11)');
    topRimGlow.addColorStop(1, 'rgba(224, 242, 254, 0)');
    ctx.fillStyle = topRimGlow;
    ctx.fillRect(0, 0, width * 0.72, Math.min(height, 14));

    // 2. Micro-grietas finas desde el borde superior y lateral
    ctx.lineCap = 'round';
    const streakCount = Math.max(16, Math.round((width * height) / 480));
    for (let i = 0; i < streakCount; i++) {
      const fromTop = rand() < 0.7;
      const sx = fromTop ? Math.pow(rand(), 1.75) * width * 0.78 : Math.pow(rand(), 2.3) * width * 0.16;
      const sy = fromTop ? rand() * 2 : Math.pow(rand(), 1.7) * height * 0.78;
      const distFactor = Math.max(0.15, 1 - (sx / width + sy / height) * 0.65);
      const len = (5 + rand() * 19) * distFactor;
      const angle = fromTop
        ? Math.PI * (0.24 + rand() * 0.48)
        : Math.PI * (0.04 + rand() * 0.34);
      const ex = sx + Math.cos(angle) * len;
      const ey = sy + Math.sin(angle) * len;

      ctx.strokeStyle =
        rand() < 0.65
          ? `rgba(255, 255, 255, ${(0.05 + rand() * 0.15) * distFactor})`
          : `rgba(186, 230, 253, ${(0.06 + rand() * 0.14) * distFactor})`;
      ctx.lineWidth = 0.35 + rand() * 0.3;
      ctx.beginPath();
      ctx.moveTo(sx, sy);
      ctx.lineTo(ex, ey);
      ctx.stroke();

      if (rand() < 0.3 && len > 9) {
        const bx = sx + Math.cos(angle) * (len * (0.4 + rand() * 0.3));
        const by = sy + Math.sin(angle) * (len * (0.4 + rand() * 0.3));
        const bAngle = angle + (rand() < 0.5 ? 0.45 : -0.45);
        const bLen = len * (0.28 + rand() * 0.24);
        ctx.beginPath();
        ctx.moveTo(bx, by);
        ctx.lineTo(bx + Math.cos(bAngle) * bLen, by + Math.sin(bAngle) * bLen);
        ctx.stroke();
      }
    }

    // 3. Escarcha granulada sutil concentrada en la esquina
    const grainCount = Math.max(420, Math.round((width * height) / 10));
    for (let i = 0; i < grainCount; i++) {
      const inTopEdge = rand() < 0.38;
      const gx = inTopEdge
        ? Math.pow(rand(), 1.75) * width * 0.92
        : Math.pow(rand(), 2.25) * width * 0.88;
      const gy = inTopEdge
        ? Math.pow(rand(), 2.5) * height * 0.85
        : Math.pow(rand(), 2.0) * height * 0.92;

      const normDist = Math.hypot(gx / width, gy / (height * 1.1));
      if (normDist > 0.96) continue;

      const densityFade = Math.max(0, 1 - Math.pow(normDist, 0.85));
      const size = 0.4 + rand() * (0.48 + densityFade * 0.55);
      const alpha = (0.05 + rand() * 0.38) * (0.18 + densityFade * 0.82);

      const paletteRoll = rand();
      if (paletteRoll < 0.58) {
        ctx.fillStyle = `rgba(255, 255, 255, ${alpha.toFixed(3)})`;
      } else if (paletteRoll < 0.88) {
        ctx.fillStyle = `rgba(224, 242, 254, ${alpha.toFixed(3)})`;
      } else {
        ctx.fillStyle = `rgba(147, 197, 253, ${(alpha * 0.85).toFixed(3)})`;
      }

      if (rand() < 0.72) {
        ctx.fillRect(gx, gy, size, size);
      } else {
        ctx.beginPath();
        ctx.arc(gx, gy, size * 0.52, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // 4. Filo helado discreto pegado al borde de la esquina
    const edgeGrad = ctx.createLinearGradient(0, 0, width * 0.45, 0);
    edgeGrad.addColorStop(0, 'rgba(255, 255, 255, 0.32)');
    edgeGrad.addColorStop(1, 'rgba(255, 255, 255, 0)');
    ctx.strokeStyle = edgeGrad;
    ctx.lineWidth = 0.9;
    ctx.beginPath();
    ctx.moveTo(0, 0.5);
    ctx.lineTo(width * 0.45, 0.5);
    ctx.stroke();

    ctx.restore();
  }, [corner, width, height]);

  return (
    <canvas
      ref={frostCanvasRef}
      style={{ width: `${width}px`, height: `${height}px` }}
      className="block pointer-events-none"
    />
  );
}

export function NavidadHeaderSnow({ intensidad }: NavidadHeaderSnowProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const slotRect = useHeaderSeasonalSlot();

  // Motor Canvas de nevada constante + acumulación en franja azul + reinicio cíclico suave
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let animId = 0;
    let width = window.innerWidth;
    let height = BANNER_HEIGHT;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);

    const flakeCount = intensidad === 'normal' ? 48 : 30;
    let binsCount = Math.max(40, Math.ceil(width / BIN_WIDTH) + 1);
    let drift = new Float32Array(binsCount);

    const flakes: Snowflake[] = Array.from({ length: flakeCount }, (_, i) => ({
      x: Math.random() * width,
      y: Math.random() * height,
      vx: (Math.random() - 0.5) * 14,
      vy: 18 + Math.random() * 24,
      radius: 1.3 + Math.random() * 2.1,
      alpha: 0.55 + Math.random() * 0.4,
      phase: (i * 0.7) % (Math.PI * 2),
    }));

    let cyclePhase: 'accumulating' | 'clearing' = 'accumulating';
    let phaseStart = performance.now();
    let lastTime = performance.now();

    const resizeCanvas = () => {
      width = window.innerWidth;
      height = BANNER_HEIGHT;
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      const nextBins = Math.max(40, Math.ceil(width / BIN_WIDTH) + 1);
      if (nextBins !== binsCount) {
        const nextDrift = new Float32Array(nextBins);
        for (let i = 0; i < Math.min(binsCount, nextBins); i++) {
          nextDrift[i] = drift[i];
        }
        drift = nextDrift;
        binsCount = nextBins;
      }
    };

    resizeCanvas();
    window.addEventListener('resize', resizeCanvas);

    const depositSnow = (x: number, radius: number) => {
      const centerIdx = Math.max(0, Math.min(binsCount - 1, Math.round(x / BIN_WIDTH)));
      const amount = radius * 0.55;
      for (let offset = -3; offset <= 3; offset++) {
        const idx = centerIdx + offset;
        if (idx < 0 || idx >= binsCount) continue;
        const falloff = Math.exp(-(offset * offset) / 3.2);
        drift[idx] = Math.min(MAX_DRIFT_HEIGHT, drift[idx] + amount * falloff);
      }
    };

    const renderFrame = (now: number) => {
      const dt = Math.min(0.05, (now - lastTime) / 1000);
      lastTime = now;

      ctx.clearRect(0, 0, width, height);

      // Suavizado ligero del manto de nieve para formar curvas naturales
      if (cyclePhase === 'accumulating') {
        for (let i = 1; i < binsCount - 1; i++) {
          const avg = (drift[i - 1] + drift[i] * 6 + drift[i + 1]) / 8;
          drift[i] = avg;
        }
      }

      // Calcular promedio actual para transición limpia de reinicio
      let sumDrift = 0;
      for (let i = 0; i < binsCount; i++) sumDrift += drift[i];
      const avgDrift = sumDrift / binsCount;

      if (
        cyclePhase === 'accumulating' &&
        (now - phaseStart >= ACCUMULATE_MAX_MS || avgDrift >= TARGET_AVG_DRIFT)
      ) {
        cyclePhase = 'clearing';
        phaseStart = now;
      }

      let driftAlpha = 1;
      if (cyclePhase === 'clearing') {
        const progress = Math.min(1, (now - phaseStart) / MELT_DURATION_MS);
        driftAlpha = Math.max(0, 1 - progress);
        for (let i = 0; i < binsCount; i++) {
          drift[i] = Math.max(0, drift[i] * (1 - dt * 2.2));
        }
        if (progress >= 1) {
          drift.fill(0);
          cyclePhase = 'accumulating';
          phaseStart = now;
          driftAlpha = 1;
        }
      }

      // 1. Dibujar nieve acumulada en la base de la franja azul
      if (driftAlpha > 0.01 && avgDrift > 0.05) {
        ctx.save();
        ctx.globalAlpha = driftAlpha * 0.94;
        ctx.beginPath();
        ctx.moveTo(0, height);
        ctx.lineTo(0, height - drift[0]);

        for (let i = 1; i < binsCount - 1; i++) {
          const xCurr = i * BIN_WIDTH;
          const yCurr = height - drift[i];
          const xNext = (i + 1) * BIN_WIDTH;
          const yNext = height - drift[i + 1];
          const xc = (xCurr + xNext) / 2;
          const yc = (yCurr + yNext) / 2;
          ctx.quadraticCurveTo(xCurr, yCurr, xc, yc);
        }

        ctx.lineTo(width, height - drift[binsCount - 1]);
        ctx.lineTo(width, height);
        ctx.closePath();

        const grad = ctx.createLinearGradient(0, height - MAX_DRIFT_HEIGHT, 0, height);
        grad.addColorStop(0, '#FFFFFF');
        grad.addColorStop(0.65, '#EFF6FF');
        grad.addColorStop(1, '#DBEAFE');
        ctx.fillStyle = grad;
        ctx.fill();

        // Contorno hielo sutil para visibilidad tanto sobre fondo azul como claro
        ctx.strokeStyle = 'rgba(147, 197, 253, 0.55)';
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.restore();
      }

      // 2. Actualizar y dibujar copos nevando constantemente en la franja superior
      for (let i = 0; i < flakes.length; i++) {
        const f = flakes[i];
        f.phase += dt * 1.9;
        f.y += f.vy * dt;
        f.x += (f.vx + Math.sin(f.phase) * 14) * dt;

        if (f.x < -8) f.x = width + 8;
        if (f.x > width + 8) f.x = -8;

        const binIdx = Math.max(0, Math.min(binsCount - 1, Math.round(f.x / BIN_WIDTH)));
        const surfaceY = height - (cyclePhase === 'accumulating' ? drift[binIdx] : 0);

        if (f.y >= surfaceY) {
          if (cyclePhase === 'accumulating') {
            depositSnow(f.x, f.radius);
          }
          f.y = -4 - Math.random() * 14;
          f.x = Math.random() * width;
        }

        ctx.beginPath();
        ctx.arc(f.x, f.y, f.radius, 0, Math.PI * 2);
        ctx.fillStyle = `rgba(255, 255, 255, ${f.alpha})`;
        ctx.shadowColor = 'rgba(191, 219, 254, 0.85)';
        ctx.shadowBlur = f.radius * 2.2;
        ctx.fill();
      }
      ctx.shadowBlur = 0;

      animId = requestAnimationFrame(renderFrame);
    };

    animId = requestAnimationFrame(renderFrame);

    return () => {
      cancelAnimationFrame(animId);
      window.removeEventListener('resize', resizeCanvas);
    };
  }, [intensidad]);

  // Posición segura del muñeco de nieve en la franja libre de texto
  const snowmanLeft = slotRect ? slotRect.left + slotRect.width / 2 - 24 : null;

  return (
    <>
      <div
        className="fixed top-0 left-0 right-0 h-16 pointer-events-none z-[55] overflow-hidden select-none"
        aria-hidden="true"
      >
        <style>{`
          @keyframes vatos-snowman-sway {
            0%, 100% { transform: translateY(0) rotate(-1.6deg); }
            50% { transform: translateY(-1.5px) rotate(1.6deg); }
          }
          @keyframes vatos-snowman-arm-wave {
            0%, 100% { transform: rotate(0deg); }
            50% { transform: rotate(-16deg); }
          }
          @keyframes vatos-snowman-scarf {
            0%, 100% { transform: rotate(0deg); }
            50% { transform: rotate(7deg); }
          }
          @keyframes vatos-frost-shimmer {
            0%, 100% { opacity: 0.86; }
            50% { opacity: 1; }
          }
        `}</style>

        {/* Canvas exclusivo para la franja superior: nevada continua + acumulación + reinicio */}
        <canvas ref={canvasRef} className="block w-full h-16" />

        {/* Escarcha realista granulada en las esquinas superiores de la franja azul */}
        <div
          className="absolute top-0 left-0"
          style={{ animation: 'vatos-frost-shimmer 4.5s ease-in-out infinite' }}
        >
          <NavidadFrostCornerSvg corner="tl" width={140} height={46} />
        </div>
        <div
          className="absolute top-0 right-0"
          style={{ animation: 'vatos-frost-shimmer 4.5s ease-in-out 1.2s infinite' }}
        >
          <NavidadFrostCornerSvg corner="tr" width={140} height={46} />
        </div>

        {/* Muñeco de nieve animado en la zona azul vacía sin texto */}
        {snowmanLeft !== null && (
        <div
          className="absolute bottom-[1px]"
          style={{
            left: `${snowmanLeft}px`,
            width: '48px',
            height: '52px',
            animation: 'vatos-snowman-sway 4.2s ease-in-out infinite',
            transformOrigin: '24px 48px',
            filter: 'drop-shadow(0 2px 4px rgba(0,0,0,0.35))',
          }}
        >
          <svg width="48" height="52" viewBox="0 0 64 68" fill="none">
            <defs>
              <radialGradient id="snowBodyGrad" cx="40%" cy="35%" r="65%">
                <stop offset="0%" stopColor="#FFFFFF" />
                <stop offset="70%" stopColor="#F1F5F9" />
                <stop offset="100%" stopColor="#CBD5E1" />
              </radialGradient>
            </defs>

            {/* Sombra sutil sobre la nieve */}
            <ellipse cx="32" cy="64" rx="16" ry="3.2" fill="rgba(148, 163, 184, 0.35)" />

            {/* Cuerpo inferior */}
            <circle cx="32" cy="49" r="14.5" fill="url(#snowBodyGrad)" stroke="#CBD5E1" strokeWidth="0.8" />
            <circle cx="32" cy="46" r="1.7" fill="#1E293B" />
            <circle cx="32" cy="53" r="1.7" fill="#1E293B" />

            {/* Bracito izquierdo de ramita */}
            <path d="M18 45 L7 38 M11 40.5 L8 35" stroke="#78350F" strokeWidth="2.1" strokeLinecap="round" />

            {/* Bracito derecho saludando suavemente */}
            <g style={{ animation: 'vatos-snowman-arm-wave 2.6s ease-in-out infinite', transformOrigin: '45px 45px' }}>
              <path d="M46 45 L57 35 M53 38.5 L57 39.5" stroke="#78350F" strokeWidth="2.1" strokeLinecap="round" />
            </g>

            {/* Cabeza */}
            <circle cx="32" cy="28" r="10.8" fill="url(#snowBodyGrad)" stroke="#CBD5E1" strokeWidth="0.8" />

            {/* Mejillas rosadas sutiles */}
            <ellipse cx="26.5" cy="30.5" rx="2.1" ry="1.2" fill="rgba(244, 63, 94, 0.28)" />
            <ellipse cx="37.5" cy="30.5" rx="2.1" ry="1.2" fill="rgba(244, 63, 94, 0.28)" />

            {/* Ojos */}
            <circle cx="28.3" cy="26.3" r="1.45" fill="#0F172A" />
            <circle cx="35.7" cy="26.3" r="1.45" fill="#0F172A" />
            <circle cx="28.7" cy="25.8" r="0.45" fill="#FFFFFF" />
            <circle cx="36.1" cy="25.8" r="0.45" fill="#FFFFFF" />

            {/* Sonrisa de carbón */}
            <circle cx="28.5" cy="32.4" r="0.8" fill="#1E293B" />
            <circle cx="30.7" cy="33.3" r="0.8" fill="#1E293B" />
            <circle cx="33.3" cy="33.3" r="0.8" fill="#1E293B" />
            <circle cx="35.5" cy="32.4" r="0.8" fill="#1E293B" />

            {/* Nariz de zanahoria */}
            <path d="M32 28.4 L41 30.2 L32 31.1 Z" fill="#F97316" />

            {/* Bufanda roja navideña */}
            <path d="M22.5 36.2 C27 38.8, 37 38.8, 41.5 36.2 C42.6 38.2, 41.6 40.2, 39.5 40.7 C35 41.8, 29 41.8, 24.5 40.7 C22.4 40.2, 21.4 38.2, 22.5 36.2 Z" fill="#DC2626" />
            <g style={{ animation: 'vatos-snowman-scarf 3.2s ease-in-out infinite', transformOrigin: '36px 39px' }}>
              <path d="M35.5 39 L40 48.5 L34.5 49.5 L32.5 40 Z" fill="#B91C1C" />
              <line x1="34.8" y1="47.2" x2="39.2" y2="46.5" stroke="#FCA5A5" strokeWidth="0.9" />
            </g>

            {/* Sombrero de copa invernal con cinta roja y acebo */}
            <rect x="20" y="16.5" width="24" height="3.2" rx="1.6" fill="#0F172A" />
            <path d="M24 16.8 L25.5 5.5 C25.7 4.4, 26.6 3.8, 27.7 3.8 L36.3 3.8 C37.4 3.8, 38.3 4.4, 38.5 5.5 L40 16.8 Z" fill="#1E293B" />
            <rect x="24.5" y="13.5" width="15" height="3" fill="#DC2626" />
            <path d="M37.5 14.5 C39.5 11.5, 42.5 12.2, 40.8 15.2 Z" fill="#16A34A" />
            <circle cx="38" cy="14.6" r="1.4" fill="#EF4444" />
          </svg>
        </div>
      )}
      </div>

      {/* Esquinas inferiores congeladas con escarcha de hielo sutil y translúcida */}
      <div
        className="fixed bottom-0 left-0 pointer-events-none z-[54] select-none"
        style={{ animation: 'vatos-frost-shimmer 5s ease-in-out 0.6s infinite' }}
        aria-hidden="true"
      >
        <NavidadFrostCornerSvg corner="bl" width={98} height={54} />
      </div>
      <div
        className="fixed bottom-0 right-0 pointer-events-none z-[54] select-none"
        style={{ animation: 'vatos-frost-shimmer 5s ease-in-out 2.1s infinite' }}
        aria-hidden="true"
      >
        <NavidadFrostCornerSvg corner="br" width={98} height={54} />
      </div>
    </>
  );
}
