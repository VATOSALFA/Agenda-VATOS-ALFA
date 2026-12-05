'use client';

import { useEffect, useState } from 'react';
import { usePathname } from 'next/navigation';

export interface HeaderSeasonalSlotRect {
  left: number;
  width: number;
  top: number;
  height: number;
}

const MAX_HEADER_HEIGHT = 64;

/**
 * Mide dinámicamente el espacio libre sin texto dentro de la cabecera (`[data-seasonal-slot="header"]`)
 * para colocar adornos de temporada (Muñeco de Nieve, Corona de Reyes, etc.) sin tapar logo ni botones.
 */
export function useHeaderSeasonalSlot(): HeaderSeasonalSlotRect | null {
  const pathname = usePathname();
  const [slotRect, setSlotRect] = useState<HeaderSeasonalSlotRect | null>(null);

  useEffect(() => {
    let rafId = 0;

    const measure = () => {
      const slotEl = document.querySelector('[data-seasonal-slot="header"]') as HTMLElement | null;
      if (slotEl) {
        const rect = slotEl.getBoundingClientRect();
        if (rect.width >= 44 && rect.height >= 40 && rect.top >= -4 && rect.top < 100) {
          setSlotRect({
            left: rect.left,
            width: rect.width,
            top: Math.max(0, rect.top),
            height: Math.min(MAX_HEADER_HEIGHT, rect.height),
          });
          return;
        }
      }
      setSlotRect(null);
    };

    const scheduleMeasure = () => {
      cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(measure);
    };

    scheduleMeasure();
    const timer1 = window.setTimeout(measure, 150);
    const timer2 = window.setTimeout(measure, 600);
    window.addEventListener('resize', scheduleMeasure);
    window.addEventListener('scroll', scheduleMeasure, { passive: true });

    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(scheduleMeasure);
      const slotEl = document.querySelector('[data-seasonal-slot="header"]');
      if (slotEl) ro.observe(slotEl);
      if (document.body) ro.observe(document.body);
    }

    return () => {
      cancelAnimationFrame(rafId);
      window.clearTimeout(timer1);
      window.clearTimeout(timer2);
      window.removeEventListener('resize', scheduleMeasure);
      window.removeEventListener('scroll', scheduleMeasure);
      ro?.disconnect();
    };
  }, [pathname]);

  return slotRect;
}
