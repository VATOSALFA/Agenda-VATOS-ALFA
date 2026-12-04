'use client';

import React from 'react';
import dynamic from 'next/dynamic';
import Header from "@/components/layout/header";
import { useAuth } from '@/contexts/firebase-auth-context';
import { AdminCatalogProvider } from '@/contexts/admin-catalog-context';
import { usePathname } from 'next/navigation';

const AppInitializer = dynamic(() => import('./app-initializer'), { ssr: false });
const JanetFloatingAssistant = dynamic(
  () => import('@/components/ai/janet-floating-assistant').then((m) => m.JanetFloatingAssistant),
  { ssr: false }
);

import { cn } from '@/lib/utils';

interface AppLayoutProps {
  children: React.ReactNode
}

export default function AppLayout({ children }: AppLayoutProps) {
  const { user, loading } = useAuth();
  const pathname = usePathname();

  // 1. DEFENSA ZOMBIE: Si no hay usuario, NO renderizar layout ni initializers.
  // Esto previene que NewSaleSheet intente cargar 'terminales'/'clientes' sin permiso.
  if (loading) return null; // O un spinner si prefieres, pero el AuthContext ya maneja loading global
  if (!user) return null;

  const isFullscreenPage =
    pathname === '/agenda/display' ||
    pathname?.startsWith('/kiosco') ||
    pathname?.startsWith('/estacion');

  if (isFullscreenPage) {
    return (
      <AdminCatalogProvider>
        <main className="min-h-screen">{children}</main>
      </AdminCatalogProvider>
    );
  }

  const isAgenda = pathname?.startsWith('/agenda');
  const mainBottomPadding = isAgenda ? 'pb-20 xl:pb-0' : 'pb-24 xl:pb-16';

  return (
    <AdminCatalogProvider>
      <Header />
      <AppInitializer />
      <main className={cn("pt-16 min-h-screen", mainBottomPadding)}>
        {children}
      </main>
      <JanetFloatingAssistant />
    </AdminCatalogProvider>
  )
}
