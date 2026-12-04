import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/firebase-server';
import { checkRateLimit, getRequestIp, verifyStaffAccess } from '@/lib/server-auth';
import { isClientWithApp } from '@/lib/client-app-helper';
import { findMatchingReferrerClient } from '@/lib/benefit-security';

interface CachedClientEntry {
  id: string;
  nombre: string;
  apellido: string;
  telefono: string;
  correo?: string;
  numero_cliente?: string;
  codigo_referido?: string;
  saldo_monedero?: number;
  saldoMonedero?: number;
  saldo_pase_alfa?: number;
  puntos?: number;
  alfaCoins?: number;
  alfa_coins?: number;
  app_movil_descargada?: boolean;
  tiene_app?: boolean;
  dispositivos_app?: any[];
  fcmTokens?: any[];
  expoPushTokens?: any[];
  ultimo_acceso_app?: any;
  fotoUrl?: string;
  avatarUrl?: string;
  _normalizedSearch: string;
  _hasApp: boolean;
}

const CACHE_TTL_MS = 60_000;
let cachedDirectory: { items: CachedClientEntry[]; loadedAt: number } | null = null;
let inFlightPromise: Promise<CachedClientEntry[]> | null = null;

function normalizeSearchText(str: string): string {
  return (str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

async function getCachedClientsDirectory(forceRefresh = false): Promise<CachedClientEntry[]> {
  const now = Date.now();
  if (!forceRefresh && cachedDirectory && now - cachedDirectory.loadedAt < CACHE_TTL_MS) {
    return cachedDirectory.items;
  }

  if (inFlightPromise) {
    return inFlightPromise;
  }

  inFlightPromise = (async () => {
    const db = getDb();
    const snap = await db
      .collection('clientes')
      .select(
        'nombre',
        'apellido',
        'telefono',
        'correo',
        'numero_cliente',
        'codigo_referido',
        'referralCode',
        'saldo_monedero',
        'saldoMonedero',
        'saldo_pase_alfa',
        'puntos',
        'alfaCoins',
        'alfa_coins',
        'app_movil_descargada',
        'tiene_app',
        'dispositivos_app',
        'fcmTokens',
        'expoPushTokens',
        'ultimo_acceso_app',
        'fotoUrl',
        'avatarUrl'
      )
      .get();

    const items: CachedClientEntry[] = snap.docs.map((doc) => {
      const d = doc.data() || {};
      const nombre = String(d.nombre || '').trim();
      const apellido = String(d.apellido || '').trim();
      const telefono = String(d.telefono || '').trim();
      const correo = String(d.correo || '').trim();
      const numeroCliente = String(d.numero_cliente || '').trim();
      const searchBlob = normalizeSearchText(`${nombre} ${apellido} ${telefono} ${correo} ${numeroCliente}`);

      return {
        id: doc.id,
        nombre,
        apellido,
        telefono,
        correo: correo || undefined,
        numero_cliente: numeroCliente || undefined,
        codigo_referido: d.codigo_referido || d.referralCode || undefined,
        saldo_monedero: d.saldo_monedero,
        saldoMonedero: d.saldoMonedero,
        saldo_pase_alfa: d.saldo_pase_alfa,
        puntos: d.puntos,
        alfaCoins: d.alfaCoins,
        alfa_coins: d.alfa_coins,
        app_movil_descargada: d.app_movil_descargada,
        tiene_app: d.tiene_app,
        dispositivos_app: Array.isArray(d.dispositivos_app) ? d.dispositivos_app : undefined,
        fcmTokens: Array.isArray(d.fcmTokens) ? d.fcmTokens : undefined,
        expoPushTokens: Array.isArray(d.expoPushTokens) ? d.expoPushTokens : undefined,
        ultimo_acceso_app: d.ultimo_acceso_app,
        fotoUrl: d.fotoUrl,
        avatarUrl: d.avatarUrl,
        _normalizedSearch: searchBlob,
        _hasApp: isClientWithApp(d as any),
      };
    });

    cachedDirectory = { items, loadedAt: Date.now() };
    return items;
  })();

  try {
    return await inFlightPromise;
  } finally {
    inFlightPromise = null;
  }
}

export async function GET(req: NextRequest) {
  try {
    const ip = await getRequestIp();
    const rl = checkRateLimit(`admin_clients_search:${ip}`, 120, 60_000);
    if (!rl.allowed) {
      return NextResponse.json(
        { error: `Demasiadas búsquedas. Intenta en ${rl.retryAfterSec}s.` },
        { status: 429 }
      );
    }

    const staff = await verifyStaffAccess();
    if (!staff) {
      return NextResponse.json({ error: 'Acceso no autorizado.' }, { status: 401 });
    }

    const { searchParams } = new URL(req.url);
    const referralCode = (searchParams.get('referralCode') || '').trim();
    const q = (searchParams.get('q') || '').trim();
    const requireApp = searchParams.get('requireApp') === '1';
    const limitParam = Math.min(50, Math.max(5, Number(searchParams.get('limit') || 30)));
    const refresh = searchParams.get('refresh') === '1';

    const directory = await getCachedClientsDirectory(refresh);

    if (referralCode) {
      const match = findMatchingReferrerClient(directory, referralCode);
      if (!match.hostClient || match.error) {
        return NextResponse.json({
          ok: false,
          hostClient: null,
          parsed: match.parsed,
          error: match.error || 'Código de invitación no encontrado.',
        });
      }
      const { _normalizedSearch, _hasApp, ...cleanClient } = match.hostClient;
      return NextResponse.json({
        ok: true,
        hostClient: cleanClient,
        parsed: match.parsed,
      });
    }

    const normalizedQ = normalizeSearchText(q);
    const allowEmpty = searchParams.get('allowEmpty') === '1';
    if (!normalizedQ && !allowEmpty) {
      return NextResponse.json({ clients: [] });
    }

    const words = normalizedQ ? normalizedQ.split(/\s+/).filter(Boolean) : [];
    const matched: any[] = [];
    for (let i = 0; i < directory.length; i++) {
      const entry = directory[i];
      if (requireApp && !entry._hasApp) continue;
      if (words.length === 0 || words.every((w) => entry._normalizedSearch.includes(w))) {
        const { _normalizedSearch, _hasApp, ...cleanClient } = entry;
        matched.push(cleanClient);
        if (matched.length >= limitParam) break;
      }
    }

    return NextResponse.json({ clients: matched });
  } catch (err: any) {
    console.error('[admin/clients-search] Error:', err);
    return NextResponse.json(
      { error: 'Error al buscar clientes.' },
      { status: 500 }
    );
  }
}
