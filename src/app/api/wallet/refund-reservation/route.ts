import { NextRequest, NextResponse } from 'next/server';
import { getAuth, getDb } from '@/lib/firebase-server';
import { checkRateLimit, getRequestIp } from '@/lib/server-auth';
import { cancelReservationWithWalletPolicyServer } from '@/lib/services/reservation-cancellation-server';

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
    const rl = checkRateLimit(`wallet_refund_res:${ip}`, 15, 60_000);
    if (!rl.allowed) {
      return NextResponse.json(
        { error: `Demasiadas solicitudes. Intenta nuevamente en ${rl.retryAfterSec}s.` },
        { status: 429, headers: CORS_HEADERS }
      );
    }

    const authHeader = req.headers.get('authorization') || req.headers.get('Authorization') || '';
    if (!authHeader.toLowerCase().startsWith('bearer ')) {
      return NextResponse.json(
        { error: 'Sesión no autenticada.' },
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
        { error: 'Tu sesión expiró.' },
        { status: 401, headers: CORS_HEADERS }
      );
    }

    const body = await req.json().catch(() => ({}));
    const reservationId = String(body?.reservationId || '').trim();
    const folio = String(body?.folio || '').trim();
    const reason = String(body?.reason || 'Cancelada por el cliente desde App Móvil').trim();

    const db = getDb();
    let targetResId = reservationId && !reservationId.startsWith('res_') ? reservationId : '';

    if (!targetResId && folio) {
      const qSnap = await db.collection('reservas').where('folio', '==', folio).limit(1).get();
      if (!qSnap.empty) {
        targetResId = qSnap.docs[0].id;
      }
    }

    if (!targetResId || !/^[a-zA-Z0-9_-]{4,64}$/.test(targetResId)) {
      return NextResponse.json(
        { success: true, refundedAmount: 0, retainedAmount: 0, isLate: false },
        { headers: CORS_HEADERS }
      );
    }

    // Verificar autorización sobre la cita antes de ejecutar la cancelación transaccional
    const resSnap = await db.collection('reservas').doc(targetResId).get();
    if (!resSnap.exists) {
      return NextResponse.json(
        { success: true, refundedAmount: 0, retainedAmount: 0, isLate: false },
        { headers: CORS_HEADERS }
      );
    }

    const rData = resSnap.data() || {};
    const clientId = String(rData.cliente_id || rData.clienteId || '').trim();
    const clientSnap = clientId ? await db.collection('clientes').doc(clientId).get() : null;
    const clientData = clientSnap?.exists ? clientSnap.data() || {} : {};

    const tokenUid = String(decodedToken.uid || '');
    const tokenEmail = String(decodedToken.email || '').toLowerCase().trim();
    const tokenPhone = String(decodedToken.phone_number || '').replace(/\D/g, '').slice(-10);
    const clientEmail = String(clientData.correo || clientData.email || clientData.correo_app || '')
      .toLowerCase()
      .trim();
    const clientPhone = String(clientData.telefono || rData.cliente_telefono || '')
      .replace(/\D/g, '')
      .slice(-10);
    const isAnonSession = decodedToken.firebase?.sign_in_provider === 'anonymous';

    const isOwner =
      !isAnonSession &&
      Boolean(clientId) &&
      (tokenUid === clientId ||
        (Boolean(clientData.authUid) && tokenUid === String(clientData.authUid)) ||
        (Boolean(tokenEmail) && Boolean(clientEmail) && tokenEmail === clientEmail) ||
        (tokenPhone.length === 10 && tokenPhone === clientPhone));

    if (!isOwner) {
      const [usuarioSnap, profSnap] = await Promise.all([
        db.collection('usuarios').doc(tokenUid).get(),
        db.collection('profesionales').doc(tokenUid).get(),
      ]);
      const usuarioActive =
        usuarioSnap.exists &&
        usuarioSnap.data()?.status !== 'inactive' &&
        usuarioSnap.data()?.activo !== false;
      const profActive =
        profSnap.exists &&
        profSnap.data()?.active !== false &&
        profSnap.data()?.deleted !== true;
      if (!usuarioActive && !profActive) {
        return NextResponse.json({ error: 'No autorizado.' }, { status: 403, headers: CORS_HEADERS });
      }
    }

    const outcome = await cancelReservationWithWalletPolicyServer({
      db,
      reservationId: targetResId,
      reason,
      actorId: tokenUid || clientId,
      actorLabel: 'Reembolso Automático a Saldo Pase Alfa (App Móvil)',
    });

    return NextResponse.json(
      {
        success: true,
        refundedAmount: outcome.refundedAmount,
        newBalance: outcome.newBalance,
        retainedAmount: outcome.retainedAmount,
        isLate: outcome.isLate,
      },
      { headers: CORS_HEADERS }
    );
  } catch (err: any) {
    console.error('[WalletRefundReservation] Error:', err);
    return NextResponse.json(
      { error: 'Error al procesar la cancelación de la cita.' },
      { status: 500, headers: CORS_HEADERS }
    );
  }
}
