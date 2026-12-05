import type { Firestore } from 'firebase-admin/firestore';
import { FieldValue } from 'firebase-admin/firestore';
import { getMessaging } from '@/lib/firebase-server';
import { normalizePhoneForLookup } from '@/lib/phone-utils';

export type ClientNotificationType =
  | 'appointment'
  | 'reminder'
  | 'loyalty'
  | 'wallet'
  | 'message'
  | 'turn_ready'
  | 'system';

export interface DispatchPushParams {
  db: Firestore;
  clientId?: string | null;
  phone?: string | null;
  title: string;
  body: string;
  type?: ClientNotificationType;
  action?: string;
  url?: string;
  reservationId?: string;
  saleId?: string;
  data?: Record<string, string>;
  dedupeKey?: string;
}

const EXPO_PUSH_ENDPOINT = 'https://exp.host/--/api/v2/push/send';

async function resolveClientDoc(
  db: Firestore,
  clientId?: string | null,
  phone?: string | null
): Promise<{ id: string; data: Record<string, any> } | null> {
  if (clientId && clientId !== 'unknown' && clientId !== 'guest' && clientId !== 'guest_explorer') {
    const snap = await db.collection('clientes').doc(String(clientId)).get();
    if (snap.exists) {
      return { id: snap.id, data: snap.data() || {} };
    }
  }

  if (phone) {
    const lookup = normalizePhoneForLookup(String(phone));
    for (const variant of lookup.variants.slice(0, 6)) {
      const q = await db.collection('clientes').where('telefono', '==', variant).limit(1).get();
      if (!q.empty) {
        return { id: q.docs[0].id, data: q.docs[0].data() || {} };
      }
    }
  }

  return null;
}

function extractTokens(clientData: Record<string, any>) {
  const rawList: string[] = [];
  if (typeof clientData.expoPushToken === 'string') rawList.push(clientData.expoPushToken);
  if (Array.isArray(clientData.expoPushTokens)) rawList.push(...clientData.expoPushTokens);
  if (typeof clientData.fcmToken === 'string') rawList.push(clientData.fcmToken);
  if (Array.isArray(clientData.fcmTokens)) rawList.push(...clientData.fcmTokens);

  const unique = Array.from(
    new Set(
      rawList
        .map((t) => String(t || '').trim())
        .filter((t) => t.length >= 16)
    )
  );

  const expoTokens = unique.filter((t) => t.startsWith('ExponentPushToken[') || t.startsWith('ExpoPushToken['));
  const fcmTokens = unique.filter((t) => !t.startsWith('ExponentPushToken[') && !t.startsWith('ExpoPushToken['));
  return { expoTokens, fcmTokens };
}

/**
 * Envía una notificación push real (Expo Push API + FCM) y persiste una copia
 * en el buzón interno del cliente (`clientes/{id}/notificaciones`) para visibilidad
 * inmediata en la App Móvil aunque el dispositivo esté sin token nativo.
 */
export async function dispatchClientPushNotification(params: DispatchPushParams): Promise<{
  delivered: boolean;
  expoSent: number;
  fcmSent: number;
  inboxWritten: boolean;
}> {
  const {
    db,
    clientId,
    phone,
    title,
    body,
    type = 'system',
    action,
    url,
    reservationId,
    saleId,
    data = {},
    dedupeKey,
  } = params;

  try {
    const client = await resolveClientDoc(db, clientId, phone);
    if (!client) {
      return { delivered: false, expoSent: 0, fcmSent: 0, inboxWritten: false };
    }

    if (client.data.notificaciones_activas_app === false) {
      return { delivered: false, expoSent: 0, fcmSent: 0, inboxWritten: false };
    }

    // 1) Persistir en bandeja in-app Firestore para sincronización inmediata
    let inboxWritten = false;
    try {
      const notifCol = db.collection('clientes').doc(client.id).collection('notificaciones');
      const docRef = dedupeKey ? notifCol.doc(dedupeKey.replace(/[^a-zA-Z0-9_-]/g, '_')) : notifCol.doc();
      await docRef.set(
        {
          id: docRef.id,
          title: title.slice(0, 120),
          message: body.slice(0, 400),
          type,
          action: action || null,
          url: url || null,
          reservationId: reservationId || null,
          saleId: saleId || null,
          read: false,
          created_at: FieldValue.serverTimestamp(),
        },
        { merge: true }
      );
      inboxWritten = true;
    } catch (inboxErr) {
      console.warn('[Push] Failed writing client inbox notification:', inboxErr);
    }

    const { expoTokens, fcmTokens } = extractTokens(client.data);
    if (expoTokens.length === 0 && fcmTokens.length === 0) {
      return { delivered: inboxWritten, expoSent: 0, fcmSent: 0, inboxWritten };
    }

    const payloadData: Record<string, string> = {
      type,
      ...(action ? { action } : {}),
      ...(url ? { url } : {}),
      ...(reservationId ? { reservationId } : {}),
      ...(saleId ? { saleId } : {}),
      ...data,
    };

    let expoSent = 0;
    const staleExpoTokens: string[] = [];

    const preferredChannelId =
      typeof client.data.notificationChannelId === 'string' &&
      /^[a-z0-9_]{3,64}$/.test(client.data.notificationChannelId)
        ? client.data.notificationChannelId
        : type === 'turn_ready'
        ? 'vatos_turnos'
        : 'vatos_alfa_tech_v1';

    const preferredSoundFile =
      typeof client.data.notificationSoundFile === 'string' &&
      /^[a-z0-9_]{3,64}\.wav$/.test(client.data.notificationSoundFile)
        ? client.data.notificationSoundFile
        : 'default';

    if (expoTokens.length > 0) {
      try {
        const messages = expoTokens.map((to) => ({
          to,
          sound: preferredSoundFile,
          title: title.slice(0, 120),
          body: body.slice(0, 320),
          data: payloadData,
          channelId: preferredChannelId,
          priority: 'high',
        }));

        const resp = await fetch(EXPO_PUSH_ENDPOINT, {
          method: 'POST',
          headers: {
            Accept: 'application/json',
            'Accept-encoding': 'gzip, deflate',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(messages),
        });

        if (resp.ok) {
          const json = await resp.json().catch(() => ({}));
          const tickets: any[] = Array.isArray(json?.data) ? json.data : [];
          tickets.forEach((ticket, idx) => {
            if (ticket?.status === 'ok') {
              expoSent += 1;
            } else if (ticket?.details?.error === 'DeviceNotRegistered') {
              staleExpoTokens.push(expoTokens[idx]);
            }
          });
        }
      } catch (expoErr) {
        console.warn('[Push] Expo Push API error:', expoErr);
      }
    }

    let fcmSent = 0;
    const staleFcmTokens: string[] = [];

    if (fcmTokens.length > 0) {
      try {
        const messaging = getMessaging();
        const res = await messaging.sendEachForMulticast({
          tokens: fcmTokens,
          notification: {
            title: title.slice(0, 120),
            body: body.slice(0, 320),
          },
          data: payloadData,
          android: {
            priority: 'high',
            notification: {
              channelId: preferredChannelId,
              sound: preferredSoundFile === 'default' ? 'default' : preferredSoundFile.replace(/\.wav$/, ''),
            },
          },
          apns: {
            payload: {
              aps: {
                sound: preferredSoundFile,
              },
            },
          },
        });

        res.responses.forEach((r, idx) => {
          if (r.success) {
            fcmSent += 1;
          } else if (
            r.error?.code === 'messaging/registration-token-not-registered' ||
            r.error?.code === 'messaging/invalid-registration-token'
          ) {
            staleFcmTokens.push(fcmTokens[idx]);
          }
        });
      } catch (fcmErr) {
        console.warn('[Push] FCM send error:', fcmErr);
      }
    }

    if (staleExpoTokens.length > 0 || staleFcmTokens.length > 0) {
      const cleanupPayload: Record<string, any> = {};
      if (staleExpoTokens.length > 0) {
        cleanupPayload.expoPushTokens = FieldValue.arrayRemove(...staleExpoTokens);
        if (staleExpoTokens.includes(client.data.expoPushToken)) {
          cleanupPayload.expoPushToken = FieldValue.delete();
        }
      }
      if (staleFcmTokens.length > 0) {
        cleanupPayload.fcmTokens = FieldValue.arrayRemove(...staleFcmTokens);
        if (staleFcmTokens.includes(client.data.fcmToken)) {
          cleanupPayload.fcmToken = FieldValue.delete();
        }
      }
      await db.collection('clientes').doc(client.id).update(cleanupPayload).catch(() => {});
    }

    return {
      delivered: expoSent > 0 || fcmSent > 0 || inboxWritten,
      expoSent,
      fcmSent,
      inboxWritten,
    };
  } catch (err) {
    console.warn('[Push] Non-fatal dispatch error:', err);
    return { delivered: false, expoSent: 0, fcmSent: 0, inboxWritten: false };
  }
}
