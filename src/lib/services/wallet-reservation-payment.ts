import type { Firestore } from 'firebase-admin/firestore';
import {
  getClientWalletBalance,
  hasClientLinkedApp,
  normalizeSaldoPaseAlfaConfig,
} from '@/lib/wallet-config';
import { dispatchClientPushNotification } from '@/lib/services/push-notifications';

export interface WalletReservationPaymentInput {
  db: Firestore;
  clientId: string;
  reservationIds: string[];
  mode?: 'deposit' | 'full' | 'partial';
  allowPartial?: boolean;
  requestedPartialAmount?: number;
  verifiedToken: {
    uid?: string;
    email?: string;
    phone_number?: string;
    firebase?: { sign_in_provider?: string };
  };
}

export interface WalletReservationPaymentResult {
  totalDeducted: number;
  newBalance: number;
  isPartial: boolean;
  remainingOnlineToPay: number;
  paidReservations: {
    id: string;
    paid: number;
    saldoPendiente: number;
    pagoEstado: string;
    estado: string;
    remainingDepositToPay: number;
  }[];
}

/**
 * Núcleo transaccional único para pagar anticipo o total de una o más citas
 * usando el Saldo Pase Alfa del cliente autenticado (usado tanto por /api/wallet/pay-reservation
 * como por la herramienta de Janeth en la App Móvil).
 */
export async function executeWalletReservationPaymentServer(
  input: WalletReservationPaymentInput
): Promise<WalletReservationPaymentResult> {
  const {
    db,
    clientId,
    reservationIds,
    mode = 'deposit',
    allowPartial: rawAllowPartial = false,
    requestedPartialAmount = 0,
    verifiedToken,
  } = input;

  const uniqueResIds = Array.from(new Set(reservationIds.map((r) => String(r || '').trim()).filter(Boolean)));
  const allowPartial = Boolean(rawAllowPartial || mode === 'partial');

  const paseAlfaSnap = await db.collection('configuracion').doc('pase_alfa').get();
  const paseData = paseAlfaSnap.exists ? paseAlfaSnap.data() || {} : {};
  const cfg = normalizeSaldoPaseAlfaConfig(paseData.saldo_pase_alfa_config);
  const privs = [
    ...(Array.isArray(paseData.beneficios_detallados) ? paseData.beneficios_detallados : []),
    ...(Array.isArray(paseData.privilegios) ? paseData.privilegios : []),
  ];
  const saldoPriv = privs.find(
    (p: any) =>
      p?.id === 'saldo_pase_alfa' ||
      String(p?.titulo || '').toLowerCase().includes('saldo pase alfa')
  );

  if (!cfg.activo || (saldoPriv && saldoPriv.activo === false) || !cfg.permitir_pago_citas_app) {
    throw new Error('WALLET_DISABLED');
  }

  let resultPayload: WalletReservationPaymentResult | null = null;
  let confirmationNotificationInfo: {
    cleanPhone: string;
    clientId: string;
    clientName: string;
    resId: string;
    folio: string;
    fecha: string;
    hora: string;
    barberoNombre: string;
    servicioNombre: string;
    sucursal: string;
    paidAmount: number;
    isFull: boolean;
  } | null = null;

  await db.runTransaction(async (tx) => {
    const clientRef = db.collection('clientes').doc(clientId);
    const resRefs = uniqueResIds.map((id) => db.collection('reservas').doc(id));
    const depSaleRefs = uniqueResIds.map((id) => db.collection('ventas').doc(`deposit_${id}`));

    const [clientSnap, ...restSnaps] = await Promise.all([
      tx.get(clientRef),
      ...resRefs.map((r) => tx.get(r)),
      ...depSaleRefs.map((s) => tx.get(s)),
    ]);

    const resSnaps = restSnaps.slice(0, uniqueResIds.length);
    const depSaleSnaps = restSnaps.slice(uniqueResIds.length);

    if (!clientSnap.exists) {
      throw new Error('CLIENT_NOT_FOUND');
    }

    const clientData = clientSnap.data() || {};
    if (!hasClientLinkedApp(clientData)) {
      throw new Error('APP_NOT_LINKED');
    }

    const tokenUid = String(verifiedToken.uid || '');
    const tokenEmail = String(verifiedToken.email || '').toLowerCase().trim();
    const tokenPhone = String(verifiedToken.phone_number || '').replace(/\D/g, '').slice(-10);
    const clientEmail = String(clientData.correo || clientData.email || clientData.correo_app || '')
      .toLowerCase()
      .trim();
    const clientPhone = String(clientData.telefono || '').replace(/\D/g, '').slice(-10);
    const isAnonSession = verifiedToken.firebase?.sign_in_provider === 'anonymous';

    const matchesIdentity =
      !isAnonSession &&
      (tokenUid === clientId ||
        (Boolean(clientData.authUid) && tokenUid === String(clientData.authUid)) ||
        (Boolean(tokenEmail) && Boolean(clientEmail) && tokenEmail === clientEmail) ||
        (tokenPhone.length === 10 && tokenPhone === clientPhone));

    if (!matchesIdentity) {
      throw new Error('IDENTITY_MISMATCH');
    }

    const prevBalance = getClientWalletBalance(clientData);
    if (mode === 'partial' && requestedPartialAmount > 0 && requestedPartialAmount < Math.min(10, prevBalance)) {
      throw new Error('INVALID_PARTIAL_AMOUNT');
    }
    let walletBudgetLeft =
      mode === 'partial' && requestedPartialAmount > 0
        ? Math.min(prevBalance, requestedPartialAmount)
        : prevBalance;

    let totalDesired = 0;
    let totalToDeduct = 0;

    const perResPlan: {
      resRef: FirebaseFirestore.DocumentReference;
      depSaleRef: FirebaseFirestore.DocumentReference;
      depSaleExists: boolean;
      depSaleData: Record<string, any>;
      resId: string;
      resData: Record<string, any>;
      resTotal: number;
      expectedDep: number;
      amountNow: number;
      prevWalletOnRes: number;
      totalPaidAfter: number;
      saldoPendiente: number;
      remainingDepositToPay: number;
      meetsDeposit: boolean;
      pagoEstado: 'Pagado' | 'deposit_paid' | 'partial_payment';
    }[] = [];

    for (let i = 0; i < uniqueResIds.length; i++) {
      const rSnap = resSnaps[i];
      if (!rSnap.exists) {
        throw new Error('RESERVATION_NOT_FOUND');
      }
      const rData = rSnap.data() || {};
      const rClientId = String(rData.cliente_id || rData.clienteId || '').trim();
      const rPhone = String(rData.cliente_telefono || rData.telefono || '').replace(/\D/g, '').slice(-10);
      if (rClientId !== clientId && (!clientPhone || rPhone !== clientPhone)) {
        throw new Error('RESERVATION_OWNER_MISMATCH');
      }

      const rEstado = String(rData.estado || '').toLowerCase();
      if (rEstado === 'cancelado' || rEstado === 'cancelada' || rEstado === 'no_asiste' || rEstado === 'no asiste') {
        throw new Error('RESERVATION_CANCELLED');
      }

      const itemsArr = Array.isArray(rData.items) ? rData.items : [];
      const itemsSum = itemsArr.reduce(
        (acc: number, it: any) => acc + Number(it.precio || it.price || 0) * Number(it.cantidad || 1),
        0
      );
      const servicesSum = itemsArr.reduce((acc: number, it: any) => {
        const isProd = String(it?.tipo || '').toLowerCase() === 'producto';
        return isProd ? acc : acc + Number(it.precio || it.price || 0) * Number(it.cantidad || 1);
      }, 0);

      const resTotal = Math.max(
        0,
        Math.round(Number(rData.total || rData.precio || rData.totalAmount || itemsSum || 0) * 100) / 100
      );

      let maxWalletEligibleOnRes = resTotal;
      if (cfg.aplicable_en === 'servicios') {
        const hasProdInItems =
          (Array.isArray(rData.productos) && rData.productos.length > 0) ||
          itemsArr.some((it: any) => String(it?.tipo || '').toLowerCase() === 'producto');
        if (hasProdInItems) {
          if (servicesSum <= 0) {
            throw new Error('PRODUCTS_NOT_ALLOWED_FOR_WALLET');
          }
          maxWalletEligibleOnRes = servicesSum;
        }
      }

      const alreadyPaid = Math.max(0, Number(rData.anticipo_pagado || rData.anticipoPagado || 0));
      const prevWalletOnRes = Math.max(0, Number(rData.pagado_con_monedero || 0));
      const remainingFull = Math.max(0, Math.round((resTotal - alreadyPaid) * 100) / 100);

      if (remainingFull <= 0 || rData.pago_estado === 'Pagado') {
        continue;
      }

      const expectedDep =
        Number(rData.anticipo_esperado || rData.monto_anticipo || 0) ||
        Math.min(resTotal, Math.max(50, Math.round(resTotal * 0.5)));

      const desiredForThisRes =
        mode === 'full'
          ? Math.min(remainingFull, Math.max(0, maxWalletEligibleOnRes - prevWalletOnRes))
          : Math.max(
              0,
              Math.min(
                remainingFull,
                Math.max(0, maxWalletEligibleOnRes - prevWalletOnRes),
                Math.round((expectedDep - alreadyPaid) * 100) / 100
              )
            );

      if (desiredForThisRes <= 0) continue;
      totalDesired = Math.round((totalDesired + desiredForThisRes) * 100) / 100;

      let amountNow = desiredForThisRes;
      if (allowPartial) {
        amountNow = Math.max(0, Math.min(desiredForThisRes, Math.round(walletBudgetLeft * 100) / 100));
      }

      if (amountNow <= 0) continue;

      walletBudgetLeft = Math.max(0, Math.round((walletBudgetLeft - amountNow) * 100) / 100);
      const totalPaidAfter = Math.round((alreadyPaid + amountNow) * 100) / 100;
      const isFull = totalPaidAfter >= resTotal - 0.01;
      const meetsDeposit = isFull || totalPaidAfter >= expectedDep - 0.01;
      const saldoPendiente = isFull ? 0 : Math.max(0, Math.round((resTotal - totalPaidAfter) * 100) / 100);
      const remainingDepositToPay = meetsDeposit
        ? 0
        : Math.max(0, Math.round((expectedDep - totalPaidAfter) * 100) / 100);

      totalToDeduct = Math.round((totalToDeduct + amountNow) * 100) / 100;
      perResPlan.push({
        resRef: resRefs[i],
        depSaleRef: depSaleRefs[i],
        depSaleExists: depSaleSnaps[i].exists,
        depSaleData: depSaleSnaps[i].exists ? depSaleSnaps[i].data() || {} : {},
        resId: uniqueResIds[i],
        resData: rData,
        resTotal,
        expectedDep,
        amountNow,
        prevWalletOnRes,
        totalPaidAfter,
        saldoPendiente,
        remainingDepositToPay,
        meetsDeposit,
        pagoEstado: isFull ? 'Pagado' : meetsDeposit ? 'deposit_paid' : 'partial_payment',
      });
    }

    if (!allowPartial && prevBalance + 0.01 < totalDesired) {
      throw new Error(`INSUFFICIENT_WALLET:${prevBalance.toFixed(2)}:${totalDesired.toFixed(2)}`);
    }

    if (perResPlan.length === 0 || totalToDeduct <= 0) {
      resultPayload = {
        totalDeducted: 0,
        newBalance: prevBalance,
        isPartial: false,
        remainingOnlineToPay: totalDesired,
        paidReservations: [],
      };
      return;
    }

    if (prevBalance + 0.01 < totalToDeduct) {
      throw new Error(`INSUFFICIENT_WALLET:${prevBalance.toFixed(2)}:${totalToDeduct.toFixed(2)}`);
    }

    const newBalance = Math.max(0, Math.round((prevBalance - totalToDeduct) * 100) / 100);
    const nowDate = new Date();
    const clientFullName =
      [clientData.nombre, clientData.apellido].filter(Boolean).join(' ').trim() || 'Miembro Pase Alfa';
    const remainingOnlineToPay = Math.max(0, Math.round((totalDesired - totalToDeduct) * 100) / 100);
    const isPartialOutcome = remainingOnlineToPay > 0.01;

    tx.update(clientRef, {
      saldo_monedero: newBalance,
      saldoMonedero: newBalance,
      saldo_pase_alfa: newBalance,
    });

    const primaryId = perResPlan[0].resId;
    const movRef = db.collection('movimientos_monedero').doc(`mov_res_${primaryId}_${Date.now()}`);
    tx.set(movRef, {
      id: movRef.id,
      cliente_id: clientId,
      cliente_nombre: clientFullName,
      tipo: 'pago_cita_app',
      es_abono: false,
      monto: totalToDeduct,
      saldo_anterior: prevBalance,
      saldo_nuevo: newBalance,
      metodo_pago: 'monedero',
      referencia_id: primaryId,
      local_id: perResPlan[0].resData.local_id || perResPlan[0].resData.locationId || 'default',
      concepto:
        mode === 'full' && !isPartialOutcome
          ? `Pago total de cita desde App Móvil (${perResPlan[0].resData.servicio || 'Servicio'})`
          : isPartialOutcome
            ? `Abono parcial de anticipo con Saldo Pase Alfa (${perResPlan[0].resData.servicio || 'Servicio'})`
            : `Anticipo de cita desde App Móvil (${perResPlan[0].resData.servicio || 'Servicio'})`,
      creado_por_id: tokenUid || clientId,
      creado_por_nombre: 'App Móvil (Saldo Pase Alfa)',
      fecha: nowDate,
    });

    const paidReservationsSummary: WalletReservationPaymentResult['paidReservations'] = [];

    for (const item of perResPlan) {
      const nextWalletOnRes = Math.round((item.prevWalletOnRes + item.amountNow) * 100) / 100;
      const freshMoneyOnRes = Math.max(0, Math.round((item.totalPaidAfter - nextWalletOnRes) * 100) / 100);
      const nextEstado =
        item.resData.estado === 'Asiste' || item.resData.estado === 'Completado'
          ? item.resData.estado
          : item.meetsDeposit
            ? 'Confirmado'
            : 'Pendiente de pago';

      tx.update(item.resRef, {
        estado: nextEstado,
        pago_estado: item.pagoEstado,
        anticipo_esperado: item.expectedDep,
        monto_anticipo: item.totalPaidAfter,
        anticipo_pagado: item.totalPaidAfter,
        anticipoPagado: item.totalPaidAfter,
        monto_pagado: item.totalPaidAfter,
        monto_pagado_real: freshMoneyOnRes,
        pagado_con_monedero: nextWalletOnRes,
        saldo_pendiente: item.saldoPendiente,
        metodo_pago_anticipo: freshMoneyOnRes > 0 ? 'combinado' : 'monedero',
        payment_method: freshMoneyOnRes > 0 ? 'Saldo Pase Alfa + Pagos en linea' : 'Saldo Pase Alfa',
        deposit_payment_id: `deposit_${item.resId}`,
        deposit_paid_at: nowDate,
        updatedAt: nowDate,
      });

      if (!item.depSaleExists) {
        tx.set(item.depSaleRef, {
          id: `deposit_${item.resId}`,
          reservationId: item.resId,
          fecha_hora_venta: nowDate,
          fecha_pago: nowDate,
          creado_en: nowDate,
          cliente_id: clientId,
          cliente_nombre: clientFullName,
          local_id: item.resData.local_id || item.resData.locationId || 'default',
          professional_id: item.resData.barbero_id || item.resData.barberoId || null,
          items: Array.isArray(item.resData.items) ? item.resData.items : [],
          subtotal: item.resTotal,
          descuento: { valor: 0, tipo: 'fixed', monto: 0 },
          total: item.resTotal,
          metodo_pago: freshMoneyOnRes > 0 ? 'combinado' : 'monedero',
          pago_monedero: nextWalletOnRes,
          monedero_descontado: true,
          monto_pagado_real: freshMoneyOnRes,
          monto_anticipo: item.totalPaidAfter,
          anticipoPagado: item.totalPaidAfter,
          anticipo_pagado: item.totalPaidAfter,
          monto_pagado: item.totalPaidAfter,
          saldo_pendiente: item.saldoPendiente,
          pago_estado: item.pagoEstado,
          estado: 'completed',
          status: 'completed',
          tipo: 'anticipo',
          tipo_venta: 'anticipo',
          modalidad_pago_online: item.pagoEstado === 'Pagado' ? 'pago_total' : 'anticipo',
          origen: 'app_movil',
          detalle_pago_combinado: {
            efectivo: 0,
            tarjeta: 0,
            transferencia: 0,
            pagos_en_linea: freshMoneyOnRes,
            monedero: nextWalletOnRes,
          },
        });
      } else {
        tx.update(item.depSaleRef, {
          pago_monedero: nextWalletOnRes,
          monedero_descontado: true,
          monto_pagado_real: freshMoneyOnRes,
          monto_anticipo: item.totalPaidAfter,
          anticipoPagado: item.totalPaidAfter,
          anticipo_pagado: item.totalPaidAfter,
          monto_pagado: item.totalPaidAfter,
          saldo_pendiente: item.saldoPendiente,
          pago_estado: item.pagoEstado,
          fecha_pago: nowDate,
          detalle_pago_combinado: {
            ...(item.depSaleData.detalle_pago_combinado || {}),
            monedero: nextWalletOnRes,
          },
        });
      }

      if (nextEstado === 'Confirmado' && !confirmationNotificationInfo && clientPhone.length === 10) {
        confirmationNotificationInfo = {
          cleanPhone: clientPhone,
          clientId,
          clientName: clientFullName,
          resId: item.resId,
          folio: String(item.resData.folio || `VA-${item.resId.slice(-6).toUpperCase()}`),
          fecha: String(item.resData.fecha || ''),
          hora: String(item.resData.hora_inicio || item.resData.hora || ''),
          barberoNombre: String(item.resData.barbero_nombre || 'Barbero Alfa'),
          servicioNombre: String(item.resData.servicio || 'Servicio de Barbería'),
          sucursal: String(item.resData.sucursal || 'VATOS ALFA Barber Shop'),
          paidAmount: item.totalPaidAfter,
          isFull: item.pagoEstado === 'Pagado',
        };
      }

      paidReservationsSummary.push({
        id: item.resId,
        paid: item.totalPaidAfter,
        saldoPendiente: item.saldoPendiente,
        pagoEstado: item.pagoEstado,
        estado: nextEstado,
        remainingDepositToPay: item.remainingDepositToPay,
      });
    }

    resultPayload = {
      totalDeducted: totalToDeduct,
      newBalance,
      isPartial: isPartialOutcome,
      remainingOnlineToPay,
      paidReservations: paidReservationsSummary,
    };
  });

  if (confirmationNotificationInfo) {
    const info: {
      cleanPhone: string;
      clientId: string;
      clientName: string;
      resId: string;
      folio: string;
      fecha: string;
      hora: string;
      barberoNombre: string;
      servicioNombre: string;
      sucursal: string;
      paidAmount: number;
      isFull: boolean;
    } = confirmationNotificationInfo;
    try {
      const msgText =
        `✅ *¡Cita Confirmada con Saldo Pase Alfa!* (${info.folio})\n\n` +
        `📅 *Fecha:* ${info.fecha}\n` +
        `⏰ *Hora:* ${info.hora} hrs\n` +
        `💈 *Servicio:* ${info.servicioNombre}\n` +
        `👤 *Barbero:* ${info.barberoNombre}\n` +
        `💳 *${info.isFull ? 'Liquidado Total' : 'Anticipo Abonado'}:* $${info.paidAmount.toFixed(2)} MXN (Saldo Pase Alfa)\n` +
        `📍 *Sucursal:* ${info.sucursal}`;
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
        .doc(`confirm_wallet_${info.resId}`)
        .set(
          {
            texto: msgText,
            de: 'bot',
            sender: 'bot',
            nombre_remitente: 'Janeth',
            timestamp: new Date(),
            leido: false,
            canal: 'app',
          },
          { merge: true }
        );

      await dispatchClientPushNotification({
        db,
        clientId: info.clientId,
        phone: info.cleanPhone,
        title: info.isFull ? 'Cita Liquidada con Saldo Pase Alfa' : 'Anticipo Confirmado con Saldo Pase Alfa',
        body: `Tu cita (${info.folio}) para ${info.servicioNombre} el ${info.fecha} a las ${info.hora} hrs quedó confirmada por $${info.paidAmount.toFixed(2)} MXN.`,
        type: 'appointment',
        action: 'view_appointment',
        url: 'vatosalfa://citas',
        reservationId: info.resId,
        dedupeKey: `wallet_pay_confirm_${info.resId}`,
      });
    } catch (chatErr) {
      console.warn('[WalletPayReservation] Non-fatal chat confirmation error:', chatErr);
    }
  }

  return (
    resultPayload || {
      totalDeducted: 0,
      newBalance: 0,
      isPartial: false,
      remainingOnlineToPay: 0,
      paidReservations: [],
    }
  );
}
