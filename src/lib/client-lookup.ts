'use client';

import { useState, useEffect, useRef } from 'react';
import {
  collection,
  query,
  where,
  limit,
  getDocs,
  documentId,
  type Firestore,
} from 'firebase/firestore';
import { auth, db } from '@/lib/firebase-client';
import { findMatchingReferrerClient, type ParsedReferralCode } from '@/lib/benefit-security';
import type { Client } from '@/lib/types';

/**
 * Obtiene un mapa de clientes por ID mediante lecturas en lotes (`documentId() in [...]`)
 * evitando suscribir o descargar toda la colección `clientes`.
 */
export async function batchFetchClientsMap(
  firestoreDb: Firestore,
  rawIds: (string | undefined | null)[],
  existingMap?: Map<string, Client>
): Promise<Map<string, Client>> {
  const result = new Map<string, Client>(existingMap || []);
  const missingIds = Array.from(
    new Set(rawIds.filter((id): id is string => typeof id === 'string' && id.trim().length > 0))
  ).filter((id) => !result.has(id));

  if (missingIds.length === 0) return result;

  const CHUNK_SIZE = 30;
  const chunks: string[][] = [];
  for (let i = 0; i < missingIds.length; i += CHUNK_SIZE) {
    chunks.push(missingIds.slice(i, i + CHUNK_SIZE));
  }

  const snapshots = await Promise.all(
    chunks.map((chunk) =>
      getDocs(query(collection(firestoreDb, 'clientes'), where(documentId(), 'in', chunk)))
    )
  );

  snapshots.forEach((snap) => {
    snap.docs.forEach((docSnap) => {
      result.set(docSnap.id, { id: docSnap.id, ...docSnap.data() } as Client);
    });
  });

  return result;
}

/**
 * Hook React ligero para resolver un subconjunto concreto de `clientes` a partir de sus IDs
 * (ideal para tablas de propinas, ventas de productos o reportes), sin abrir listeners completos.
 */
export function useClientsByIds(rawIds: (string | undefined | null)[]): {
  clients: Client[];
  clientsMap: Map<string, Client>;
  loading: boolean;
} {
  const [clientsMap, setClientsMap] = useState<Map<string, Client>>(() => new Map());
  const [loading, setLoading] = useState<boolean>(false);
  const fetchedIdsRef = useRef<Set<string>>(new Set());

  const normalizedKey = Array.from(
    new Set(rawIds.filter((id): id is string => typeof id === 'string' && id.trim().length > 0))
  )
    .sort()
    .join('|');

  useEffect(() => {
    if (!db || !normalizedKey) return;

    const idsToFetch = normalizedKey
      .split('|')
      .filter((id) => id && !fetchedIdsRef.current.has(id));

    if (idsToFetch.length === 0) return;

    let cancelled = false;
    setLoading(true);

    batchFetchClientsMap(db, idsToFetch)
      .then((fetched) => {
        if (cancelled) return;
        setClientsMap((prev) => {
          const next = new Map(prev);
          fetched.forEach((client, id) => {
            next.set(id, client);
            fetchedIdsRef.current.add(id);
          });
          // Marcar también IDs inexistentes para evitar reintentos infinitos
          idsToFetch.forEach((id) => fetchedIdsRef.current.add(id));
          return next;
        });
      })
      .catch((err) => {
        console.warn('[useClientsByIds] Error resolving client batch:', err);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [normalizedKey]);

  const clients = Array.from(clientsMap.values());
  return { clients, clientsMap, loading };
}

/**
 * Hook de búsqueda de clientes con debounce contra el endpoint staff `/api/admin/clients-search`
 * (sin descargar toda la colección `clientes` en tiempo real al navegador).
 */
export function useClientSearch(
  searchTerm: string,
  options?: {
    enabled?: boolean;
    requireApp?: boolean;
    limit?: number;
    debounceMs?: number;
    selectedClient?: Client | null;
  }
): { clients: Client[]; loading: boolean } {
  const enabled = options?.enabled ?? true;
  const requireApp = Boolean(options?.requireApp);
  const resultLimit = options?.limit ?? 30;
  const debounceMs = options?.debounceMs ?? 220;
  const selectedClient = options?.selectedClient ?? null;

  const [results, setResults] = useState<Client[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!enabled) {
      setResults([]);
      setLoading(false);
      return;
    }

    const trimmed = (searchTerm || '').trim();
    if (!trimmed) {
      setResults(selectedClient ? [selectedClient] : []);
      setLoading(false);
      return;
    }

    let cancelled = false;
    const timer = setTimeout(async () => {
      setLoading(true);
      try {
        const token = await auth?.currentUser?.getIdToken().catch(() => null);
        const params = new URLSearchParams({
          q: trimmed,
          limit: String(resultLimit),
        });
        if (requireApp) params.set('requireApp', '1');

        const resp = await fetch(`/api/admin/clients-search?${params.toString()}`, {
          headers: token ? { Authorization: `Bearer ${token}` } : undefined,
        });
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const payload = await resp.json();
        if (cancelled) return;
        const fetched: Client[] = Array.isArray(payload?.clients) ? payload.clients : [];
        if (selectedClient && !fetched.some((c) => c.id === selectedClient.id)) {
          setResults([selectedClient, ...fetched]);
        } else {
          setResults(fetched);
        }
      } catch (err) {
        if (!cancelled) {
          console.warn('[useClientSearch] Error buscando clientes:', err);
          setResults(selectedClient ? [selectedClient] : []);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }, debounceMs);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [enabled, searchTerm, requireApp, resultLimit, debounceMs, selectedClient?.id]);

  return { clients: results, loading };
}

/**
 * Verifica y resuelve al cliente anfitrión de un código de referido (`ALFA-NOMBRE-XXXX`)
 * usando búsqueda indexada en Firestore (`codigo_referido == ...`) y fallback al directorio cacheado en servidor,
 * eliminando por completo los `getDocs(collection(db, 'clientes'))` desde el navegador.
 */
export async function findReferrerClientByCodeIndexed(
  firestoreDb: Firestore | null | undefined,
  rawCode: string,
  localPool?: Client[]
): Promise<{ hostClient: Client | null; parsed: ParsedReferralCode; error?: string }> {
  if (localPool && localPool.length > 0) {
    const localMatch = findMatchingReferrerClient(localPool, rawCode);
    if (localMatch.hostClient || !localMatch.parsed.isValidFormat) {
      return localMatch;
    }
  }

  const normalized = (rawCode || '').trim().toUpperCase();

  // 1. Consulta indexada directa en Firestore por codigo_referido exacto (1-3 lecturas)
  if (firestoreDb && normalized) {
    try {
      const qSnap = await getDocs(
        query(collection(firestoreDb, 'clientes'), where('codigo_referido', '==', normalized), limit(3))
      );
      if (!qSnap.empty) {
        const candidates = qSnap.docs.map((d) => ({ id: d.id, ...d.data() } as Client));
        const directMatch = findMatchingReferrerClient(candidates, rawCode);
        if (directMatch.hostClient) {
          return directMatch;
        }
      }
    } catch (e) {
      console.warn('[findReferrerClientByCodeIndexed] Indexed query fallback:', e);
    }
  }

  // 2. Fallback server-side usando directorio proyectado en caché de /api/admin/clients-search
  try {
    const token = await auth?.currentUser?.getIdToken().catch(() => null);
    const resp = await fetch(
      `/api/admin/clients-search?referralCode=${encodeURIComponent(normalized)}`,
      { headers: token ? { Authorization: `Bearer ${token}` } : undefined }
    );
    if (resp.ok) {
      const payload = await resp.json();
      if (payload?.parsed) {
        return {
          hostClient: payload.hostClient || null,
          parsed: payload.parsed,
          error: payload.error,
        };
      }
    }
  } catch (e) {
    console.warn('[findReferrerClientByCodeIndexed] API fallback error:', e);
  }

  return findMatchingReferrerClient([], rawCode);
}
