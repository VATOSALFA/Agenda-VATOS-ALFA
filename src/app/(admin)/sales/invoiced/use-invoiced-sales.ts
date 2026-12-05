
import { useMemo, useState, useEffect, useRef } from 'react';
import type { DateRange } from "react-day-picker";
import { format, startOfDay, endOfDay } from "date-fns";
import { where, doc, getDoc, collection, query, getDocs, documentId } from "firebase/firestore";
import { db } from "@/lib/firebase-client";
import { useFirestoreQuery } from "@/hooks/use-firestore";
import type { Sale, Client, Profesional, User } from "@/lib/types";

export interface InvoicedSalesFilters {
    dateRange: DateRange | undefined;
    local: string;
    paymentMethod: string;
    professional?: string;
}

/**
 * Calcula el ingreso real de una venta facturada SIN incluir jamás la propina.
 * Protege contra registros históricos donde una liquidación de anticipo con propina
 * haya sumado la propina dentro de `monto_pagado_real`.
 */
export function getSaleActualRevenue(sale: Sale): number {
    const saleTotal = Number(sale.total) || 0;
    const propina = Number(sale.propina) || 0;
    const anticipo = Number((sale as any).anticipoPagado ?? (sale as any).anticipo_pagado ?? 0);
    const alfaDiscount = Number((sale as any).descuento_alfacoins || 0);
    const walletPaid = Math.max(0, Number((sale as any).pago_monedero ?? sale.detalle_pago_combinado?.monedero ?? 0));

    if (sale.pago_estado === 'deposit_paid') {
        const rawPaid = Number(sale.monto_pagado_real) || 0;
        if (propina > 0 && rawPaid > propina && Math.abs(rawPaid - ((saleTotal - anticipo - alfaDiscount) + propina)) < 0.05) {
            return Math.max(0, rawPaid - propina);
        }
        return rawPaid;
    }

    if (sale.monto_pagado_real !== undefined && sale.monto_pagado_real < saleTotal) {
        let rawPaid = Number(sale.monto_pagado_real) || 0;
        const expectedRemainder = Math.max(0, saleTotal - anticipo - alfaDiscount - walletPaid);
        if (propina > 0 && rawPaid > expectedRemainder + 0.01 && Math.abs(rawPaid - (expectedRemainder + propina)) < 0.05) {
            rawPaid = expectedRemainder;
        }
        return rawPaid + walletPaid;
    }

    if (walletPaid > 0 && sale.monto_pagado_real !== undefined) {
        return (Number(sale.monto_pagado_real) || 0) + walletPaid;
    }

    return saleTotal;
}

function toDateSafe(val: any): Date | null {
    if (!val) return null;
    if (typeof val.toDate === 'function') return val.toDate();
    if (typeof val.seconds === 'number') return new Date(val.seconds * 1000);
    const d = new Date(val);
    return isNaN(d.getTime()) ? null : d;
}

function normalizeYmd(raw: any): string {
    if (!raw) return '';
    if (typeof raw === 'string') {
        const m = raw.trim().match(/^(\d{4}-\d{2}-\d{2})/);
        return m ? m[1] : '';
    }
    const d = toDateSafe(raw);
    return d ? format(d, 'yyyy-MM-dd') : '';
}

export function isDepositSale(sale: Sale): boolean {
    if (sale.tipo_venta === 'anticipo_retenido') return false;
    return (
        sale.tipo_venta === 'anticipo' ||
        sale.pago_estado === 'deposit_paid' ||
        String(sale.id || '').startsWith('deposit_')
    );
}

export function extractReservationIdFromSale(sale: Sale): string {
    if (sale.reservationId) return String(sale.reservationId);
    const id = String(sale.id || '');
    if (id.startsWith('deposit_')) {
        return id.replace(/^deposit_/, '').replace(/_\d{13}$/, '');
    }
    return '';
}

export interface PopulatedSale extends Sale {
    professionalNames: string;
    isFutureDayDeposit: boolean;
    reservationFecha?: string;
}

export function useInvoicedSales(activeFilters: InvoicedSalesFilters, queryKey: number) {

    // 1. Build Query Constraints
    const salesQueryConstraints = useMemo(() => {
        const constraints = [];
        const fromDate = activeFilters.dateRange?.from;
        const toDate = activeFilters.dateRange?.to || fromDate;

        if (fromDate) {
            constraints.push(where('fecha_hora_venta', '>=', startOfDay(fromDate)));
        }
        if (toDate) {
            constraints.push(where('fecha_hora_venta', '<=', endOfDay(toDate)));
        }
        return constraints;
    }, [activeFilters.dateRange]);

    const hasDateRange = Boolean(activeFilters.dateRange?.from);

    // 2. Fetch Data
    const { data: salesDataFromHook, loading: salesLoading } = useFirestoreQuery<Sale>(
        hasDateRange ? 'ventas' : null,
        queryKey,
        ...salesQueryConstraints
    );
    const { data: professionals, loading: professionalsLoading } = useFirestoreQuery<Profesional>('profesionales');
    const { data: users, loading: usersLoading } = useFirestoreQuery<User>('usuarios');

    // 2.b Fetch ONLY needed clients to optimize loaded memory
    const fetchedClientIds = useRef<Set<string>>(new Set());
    const [clientsInSales, setClientsInSales] = useState<Client[]>([]);
    const [clientsLoading, setClientsLoading] = useState(false);

    useEffect(() => {
        if (!salesDataFromHook || salesDataFromHook.length === 0) return;

        const uniqueClientIds = Array.from(new Set(salesDataFromHook.map(s => s.cliente_id).filter(Boolean)));
        const idsToFetch = uniqueClientIds.filter(id => !fetchedClientIds.current.has(id));

        if (idsToFetch.length > 0) {
            const fetchClients = async () => {
                setClientsLoading(true);
                try {
                    // Chunk IDs into groups of 30 (Firestore limit for 'in' query)
                    const chunks = [];
                    for (let i = 0; i < idsToFetch.length; i += 30) {
                        chunks.push(idsToFetch.slice(i, i + 30));
                    }

                    const newClients: Client[] = [];
                    
                    // Fetch each chunk in parallel
                    const chunkPromises = chunks.map(async (chunk) => {
                        const q = query(
                            collection(db, 'clientes'), 
                            where(documentId(), 'in', chunk)
                        );
                        const snapshot = await getDocs(q);
                        return snapshot.docs.map(doc => {
                            fetchedClientIds.current.add(doc.id);
                            return { id: doc.id, ...doc.data() } as Client;
                        });
                    });

                    const results = await Promise.all(chunkPromises);
                    results.forEach(clients => newClients.push(...clients));

                    setClientsInSales(prev => [...prev, ...newClients]);
                } catch (err) {
                    console.error("Error fetching clients in batches", err);
                } finally {
                    setClientsLoading(false);
                }
            };
            fetchClients();
        }
    }, [salesDataFromHook]);

    // 2.c Fetch ONLY needed reservations for deposit sales (to detect future-day appointments)
    const fetchedReservationIds = useRef<Set<string>>(new Set());
    const lastResQueryKey = useRef<number>(queryKey);
    const [reservationDateMap, setReservationDateMap] = useState<Map<string, string>>(() => new Map());
    const [reservationsLoading, setReservationsLoading] = useState(false);

    useEffect(() => {
        if (lastResQueryKey.current !== queryKey) {
            lastResQueryKey.current = queryKey;
            fetchedReservationIds.current.clear();
        }
        if (!salesDataFromHook || salesDataFromHook.length === 0) return;

        const uniqueResIds = Array.from(
            new Set(
                salesDataFromHook
                    .filter(isDepositSale)
                    .map(extractReservationIdFromSale)
                    .filter(Boolean)
            )
        );
        const idsToFetch = uniqueResIds.filter(id => !fetchedReservationIds.current.has(id));

        if (idsToFetch.length > 0) {
            const fetchReservations = async () => {
                setReservationsLoading(true);
                try {
                    const chunks: string[][] = [];
                    for (let i = 0; i < idsToFetch.length; i += 30) {
                        chunks.push(idsToFetch.slice(i, i + 30));
                    }

                    const entries: Array<[string, string]> = [];
                    await Promise.all(
                        chunks.map(async (chunk) => {
                            const q = query(
                                collection(db, 'reservas'),
                                where(documentId(), 'in', chunk)
                            );
                            const snapshot = await getDocs(q);
                            snapshot.docs.forEach(docSnap => {
                                const data = docSnap.data();
                                const ymd = normalizeYmd(data?.fecha || data?.date);
                                if (ymd) {
                                    entries.push([docSnap.id, ymd]);
                                }
                            });
                        })
                    );

                    idsToFetch.forEach(id => fetchedReservationIds.current.add(id));
                    if (entries.length > 0) {
                        setReservationDateMap(prev => {
                            const next = new Map(prev);
                            entries.forEach(([id, ymd]) => next.set(id, ymd));
                            return next;
                        });
                    }
                } catch (err) {
                    console.error("Error fetching linked reservations for deposits", err);
                } finally {
                    setReservationsLoading(false);
                }
            };
            fetchReservations();
        }
    }, [salesDataFromHook, queryKey]);

    const loading = salesLoading || clientsLoading || professionalsLoading || usersLoading || reservationsLoading;

    // 3. Filter in Memory (Local & Payment Method) + Sort
    const filteredSales = useMemo(() => {
        const filtered = salesDataFromHook.filter(sale => {
            // Excluir intentos inconclusos de terminal en estado Pendiente y ventas canceladas
            if (
                sale.pago_estado === 'Pendiente' ||
                (sale.pago_estado as string) === 'pendiente' ||
                (sale as any).estado_venta === 'cancelada'
            ) {
                return false;
            }
            const localMatch = activeFilters.local === 'todos' || sale.local_id === activeFilters.local;
            const paymentMethodMatch = activeFilters.paymentMethod === 'todos' || (() => {
                const filter = activeFilters.paymentMethod;
                if (filter === 'tarjeta') {
                    return sale.metodo_pago === 'tarjeta' || sale.metodo_pago === 'terminal' || sale.metodo_pago === 'terminal_point' || (sale.metodo_pago === 'combinado' && (sale.detalle_pago_combinado?.tarjeta || 0) > 0);
                }
                if (filter === 'efectivo') {
                    return sale.metodo_pago === 'efectivo' || (sale.metodo_pago === 'combinado' && (sale.detalle_pago_combinado?.efectivo || 0) > 0);
                }
                if (filter === 'transferencia') {
                    return sale.metodo_pago === 'transferencia' || (sale.metodo_pago === 'combinado' && (sale.detalle_pago_combinado?.transferencia || 0) > 0);
                }
                if (filter === 'Pagos en linea' || filter === 'pagos_en_linea' || filter === 'Pagos en Línea') {
                    return sale.metodo_pago === 'mercadopago' || sale.metodo_pago === 'Pagos en linea' || sale.metodo_pago === 'pagos_en_linea' || sale.metodo_pago === 'en_linea' || (sale.metodo_pago === 'combinado' && (sale.detalle_pago_combinado?.pagos_en_linea || 0) > 0) || (!sale.metodo_pago && sale.pago_estado === 'deposit_paid');
                }
                if (filter === 'monedero') {
                    return sale.metodo_pago === 'monedero' || Number((sale as any).pago_monedero || sale.detalle_pago_combinado?.monedero || 0) > 0;
                }
                return sale.metodo_pago === filter;
            })();

            // Professional Filter Logic
            let professionalMatch = true;
            if (activeFilters.professional && activeFilters.professional !== 'todos') {
                professionalMatch = sale.items?.some(item => item.barbero_id === activeFilters.professional) || false;
            }

            return localMatch && paymentMethodMatch && professionalMatch;
        });

        return filtered.sort((a, b) => {
            const dateA = a.fecha_hora_venta?.seconds ? new Date(a.fecha_hora_venta.seconds * 1000) : new Date(a.fecha_hora_venta);
            const dateB = b.fecha_hora_venta?.seconds ? new Date(b.fecha_hora_venta.seconds * 1000) : new Date(b.fecha_hora_venta);
            return dateB.getTime() - dateA.getTime();
        });
    }, [salesDataFromHook, activeFilters.local, activeFilters.paymentMethod, activeFilters.professional]);

    // 4. Populate Data (Join with Clients/Professionals)
    const clientMap = useMemo(() => {
        if (!clientsInSales) return new Map();
        return new Map(clientsInSales.map(c => [c.id, c]));
    }, [clientsInSales]);

    const sellerMap = useMemo(() => {
        const map = new Map<string, string>();
        if (professionals) {
            professionals.forEach(p => map.set(p.id, p.name));
        }
        if (users) {
            users.forEach(u => map.set(u.id, u.name));
        }
        return map;
    }, [professionals, users]);

    const populatedSales = useMemo<PopulatedSale[]>(() => {
        if (!filteredSales) return [];
        return filteredSales.map(sale => {
            const depositSale = isDepositSale(sale);
            const resId = depositSale ? extractReservationIdFromSale(sale) : '';
            const reservationFecha = depositSale
                ? (reservationDateMap.get(resId) || normalizeYmd((sale as any).fecha_cita))
                : '';
            const paymentDateObj = toDateSafe(sale.fecha_hora_venta);
            const paymentDateStr = paymentDateObj ? format(paymentDateObj, 'yyyy-MM-dd') : '';
            const isFutureDayDeposit = Boolean(
                depositSale &&
                reservationFecha &&
                paymentDateStr &&
                reservationFecha > paymentDateStr
            );

            return {
                ...sale,
                client: clientMap.get(sale.cliente_id),
                professionalNames: sale.items?.map(item => sellerMap.get(item.barbero_id)).filter(Boolean).join(', ') || 'N/A',
                isFutureDayDeposit,
                reservationFecha: reservationFecha || undefined,
            };
        });
    }, [filteredSales, clientMap, sellerMap, reservationDateMap]);

    // 5. Calculate Totals (Chart Data)
    const salesData = useMemo(() => {
        if (!populatedSales) {
            return {
                totalSales: { data: [], total: 0, dataLabels: ['Servicios', 'Productos', 'Anticipos días posteriores'] },
                paymentMethods: { data: [], total: 0, dataLabels: ['Efectivo', 'Terminal Point', 'Transferencia', 'Pagos en Línea'] }
            };
        }

        const salesByType = populatedSales.reduce((acc, sale) => {
            const saleTotal = getSaleActualRevenue(sale);
            if (saleTotal <= 0) return acc;

            if (sale.isFutureDayDeposit) {
                acc['Anticipos días posteriores'] = (acc['Anticipos días posteriores'] || 0) + saleTotal;
                return acc;
            }

            const computedSaleSubtotal = sale.subtotal || sale.items?.reduce((sum, it: any) => sum + (it.subtotal ?? (((it.precio || 0) * (it.cantidad || 1)))), 0) || saleTotal || 1;

            if (sale.items && Array.isArray(sale.items) && sale.items.length > 0) {
                sale.items.forEach(item => {
                    const type = (item as any).tipo === 'producto'
                        ? 'Productos'
                        : (item as any).tipo === 'recarga_monedero' || sale.tipo_venta === 'recarga_monedero'
                            ? 'Recargas Saldo'
                            : 'Servicios';
                    const itemSubtotal = (item as any).subtotal ?? (((item as any).precio || 0) * ((item as any).cantidad || 1));
                    const proportion = computedSaleSubtotal > 0 ? (itemSubtotal / computedSaleSubtotal) : 0;
                    const proportionalTotal = proportion * saleTotal;
                    acc[type] = (acc[type] || 0) + proportionalTotal;
                });
            } else {
                const fallbackType = sale.tipo_venta === 'recarga_monedero' ? 'Recargas Saldo' : 'Servicios';
                acc[fallbackType] = (acc[fallbackType] || 0) + saleTotal;
            }
            return acc;
        }, {} as Record<string, number>);

        const salesByPaymentMethod = populatedSales.reduce((acc, sale) => {
            const actualRevenue = getSaleActualRevenue(sale);
            if (actualRevenue <= 0) return acc;

            const walletAmount = Math.max(0, Number((sale as any).pago_monedero ?? sale.detalle_pago_combinado?.monedero ?? 0));
            const nonWalletRevenue = Math.max(0, actualRevenue - walletAmount);

            if (sale.metodo_pago === 'combinado') {
                const combinedEfectivo = sale.detalle_pago_combinado?.efectivo || 0;
                const combinedTarjeta = sale.detalle_pago_combinado?.tarjeta || 0;
                const combinedTransferencia = sale.detalle_pago_combinado?.transferencia || 0;
                const combinedOnline = sale.detalle_pago_combinado?.pagos_en_linea || 0;
                const combinedSum = combinedEfectivo + combinedTarjeta + combinedTransferencia + combinedOnline;

                if (combinedSum > 0 && Math.abs(combinedSum - nonWalletRevenue) > 0.01) {
                    const propinaVal = Number(sale.propina) || 0;
                    const pMetodo = (sale as any).propina_metodo;
                    if (propinaVal > 0 && pMetodo && Math.abs(combinedSum - (nonWalletRevenue + propinaVal)) < 0.05) {
                        let adjE = combinedEfectivo;
                        let adjT = combinedTarjeta;
                        let adjTr = combinedTransferencia;
                        let adjO = combinedOnline;
                        if (pMetodo === 'tarjeta') adjT = Math.max(0, adjT - propinaVal);
                        else if (pMetodo === 'efectivo') adjE = Math.max(0, adjE - propinaVal);
                        else if (pMetodo === 'transferencia') adjTr = Math.max(0, adjTr - propinaVal);
                        else if (pMetodo === 'mercadopago' || pMetodo === 'en_linea') adjO = Math.max(0, adjO - propinaVal);

                        acc['Efectivo'] = (acc['Efectivo'] || 0) + adjE;
                        acc['Terminal Point'] = (acc['Terminal Point'] || 0) + adjT;
                        acc['Transferencia'] = (acc['Transferencia'] || 0) + adjTr;
                        if (adjO > 0) acc['Pagos en Línea'] = (acc['Pagos en Línea'] || 0) + adjO;
                    } else {
                        const factor = nonWalletRevenue / combinedSum;
                        acc['Efectivo'] = (acc['Efectivo'] || 0) + (combinedEfectivo * factor);
                        acc['Terminal Point'] = (acc['Terminal Point'] || 0) + (combinedTarjeta * factor);
                        acc['Transferencia'] = (acc['Transferencia'] || 0) + (combinedTransferencia * factor);
                        if (combinedOnline > 0) {
                            acc['Pagos en Línea'] = (acc['Pagos en Línea'] || 0) + (combinedOnline * factor);
                        }
                    }
                } else {
                    acc['Efectivo'] = (acc['Efectivo'] || 0) + combinedEfectivo;
                    acc['Terminal Point'] = (acc['Terminal Point'] || 0) + combinedTarjeta;
                    acc['Transferencia'] = (acc['Transferencia'] || 0) + combinedTransferencia;
                    if (combinedOnline > 0) {
                        acc['Pagos en Línea'] = (acc['Pagos en Línea'] || 0) + combinedOnline;
                    }
                }
                if (walletAmount > 0) {
                    acc['Saldo Pase Alfa'] = (acc['Saldo Pase Alfa'] || 0) + walletAmount;
                }
            } else {
                const method = sale.metodo_pago;
                const amount = actualRevenue;

                // Map payment methods into standard buckets
                let bucket = 'Efectivo';
                const lower = (method || '').toLowerCase().trim();
                if (lower === 'monedero' || lower === 'saldo_pase_alfa' || lower === 'saldo pase alfa') {
                    bucket = 'Saldo Pase Alfa';
                } else if (lower === 'tarjeta' || lower === 'terminal' || lower === 'terminal_point' || lower === 'terminal point') {
                    bucket = 'Terminal Point';
                } else if (lower === 'transferencia' || lower === 'spei') {
                    bucket = 'Transferencia';
                } else if (lower === 'mercadopago' || lower === 'mercado_pago' || lower === 'pagos en linea' || lower === 'pagos_en_linea' || lower === 'en_linea' || lower === 'online' || (!method && sale.pago_estado === 'deposit_paid')) {
                    bucket = 'Pagos en Línea';
                } else if (lower === 'efectivo') {
                    bucket = 'Efectivo';
                } else {
                    bucket = lower ? (lower.charAt(0).toUpperCase() + lower.slice(1)) : 'Otro';
                }

                if (walletAmount > 0 && bucket !== 'Saldo Pase Alfa') {
                    acc[bucket] = (acc[bucket] || 0) + nonWalletRevenue;
                    acc['Saldo Pase Alfa'] = (acc['Saldo Pase Alfa'] || 0) + walletAmount;
                } else {
                    acc[bucket] = (acc[bucket] || 0) + amount;
                }
            }
            return acc;
        }, {} as Record<string, number>);

        const totalSales = populatedSales.reduce((acc, sale) => {
            return acc + getSaleActualRevenue(sale);
        }, 0);

        const totalSalesDataLabels = ['Servicios', 'Productos', 'Anticipos días posteriores'];
        if ((salesByType['Recargas Saldo'] || 0) > 0) {
            totalSalesDataLabels.push('Recargas Saldo');
        }

        return {
            totalSales: {
                data: Object.entries(salesByType).map(([name, value]) => ({ name, value })),
                total: totalSales,
                dataLabels: totalSalesDataLabels,
            },
            paymentMethods: {
                data: Object.entries(salesByPaymentMethod).map(([name, value]) => ({ name, value })),
                total: totalSales, // Ensure totals match
                dataLabels: ['Efectivo', 'Terminal Point', 'Transferencia', 'Pagos en Línea']
            },
        };
    }, [populatedSales]);

    return {
        sales: populatedSales,
        loading,
        salesData
    };
}
