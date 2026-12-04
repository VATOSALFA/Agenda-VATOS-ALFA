'use server';

import { getDb } from '@/lib/firebase-server';
import { getClientDetailsForChatInternal } from '@/lib/ai/client-chat-details';
import { hasPendingDeposit } from '@/lib/ai/agent-utils';
import { cancelReservationWithWalletPolicyServer } from '@/lib/services/reservation-cancellation-server';
import { resolveActiveBranchLocation } from '@/lib/branch-location-helper';
import { checkRateLimit, getRequestIp, verifyStaffAccess } from '@/lib/server-auth';
import { dispatchClientPushNotification } from '@/lib/services/push-notifications';

export async function sendStaffMessage({
  conversationId,
  messageText,
  imageUrl,
  audioUrl,
  audioDuration,
  fileUrl,
  fileName,
  fileSize,
  fileMimeType,
  staffName,
  pauseBot = false,
}: {
  conversationId: string;
  messageText: string;
  imageUrl?: string;
  audioUrl?: string;
  audioDuration?: number;
  fileUrl?: string;
  fileName?: string;
  fileSize?: number;
  fileMimeType?: string;
  staffName?: string;
  pauseBot?: boolean;
}) {
  try {
    await verifyStaffAccess();
    const db = getDb();
    const convRef = db.collection('conversaciones').doc(conversationId);
    const convDoc = await convRef.get();
    const convData = convDoc.exists ? convDoc.data() : null;
    const now = new Date();

    const msgRef = convRef.collection('mensajes').doc();
    const tipo = audioUrl ? 'audio' : imageUrl ? 'imagen' : fileUrl ? 'archivo' : 'texto';
    await msgRef.set({
      id: msgRef.id,
      conversation_id: conversationId,
      de: 'recepcion',
      texto: messageText,
      timestamp: now,
      tipo,
      mediaUrl: audioUrl || imageUrl || fileUrl || null,
      estado: 'enviado',
      metadata: {
        staffName: staffName || 'Recepción',
        ...(audioDuration ? { duration: audioDuration } : {}),
        ...(fileName ? { fileName } : {}),
        ...(fileSize ? { fileSize } : {}),
        ...(fileMimeType ? { fileMimeType } : {}),
      },
    });

    const updatePayload: Record<string, any> = {
      ultimo_mensaje: messageText,
      fecha_ultimo_mensaje: now,
      ultima_respuesta_recepcion: now,
      esperando_respuesta_recepcion_desde: null,
      inicio_espera_recepcion: null,
      mensajes_no_leidos: 0,
      updated_at: now,
    };

    // Solo si explícitamente se pide pausar el bot o si estaba en "requiere_atencion",
    // se cambia a "humano_al_mando". Si estaba en "bot_activo" y no se pidió pausar, SE MANTIENE "bot_activo".
    if (pauseBot) {
      updatePayload.modo_atencion = 'humano_al_mando';
    } else if (convData?.modo_atencion === 'requiere_atencion') {
      updatePayload.modo_atencion = 'humano_al_mando';
    }

    await convRef.set(updatePayload, { merge: true });

    const previewText = messageText.trim()
      ? messageText.trim().slice(0, 180)
      : audioUrl
        ? 'Te enviamos una nota de voz.'
        : imageUrl
          ? 'Te enviamos una imagen.'
          : 'Tienes un nuevo mensaje de recepción.';

    await dispatchClientPushNotification({
      db,
      clientId: convData?.cliente_id || null,
      phone: convData?.cliente_telefono || (/^\d{10}$/.test(conversationId) ? conversationId : null),
      title: `${staffName || 'Recepción VATOS ALFA'} te escribió`,
      body: previewText,
      type: 'message',
      action: 'open_chat',
      url: 'vatosalfa://chat',
      dedupeKey: `chat_msg_${msgRef.id}`,
    });

    return { success: true };
  } catch (error: any) {
    console.error('Error sending staff message:', error);
    return { success: false, error: error.message };
  }
}

export async function toggleConversationMode({
  conversationId,
  mode,
}: {
  conversationId: string;
  mode: 'bot_activo' | 'humano_al_mando' | 'requiere_atencion';
}) {
  try {
    await verifyStaffAccess();
    const db = getDb();
    const convRef = db.collection('conversaciones').doc(conversationId);
    const convSnap = await convRef.get();
    const convData = convSnap.exists ? convSnap.data() : {};
    const rawClientName = convData?.cliente_nombre || '';
    const firstName =
      rawClientName && rawClientName !== 'Cliente'
        ? String(rawClientName).trim().split(/\s+/)[0]
        : '';
    const now = new Date();

    const msgRef = convRef.collection('mensajes').doc();
    const isReturningToBot = mode === 'bot_activo';

    const notificationText =
      mode === 'humano_al_mando'
        ? '👤 La recepción tomó el control de la conversación (Janeth en espera).'
        : isReturningToBot
        ? `¡Hola de nuevo${firstName ? `, ${firstName}` : ''}! 💈 Mis compañeros de recepción me devolvieron el mando de la conversación para seguir atendiéndote sin esperas. ✨\n\nCuéntame, ¿continuamos por aquí para ayudarte con lo que necesitas o prefieres que vuelva a notificar para que te atienda nuevamente una persona?`
        : '⚠️ Marcado como: Requiere atención de recepción.';

    await convRef.set(
      {
        modo_atencion: mode,
        ...(mode === 'humano_al_mando'
          ? {
              ultima_respuesta_recepcion: now,
              esperando_respuesta_recepcion_desde: null,
              inicio_espera_recepcion: null,
            }
          : {}),
        ...(mode === 'requiere_atencion'
          ? {
              requiere_atencion_humana: true,
              inicio_espera_recepcion: now,
              esperando_respuesta_recepcion_desde: now,
            }
          : {}),
        ...(isReturningToBot
          ? {
              requiere_atencion_humana: false,
              motivo_atencion_humana: null,
              inicio_espera_recepcion: null,
              esperando_respuesta_recepcion_desde: null,
              ultimo_mensaje: notificationText,
              fecha_ultimo_mensaje: now,
            }
          : {}),
        updated_at: now,
      },
      { merge: true }
    );

    await msgRef.set({
      id: msgRef.id,
      conversation_id: conversationId,
      de: isReturningToBot ? 'bot' : 'recepcion',
      texto: notificationText,
      timestamp: now,
      tipo: isReturningToBot ? 'texto' : 'sistema',
      ...(isReturningToBot
        ? {
            metadata: {
              botName: 'Janeth',
              is_manual_reactivation: true,
            },
          }
        : {}),
    });

    return { success: true, mode };
  } catch (error: any) {
    console.error('Error toggling conversation mode:', error);
    return { success: false, error: error.message };
  }
}

export async function markConversationAsRead({ conversationId }: { conversationId: string }) {
  try {
    await verifyStaffAccess();
    const db = getDb();
    await db.collection('conversaciones').doc(conversationId).set(
      {
        mensajes_no_leidos: 0,
        updated_at: new Date(),
      },
      { merge: true }
    );
    return { success: true };
  } catch (error: any) {
    console.error('Error marking conversation as read:', error);
    return { success: false, error: error.message };
  }
}

export async function getClientDetailsForChat({
  phone,
  clientId,
  email,
}: {
  phone?: string;
  clientId?: string;
  email?: string;
}) {
  try {
    await verifyStaffAccess();
    return await getClientDetailsForChatInternal({ phone, clientId, email });
  } catch (error: any) {
    console.error('Error getting client details:', error);
    return { success: false, error: error.message };
  }
}

export async function updateConversationTags({
  conversationId,
  tags,
}: {
  conversationId: string;
  tags: string[];
}) {
  try {
    await verifyStaffAccess();
    const db = getDb();
    await db.collection('conversaciones').doc(conversationId).set(
      {
        etiquetas: tags,
        updated_at: new Date(),
      },
      { merge: true }
    );
    return { success: true };
  } catch (error: any) {
    console.error('Error updating conversation tags:', error);
    return { success: false, error: error.message };
  }
}

export async function sendInternalStaffNote({
  conversationId,
  noteText,
  staffName,
}: {
  conversationId: string;
  noteText: string;
  staffName?: string;
}) {
  try {
    await verifyStaffAccess();
    const db = getDb();
    const convRef = db.collection('conversaciones').doc(conversationId);
    const now = new Date();

    const msgRef = convRef.collection('mensajes').doc();
    await msgRef.set({
      id: msgRef.id,
      conversation_id: conversationId,
      de: 'recepcion',
      texto: noteText,
      timestamp: now,
      tipo: 'nota_interna',
      estado: 'enviado',
      metadata: {
        staffName: staffName || 'Recepción',
        es_nota_interna: true,
      },
    });

    await convRef.set(
      {
        notas_internas: noteText,
        updated_at: now,
      },
      { merge: true }
    );

    return { success: true };
  } catch (error: any) {
    console.error('Error sending staff internal note:', error);
    return { success: false, error: error.message };
  }
}

export async function confirmReservationByStaff({ reservationId, staffName }: { reservationId: string; staffName?: string }) {
  try {
    await verifyStaffAccess();
    const db = getDb();
    const now = new Date();
    await db.collection('reservas').doc(reservationId).update({
      estado: 'confirmada',
      confirmada_por_cliente: true,
      confirmada_en: now,
      confirmada_por: staffName || 'Recepción',
      etiqueta_recordatorio: 'confirmada',
      whatsappConfirmationSent: true,
      updated_at: now,
    });
    return { success: true };
  } catch (error: any) {
    console.error('Error confirming reservation by staff:', error);
    return { success: false, error: error.message };
  }
}

export async function exportClientsToVCard() {
  try {
    await verifyStaffAccess();
    const db = getDb();
    const snap = await db.collection('clientes').get();

    let vcfString = '';
    let count = 0;

    snap.docs.forEach((doc) => {
      const c = doc.data();
      const nombre = (c.nombre || '').trim();
      const apellido = (c.apellido || '').trim();
      const fullName = (nombre + ' ' + apellido).trim() || 'Cliente VATOS ALFA';
      const telefono = (c.telefono || '').replace(/[^0-9+]/g, '');
      const email = (c.correo || c.email || '').trim();

      if (!telefono && !nombre) return;

      count++;
      vcfString += 'BEGIN:VCARD\r\n';
      vcfString += 'VERSION:3.0\r\n';
      vcfString += 'FN:' + fullName + '\r\n';
      vcfString += 'N:' + apellido + ';' + nombre + ';;;\r\n';
      if (telefono) {
        vcfString += 'TEL;TYPE=CELL:' + telefono + '\r\n';
      }
      if (email) {
        vcfString += 'EMAIL:' + email + '\r\n';
      }
      if (c.notas || c.nota) {
        vcfString += 'NOTE:' + ((c.notas || c.nota).replace(/\r?\n/g, ' ')) + '\r\n';
      }
      vcfString += 'ORG:VATOS ALFA Barber Shop\r\n';
      vcfString += 'END:VCARD\r\n';
    });

    return {
      success: true,
      count,
      vcfContent: vcfString,
    };
  } catch (error: any) {
    console.error('Error exporting clients to vCard:', error);
    return { success: false, error: error.message };
  }
}

export async function deleteConversation(conversationId: string) {
  try {
    await verifyStaffAccess();
    const db = getDb();
    const convRef = db.collection('conversaciones').doc(conversationId);

    // Delete all messages in the subcollection
    const messagesSnap = await convRef.collection('mensajes').get();
    const batch = db.batch();
    messagesSnap.docs.forEach((d) => {
      batch.delete(d.ref);
    });
    batch.delete(convRef);
    await batch.commit();

    return { success: true };
  } catch (error: any) {
    console.error('Error deleting conversation:', error);
    return { success: false, error: error.message };
  }
}

export async function handleClientAppointmentAction({
  conversationId,
  messageId,
  reservationId,
  action,
  clientName,
}: {
  conversationId: string;
  messageId: string;
  reservationId: string;
  action: 'confirm' | 'reschedule' | 'cancel';
  clientName?: string;
}) {
  try {
    let isStaffCaller = false;
    try {
      await verifyStaffAccess();
      isStaffCaller = true;
    } catch {}

    const db = getDb();
    const now = new Date();
    const convRef = db.collection('conversaciones').doc(conversationId);
    const msgRef = convRef.collection('mensajes').doc(messageId);
    const resRef = db.collection('reservas').doc(reservationId);

    if (!isStaffCaller) {
      if (!/^web_[a-z0-9_-]{6,80}$/i.test(String(conversationId || ''))) {
        return { success: false, error: 'Sesión de conversación inválida.' };
      }
      const ip = await getRequestIp();
      const rl = checkRateLimit(`client_appt_action:${ip}`, 10, 60_000);
      if (!rl.allowed) {
        return { success: false, error: `Demasiadas solicitudes. Intenta en ${rl.retryAfterSec}s.` };
      }
      const msgSnap = await msgRef.get();
      if (!msgSnap.exists || msgSnap.data()?.metadata?.reservation_id !== reservationId) {
        return { success: false, error: 'Acción no autorizada para esta conversación.' };
      }
    }

    const resDoc = await resRef.get();
    const resData = resDoc.exists ? resDoc.data() : null;

    if (action === 'confirm') {
      if (resData && hasPendingDeposit(resData)) {
        const replyMsgRef = convRef.collection('mensajes').doc();
        const paymentLink = resData.mercado_pago_link || resData.link_pago_anticipo || resData.link_pago || '';
        const pendingMsg = paymentLink
          ? `¡Hola${clientName ? ` ${clientName}` : ''}! Tu cita aún tiene un anticipo pendiente de pago. Para poder confirmar tu asistencia, por favor liquídalo en este enlace seguro:\n${paymentLink}`
          : `¡Hola${clientName ? ` ${clientName}` : ''}! Tu cita aún tiene un anticipo pendiente de pago o validación. Confirmar asistencia no liquida el anticipo; nuestro equipo puede apoyarte para validar tu comprobante.`;
        await replyMsgRef.set({
          id: replyMsgRef.id,
          conversation_id: conversationId,
          de: 'bot',
          texto: pendingMsg,
          timestamp: now,
          tipo: 'texto',
          estado: 'enviado',
        });
        await convRef.update({
          ultimo_mensaje: pendingMsg,
          fecha_ultimo_mensaje: now,
          updated_at: now,
        });
        return {
          success: false,
          error: 'La cita requiere cubrir o validar el anticipo antes de confirmarse.',
        };
      }

      // 1. Update reservation status to Confirmado (yellow tag in agenda)
      await resRef.update({
        estado: 'Confirmado',
        confirmada_por_cliente: true,
        confirmada_en: now,
        whatsappConfirmationSent: true,
        updated_at: now,
      });

      // 2. Mark action in message metadata
      await msgRef.update({
        'metadata.selected_action': 'confirm',
        'metadata.answered_at': now,
      });

      // 3. Post reply from Janet (using custom confirmation template from settings if configured)
      const replyMsgRef = convRef.collection('mensajes').doc();
      const horaStr = resData?.hora_inicio || '';
      let replyText = `¡Excelente${clientName ? ` ${clientName}` : ''}! 🎉 Tu cita ha quedado confirmada para el día de hoy${horaStr ? ` a las ${horaStr}` : ''}. Te esperamos con gusto en Vatos Alfa. 💈✂️`;

      try {
        const sofiaSnap = await db.collection('settings').doc('sofia').get();
        if (sofiaSnap.exists && sofiaSnap.data()?.chatConfirmationTemplate) {
          const tpl = sofiaSnap.data()?.chatConfirmationTemplate;
          let resolvedPublicProfName = '';
          const pIdConf = resData?.barbero_id || resData?.items?.[0]?.barbero_id;
          if (pIdConf) {
            try {
              const pDocConf = await db.collection('profesionales').doc(String(pIdConf)).get();
              if (pDocConf.exists) {
                const pd = pDocConf.data() || {};
                resolvedPublicProfName = pd.publicName || pd.name || '';
              }
            } catch (_) {}
          }
          const profName =
            resolvedPublicProfName ||
            resData?.customer?.professionalName ||
            resData?.items?.[0]?.barbero_name ||
            resData?.barbero_nombre ||
            'tu barbero';
          const servicesText =
            resData?.items && resData.items.length > 0
              ? resData.items.map((i: any) => i.nombre || i.servicio).join(', ')
              : resData?.servicio || 'Servicio de Barbería';
          const branchLoc = await resolveActiveBranchLocation(db, resData?.local_id);
          const locationStr = `${branchLoc.address} (${branchLoc.name})`;

          replyText = tpl
            .replace(/{nombre}/g, clientName || resData?.cliente_nombre || resData?.customer?.nombre || 'Cliente')
            .replace(/{fecha}/g, resData?.fecha || '')
            .replace(/{hora}/g, resData?.hora_inicio || '')
            .replace(/{profesional}/g, profName)
            .replace(/{servicios}/g, servicesText)
            .replace(/{ubicacion}/g, locationStr);
        }
      } catch (err) {
        console.warn('Could not read chatConfirmationTemplate from settings, using default:', err);
      }

      await replyMsgRef.set({
        id: replyMsgRef.id,
        conversation_id: conversationId,
        de: 'bot',
        texto: replyText,
        timestamp: now,
        tipo: 'texto',
        estado: 'enviado',
      });

      await convRef.update({
        ultimo_mensaje: replyText,
        fecha_ultimo_mensaje: now,
        updated_at: now,
      });

      return {
        success: true,
        action: 'confirm',
        message: 'Cita confirmada correctamente con etiqueta amarilla.',
      };
    } else if (action === 'reschedule') {
      // 1. Mark action in message metadata
      await msgRef.update({
        'metadata.selected_action': 'reschedule',
        'metadata.answered_at': now,
      });

      // 2. Post reply from Janet to initiate rescheduling
      const replyMsgRef = convRef.collection('mensajes').doc();
      const replyText = `¡Hola${clientName ? ` ${clientName}` : ''}! Con gusto te ayudo a reagendar tu cita. 📅✂️\n\n¿Para qué día y en qué horario te gustaría moverla? Indícamelo aquí mismo para consultar la disponibilidad de los barberos.`;

      await replyMsgRef.set({
        id: replyMsgRef.id,
        conversation_id: conversationId,
        de: 'bot',
        texto: replyText,
        timestamp: now,
        tipo: 'texto',
        estado: 'enviado',
      });

      await convRef.update({
        ultimo_mensaje: replyText,
        fecha_ultimo_mensaje: now,
        modo_atencion: 'bot_activo',
        updated_at: now,
      });

      return {
        success: true,
        action: 'reschedule',
        message: 'Reagendamiento iniciado.',
      };
    } else if (action === 'cancel') {
      // 1. Cancel reservation applying Saldo Pase Alfa policy (>= 2h refund, < 2h retain)
      const outcome = await cancelReservationWithWalletPolicyServer({
        db,
        reservationId,
        reason: 'Cancelada por cliente desde botones interactivos del chat',
        actorLabel: 'Cliente (Botón Interactivo)',
      });

      // 2. Mark action in message metadata
      await msgRef.update({
        'metadata.selected_action': 'cancel',
        'metadata.answered_at': now,
      });

      // 3. Post reply from Janet with exact wallet refund/retention outcome
      const replyMsgRef = convRef.collection('mensajes').doc();
      const replyText = outcome.refundedAmount > 0
        ? `Tu cita ha sido cancelada a tiempo y abonamos el 100% de tu anticipo (+$${outcome.refundedAmount.toFixed(2)} MXN) a tu Saldo Pase Alfa (nuevo saldo disponible: $${outcome.newBalance.toFixed(2)} MXN, sin fecha de vencimiento). 💈\n\nCuando gustes agendar de nuevo, aquí estaré lista para ayudarte.`
        : outcome.retainedAmount > 0
          ? `Tu cita ha sido cancelada y el turno quedó liberado. Por haberse cancelado con menos de ${outcome.minHoursRequired} horas de anticipación, el anticipo de $${outcome.retainedAmount.toFixed(2)} MXN fue retenido conforme a las políticas vigentes. 💈`
          : `Tu cita ha sido cancelada conforme a lo solicitado y el turno ha quedado liberado. 💈\n\nSi deseas agendar en otra ocasión, aquí estaré lista para ayudarte. ¡Hasta pronto!`;

      await replyMsgRef.set({
        id: replyMsgRef.id,
        conversation_id: conversationId,
        de: 'bot',
        texto: replyText,
        timestamp: now,
        tipo: 'texto',
        estado: 'enviado',
      });

      await convRef.update({
        ultimo_mensaje: replyText,
        fecha_ultimo_mensaje: now,
        updated_at: now,
      });

      return {
        success: true,
        action: 'cancel',
        message: 'Cita cancelada y turno liberado.',
      };
    }

    return { success: false, error: 'Acción no válida' };
  } catch (error: any) {
    console.error('Error handling appointment action from chat:', error);
    return { success: false, error: error.message };
  }
}

export async function sendAppointmentChatReminder({
  reservationId,
}: {
  reservationId: string;
}) {
  try {
    await verifyStaffAccess();
    const db = getDb();
    const now = new Date();
    const resRef = db.collection('reservas').doc(reservationId);
    const resSnap = await resRef.get();
    if (!resSnap.exists) return { success: false, error: 'Reserva no encontrada' };

    const res = resSnap.data()!;
    if (res.chatReminderSent) {
      return { success: true, message: 'El recordatorio ya fue enviado previamente.' };
    }

    const clientPhone = res.customer?.telefono || res.cliente_telefono || '';
    const cleanPhone = clientPhone.replace(/\D/g, '').slice(-10);

    // VERIFICACIÓN ESTRICTA: Solo enviar recordatorio por chat si el cliente tiene la app móvil instalada
    let hasApp = false;
    let clientDocData: any = null;

    if (res.cliente_id && res.cliente_id !== 'guest') {
      const clientDoc = await db.collection('clientes').doc(res.cliente_id).get();
      if (clientDoc.exists) {
        clientDocData = clientDoc.data();
      }
    }

    if (!clientDocData && cleanPhone && cleanPhone.length === 10) {
      const clientQuery = await db.collection('clientes').where('telefono', '==', cleanPhone).limit(1).get();
      if (!clientQuery.empty) {
        clientDocData = clientQuery.docs[0].data();
      }
    }

    if (clientDocData) {
      hasApp =
        clientDocData.appInstalada === true ||
        clientDocData.appVinculada === true ||
        Boolean(clientDocData.ultimoAccesoApp) ||
        Boolean(clientDocData.authUid && String(clientDocData.authUid).trim().length > 0) ||
        Boolean(clientDocData.expoPushToken) ||
        Boolean(clientDocData.fcmToken) ||
        String(clientDocData.origen || '').toLowerCase().includes('app_movil') ||
        String(clientDocData.origen || '').toLowerCase().includes('app_store_reviewer');
    }

    if (res.canal_reserva === 'app_movil' || res.origen === 'app_movil') {
      hasApp = true;
    }

    // Si el cliente NO tiene la app instalada en su dispositivo, NO enviar recordatorio por chat
    // para evitar conversaciones fantasma que el cliente no puede ver.
    if (!hasApp) {
      await resRef.update({
        chatReminderSent: true,
        chatReminderSkippedNoApp: true,
        chatReminderDate: now,
      });
      return {
        success: true,
        skipped: true,
        message: 'El cliente no tiene la app instalada; se omitió el recordatorio por chat.',
      };
    }

    // Load Janet settings from settings/sofia
    let sofiaConfig: any = null;
    const sofiaSnap = await db.collection('settings').doc('sofia').get();
    if (sofiaSnap.exists) {
      sofiaConfig = sofiaSnap.data();
    }

    const tpl =
      sofiaConfig?.chatReminderTemplate ||
      '¡Hola *{nombre}*, te recordamos tu cita en Vatos Alfa! 💈\n\n📅 *Fecha:* {fecha}\n⏰ *Hora:* {hora}\n👤 *Profesional:* {profesional}\n✂️ *Servicio(s):* {servicios}\n📍 *Ubicación:* {ubicacion}\n\nPor favor confirma tu asistencia presionando una opción abajo:';

    const btnConfirmText = sofiaConfig?.chatButtonConfirmText || 'Confirmar Asistencia';
    const btnRescheduleText = sofiaConfig?.chatButtonRescheduleText || 'Reagendar';
    const btnCancelText = sofiaConfig?.chatButtonCancelText || 'Cancelar';

    // Format text
    const clientName = res.customer?.nombre || res.cliente_nombre || 'Cliente';
    let resolvedReminderProfName = '';
    const pIdRem = res.barbero_id || res.items?.[0]?.barbero_id;
    if (pIdRem) {
      try {
        const pDocRem = await db.collection('profesionales').doc(String(pIdRem)).get();
        if (pDocRem.exists) {
          const pd = pDocRem.data() || {};
          resolvedReminderProfName = pd.publicName || pd.name || '';
        }
      } catch (_) {}
    }
    const profName =
      resolvedReminderProfName ||
      res.customer?.professionalName ||
      res.items?.[0]?.barbero_name ||
      res.barbero_nombre ||
      'tu barbero';
    const servicesText =
      res.items && res.items.length > 0
        ? res.items.map((i: any) => i.nombre || i.servicio).join(', ')
        : res.servicio || 'Servicio de Barbería';
    const branchLoc = await resolveActiveBranchLocation(db, res.local_id);
    const locationStr = branchLoc.formattedMarkdown;

    const formattedMessage = tpl
      .replace(/{nombre}/g, clientName)
      .replace(/{fecha}/g, res.fecha || '')
      .replace(/{hora}/g, res.hora_inicio || '')
      .replace(/{profesional}/g, profName)
      .replace(/{servicios}/g, servicesText)
      .replace(/{ubicacion}/g, locationStr);

    // Find or create conversation for this client (prioritizing 10-digit phone ID used by Mobile App ChatScreen)
    let conversationId = '';

    if (cleanPhone && cleanPhone.length === 10) {
      const directDoc = await db.collection('conversaciones').doc(cleanPhone).get();
      if (directDoc.exists) {
        conversationId = directDoc.id;
      }
    }

    if (!conversationId && res.cliente_id) {
      const convQuery = await db
        .collection('conversaciones')
        .where('cliente_id', '==', res.cliente_id)
        .limit(1)
        .get();
      if (!convQuery.empty) {
        conversationId = convQuery.docs[0].id;
      }
    }

    if (!conversationId && cleanPhone) {
      const phoneQuery = await db
        .collection('conversaciones')
        .where('cliente_telefono', '==', cleanPhone)
        .limit(1)
        .get();
      if (!phoneQuery.empty) {
        conversationId = phoneQuery.docs[0].id;
      }
    }

    if (!conversationId) {
      // Create new conversation using the 10-digit phone as ID when available so Mobile App syncs automatically
      const newConvRef =
        cleanPhone && cleanPhone.length === 10
          ? db.collection('conversaciones').doc(cleanPhone)
          : db.collection('conversaciones').doc();
      conversationId = newConvRef.id;
      await newConvRef.set({
        id: conversationId,
        cliente_id: res.cliente_id || null,
        cliente_nombre: clientName,
        cliente_telefono: cleanPhone,
        cliente_email: res.customer?.correo || res.cliente_email || null,
        canal: 'app',
        modo_atencion: 'bot_activo',
        mensajes_no_leidos: 0,
        ultimo_mensaje: formattedMessage,
        fecha_ultimo_mensaje: now,
        created_at: now,
        updated_at: now,
      });
    }

    const convRef = db.collection('conversaciones').doc(conversationId);
    const msgRef = convRef.collection('mensajes').doc();

    const buttons = [
      { id: 'confirm', label: btnConfirmText, action: 'confirm', variant: 'confirm' },
      { id: 'reschedule', label: btnRescheduleText, action: 'reschedule', variant: 'reschedule' },
      { id: 'cancel', label: btnCancelText, action: 'cancel', variant: 'cancel' },
    ];

    await msgRef.set({
      id: msgRef.id,
      conversation_id: conversationId,
      de: 'bot',
      texto: formattedMessage,
      timestamp: now,
      tipo: 'accion',
      estado: 'enviado',
      metadata: {
        action_type: 'appointment_reminder',
        reservation_id: reservationId,
        buttons,
      },
    });

    await convRef.update({
      ultimo_mensaje: formattedMessage,
      fecha_ultimo_mensaje: now,
      mensajes_no_leidos: 0,
      updated_at: now,
    });

    // Mark reservation as reminder sent in both chat and whatsapp so it's acknowledged
    await resRef.update({
      chatReminderSent: true,
      whatsappReminderSent: true,
      chatReminderDate: now,
    });

    return {
      success: true,
      conversationId,
      messageId: msgRef.id,
    };
  } catch (error: any) {
    console.error('Error sending appointment chat reminder:', error);
    return { success: false, error: error.message };
  }
}

export async function checkAndSendPendingChatReminders() {
  try {
    await verifyStaffAccess();
    // Seguro de inactividad (10 minutos): reactivar automáticamente a Janet y avisar al cliente si recepción dejó de contestar
    await autoReactivateInactiveConversations().catch(() => {});

    const db = getDb();
    const sofiaSnap = await db.collection('settings').doc('sofia').get();
    const sofiaConfig = sofiaSnap.exists ? sofiaSnap.data() : null;

    if (sofiaConfig && sofiaConfig.autoChatReminders === false) {
      return { success: true, processed: 0, reason: 'Recordatorios en chat desactivados' };
    }

    const minutesBefore = sofiaConfig?.chatReminderMinutesBefore ?? 120; // 2 horas por defecto

    // Get Mexico time
    const timeZone = 'America/Mexico_City';
    const now = new Date();
    const formatter = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
    const todayStr = formatter.format(now); // YYYY-MM-DD

    const timeParts = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hour12: false,
      hour: '2-digit',
      minute: '2-digit',
    }).formatToParts(now);
    const nowH = parseInt(timeParts.find((x) => x.type === 'hour')!.value, 10);
    const nowM = parseInt(timeParts.find((x) => x.type === 'minute')!.value, 10);
    const nowMinutes = nowH * 60 + nowM;

    // Window: from now to now + minutesBefore
    const windowEndMinutes = nowMinutes + minutesBefore;

    const snapToday = await db.collection('reservas').where('fecha', '==', todayStr).get();

    let processedCount = 0;

    for (const docSnap of snapToday.docs) {
      const res = docSnap.data();
      // Skip if cancelled, finished, or already reminded
      if (
        res.estado === 'Cancelado' ||
        res.estado === 'Cancelada' ||
        res.estado === 'Asiste' ||
        res.estado === 'No asiste'
      )
        continue;
      if (res.chatReminderSent) continue;
      if (!res.hora_inicio) continue;

      const [hStr, mStr] = res.hora_inicio.split(':');
      const aptMinutes = parseInt(hStr, 10) * 60 + parseInt(mStr, 10);

      // Check if appointment is within the reminder window
      if (aptMinutes >= nowMinutes && aptMinutes <= windowEndMinutes) {
        const result = await sendAppointmentChatReminder({ reservationId: docSnap.id });
        if (result.success && !(result as any).skipped) {
          processedCount++;
        }
      }
    }

    return { success: true, processed: processedCount };
  } catch (error: any) {
    console.error('Error in checkAndSendPendingChatReminders:', error);
    return { success: false, error: error.message };
  }
}

function parseTimestampMs(val: any): number {
  if (!val) return 0;
  if (typeof val?.toDate === 'function') {
    const d = val.toDate();
    return d instanceof Date ? d.getTime() : 0;
  }
  if (val instanceof Date) return val.getTime();
  if (typeof val?.seconds === 'number') return val.seconds * 1000;
  if (typeof val === 'number') return val;
  return 0;
}

export async function autoReactivateInactiveConversations() {
  try {
    await verifyStaffAccess();
    const db = getDb();
    // 10 minutos + 15s de margen para coordinarse sin duplicados con la App Móvil
    const HUMAN_INACTIVITY_TIMEOUT_MS = 10 * 60 * 1000 + 15000;
    const now = Date.now();

    const [snapHumano, snapRequiere] = await Promise.all([
      db.collection('conversaciones').where('modo_atencion', '==', 'humano_al_mando').get(),
      db.collection('conversaciones').where('modo_atencion', '==', 'requiere_atencion').get(),
    ]);

    const docsToInspect = [...snapHumano.docs, ...snapRequiere.docs];
    let reactivated = 0;

    for (const docSnap of docsToInspect) {
      const data = docSnap.data();
      const modo = data.modo_atencion;
      const esperandoDesde = parseTimestampMs(data.esperando_respuesta_recepcion_desde);
      const inicioEspera = parseTimestampMs(data.inicio_espera_recepcion);
      const ultimaRecepcion = parseTimestampMs(data.ultima_respuesta_recepcion);
      const lastActivity =
        parseTimestampMs(data.fecha_ultimo_mensaje) ||
        parseTimestampMs(data.updated_at) ||
        0;

      const referenceTime =
        esperandoDesde ||
        (modo === 'requiere_atencion' ? inicioEspera : 0) ||
        ultimaRecepcion ||
        lastActivity;

      if (referenceTime > 0 && now - referenceTime >= HUMAN_INACTIVITY_TIMEOUT_MS) {
        const rawClientName = data.cliente_nombre || '';
        const firstName =
          rawClientName && rawClientName !== 'Cliente'
            ? String(rawClientName).trim().split(/\s+/)[0]
            : '';
        const wasAlreadyTalkingToHuman = modo === 'humano_al_mando';

        const resumeMessageText = wasAlreadyTalkingToHuman
          ? `¡Hola${firstName ? `, ${firstName}` : ''}! 💈 Te pido una disculpa por la demora; parece que la persona de recepción que te estaba atendiendo se ocupó en sucursal y ya no pudo contestarte, así que retomo yo la plática para que nunca te quedes esperando. ✨\n\nCuéntame, ¿continuamos por aquí para ayudarte con lo que necesitas o prefieres que vuelva a notificar para que te atienda nuevamente una persona?`
          : `¡Hola${firstName ? `, ${firstName}` : ''}! 💈 Te pido una disculpa por la espera; en este momento el equipo de recepción no pudo responder a tiempo por estar atendiendo en sucursal, así que retomo yo la plática para que nunca te quedes esperando. ✨\n\nCuéntame, ¿continuamos por aquí para ayudarte con lo que necesitas o prefieres que vuelva a notificar para que te atienda nuevamente una persona?`;

        const deterministicMsgId = `auto_retome_${Math.floor(referenceTime / 60000)}`;
        const nowDate = new Date();

        await docSnap.ref.set(
          {
            modo_atencion: 'bot_activo',
            requiere_atencion_humana: false,
            motivo_atencion_humana: null,
            inicio_espera_recepcion: null,
            esperando_respuesta_recepcion_desde: null,
            ultimo_auto_retome_at: nowDate,
            ultimo_mensaje: resumeMessageText,
            fecha_ultimo_mensaje: nowDate,
            updated_at: nowDate,
          },
          { merge: true }
        );

        await docSnap.ref
          .collection('mensajes')
          .doc(deterministicMsgId)
          .set(
            {
              id: deterministicMsgId,
              conversation_id: docSnap.id,
              de: 'bot',
              texto: resumeMessageText,
              timestamp: nowDate,
              tipo: 'texto',
              metadata: {
                botName: 'Janeth',
                is_auto_reactivation: true,
                reactivation_reason: 'inactivity',
              },
            },
            { merge: true }
          );

        reactivated++;
      }
    }

    return { success: true, count: reactivated };
  } catch (error: any) {
    console.error('Error auto-reactivating inactive conversations:', error);
    return { success: false, error: error.message };
  }
}

export async function sendTestChatReminder({
  conversationId,
  clientName,
}: {
  conversationId: string;
  clientName?: string;
}) {
  try {
    await verifyStaffAccess();
    const db = getDb();
    const now = new Date();
    const convRef = db.collection('conversaciones').doc(conversationId);
    const convSnap = await convRef.get();
    if (!convSnap.exists) return { success: false, error: 'Conversación no encontrada' };

    // Load Janet settings from settings/sofia
    let sofiaConfig: any = null;
    const sofiaSnap = await db.collection('settings').doc('sofia').get();
    if (sofiaSnap.exists) {
      sofiaConfig = sofiaSnap.data();
    }

    const tpl =
      sofiaConfig?.chatReminderTemplate ||
      '¡Hola *{nombre}*, te recordamos tu cita en Vatos Alfa! 💈\n\n📅 *Fecha:* {fecha}\n⏰ *Hora:* {hora}\n👤 *Profesional:* {profesional}\n✂️ *Servicio(s):* {servicios}\n📍 *Ubicación:* {ubicacion}\n\nPor favor confirma tu asistencia presionando una opción abajo:';

    const btnConfirmText = sofiaConfig?.chatButtonConfirmText || 'Confirmar Asistencia';
    const btnRescheduleText = sofiaConfig?.chatButtonRescheduleText || 'Reagendar';
    const btnCancelText = sofiaConfig?.chatButtonCancelText || 'Cancelar';

    const targetName = clientName || convSnap.data()?.cliente_nombre || 'Cliente';
    const branchLocTest = await resolveActiveBranchLocation(db);
    const formattedMessage = tpl
      .replace(/{nombre}/g, targetName)
      .replace(/{fecha}/g, new Intl.DateTimeFormat('es-MX', { dateStyle: 'medium' }).format(now))
      .replace(/{hora}/g, '17:00')
      .replace(/{profesional}/g, 'Carlos Barber')
      .replace(/{servicios}/g, 'Corte de cabello')
      .replace(/{ubicacion}/g, branchLocTest.formattedMarkdown);

    // Check if client has a real reservation in database
    let reservationId = `test-res-${Date.now()}`;
    const phone = convSnap.data()?.cliente_telefono;
    if (phone) {
      const snapRes = await db
        .collection('reservas')
        .where('cliente_telefono', '==', phone)
        .limit(1)
        .get();
      if (!snapRes.empty) {
        reservationId = snapRes.docs[0].id;
      }
    }

    const msgRef = convRef.collection('mensajes').doc();
    const buttons = [
      { id: 'confirm', label: btnConfirmText, action: 'confirm', variant: 'confirm' },
      { id: 'reschedule', label: btnRescheduleText, action: 'reschedule', variant: 'reschedule' },
      { id: 'cancel', label: btnCancelText, action: 'cancel', variant: 'cancel' },
    ];

    await msgRef.set({
      id: msgRef.id,
      conversation_id: conversationId,
      de: 'bot',
      texto: formattedMessage,
      timestamp: now,
      tipo: 'accion',
      estado: 'enviado',
      metadata: {
        action_type: 'appointment_reminder',
        reservation_id: reservationId,
        buttons,
      },
    });

    await convRef.update({
      ultimo_mensaje: formattedMessage,
      fecha_ultimo_mensaje: now,
      updated_at: now,
    });

    return {
      success: true,
      messageId: msgRef.id,
    };
  } catch (error: any) {
    console.error('Error sending test chat reminder:', error);
    return { success: false, error: error.message };
  }
}
