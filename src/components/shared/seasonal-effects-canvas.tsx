'use client';

import React from 'react';
import type { TemaTemporadaId } from './seasonal-effects-web-overlay';
import { NavidadHeaderSnow } from './navidad-header-snow';
import { ReyesHeaderParade } from './reyes-header-parade';
import { PatriasHeaderFireworks } from './patrias-header-fireworks';
import { HeaderSeasonalTheme } from './header-seasonal-theme';

interface SeasonalEffectsCanvasProps {
  effectiveTheme: TemaTemporadaId;
  intensidad: 'sutil' | 'normal';
}

export function SeasonalEffectsCanvas({ effectiveTheme, intensidad }: SeasonalEffectsCanvasProps) {
  if (effectiveTheme === 'ninguno') {
    return null;
  }

  if (effectiveTheme === 'navidad') {
    return <NavidadHeaderSnow intensidad={intensidad} />;
  }

  if (effectiveTheme === 'ano_nuevo') {
    return <ReyesHeaderParade intensidad={intensidad} />;
  }

  if (effectiveTheme === 'patrias') {
    return <PatriasHeaderFireworks intensidad={intensidad} />;
  }

  return <HeaderSeasonalTheme effectiveTheme={effectiveTheme} intensidad={intensidad} />;
}
