import { NextRequest, NextResponse } from 'next/server';
import { getAuth, getDb } from '@/lib/firebase-server';
import { checkRateLimit, getRequestIp } from '@/lib/server-auth';
import { dispatchClientPushNotification, type ClientNotificationType } from '@/lib/services/push-notifications';

/**
 * Endpoint interno autenticado para que Estación / Kiosco / Recepción
 * disparen notificaciones push reales hacia un cliente de la App Móvil.
 */
export async function POST(req: NextRequest) {
  try {
    const ip = await getRequestIp();
    const rl = checkRateLimit(`push_send:${ip}`, 40, 60_000);
    if (!rl.allowed) {
      return NextResponse.json({ error: 'Too many requests' }, { status: 429 });
    }

    const authHeader = req.headers.get('authorization') || req.headers.get('Authorization') || '';
    if (!authHeader.toLowerCase().startsWith('bearer ')) {
      return NextResponse.json({ error: 'No autorizado' }, { status: 401 });
    }

    const idToken = authHeader.slice(7).trim();
    const decoded = await getAuth().verifyIdToken(idToken).catch(() => null);
    if (!decoded?.uid) {
      return NextResponse.json({ error: 'Token inválido' }, { status: 401 });
    }

    const db = getDb();
    let isAuthorizedStaff = decoded.isStaff === true || decoded.admin === true;
    if (!isAuthorizedStaff) {
      const userDoc = await db.collection('usuarios').doc(decoded.uid).get().catch(() => null);
      if (userDoc?.exists) {
        const role = String(userDoc.data()?.role || '').toLowerCase();
        if (role && role !== 'cliente' && role !== 'client') {
          isAuthorizedStaff = true;
        }
      }
      if (!isAuthorizedStaff && decoded.email) {
        const byEmail = await db
          .collection('usuarios')
          .where('email', '==', String(decoded.email).toLowerCase())
          .limit(1)
          .get()
          .catch(() => null);
        if (byEmail && !byEmail.empty) {
          isAuthorizedStaff = true;
        }
      }
    }

    if (!isAuthorizedStaff) {
      return NextResponse.json({ error: 'Se requiere sesión de personal autorizado' }, { status: 403 });
    }

    const body = await req.json().catch(() => ({}));
    const title = String(body?.title || 'VATOS ALFA').trim();
    const message = String(body?.body || '').trim();
    if (!message) {
      return NextResponse.json({ error: 'Mensaje requerido' }, { status: 400 });
    }

    const result = await dispatchClientPushNotification({
      db,
      clientId: body?.clientId ? String(body.clientId) : undefined,
      phone: body?.phone ? String(body.phone) : undefined,
      title,
      body: message,
      type: (body?.type as ClientNotificationType) || 'system',
      action: body?.action ? String(body.action) : undefined,
      url: body?.url ? String(body.url) : undefined,
      reservationId: body?.reservationId ? String(body.reservationId) : undefined,
      saleId: body?.saleId ? String(body.saleId) : undefined,
      dedupeKey: body?.dedupeKey ? String(body.dedupeKey) : undefined,
    });

    return NextResponse.json({ success: true, ...result });
  } catch (error: any) {
    console.error('[API Push Send] Error:', error);
    return NextResponse.json({ error: 'Error al enviar notificación' }, { status: 500 });
  }
}
