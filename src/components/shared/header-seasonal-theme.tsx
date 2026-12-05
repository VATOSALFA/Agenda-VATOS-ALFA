'use client';

import React from 'react';
import type { TemaTemporadaId } from './seasonal-effects-web-overlay';
import { useHeaderSeasonalSlot } from './use-header-seasonal-slot';

interface HeaderSeasonalThemeProps {
  effectiveTheme: Exclude<TemaTemporadaId, 'ninguno' | 'navidad' | 'ano_nuevo' | 'patrias'>;
  intensidad: 'sutil' | 'normal';
}

interface BandParticle {
  id: number;
  leftPercent: number;
  duration: number;
  delay: number;
  size: number;
  variant: number;
  driftX: number;
}

const BAND_PARTICLES: BandParticle[] = [
  { id: 0, leftPercent: 6, duration: 3.4, delay: 0.0, size: 15, variant: 0, driftX: 12 },
  { id: 1, leftPercent: 14, duration: 4.1, delay: 0.9, size: 13, variant: 1, driftX: -10 },
  { id: 2, leftPercent: 22, duration: 3.6, delay: 1.7, size: 16, variant: 2, driftX: 14 },
  { id: 3, leftPercent: 31, duration: 4.3, delay: 0.4, size: 14, variant: 0, driftX: -12 },
  { id: 4, leftPercent: 40, duration: 3.8, delay: 2.2, size: 15, variant: 1, driftX: 10 },
  { id: 5, leftPercent: 49, duration: 4.0, delay: 1.1, size: 14, variant: 2, driftX: -14 },
  { id: 6, leftPercent: 58, duration: 3.5, delay: 2.7, size: 16, variant: 0, driftX: 11 },
  { id: 7, leftPercent: 67, duration: 4.2, delay: 0.6, size: 13, variant: 1, driftX: -9 },
  { id: 8, leftPercent: 76, duration: 3.7, delay: 1.9, size: 15, variant: 2, driftX: 13 },
  { id: 9, leftPercent: 85, duration: 4.0, delay: 0.3, size: 14, variant: 0, driftX: -11 },
  { id: 10, leftPercent: 93, duration: 3.6, delay: 1.4, size: 15, variant: 1, driftX: 10 },
];

export function CupidHeartSvg({ width = 54, height = 50 }: { width?: number; height?: number }) {
  return (
    <svg width={width} height={height} viewBox="0 0 88 78" fill="none">
      <defs>
        <radialGradient id="cupidRubyGrad" cx="38%" cy="32%" r="68%">
          <stop offset="0%" stopColor="#FB7185" />
          <stop offset="48%" stopColor="#E11D48" />
          <stop offset="100%" stopColor="#881337" />
        </radialGradient>
        <linearGradient id="cupidGoldShaft" x1="0" y1="1" x2="1" y2="0">
          <stop offset="0%" stopColor="#B45309" />
          <stop offset="45%" stopColor="#FBBF24" />
          <stop offset="100%" stopColor="#FEF08A" />
        </linearGradient>
      </defs>

      {/* Cola emplumada (fletching V-notched) entrando por atrás abajo-izquierda */}
      <g>
        <line x1="11" y1="62" x2="31" y2="48" stroke="url(#cupidGoldShaft)" strokeWidth="2.8" strokeLinecap="round" />
        {/* Plumas con muesca real */}
        <path d="M8 64 L16 58.5 L15 53 L5 60 Z" fill="#F43F5E" stroke="#FECDD3" strokeWidth="0.6" />
        <path d="M8 64 L16 58.5 L20 63 L10 69 Z" fill="#E11D48" stroke="#FECDD3" strokeWidth="0.6" />
        <path d="M13 60.5 L19.5 56 L18.5 51 L11 56 Z" fill="#FDA4AF" opacity="0.85" />
        <path d="M13 60.5 L19.5 56 L23 60 L15.5 65 Z" fill="#FB7185" opacity="0.85" />
      </g>

      {/* Corazón Rubí 3D central */}
      <path
        d="M44 63 C44 63, 18 46.5, 18 28.5 C18 18, 26.5 11.5, 34.5 11.5 C39.5 11.5, 42.8 14.5, 44 18.2 C45.2 14.5, 48.5 11.5, 53.5 11.5 C61.5 11.5, 70 18, 70 28.5 C70 46.5, 44 63, 44 63 Z"
        fill="url(#cupidRubyGrad)"
        stroke="#FECDD3"
        strokeWidth="1.2"
      />
      <ellipse
        cx="31"
        cy="23"
        rx="6.2"
        ry="3.1"
        fill="rgba(255,255,255,0.52)"
        transform="rotate(-28 31 23)"
      />

      {/* Astil saliendo por delante arriba-derecha + punta de flecha triangular con barbas */}
      <g>
        <line x1="53" y1="32.5" x2="73" y2="18.5" stroke="url(#cupidGoldShaft)" strokeWidth="2.8" strokeLinecap="round" />
        {/* Punta barbada clásica de flecha */}
        <path
          d="M83 11.5 L65.5 16.5 L71 20 L69.8 26.8 Z"
          fill="url(#cupidGoldShaft)"
          stroke="#78350F"
          strokeWidth="0.9"
          strokeLinejoin="round"
        />
        <path d="M81 12.8 L70.5 18.2 L71.2 19.6 Z" fill="#FEF9C3" opacity="0.85" />
      </g>
    </svg>
  );
}

/**
 * Emblema central de Zombie para el espacio libre de la cabecera en Halloween.
 */
export function HalloweenZombieSvg({ width = 52, height = 56 }: { width?: number; height?: number }) {
  return (
    <svg width={width} height={height} viewBox="0 0 64 68" fill="none">
      <defs>
        <radialGradient id="zombieSkinGrad" cx="42%" cy="35%" r="65%">
          <stop offset="0%" stopColor="#BEF264" />
          <stop offset="55%" stopColor="#84CC16" />
          <stop offset="100%" stopColor="#4D7C0F" />
        </radialGradient>
      </defs>

      {/* Traje oscuro desgarrado + corbata roja asomando desde la base */}
      <path d="M16 68 C16 54, 23 48, 32 48 C41 48, 48 54, 48 68 Z" fill="#1E293B" stroke="#0F172A" strokeWidth="1" />
      <path d="M27 49 L32 56 L37 49 Z" fill="#CBD5E1" />
      <path d="M30.5 52 L33.5 52 L34.2 63 L32 66 L29.8 63 Z" fill="#DC2626" />

      {/* Manos de zombie levantadas a los lados */}
      <path d="M12 56 C10 51, 13 47, 17 49 L21 56 C18 59, 14 59, 12 56 Z" fill="#84CC16" stroke="#365314" strokeWidth="1" />
      <path d="M52 56 C54 51, 51 47, 47 49 L43 56 C46 59, 50 59, 52 56 Z" fill="#84CC16" stroke="#365314" strokeWidth="1" />

      {/* Cabeza de Zombie redondeada */}
      <rect x="17" y="15" width="30" height="33" rx="13" fill="url(#zombieSkinGrad)" stroke="#365314" strokeWidth="1.2" />

      {/* Cabello oscuro despeinado */}
      <path
        d="M17 25 C17 15, 24 10, 33 10 C41 10, 47 15, 47 24 C45 20, 41 18, 38 20 C35 16, 30 16, 27 20 C23 18, 19 20, 17 25 Z"
        fill="#0F172A"
      />
      <path d="M31 11 C32 6, 36 6, 37 11" stroke="#0F172A" strokeWidth="2.4" strokeLinecap="round" />

      {/* Cicatriz con puntadas en la frente */}
      <path d="M22 22 L31 20" stroke="#365314" strokeWidth="1.2" strokeLinecap="round" />
      <path d="M24 19.5 L24.5 23.5 M27 19 L27.5 23 M29.8 18.5 L30.2 22.2" stroke="#365314" strokeWidth="0.9" strokeLinecap="round" />

      {/* Ojos asimétricos brillantes */}
      <circle cx="25.5" cy="30.5" r="4.8" fill="#3F6212" opacity="0.45" />
      <circle cx="38.5" cy="30" r="4.2" fill="#3F6212" opacity="0.45" />
      <circle cx="25.5" cy="30.5" r="3.8" fill="#FEF9C3" stroke="#365314" strokeWidth="0.9" />
      <circle cx="38.5" cy="30" r="3.1" fill="#FEF08A" stroke="#365314" strokeWidth="0.9" />
      <circle cx="26.2" cy="30.8" r="1.3" fill="#0F172A" />
      <circle cx="38.2" cy="29.6" r="1.1" fill="#0F172A" />

      {/* Nariz + boca cosida con dientito */}
      <path d="M31 35.5 L30 37.5 M33 35.5 L34 37.5" stroke="#365314" strokeWidth="1" strokeLinecap="round" />
      <path d="M24 41.5 Q32 44.5 40 40.5" stroke="#1E293B" strokeWidth="1.4" strokeLinecap="round" fill="none" />
      <rect x="27" y="41.5" width="3.2" height="3.2" rx="0.6" fill="#F8FAFC" />
      <rect x="34.5" y="41" width="2.8" height="2.8" rx="0.6" fill="#F8FAFC" />
      <path d="M26 40.5 V44 M32 41.2 V44.8 M38 39.8 V43.2" stroke="#365314" strokeWidth="0.9" strokeLinecap="round" />
    </svg>
  );
}

/**
 * Araña Viuda Negra con hilo continuo que se descuelga desde arriba y sube repetidamente.
 */
export function HalloweenSpiderDropSvg({
  width = 44,
  height = 176,
  threadLength = 140,
}: {
  width?: number;
  height?: number;
  threadLength?: number;
}) {
  const vbHeight = threadLength + 44;
  const bodyY = threadLength;
  return (
    <svg width={width} height={height} viewBox={`0 0 54 ${vbHeight}`} fill="none">
      {/* Hilo de seda continuo anclado en y=0 */}
      <line x1="27" y1="0" x2="27" y2={bodyY + 2} stroke="rgba(226, 232, 240, 0.85)" strokeWidth="1.25" />
      {/* Patas articuladas */}
      <g stroke="#0F172A" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" fill="none">
        <path d={`M23 ${bodyY + 13} L12 ${bodyY + 3} L6 ${bodyY + 9} L3 ${bodyY + 15}`} />
        <path d={`M22 ${bodyY + 15} L9 ${bodyY + 11} L4 ${bodyY + 18} L2 ${bodyY + 24}`} />
        <path d={`M22 ${bodyY + 18} L10 ${bodyY + 21} L5 ${bodyY + 29} L3 ${bodyY + 35}`} />
        <path d={`M24 ${bodyY + 20} L15 ${bodyY + 28} L10 ${bodyY + 36}`} />
        <path d={`M31 ${bodyY + 13} L42 ${bodyY + 3} L48 ${bodyY + 9} L51 ${bodyY + 15}`} />
        <path d={`M32 ${bodyY + 15} L45 ${bodyY + 11} L50 ${bodyY + 18} L52 ${bodyY + 24}`} />
        <path d={`M32 ${bodyY + 18} L44 ${bodyY + 21} L49 ${bodyY + 29} L51 ${bodyY + 35}`} />
        <path d={`M30 ${bodyY + 20} L39 ${bodyY + 28} L44 ${bodyY + 36}`} />
      </g>
      {/* Abdomen 3D + reloj de arena rojo */}
      <ellipse cx="27" cy={bodyY + 8} rx="7.2" ry="9" fill="#0F172A" stroke="#475569" strokeWidth="0.7" />
      <path
        d={`M25 ${bodyY + 4} L29 ${bodyY + 4} L27.5 ${bodyY + 8} L29 ${bodyY + 12} L25 ${bodyY + 12} L26.5 ${bodyY + 8} Z`}
        fill="#DC2626"
      />
      {/* Cefalotórax y ojitos ámbar */}
      <circle cx="27" cy={bodyY + 19.5} r="4.5" fill="#020617" stroke="#334155" strokeWidth="0.6" />
      <circle cx="25.5" cy={bodyY + 21.5} r="0.9" fill="#F59E0B" />
      <circle cx="28.5" cy={bodyY + 21.5} r="0.9" fill="#F59E0B" />
    </svg>
  );
}

const HALLOWEEN_BATS = [
  { id: 0, topPx: 8, duration: 7.2, delay: 0.0, size: 20 },
  { id: 1, topPx: 26, duration: 8.6, delay: 1.8, size: 17 },
  { id: 2, topPx: 14, duration: 6.8, delay: 3.4, size: 22 },
  { id: 3, topPx: 36, duration: 9.2, delay: 0.9, size: 16 },
  { id: 4, topPx: 20, duration: 7.8, delay: 4.9, size: 19 },
  { id: 5, topPx: 40, duration: 8.1, delay: 6.1, size: 17 },
];

/**
 * Franja continua de pasto verde con briznas y brotes para la parte inferior de la cabecera en Primavera.
 */
export function PrimaveraGrassStripSvg() {
  return (
    <svg
      className="w-full h-[14px] block"
      viewBox="0 0 1200 18"
      preserveAspectRatio="none"
      fill="none"
    >
      {/* Capa trasera de pasto verde oscuro */}
      <path
        d="M0 18 L0 12 Q12 3 22 12 Q34 2 44 11 Q56 4 68 12 Q80 1 92 11 Q104 4 116 12 Q128 2 140 12 Q152 3 164 11 Q176 2 188 12 Q200 4 212 11 Q224 2 236 12 Q248 4 260 11 Q272 2 284 12 Q296 3 308 11 Q320 2 332 12 Q344 4 356 11 Q368 2 380 12 Q392 4 404 11 Q416 2 428 12 Q440 3 452 11 Q464 2 476 12 Q488 4 500 11 Q512 2 524 12 Q536 4 548 11 Q560 2 572 12 Q584 3 596 11 Q608 2 620 12 Q632 4 644 11 Q656 2 668 12 Q680 4 692 11 Q704 2 716 12 Q728 3 740 11 Q752 2 764 12 Q776 4 788 11 Q800 2 812 12 Q824 4 836 11 Q848 2 860 12 Q872 3 884 11 Q896 2 908 12 Q920 4 932 11 Q944 2 956 12 Q968 4 980 11 Q992 2 1004 12 Q1016 3 1028 11 Q1040 2 1052 12 Q1064 4 1076 11 Q1088 2 1100 12 Q1112 4 1124 11 Q1136 2 1148 12 Q1160 3 1172 11 Q1186 2 1200 12 L1200 18 Z"
        fill="#15803D"
      />
      {/* Capa media brillante */}
      <path
        d="M0 18 L0 14 Q16 6 28 14 Q42 5 54 14 Q68 7 82 14 Q96 5 110 14 Q124 6 138 14 Q152 5 166 14 Q180 7 194 14 Q208 5 222 14 Q236 6 250 14 Q264 5 278 14 Q292 7 306 14 Q320 5 334 14 Q348 6 362 14 Q376 5 390 14 Q404 7 418 14 Q432 5 446 14 Q460 6 474 14 Q488 5 502 14 Q516 7 530 14 Q544 5 558 14 Q572 6 586 14 Q600 5 614 14 Q628 7 642 14 Q656 5 670 14 Q684 6 698 14 Q712 5 726 14 Q740 7 754 14 Q768 5 782 14 Q796 6 810 14 Q824 5 838 14 Q852 7 866 14 Q880 5 894 14 Q908 6 922 14 Q936 5 950 14 Q964 7 978 14 Q992 5 1006 14 Q1020 6 1034 14 Q1048 5 1062 14 Q1076 7 1090 14 Q1104 5 1118 14 Q1132 6 1146 14 Q1160 5 1174 14 Q1188 7 1200 14 L1200 18 Z"
        fill="#22C55E"
      />
      {/* Puntas frescas de pasto */}
      <path
        d="M0 18 L0 16 Q22 9 40 16 Q60 10 80 16 Q102 9 124 16 Q146 10 168 16 Q190 9 212 16 Q234 10 256 16 Q278 9 300 16 Q322 10 344 16 Q366 9 388 16 Q410 10 432 16 Q454 9 476 16 Q498 10 520 16 Q542 9 564 16 Q586 10 608 16 Q630 9 652 16 Q674 10 696 16 Q718 9 740 16 Q762 10 784 16 Q806 9 828 16 Q850 10 872 16 Q894 9 916 16 Q938 10 960 16 Q982 9 1004 16 Q1026 10 1048 16 Q1070 9 1092 16 Q1114 10 1136 16 Q1168 9 1200 16 L1200 18 Z"
        fill="#4ADE80"
      />
    </svg>
  );
}

/**
 * Ramo central de flores de Primavera brotando desde el pasto.
 */
export function PrimaveraCenterFlowerSvg({ width = 56, height = 52 }: { width?: number; height?: number }) {
  return (
    <svg width={width} height={height} viewBox="0 0 68 62" fill="none">
      {/* Tallos y hojas desde la base */}
      <path d="M34 61 Q32 42 34 23" stroke="#16A34A" strokeWidth="3" strokeLinecap="round" />
      <path d="M34 61 Q23 48 16 33" stroke="#22C55E" strokeWidth="2.4" strokeLinecap="round" />
      <path d="M34 61 Q45 48 52 33" stroke="#22C55E" strokeWidth="2.4" strokeLinecap="round" />
      <path d="M32 49 C22 45, 20 37, 29 39 Z" fill="#22C55E" />
      <path d="M36 47 C46 43, 48 35, 39 37 Z" fill="#4ADE80" />

      {/* Flor izquierda amarilla */}
      <g transform="translate(15, 31)">
        {[0, 60, 120, 180, 240, 300].map((deg) => (
          <path
            key={deg}
            d="M0 0 C-2.6 -3.5, -2.8 -8.5, 0 -9.5 C2.8 -8.5, 2.6 -3.5, 0 0 Z"
            fill="#FBBF24"
            transform={`rotate(${deg})`}
          />
        ))}
        <circle cx="0" cy="0" r="3" fill="#EA580C" />
      </g>

      {/* Flor derecha lila/coral */}
      <g transform="translate(53, 31)">
        {[0, 60, 120, 180, 240, 300].map((deg) => (
          <path
            key={deg}
            d="M0 0 C-2.6 -3.5, -2.8 -8.5, 0 -9.5 C2.8 -8.5, 2.6 -3.5, 0 0 Z"
            fill="#FB7185"
            transform={`rotate(${deg})`}
          />
        ))}
        <circle cx="0" cy="0" r="3" fill="#FEF08A" />
      </g>

      {/* Flor central rosa grande */}
      <g transform="translate(34, 21)">
        {[0, 45, 90, 135, 180, 225, 270, 315].map((deg) => (
          <path
            key={deg}
            d="M0 0 C-3.6 -4.5, -4 -12.5, 0 -14 C4 -12.5, 3.6 -4.5, 0 0 Z"
            fill="#EC4899"
            stroke="#BE185D"
            strokeWidth="0.4"
            transform={`rotate(${deg})`}
          />
        ))}
        <circle cx="0" cy="0" r="4.4" fill="#FACC15" />
      </g>
    </svg>
  );
}

/**
 * Flor individual brotando del pasto para distribuir en la cabecera de Primavera.
 */
function PrimaveraSproutFlowerSvg({
  petalColor,
  centerColor,
  width = 24,
  height = 28,
}: {
  petalColor: string;
  centerColor: string;
  width?: number;
  height?: number;
}) {
  return (
    <svg width={width} height={height} viewBox="0 0 32 36" fill="none">
      <path d="M16 36 Q15 26 16 15" stroke="#16A34A" strokeWidth="2.4" strokeLinecap="round" />
      <path d="M15 28 C8 25, 7 20, 14 22 Z" fill="#4ADE80" />
      <g transform="translate(16, 14)">
        {[0, 60, 120, 180, 240, 300].map((deg) => (
          <path
            key={deg}
            d="M0 0 C-2.8 -3.5, -3 -9, 0 -10.2 C3 -9, 2.8 -3.5, 0 0 Z"
            fill={petalColor}
            transform={`rotate(${deg})`}
          />
        ))}
        <circle cx="0" cy="0" r="3.1" fill={centerColor} />
      </g>
    </svg>
  );
}

/**
 * Corazón floral realista formado por rosas 3D, follaje con nervaduras y listón dorado satinado.
 */
export function DiaMadresFloralHeartSvg({ width = 56, height = 52 }: { width?: number; height?: number }) {
  const renderRealisticRose = (
    cx: number,
    cy: number,
    gradId: string,
    innerGradId: string,
    rimColor: string,
    scale = 1,
    rot = 0
  ) => (
    <g transform={`translate(${cx}, ${cy}) rotate(${rot}) scale(${scale})`}>
      {/* Pétalos exteriores redondeados */}
      {[0, 60, 120, 180, 240, 300].map((deg) => (
        <path
          key={deg}
          d="M0 0 C-6.5 -1.5, -8.5 -8.5, -2.8 -10 C-0.8 -10.5, 0.8 -10.5, 2.8 -10 C8.5 -8.5, 6.5 -1.5, 0 0 Z"
          fill={`url(#${gradId})`}
          stroke={rimColor}
          strokeWidth="0.45"
          transform={`rotate(${deg})`}
        />
      ))}
      {/* Corona media */}
      {[30, 102, 174, 246, 318].map((deg) => (
        <path
          key={deg}
          d="M0 0 C-4.2 -1.2, -5.5 -6, -1.6 -7 C-0.5 -7.2, 0.5 -7.2, 1.6 -7 C5.5 -6, 4.2 -1.2, 0 0 Z"
          fill={`url(#${innerGradId})`}
          transform={`rotate(${deg})`}
        />
      ))}
      {/* Capullo central en espiral */}
      <circle cx="0" cy="0" r="3.4" fill={`url(#${innerGradId})`} />
      <path
        d="M-2.2 -0.2 C-1.8 -2.8, 1.8 -2.8, 2.1 -0.2 C2.1 1.6, -1.4 1.8, -1.6 0.2"
        stroke="rgba(255,241,242,0.85)"
        strokeWidth="0.95"
        strokeLinecap="round"
        fill="none"
      />
    </g>
  );

  return (
    <svg width={width} height={height} viewBox="0 0 72 64" fill="none">
      <defs>
        <radialGradient id="madresRedOuter" cx="38%" cy="30%" r="72%">
          <stop offset="0%" stopColor="#FB7185" />
          <stop offset="55%" stopColor="#E11D48" />
          <stop offset="100%" stopColor="#881337" />
        </radialGradient>
        <radialGradient id="madresRedInner" cx="40%" cy="35%" r="70%">
          <stop offset="0%" stopColor="#F43F5E" />
          <stop offset="100%" stopColor="#9F1239" />
        </radialGradient>
        <radialGradient id="madresPinkOuter" cx="38%" cy="30%" r="72%">
          <stop offset="0%" stopColor="#FFE4E6" />
          <stop offset="58%" stopColor="#FDA4AF" />
          <stop offset="100%" stopColor="#E11D48" />
        </radialGradient>
        <radialGradient id="madresPinkInner" cx="40%" cy="35%" r="70%">
          <stop offset="0%" stopColor="#FECDD3" />
          <stop offset="100%" stopColor="#BE123C" />
        </radialGradient>
        <radialGradient id="madresIvoryOuter" cx="38%" cy="30%" r="72%">
          <stop offset="0%" stopColor="#FFFFFF" />
          <stop offset="65%" stopColor="#FFE4E6" />
          <stop offset="100%" stopColor="#FDA4AF" />
        </radialGradient>
        <linearGradient id="madresLeafGrad" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#4ADE80" />
          <stop offset="60%" stopColor="#16A34A" />
          <stop offset="100%" stopColor="#14532D" />
        </linearGradient>
        <linearGradient id="madresGoldRibbon" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#FEF08A" />
          <stop offset="48%" stopColor="#C5A880" />
          <stop offset="100%" stopColor="#92400E" />
        </linearGradient>
      </defs>

      {/* Hojas de rosal con nervaduras formando el marco */}
      <g>
        <path d="M16 14 C7 10, 5 18, 12 22 Z" fill="url(#madresLeafGrad)" />
        <path d="M56 14 C65 10, 67 18, 60 22 Z" fill="url(#madresLeafGrad)" />
        <path d="M12 31 C3 29, 4 38, 14 38 Z" fill="url(#madresLeafGrad)" />
        <path d="M60 31 C69 29, 68 38, 58 38 Z" fill="url(#madresLeafGrad)" />
        <path d="M22 45 C14 48, 17 55, 26 50 Z" fill="url(#madresLeafGrad)" />
        <path d="M50 45 C58 48, 55 55, 46 50 Z" fill="url(#madresLeafGrad)" />
      </g>

      {/* Base del corazón floral */}
      <path
        d="M36 53 C36 53, 12 39, 12 22 C12 13, 19 9, 26 9 C31 9, 34.5 12, 36 16 C37.5 12, 41 9, 46 9 C53 9, 60 13, 60 22 C60 39, 36 53, 36 53 Z"
        fill="#4C0519"
        opacity="0.72"
      />

      {/* Rosas formando el corazón en relieve */}
      {renderRealisticRose(22, 16, 'madresRedOuter', 'madresRedInner', '#FFE4E6', 0.88, -10)}
      {renderRealisticRose(50, 16, 'madresRedOuter', 'madresRedInner', '#FFE4E6', 0.88, 12)}
      {renderRealisticRose(16, 28, 'madresPinkOuter', 'madresPinkInner', '#FFF1F2', 0.82, -20)}
      {renderRealisticRose(56, 28, 'madresPinkOuter', 'madresPinkInner', '#FFF1F2', 0.82, 20)}
      {renderRealisticRose(24, 39, 'madresRedOuter', 'madresRedInner', '#FECDD3', 0.8, 8)}
      {renderRealisticRose(48, 39, 'madresRedOuter', 'madresRedInner', '#FECDD3', 0.8, -8)}
      {renderRealisticRose(36, 48, 'madresPinkOuter', 'madresPinkInner', '#FFF1F2', 0.78, 0)}
      {renderRealisticRose(36, 24, 'madresIvoryOuter', 'madresPinkInner', '#FECDD3', 0.92, 5)}
      {renderRealisticRose(31, 33, 'madresRedOuter', 'madresRedInner', '#FFE4E6', 0.76, -6)}
      {renderRealisticRose(42, 33, 'madresPinkOuter', 'madresPinkInner', '#FFF1F2', 0.76, 6)}

      {/* Listón dorado satinado en la base */}
      <g transform="translate(36, 54)">
        <path d="M-2 0 L-12 -5 C-14.5 -2.5, -14.5 2.5, -11 4.5 L-1 1 Z" fill="url(#madresGoldRibbon)" stroke="#78350F" strokeWidth="0.55" />
        <path d="M2 0 L12 -5 C14.5 -2.5, 14.5 2.5, 11 4.5 L1 1 Z" fill="url(#madresGoldRibbon)" stroke="#78350F" strokeWidth="0.55" />
        <path d="M-1.5 1.5 L-7 9.5 L-4 8.5 L-2.5 10 L0 2 Z" fill="#B48A5A" />
        <path d="M1.5 1.5 L7 9.5 L4 8.5 L2.5 10 L0 2 Z" fill="#B48A5A" />
        <rect x="-2.6" y="-2.4" width="5.2" height="5.2" rx="1.8" fill="url(#madresGoldRibbon)" stroke="#78350F" strokeWidth="0.55" />
      </g>
    </svg>
  );
}

/**
 * Mariposa realista con alas divididas, venación, puntitos blancos y antenas finas.
 */
export function DiaMadresButterflySvg({
  width = 26,
  height = 22,
  variant = 0,
}: {
  width?: number;
  height?: number;
  variant?: number;
}) {
  const palette =
    variant % 3 === 0
      ? { top: '#FB7185', bottom: '#E11D48', accent: '#FFE4E6', stroke: '#881337' }
      : variant % 3 === 1
        ? { top: '#FEF3C7', bottom: '#C5A880', accent: '#FFFFFF', stroke: '#78350F' }
        : { top: '#F9A8D4', bottom: '#DB2777', accent: '#FCE7F3', stroke: '#831843' };

  return (
    <svg width={width} height={height} viewBox="0 0 42 34" fill="none">
      {/* Ala superior izquierda + derecha */}
      <path
        d="M20 15 C14 4, 2 3, 2 11 C2 16, 10 19, 19 18 Z"
        fill={palette.top}
        stroke={palette.stroke}
        strokeWidth="0.9"
      />
      <path
        d="M22 15 C28 4, 40 3, 40 11 C40 16, 32 19, 23 18 Z"
        fill={palette.top}
        stroke={palette.stroke}
        strokeWidth="0.9"
      />
      {/* Ala inferior izquierda + derecha */}
      <path
        d="M19 18 C11 18, 5 24, 9 29 C13 33, 19 27, 20 21 Z"
        fill={palette.bottom}
        stroke={palette.stroke}
        strokeWidth="0.9"
      />
      <path
        d="M23 18 C31 18, 37 24, 33 29 C29 33, 23 27, 22 21 Z"
        fill={palette.bottom}
        stroke={palette.stroke}
        strokeWidth="0.9"
      />
      {/* Venación y destellos nacarados */}
      <path d="M18 15 L7 9 M17 16 L6 14 M24 15 L35 9 M25 16 L36 14" stroke={palette.stroke} strokeWidth="0.6" opacity="0.55" />
      <circle cx="7" cy="9.5" r="1.2" fill={palette.accent} />
      <circle cx="35" cy="9.5" r="1.2" fill={palette.accent} />
      <circle cx="11" cy="26" r="1" fill={palette.accent} />
      <circle cx="31" cy="26" r="1" fill={palette.accent} />
      {/* Cuerpo + cabeza + antenas */}
      <ellipse cx="21" cy="19" rx="1.6" ry="6.2" fill="#1E293B" />
      <circle cx="21" cy="12.2" r="1.4" fill="#0F172A" />
      <path d="M20.4 11 C19 7, 17 6, 15.5 6.5 M21.6 11 C23 7, 25 6, 26.5 6.5" stroke="#0F172A" strokeWidth="0.8" strokeLinecap="round" />
    </svg>
  );
}

const MADRES_BUTTERFLIES = [
  { id: 0, topPx: 8, duration: 8.5, delay: 0.0, size: 24, variant: 0 },
  { id: 1, topPx: 28, duration: 9.8, delay: 2.2, size: 20, variant: 1 },
  { id: 2, topPx: 14, duration: 7.9, delay: 4.1, size: 22, variant: 2 },
  { id: 3, topPx: 34, duration: 10.2, delay: 6.3, size: 21, variant: 0 },
  { id: 4, topPx: 18, duration: 8.8, delay: 7.8, size: 19, variant: 1 },
];

/**
 * Personaje realista de Caballero "Papá Alfa": sombrero fedora, lentes oscuros con reflejo,
 * barba perfilada y moño dorado satinado.
 */
export function DiaPadreGentlemanSvg({ width = 54, height = 56 }: { width?: number; height?: number }) {
  return (
    <svg width={width} height={height} viewBox="0 0 68 68" fill="none">
      <defs>
        <linearGradient id="padreFedoraGrad" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#334155" />
          <stop offset="55%" stopColor="#1E293B" />
          <stop offset="100%" stopColor="#020617" />
        </linearGradient>
        <linearGradient id="padreGoldGrad" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#FEF08A" />
          <stop offset="48%" stopColor="#C5A880" />
          <stop offset="100%" stopColor="#92400E" />
        </linearGradient>
        <radialGradient id="padreSkinGrad" cx="45%" cy="38%" r="65%">
          <stop offset="0%" stopColor="#FDE68A" />
          <stop offset="60%" stopColor="#F5C996" />
          <stop offset="100%" stopColor="#D4955F" />
        </radialGradient>
        <linearGradient id="padreBeardGrad" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#1E293B" />
          <stop offset="100%" stopColor="#020617" />
        </linearGradient>
      </defs>

      {/* Solapa de traje elegante + camisa blanca + moño dorado */}
      <path d="M12 68 C13 54, 21 49, 34 49 C47 49, 55 54, 56 68 Z" fill="#0F172A" stroke="#334155" strokeWidth="0.9" />
      <path d="M27 50 L34 64 L41 50 Z" fill="#F8FAFC" />
      <path d="M24 50 L31 62 L28 66 L19 54 Z" fill="#1E293B" />
      <path d="M44 50 L37 62 L40 66 L49 54 Z" fill="#1E293B" />

      {/* Cuello */}
      <rect x="29" y="45" width="10" height="8" rx="3" fill="#D4955F" />

      {/* Orejas */}
      <ellipse cx="18.5" cy="34" rx="2.6" ry="4.2" fill="#E3AD78" stroke="#B47644" strokeWidth="0.6" />
      <ellipse cx="49.5" cy="34" rx="2.6" ry="4.2" fill="#E3AD78" stroke="#B47644" strokeWidth="0.6" />

      {/* Rostro masculino */}
      <path d="M20 24 C20 18, 48 18, 48 24 L47.5 39 C47.5 47, 41 51, 34 51 C27 51, 20.5 47, 20.5 39 Z" fill="url(#padreSkinGrad)" />

      {/* Barba esculpida y bigote imperial */}
      <path
        d="M20 35 C20 46, 26 53, 34 53 C42 53, 48 46, 48 35 C46 39, 43 43, 39 44 C36.5 45, 31.5 45, 29 44 C25 43, 22 39, 20 35 Z"
        fill="url(#padreBeardGrad)"
      />
      {/* Bigote curvado elegante */}
      <path
        d="M34 39 C30 35.5, 24 35.5, 20 39.5 C17.5 42, 16 40, 17.5 37.5 C19.5 35, 22 37.5, 23.5 36.5 C26.5 34, 31.5 34, 34 36.8 C36.5 34, 41.5 34, 44.5 36.5 C46 37.5, 48.5 35, 50.5 37.5 C52 40, 50.5 42, 48 39.5 C44 35.5, 38 35.5, 34 39 Z"
        fill="#020617"
        stroke="#475569"
        strokeWidth="0.45"
      />
      {/* Sonrisa sutil bajo el bigote */}
      <path d="M30 41.5 Q34 43.2 38 41.5" stroke="#F8FAFC" strokeWidth="1" strokeLinecap="round" opacity="0.7" />

      {/* Lentes oscuros de caballero con marco superior e iluminación diagonal */}
      <g>
        <path d="M19 28.5 L29.5 28.5 L29 35 C28.5 37, 21.5 37, 20.5 35 Z" fill="#020617" stroke="#C5A880" strokeWidth="0.95" />
        <path d="M38.5 28.5 L49 28.5 L47.5 35 C46.5 37, 39.5 37, 39 35 Z" fill="#020617" stroke="#C5A880" strokeWidth="0.95" />
        <line x1="29.5" y1="29.5" x2="38.5" y2="29.5" stroke="#C5A880" strokeWidth="1.2" />
        {/* Reflejos diagonales en los cristales */}
        <path d="M21.5 34 L25.5 29.5" stroke="rgba(255,255,255,0.55)" strokeWidth="1.2" strokeLinecap="round" />
        <path d="M40.5 34 L44.5 29.5" stroke="rgba(255,255,255,0.55)" strokeWidth="1.2" strokeLinecap="round" />
      </g>

      {/* Sombrero Fedora elegante con cinta dorada */}
      <g>
        <path
          d="M21 21 L24 9.5 C25 7.5, 29 7, 31.5 8.5 L34 9.6 L36.5 8.5 C39 7, 43 7.5, 44 9.5 L47 21 Z"
          fill="url(#padreFedoraGrad)"
          stroke="#475569"
          strokeWidth="0.6"
        />
        {/* Cinta dorada del sombrero */}
        <path d="M21.8 18 L46.2 18 L47 21 L21 21 Z" fill="url(#padreGoldGrad)" />
        {/* Ala del sombrero */}
        <ellipse cx="34" cy="21.5" rx="22" ry="3.2" fill="#0F172A" stroke="#334155" strokeWidth="0.8" />
      </g>

      {/* Moño Dorado Satinado (#C5A880) en el cuello */}
      <g transform="translate(34, 54)">
        <path d="M-2 0 L-10 -4 C-11.5 -1.5, -11.5 2, -10 4 L-2 0 Z" fill="url(#padreGoldGrad)" stroke="#78350F" strokeWidth="0.55" />
        <path d="M2 0 L10 -4 C11.5 -1.5, 11.5 2, 10 4 L2 0 Z" fill="url(#padreGoldGrad)" stroke="#78350F" strokeWidth="0.55" />
        <rect x="-2.5" y="-2.2" width="5" height="4.4" rx="1.5" fill="#FEF08A" stroke="#78350F" strokeWidth="0.55" />
      </g>
    </svg>
  );
}

/**
 * Poste clásico de barbería (Barber Pole) con espiral girando de forma continua.
 */
export function BarberPoleSvg({
  width = 20,
  height = 46,
  idSuffix = 'main',
}: {
  width?: number;
  height?: number;
  idSuffix?: string;
}) {
  return (
    <svg width={width} height={height} viewBox="0 0 26 56" fill="none">
      <defs>
        <clipPath id={`bpTube-${idSuffix}`}>
          <rect x="6" y="11" width="14" height="34" rx="2" />
        </clipPath>
        <linearGradient id={`bpChrome-${idSuffix}`} x1="0" y1="0" x2="1" y2="0">
          <stop offset="0%" stopColor="#64748B" />
          <stop offset="45%" stopColor="#F8FAFC" />
          <stop offset="100%" stopColor="#475569" />
        </linearGradient>
      </defs>

      {/* Domo superior cromado */}
      <circle cx="13" cy="6.5" r="3.5" fill={`url(#bpChrome-${idSuffix})`} stroke="#334155" strokeWidth="0.6" />
      <rect x="4" y="8.5" width="18" height="3.2" rx="1.4" fill={`url(#bpChrome-${idSuffix})`} stroke="#334155" strokeWidth="0.6" />

      {/* Tubo blanco de cristal con franjas diagonales animadas */}
      <rect x="6" y="11" width="14" height="34" fill="#F8FAFC" />
      <g clipPath={`url(#bpTube-${idSuffix})`}>
        <g style={{ animation: 'barber-pole-scroll 1.6s linear infinite' }}>
          {[-20, -4, 12, 28, 44, 60].map((yOffset) => (
            <g key={yOffset}>
              <path d={`M2 ${yOffset} L24 ${yOffset - 10} L24 ${yOffset - 5} L2 ${yOffset + 5} Z`} fill="#DC2626" />
              <path d={`M2 ${yOffset + 8} L24 ${yOffset - 2} L24 ${yOffset + 3} L2 ${yOffset + 13} Z`} fill="#1D4ED8" />
            </g>
          ))}
        </g>
        {/* Brillo vertical del vidrio */}
        <rect x="8.2" y="11" width="2.4" height="34" fill="rgba(255,255,255,0.42)" />
      </g>
      <rect x="6" y="11" width="14" height="34" stroke="#94A3B8" strokeWidth="0.7" />

      {/* Base cromada */}
      <rect x="4" y="44.5" width="18" height="3.2" rx="1.4" fill={`url(#bpChrome-${idSuffix})`} stroke="#334155" strokeWidth="0.6" />
      <path d="M9.5 47.7 L16.5 47.7 L14.5 52 L11.5 52 Z" fill={`url(#bpChrome-${idSuffix})`} />
    </svg>
  );
}

/**
 * Renderiza el emblema principal en el hueco libre de la cabecera (`[data-seasonal-slot="header"]`)
 * y mantiene las partículas animadas confinadas limpiamente dentro de la franja superior (`h-16`).
 */
export function HeaderSeasonalTheme({ effectiveTheme, intensidad }: HeaderSeasonalThemeProps) {
  const slotRect = useHeaderSeasonalSlot();
  const particles = intensidad === 'normal' ? BAND_PARTICLES : BAND_PARTICLES.slice(0, 7);
  const badgeWidth = 56;
  const centerLeft = slotRect ? slotRect.left + slotRect.width / 2 - badgeWidth / 2 : null;

  const bats = intensidad === 'normal' ? HALLOWEEN_BATS : HALLOWEEN_BATS.slice(0, 4);
  const butterflies = intensidad === 'normal' ? MADRES_BUTTERFLIES : MADRES_BUTTERFLIES.slice(0, 3);

  return (
    <>
      <div
        className="fixed top-0 left-0 right-0 h-16 pointer-events-none z-[55] overflow-hidden select-none"
        aria-hidden="true"
      >
        <style>{`
          @keyframes seasonal-band-fall {
            0% {
              transform: translate3d(0, -18px, 0) rotate(0deg);
              opacity: 0;
            }
            18% { opacity: 0.9; }
            82% { opacity: 0.85; }
            100% {
              transform: translate3d(var(--band-drift, 12px), 68px, 0) rotate(var(--band-rot, 85deg));
              opacity: 0;
            }
          }
          @keyframes seasonal-emblem-beat {
            0%, 100% { transform: translateY(0) scale(1); }
            50% { transform: translateY(-2px) scale(1.05); }
          }
          @keyframes primavera-flower-sway {
            0%, 100% { transform: rotate(-4deg); }
            50% { transform: rotate(4deg); }
          }
          @keyframes halloween-bat-fly-lr {
            0% {
              transform: translate3d(-48px, 0px, 0);
              opacity: 0;
            }
            8% { opacity: 0.95; }
            25% { transform: translate3d(25vw, -6px, 0); }
            50% { transform: translate3d(52vw, 5px, 0); }
            75% { transform: translate3d(78vw, -5px, 0); }
            92% { opacity: 0.95; }
            100% {
              transform: translate3d(calc(100vw + 48px), 2px, 0);
              opacity: 0;
            }
          }
          @keyframes halloween-bat-flap {
            0%, 100% { transform: scaleY(1); }
            50% { transform: scaleY(0.62); }
          }
          @keyframes halloween-spider-long-drop {
            0%, 8% { transform: translateY(-165px) rotate(0deg); }
            34% { transform: translateY(-4px) rotate(-3deg); }
            46% { transform: translateY(-2px) rotate(3deg); }
            58% { transform: translateY(-4px) rotate(-2deg); }
            84%, 100% { transform: translateY(-165px) rotate(0deg); }
          }
          @keyframes madres-butterfly-fly {
            0% {
              transform: translate3d(-44px, 4px, 0) rotate(6deg);
              opacity: 0;
            }
            10% { opacity: 0.96; }
            28% { transform: translate3d(26vw, -7px, 0) rotate(10deg); }
            52% { transform: translate3d(52vw, 6px, 0) rotate(4deg); }
            76% { transform: translate3d(78vw, -6px, 0) rotate(9deg); }
            90% { opacity: 0.95; }
            100% {
              transform: translate3d(calc(100vw + 44px), 2px, 0) rotate(6deg);
              opacity: 0;
            }
          }
          @keyframes madres-wing-flap {
            0%, 100% { transform: scaleX(1) scaleY(1); }
            50% { transform: scaleX(0.74) scaleY(0.92); }
          }
          @keyframes barber-pole-scroll {
            0% { transform: translateY(0px); }
            100% { transform: translateY(-16px); }
          }
        `}</style>

        {/* Telarañas y murciélagos volando de izquierda a derecha dentro de la franja azul */}
        {effectiveTheme === 'halloween' && (
          <>
            <svg className="absolute top-0 left-0 w-16 h-16 opacity-65" viewBox="0 0 72 72" fill="none">
              <path d="M0 0 L68 10 M0 0 L54 34 M0 0 L34 54 M0 0 L10 68" stroke="rgba(226,232,240,0.45)" strokeWidth="0.9" />
              <path d="M18 3 Q14 11 10 14 Q6 17 3 18 M34 5 Q28 19 21 26 Q14 33 5 36 M50 7 Q42 26 32 36 Q22 46 7 52" stroke="rgba(226,232,240,0.35)" strokeWidth="0.8" />
            </svg>
            <svg className="absolute top-0 right-0 w-16 h-16 opacity-65" viewBox="0 0 72 72" fill="none">
              <path d="M72 0 L4 10 M72 0 L18 34 M72 0 L38 54 M72 0 L62 68" stroke="rgba(226,232,240,0.45)" strokeWidth="0.9" />
              <path d="M54 3 Q58 11 62 14 Q66 17 69 18 M38 5 Q44 19 51 26 Q58 33 67 36 M22 7 Q30 26 40 36 Q50 46 65 52" stroke="rgba(226,232,240,0.35)" strokeWidth="0.8" />
            </svg>
            {slotRect && (
              <>
                <svg
                  className="absolute top-0 opacity-60"
                  style={{ left: `${slotRect.left + 8}px`, width: '58px', height: '38px' }}
                  viewBox="0 0 64 42"
                  fill="none"
                >
                  <path d="M0 0 Q32 22 64 0 M16 0 L32 22 L48 0 M6 8 Q32 28 58 8" stroke="rgba(226,232,240,0.4)" strokeWidth="0.8" />
                </svg>
                {slotRect.width > 200 && (
                  <svg
                    className="absolute top-0 opacity-60"
                    style={{ left: `${slotRect.left + slotRect.width - 66}px`, width: '58px', height: '38px' }}
                    viewBox="0 0 64 42"
                    fill="none"
                  >
                    <path d="M0 0 Q32 22 64 0 M16 0 L32 22 L48 0 M6 8 Q32 28 58 8" stroke="rgba(226,232,240,0.4)" strokeWidth="0.8" />
                  </svg>
                )}
              </>
            )}

            {/* Bandada de murciélagos volando de izquierda a derecha */}
            {bats.map((bat) => (
              <div
                key={`bat-${bat.id}`}
                style={{
                  position: 'absolute',
                  left: 0,
                  top: `${bat.topPx}px`,
                  animation: `halloween-bat-fly-lr ${bat.duration}s linear ${bat.delay}s infinite`,
                  filter: 'drop-shadow(0 1px 2px rgba(0,0,0,0.45))',
                }}
              >
                <div
                  style={{
                    animation: `halloween-bat-flap ${0.28 + (bat.id % 3) * 0.06}s ease-in-out infinite`,
                    transformOrigin: 'center',
                  }}
                >
                  <svg width={bat.size + 4} height={bat.size} viewBox="0 0 32 24">
                    <path
                      d="M16 14 C13 7, 5 4, 1 9 C5 10, 6 13, 8 15 C11 13, 14 14, 16 18 C18 14, 21 13, 24 15 C26 13, 27 10, 31 9 C27 4, 19 7, 16 14 Z"
                      fill="#0F172A"
                      stroke="#F97316"
                      strokeWidth="0.9"
                    />
                    <circle cx="14.6" cy="11.5" r="0.8" fill="#FACC15" />
                    <circle cx="17.4" cy="11.5" r="0.8" fill="#FACC15" />
                  </svg>
                </div>
              </div>
            ))}
          </>
        )}

        {/* Franja continua de pasto y flores en Primavera dentro de la franja azul */}
        {effectiveTheme === 'primavera' && (
          <>
            <div className="absolute bottom-0 left-0 right-0 z-10">
              <PrimaveraGrassStripSvg />
            </div>

            {/* Florecitas en los extremos bajos del pasto */}
            <div
              className="absolute bottom-[4px] left-2"
              style={{
                animation: 'primavera-flower-sway 3.2s ease-in-out infinite',
                transformOrigin: 'bottom center',
              }}
            >
              <PrimaveraSproutFlowerSvg petalColor="#FBBF24" centerColor="#EA580C" width={20} height={24} />
            </div>
            <div
              className="absolute bottom-[4px] right-2"
              style={{
                animation: 'primavera-flower-sway 3.6s ease-in-out 0.8s infinite',
                transformOrigin: 'bottom center',
              }}
            >
              <PrimaveraSproutFlowerSvg petalColor="#F472B6" centerColor="#FEF08A" width={20} height={24} />
            </div>

            {/* Flores más altas flanqueando el ramo central dentro del espacio libre */}
            {slotRect && slotRect.width > 125 && (
              <>
                <div
                  className="absolute bottom-[3px]"
                  style={{
                    left: `${Math.max(slotRect.left + 8, (centerLeft ?? slotRect.left) - 34)}px`,
                    animation: 'primavera-flower-sway 3.5s ease-in-out 0.3s infinite',
                    transformOrigin: 'bottom center',
                  }}
                >
                  <PrimaveraSproutFlowerSvg petalColor="#38BDF8" centerColor="#FACC15" width={26} height={32} />
                </div>
                <div
                  className="absolute bottom-[3px]"
                  style={{
                    left: `${Math.min(slotRect.left + slotRect.width - 34, (centerLeft ?? slotRect.left) + badgeWidth + 8)}px`,
                    animation: 'primavera-flower-sway 3.8s ease-in-out 1.1s infinite',
                    transformOrigin: 'bottom center',
                  }}
                >
                  <PrimaveraSproutFlowerSvg petalColor="#C084FC" centerColor="#FEF08A" width={26} height={32} />
                </div>
              </>
            )}

            {/* Florecitas extra si el hueco libre es amplio (ej. landing) */}
            {slotRect && slotRect.width > 280 && (
              <>
                <div
                  className="absolute bottom-[4px]"
                  style={{
                    left: `${slotRect.left + 16}px`,
                    animation: 'primavera-flower-sway 3.3s ease-in-out 0.5s infinite',
                    transformOrigin: 'bottom center',
                  }}
                >
                  <PrimaveraSproutFlowerSvg petalColor="#FB7185" centerColor="#FEF08A" width={24} height={30} />
                </div>
                <div
                  className="absolute bottom-[4px]"
                  style={{
                    left: `${slotRect.left + slotRect.width - 40}px`,
                    animation: 'primavera-flower-sway 3.4s ease-in-out 1.4s infinite',
                    transformOrigin: 'bottom center',
                  }}
                >
                  <PrimaveraSproutFlowerSvg petalColor="#FBBF24" centerColor="#EA580C" width={24} height={30} />
                </div>
              </>
            )}
          </>
        )}

        {/* Mariposas realistas volando suavemente en la franja azul cuando es Día de las Madres */}
        {effectiveTheme === 'dia_madres' &&
          butterflies.map((bf) => (
            <div
              key={`bf-${bf.id}`}
              style={{
                position: 'absolute',
                left: 0,
                top: `${bf.topPx}px`,
                animation: `madres-butterfly-fly ${bf.duration}s ease-in-out ${bf.delay}s infinite`,
                filter: 'drop-shadow(0 2px 3px rgba(0,0,0,0.38))',
              }}
            >
              <div
                style={{
                  animation: `madres-wing-flap ${0.34 + (bf.id % 3) * 0.06}s ease-in-out infinite`,
                  transformOrigin: 'center',
                }}
              >
                <DiaMadresButterflySvg width={bf.size + 4} height={bf.size} variant={bf.variant} />
              </div>
            </div>
          ))}

        {/* Postes de Barbería girando en los costados del hueco libre cuando es Día del Padre */}
        {effectiveTheme === 'dia_padre' && (
          <>
            <div
              className="absolute bottom-[4px]"
              style={{
                left: slotRect && slotRect.width > 125
                  ? `${Math.max(slotRect.left + 8, (centerLeft ?? slotRect.left) - 28)}px`
                  : slotRect
                    ? `${slotRect.left + 4}px`
                    : '22%',
                filter: 'drop-shadow(0 2px 4px rgba(0,0,0,0.45))',
              }}
            >
              <BarberPoleSvg width={18} height={44} idSuffix="left" />
            </div>
            {(!slotRect || slotRect.width > 125) && (
              <div
                className="absolute bottom-[4px]"
                style={{
                  left: slotRect
                    ? `${Math.min(slotRect.left + slotRect.width - 24, (centerLeft ?? slotRect.left) + badgeWidth + 10)}px`
                    : '76%',
                  filter: 'drop-shadow(0 2px 4px rgba(0,0,0,0.45))',
                }}
              >
                <BarberPoleSvg width={18} height={44} idSuffix="right" />
              </div>
            )}
          </>
        )}

        {/* 1. Partículas animadas dentro de la franja superior de 64px (resto de temporadas) */}
        {effectiveTheme !== 'halloween' && effectiveTheme !== 'primavera' && particles.map((spec) => {
        const style: React.CSSProperties = {
          position: 'absolute',
          left: `${spec.leftPercent}%`,
          top: 0,
          animation: `seasonal-band-fall ${spec.duration}s linear ${spec.delay}s infinite`,
          ['--band-drift' as any]: `${spec.driftX}px`,
          ['--band-rot' as any]: `${spec.variant % 2 === 0 ? 75 : -75}deg`,
          filter: 'drop-shadow(0 1px 2px rgba(0,0,0,0.3))',
        };

        return (
          <div key={`${effectiveTheme}-${spec.id}`} style={style}>
            {effectiveTheme === 'san_valentin' && (
              <svg width={spec.size} height={spec.size} viewBox="0 0 32 32">
                <path
                  d="M16 27 C16 27, 4 19.5, 4 10.5 C4 6, 7.5 3, 11.5 3 C14 3, 16 5, 16 7 C16 5, 18 3, 20.5 3 C24.5 3, 28 6, 28 10.5 C28 19.5, 16 27, 16 27 Z"
                  fill={spec.variant % 2 === 0 ? '#E11D48' : '#FB7185'}
                />
              </svg>
            )}

            {effectiveTheme === 'dia_muertos' && (
              <svg width={spec.size + 2} height={spec.size + 2} viewBox="0 0 40 40">
                {[0, 45, 90, 135, 180, 225, 270, 315].map((deg) => (
                  <path
                    key={deg}
                    d="M20 20 C16 11, 15 4.5, 18.2 3.5 C19.4 3, 20.6 3, 21.8 3.5 C25 4.5, 24 11, 20 20 Z"
                    fill="#F97316"
                    transform={`rotate(${deg} 20 20)`}
                  />
                ))}
                <circle cx="20" cy="20" r="4.5" fill="#FACC15" />
              </svg>
            )}

            {effectiveTheme === 'dia_madres' && (
              <svg width={spec.size + 1} height={spec.size + 1} viewBox="0 0 28 28">
                <defs>
                  <linearGradient id={`petalGrad-${spec.id}`} x1="0" y1="0" x2="1" y2="1">
                    <stop offset="0%" stopColor={spec.variant === 0 ? '#FDA4AF' : '#FFE4E6'} />
                    <stop offset="55%" stopColor={spec.variant === 0 ? '#E11D48' : '#FB7185'} />
                    <stop offset="100%" stopColor="#881337" />
                  </linearGradient>
                </defs>
                <path
                  d="M14 4 C20 5, 23 11, 20 18 C17.5 23, 12 24.5, 8 21.5 C5 18.5, 6 11.5, 10 7.5 C11.5 5.5, 12.8 4.2, 14 4 Z"
                  fill={`url(#petalGrad-${spec.id})`}
                  stroke="rgba(255,228,230,0.55)"
                  strokeWidth="0.45"
                />
              </svg>
            )}

            {effectiveTheme === 'dia_padre' && (
              spec.variant === 0 ? (
                <svg width={spec.size + 4} height={spec.size + 4} viewBox="0 0 36 36">
                  <defs>
                    <linearGradient id={`razorSteel-${spec.id}`} x1="0" y1="0" x2="1" y2="1">
                      <stop offset="0%" stopColor="#F8FAFC" />
                      <stop offset="55%" stopColor="#94A3B8" />
                      <stop offset="100%" stopColor="#475569" />
                    </linearGradient>
                  </defs>
                  <path d="M5 23 L21 10 L24 13 L8 26 Z" fill={`url(#razorSteel-${spec.id})`} stroke="#334155" strokeWidth="0.6" />
                  <path d="M18 14 C25 16, 30 22, 33 27 C30 29, 24 23, 17 17 Z" fill="#92400E" stroke="#C5A880" strokeWidth="0.8" />
                  <circle cx="21" cy="15.5" r="1.2" fill="#C5A880" />
                </svg>
              ) : spec.variant === 1 ? (
                <svg width={spec.size + 3} height={spec.size + 3} viewBox="0 0 36 36">
                  <line x1="12" y1="24" x2="26" y2="9" stroke="#E2E8F0" strokeWidth="2.1" strokeLinecap="round" />
                  <line x1="24" y1="24" x2="10" y2="9" stroke="#CBD5E1" strokeWidth="2.1" strokeLinecap="round" />
                  <circle cx="18" cy="16.5" r="1.4" fill="#C5A880" />
                  <circle cx="10.5" cy="25.5" r="3.5" stroke="#C5A880" strokeWidth="1.5" fill="none" />
                  <circle cx="25.5" cy="25.5" r="3.5" stroke="#C5A880" strokeWidth="1.5" fill="none" />
                </svg>
              ) : (
                <svg width={spec.size} height={spec.size} viewBox="0 0 24 24">
                  <path
                    d="M12 2 L14.4 9.6 L22 12 L14.4 14.4 L12 22 L9.6 14.4 L2 12 L9.6 9.6 Z"
                    fill="#C5A880"
                    stroke="#FEF08A"
                    strokeWidth="0.5"
                  />
                </svg>
              )
            )}
          </div>
        );
      })}

      {/* 2. Emblema principal centrado en el hueco libre de la cabecera (donde el muñeco de nieve) */}
      {centerLeft !== null && (
        <div
          className="absolute bottom-[4px] flex items-center justify-center"
          style={{
            left: `${centerLeft}px`,
            width: `${badgeWidth}px`,
            height: '54px',
            animation: 'seasonal-emblem-beat 3.6s ease-in-out infinite',
            transformOrigin: 'center',
            filter: 'drop-shadow(0 2px 6px rgba(0,0,0,0.38))',
          }}
        >
          {effectiveTheme === 'san_valentin' && <CupidHeartSvg width={56} height={50} />}

          {effectiveTheme === 'halloween' && <HalloweenZombieSvg width={52} height={56} />}

          {effectiveTheme === 'dia_muertos' && (
            <svg width="54" height="50" viewBox="0 0 64 58" fill="none">
              <path
                d="M17 24 C17 10, 47 10, 47 24 C47 30, 43 34, 40 36 L40 44 C40 46.5, 24 46.5, 24 44 L24 36 C21 34, 17 30, 17 24 Z"
                fill="#FFFBEB"
                stroke="#F59E0B"
                strokeWidth="1.4"
              />
              <path d="M26 16 Q32 11 38 16" stroke="#E11D48" strokeWidth="1.8" fill="none" strokeLinecap="round" />
              <circle cx="32" cy="14" r="2.2" fill="#F59E0B" />
              <circle cx="25.5" cy="25.5" r="4.8" fill="#1E1B4B" stroke="#F97316" strokeWidth="1.3" />
              <circle cx="38.5" cy="25.5" r="4.8" fill="#1E1B4B" stroke="#F97316" strokeWidth="1.3" />
              <circle cx="25.5" cy="25.5" r="1.6" fill="#FACC15" />
              <circle cx="38.5" cy="25.5" r="1.6" fill="#FACC15" />
              <path d="M32 29.5 L29.5 34 L34.5 34 Z" fill="#1E1B4B" />
              <path d="M25 40 H39 M28.5 38 V42 M32 38 V42 M35.5 38 V42" stroke="#1E1B4B" strokeWidth="1.1" strokeLinecap="round" />
              <circle cx="14" cy="39" r="5" fill="#F97316" />
              <circle cx="50" cy="39" r="5" fill="#F97316" />
            </svg>
          )}

          {effectiveTheme === 'dia_madres' && <DiaMadresFloralHeartSvg width={56} height={52} />}

          {effectiveTheme === 'dia_padre' && <DiaPadreGentlemanSvg width={54} height={56} />}

          {effectiveTheme === 'primavera' && <PrimaveraCenterFlowerSvg width={56} height={52} />}
        </div>
      )}
      </div>

      {/* Capa extendida solo para la araña Viuda Negra que se descuelga hasta abajo repetidamente */}
      {effectiveTheme === 'halloween' && (
        <div
          className="fixed top-0 left-0 right-0 h-[200px] pointer-events-none z-[56] overflow-hidden select-none"
          aria-hidden="true"
        >
          <div
            className="absolute top-0"
            style={{
              left: slotRect && slotRect.width > 160 ? `${slotRect.left + slotRect.width - 54}px` : undefined,
              right: slotRect && slotRect.width > 160 ? undefined : '28px',
              animation: 'halloween-spider-long-drop 6.2s ease-in-out 0.3s infinite',
              transformOrigin: 'top center',
              filter: 'drop-shadow(0 3px 6px rgba(0,0,0,0.45))',
            }}
          >
            <HalloweenSpiderDropSvg width={44} height={176} threadLength={138} />
          </div>
        </div>
      )}
    </>
  );
}
