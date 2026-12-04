import { NextRequest, NextResponse } from 'next/server';
import { getAuth, getDb } from '@/lib/firebase-server';
import { checkRateLimit, getRequestIp } from '@/lib/server-auth';
import { executeWalletReservationPaymentServer } from '@/lib/services/wallet-reservation-payment';

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
};

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: CORS_HEADERS });
}

export async function POST(req: NextRequest) {
  try {
    const ip = await getRequestIp();
    const rl = checkRateLimit(`wallet_pay_res:${ip}`, 15, 60_000);
    if (!rl.allowed) {
      return NextResponse.json(
        { error: `Demasiadas solicitudes. Intenta nuevamente en ${rl.retryAfterSec}s.` },
        { status: 429, headers: CORS_HEADERS }
      );
    }

    const authHeader = req.headers.get('authorization') || req.headers.get('Authorization') || '';
    if (!authHeader.toLowerCase().startsWith('bearer ')) {
      return NextResponse.json(
        { error: 'Sesión no autenticada en la App Móvil.' },
        { status: 401, headers: CORS_HEADERS }
      );
    }
    const idToken = authHeader.slice(7).trim();
    if (!idToken || idToken.length < 20) {
      return NextResponse.json(
        { error: 'Token de sesión inválido.' },
        { status: 401, headers: CORS_HEADERS }
      );
    }

    let decodedToken: any;
    try {
      decodedToken = await getAuth().verifyIdToken(idToken);
    } catch {
      return NextResponse.json(
        { error: 'Tu sesión expiró. Vuelve a abrir la App Móvil e intenta de nuevo.' },
        { status: 401, headers: CORS_HEADERS }
      );
    }

    const body = await req.json().catch(() => ({}));
    const clientId = String(body?.clientId || '').trim();
    const singleResId = String(body?.reservationId || '').trim();
    const rawResIds = Array.isArray(body?.reservationIds)
      ? body.reservationIds.map((r: any) => String(r || '').trim()).filter(Boolean)
      : singleResId
        ? [singleResId]
        : [];
    const uniqueResIds = Array.from(new Set(rawResIds)) as string[];
    const mode: 'deposit' | 'full' | 'partial' =
      body?.mode === 'full' ? 'full' : body?.mode === 'partial' ? 'partial' : 'deposit';
    const allowPartial = Boolean(body?.allowPartial || mode === 'partial');
    const requestedPartialAmount = Math.max(0, Number(body?.partialAmount || 0));

    if (!clientId || !/^[a-zA-Z0-9_-]{4,64}$/.test(clientId)) {
      return NextResponse.json(
        { error: 'Identificador de cliente inválido.' },
        { status: 400, headers: CORS_HEADERS }
      );
    }

    if (
      uniqueResIds.length === 0 ||
      uniqueResIds.length > 10 ||
      uniqueResIds.some((id) => !/^[a-zA-Z0-9_-]{4,64}$/.test(id))
    ) {
      return NextResponse.json(
        { error: 'Identificador de cita inválido.' },
        { status: 400, headers: CORS_HEADERS }
      );
    }

    const resultPayload = await executeWalletReservationPaymentServer({
      db: getDb(),
      clientId,
      reservationIds: uniqueResIds,
      mode,
      allowPartial,
      requestedPartialAmount,
      verifiedToken: decodedToken,
    });

    return NextResponse.json(
      {
        success: true,
        ...resultPayload,
      },
      { headers: CORS_HEADERS }
    );
  } catch (err: any) {
    const msg = String(err?.message || '');
    if (msg === 'WALLET_DISABLED') {
      return NextResponse.json(
        { error: 'El pago de citas con Saldo Pase Alfa no está habilitado actualmente.' },
        { status: 403, headers: CORS_HEADERS }
      );
    }
    if (msg === 'CLIENT_NOT_FOUND') {
      return NextResponse.json({ error: 'Perfil de cliente no encontrado.' }, { status: 404, headers: CORS_HEADERS });
    }
    if (msg === 'APP_NOT_LINKED') {
      return NextResponse.json(
        { error: 'El Saldo Pase Alfa es exclusivo para cuentas vinculadas en la App Móvil.' },
        { status: 403, headers: CORS_HEADERS }
      );
    }
    if (msg === 'IDENTITY_MISMATCH' || msg === 'RESERVATION_OWNER_MISMATCH') {
      return NextResponse.json(
        { error: 'No tienes autorización para operar el saldo de esta cuenta.' },
        { status: 403, headers: CORS_HEADERS }
      );
    }
    if (msg === 'RESERVATION_NOT_FOUND' || msg === 'RESERVATION_CANCELLED') {
      return NextResponse.json(
        { error: 'La cita solicitada ya no está disponible o fue cancelada.' },
        { status: 400, headers: CORS_HEADERS }
      );
    }
    if (msg === 'PRODUCTS_NOT_ALLOWED_FOR_WALLET') {
      return NextResponse.json(
        { error: 'El Saldo Pase Alfa está habilitado únicamente para servicios.' },
        { status: 400, headers: CORS_HEADERS }
      );
    }
    if (msg === 'INVALID_PARTIAL_AMOUNT') {
      return NextResponse.json(
        { error: 'El monto parcial de Saldo Pase Alfa debe ser de al menos $10.00 MXN (o tu saldo disponible).' },
        { status: 400, headers: CORS_HEADERS }
      );
    }
    if (msg.startsWith('INSUFFICIENT_WALLET:')) {
      const [, avail, reqAmt] = msg.split(':');
      return NextResponse.json(
        {
          error: `Tu Saldo Pase Alfa disponible ($${avail} MXN) es menor al monto requerido ($${reqAmt} MXN). Recarga saldo o usa Pago Combinado con Mercado Pago.`,
        },
        { status: 400, headers: CORS_HEADERS }
      );
    }
    console.error('[WalletPayReservation] Error:', err);
    return NextResponse.json(
      { error: 'No fue posible procesar el pago con tu Saldo Pase Alfa. Intenta nuevamente.' },
      { status: 500, headers: CORS_HEADERS }
    );
  }
}
