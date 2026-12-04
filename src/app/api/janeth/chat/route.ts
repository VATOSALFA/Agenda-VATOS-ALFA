import { NextRequest, NextResponse } from 'next/server';
import { getAuth, getDb } from '@/lib/firebase-server';
import { checkRateLimit, getRequestIp } from '@/lib/server-auth';
import { processAgentMessage } from '@/lib/actions/ai-agent';

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
};

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: CORS_HEADERS });
}

/**
 * Endpoint autenticado unificado para la App Móvil VATOS ALFA.
 * Enruta la conversación directamente al orquestador oficial del servidor (Janeth Backend)
 * garantizando reglas de Pase Alfa, anticipos, disponibilidad y pagos en una sola fuente de verdad.
 */
export async function POST(req: NextRequest) {
  try {
    const ip = await getRequestIp();
    const rl = checkRateLimit(`janeth_app_chat:${ip}`, 25, 60_000);
    if (!rl.allowed) {
      return NextResponse.json(
        { error: `Demasiados mensajes enviados. Intenta en ${rl.retryAfterSec}s.` },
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
        { error: 'Tu sesión expiró. Inicia sesión nuevamente en la App Móvil.' },
        { status: 401, headers: CORS_HEADERS }
      );
    }

    const body = await req.json().catch(() => ({}));
    const userMessage = String(body?.userMessage || '').trim().slice(0, 1500);
    const clientPhoneInput = String(body?.clientPhone || '').replace(/\D/g, '').slice(-10);
    const clientNameInput = String(body?.clientName || '').trim().slice(0, 80);
    const clientEmailInput = String(body?.clientEmail || decodedToken?.email || '').trim().toLowerCase();
    const requestedClientId = String(body?.clientId || '').trim();

    if (!userMessage && !body?.audioBase64 && !body?.imageBase64) {
      return NextResponse.json(
        { error: 'Mensaje vacío.' },
        { status: 400, headers: CORS_HEADERS }
      );
    }

    const db = getDb();
    let trustedClientData: any = null;
    if (requestedClientId && /^[a-zA-Z0-9_-]{4,64}$/.test(requestedClientId)) {
      const cDoc = await db.collection('clientes').doc(requestedClientId).get();
      if (cDoc.exists) {
        const c = cDoc.data() || {};
        const uidMatches =
          c.uid === decodedToken.uid ||
          c.auth_uid === decodedToken.uid ||
          c.firebase_uid === decodedToken.uid ||
          cDoc.id === decodedToken.uid;
        const emailMatches =
          decodedToken.email &&
          String(c.correo || c.email || '').toLowerCase() === String(decodedToken.email).toLowerCase();
        if (uidMatches || emailMatches || decodedToken.isStaff) {
          trustedClientData = { id: cDoc.id, ...c };
        }
      }
    }

    if (!trustedClientData && decodedToken?.uid) {
      const qUid = await db.collection('clientes').where('uid', '==', decodedToken.uid).limit(1).get();
      if (!qUid.empty) {
        trustedClientData = { id: qUid.docs[0].id, ...qUid.docs[0].data() };
      }
    }

    const cleanPhone =
      String(trustedClientData?.telefono || clientPhoneInput || '')
        .replace(/\D/g, '')
        .slice(-10);
    const conversationId = cleanPhone.length === 10
      ? cleanPhone
      : trustedClientData?.id || `app_${decodedToken.uid}`;

    const audioUrl = body?.audioBase64
      ? `data:${body?.audioMimeType || 'audio/mp4'};base64,${body.audioBase64}`
      : undefined;
    const imageUrl = body?.imageBase64
      ? `data:${body?.imageMimeType || 'image/jpeg'};base64,${body.imageBase64}`
      : undefined;

    const agentResult = await processAgentMessage({
      conversationId,
      clientPhone: cleanPhone || conversationId,
      clientName:
        `${trustedClientData?.nombre || ''} ${trustedClientData?.apellido || ''}`.trim() ||
        clientNameInput ||
        'Cliente Alfa',
      clientEmail: trustedClientData?.correo || trustedClientData?.email || clientEmailInput || undefined,
      userMessage: userMessage || (audioUrl ? 'Nota de voz' : 'Imagen adjunta'),
      imageUrl,
      audioUrl,
      audioMimeType: body?.audioMimeType,
      channel: 'app',
      appIdToken: idToken,
      skipFirestorePersist: true,
    });

    if (!agentResult.success) {
      return NextResponse.json(
        { error: agentResult.error || 'Error procesando respuesta en servidor.' },
        { status: 500, headers: CORS_HEADERS }
      );
    }

    const mappedMode =
      agentResult.status === 'requiere_atencion' || agentResult.status === 'humano_al_mando'
        ? agentResult.status
        : 'bot_activo';

    return NextResponse.json(
      {
        reply: agentResult.botReply || '',
        mode: mappedMode,
        replied: agentResult.replied !== false,
        audioTranscription: agentResult.audioTranscription,
        toolsUsed: agentResult.toolsUsed || [],
      },
      { status: 200, headers: CORS_HEADERS }
    );
  } catch (error: any) {
    console.error('Error in /api/janeth/chat:', error);
    return NextResponse.json(
      { error: error?.message || 'Error interno en Janeth Backend.' },
      { status: 500, headers: CORS_HEADERS }
    );
  }
}
