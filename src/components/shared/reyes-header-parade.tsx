'use client';

import React from 'react';
import { useHeaderSeasonalSlot } from './use-header-seasonal-slot';

interface ReyesHeaderParadeProps {
  intensidad: 'sutil' | 'normal';
}

function ToySoldierSvg({ coatColor = '#DC2626', accentColor = '#F59E0B' }: { coatColor?: string; accentColor?: string }) {
  return (
    <svg width="24" height="34" viewBox="0 0 32 46" fill="none">
      {/* Sombrero alto shako con pluma */}
      <ellipse cx="16" cy="5" rx="2.4" ry="3.2" fill={accentColor} />
      <path d="M10.5 7 C10.5 5.5, 21.5 5.5, 21.5 7 L20.5 14.5 L11.5 14.5 Z" fill="#0F172A" stroke="#334155" strokeWidth="0.6" />
      <rect x="10" y="13.5" width="12" height="2" rx="1" fill="#F59E0B" />
      {/* Rostro y bigotito clásico */}
      <circle cx="16" cy="19.5" r="4.2" fill="#FDE68A" stroke="#F59E0B" strokeWidth="0.5" />
      <circle cx="14.4" cy="18.7" r="0.7" fill="#0F172A" />
      <circle cx="17.6" cy="18.7" r="0.7" fill="#0F172A" />
      <path d="M13 21.3 Q14.5 20.5 16 21.3 Q17.5 20.5 19 21.3" stroke="#1E293B" strokeWidth="1" strokeLinecap="round" fill="none" />
      {/* Casaca y hombreras doradas */}
      <rect x="10.5" y="23.8" width="11" height="10.5" rx="2" fill={coatColor} />
      <circle cx="10.5" cy="25" r="2.1" fill={accentColor} />
      <circle cx="21.5" cy="25" r="2.1" fill={accentColor} />
      <line x1="16" y1="24.5" x2="16" y2="33.5" stroke="#FEF08A" strokeWidth="0.9" strokeDasharray="1.4 1.6" />
      <rect x="10.5" y="31.5" width="11" height="1.8" fill="#0F172A" />
      <rect x="14.8" y="31.2" width="2.4" height="2.4" rx="0.4" fill="#F59E0B" />
      {/* Pantalón y botas marchando */}
      <rect x="11.5" y="34.2" width="3.8" height="7" rx="1" fill="#E2E8F0" />
      <rect x="16.7" y="34.2" width="3.8" height="7" rx="1" fill="#E2E8F0" />
      <path d="M11 40.5 H16 V43.2 C16 44, 15.2 44.5, 14 44.5 H11 Z" fill="#0F172A" />
      <path d="M16.5 40.5 H22 V43.2 C22 44, 21.2 44.5, 20 44.5 H16.5 Z" fill="#0F172A" />
    </svg>
  );
}

/**
 * Decoración de Año Nuevo y Día de Reyes limitada limpiamente a la franja superior:
 * - Corona dorada centrada en el hueco libre de texto (sin estorbar al logo VATOS ALFA).
 * - Desfile continuo de carritos de juguete y soldaditos marchando sobre la franja.
 */
export function ReyesHeaderParade({ intensidad }: ReyesHeaderParadeProps) {
  const slotRect = useHeaderSeasonalSlot();
  const crownLeft = slotRect ? slotRect.left + slotRect.width / 2 - 26 : null;

  return (
    <div
      className="fixed top-0 left-0 right-0 h-16 pointer-events-none z-[55] overflow-hidden select-none"
      aria-hidden="true"
    >
      <style>{`
        @keyframes reyes-parade-loop {
          0% { transform: translate3d(-240px, 0, 0); }
          100% { transform: translate3d(calc(100vw + 120px), 0, 0); }
        }
        @keyframes reyes-soldier-step {
          0%, 100% { transform: translateY(0) rotate(-3deg); }
          50% { transform: translateY(-2.5px) rotate(3deg); }
        }
        @keyframes reyes-crown-float {
          0%, 100% { transform: translateY(0) scale(1); }
          50% { transform: translateY(-2px) scale(1.04); }
        }
      `}</style>

      {/* 1. Corona de Reyes centrada únicamente en el espacio libre de texto */}
      {crownLeft !== null && (
        <div
          className="absolute bottom-[6px]"
          style={{
            left: `${crownLeft}px`,
            width: '52px',
            height: '42px',
            animation: 'reyes-crown-float 3.6s ease-in-out infinite',
            filter: 'drop-shadow(0 2px 6px rgba(245, 158, 11, 0.35))',
          }}
        >
          <svg width="52" height="42" viewBox="0 0 86 68">
            <defs>
              <linearGradient id="reyesCrownGold" x1="0" y1="0" x2="1" y2="1">
                <stop offset="0%" stopColor="#FDE047" />
                <stop offset="50%" stopColor="#F59E0B" />
                <stop offset="100%" stopColor="#B45309" />
              </linearGradient>
            </defs>
            <path
              d="M14 42 L10 16 L26 28 L40 10 L54 28 L70 16 L66 42 Z"
              fill="url(#reyesCrownGold)"
              stroke="#78350F"
              strokeWidth="1.4"
            />
            <rect x="13" y="42" width="54" height="7" rx="3" fill="url(#reyesCrownGold)" stroke="#78350F" strokeWidth="1" />
            <circle cx="10" cy="15" r="2.4" fill="#FEF08A" />
            <circle cx="40" cy="9" r="3.2" fill="#FEF08A" />
            <circle cx="70" cy="15" r="2.4" fill="#FEF08A" />
            <circle cx="26" cy="36" r="2.8" fill="#10B981" />
            <circle cx="40" cy="35" r="3.4" fill="#EF4444" />
            <circle cx="54" cy="36" r="2.8" fill="#3B82F6" />
          </svg>
        </div>
      )}

      {/* 2. Desfile 1 en franja azul: Carrito rojo de cuerda + 2 soldaditos marchando */}
      <div
        className="absolute bottom-[1px] left-0 flex items-end gap-3"
        style={{
          animation: `reyes-parade-loop ${intensidad === 'normal' ? '15s' : '18s'} linear 0.4s infinite`,
          filter: 'drop-shadow(0 2px 4px rgba(0,0,0,0.4))',
        }}
      >
        <div style={{ animation: 'reyes-soldier-step 0.48s ease-in-out infinite' }}>
          <ToySoldierSvg coatColor="#DC2626" accentColor="#F59E0B" />
        </div>
        <div style={{ animation: 'reyes-soldier-step 0.48s ease-in-out 0.24s infinite' }}>
          <ToySoldierSvg coatColor="#1D4ED8" accentColor="#FBBF24" />
        </div>
        <div style={{ animation: 'web-car-bounce 0.24s ease-in-out infinite' }}>
          <svg width="52" height="27" viewBox="0 0 76 40">
            <line x1="4" y1="10" x2="11" y2="10" stroke="#FBBF24" strokeWidth="2" />
            <circle cx="3.5" cy="6.5" r="3" stroke="#F59E0B" strokeWidth="1.6" fill="none" />
            <circle cx="3.5" cy="13.5" r="3" stroke="#F59E0B" strokeWidth="1.6" fill="none" />
            <path
              d="M12 26 C12 20, 16 18, 22 18 L29 10 C33 7, 45 7, 50 11 L57 18 L66 19 C71 20, 73 23, 73 27 L72 30 C72 31.5, 70 32, 67 32 L16 32 C13 32, 12 30, 12 26 Z"
              fill="#EF4444"
            />
            <path d="M31 11.5 C34 9, 44 9, 48 12 L53 18 L25 18 Z" fill="#38BDF8" />
            <circle cx="25" cy="31" r="6.5" fill="#0F172A" />
            <circle cx="25" cy="31" r="3.8" fill="#E2E8F0" />
            <circle cx="58" cy="31" r="6.5" fill="#0F172A" />
            <circle cx="58" cy="31" r="3.8" fill="#E2E8F0" />
          </svg>
        </div>
      </div>

      {/* 3. Desfile 2 en franja azul (escalonado): Carrito deportivo azul + soldadito */}
      <div
        className="absolute bottom-[1px] left-0 flex items-end gap-3"
        style={{
          animation: `reyes-parade-loop ${intensidad === 'normal' ? '15s' : '18s'} linear 8.2s infinite`,
          filter: 'drop-shadow(0 2px 4px rgba(0,0,0,0.4))',
        }}
      >
        <div style={{ animation: 'reyes-soldier-step 0.5s ease-in-out 0.1s infinite' }}>
          <ToySoldierSvg coatColor="#047857" accentColor="#FDE047" />
        </div>
        <div style={{ animation: 'web-car-bounce 0.24s ease-in-out infinite' }}>
          <svg width="50" height="25" viewBox="0 0 76 40">
            <path
              d="M12 26 C12 20, 16 18, 22 18 L29 10 C33 7, 45 7, 50 11 L57 18 L66 19 C71 20, 73 23, 73 27 L72 30 C72 31.5, 70 32, 67 32 L16 32 C13 32, 12 30, 12 26 Z"
              fill="#2563EB"
            />
            <path d="M31 11.5 C34 9, 44 9, 48 12 L53 18 L25 18 Z" fill="#BAE6FD" />
            <circle cx="25" cy="31" r="6.5" fill="#0F172A" />
            <circle cx="25" cy="31" r="3.8" fill="#E2E8F0" />
            <circle cx="58" cy="31" r="6.5" fill="#0F172A" />
            <circle cx="58" cy="31" r="3.8" fill="#E2E8F0" />
          </svg>
        </div>
      </div>
    </div>
  );
}
