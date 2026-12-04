'use client';

import React, { createContext, useContext, useEffect, useState, useMemo, useCallback } from 'react';
import {
  collection,
  doc,
  onSnapshot,
  type QueryConstraint,
} from 'firebase/firestore';
import { useAuth } from '@/contexts/firebase-auth-context';
import type {
  Profesional,
  Service,
  ServiceCategory,
  Product,
  Local,
  User,
} from '@/lib/types';

export interface CatalogSlice<T = any> {
  data: T[];
  loading: boolean;
}

interface AdminCatalogContextValue {
  locales: CatalogSlice<Local>;
  profesionales: CatalogSlice<Profesional>;
  servicios: CatalogSlice<Service>;
  categorias_servicios: CatalogSlice<ServiceCategory>;
  productos: CatalogSlice<Product>;
  usuarios: CatalogSlice<User>;
  terminales: CatalogSlice<any>;
  empresa: CatalogSlice<any>;
  getCatalogEntry: (
    collectionName: string | null | undefined,
    constraints: QueryConstraint[]
  ) => CatalogSlice<any> | null;
}

const AdminCatalogContext = createContext<AdminCatalogContextValue | null>(null);

const SHARED_COLLECTION_NAMES = [
  'locales',
  'profesionales',
  'servicios',
  'categorias_servicios',
  'productos',
  'usuarios',
  'terminales',
] as const;

type SharedCollectionName = (typeof SHARED_COLLECTION_NAMES)[number] | 'empresa';

function createInitialSlices(): Record<SharedCollectionName, CatalogSlice<any>> {
  return {
    locales: { data: [], loading: true },
    profesionales: { data: [], loading: true },
    servicios: { data: [], loading: true },
    categorias_servicios: { data: [], loading: true },
    productos: { data: [], loading: true },
    usuarios: { data: [], loading: true },
    terminales: { data: [], loading: true },
    empresa: { data: [], loading: true },
  };
}

/**
 * Proveedor único de catálogos compartidos para todo el panel administrativo.
 * Reduce ~25-30 listeners duplicados `onSnapshot` en `/agenda`, POS, modales, Kiosco y Estación a 8 listeners únicos.
 */
export function AdminCatalogProvider({ children }: { children: React.ReactNode }) {
  const { db, user } = useAuth();
  const [slices, setSlices] = useState<Record<SharedCollectionName, CatalogSlice<any>>>(createInitialSlices);

  useEffect(() => {
    if (!db || !user) {
      setSlices(createInitialSlices());
      return;
    }

    const unsubscribers: (() => void)[] = [];

    SHARED_COLLECTION_NAMES.forEach((colName) => {
      try {
        const unsub = onSnapshot(
          collection(db, colName),
          (snap) => {
            const items = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
            setSlices((prev) => ({
              ...prev,
              [colName]: { data: items, loading: false },
            }));
          },
          (err) => {
            console.warn(`[AdminCatalogProvider] Listener error in ${colName}:`, err?.message || err);
            setSlices((prev) => ({
              ...prev,
              [colName]: { data: prev[colName].data, loading: false },
            }));
          }
        );
        unsubscribers.push(unsub);
      } catch (e) {
        console.warn(`[AdminCatalogProvider] Failed attaching ${colName}:`, e);
      }
    });

    // Documento único de empresa ('main')
    try {
      const unsubEmpresa = onSnapshot(
        doc(db, 'empresa', 'main'),
        (snap) => {
          const items = snap.exists() ? [{ id: snap.id, ...snap.data() }] : [];
          setSlices((prev) => ({
            ...prev,
            empresa: { data: items, loading: false },
          }));
        },
        (err) => {
          console.warn('[AdminCatalogProvider] Listener error in empresa/main:', err?.message || err);
          setSlices((prev) => ({
            ...prev,
            empresa: { data: prev.empresa.data, loading: false },
          }));
        }
      );
      unsubscribers.push(unsubEmpresa);
    } catch (e) {
      console.warn('[AdminCatalogProvider] Failed attaching empresa/main:', e);
    }

    return () => {
      unsubscribers.forEach((u) => {
        try {
          u();
        } catch {}
      });
    };
  }, [db, user?.uid]);

  const getCatalogEntry = useCallback(
    (collectionName: string | null | undefined, constraints: QueryConstraint[]): CatalogSlice<any> | null => {
      if (!collectionName) return null;

      if ((SHARED_COLLECTION_NAMES as readonly string[]).includes(collectionName)) {
        if (constraints.length === 0) {
          return slices[collectionName as SharedCollectionName];
        }
        return null;
      }

      if (collectionName === 'empresa') {
        if (constraints.length === 0) {
          return slices.empresa;
        }
        if (constraints.length === 1) {
          const c = constraints[0] as any;
          const fieldSegments = c?._field?.segments;
          const isDocId =
            Array.isArray(fieldSegments) &&
            (fieldSegments.join('.') === '__name__' || fieldSegments[0] === '__name__');
          if (c?.type === 'where' && isDocId && c?._op === '==' && c?._value === 'main') {
            return slices.empresa;
          }
        }
      }

      return null;
    },
    [slices]
  );

  const value = useMemo<AdminCatalogContextValue>(
    () => ({
      locales: slices.locales,
      profesionales: slices.profesionales,
      servicios: slices.servicios,
      categorias_servicios: slices.categorias_servicios,
      productos: slices.productos,
      usuarios: slices.usuarios,
      terminales: slices.terminales,
      empresa: slices.empresa,
      getCatalogEntry,
    }),
    [slices, getCatalogEntry]
  );

  return <AdminCatalogContext.Provider value={value}>{children}</AdminCatalogContext.Provider>;
}

export function useAdminCatalogOptional(): AdminCatalogContextValue | null {
  return useContext(AdminCatalogContext);
}
