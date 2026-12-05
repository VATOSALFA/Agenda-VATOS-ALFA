import { MercadoPagoConfig, Preference } from 'mercadopago';
import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/firebase-server';
import { checkRateLimit, getRequestIp, verifyStaffAccess } from '@/lib/server-auth';

let cachedMpToken: { token: string; expiresAt: number } | null = null;

export async function POST(req: NextRequest) {
    try {
        const ip = await getRequestIp();
        const rl = checkRateLimit(`mp_pref:${ip}`, 15, 60_000);
        if (!rl.allowed) {
            return NextResponse.json(
                { error: `Demasiadas solicitudes de pago. Intenta en ${rl.retryAfterSec}s.` },
                { status: 429 }
            );
        }

        const body = await req.json();
        const { items = [], payer = {} } = body || {};

        const db = getDb();
        let reservationId = body?.reservationId ? String(body.reservationId).trim() : '';
        if (reservationId && (!/^[a-zA-Z0-9_-]{4,64}$/.test(reservationId) || reservationId.startsWith('topup_'))) {
            return NextResponse.json({ error: 'Identificador de reserva inválido.' }, { status: 400 });
        }

        const bookingList = Array.isArray(body?.bookingData)
            ? body.bookingData.map((b: any) => ({ ...b }))
            : (body?.bookingData ? [{ ...body.bookingData }] : []);

        if (!reservationId) {
            const newRef = db.collection('reservas').doc();
            reservationId = newRef.id;
        }

        // Verificar si ya existe reserva en Firestore (evita sobrescribir borradores ya pagados o confirmados)
        const existingResDoc = await db.collection('reservas').doc(reservationId).get();
        const existingResData = existingResDoc.exists ? existingResDoc.data() || {} : null;
        if (existingResData && (existingResData.pago_estado === 'Pagado' || existingResData.estado === 'Cancelado')) {
            return NextResponse.json(
                { error: 'Esta reserva ya se encuentra pagada o cancelada.' },
                { status: 400 }
            );
        }

        // Initialize Mercado Pago (prioritize in-memory cache -> dynamic Firestore config -> env)
        let accessToken = cachedMpToken && Date.now() < cachedMpToken.expiresAt ? cachedMpToken.token : '';
        if (!accessToken) {
            try {
                const configDoc = await db.collection('configuracion').doc('mercadopago').get();
                if (configDoc.exists) {
                    const fsToken = configDoc.data()?.accessToken;
                    if (fsToken && typeof fsToken === 'string' && fsToken.trim().length > 10) {
                        accessToken = fsToken.trim();
                    }
                }
            } catch (e) {
                console.warn("[MP] Could not read configuracion/mercadopago from Firestore, falling back to env:", e);
            }

            if (!accessToken) {
                accessToken = process.env.MP_WEB_ACCESS_TOKEN || process.env.MERCADO_PAGO_ACCESS_TOKEN || process.env.MP_ACCESS_TOKEN || '';
            }
            if (accessToken && accessToken.length >= 10) {
                cachedMpToken = { token: accessToken, expiresAt: Date.now() + 5 * 60 * 1000 };
            }
        }

        if (!accessToken || accessToken.length < 10) {
            console.error("[MP] Token missing or invalid.");
            return NextResponse.json({ error: "Configuración de pago incompleta (Token faltante)." }, { status: 500 });
        }

        const client = new MercadoPagoConfig({ accessToken });
        const preference = new Preference(client);

        let baseUrl = process.env.NEXT_PUBLIC_BASE_URL || process.env.NEXT_PUBLIC_APP_URL || 'https://vatosalfa.com';
        if (baseUrl.endsWith('/')) {
            baseUrl = baseUrl.slice(0, -1);
        }

        const isLocal = !baseUrl || baseUrl.includes('localhost') || !baseUrl.startsWith('https://');
        const returnUrl = isLocal ? 'https://vatosalfa.com' : baseUrl;

        const backUrls = {
            success: `${returnUrl}/reserva/confirmada`,
            failure: `${returnUrl}/reserva/fallida`,
            pending: `${returnUrl}/reserva/pendiente`
        };

        // SECURITY: Validar montos en servidor consultando catálogo real de servicios/productos o reserva existente
        let serverCalculatedMinAmount = 0;
        let serverCalculatedFullAmount = 0;

        if (bookingList.length > 0) {
            const serviceIds = new Set<string>();
            const productIds = new Set<string>();

            for (const b of bookingList) {
                const bItems = Array.isArray(b?.items) ? b.items : [];
                for (const it of bItems) {
                    const sid = String(it?.servicio_id || it?.serviceId || it?.id || '').trim();
                    if (!sid) continue;
                    if (it?.tipo === 'producto') productIds.add(sid);
                    else serviceIds.add(sid);
                }
                if (Array.isArray(b?.serviceIds)) {
                    for (const sid of b.serviceIds) {
                        const clean = String(sid || '').trim();
                        if (clean) serviceIds.add(clean);
                    }
                }
                if (b?.servicio_id) serviceIds.add(String(b.servicio_id).trim());
                if (Array.isArray(b?.productItems)) {
                    for (const p of b.productItems) {
                        const pid = String(p?.id || '').trim();
                        if (pid) productIds.add(pid);
                    }
                }
            }

            const servicePriceMap = new Map<string, number>();
            if (serviceIds.size > 0) {
                await Promise.all(
                    Array.from(serviceIds).map(async (sid) => {
                        const sDoc = await db.collection('servicios').doc(sid).get();
                        if (sDoc.exists) {
                            const p = Number(sDoc.data()?.price ?? sDoc.data()?.precio ?? 0);
                            if (p > 0) servicePriceMap.set(sid, p);
                        }
                    })
                );
            }

            const productPriceMap = new Map<string, number>();
            if (productIds.size > 0) {
                await Promise.all(
                    Array.from(productIds).map(async (pid) => {
                        const pDoc = await db.collection('productos').doc(pid).get();
                        if (pDoc.exists) {
                            const p = Number(pDoc.data()?.price ?? pDoc.data()?.precio ?? 0);
                            if (p > 0) productPriceMap.set(pid, p);
                        }
                    })
                );
            }

            for (const b of bookingList) {
                let bookingTotal = 0;
                const bItems = Array.isArray(b?.items) ? b.items : [];
                if (bItems.length > 0) {
                    for (const it of bItems) {
                        const sid = String(it?.servicio_id || it?.serviceId || it?.id || '').trim();
                        const qty = Math.max(1, Math.min(20, Number(it?.cantidad) || 1));
                        const realPrice =
                            it?.tipo === 'producto' ? productPriceMap.get(sid) : servicePriceMap.get(sid);
                        if (realPrice) bookingTotal += realPrice * qty;
                    }
                } else if (Array.isArray(b?.serviceIds) && b.serviceIds.length > 0) {
                    for (const sid of b.serviceIds) {
                        const realPrice = servicePriceMap.get(String(sid).trim());
                        if (realPrice) bookingTotal += realPrice;
                    }
                } else if (b?.servicio_id && servicePriceMap.has(String(b.servicio_id).trim())) {
                    bookingTotal += servicePriceMap.get(String(b.servicio_id).trim()) || 0;
                }

                if (Array.isArray(b?.productItems)) {
                    for (const p of b.productItems) {
                        const pid = String(p?.id || '').trim();
                        const qty = Math.max(1, Math.min(20, Number(p?.cantidad ?? p?.quantity ?? 1)));
                        const realPrice = productPriceMap.get(pid);
                        if (realPrice) bookingTotal += realPrice * qty;
                    }
                }

                if (bookingTotal > 0) {
                    b.total = bookingTotal;
                    b.totalAmount = bookingTotal;
                    serverCalculatedFullAmount += bookingTotal;
                }
            }

            let depositPct = 50;
            try {
                const reglasDoc = await db.collection('configuracion').doc('reglas_reservas').get();
                const srvDoc = !reglasDoc.exists ? await db.collection('configuracion').doc('servicios').get() : null;
                const resCfgDoc = !reglasDoc.exists && !srvDoc?.exists ? await db.collection('configuracion').doc('reservas').get() : null;
                const cfgData = (reglasDoc.exists ? reglasDoc.data() : srvDoc?.exists ? srvDoc.data() : resCfgDoc?.data()) || {};
                const cfgPct = Number(
                    cfgData.anticipo_porcentaje_defecto ?? cfgData.anticipoPorcentaje ?? cfgData.depositPercentage ?? 50
                );
                if (cfgPct > 0 && cfgPct <= 100) depositPct = cfgPct;
            } catch {}

            if (serverCalculatedFullAmount > 0) {
                const isFullPaymentRequested = bookingList.some((b: any) => Boolean(b?.isFullPayment));
                serverCalculatedMinAmount = isFullPaymentRequested
                    ? serverCalculatedFullAmount
                    : Math.min(
                        serverCalculatedFullAmount,
                        Math.max(50, Math.round((serverCalculatedFullAmount * depositPct) / 100))
                    );
            }
        }

        // Si la reserva ya tiene un pago parcial previo (ej. Saldo Pase Alfa combinado), descontarlo del mínimo requerido
        const alreadyPaidOnExisting = existingResData
            ? Math.max(0, Number(existingResData.anticipo_pagado || existingResData.anticipoPagado || 0))
            : 0;
        if (alreadyPaidOnExisting > 0 && serverCalculatedMinAmount > 0) {
            serverCalculatedMinAmount = Math.max(1, Math.round((serverCalculatedMinAmount - alreadyPaidOnExisting) * 100) / 100);
        }
        // Fallback a reserva existente en Firestore si no se enviaron servicios nuevos
        if (serverCalculatedMinAmount <= 0 && existingResData) {
            const resItemsSum = Array.isArray(existingResData.items)
                ? existingResData.items.reduce(
                    (acc: number, it: any) => acc + Number(it?.precio || it?.price || 0) * Number(it?.cantidad || 1),
                    0
                )
                : 0;
            const resTotal = Number(existingResData.precio || resItemsSum || existingResData.total || existingResData.totalAmount || 0);
            const expectedDep = Number(existingResData.anticipo_esperado || 0);
            const pendingBal = Number(existingResData.saldo_pendiente || 0);
            let depositPctFallback = 50;
            try {
                const reglasDoc = await db.collection('configuracion').doc('reglas_reservas').get();
                const cfgPct = Number(reglasDoc.data()?.anticipo_porcentaje_defecto ?? 50);
                if (cfgPct > 0 && cfgPct <= 100) depositPctFallback = cfgPct;
            } catch {}
            const policyDep = Math.round((resTotal * depositPctFallback) / 100);
            const effectiveExpectedDep = alreadyPaidOnExisting > 0
                ? Math.max(expectedDep, policyDep)
                : expectedDep;
            const rawCandidate = effectiveExpectedDep > alreadyPaidOnExisting
                ? Math.max(1, effectiveExpectedDep - alreadyPaidOnExisting)
                : (pendingBal > 0 ? pendingBal : resTotal);
            if (rawCandidate > 0) {
                serverCalculatedFullAmount = resTotal > 0 ? resTotal : rawCandidate;
                serverCalculatedMinAmount = Math.min(serverCalculatedFullAmount, rawCandidate);
            }
        }

        const requestedTotal = Array.isArray(items)
            ? items.reduce((sum: number, item: any) => sum + (Number(item?.unit_price) || 0) * (Number(item?.quantity) || 1), 0)
            : 0;

        if (!Array.isArray(items) || items.length === 0 || requestedTotal <= 0) {
            return NextResponse.json({ error: 'Monto o artículos inválidos para generar pago.' }, { status: 400 });
        }

        // Permitir cobros POS autenticados (walk-in, combinado o parcial en Caja)
        if (serverCalculatedMinAmount <= 0) {
            let isAuthorizedPosStaff = false;
            try {
                await verifyStaffAccess();
                isAuthorizedPosStaff = true;
            } catch {
                isAuthorizedPosStaff = false;
            }

            if (isAuthorizedPosStaff && requestedTotal >= 1 && requestedTotal <= 50000) {
                serverCalculatedMinAmount = Math.round(requestedTotal * 100) / 100;
                serverCalculatedFullAmount = serverCalculatedMinAmount;
            } else {
                return NextResponse.json(
                    { error: 'No se encontraron servicios o reserva válida en catálogo para procesar el pago.' },
                    { status: 400 }
                );
            }
        }

        if (requestedTotal + 1 < serverCalculatedMinAmount) {
            console.error(`[MP] Price manipulation blocked: requested=${requestedTotal}, serverMin=${serverCalculatedMinAmount}`);
            return NextResponse.json(
                { error: `El monto enviado ($${requestedTotal}) es menor al mínimo requerido ($${serverCalculatedMinAmount}).` },
                { status: 400 }
            );
        }

        const cleanPayerEmail = typeof payer?.email === 'string' ? payer.email.trim().toLowerCase() : '';
        const cleanPayerName = typeof payer?.name === 'string' ? payer.name.trim().replace(/\s+/g, ' ') : '';
        const cleanPayerSurname = typeof payer?.lastName === 'string' ? payer.lastName.trim().replace(/\s+/g, ' ') : '';
        const rawPayerDigits = typeof payer?.phone === 'string' ? payer.phone.replace(/\D/g, '') : '';
        const cleanMxPhone =
            rawPayerDigits.length === 10
                ? rawPayerDigits
                : (rawPayerDigits.length === 12 && rawPayerDigits.startsWith('52')
                    ? rawPayerDigits.slice(2)
                    : '');

        const sanitizedPayer = {
            ...payer,
            ...(cleanPayerEmail ? { email: cleanPayerEmail } : {}),
            ...(cleanPayerName ? { name: cleanPayerName } : {}),
            ...(cleanPayerSurname ? { lastName: cleanPayerSurname } : {}),
        };

        if (bookingList.length > 0 && !existingResData) {
            // ANTI-DUPLICATE PROTECTION: Verificar si el mismo cliente (teléfono o correo) ya tiene una cita
            // confirmada/pagada ese mismo día para evitar cobros dobles si volvió a intentar pagar
            if (!body?.allowDuplicateSameDay) {
                try {
                    const targetDate = String(bookingList[0]?.date || bookingList[0]?.fecha || '').trim();
                    const rawPhone = String(payer?.phone || bookingList[0]?.client?.phone || '').replace(/\D/g, '').slice(-10);
                    const rawEmail = String(cleanPayerEmail || bookingList[0]?.client?.email || '').trim().toLowerCase();

                    if (targetDate && (rawPhone.length === 10 || rawEmail.includes('@'))) {
                        const sameDaySnap = await db.collection('reservas').where('fecha', '==', targetDate).get();
                        const duplicateDoc = sameDaySnap.docs.find((d) => {
                            const r = d.data() || {};
                            if (r.estado === 'Cancelado' || r.estado === 'Cancelada' || r.estado === 'No asiste' || r.estado === 'No_asiste') return false;
                            const isPaidOrConfirmed =
                                r.pago_estado === 'deposit_paid' ||
                                r.pago_estado === 'Pagado' ||
                                r.pago_estado === 'anticipo_pagado' ||
                                Number(r.anticipo_pagado || r.anticipoPagado || 0) > 0;
                            if (!isPaidOrConfirmed) return false;

                            const rPhone = String(r.cliente_telefono || r.client?.phone || r.customer?.telefono || '').replace(/\D/g, '').slice(-10);
                            const rEmail = String(r.cliente_email || r.client?.email || r.customer?.correo || '').trim().toLowerCase();
                            return (rawPhone.length === 10 && rPhone === rawPhone) || (rawEmail.includes('@') && rEmail === rawEmail);
                        });

                        if (duplicateDoc) {
                            const dup = duplicateDoc.data() || {};
                            const dupBarber = dup.barbero_nombre || 'tu barbero';
                            const dupHora = dup.hora_inicio || dup.time || '';
                            const dupServ = dup.servicio || 'tu servicio';
                            return NextResponse.json(
                                {
                                    error: `Ya tienes una cita confirmada con anticipo pagado para el ${targetDate}${dupHora ? ` a las ${dupHora}` : ''} (${dupServ} con ${dupBarber}). No es necesario volver a pagar.`,
                                    duplicateConfirmed: true,
                                    existingReservation: {
                                        id: duplicateDoc.id,
                                        fecha: targetDate,
                                        hora_inicio: dupHora,
                                        servicio: dupServ,
                                        barbero_nombre: dupBarber,
                                        anticipo_pagado: Number(dup.anticipo_pagado || dup.monto_pagado || 0),
                                    },
                                },
                                { status: 409 }
                            );
                        }
                    }
                } catch (dupErr) {
                    console.warn('[MP] Same-day duplicate check failed (continuing):', dupErr);
                }
            }

            bookingList[0].id = reservationId;
            for (const b of bookingList) {
                if (b && typeof b.client === 'object' && b.client !== null) {
                    b.client = {
                        ...b.client,
                        ...(cleanPayerName ? { name: cleanPayerName } : {}),
                        ...(cleanPayerSurname ? { lastName: cleanPayerSurname } : {}),
                        ...(cleanPayerEmail ? { email: cleanPayerEmail } : {}),
                    };
                }
            }
            try {
                await db.collection('mp_checkout_drafts').doc(reservationId).set({
                    reservationId,
                    bookingData: bookingList,
                    payer: sanitizedPayer,
                    serverCalculatedFullAmount,
                    serverCalculatedMinAmount,
                    createdAt: new Date(),
                });
            } catch (draftErr) {
                console.warn('[MP] Could not save mp_checkout_drafts:', draftErr);
            }
        }

        const bodyData = {
            items: items.map((item: any) => ({
                ...item,
                unit_price: Math.round(Number(item.unit_price) * 100) / 100,
                category_id: item.category_id || 'services',
                description: item.description || item.title || 'Servicio de Barbería'
            })),
            payer: {
                ...(cleanPayerEmail && cleanPayerEmail.includes('@') ? { email: cleanPayerEmail } : {}),
                ...(cleanPayerName.length >= 2 && !['cita', 'cliente', 'usuario'].includes(cleanPayerName.toLowerCase()) ? { name: cleanPayerName } : {}),
                ...(cleanPayerSurname.length >= 2 ? { surname: cleanPayerSurname } : {}),
                ...(cleanMxPhone.length === 10 ? {
                    phone: {
                        area_code: '52',
                        number: cleanMxPhone
                    }
                } : {})
            },
            external_reference: reservationId,
            statement_descriptor: "VATOS ALFA",
            expires: true,
            expiration_date_from: new Date().toISOString(),
            expiration_date_to: new Date(Date.now() + 30 * 60 * 1000).toISOString(),
            payment_methods: {
                installments: 1,
                excluded_payment_types: [{ id: "ticket" }]
            },
            back_urls: backUrls,
            auto_return: 'approved',
            metadata: {
                reservation_id: reservationId,
                booking_json: bookingList.length > 0 ? JSON.stringify(bookingList) : undefined
            },
            notification_url: "https://vatosalfa.com/api/mercado-pago-webhook"
        };

        const result = await preference.create({ body: bodyData });

        if (bookingList.length > 0 && !existingResData && result.init_point) {
            await db.collection('mp_checkout_drafts').doc(reservationId).set(
                {
                    init_point: result.init_point,
                    preferenceId: result.id || null,
                },
                { merge: true }
            ).catch(() => {});
        }

        return NextResponse.json({
            id: result.id,
            reservationId,
            init_point: result.init_point,
            sandbox_init_point: result.sandbox_init_point
        });

    } catch (error: any) {
        console.error("Error creating preference:", error);
        if (error.cause) console.error("MP Error Cause:", JSON.stringify(error.cause, null, 2));

        return NextResponse.json({ error: 'Error al generar la preferencia de pago en Mercado Pago.' }, { status: 500 });
    }
}
