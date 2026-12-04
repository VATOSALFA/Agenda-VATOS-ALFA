import crypto from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/firebase-server';
import { FieldValue } from 'firebase-admin/firestore';
import { normalizePhoneForLookup } from '@/lib/phone-utils';
import { checkRateLimit, getRequestIp } from '@/lib/server-auth';
import { calculateTopupBonusCoins, getClientWalletBalance } from '@/lib/wallet-config';
import { dispatchClientPushNotification } from '@/lib/services/push-notifications';

async function getCandidateTokens(db: any): Promise<string[]> {
    const tokens = new Set<string>();
    try {
        const configDoc = await db.collection('configuracion').doc('mercadopago').get();
        if (configDoc.exists) {
            const fsToken = configDoc.data()?.accessToken;
            if (fsToken && typeof fsToken === 'string' && fsToken.trim().length > 10) {
                tokens.add(fsToken.trim());
            }
        }
    } catch (e) {
        console.warn('[MP Webhook] Could not read configuracion/mercadopago:', e);
    }

    const envCandidates = [
        process.env.MP_WEB_ACCESS_TOKEN,
        process.env.MERCADO_PAGO_ACCESS_TOKEN,
        process.env.MP_ACCESS_TOKEN,
        process.env.MP_TERMINAL_ACCESS_TOKEN,
    ];
    for (const tok of envCandidates) {
        if (tok && tok.trim().length > 10) {
            tokens.add(tok.trim());
        }
    }

    return Array.from(tokens);
}

async function resolveOrCreateBookingClient(db: any, rawClient: any): Promise<{
    clientId: string;
    clientName: string;
    clientPhone: string;
    clientEmail: string;
}> {
    const name = String(rawClient?.name || rawClient?.nombre || '').trim();
    const lastName = String(rawClient?.lastName || rawClient?.apellido || '').trim();
    const fullName = [name, lastName].filter(Boolean).join(' ').trim() || 'Cliente Web';
    const rawPhoneStr = String(rawClient?.phone || rawClient?.telefono || '').trim();
    const phoneLookup = normalizePhoneForLookup(rawPhoneStr);
    const cleanPhone = phoneLookup.primary || rawPhoneStr.replace(/\D/g, '').slice(-10);
    const email = String(rawClient?.email || rawClient?.correo || '').trim();

    if (rawClient?.id && typeof rawClient.id === 'string' && rawClient.id !== 'unknown' && rawClient.id !== 'guest') {
        return {
            clientId: rawClient.id,
            clientName: fullName,
            clientPhone: cleanPhone,
            clientEmail: email,
        };
    }

    try {
        const clientsRef = db.collection('clientes');
        let existingDoc: any = null;

        if (email && email.includes('@')) {
            let snap = await clientsRef.where('correo', '==', email).limit(1).get();
            if (!snap.empty) {
                existingDoc = snap.docs[0];
            } else {
                snap = await clientsRef.where('email', '==', email).limit(1).get();
                if (!snap.empty) existingDoc = snap.docs[0];
            }
        }

        if (!existingDoc && phoneLookup.variants.length > 0) {
            for (const variant of phoneLookup.variants) {
                const snap = await clientsRef.where('telefono', '==', variant).limit(1).get();
                if (!snap.empty) {
                    existingDoc = snap.docs[0];
                    break;
                }
            }
        }

        if (existingDoc) {
            const cData = existingDoc.data() || {};
            const dbName = [cData.nombre, cData.apellido].filter(Boolean).join(' ').trim() || fullName;
            return {
                clientId: existingDoc.id,
                clientName: dbName,
                clientPhone: cData.telefono || cleanPhone,
                clientEmail: cData.correo || cData.email || email,
            };
        }

        if (cleanPhone || email || name) {
            const newClientRef = await clientsRef.add({
                nombre: name || 'Cliente',
                apellido: lastName || '',
                telefono: cleanPhone,
                correo: email,
                fecha_nacimiento: rawClient?.birthday || null,
                notas: rawClient?.notes || '',
                creado_en: FieldValue.serverTimestamp(),
                origen: 'web_publica',
            });
            return {
                clientId: newClientRef.id,
                clientName: fullName,
                clientPhone: cleanPhone,
                clientEmail: email,
            };
        }
    } catch (err) {
        console.warn('[MP Webhook] Error resolving client in clientes collection:', err);
    }

    return {
        clientId: 'unknown',
        clientName: fullName,
        clientPhone: cleanPhone,
        clientEmail: email,
    };
}

async function processApprovedPayment(
    db: any,
    paymentInfo: any,
    external_reference: string,
    body?: any
) {
    const { status, transaction_amount } = paymentInfo;
    const paid = Number(transaction_amount || 0);
    const paidAtDate = paymentInfo.date_approved ? new Date(paymentInfo.date_approved) : new Date();

    // SECURITY: Leer booking_json exclusivamente de la metadata autoritativa de Mercado Pago (jamás del body HTTP no firmado)
    const bookingJson = paymentInfo.metadata?.booking_json;
    let parsedBookingsArray: any[] = [];
    let resolvedClient = {
        clientId: 'unknown',
        clientName: 'Cliente Web',
        clientPhone: '',
        clientEmail: '',
    };
    const resolvedBarberNames: Record<string, string> = {};

    if (bookingJson) {
        try {
            const bookingsData = JSON.parse(bookingJson);
            parsedBookingsArray = Array.isArray(bookingsData) ? bookingsData : [bookingsData];
        } catch (jsonError) {
            console.error('[Next.js] Failed to parse booking_json:', jsonError);
        }
    }

    // Fallback: Check mp_checkout_drafts in Firestore if metadata.booking_json was missing or stripped by MP Wallet/SPEI
    if (parsedBookingsArray.length === 0 && external_reference) {
        try {
            const draftDoc = await db.collection('mp_checkout_drafts').doc(external_reference).get();
            if (draftDoc.exists) {
                const draftData = draftDoc.data() || {};
                if (Array.isArray(draftData.bookingData) && draftData.bookingData.length > 0) {
                    parsedBookingsArray = draftData.bookingData;
                }
            }
        } catch (draftReadErr) {
            console.warn('[MP Webhook] Could not read mp_checkout_drafts fallback:', draftReadErr);
        }
    }

    if (parsedBookingsArray.length > 0) {
        try {
            if (parsedBookingsArray[0]?.client) {
                resolvedClient = await resolveOrCreateBookingClient(db, parsedBookingsArray[0].client);
            }
            const proIds = Array.from(
                new Set(
                    parsedBookingsArray
                        .map((b: any) => b?.barbero_id || b?.professionalId)
                        .filter(Boolean)
                )
            ) as string[];
            for (const pId of proIds) {
                try {
                    const pDoc = await db.collection('profesionales').doc(pId).get();
                    if (pDoc.exists) {
                        const pData = pDoc.data() || {};
                        resolvedBarberNames[pId] = pData.publicName || pData.name || '';
                    }
                } catch (_) {}
            }
        } catch (resolveErr) {
            console.error('[Next.js] Error resolving client/barber from booking data:', resolveErr);
        }
    }

    const mpPaymentIdStr = paymentInfo?.id ? String(paymentInfo.id) : '';
    const processedRef = mpPaymentIdStr
        ? db.collection('mp_processed_payments').doc(mpPaymentIdStr)
        : null;

    let txOutcome: string = 'processed';
    let postCommitTopupPush: { clientId: string; paid: number; bonusCoins: number } | null = null;

    await db.runTransaction(async (t: any) => {
        // ============================================================
        // 1. PRE-READ ALL DOCUMENTS FIRST (Firestore Transaction Rule)
        // ============================================================
        const isOnlineTopup = Boolean(
            String(external_reference || '').startsWith('topup_') ||
            paymentInfo?.metadata?.payment_purpose === 'recarga_monedero'
        );
        const recargaRef = isOnlineTopup
            ? db.collection('recargas_monedero').doc(external_reference)
            : null;
        const paseAlfaCfgRef = isOnlineTopup
            ? db.collection('configuracion').doc('pase_alfa')
            : null;

        const reservaRef = db.collection('reservas').doc(external_reference);
        const saleRef = db.collection('ventas').doc(external_reference);
        const depSaleRef = !isOnlineTopup ? db.collection('ventas').doc(`deposit_${external_reference}`) : null;

        const [reservaDoc, saleDoc, depSaleDoc, processedSnap, recargaDoc, paseAlfaCfgDoc] = await Promise.all([
            t.get(reservaRef),
            t.get(saleRef),
            depSaleRef ? t.get(depSaleRef) : Promise.resolve(null),
            processedRef ? t.get(processedRef) : Promise.resolve(null),
            recargaRef ? t.get(recargaRef) : Promise.resolve(null),
            paseAlfaCfgRef ? t.get(paseAlfaCfgRef) : Promise.resolve(null),
        ]);

        if (processedSnap && processedSnap.exists) {
            const boundRef = processedSnap.data()?.external_reference;
            if (boundRef && boundRef !== external_reference) {
                throw new Error(`REPLAY_DETECTED:${mpPaymentIdStr}:${boundRef}`);
            }
            // Self-healing: si el pago quedó marcado como procesado pero no se creó ni la reserva ni la venta (ni recarga), permitir recuperación
            const hasPersistedOutcome = isOnlineTopup
                ? Boolean(recargaDoc?.exists && recargaDoc.data()?.acreditado === true)
                : Boolean(reservaDoc.exists || saleDoc.exists);
            if (hasPersistedOutcome) {
                txOutcome = 'already_processed';
                return;
            }
            console.warn(`[Next.js] Self-healing orphaned mp_processed_payments/${mpPaymentIdStr} for ${external_reference}`);
        }

        let topupClientRef: any = null;
        let topupClientDoc: any = null;
        if (isOnlineTopup) {
            const recData = recargaDoc && recargaDoc.exists ? recargaDoc.data() || {} : {};
            const targetCid = String(
                recData.cliente_id ||
                paymentInfo?.metadata?.client_id ||
                ''
            ).trim();
            if (targetCid) {
                topupClientRef = db.collection('clientes').doc(targetCid);
                topupClientDoc = await t.get(topupClientRef);
            }
        }

        let linkedReservaRef: any = null;
        let linkedReservaDoc: any = null;
        let saleClientRef: any = null;
        let saleClientDoc: any = null;
        let siblingSalesSnap: any = null;
        let sameDayCancelCheckSnap: any = null;
        let latePayClientRef: any = null;
        let latePayClientDoc: any = null;

        let groupSiblingDocs: { id: string; ref: any; doc: any }[] = [];
        if (!isOnlineTopup && reservaDoc.exists) {
            const rData = reservaDoc.data() || {};
            const isAutoExpiredCancelled =
                rData.estado === 'Cancelado' &&
                Boolean(rData.cancelada_automaticamente || /tiempo|tolerancia|expir/i.test(String(rData.motivo_cancelacion || '')));
            if (isAutoExpiredCancelled && rData.fecha) {
                sameDayCancelCheckSnap = await t.get(db.collection('reservas').where('fecha', '==', rData.fecha));
                if (rData.cliente_id) {
                    latePayClientRef = db.collection('clientes').doc(String(rData.cliente_id));
                    latePayClientDoc = await t.get(latePayClientRef);
                }
            }
            const gIds: string[] = Array.isArray(rData.grupo_reservas_ids)
                ? Array.from(new Set(rData.grupo_reservas_ids.map((id: any) => String(id || '').trim()).filter((id: string) => id && id !== external_reference)))
                : [];
            if (gIds.length > 0) {
                const snaps = await Promise.all(
                    gIds.map(async (gid) => {
                        const ref = db.collection('reservas').doc(gid);
                        const dSnap = await t.get(ref);
                        return { id: gid, ref, doc: dSnap };
                    })
                );
                groupSiblingDocs = snaps.filter((s) => s.doc.exists);
            }
        }

        if (!reservaDoc.exists && saleDoc.exists) {
            const sData = saleDoc.data() || {};
            if (sData?.reservationId) {
                linkedReservaRef = db.collection('reservas').doc(sData.reservationId);
                linkedReservaDoc = await t.get(linkedReservaRef);
                if (sData?.tipo_venta !== 'extra_estacion') {
                    siblingSalesSnap = await t.get(
                        db.collection('ventas').where('reservationId', '==', sData.reservationId)
                    );
                }
            }
            const hasWalletInvolvement =
                sData?.tipo_venta === 'recarga_monedero' ||
                Number(sData?.pago_monedero || sData?.detalle_pago_combinado?.monedero || 0) > 0;
            if (hasWalletInvolvement && sData?.cliente_id) {
                saleClientRef = db.collection('clientes').doc(String(sData.cliente_id));
                saleClientDoc = await t.get(saleClientRef);
            }
        }

        const bookingRefsAndDocs: { booking: any; targetId: string; resRef: any; resDoc: any }[] = [];

        if (!isOnlineTopup && parsedBookingsArray.length > 0) {
            for (let i = 0; i < parsedBookingsArray.length; i++) {
                const booking = parsedBookingsArray[i];
                let targetId = booking.id;
                if (!targetId) {
                    targetId = (i === 0) ? external_reference : db.collection('reservas').doc().id;
                }
                const resRef = db.collection('reservas').doc(targetId);
                const resDoc = (targetId === external_reference) ? reservaDoc : await t.get(resRef);
                bookingRefsAndDocs.push({ booking, targetId, resRef, resDoc });
            }
        }

        // ============================================================
        // 2. PERFORM WRITES (No t.get() allowed below this point)
        // ============================================================
        if (isOnlineTopup) {
            const recData = recargaDoc && recargaDoc.exists ? recargaDoc.data() || {} : {};
            const existingSaleData = saleDoc.exists ? saleDoc.data() || {} : {};
            if (recData.acreditado === true || existingSaleData.monedero_acreditado === true) {
                txOutcome = 'already_processed';
                return;
            }
            if (!topupClientRef || !topupClientDoc || !topupClientDoc.exists || paid <= 0) {
                console.error(`[Next.js] Invalid online wallet top-up state for ${external_reference} (paid=${paid}).`);
                return;
            }

            if (processedRef) {
                t.set(processedRef, {
                    payment_id: mpPaymentIdStr,
                    external_reference,
                    amount: paid,
                    purpose: 'recarga_monedero',
                    processed_at: new Date(),
                });
            }

            const cData = topupClientDoc.data() || {};
            const targetClientId = topupClientDoc.id;
            const clientFullName =
                String(recData.cliente_nombre || '').trim() ||
                [cData.nombre, cData.apellido].filter(Boolean).join(' ').trim() ||
                'Cliente App';
            const resolvedLocalId = String(
                recData.local_id ||
                paymentInfo?.metadata?.local_id ||
                cData.local_preferido ||
                cData.local_id ||
                'default'
            );

            // SECURITY: Recalcular SIEMPRE el bono promocional en servidor contra configuracion/pase_alfa
            const rawCfg = paseAlfaCfgDoc && paseAlfaCfgDoc.exists
                ? paseAlfaCfgDoc.data()?.saldo_pase_alfa_config
                : null;
            const bonusCoins = calculateTopupBonusCoins(paid, rawCfg).bonusCoins;

            const prevBalance = getClientWalletBalance(cData);
            const newBalance = Math.round((prevBalance + paid) * 100) / 100;
            const prevCoins = Number(
                cData.alfaCoins ??
                cData.alfa_coins ??
                cData.puntosLealtad ??
                cData.puntos_lealtad ??
                cData.puntos ??
                0
            );
            const newCoins = prevCoins + bonusCoins;

            t.update(topupClientRef, {
                saldo_monedero: newBalance,
                saldoMonedero: newBalance,
                saldo_pase_alfa: newBalance,
                total_recargado_monedero: Math.round((Number(cData.total_recargado_monedero || 0) + paid) * 100) / 100,
                ultima_recarga_monedero: paidAtDate,
                ...(bonusCoins > 0
                    ? {
                        puntos: newCoins,
                        alfaCoins: newCoins,
                        alfa_coins: newCoins,
                        puntosLealtad: newCoins,
                        puntos_lealtad: newCoins,
                    }
                    : {}),
                recompensa_pendiente: {
                    id: `rw_${external_reference}`,
                    fecha: paidAtDate.toISOString(),
                    tipo_recompensa: 'recarga_saldo',
                    monto_recargado: paid,
                    saldo_nuevo: newBalance,
                    coins_ganadas: bonusCoins,
                    total_coins: newCoins,
                    visto: false,
                },
            });

            if (recargaRef) {
                t.set(
                    recargaRef,
                    {
                        id: external_reference,
                        cliente_id: targetClientId,
                        cliente_nombre: clientFullName,
                        monto: paid,
                        monto_pagado: paid,
                        bono_alfa_coins: bonusCoins,
                        local_id: resolvedLocalId,
                        metodo_pago: 'mercadopago',
                        estado: 'aprobada',
                        acreditado: true,
                        mercado_pago_id: String(paymentInfo.id),
                        fecha_pago: paidAtDate,
                    },
                    { merge: true }
                );
            }

            const movRef = db.collection('movimientos_monedero').doc(`mov_${external_reference}`);
            t.set(movRef, {
                id: `mov_${external_reference}`,
                cliente_id: targetClientId,
                cliente_nombre: clientFullName,
                tipo: 'recarga',
                es_abono: true,
                monto: paid,
                saldo_anterior: prevBalance,
                saldo_nuevo: newBalance,
                bono_alfa_coins: bonusCoins,
                metodo_pago: 'mercadopago',
                referencia_id: external_reference,
                local_id: resolvedLocalId,
                concepto: bonusCoins > 0
                    ? `Recarga en línea Saldo Pase Alfa (+${bonusCoins} Alfa Coins)`
                    : 'Recarga en línea Saldo Pase Alfa',
                creado_por_id: 'app_mercadopago',
                creado_por_nombre: 'App Móvil (Mercado Pago)',
                fecha: paidAtDate,
            });

            t.set(
                saleRef,
                {
                    id: external_reference,
                    tipo: 'recarga_monedero',
                    tipo_venta: 'recarga_monedero',
                    fecha_hora_venta: paidAtDate,
                    fecha_pago: paidAtDate,
                    creado_en: paidAtDate,
                    cliente_id: targetClientId,
                    cliente_nombre: clientFullName,
                    local_id: resolvedLocalId,
                    metodo_pago: 'mercadopago',
                    pago_estado: 'Pagado',
                    estado: 'completed',
                    status: 'completed',
                    origen: 'app_movil',
                    subtotal: paid,
                    descuento: { valor: 0, tipo: 'fixed', monto: 0 },
                    total: paid,
                    monto_pagado_real: paid,
                    monto_pagado: paid,
                    saldo_pendiente: 0,
                    propina: 0,
                    bono_recarga_coins: bonusCoins,
                    monedero_acreditado: true,
                    mercado_pago_id: String(paymentInfo.id),
                    mercado_pago_status: 'approved',
                    detalle_pago_combinado: {
                        efectivo: 0,
                        tarjeta: 0,
                        transferencia: 0,
                        pagos_en_linea: paid,
                        monedero: 0,
                    },
                    items: [
                        {
                            id: 'recarga_saldo_pase_alfa',
                            nombre: bonusCoins > 0
                                ? `Recarga Saldo Pase Alfa (+${bonusCoins} Alfa Coins)`
                                : 'Recarga Saldo Pase Alfa',
                            tipo: 'recarga_monedero',
                            barbero_id: null,
                            precio_unitario: paid,
                            cantidad: 1,
                            subtotal: paid,
                            descuento: { valor: 0, tipo: 'fixed', monto: 0 },
                        },
                    ],
                    lealtad_aplicada: {
                        aplicado: true,
                        fecha_aplicacion: paidAtDate.toISOString(),
                        cliente_id: targetClientId,
                        coins_ganados_venta: 0,
                        coins_canjeados_venta: 0,
                        descuento_coins_monto: 0,
                        sellos_sumados: 0,
                        corte_gratis_10_otorgado: false,
                        sellos_consumidos: 0,
                        visitas_pase_alfa_sumadas: 0,
                        consumo_real_sumado: 0,
                        is_wallet_topup: true,
                        topup_amount: paid,
                        topup_bonus_coins: bonusCoins,
                    },
                },
                { merge: true }
            );

            postCommitTopupPush = { clientId: targetClientId, paid, bonusCoins };
            console.log(`[Next.js] Wallet top-up ${external_reference} accredited ($${paid} MXN, +${bonusCoins} coins) to client ${targetClientId}.`);
            return;
        }

        if (processedRef) {
            t.set(processedRef, {
                payment_id: mpPaymentIdStr,
                external_reference,
                amount: paid,
                processed_at: new Date(),
            });
        }

        const determinePaymentStatus = (total: number, paidAmt: number) => {
            if (total > 0 && paidAmt >= total * 0.99) return 'Pagado';
            return 'deposit_paid';
        };

        // Helper to normalize a booking payload into the complete Agenda schema
        const buildAgendaReservationFields = (booking: any, targetId: string, bTotal: number, bPaid: number, bSaldo: number) => {
            const proId = booking.barbero_id || booking.professionalId || '';
            const fechaStr = booking.fecha || booking.date || '';
            const horaInicioStr = booking.hora_inicio || booking.time || '';
            const horaFinStr = booking.hora_fin || booking.endTime || '';
            const duracionMin = Number(booking.duracion || booking.duration || 30);
            const locId = booking.local_id || booking.locationId || 'default';
            const servicioTitle =
                booking.servicio ||
                (Array.isArray(booking.serviceNames) && booking.serviceNames.length > 0
                    ? booking.serviceNames.join(', ')
                    : (Array.isArray(booking.items) && booking.items.length > 0
                        ? booking.items.map((it: any) => it.nombre || it.servicio).filter(Boolean).join(', ')
                        : 'Servicio'));
            const cId = booking.cliente_id || resolvedClient.clientId || 'unknown';
            const cName =
                booking.cliente_nombre ||
                resolvedClient.clientName ||
                [booking.client?.name, booking.client?.lastName].filter(Boolean).join(' ').trim() ||
                'Cliente Web';
            const cPhone = booking.cliente_telefono || resolvedClient.clientPhone || booking.client?.phone || '';

            const normalizedItems = Array.isArray(booking.items) && booking.items.length > 0
                ? booking.items.map((it: any) => ({
                    ...it,
                    nombre: it.nombre || it.servicio || 'Servicio',
                    servicio: it.servicio || it.nombre || 'Servicio',
                    barbero_id: it.barbero_id || proId,
                }))
                : (booking.serviceNames || []).map((sName: string, idx: number) => ({
                    id: booking.serviceIds?.[idx] || `srv_${idx}`,
                    nombre: sName,
                    servicio: sName,
                    precio: Number(booking.servicePrices?.[idx] || bTotal || 0),
                    duracion: duracionMin,
                    barbero_id: proId,
                    professional_lock: booking.professional_lock !== undefined ? Boolean(booking.professional_lock) : true,
                    tipo: 'servicio',
                }));

            return {
                id: targetId,
                cliente_id: cId,
                cliente_nombre: cName,
                cliente_telefono: cPhone,
                client: {
                    ...(booking.client || {}),
                    id: cId,
                    name: booking.client?.name || cName,
                    phone: cPhone,
                    email: booking.client?.email || resolvedClient.clientEmail || '',
                },
                barbero_id: proId,
                profesionalId: proId,
                professionalId: proId,
                barbero_nombre: resolvedBarberNames[proId] || booking.barbero_nombre || '',
                professional_lock: booking.professional_lock !== undefined ? Boolean(booking.professional_lock) : true,
                fecha: fechaStr,
                date: fechaStr,
                hora_inicio: horaInicioStr,
                time: horaInicioStr,
                hora_fin: horaFinStr,
                endTime: horaFinStr,
                duracion: duracionMin,
                duration: duracionMin,
                servicio: servicioTitle,
                serviceIds: booking.serviceIds || [],
                serviceNames: booking.serviceNames || [servicioTitle],
                items: normalizedItems,
                local_id: locId,
                locationId: locId,
                total: bTotal,
                precio: bTotal,
                totalAmount: bTotal,
                anticipo_esperado: bPaid,
                monto_pagado: bPaid,
                monto_anticipo: bPaid,
                monto_pagado_real: bPaid,
                anticipo_pagado: bPaid,
                anticipoPagado: bPaid,
                saldo_pendiente: bSaldo,
                requiere_pago_anticipado: bPaid > 0,
                estado: 'Confirmado',
                pago_estado: determinePaymentStatus(bTotal, bPaid),
                origen: booking.origen || booking.canal_reserva || 'web_publica',
                canal_reserva: booking.canal_reserva || 'web_publica',
                metodo_pago_anticipo: 'mercadopago',
                payment_method: 'Pagos en linea',
                deposit_payment_id: targetId || external_reference || String(paymentInfo.id),
                mercado_pago_id: String(paymentInfo.id),
                deposit_paid_at: paidAtDate,
            };
        };

        // CASE A: Reservation Exists Directly Under external_reference
        if (reservaDoc.exists) {
            const data = reservaDoc.data() || {};
            const isAutoExpiredCancelled =
                data.estado === 'Cancelado' &&
                Boolean(data.cancelada_automaticamente || /tiempo|tolerancia|expir/i.test(String(data.motivo_cancelacion || '')));

            if (isAutoExpiredCancelled && sameDayCancelCheckSnap && !sameDayCancelCheckSnap.empty) {
                const proId = data.barbero_id || data.profesionalId;
                const rStart = String(data.hora_inicio || data.time || '');
                const rEnd = String(data.hora_fin || data.endTime || '');
                const slotOccupiedByOther = sameDayCancelCheckSnap.docs.some((otherDoc: any) => {
                    if (otherDoc.id === reservaDoc.id) return false;
                    const o = otherDoc.data() || {};
                    if (/cancelad|no asiste/i.test(String(o.estado || ''))) return false;
                    const sameBarber =
                        o.barbero_id === proId ||
                        o.profesionalId === proId ||
                        (Array.isArray(o.items) && o.items.some((it: any) => it?.barbero_id === proId));
                    const oStart = String(o.hora_inicio || o.time || '');
                    const oEnd = String(o.hora_fin || o.endTime || '');
                    return sameBarber && rStart && rEnd && oStart && oEnd && rStart < oEnd && rEnd > oStart;
                });

                if (slotOccupiedByOther) {
                    if (latePayClientRef && latePayClientDoc && latePayClientDoc.exists && paid > 0) {
                        const lc = latePayClientDoc.data() || {};
                        const prevBal = getClientWalletBalance(lc);
                        const nextBal = Math.round((prevBal + paid) * 100) / 100;
                        t.update(latePayClientRef, {
                            saldo_monedero: nextBal,
                            saldoMonedero: nextBal,
                            saldo_pase_alfa: nextBal,
                        });
                        const movLateRef = db.collection('movimientos_monedero').doc(`mov_late_${external_reference}`);
                        t.set(movLateRef, {
                            id: `mov_late_${external_reference}`,
                            cliente_id: latePayClientDoc.id,
                            cliente_nombre: [lc.nombre, lc.apellido].filter(Boolean).join(' ').trim() || data.cliente_nombre || 'Cliente',
                            tipo: 'abono_pago_tardio_conflicto',
                            es_abono: true,
                            monto: paid,
                            saldo_anterior: prevBal,
                            saldo_nuevo: nextBal,
                            metodo_pago: 'mercadopago',
                            referencia_id: external_reference,
                            local_id: data.local_id || 'default',
                            concepto: `Abono automático a Saldo Pase Alfa por pago recibido fuera de tolerancia (${data.fecha} ${rStart}, horario ya ocupado)`,
                            creado_por_id: 'system_webhook',
                            creado_por_nombre: 'Webhook Mercado Pago',
                            fecha: paidAtDate,
                        });
                    }
                    t.update(reservaRef, {
                        cancelada_pago_tardio_conflicto: true,
                        mercado_pago_id: String(paymentInfo.id),
                        pago_tardio_acreditado_a_monedero: Boolean(latePayClientDoc?.exists),
                        updatedAt: paidAtDate,
                    });
                    const alertRef = db.collection('audit_logs').doc();
                    t.set(alertRef, {
                        action: 'PAGO_TARDIO_CITA_EXPIRADA_CONFLICTO',
                        details: `Pago MP #${paymentInfo.id} ($${paid} MXN) recibido para cita expirada ${external_reference} (${data.fecha} ${rStart}), pero el horario ya fue ocupado. Monto abonado al Saldo Pase Alfa del cliente para evitar sobreventa.`,
                        severity: 'warning',
                        entityId: external_reference,
                        timestamp: paidAtDate,
                    });
                    return;
                }
            }

            const itemsSum = Array.isArray(data.items)
                ? data.items.reduce((acc: number, it: any) => acc + (Number(it.precio || it.price || 0) * (Number(it.cantidad) || 1)), 0)
                : 0;
            const singleTotal = Number(data.totalAmount || data.precio || data.total || itemsSum || 0);
            const hasGroupSiblings = groupSiblingDocs.length > 0;
            const siblingsTotalSum = groupSiblingDocs.reduce((acc, s) => {
                const sd = s.doc.data() || {};
                const sItemsSum = Array.isArray(sd.items)
                    ? sd.items.reduce((a: number, it: any) => a + (Number(it.precio || it.price || 0) * (Number(it.cantidad) || 1)), 0)
                    : 0;
                return acc + Number(sd.totalAmount || sd.precio || sd.total || sItemsSum || 0);
            }, 0);
            const total = hasGroupSiblings
                ? Math.max(Number(data.total_grupo || 0), singleTotal + siblingsTotalSum)
                : singleTotal;
            const realTotal = total > 0 ? total : paid;
            const prevWalletPaid = Math.max(0, Number(data.pagado_con_monedero || 0));
            const prevPaid = (data.mercado_pago_id && String(data.mercado_pago_id) === String(paymentInfo.id))
                ? prevWalletPaid
                : Number(data.anticipo_pagado || data.anticipoPagado || 0);
            const totalPaidNow = Math.round((prevPaid + paid) * 100) / 100;
            const freshOnlinePaid = Math.max(0, Math.round((totalPaidNow - prevWalletPaid) * 100) / 100);
            const expectedDeposit = hasGroupSiblings
                ? Number(data.monto_anticipo_grupo || data.anticipo_esperado || 0)
                : Number(data.anticipo_esperado || 0);
            const meetsDeposit = expectedDeposit <= 0 || totalPaidNow + 1 >= expectedDeposit;
            const newPaymentStatus = meetsDeposit
                ? determinePaymentStatus(realTotal, totalPaidNow)
                : 'partial_payment';
            const saldoPendiente = newPaymentStatus === 'Pagado' ? 0 : Math.max(0, Math.round((realTotal - totalPaidNow) * 100) / 100);

            const primarySharePaid = hasGroupSiblings && realTotal > 0
                ? Math.min(singleTotal, Math.round((totalPaidNow * (singleTotal / realTotal)) * 100) / 100)
                : totalPaidNow;
            const primarySaldo = newPaymentStatus === 'Pagado'
                ? 0
                : Math.max(0, Math.round((singleTotal - primarySharePaid) * 100) / 100);
            const primaryOnlineShare = hasGroupSiblings
                ? Math.max(0, Math.round((primarySharePaid - prevWalletPaid) * 100) / 100)
                : freshOnlinePaid;

            // Ensure Spanish Agenda fields exist even if document was previously created with English keys
            const backfillFields = buildAgendaReservationFields(
                data,
                external_reference,
                hasGroupSiblings ? singleTotal : realTotal,
                primarySharePaid,
                hasGroupSiblings ? primarySaldo : saldoPendiente
            );
            const targetDepositSaleRef = depSaleDoc?.exists && depSaleRef ? depSaleRef : saleRef;
            const targetDepositSaleExists = Boolean(depSaleDoc?.exists || saleDoc.exists);
            const targetDepositSaleData = (depSaleDoc?.exists ? depSaleDoc.data() : saleDoc.data()) || {};

            t.update(reservaRef, {
                ...backfillFields,
                monto_pagado_real: primaryOnlineShare,
                ...(prevWalletPaid > 0 ? {
                    pagado_con_monedero: prevWalletPaid,
                    metodo_pago_anticipo: 'combinado',
                    payment_method: 'Saldo Pase Alfa + Pagos en linea',
                    deposit_payment_id: depSaleDoc?.exists ? `deposit_${external_reference}` : external_reference,
                } : {}),
                pago_estado: newPaymentStatus,
                estado: (data.estado === 'Asiste' || data.estado === 'Completado')
                    ? data.estado
                    : (meetsDeposit ? 'Confirmado' : 'Pendiente de pago'),
                updatedAt: paidAtDate,
            });

            // Sincronizar también todas las citas hermanas de grupos "Por Separado"
            if (hasGroupSiblings) {
                for (const sib of groupSiblingDocs) {
                    const sd = sib.doc.data() || {};
                    const sibItemsSum = Array.isArray(sd.items)
                        ? sd.items.reduce((a: number, it: any) => a + (Number(it.precio || it.price || 0) * (Number(it.cantidad) || 1)), 0)
                        : 0;
                    const sibTotal = Number(sd.totalAmount || sd.precio || sd.total || sibItemsSum || 0);
                    const sibWallet = Math.max(0, Number(sd.pagado_con_monedero || 0));
                    const sibSharePaid = newPaymentStatus === 'Pagado'
                        ? sibTotal
                        : (realTotal > 0 ? Math.min(sibTotal, Math.round((totalPaidNow * (sibTotal / realTotal)) * 100) / 100) : 0);
                    const sibOnline = Math.max(0, Math.round((sibSharePaid - sibWallet) * 100) / 100);
                    const sibSaldo = newPaymentStatus === 'Pagado' ? 0 : Math.max(0, Math.round((sibTotal - sibSharePaid) * 100) / 100);
                    t.update(sib.ref, {
                        pago_estado: newPaymentStatus,
                        estado: (sd.estado === 'Asiste' || sd.estado === 'Completado')
                            ? sd.estado
                            : (meetsDeposit ? 'Confirmado' : 'Pendiente de pago'),
                        anticipo_pagado: sibSharePaid,
                        anticipoPagado: sibSharePaid,
                        monto_anticipo: sibSharePaid,
                        monto_pagado: sibSharePaid,
                        monto_pagado_real: sibOnline,
                        saldo_pendiente: sibSaldo,
                        deposit_payment_id: String(paymentInfo.id),
                        mercado_pago_id: String(paymentInfo.id),
                        deposit_paid_at: paidAtDate,
                        updatedAt: paidAtDate,
                    });
                }
            }

            if (!targetDepositSaleExists) {
                t.set(targetDepositSaleRef, {
                    id: targetDepositSaleRef.id,
                    reservationId: external_reference,
                    fecha_hora_venta: paidAtDate,
                    fecha_pago: paidAtDate,
                    total: realTotal,
                    subtotal: realTotal,
                    descuento: { valor: 0, tipo: 'fixed', monto: 0 },
                    metodo_pago: prevWalletPaid > 0 ? 'combinado' : 'mercadopago',
                    ...(prevWalletPaid > 0 ? { pago_monedero: prevWalletPaid, monedero_descontado: true } : {}),
                    monto_pagado_real: freshOnlinePaid,
                    monto_anticipo: totalPaidNow,
                    anticipoPagado: totalPaidNow,
                    anticipo_pagado: totalPaidNow,
                    monto_pagado: totalPaidNow,
                    saldo_pendiente: saldoPendiente,
                    items: backfillFields.items,
                    cliente_id: backfillFields.cliente_id,
                    cliente_nombre: backfillFields.cliente_nombre,
                    client: {
                        id: backfillFields.cliente_id,
                        nombre: backfillFields.cliente_nombre,
                        telefono: backfillFields.cliente_telefono,
                    },
                    local_id: backfillFields.local_id,
                    professional_id: backfillFields.barbero_id || null,
                    estado: 'completed',
                    status: 'completed',
                    pago_estado: newPaymentStatus === 'Pagado' ? 'Pagado' : (meetsDeposit ? 'deposit_paid' : 'partial_payment'),
                    tipo: 'anticipo',
                    tipo_venta: 'anticipo',
                    modalidad_pago_online: newPaymentStatus === 'Pagado' ? 'pago_total' : 'anticipo',
                    origen: backfillFields.origen,
                    mercado_pago_id: String(paymentInfo.id),
                    mercado_pago_status: 'approved',
                    detalle_pago_combinado: {
                        efectivo: 0,
                        tarjeta: 0,
                        transferencia: 0,
                        pagos_en_linea: freshOnlinePaid,
                        ...(prevWalletPaid > 0 ? { monedero: prevWalletPaid } : {}),
                    },
                });
            } else if (targetDepositSaleData.pago_estado !== 'Pagado') {
                t.update(targetDepositSaleRef, {
                    reservationId: external_reference,
                    cliente_id: backfillFields.cliente_id,
                    cliente_nombre: backfillFields.cliente_nombre,
                    professional_id: backfillFields.barbero_id || null,
                    metodo_pago: prevWalletPaid > 0 ? 'combinado' : 'mercadopago',
                    ...(prevWalletPaid > 0 ? { pago_monedero: prevWalletPaid, monedero_descontado: true } : {}),
                    pago_estado: newPaymentStatus === 'Pagado' ? 'Pagado' : (meetsDeposit ? 'deposit_paid' : 'partial_payment'),
                    mercado_pago_status: 'approved',
                    mercado_pago_id: String(paymentInfo.id),
                    monto_pagado_real: freshOnlinePaid,
                    monto_anticipo: totalPaidNow,
                    anticipoPagado: totalPaidNow,
                    anticipo_pagado: totalPaidNow,
                    monto_pagado: totalPaidNow,
                    saldo_pendiente: saldoPendiente,
                    fecha_pago: paidAtDate,
                    detalle_pago_combinado: {
                        efectivo: 0,
                        tarjeta: 0,
                        transferencia: 0,
                        pagos_en_linea: freshOnlinePaid,
                        ...(prevWalletPaid > 0 ? { monedero: prevWalletPaid } : {}),
                    },
                });
            }

            console.log(`[Next.js] Reservation ${external_reference} updated with advance payment ($${paid} MXN, total=${totalPaidNow}, status: ${newPaymentStatus}).`);
            return;
        }

        // CASE B: Reservation Created from Metadata (Online Web Booking with Advance Payment)
        if (bookingRefsAndDocs.length > 0) {
            console.log(`[Next.js] Creating/updating reservation(s) from metadata for Ref ${external_reference}`);
            const paidAmount = paid;
            let remainingToDistribute = paidAmount;

            const bookingTotals = bookingRefsAndDocs.map(({ booking }) => {
                const itemsSum = Array.isArray(booking.items)
                    ? booking.items.reduce((acc: number, it: any) => acc + (Number(it.precio || it.price || 0) * (Number(it.cantidad) || 1)), 0)
                    : 0;
                return Number(booking.totalAmount || booking.total || booking.precio || itemsSum || 0);
            });
            const sumAllBookingsTotal = bookingTotals.reduce((acc, v) => acc + v, 0);
            const isFullMultiPayment = sumAllBookingsTotal > 0 && paidAmount >= sumAllBookingsTotal * 0.99;

            for (let i = 0; i < bookingRefsAndDocs.length; i++) {
                const { booking, targetId, resRef, resDoc } = bookingRefsAndDocs[i];
                const bTotal = bookingTotals[i] || Number(booking.total || 0);
                let bPaid = 0;
                if (bookingRefsAndDocs.length === 1) {
                    bPaid = paidAmount;
                } else if (isFullMultiPayment) {
                    bPaid = bTotal;
                } else if (i === bookingRefsAndDocs.length - 1) {
                    bPaid = Math.max(0, remainingToDistribute);
                } else {
                    const expectedItemDue = Number(booking.amountDue || 0);
                    const targetAlloc = expectedItemDue > 0 ? expectedItemDue : Math.min(bTotal, remainingToDistribute);
                    bPaid = Math.max(0, Math.min(remainingToDistribute, targetAlloc));
                }
                remainingToDistribute = Math.max(0, Math.round((remainingToDistribute - bPaid) * 100) / 100);
                const bSaldo = Math.max(0, bTotal - bPaid);
                const expectedDue = Number(booking.amountDue || 0) > 0
                    ? Number(booking.amountDue)
                    : (bTotal > 0 ? Math.min(bTotal, Math.max(50, Math.round(bTotal * 0.5))) : paidAmount);
                const meetsBookingDue = bTotal > 0 ? bPaid + 1 >= expectedDue : false;

                const agendaFields = buildAgendaReservationFields(booking, targetId, bTotal, bPaid, bSaldo);
                const resolvedBookingEstado = meetsBookingDue ? 'Confirmado' : 'Pendiente de pago';
                const resolvedPagoEstado = meetsBookingDue
                    ? determinePaymentStatus(bTotal, bPaid)
                    : 'partial_payment';

                if (resDoc.exists) {
                    const existingData = resDoc.data() || {};
                    t.update(resRef, {
                        ...agendaFields,
                        pago_estado: resolvedPagoEstado,
                        estado: (existingData.estado === 'Asiste' || existingData.estado === 'Completado')
                            ? existingData.estado
                            : resolvedBookingEstado,
                        updatedAt: paidAtDate,
                    });
                } else {
                    t.set(resRef, {
                        ...booking,
                        ...agendaFields,
                        pago_estado: resolvedPagoEstado,
                        estado: resolvedBookingEstado,
                        creado_en: paidAtDate,
                        createdAt: paidAtDate,
                        updatedAt: paidAtDate,
                    });
                }
            }

            const primaryBooking = bookingRefsAndDocs[0]?.booking || {};
            const primaryResId = bookingRefsAndDocs[0]?.targetId || external_reference;
            const primaryProId = primaryBooking.barbero_id || primaryBooking.professionalId || null;
            const primaryLocalId = primaryBooking.local_id || primaryBooking.locationId || 'default';

            const allItems = parsedBookingsArray.flatMap((b: any) => {
                if (Array.isArray(b.items) && b.items.length > 0) {
                    return b.items.map((it: any, idx: number) => ({
                        id: it.id || it.servicio_id || b.serviceIds?.[idx] || `srv_${idx}`,
                        nombre: it.nombre || it.servicio || 'Servicio',
                        precio: Number(it.precio || it.price || 0),
                        precio_unitario: Number(it.precio || it.price || 0),
                        cantidad: Number(it.cantidad || 1),
                        subtotal: Number(it.precio || it.price || 0) * Number(it.cantidad || 1),
                        tipo: it.tipo || 'servicio',
                        barbero_id: it.barbero_id || b.professionalId || b.barbero_id || null,
                    }));
                }
                return (b.serviceNames || []).map((name: string, idx: number) => {
                    const price = Number(b.servicePrices?.[idx] || 0);
                    return {
                        id: b.serviceIds?.[idx] || `srv_${idx}`,
                        nombre: name,
                        precio: price,
                        precio_unitario: price,
                        cantidad: 1,
                        subtotal: price,
                        tipo: 'servicio',
                        barbero_id: b.professionalId || b.barbero_id || null,
                    };
                });
            });

            const itemsTotal = allItems.reduce((sum: number, item: any) => sum + (Number(item.subtotal || item.precio) || 0), 0);
            const realTotal = itemsTotal > 0 ? itemsTotal : Number(primaryBooking.totalAmount || primaryBooking.total || paidAmount || 0);
            const saldoPendiente = Math.max(0, realTotal - paidAmount);
            const pagoEstado = determinePaymentStatus(realTotal, paidAmount);

            if (!saleDoc.exists) {
                t.set(saleRef, {
                    id: external_reference,
                    reservationId: primaryResId,
                    fecha_hora_venta: paidAtDate,
                    fecha_pago: paidAtDate,
                    total: realTotal,
                    subtotal: realTotal,
                    descuento: { valor: 0, tipo: 'fixed', monto: 0 },
                    metodo_pago: 'mercadopago',
                    monto_pagado_real: paidAmount,
                    monto_anticipo: paidAmount,
                    anticipoPagado: paidAmount,
                    anticipo_pagado: paidAmount,
                    monto_pagado: paidAmount,
                    saldo_pendiente: saldoPendiente,
                    items: allItems,
                    cliente_id: resolvedClient.clientId,
                    cliente_nombre: resolvedClient.clientName,
                    client: {
                        id: resolvedClient.clientId,
                        nombre: resolvedClient.clientName,
                        telefono: resolvedClient.clientPhone,
                        correo: resolvedClient.clientEmail,
                    },
                    local_id: primaryLocalId,
                    professional_id: primaryProId,
                    estado: 'completed',
                    status: 'completed',
                    pago_estado: pagoEstado,
                    tipo: 'anticipo',
                    tipo_venta: 'anticipo',
                    modalidad_pago_online: pagoEstado === 'Pagado' ? 'pago_total' : 'anticipo',
                    origen: 'web_publica',
                    mercado_pago_id: String(paymentInfo.id),
                    mercado_pago_status: 'approved',
                    detalle_pago_combinado: {
                        efectivo: 0,
                        tarjeta: 0,
                        transferencia: 0,
                        pagos_en_linea: paidAmount,
                    },
                });
            } else {
                t.update(saleRef, {
                    reservationId: primaryResId,
                    cliente_id: resolvedClient.clientId,
                    cliente_nombre: resolvedClient.clientName,
                    professional_id: primaryProId,
                    pago_estado: pagoEstado,
                    mercado_pago_status: 'approved',
                    mercado_pago_id: String(paymentInfo.id),
                    monto_pagado_real: paidAmount,
                    monto_anticipo: paidAmount,
                    anticipoPagado: paidAmount,
                    anticipo_pagado: paidAmount,
                    monto_pagado: paidAmount,
                    saldo_pendiente: saldoPendiente,
                    fecha_pago: paidAtDate,
                    detalle_pago_combinado: {
                        efectivo: 0,
                        tarjeta: 0,
                        transferencia: 0,
                        pagos_en_linea: paidAmount,
                    },
                });
            }
            return;
        }

        // CASE C: Direct Sale (Venta) Update
        if (saleDoc.exists) {
            const ventaData = saleDoc.data() || {};
            if (ventaData.pago_estado === 'Pagado') return;

            // Subcase C1: Recarga de Saldo Pase Alfa cobrada en Terminal Point en sucursal
            if (ventaData.tipo_venta === 'recarga_monedero') {
                const topupPaid = paid;
                const bonusCoins = Math.max(0, Math.floor(Number(ventaData.bono_recarga_coins || 0)));

                t.update(saleRef, {
                    pago_estado: 'Pagado',
                    mercado_pago_status: status,
                    mercado_pago_id: String(paymentInfo.id),
                    subtotal: topupPaid,
                    total: topupPaid,
                    monto_pagado_real: topupPaid,
                    monto_pagado: topupPaid,
                    monto_cobrado_terminal: topupPaid,
                    saldo_pendiente: 0,
                    propina: 0,
                    monedero_acreditado: true,
                    fecha_pago: paidAtDate,
                    detalle_pago_combinado: {
                        efectivo: 0,
                        tarjeta: topupPaid,
                        transferencia: 0,
                        pagos_en_linea: 0,
                        monedero: 0,
                    },
                    lealtad_aplicada: {
                        aplicado: true,
                        fecha_aplicacion: paidAtDate.toISOString(),
                        cliente_id: String(ventaData.cliente_id || ''),
                        coins_ganados_venta: 0,
                        coins_canjeados_venta: 0,
                        descuento_coins_monto: 0,
                        sellos_sumados: 0,
                        corte_gratis_10_otorgado: false,
                        sellos_consumidos: 0,
                        visitas_pase_alfa_sumadas: 0,
                        consumo_real_sumado: 0,
                        is_wallet_topup: true,
                        topup_amount: topupPaid,
                        topup_bonus_coins: bonusCoins,
                    },
                });

                if (!ventaData.monedero_acreditado && saleClientRef && saleClientDoc && saleClientDoc.exists) {
                    const cData = saleClientDoc.data() || {};
                    const prevBalance = getClientWalletBalance(cData);
                    const newBalance = Math.round((prevBalance + topupPaid) * 100) / 100;
                    const prevCoins = Number(
                        cData.alfaCoins ??
                        cData.alfa_coins ??
                        cData.puntosLealtad ??
                        cData.puntos_lealtad ??
                        cData.puntos ??
                        0
                    );
                    const newCoins = prevCoins + bonusCoins;
                    const clientFullName =
                        String(ventaData.cliente_nombre || '').trim() ||
                        [cData.nombre, cData.apellido].filter(Boolean).join(' ').trim();

                    t.update(saleClientRef, {
                        saldo_monedero: newBalance,
                        saldoMonedero: newBalance,
                        saldo_pase_alfa: newBalance,
                        total_recargado_monedero: Math.round((Number(cData.total_recargado_monedero || 0) + topupPaid) * 100) / 100,
                        ultima_recarga_monedero: paidAtDate,
                        ...(bonusCoins > 0
                            ? {
                                puntos: newCoins,
                                alfaCoins: newCoins,
                                alfa_coins: newCoins,
                                puntosLealtad: newCoins,
                                puntos_lealtad: newCoins,
                            }
                            : {}),
                        recompensa_pendiente: {
                            id: `rw_${external_reference}`,
                            fecha: paidAtDate.toISOString(),
                            tipo_recompensa: 'recarga_saldo',
                            monto_recargado: topupPaid,
                            saldo_nuevo: newBalance,
                            coins_ganadas: bonusCoins,
                            total_coins: newCoins,
                            visto: false,
                        },
                    });

                    const movRef = db.collection('movimientos_monedero').doc(`mov_${external_reference}`);
                    t.set(movRef, {
                        id: `mov_${external_reference}`,
                        cliente_id: saleClientDoc.id,
                        cliente_nombre: clientFullName,
                        tipo: 'recarga',
                        es_abono: true,
                        monto: topupPaid,
                        saldo_anterior: prevBalance,
                        saldo_nuevo: newBalance,
                        bono_alfa_coins: bonusCoins,
                        metodo_pago: 'tarjeta',
                        referencia_id: external_reference,
                        local_id: ventaData.local_id || 'default',
                        concepto: bonusCoins > 0
                            ? `Recarga en sucursal (Terminal Point, +${bonusCoins} Alfa Coins)`
                            : 'Recarga en sucursal (Terminal Point)',
                        creado_por_id: ventaData.creado_por_id || 'terminal_point',
                        creado_por_nombre: ventaData.creado_por_nombre || 'Recepción (Terminal Point)',
                        fecha: paidAtDate,
                    });
                }
                console.log(`[Next.js] Terminal Wallet Top-Up ${external_reference} accredited ($${topupPaid} MXN, +${bonusCoins} coins).`);
                return;
            }

            const isDepositSale = Boolean(
                ventaData.tipo_venta === 'anticipo' ||
                String(external_reference).startsWith('deposit_')
            );
            const montoOriginal = Number(ventaData.total || 0);
            const montoPagado = paid;
            const anticipoPrevio = isDepositSale
                ? 0
                : Number(ventaData.anticipoPagado || ventaData.anticipo_pagado || ventaData.monto_anticipo || 0);
            const descuentoCoins = Number(ventaData.descuento_alfacoins || 0);
            const pagoMonedero = isDepositSale
                ? 0
                : Number(ventaData.pago_monedero || ventaData.detalle_pago_combinado?.monedero || 0);
            const isCombined = ventaData.metodo_pago === 'combinado';

            const montoBaseEsperado = isDepositSale
                ? Number(ventaData.anticipo_esperado || montoOriginal || 0)
                : isCombined
                    ? Number(ventaData.detalle_pago_combinado?.tarjeta || ventaData.pago_tarjeta || 0)
                    : Math.max(0, montoOriginal - anticipoPrevio - descuentoCoins - pagoMonedero);

            const propinaTerminal = (!isDepositSale && montoPagado > montoBaseEsperado)
                ? parseFloat((montoPagado - montoBaseEsperado).toFixed(2))
                : 0;
            const propinaPrevia = Number(ventaData.propina) || 0;
            const propina = propinaTerminal > 0 ? propinaTerminal : propinaPrevia;

            const montoVentaSinPropina = isDepositSale
                ? montoPagado
                : isCombined
                    ? Math.max(0, montoOriginal - anticipoPrevio - descuentoCoins - pagoMonedero)
                    : Math.max(0, Math.min(montoBaseEsperado, parseFloat((montoPagado - propina).toFixed(2))));

            const targetFullPayThreshold = isDepositSale ? montoOriginal : montoBaseEsperado;
            const isFullPay = targetFullPayThreshold === 0 || (targetFullPayThreshold > 0 && montoPagado >= (targetFullPayThreshold * 0.99));
            const saldoPendiente = isFullPay
                ? 0
                : Math.max(0, (isDepositSale ? montoOriginal : montoBaseEsperado) - montoVentaSinPropina);

            let propinaDetalles = ventaData.propina_detalles;
            if (propina > 0 && (!Array.isArray(propinaDetalles) || propinaDetalles.length === 0) && Array.isArray(ventaData.items)) {
                const uniqueBarberos = Array.from(new Set(ventaData.items.map((i: any) => i.barbero_id).filter(Boolean)));
                if (uniqueBarberos.length > 0) {
                    const splitAmt = parseFloat((propina / uniqueBarberos.length).toFixed(2));
                    propinaDetalles = uniqueBarberos.map(bId => ({
                        barbero_id: bId,
                        monto: splitAmt
                    }));
                }
            }

            let didDeductWalletNow = false;
            if (isFullPay && pagoMonedero > 0 && !ventaData.monedero_descontado && saleClientRef && saleClientDoc && saleClientDoc.exists) {
                const cData = saleClientDoc.data() || {};
                const prevWallet = getClientWalletBalance(cData);
                const nextWallet = Math.max(0, Math.round((prevWallet - pagoMonedero) * 100) / 100);
                t.update(saleClientRef, {
                    saldo_monedero: nextWallet,
                    saldoMonedero: nextWallet,
                    saldo_pase_alfa: nextWallet,
                });
                const movSpendRef = db.collection('movimientos_monedero').doc(`mov_spend_${external_reference}`);
                t.set(movSpendRef, {
                    id: `mov_spend_${external_reference}`,
                    cliente_id: saleClientDoc.id,
                    cliente_nombre: [cData.nombre, cData.apellido].filter(Boolean).join(' ').trim() || ventaData.cliente_nombre || '',
                    tipo: 'consumo_venta',
                    es_abono: false,
                    monto: pagoMonedero,
                    saldo_anterior: prevWallet,
                    saldo_nuevo: nextWallet,
                    metodo_pago: 'monedero',
                    referencia_id: external_reference,
                    local_id: ventaData.local_id || 'default',
                    concepto: 'Pago combinado con Saldo Pase Alfa + Terminal Point',
                    creado_por_id: ventaData.creado_por_id || 'terminal_point',
                    creado_por_nombre: ventaData.creado_por_nombre || 'Recepción',
                    fecha: paidAtDate,
                });
                didDeductWalletNow = true;
            }

            t.update(saleRef, {
                pago_estado: isFullPay ? 'Pagado' : 'deposit_paid',
                mercado_pago_status: status,
                mercado_pago_id: String(paymentInfo.id),
                monto_pagado_real: montoVentaSinPropina,
                monto_cobrado_terminal: montoPagado,
                monto_anticipo: isDepositSale ? montoPagado : (ventaData.monto_anticipo || anticipoPrevio || 0),
                anticipoPagado: isDepositSale ? montoPagado : (ventaData.anticipoPagado || anticipoPrevio || 0),
                anticipo_pagado: isDepositSale ? montoPagado : (ventaData.anticipo_pagado || anticipoPrevio || 0),
                monto_pagado: montoVentaSinPropina,
                saldo_pendiente: saldoPendiente,
                propina: propina,
                ...(didDeductWalletNow ? { monedero_descontado: true } : {}),
                ...(propinaDetalles ? { propina_detalles: propinaDetalles } : {}),
                fecha_pago: paidAtDate,
            });

            // Absorber anticipo previo si esta venta liquida en Terminal Point el saldo completo de la cita
            if (!isDepositSale && isFullPay && ventaData.tipo_venta !== 'extra_estacion' && siblingSalesSnap && !siblingSalesSnap.empty) {
                for (const sDoc of siblingSalesSnap.docs) {
                    if (sDoc.id === external_reference) continue;
                    const sData = sDoc.data() || {};
                    const isSiblingDeposit = Boolean(
                        sData.tipo_venta === 'anticipo' ||
                        sDoc.id.startsWith('deposit_') ||
                        sData.pago_estado === 'deposit_paid'
                    );
                    if (isSiblingDeposit && !sData.absorbed_in_sale_id) {
                        t.update(sDoc.ref, {
                            saldo_pendiente: 0,
                            status: 'completed',
                            absorbed_in_sale_id: external_reference,
                        });
                    }
                }
            }

            if (linkedReservaRef && linkedReservaDoc && linkedReservaDoc.exists) {
                const existingResData = linkedReservaDoc.data() || {};
                const isExtraEstacionSale = ventaData.tipo_venta === 'extra_estacion';
                const isKioscoCheckinSale = ventaData.origen_cobro === 'kiosco' || ventaData.origen === 'kiosco';
                if (isDepositSale) {
                    t.update(linkedReservaRef, {
                        pago_estado: isFullPay ? 'Pagado' : 'deposit_paid',
                        estado: (existingResData.estado === 'Asiste' || existingResData.estado === 'Completado') ? existingResData.estado : 'Confirmado',
                        saldo_pendiente: saldoPendiente,
                        anticipo_pagado: montoPagado,
                        anticipoPagado: montoPagado,
                        monto_anticipo: montoPagado,
                        monto_pagado: montoPagado,
                        monto_pagado_real: montoPagado,
                        metodo_pago_anticipo: 'mercadopago',
                        deposit_payment_id: external_reference || String(paymentInfo.id),
                        mercado_pago_id: String(paymentInfo.id),
                        deposit_paid_at: paidAtDate,
                    });
                } else if (!isExtraEstacionSale) {
                    const nextEstado = isKioscoCheckinSale
                        ? ((existingResData.estado === 'Asiste' || existingResData.estado === 'Completado' || existingResData.estado === 'En atención') ? existingResData.estado : 'En espera')
                        : (isFullPay ? 'Asiste' : ((existingResData.estado === 'Asiste' || existingResData.estado === 'Completado') ? existingResData.estado : 'Confirmado'));
                    t.update(linkedReservaRef, {
                        pago_estado: isFullPay ? 'Pagado' : 'deposit_paid',
                        estado: nextEstado,
                        saldo_pendiente: saldoPendiente,
                        monto_pagado: isFullPay ? montoOriginal : (anticipoPrevio + montoVentaSinPropina),
                        monto_pagado_real: isFullPay ? montoOriginal : (anticipoPrevio + montoVentaSinPropina),
                    });
                }
            }
            console.log(`[Next.js] Venta ${external_reference} updated (saleAmt=${montoVentaSinPropina}, tip=${propina}).`);
        }
    });

        if (txOutcome === 'already_processed') {
            console.log(`[Next.js] Payment ${mpPaymentIdStr} already processed atomically for ${external_reference}.`);
            return 'already_processed';
        }

        if (postCommitTopupPush) {
            const topupInfo = postCommitTopupPush as { clientId: string; paid: number; bonusCoins: number };
            await dispatchClientPushNotification({
                db,
                clientId: topupInfo.clientId,
                title: 'Saldo Pase Alfa Acreditado',
                body: topupInfo.bonusCoins > 0
                    ? `Se abonaron $${topupInfo.paid.toFixed(2)} MXN a tu Saldo Pase Alfa y +${topupInfo.bonusCoins} Alfa Coins de bono.`
                    : `Se abonaron $${topupInfo.paid.toFixed(2)} MXN a tu Saldo Pase Alfa. ¡Ya puedes usarlo en tus citas!`,
                type: 'wallet',
                action: 'view_wallet',
                url: 'vatosalfa://pase-alfa',
                saleId: external_reference,
                dedupeKey: `mp_topup_${external_reference}`,
            });
            return;
        }

        // Si la reserva provino del chatbot, notificar automáticamente en el chat del cliente y enviar Push a App Móvil
    try {
        const resDoc = await db.collection('reservas').doc(external_reference).get();
        if (resDoc.exists) {
            const resData = resDoc.data()!;
            const timeStr = resData.hora_inicio ? ` a las ${resData.hora_inicio}` : '';

            await dispatchClientPushNotification({
                db,
                clientId: resData.cliente_id || null,
                phone: resData.cliente_telefono || null,
                title: 'Pago Confirmado • VATOS ALFA',
                body: `Recibimos tu pago de $${paid.toFixed(2)} MXN vía Mercado Pago. Tu cita para el ${resData.fecha || ''}${timeStr} quedó confirmada.`,
                type: 'appointment',
                action: 'view_appointment',
                url: 'vatosalfa://citas',
                reservationId: external_reference,
                dedupeKey: `mp_res_confirm_${mpPaymentIdStr || external_reference}`,
            });
            if ((resData.canal_reserva === 'chatbot' || resData.origen === 'chatbot') && (resData.cliente_telefono || resData.conversation_id)) {
                let targetConv: any = null;
                if (resData.conversation_id) {
                    const directConv = await db.collection('conversaciones').doc(String(resData.conversation_id)).get();
                    if (directConv.exists) targetConv = directConv;
                }
                if (!targetConv && resData.cliente_id && resData.cliente_id !== 'unknown') {
                    const byClientSnap = await db
                        .collection('conversaciones')
                        .where('cliente_id', '==', resData.cliente_id)
                        .limit(1)
                        .get();
                    if (!byClientSnap.empty) targetConv = byClientSnap.docs[0];
                }
                if (!targetConv && resData.cliente_telefono) {
                    const phoneInfo = normalizePhoneForLookup(resData.cliente_telefono);
                    const variants = Array.from(new Set([
                        resData.cliente_telefono,
                        ...phoneInfo.variants,
                    ].filter(Boolean))).slice(0, 10);
                    if (variants.length > 0) {
                        const byPhoneSnap = await db
                            .collection('conversaciones')
                            .where('cliente_telefono', 'in', variants)
                            .limit(1)
                            .get();
                        if (!byPhoneSnap.empty) targetConv = byPhoneSnap.docs[0];
                    }
                    if (!targetConv && phoneInfo.primary) {
                        const byDocId = await db.collection('conversaciones').doc(phoneInfo.primary).get();
                        if (byDocId.exists) targetConv = byDocId;
                    }
                }

                if (targetConv) {
                    const timeStr = resData.hora_inicio ? ` a las ${resData.hora_inicio}` : '';
                    const msgRef = targetConv.ref.collection('mensajes').doc();
                    const notifText = `💳 ¡Anticipo de $${paid} MXN recibido con éxito vía Mercado Pago! Tu cita para el ${resData.fecha}${timeStr} ha quedado 100% confirmada. ¡Te esperamos en VATOS ALFA!`;
                    await msgRef.set({
                        id: msgRef.id,
                        conversation_id: targetConv.id,
                        de: 'sistema',
                        texto: notifText,
                        timestamp: new Date(),
                        tipo: 'sistema',
                    });
                    await targetConv.ref.update({
                        ultimo_mensaje: notifText,
                        fecha_ultimo_mensaje: new Date(),
                    });
                }
            }
        }
    } catch (chatNotifErr) {
        console.error('[Next.js] Error sending chat notification for advance payment:', chatNotifErr);
    }
}

export async function GET(req: NextRequest) {
    try {
        const ip = await getRequestIp();
        const rl = checkRateLimit(`mp_verify:${ip}`, 20, 60_000);
        if (!rl.allowed) {
            return NextResponse.json(
                { verified: false, error: 'Too many requests' },
                { status: 429 }
            );
        }

        const url = new URL(req.url);
        const reservationId = String(url.searchParams.get('reservationId') || '').trim();
        if (!reservationId || !/^[a-zA-Z0-9_-]{6,64}$/.test(reservationId)) {
            return NextResponse.json({ error: 'Invalid reservationId' }, { status: 400 });
        }

        const db = getDb();

        const buildPublicReservationSummary = async (resId: string, rData: any) => {
            let barberPublicName = String(rData.barbero_nombre || '').trim();
            const proId = rData.barbero_id || rData.professionalId || rData.items?.[0]?.barbero_id;
            if (proId) {
                try {
                    const pDoc = await db.collection('profesionales').doc(String(proId)).get();
                    if (pDoc.exists) {
                        const pd = pDoc.data() || {};
                        barberPublicName = pd.publicName || pd.name || barberPublicName;
                    }
                } catch (_) {}
            }
            let localName = 'VATOS ALFA Barber Shop';
            if (rData.local_id && rData.local_id !== 'default') {
                try {
                    const lDoc = await db.collection('locales').doc(String(rData.local_id)).get();
                    if (lDoc.exists) {
                        localName = lDoc.data()?.name || localName;
                    }
                } catch (_) {}
            }
            const servicio =
                rData.servicio ||
                (Array.isArray(rData.items) && rData.items.length > 0
                    ? rData.items.map((it: any) => it.nombre || it.servicio).filter(Boolean).join(', ')
                    : 'Servicio de Barbería');
            return {
                id: resId,
                fecha: rData.fecha || rData.date || '',
                hora_inicio: rData.hora_inicio || rData.time || '',
                servicio,
                barbero_nombre: barberPublicName || 'Profesional',
                local_nombre: localName,
                total: Number(rData.precio || rData.total || rData.totalAmount || 0),
                anticipo_pagado: Number(rData.anticipo_pagado || rData.anticipoPagado || rData.monto_pagado || 0),
                saldo_pendiente: Number(rData.saldo_pendiente ?? 0),
                pago_estado: rData.pago_estado || '',
                estado: rData.estado || 'Confirmado',
            };
        };

        // 1. Fast check: Is the reservation already created & confirmed in Firestore?
        try {
            const existingRes = await db.collection('reservas').doc(reservationId).get();
            if (existingRes.exists) {
                const rData = existingRes.data() || {};
                const isPaid =
                    rData.pago_estado === 'deposit_paid' ||
                    rData.pago_estado === 'Pagado' ||
                    Number(rData.anticipo_pagado || rData.monto_pagado || 0) > 0;
                if (isPaid && rData.fecha) {
                    const summary = await buildPublicReservationSummary(existingRes.id, rData);
                    return NextResponse.json({
                        verified: true,
                        reservationId: existingRes.id,
                        amount: rData.anticipo_pagado || rData.monto_pagado,
                        status: 'approved',
                        reservation: summary,
                    });
                }
            }
        } catch (_) {}

        // 2. Active check against Mercado Pago API
        const candidateTokens = await getCandidateTokens(db);
        if (candidateTokens.length === 0) {
            return NextResponse.json({ verified: false, reason: 'no_tokens' });
        }

        for (const token of candidateTokens) {
            const searchRes = await fetch(
                `https://api.mercadopago.com/v1/payments/search?external_reference=${encodeURIComponent(reservationId)}&sort=date_created&criteria=desc`,
                { headers: { Authorization: `Bearer ${token}` } }
            );
            if (!searchRes.ok) continue;

            const searchData = await searchRes.json();
            const approvedPayment = searchData.results?.find((p: any) => p.status === 'approved');
            if (approvedPayment) {
                await processApprovedPayment(db, approvedPayment, reservationId);
                let summary: any = null;
                try {
                    const createdRes = await db.collection('reservas').doc(reservationId).get();
                    if (createdRes.exists) {
                        summary = await buildPublicReservationSummary(createdRes.id, createdRes.data() || {});
                    }
                } catch (_) {}
                return NextResponse.json({
                    verified: true,
                    reservationId,
                    amount: approvedPayment.transaction_amount,
                    status: 'approved',
                    ...(summary ? { reservation: summary } : {}),
                });
            }
        }

        return NextResponse.json({ verified: false });
    } catch (error: any) {
        console.error('[Next.js] GET Verify Payment Error:', error);
        return NextResponse.json({ verified: false, error: 'Error verifying payment' }, { status: 500 });
    }
}

export async function POST(req: NextRequest) {
    console.log("========== [Next.js] MERCADO PAGO WEBHOOK RECEIVED ==========");

    try {
        const url = new URL(req.url);
        const queryId = url.searchParams.get('data.id') || url.searchParams.get('id');
        const queryTopic = url.searchParams.get('topic') || url.searchParams.get('type');

        const body = await req.json().catch(() => ({}));
        const dataId = queryId || body?.data?.id || body?.id;
        const topic = queryTopic || body?.type || 'unknown';

        if (!dataId || !/^\d{4,30}$/.test(String(dataId).trim())) {
            console.warn("[Next.js] Missing or malformed ID in webhook:", dataId);
            return NextResponse.json({ error: "Bad Request: Invalid ID" }, { status: 400 });
        }

        const cleanDataId = String(dataId).trim();
        console.log(`[Next.js] Topic: ${topic}, ID: ${cleanDataId}`);

        if (cleanDataId === "123456" && process.env.NODE_ENV !== 'production') {
            console.log("[Next.js] Test simulation detected. Returning OK.");
            return NextResponse.json({ status: "OK" });
        }

        // Validar firma HMAC y ventana anti-replay ANTES de cualquier lectura de BD o API externa
        const webhookSecrets = [
            process.env.MP_WEB_WEBHOOK_SECRET?.trim(),
            process.env.MP_WEBHOOK_SECRET?.trim(),
            process.env.MERCADO_PAGO_WEBHOOK_SECRET?.trim(),
            process.env.MP_TERMINAL_WEBHOOK_SECRET?.trim(),
        ].filter((s): s is string => Boolean(s));

        if (webhookSecrets.length === 0) {
            if (process.env.NODE_ENV === 'production') {
                console.error('[Next.js] Webhook secrets not configured in production.');
                return NextResponse.json({ error: 'Webhook secret not configured' }, { status: 500 });
            }
        } else {
            const xSignature = req.headers.get('x-signature') || '';
            const xRequestId = req.headers.get('x-request-id') || '';
            const sigParts = xSignature.split(',');
            let ts = '';
            let v1 = '';
            for (const part of sigParts) {
                const [k, val] = part.split('=').map((s) => s.trim());
                if (k === 'ts') ts = val || '';
                if (k === 'v1') v1 = val || '';
            }
            if (!ts || !v1 || !xRequestId || !/^[0-9a-f]+$/i.test(v1) || !/^\d{10,16}$/.test(ts)) {
                console.warn('[Next.js] Webhook missing/malformed x-signature headers; proceeding to authoritative MP API check.');
            } else {
                const rawTsNum = Number(ts);
                const tsMs = rawTsNum > 1e12 ? rawTsNum : rawTsNum * 1000;
                if (!Number.isFinite(tsMs) || Math.abs(Date.now() - tsMs) > 15 * 60 * 1000) {
                    console.warn('[Next.js] Webhook timestamp outside 15m window; proceeding to authoritative MP API check.');
                }

                const candidateManifests = queryId
                    ? [`id:${String(queryId).trim().toLowerCase()};request-id:${xRequestId};ts:${ts};`]
                    : [
                        `request-id:${xRequestId};ts:${ts};`,
                        `id:${cleanDataId.toLowerCase()};request-id:${xRequestId};ts:${ts};`,
                    ];
                const receivedBuf = Buffer.from(v1, 'hex');
                const validSig = webhookSecrets.some((sec) => {
                    return candidateManifests.some((manifest) => {
                        const expectedHex = crypto.createHmac('sha256', sec).update(manifest).digest('hex');
                        const expectedBuf = Buffer.from(expectedHex, 'hex');
                        return expectedBuf.length === receivedBuf.length && crypto.timingSafeEqual(expectedBuf, receivedBuf);
                    });
                });
                if (!validSig) {
                    console.warn('[Next.js] Webhook HMAC signature mismatch; proceeding to authoritative MP API check.');
                }
            }
        }

        const db = getDb();
        const candidateTokens = await getCandidateTokens(db);
        let paymentInfo: any = null;

        for (const token of candidateTokens) {
            const paymentRes = await fetch(`https://api.mercadopago.com/v1/payments/${encodeURIComponent(cleanDataId)}`, {
                headers: { 'Authorization': `Bearer ${token}` }
            });

            if (paymentRes.ok) {
                paymentInfo = await paymentRes.json();
                break;
            } else {
                const orderRes = await fetch(`https://api.mercadopago.com/merchant_orders/${encodeURIComponent(cleanDataId)}`, {
                    headers: { 'Authorization': `Bearer ${token}` }
                });

                if (orderRes.ok) {
                    const orderInfo = await orderRes.json();
                    const approvedPayment = orderInfo.payments?.find((p: any) => p.status === 'approved');
                    if (approvedPayment) {
                        const fullPayRes = await fetch(`https://api.mercadopago.com/v1/payments/${encodeURIComponent(String(approvedPayment.id))}`, {
                            headers: { 'Authorization': `Bearer ${token}` }
                        }).catch(() => null);
                        if (fullPayRes && fullPayRes.ok) {
                            paymentInfo = await fullPayRes.json();
                            if (!paymentInfo.external_reference && orderInfo.external_reference) {
                                paymentInfo.external_reference = orderInfo.external_reference;
                            }
                        } else {
                            paymentInfo = {
                                id: approvedPayment.id,
                                external_reference: orderInfo.external_reference,
                                status: 'approved',
                                transaction_amount: approvedPayment.transaction_amount
                            };
                        }
                        break;
                    }
                }
            }
        }

        // SECURITY: Usar EXCLUSIVAMENTE external_reference devuelto por la API de Mercado Pago (nunca body)
        const external_reference = paymentInfo?.external_reference;

        if (!paymentInfo || paymentInfo.status !== 'approved' || !external_reference) {
            console.error(`[Next.js] Could not verify/process payment ${cleanDataId}`);
            return NextResponse.json({ status: "OK (Ignored)" });
        }

        console.log(`[Next.js] API Check: Status=${paymentInfo.status}, Ref=${external_reference}, Amount=${paymentInfo.transaction_amount}`);

        try {
            const procResult = await processApprovedPayment(db, paymentInfo, external_reference, body);
            if (procResult === 'already_processed') {
                return NextResponse.json({ status: "OK (Already processed)" });
            }
        } catch (procErr: any) {
            if (String(procErr?.message || '').startsWith('REPLAY_DETECTED:')) {
                console.error(`[Next.js] ${procErr.message}`);
                return NextResponse.json({ error: 'Replay detected' }, { status: 403 });
            }
            throw procErr;
        }

        return NextResponse.json({ status: "OK" });

    } catch (error: any) {
        console.error('[Next.js] Webhook Error:', error);
        return NextResponse.json({ error: 'Internal webhook error' }, { status: 500 });
    }
}
