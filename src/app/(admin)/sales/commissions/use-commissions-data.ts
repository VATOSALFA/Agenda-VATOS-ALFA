
import { useState, useEffect, useMemo, useRef } from 'react';
import type { DateRange } from "react-day-picker";
import { startOfDay, endOfDay, format } from "date-fns";
import { where, Timestamp, doc, onSnapshot, collection, getDocs, getDoc, query, documentId } from "firebase/firestore";
import { useFirestoreQuery } from "@/hooks/use-firestore";
import { db } from "@/lib/firebase-client";
import type { Sale, CommissionRowData, ProfessionalCommissionSummary, Local, Profesional, Service, Product, Client } from "@/lib/types";


export interface CommissionsFilters {
    dateRange: DateRange | undefined;
    local: string;
    professional: string;
}

export function useCommissionsData(activeFilters: CommissionsFilters, queryKey: number) {
    const [discountsAffectCommissions, setDiscountsAffectCommissions] = useState(true);
    const [commissionData, setCommissionData] = useState<CommissionRowData[]>([]);
    const [cashRetainedByProfMap, setCashRetainedByProfMap] = useState<Record<string, { name: string; amount: number }>>({});
    const [isSyncing, setIsSyncing] = useState(false);
    const [isComputing, setIsComputing] = useState(true);

    // 1. Fetch Settings (Real-time listener)
    useEffect(() => {
        const unsubscribe = onSnapshot(doc(db, 'settings', 'commissions'), (docSnap) => {
            if (docSnap.exists()) {
                setDiscountsAffectCommissions(docSnap.data().discountsAffectCommissions ?? true);
            }
        }, (error) => {
            console.error("Error listening to commission settings:", error);
        });
        return () => unsubscribe();
    }, []);

    // 2. Fetch Raw Data (Catálogos compartidos sin reiniciar listener en cada queryKey)
    const { data: locales } = useFirestoreQuery<Local>('locales');
    const { data: professionals, loading: professionalsLoading } = useFirestoreQuery<Profesional>('profesionales', where('active', '==', true));
    const { data: services, loading: servicesLoading } = useFirestoreQuery<Service>('servicios');
    const { data: products, loading: productsLoading } = useFirestoreQuery<Product>('productos');

    const salesQueryConstraints = useMemo(() => {
        if (!activeFilters.dateRange?.from) return undefined;

        const constraints = [];
        constraints.push(where('fecha_hora_venta', '>=', Timestamp.fromDate(startOfDay(activeFilters.dateRange.from))));
        if (activeFilters.dateRange.to) {
            constraints.push(where('fecha_hora_venta', '<=', Timestamp.fromDate(endOfDay(activeFilters.dateRange.to))));
        }
        return constraints;
    }, [activeFilters.dateRange]);

    const { data: sales, loading: salesLoading } = useFirestoreQuery<Sale>(
        salesQueryConstraints ? 'ventas' : null,
        salesQueryConstraints ? `sales-${JSON.stringify(activeFilters)}-${queryKey}` : undefined,
        ...(salesQueryConstraints || [])
    );

    const dataLoading = salesLoading || professionalsLoading || servicesLoading || productsLoading;

    const [combinedSales, setCombinedSales] = useState<Sale[]>([]);

    // 2.b Carga bajo demanda de clientes en lotes de 30 (evita descargar los 3,500+ clientes)
    const fetchedClientIds = useRef<Set<string>>(new Set());
    const [clientsMap, setClientsMap] = useState<Map<string, Client>>(() => new Map());
    const [clientsLoading, setClientsLoading] = useState(false);

    useEffect(() => {
        if (dataLoading || !sales) {
            setCombinedSales([]);
            setIsSyncing(false);
            return;
        }

        let isCancelled = false;

        const syncSales = async () => {
            if (!activeFilters.dateRange?.from) {
                setCombinedSales([]);
                setIsSyncing(false);
                return;
            }

            setIsSyncing(true);

            const startStr = format(startOfDay(activeFilters.dateRange.from), 'yyyy-MM-dd');
            const endStr = format(endOfDay(activeFilters.dateRange.to || activeFilters.dateRange.from), 'yyyy-MM-dd');

            const salesMap = new Map<string, Sale>();
            const existingReservationIdsWithFinalSale = new Set<string>();

            sales.forEach(s => {
                // Excluir intentos inconclusos de terminal en estado Pendiente
                if (s.pago_estado === 'Pendiente' || (s.pago_estado as string) === 'pendiente') {
                    return;
                }
                // If this sale was absorbed into another sale (e.g. advance liquidated at POS), ignore it to avoid duplicate commissions
                if ((s as any).absorbed_in_sale_id) {
                    return;
                }
                // Advance payments (tipo_venta === 'anticipo' or id starts with 'deposit_')
                // MUST NOT be awarded commission on the payment date (fecha_hora_venta).
                // They are only awarded on the appointment date once the client actually attended (estado === 'Asiste').
                // Retained deposits (tipo_venta === 'anticipo_retenido') are recognized on the date they were retained.
                if (s.tipo_venta === 'anticipo' || (s.id.startsWith('deposit_') && s.tipo_venta !== 'anticipo_retenido')) {
                    return;
                }
                salesMap.set(s.id, s);
                if (s.reservationId && s.tipo_venta !== 'extra_estacion') {
                    existingReservationIdsWithFinalSale.add(s.reservationId);
                }
            });

            try {
                // Query by fecha range only (uses Firestore single-field index, avoiding index requirement errors)
                const qRes = query(
                    collection(db, 'reservas'),
                    where('fecha', '>=', startStr),
                    where('fecha', '<=', endStr)
                );
                const resSnap = await getDocs(qRes);

                const attendedResIds: string[] = [];
                const directSaleIds = new Set<string>();

                resSnap.forEach(d => {
                    const r = d.data();
                    if (r.estado !== 'Asiste') return;
                    if (activeFilters.local !== 'todos' && r.local_id !== activeFilters.local) return;
                    if (activeFilters.professional && activeFilters.professional !== 'todos') {
                        const matchesProf =
                            r.barbero_id === activeFilters.professional ||
                            (Array.isArray(r.items) && r.items.some((it: any) => it.barbero_id === activeFilters.professional));
                        if (!matchesProf) return;
                    }
                    // Si la reserva ya tiene su venta final en el rango consultado, omitir búsquedas redundantes
                    if (existingReservationIdsWithFinalSale.has(d.id)) {
                        return;
                    }

                    attendedResIds.push(d.id);
                    if (r.deposit_payment_id && !salesMap.has(r.deposit_payment_id)) {
                        directSaleIds.add(r.deposit_payment_id);
                    }
                });

                // 1. Fetch direct deposit sale IDs if not already in salesMap
                const missingDirectIds = Array.from(directSaleIds).filter(id => !salesMap.has(id));
                if (missingDirectIds.length > 0) {
                    const docSnaps = await Promise.all(
                        missingDirectIds.map(id => getDoc(doc(db, 'ventas', id)).catch(err => {
                            console.error("Error fetching candidate sale for commissions report:", id, err);
                            return null;
                        }))
                    );
                    docSnaps.forEach(sDoc => {
                        if (sDoc && sDoc.exists()) {
                            const saleData = { id: sDoc.id, ...sDoc.data() } as Sale;
                            if (!(saleData as any).absorbed_in_sale_id) {
                                salesMap.set(saleData.id, saleData);
                            }
                        }
                    });
                }

                // 2. Query sales by reservationId in chunks of 30 only for attended reservations without a final sale in salesMap
                if (attendedResIds.length > 0) {
                    const chunkSize = 30;
                    for (let i = 0; i < attendedResIds.length; i += chunkSize) {
                        const chunk = attendedResIds.slice(i, i + chunkSize);
                        try {
                            const qLinked = query(
                                collection(db, 'ventas'),
                                where('reservationId', 'in', chunk)
                            );
                            const linkedSnap = await getDocs(qLinked);
                            linkedSnap.forEach(sDoc => {
                                const saleData = { id: sDoc.id, ...sDoc.data() } as Sale;
                                if ((saleData as any).absorbed_in_sale_id || saleData.pago_estado === 'Pendiente' || (saleData.pago_estado as string) === 'pendiente') {
                                    return;
                                }
                                const isDepositCandidate = saleData.tipo_venta === 'anticipo' || saleData.id.startsWith('deposit_');
                                const hasFinalSale = isDepositCandidate && Array.from(salesMap.values()).some(
                                    existing => existing.reservationId === saleData.reservationId && existing.tipo_venta !== 'anticipo' && existing.tipo_venta !== 'extra_estacion' && !existing.id.startsWith('deposit_')
                                );
                                if (!hasFinalSale && !salesMap.has(saleData.id)) {
                                    salesMap.set(saleData.id, saleData);
                                }
                            });
                        } catch (err) {
                            console.error("Error fetching linked sales by reservationId for commissions report:", err);
                        }
                    }
                }
            } catch (err) {
                console.error("Error fetching attended reservations for commissions report:", err);
            } finally {
                if (!isCancelled) {
                    setCombinedSales(Array.from(salesMap.values()));
                    setIsSyncing(false);
                }
            }
        };

        syncSales();

        return () => {
            isCancelled = true;
        };
    }, [dataLoading, sales, activeFilters.dateRange, activeFilters.local, activeFilters.professional]);

    // 2.c Cargar únicamente clientes necesarios presentes en combinedSales sin cliente_nombre o aún no cacheados
    useEffect(() => {
        if (isSyncing || !combinedSales || combinedSales.length === 0) return;

        const relevantSales = activeFilters.professional && activeFilters.professional !== 'todos'
            ? combinedSales.filter(s =>
                s.cobrado_por_barbero_id === activeFilters.professional ||
                (Array.isArray(s.items) && s.items.some(it => it.barbero_id === activeFilters.professional))
            )
            : combinedSales;

        const idsToFetch = Array.from(new Set(
            relevantSales
                .filter(s => s.cliente_id && (!s.cliente_nombre || !fetchedClientIds.current.has(s.cliente_id)))
                .map(s => s.cliente_id)
                .filter(id => !fetchedClientIds.current.has(id))
        ));

        if (idsToFetch.length === 0) return;

        let isCancelled = false;
        const fetchClients = async () => {
            setClientsLoading(true);
            try {
                const chunks: string[][] = [];
                for (let i = 0; i < idsToFetch.length; i += 30) {
                    chunks.push(idsToFetch.slice(i, i + 30));
                }

                const results = await Promise.all(
                    chunks.map(async (chunk) => {
                        const q = query(collection(db, 'clientes'), where(documentId(), 'in', chunk));
                        const snapshot = await getDocs(q);
                        const found = new Map<string, Client>();
                        snapshot.docs.forEach(d => {
                            found.set(d.id, { id: d.id, ...d.data() } as Client);
                        });
                        chunk.forEach(id => fetchedClientIds.current.add(id));
                        return found;
                    })
                );

                if (!isCancelled) {
                    setClientsMap(prev => {
                        const next = new Map(prev);
                        results.forEach(chunkMap => {
                            chunkMap.forEach((client, id) => next.set(id, client));
                        });
                        return next;
                    });
                }
            } catch (err) {
                console.error("Error fetching clients in batches for commissions:", err);
            } finally {
                if (!isCancelled) {
                    setClientsLoading(false);
                }
            }
        };

        fetchClients();

        return () => {
            isCancelled = true;
        };
    }, [combinedSales, isSyncing, activeFilters.professional]);

    // 3. Compute Commissions
    useEffect(() => {
        if (dataLoading || isSyncing || !professionals || !services || !products) {
            setCommissionData([]);
            setCashRetainedByProfMap({});
            setIsComputing(true);
            return;
        }

        const professionalMap = new Map(professionals.map(p => [p.id, p]));
        const serviceMap = new Map(services.map(s => [s.id, s]));
        const productMap = new Map(products.map(p => [p.id, p]));

        let filteredSales = combinedSales;
        if (activeFilters.local !== 'todos') {
            filteredSales = filteredSales.filter(s => s.local_id === activeFilters.local);
        }

        const commissionRows: CommissionRowData[] = [];
        const nextCashRetainedMap: Record<string, { name: string; amount: number }> = {};

        filteredSales.forEach(sale => {
            // Strict check: Ignore unpaid or partial deposit records
            if (sale.pago_estado === 'deposit_paid' || sale.pago_estado === 'Pago Parcial' || sale.pago_estado === 'Pendiente' || sale.pago_estado === 'Cancelado') {
                return;
            }

            // Sucursal Automatizada (Sin Recepcionista): Rastrear SIEMPRE efectivo cobrado en estación individual por barbero
            // (incluyendo recargas en efectivo de Saldo Pase Alfa, para que se entreguen en el corte semanal aunque no generen comisión)
            const retainedCash = Number(sale.efectivo_retenido_barbero || 0);
            if (retainedCash > 0 && sale.cobrado_por_barbero_id && sale.pago_estado === 'Pagado') {
                const collectorId = sale.cobrado_por_barbero_id;
                if (activeFilters.professional === 'todos' || activeFilters.professional === collectorId) {
                    const collectorProf = professionalMap.get(collectorId);
                    const collectorName = collectorProf?.name || sale.cobrado_por_barbero_nombre || 'Barbero';
                    if (!nextCashRetainedMap[collectorId]) {
                        nextCashRetainedMap[collectorId] = { name: collectorName, amount: 0 };
                    }
                    nextCashRetainedMap[collectorId].amount += retainedCash;
                }
            }

            // Las recargas de Saldo Pase Alfa no generan comisión al barbero (la comisión se paga al consumir el servicio real)
            if (sale.tipo_venta === 'recarga_monedero' || String(sale.id || '').startsWith('topup_')) {
                return;
            }
            const walletCovered = Number((sale as any).pago_monedero || sale.detalle_pago_combinado?.monedero || 0);
            const totalCovered = (sale.monto_pagado_real || 0) + (sale.anticipoPagado || 0) + Number((sale as any).descuento_alfacoins || 0) + walletCovered;
            if (sale.pago_estado !== 'Pagado' && (sale.total - totalCovered) > 1) {
                return;
            }

            const client = clientsMap.get(sale.cliente_id);
            const clientName = client ? `${client.nombre} ${client.apellido || ''}`.trim() : (sale.cliente_nombre || 'Cliente desconocido');

            const rawBenefit = (sale as any).beneficio_aplicado;
            const saleLoyaltySnap = (sale as any).lealtad_aplicada || {};
            const saleBenefitId = String(
                (typeof rawBenefit === 'object' && rawBenefit ? rawBenefit.id || rawBenefit.benefitId : '') ||
                saleLoyaltySnap.beneficio_id ||
                ''
            ).toLowerCase();
            const saleBenefitTitle = String(
                typeof rawBenefit === 'string'
                    ? rawBenefit
                    : (rawBenefit?.titulo || rawBenefit?.benefitTitle || '')
            ).toLowerCase();
            const saleBenefitFolio = String(
                (typeof rawBenefit === 'object' && rawBenefit ? rawBenefit.folio : '') ||
                (sale as any).beneficio_folio ||
                saleLoyaltySnap.beneficio_folio ||
                ''
            ).toUpperCase();

            const isFreeCutSale =
                Boolean(saleLoyaltySnap.corte_gratis_canjeado) ||
                saleBenefitId === 'decimo_corte' ||
                saleBenefitId === 'corte_gratis' ||
                saleBenefitFolio.startsWith('VA-CORTE-') ||
                saleBenefitTitle.includes('décimo') ||
                saleBenefitTitle.includes('decimo') ||
                saleBenefitTitle.includes('décima') ||
                saleBenefitTitle.includes('decima') ||
                saleBenefitTitle.includes('corte gratis');

            const isBirthdaySale =
                Boolean(saleLoyaltySnap.is_birthday_applied) ||
                saleBenefitId === 'regalo_cumpleanos' ||
                saleBenefitId.includes('cumple') ||
                saleBenefitFolio.startsWith('VA-CUMPLE-') ||
                saleBenefitTitle.includes('cumple');

            const isVipCourtesySale =
                Boolean(saleLoyaltySnap.is_vip_monthly_courtesy_applied) ||
                saleBenefitId === 'cortesia_vip_mensual' ||
                saleBenefitFolio.startsWith('VA-VIP-MES-') ||
                saleBenefitTitle.includes('cortesía mensual') ||
                saleBenefitTitle.includes('cortesia mensual');

            const isReferralBenefitSale =
                Boolean(saleLoyaltySnap.is_referral_applied) ||
                saleBenefitId === 'invita_amigo' ||
                saleBenefitFolio.startsWith('VA-REF-') ||
                saleBenefitTitle.includes('invita') ||
                saleBenefitTitle.includes('amigo');

            sale.items?.forEach(item => {
                if (activeFilters.professional !== 'todos' && item.barbero_id !== activeFilters.professional) {
                    return;
                }

                const professional = professionalMap.get(item.barbero_id);
                if (!professional) return;

                const itemPrice = item.subtotal || item.precio || 0;
                const itemDiscount = item.descuento?.monto || 0;

                // 1. Real money collected (what should be shown in "Venta" without inflating cash drawer)
                const realSaleAmount = itemPrice - itemDiscount;

                let commissionConfig = null;
                let itemName = item.nombre;

                if (item.tipo === 'servicio') {
                    const service = serviceMap.get(item.id);
                    if (!service) return;
                    itemName = service.name;
                    commissionConfig = professional?.comisionesPorServicio?.[service.id] || service.defaultCommission || professional.defaultCommission;

                } else if (item.tipo === 'producto') {
                    const product = productMap.get(item.id);
                    if (!product) return;
                    itemName = product.nombre;
                    commissionConfig = professional?.comisionesPorProducto?.[product.id] || product.commission || professional.defaultCommission;
                }

                const isFreeCutItem =
                    Boolean((item as any).freeCutDiscountApplied) ||
                    (isFreeCutSale &&
                        item.tipo === 'servicio' &&
                        itemDiscount > 0 &&
                        (
                            String(itemName || '').toLowerCase().includes('corte') ||
                            String(item.nombre || '').toLowerCase().includes('corte')
                        ));

                const isBirthdayCourtesyItem =
                    Boolean((item as any).birthdayDiscountApplied) ||
                    (isBirthdaySale && itemDiscount > 0);

                const isVipCourtesyItem =
                    Boolean((item as any).vipMonthlyCourtesyItem) ||
                    (isVipCourtesySale &&
                        item.tipo === 'servicio' &&
                        itemDiscount > 0 &&
                        (
                            String(itemName || '').toLowerCase().includes('barba') ||
                            String(item.nombre || '').toLowerCase().includes('barba')
                        ));

                // Política Oficial VATOS ALFA: En cortesías oficiales del Pase Alfa (10.° Corte Gratis,
                // Regalo de Cumpleaños y Barba Express VIP), la casa absorbe la cortesía y el barbero
                // recibe su comisión íntegra sobre el valor regular del servicio.
                const isOfficialClubCourtesyItem =
                    isFreeCutItem || isBirthdayCourtesyItem || isVipCourtesyItem;

                // 2. Base for commission calculation
                const commissionBaseAmount = isOfficialClubCourtesyItem
                    ? itemPrice
                    : (discountsAffectCommissions ? realSaleAmount : itemPrice);

                if (commissionConfig) {
                    const commissionAmount = commissionConfig.type === '%'
                        ? commissionBaseAmount * (commissionConfig.value / 100)
                        : commissionConfig.value;

                    const isReferralItem =
                        isReferralBenefitSale &&
                        item.tipo === 'servicio' &&
                        itemDiscount > 0;

                    const resolvedBenefitLabel = isBirthdayCourtesyItem
                        ? 'Cumpleaños Pase Alfa'
                        : isVipCourtesyItem
                        ? 'Cortesía VIP'
                        : isReferralItem
                        ? 'Invita a un Amigo'
                        : undefined;

                    commissionRows.push({
                        professionalId: professional.id,
                        professionalName: professional.name,
                        clientName: clientName,
                        itemName: itemName,
                        itemType: item.tipo,
                        saleAmount: realSaleAmount,
                        commissionAmount: commissionAmount,
                        commissionPercentage: commissionConfig.type === '%'
                            ? commissionConfig.value
                            : (commissionBaseAmount > 0 ? (commissionAmount / commissionBaseAmount) * 100 : 0),
                        discountDetails: (item.descuento && itemDiscount > 0) ? {
                            value: item.descuento.valor,
                            type: item.descuento.tipo,
                            amount: item.descuento.monto
                        } : undefined,
                        ...(isFreeCutItem ? { isFreeCut: true } : {}),
                        ...(resolvedBenefitLabel ? { benefitLabel: resolvedBenefitLabel } : {})
                    });
                }
            });

            // Handle Tip (en estación sin recepcionista, la propina en efectivo queda en mano del barbero y no es pasivo por liquidar)
            const isStationCashTipKeptInHand =
                sale.origen_cobro === 'estacion' &&
                String((sale as any).propina_metodo || sale.metodo_pago || '').toLowerCase() === 'efectivo';

            if (sale.propina && sale.propina > 0 && !isStationCashTipKeptInHand) {
                const explicitTipDetails = Array.isArray(sale.propina_detalles)
                    ? sale.propina_detalles.filter(d => d?.barbero_id && professionalMap.has(d.barbero_id))
                    : [];

                const tipAllocations: Array<{ profId: string; amount: number }> = (() => {
                    if (explicitTipDetails.length > 0) {
                        const totalExplicit = explicitTipDetails.reduce((acc, d) => acc + Number(d.monto || 0), 0);
                        return explicitTipDetails.map(d => ({
                            profId: d.barbero_id,
                            amount: totalExplicit > 0 ? Number(d.monto || 0) : sale.propina! / explicitTipDetails.length,
                        }));
                    }
                    const allSellersInSale = Array.from(new Set(sale.items?.map(i => i.barbero_id).filter(Boolean)));
                    const validProfessionalsIds = allSellersInSale.filter(id => id && professionalMap.has(id));
                    const perProf = validProfessionalsIds.length > 0 ? sale.propina! / validProfessionalsIds.length : 0;
                    return validProfessionalsIds.map(profId => ({ profId, amount: perProf }));
                })();

                if (tipAllocations.length > 0) {
                    const methodMap: Record<string, string> = {
                        'mercadopago': 'Terminal (Mercado Pago)',
                        'tarjeta': 'Tarjeta',
                        'transferencia': 'Transferencia',
                        'efectivo': 'Efectivo',
                        'combinado': 'Combinado'
                    };

                    const tipMethodRaw = String((sale as any).propina_metodo || sale.metodo_pago || '').toLowerCase();
                    const mappedMethod = tipMethodRaw ? (methodMap[tipMethodRaw] || tipMethodRaw) : 'Desconocido';
                    const tipItemName = `Propina (${mappedMethod})`;

                    tipAllocations.forEach(({ profId, amount }) => {
                        const professional = professionalMap.get(profId);
                        if (professional && amount > 0 && (activeFilters.professional === 'todos' || activeFilters.professional === professional.id)) {
                            commissionRows.push({
                                professionalId: professional.id,
                                professionalName: professional.name,
                                clientName: clientName,
                                itemName: tipItemName,
                                itemType: 'propina',
                                saleAmount: amount,
                                commissionAmount: amount,
                                commissionPercentage: 100
                            });
                        }
                    });
                }
            }
        });

        setCommissionData(commissionRows);
        setCashRetainedByProfMap(nextCashRetainedMap);
        setIsComputing(false);

    }, [combinedSales, professionals, services, products, clientsMap, dataLoading, isSyncing, activeFilters, discountsAffectCommissions]);


    // 4. Calculate Summaries
    const summaryByProfessional = useMemo(() => {
        const grouped = commissionData.reduce((acc, current) => {
            if (!acc[current.professionalId]) {
                acc[current.professionalId] = {
                    professionalId: current.professionalId,
                    professionalName: current.professionalName,
                    totalSales: 0,
                    totalCommission: 0,
                    cashRetainedByBarber: 0,
                    netPayable: 0,
                    details: []
                };
            }
            acc[current.professionalId].totalSales += current.saleAmount;
            acc[current.professionalId].totalCommission += current.commissionAmount;
            acc[current.professionalId].details.push(current);
            return acc;
        }, {} as Record<string, ProfessionalCommissionSummary>);

        Object.entries(cashRetainedByProfMap).forEach(([profId, info]) => {
            if (!grouped[profId]) {
                grouped[profId] = {
                    professionalId: profId,
                    professionalName: info.name,
                    totalSales: 0,
                    totalCommission: 0,
                    cashRetainedByBarber: 0,
                    netPayable: 0,
                    details: []
                };
            }
            grouped[profId].cashRetainedByBarber = Math.round(info.amount * 100) / 100;
        });

        Object.values(grouped).forEach(entry => {
            const retained = Math.round((entry.cashRetainedByBarber || 0) * 100) / 100;
            entry.cashRetainedByBarber = retained;
            entry.netPayable = Math.round((entry.totalCommission - retained) * 100) / 100;
        });

        return Object.values(grouped);
    }, [commissionData, cashRetainedByProfMap]);

    const overallSummary = useMemo(() => {
        return summaryByProfessional.reduce((acc, current) => {
            acc.totalSales += current.totalSales;
            acc.totalCommission += current.totalCommission;
            acc.totalCashRetained += (current.cashRetainedByBarber || 0);
            acc.totalNetPayable += (current.netPayable ?? current.totalCommission);
            return acc;
        }, { totalSales: 0, totalCommission: 0, totalCashRetained: 0, totalNetPayable: 0 });
    }, [summaryByProfessional]);

    const serviceSummary = useMemo(() => {
        const serviceData = commissionData.filter(d => d.itemType === 'servicio');
        return serviceData.reduce((acc, current) => {
            acc.serviceSales += current.saleAmount;
            acc.serviceCommission += current.commissionAmount;
            return acc;
        }, { serviceSales: 0, serviceCommission: 0 });
    }, [commissionData]);

    const productSummary = useMemo(() => {
        const productData = commissionData.filter(d => d.itemType === 'producto');
        return productData.reduce((acc, current) => {
            acc.productSales += current.saleAmount;
            acc.productCommission += current.commissionAmount;
            return acc;
        }, { productSales: 0, productCommission: 0 });
    }, [commissionData]);


    const tipSummary = useMemo(() => {
        const tipData = commissionData.filter(d => d.itemType === 'propina');
        return tipData.reduce((acc, current) => {
            acc.tipAmount += current.saleAmount;
            return acc;
        }, { tipAmount: 0 });
    }, [commissionData]);


    return {
        commissionData,
        summaryByProfessional,
        overallSummary,
        serviceSummary,
        productSummary,
        tipSummary,
        loading: dataLoading || isSyncing || clientsLoading || isComputing,
        raw: {
            locales,
            professionals
        }
    };
}
