import { NextRequest, NextResponse } from 'next/server';
import { getAuth, getDb } from '@/lib/firebase-server';
import { checkRateLimit, getRequestIp } from '@/lib/server-auth';
import {
  getClientWalletBalance,
  hasClientLinkedApp,
  normalizeSaldoPaseAlfaConfig,
} from '@/lib/wallet-config';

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

    const db = getDb();
    const paseAlfaSnap = await db.collection('configuracion').doc('pase_alfa').get();
    const paseData = paseAlfaSnap.exists ? paseAlfaSnap.data() || {} : {};
    const cfg = normalizeSaldoPaseAlfaConfig(paseData.saldo_pase_alfa_config);
    const privs = Array.isArray(paseData.privilegios) ? paseData.privilegios : [];
    const saldoPriv = privs.find(
      (p: any) =>
        p?.id === 'saldo_pase_alfa' ||
        String(p?.titulo || '').toLowerCase().includes('saldo pase alfa')
    );

    if (!cfg.activo || (saldoPriv && saldoPriv.activo === false) || !cfg.permitir_pago_citas_app) {
      return NextResponse.json(
        { error: 'El pago de citas con Saldo Pase Alfa no está habilitado actualmente.' },
        { status: 403, headers: CORS_HEADERS }
      );
    }

    let resultPayload: {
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
    } | null = null;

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

      const tokenUid = String(decodedToken.uid || '');
      const tokenEmail = String(decodedToken.email || '').toLowerCase().trim();
      const tokenPhone = String(decodedToken.phone_number || '').replace(/\D/g, '').slice(-10);
      const clientEmail = String(clientData.correo || clientData.email || clientData.correo_app || '')
        .toLowerCase()
        .trim();
      const clientPhone = String(clientData.telefono || '').replace(/\D/g, '').slice(-10);
      const isAnonSession = decodedToken.firebase?.sign_in_provider === 'anonymous';

      const matchesIdentity =
        tokenUid === clientId ||
        (Boolean(clientData.authUid) && tokenUid === String(clientData.authUid)) ||
        (Boolean(tokenEmail) && Boolean(clientEmail) && tokenEmail === clientEmail) ||
        (tokenPhone.length === 10 && tokenPhone === clientPhone) ||
        isAnonSession;

      if (!matchesIdentity) {
        throw new Error('IDENTITY_MISMATCH');
      }

      const prevBalance = getClientWalletBalance(clientData);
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

        if (amountNow <= 0 && !allowPartial) continue;
        if (amountNow <= 0 && allowPartial) continue;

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

      // 1. Descontar Saldo Pase Alfa del perfil del cliente
      tx.update(clientRef, {
        saldo_monedero: newBalance,
        saldoMonedero: newBalance,
        saldo_pase_alfa: newBalance,
      });

      // 2. Registrar movimiento en bitácora del monedero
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

      // 3. Actualizar reserva(s) y documento de anticipo (cero doble ingreso en caja)
      const paidReservationsSummary: {
        id: string;
        paid: number;
        saldoPendiente: number;
        pagoEstado: string;
        estado: string;
        remainingDepositToPay: number;
      }[] = [];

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

    // Enviar comprobante automático de Janeth al chat de la App si la cita quedó Confirmada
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
      } catch (chatErr) {
        console.warn('[WalletPayReservation] Non-fatal chat confirmation error:', chatErr);
      }
    }

    return NextResponse.json(
      {
        success: true,
        ...(resultPayload || {
          totalDeducted: 0,
          newBalance: 0,
          isPartial: false,
          remainingOnlineToPay: 0,
          paidReservations: [],
        }),
      },
      { headers: CORS_HEADERS }
    );
  } catch (err: any) {
    const msg = String(err?.message || '');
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
