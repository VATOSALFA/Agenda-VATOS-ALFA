import { NextRequest, NextResponse } from 'next/server';
import { FieldValue } from 'firebase-admin/firestore';
import { getAuth, getDb } from '@/lib/firebase-server';
import { checkRateLimit, getRequestIp } from '@/lib/server-auth';

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
};

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: CORS_HEADERS });
}

/**
 * Registra de manera segura el token push (Expo o FCM) de la App Móvil
 * en el expediente oficial `clientes/{clientId}`.
 */
export async function POST(req: NextRequest) {
  try {
    const ip = await getRequestIp();
    const rl = checkRateLimit(`push_reg:${ip}`, 30, 60_000);
    if (!rl.allowed) {
      return NextResponse.json({ error: 'Too many requests' }, { status: 429, headers: CORS_HEADERS });
    }

    const authHeader = req.headers.get('authorization') || req.headers.get('Authorization') || '';
    if (!authHeader.toLowerCase().startsWith('bearer ')) {
      return NextResponse.json({ error: 'Sesión requerida' }, { status: 401, headers: CORS_HEADERS });
    }

    const idToken = authHeader.slice(7).trim();
    const decoded = await getAuth().verifyIdToken(idToken).catch(() => null);
    if (!decoded?.uid) {
      return NextResponse.json({ error: 'Token expirado o inválido' }, { status: 401, headers: CORS_HEADERS });
    }

    const body = await req.json().catch(() => ({}));
    const clientId = String(body?.clientId || '').trim();
    const expoPushToken = String(body?.expoPushToken || '').trim();
    const fcmToken = String(body?.fcmToken || '').trim();
    const platform = String(body?.platform || '').trim().slice(0, 32);

    if (!clientId || !/^[a-zA-Z0-9_-]{4,64}$/.test(clientId)) {
      return NextResponse.json({ error: 'clientId inválido' }, { status: 400, headers: CORS_HEADERS });
    }
    if (!expoPushToken && !fcmToken) {
      return NextResponse.json({ error: 'Token push requerido' }, { status: 400, headers: CORS_HEADERS });
    }

    const db = getDb();
    const clientRef = db.collection('clientes').doc(clientId);
    const clientSnap = await clientRef.get();
    if (!clientSnap.exists) {
      return NextResponse.json({ error: 'Cliente no encontrado' }, { status: 404, headers: CORS_HEADERS });
    }

    const c = clientSnap.data() || {};
    const uidMatches =
      c.uid === decoded.uid ||
      c.authUid === decoded.uid ||
      c.auth_uid === decoded.uid ||
      c.firebase_uid === decoded.uid ||
      clientId === decoded.uid;
    const emailMatches =
      Boolean(decoded.email) &&
      String(c.correo || c.email || '').toLowerCase() === String(decoded.email).toLowerCase();

    if (!uidMatches && !emailMatches) {
      return NextResponse.json({ error: 'Sin permiso sobre este expediente' }, { status: 403, headers: CORS_HEADERS });
    }

    const updatePayload: Record<string, any> = {
      appInstalada: true,
      notificaciones_activas_app: body?.enabled !== false,
      pushPlatform: platform || c.pushPlatform || 'mobile',
      pushTokenUpdatedAt: FieldValue.serverTimestamp(),
    };

    const rawTone = String(body?.notificationTone || '').trim().slice(0, 64);
    const rawChannelId = String(body?.notificationChannelId || '').trim();
    const rawSoundFile = String(body?.notificationSoundFile || '').trim();
    if (rawTone) updatePayload.notificationTone = rawTone;
    if (/^[a-z0-9_]{3,64}$/.test(rawChannelId)) {
      updatePayload.notificationChannelId = rawChannelId;
    }
    if (/^[a-z0-9_]{3,64}\.wav$/.test(rawSoundFile)) {
      updatePayload.notificationSoundFile = rawSoundFile;
    }

    if (expoPushToken) {
      updatePayload.expoPushToken = expoPushToken;
      updatePayload.expoPushTokens = FieldValue.arrayUnion(expoPushToken);
    }
    if (fcmToken) {
      updatePayload.fcmToken = fcmToken;
      updatePayload.fcmTokens = FieldValue.arrayUnion(fcmToken);
    }

    await clientRef.update(updatePayload);
    return NextResponse.json({ success: true }, { headers: CORS_HEADERS });
  } catch (error: any) {
    console.error('[API Push Register] Error:', error);
    return NextResponse.json({ error: 'Error registrando token' }, { status: 500, headers: CORS_HEADERS });
  }
}
