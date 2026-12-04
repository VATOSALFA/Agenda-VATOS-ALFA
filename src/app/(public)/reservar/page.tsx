import { Suspense } from 'react';
import { Metadata } from 'next';
import ReservarClient from './reservar-client';
import { getPublicLandingData } from '@/lib/public-landing-data';
import { getPublicServiciosConfig } from '@/lib/actions/booking';

export const revalidate = 60;

export const metadata: Metadata = {
  title: 'Reservar Cita | VATOS ALFA Barber Shop',
  description: 'Agenda tu cita de corte de cabello, fade o barba en línea sin tiempos de espera en VATOS ALFA Barber Shop.',
  alternates: {
    canonical: 'https://vatosalfa.com/reservar',
  },
};

export default async function ReservarPage() {
  const [initialData, initialServiciosConfig] = await Promise.all([
    getPublicLandingData(),
    getPublicServiciosConfig(),
  ]);

  return (
    <Suspense fallback={null}>
      <ReservarClient
        initialData={initialData}
        initialServiciosConfig={initialServiciosConfig}
      />
    </Suspense>
  );
}
