import { FieldValue, Firestore, Timestamp } from 'firebase-admin/firestore';
import { getClientWalletBalance } from '@/lib/wallet-config';
import { evaluateCancellationPolicy } from '@/lib/booking-rules';

export interface ServerCancellationOutcome {
  alreadyCancelled: boolean;
  refundedAmount: number;
  retainedAmount: number;
  newBalance: number;
  isLate: boolean;
  diffHours: number;
  minHoursRequired: number;
  reservaData: Record<string, any>;
}

/**
 * Ejecuta de forma transaccional y unificada la cancelación de una cita desde cualquier canal
 * del servidor (App Móvil, enlace de Correo Electrónico o WhatsApp/Janeth AI):
 * 1) Si tenía anticipo pagado y se cancela con >= 2h, abona el 100% al Saldo Pase Alfa sin vencimiento.
 * 2) Si tenía anticipo pagado y se cancela con < 2h, registra `anticipo_retenido` e incrementa `faltas_desde_exencion` si aplica.
 * 3) Invalida cualquier folio pendiente de `VA-CORTE-...` en `canjes_beneficios` vinculado al cliente/reserva (antifraude cita fantasma).
 * 4) Deja constancia en el chat de la App/WhatsApp del cliente.
 */
export async function cancelReservationWithWalletPolicyServer({
  db,
  reservationId,
  reason,
  actorId,
  actorLabel,
  clearActionToken = false,
}: {
  db: Firestore;
  reservationId: string;
  reason: string;
  actorId?: string;
  actorLabel: string;
  clearActionToken?: boolean;
}): Promise<ServerCancellationOutcome> {
  const rulesSnap = await db.collection('configuracion').doc('reglas_reservas').get();
  const rulesData = rulesSnap.exists ? rulesSnap.data() || {} : {};

  let outcome: ServerCancellationOutcome = {
    alreadyCancelled: false,
    refundedAmount: 0,
    retainedAmount: 0,
    newBalance: 0,
    isLate: false,
    diffHours: 999,
    minHoursRequired: 2,
    reservaData: {},
  };

  let chatNotifyPayload: {
    cleanPhone: string;
    clientId: string;
    clientName: string;
    resId: string;
    servicio: string;
    refundedAmount: number;
    retainedAmount: number;
    newBalance: number;
    isLate: boolean;
  } | null = null;

  let clientIdForCleanup = '';

  await db.runTransaction(async (tx) => {
    const resRef = db.collection('reservas').doc(reservationId);
    const depSaleRef = db.collection('ventas').doc(`deposit_${reservationId}`);
    const directSaleRef = db.collection('ventas').doc(reservationId);

    const [resSnap, depSaleSnap, directSaleSnap] = await Promise.all([
      tx.get(resRef),
      tx.get(depSaleRef),
      tx.get(directSaleRef),
    ]);

    if (!resSnap.exists) {
      throw new Error('NOT_FOUND');
    }

    const rData = resSnap.data() || {};
    const clientId = String(rData.cliente_id || rData.clienteId || '').trim();
    clientIdForCleanup = clientId;
    const clientRef = clientId ? db.collection('clientes').doc(clientId) : null;
    const clientSnap = clientRef ? await tx.get(clientRef) : null;
    const clientData = clientSnap?.exists ? clientSnap.data() || {} : {};

    const nowDate = new Date();
    const currentStatus = String(rData.estado || rData.status || 'Reservado');
    const wasAlreadyCancelled = /^cancelad/i.test(currentStatus);

    const walletPaid = Math.max(
      0,
      Math.round(
        Number(
          rData.pagado_con_monedero ||
            (rData.metodo_pago_anticipo === 'monedero'
              ? rData.anticipo_pagado || rData.anticipoPagado || 0
              : 0)
        ) * 100
      ) / 100
    );

    const isUnpaidPending =
      rData.pago_estado === 'pendiente_anticipo' ||
      rData.pago_estado === 'pending_payment' ||
      rData.pago_estado === 'pendiente' ||
      rData.pago_estado === 'Pendiente';

    const totalDepositPaid = isUnpaidPending
      ? walletPaid
      : Math.max(
          walletPaid,
          Math.round(
            Number(
              rData.anticipo_pagado ||
                rData.anticipoPagado ||
                rData.monto_pagado_real ||
                rData.monto_pagado ||
                ((rData.pago_estado === 'deposit_paid' || rData.pago_estado === 'anticipo_pagado')
                  ? rData.monto_anticipo
                  : 0) ||
                0
            ) * 100
          ) / 100
        );

    const evalRes = evaluateCancellationPolicy({
      appointmentDate: String(rData.fecha || ''),
      appointmentTime: String(rData.hora_inicio || rData.hora || '10:00'),
      depositPaid: totalDepositPaid,
      rules: rulesData as any,
    });

    if (rData.monedero_reembolsado === true || rData.anticipo_retenido === true) {
      outcome = {
        alreadyCancelled: wasAlreadyCancelled,
        refundedAmount: Number(rData.monedero_reembolsado_monto || 0),
        retainedAmount: Number(rData.monto_retenido || 0),
        newBalance: clientSnap?.exists ? getClientWalletBalance(clientData) : 0,
        isLate: Boolean(rData.anticipo_retenido),
        diffHours: evalRes.diffHours,
        minHoursRequired: evalRes.minHoursRequired,
        reservaData: rData,
      };
      if (!wasAlreadyCancelled) {
        tx.update(resRef, {
          status: 'Cancelado',
          estado: 'Cancelado',
          cancelado_at: nowDate,
          cancelado_en: Timestamp.now(),
          ...(clearActionToken ? { actionToken: null } : {}),
        });
      }
      return;
    }

    const historyEntry = {
      action: 'Cancelado',
      by: actorLabel,
      at: Timestamp.now(),
      previousStatus: currentStatus,
    };

    // Caso 1: Sin anticipo pagado
    if (totalDepositPaid <= 0 || !clientRef || !clientSnap?.exists) {
      tx.update(resRef, {
        status: 'Cancelado',
        estado: 'Cancelado',
        cancelada_por_cliente: true,
        etiqueta_recordatorio: 'cancelada',
        motivo_cancelacion: reason,
        cancelado_at: nowDate,
        cancelado_en: Timestamp.now(),
        updated_at: nowDate,
        statusHistory: (Array.isArray(rData.statusHistory) ? rData.statusHistory : []).concat(historyEntry),
        ...(clearActionToken ? { actionToken: null } : {}),
      });

      if (clientRef && clientSnap?.exists && !wasAlreadyCancelled) {
        const clientUpdates: Record<string, any> = {
          citas_canceladas: Number(clientData.citas_canceladas || 0) + 1,
          actualizado_el: Timestamp.now(),
        };
        if (evalRes.isLate && clientData.exento_anticipo === true) {
          clientUpdates.faltas_desde_exencion = Number(clientData.faltas_desde_exencion || 0) + 1;
        }
        tx.update(clientRef, clientUpdates);
      }

      outcome = {
        alreadyCancelled: wasAlreadyCancelled,
        refundedAmount: 0,
        retainedAmount: 0,
        newBalance: clientSnap?.exists ? getClientWalletBalance(clientData) : 0,
        isLate: evalRes.isLate,
        diffHours: evalRes.diffHours,
        minHoursRequired: evalRes.minHoursRequired,
        reservaData: rData,
      };
      return;
    }

    // Caso 2: Cita CON anticipo o prepago realizado
    const refundAmount = Math.max(0, Math.round(evalRes.balanceToCredit * 100) / 100);
    const retainedAmount = Math.max(0, Math.round(evalRes.retainedAmount * 100) / 100);
    const prevBalance = getClientWalletBalance(clientData);
    const newBalance = Math.round((prevBalance + refundAmount) * 100) / 100;
    const freshNonWalletPaid = Math.max(0, Math.round((totalDepositPaid - walletPaid) * 100) / 100);
    const clientFullName =
      [clientData.nombre, clientData.apellido].filter(Boolean).join(' ').trim() ||
      String(rData.cliente_nombre || 'Miembro Pase Alfa');
    const clientPhone = String(clientData.telefono || rData.cliente_telefono || '')
      .replace(/\D/g, '')
      .slice(-10);

    const activeSaleRef = depSaleSnap.exists
      ? depSaleRef
      : directSaleSnap.exists
        ? directSaleRef
        : depSaleRef;
    const activeSaleExists = depSaleSnap.exists || directSaleSnap.exists;

    if (!evalRes.isLate && refundAmount > 0) {
      tx.update(resRef, {
        status: 'Cancelado',
        estado: 'Cancelado',
        cancelada_por_cliente: true,
        etiqueta_recordatorio: 'cancelada',
        motivo_cancelacion: reason,
        cancelado_at: nowDate,
        cancelado_en: Timestamp.now(),
        updated_at: nowDate,
        pago_estado: 'Cancelado',
        monedero_reembolsado: true,
        monedero_reembolsado_monto: refundAmount,
        statusHistory: (Array.isArray(rData.statusHistory) ? rData.statusHistory : []).concat(historyEntry),
        ...(clearActionToken ? { actionToken: null } : {}),
      });

      if (activeSaleExists) {
        if (freshNonWalletPaid > 0) {
          tx.update(activeSaleRef, {
            tipo: 'recarga_monedero',
            tipo_venta: 'recarga_monedero',
            pago_estado: 'Pagado',
            estado: 'completed',
            status: 'completed',
            total: freshNonWalletPaid,
            subtotal: freshNonWalletPaid,
            monto_pagado_real: freshNonWalletPaid,
            monto_pagado: freshNonWalletPaid,
            pago_monedero: 0,
            saldo_pendiente: 0,
            monedero_acreditado: true,
            convertido_desde_anticipo: true,
            items: [
              {
                id: 'recarga_saldo_pase_alfa',
                nombre: 'Abono a Saldo Pase Alfa (Anticipo de cita cancelada a tiempo)',
                tipo: 'recarga_monedero',
                precio: freshNonWalletPaid,
                precio_unitario: freshNonWalletPaid,
                cantidad: 1,
                subtotal: freshNonWalletPaid,
              },
            ],
          });
        } else {
          tx.update(activeSaleRef, {
            pago_estado: 'Cancelado',
            estado: 'cancelled',
            status: 'cancelled',
            monedero_reembolsado: true,
          });
        }
      }

      tx.update(clientRef, {
        saldo_monedero: newBalance,
        saldoMonedero: newBalance,
        saldo_pase_alfa: newBalance,
        ...(!wasAlreadyCancelled
          ? { citas_canceladas: Number(clientData.citas_canceladas || 0) + 1 }
          : {}),
        actualizado_el: Timestamp.now(),
      });

      const movRef = db
        .collection('movimientos_monedero')
        .doc(`mov_refund_${reservationId}_${Date.now()}`);
      tx.set(movRef, {
        id: movRef.id,
        cliente_id: clientId,
        cliente_nombre: clientFullName,
        tipo: 'reembolso_cancelacion',
        es_abono: true,
        monto: refundAmount,
        saldo_anterior: prevBalance,
        saldo_nuevo: newBalance,
        metodo_pago: 'monedero',
        referencia_id: reservationId,
        local_id: rData.local_id || rData.locationId || 'default',
        concepto: `Anticipo resguardado en Saldo Pase Alfa por cancelación a tiempo (${rData.servicio || 'Servicio'})`,
        creado_por_id: actorId || clientId,
        creado_por_nombre: actorLabel,
        fecha: nowDate,
      });
    } else {
      const totalRes = Number(rData.total || rData.precio || retainedAmount || 1);
      const ratio = retainedAmount / (totalRes || 1);
      const scaledItems =
        Array.isArray(rData.items) && rData.items.length > 0
          ? rData.items.map((item: any) => ({
              ...item,
              precio: Math.round(Number(item.precio || item.subtotal || 0) * ratio * 100) / 100,
              subtotal: Math.round(Number(item.subtotal || item.precio || 0) * ratio * 100) / 100,
            }))
          : [
              {
                id: 'anticipo-retenido',
                nombre: 'Anticipo Retenido por Cancelación Tardía (< 2h)',
                tipo: 'servicio',
                precio: retainedAmount,
                subtotal: retainedAmount,
                barbero_id: rData.barbero_id || null,
              },
            ];

      tx.set(
        activeSaleRef,
        {
          id: activeSaleRef.id,
          reservationId,
          cliente_id: clientId,
          cliente_nombre: clientFullName,
          local_id: rData.local_id || rData.locationId || 'default',
          fecha_hora_venta: nowDate,
          deposit_paid_at: rData.deposit_paid_at || nowDate,
          fecha_pago: rData.deposit_paid_at || nowDate,
          monto_anticipo: retainedAmount,
          anticipoPagado: retainedAmount,
          anticipo_pagado: retainedAmount,
          tipo_venta: 'anticipo_retenido',
          total: retainedAmount,
          subtotal: retainedAmount,
          monto_pagado_real: Math.min(retainedAmount, freshNonWalletPaid),
          ...(walletPaid > 0
            ? { pago_monedero: Math.min(retainedAmount, walletPaid), monedero_descontado: true }
            : {}),
          saldo_pendiente: 0,
          pago_estado: 'Pagado',
          estado: 'completed',
          status: 'completed',
          metodo_pago:
            walletPaid > 0 && freshNonWalletPaid > 0
              ? 'combinado'
              : walletPaid > 0
                ? 'monedero'
                : rData.metodo_pago_anticipo || 'mercadopago',
          items: scaledItems,
          motivo: 'Anticipo Retenido por Cancelación Tardía (< 2h)',
        },
        { merge: true }
      );

      tx.update(resRef, {
        status: 'Cancelado',
        estado: 'Cancelado',
        cancelada_por_cliente: true,
        etiqueta_recordatorio: 'cancelada',
        motivo_cancelacion: reason,
        cancelado_at: nowDate,
        cancelado_en: Timestamp.now(),
        updated_at: nowDate,
        pago_estado: 'Pagado',
        saldo_pendiente: 0,
        anticipo_retenido: true,
        monto_retenido: retainedAmount,
        statusHistory: (Array.isArray(rData.statusHistory) ? rData.statusHistory : []).concat(historyEntry),
        ...(clearActionToken ? { actionToken: null } : {}),
      });

      if (!wasAlreadyCancelled) {
        const clientUpdates: Record<string, any> = {
          citas_canceladas: Number(clientData.citas_canceladas || 0) + 1,
          actualizado_el: Timestamp.now(),
        };
        if (clientData.exento_anticipo === true) {
          clientUpdates.faltas_desde_exencion = Number(clientData.faltas_desde_exencion || 0) + 1;
        }
        tx.update(clientRef, clientUpdates);
      }
    }

    outcome = {
      alreadyCancelled: wasAlreadyCancelled,
      refundedAmount: refundAmount,
      retainedAmount,
      newBalance: !evalRes.isLate && refundAmount > 0 ? newBalance : prevBalance,
      isLate: evalRes.isLate,
      diffHours: evalRes.diffHours,
      minHoursRequired: evalRes.minHoursRequired,
      reservaData: rData,
    };

    if (clientPhone.length === 10 && (refundAmount > 0 || retainedAmount > 0)) {
      chatNotifyPayload = {
        cleanPhone: clientPhone,
        clientId,
        clientName: clientFullName,
        resId: reservationId,
        servicio: String(rData.servicio || 'Servicio'),
        refundedAmount: refundAmount,
        retainedAmount,
        newBalance: !evalRes.isLate && refundAmount > 0 ? newBalance : prevBalance,
        isLate: evalRes.isLate,
      };
    }
  });

  // Antifraude Cita Fantasma: invalidar folios VA-CORTE-... pendientes de escaneo del cliente vinculados a esta cita
  if (clientIdForCleanup) {
    try {
      const pendingCanjesSnap = await db
        .collection('canjes_beneficios')
        .where('clienteId', '==', clientIdForCleanup)
        .get();
      const batchUpdates: Promise<any>[] = [];
      pendingCanjesSnap.docs.forEach((docSnap) => {
        const c = docSnap.data() || {};
        const isPendingFreeCut =
          c.estado === 'pendiente_escaneo' &&
          (c.benefitId === 'decimo_corte' || String(c.folio || docSnap.id).startsWith('VA-CORTE-')) &&
          (!c.reservaId || String(c.reservaId) === reservationId);
        if (isPendingFreeCut) {
          batchUpdates.push(
            docSnap.ref.update({
              estado: 'cancelado_por_cita_cancelada',
              canceladoEn: FieldValue.serverTimestamp(),
              motivoCancelacion: 'La cita asociada fue cancelada antes de canjear en sucursal.',
            })
          );
        }
      });
      if (batchUpdates.length > 0) {
        await Promise.allSettled(batchUpdates);
      }
    } catch (cleanupErr) {
      console.warn('[CancelReservationServer] Non-fatal QR cleanup warning:', cleanupErr);
    }
  }

  if (chatNotifyPayload) {
    const info: {
      cleanPhone: string;
      clientId: string;
      clientName: string;
      resId: string;
      servicio: string;
      refundedAmount: number;
      retainedAmount: number;
      newBalance: number;
      isLate: boolean;
    } = chatNotifyPayload;
    try {
      const msgText = !info.isLate
        ? `💠 *Anticipo Resguardado en tu Saldo Pase Alfa*\n\nCancelaste tu cita de *${info.servicio}* con al menos 2 horas de anticipación. Se abonaron *+$${info.refundedAmount.toFixed(2)} MXN* íntegros a tu *Saldo Pase Alfa* (Nuevo saldo disponible: *$${info.newBalance.toFixed(2)} MXN*, sin fecha de vencimiento) para que los uses cuando gustes.`
        : `⚠️ *Cita Cancelada Fuera de Margen (< 2h)*\n\nTu cita de *${info.servicio}* fue cancelada con menos de 2 horas de anticipación. Conforme a la política de reserva, el anticipo de *$${info.retainedAmount.toFixed(2)} MXN* fue retenido por el bloqueo del turno.`;
      await db
        .collection('conversaciones')
        .doc(info.cleanPhone)
        .set(
          {
            cliente_nombre: info.clientName,
            cliente_telefono: info.cleanPhone,
            cliente_id: info.clientId,
            ultimo_mensaje: msgText,
            fecha_ultimo_mensaje: new Date(),
            canal: 'app',
            updated_at: new Date(),
          },
          { merge: true }
        );
      await db
        .collection('conversaciones')
        .doc(info.cleanPhone)
        .collection('mensajes')
        .doc(`cancel_wallet_${info.resId}_${Date.now()}`)
        .set({
          texto: msgText,
          de: 'bot',
          sender: 'bot',
          nombre_remitente: 'Janeth',
          timestamp: new Date(),
          leido: false,
          canal: 'app',
        });
    } catch (chatErr) {
      console.warn('[CancelReservationServer] Non-fatal chat notification error:', chatErr);
    }
  }

  return outcome;
}
