
import { useMemo, useState, useEffect, useRef } from 'react';
import type { DateRange } from "react-day-picker";
import { startOfDay, endOfDay } from "date-fns";
import { where, Timestamp, type QueryConstraint, doc, getDoc, collection, query, getDocs, documentId } from 'firebase/firestore';
import { db } from "@/lib/firebase-client";
import { useFirestoreQuery } from "@/hooks/use-firestore";
import type { Sale, Egreso, IngresoManual, Client, Profesional, Local, User } from "@/lib/types";
import { roundMoney } from '@/lib/utils';

export interface CashBoxFilters {
    dateRange: DateRange | undefined;
    localId: string;
}

export function useCashBoxData(activeFilters: CashBoxFilters, queryKey: number) {
    const { dateRange, localId } = activeFilters;

    // 1. Build Query Constraints
    const salesQueryConstraints = useMemo(() => {
        const constraints: QueryConstraint[] = [];
        // Candado de seguridad: Si se borra la fecha por accidente, asume "Hoy".
        const fromDate = dateRange?.from || new Date();
        const toDate = dateRange?.to || new Date();
        
        constraints.push(where('fecha_hora_venta', '>=', Timestamp.fromDate(startOfDay(fromDate))));
        constraints.push(where('fecha_hora_venta', '<=', Timestamp.fromDate(endOfDay(toDate))));
        
        if (localId !== 'todos') {
            constraints.push(where('local_id', '==', localId));
        }
        return constraints;
    }, [dateRange, localId]);

    const egresosQueryConstraints = useMemo(() => {
        const constraints: QueryConstraint[] = [];
        const fromDate = dateRange?.from || new Date();
        const toDate = dateRange?.to || new Date();
        
        constraints.push(where('fecha', '>=', Timestamp.fromDate(startOfDay(fromDate))));
        constraints.push(where('fecha', '<=', Timestamp.fromDate(endOfDay(toDate))));
        
        if (localId !== 'todos') {
            constraints.push(where('local_id', '==', localId));
        }
        return constraints;
    }, [dateRange, localId]);

    const ingresosQueryConstraints = useMemo(() => {
        const constraints: QueryConstraint[] = [];
        const fromDate = dateRange?.from || new Date();
        const toDate = dateRange?.to || new Date();
        
        constraints.push(where('fecha', '>=', Timestamp.fromDate(startOfDay(fromDate))));
        constraints.push(where('fecha', '<=', Timestamp.fromDate(endOfDay(toDate))));
        
        if (localId !== 'todos') {
            constraints.push(where('local_id', '==', localId));
        }
        return constraints;
    }, [dateRange, localId]);


    // 2. Fetch Data
    const { data: sales, loading: salesLoading } = useFirestoreQuery<Sale>(
        'ventas',
        `sales-${queryKey}`,
        ...salesQueryConstraints
    );

    const { data: allEgresos, loading: egresosLoading } = useFirestoreQuery<Egreso>(
        'egresos',
        `egresos-${queryKey}`,
        ...egresosQueryConstraints
    );

    const { data: allIngresos, loading: ingresosLoading } = useFirestoreQuery<IngresoManual>(
        'ingresos_manuales',
        `ingresos-${queryKey}`,
        ...ingresosQueryConstraints
    );

    const { data: locales, loading: localesLoading } = useFirestoreQuery<Local>('locales');
    const { data: professionals, loading: professionalsLoading } = useFirestoreQuery<Profesional>('profesionales');
    const { data: users, loading: usersLoading } = useFirestoreQuery<User>('usuarios');

    // 2.b Fetch ONLY needed clients in fast batched queries (30 per chunk)
    const fetchedClientIds = useRef<Set<string>>(new Set());
    const [clientsInSales, setClientsInSales] = useState<Client[]>([]);
    const [clientsLoading, setClientsLoading] = useState(false);

    useEffect(() => {
        if (!sales || sales.length === 0) return;

        const uniqueClientIds = Array.from(new Set(sales.map(s => s.cliente_id).filter(Boolean)));
        const idsToFetch = uniqueClientIds.filter(id => !fetchedClientIds.current.has(id));

        if (idsToFetch.length > 0) {
            const fetchClientsBatch = async () => {
                setClientsLoading(true);
                try {
                    const CHUNK_SIZE = 30;
                    const chunks: string[][] = [];
                    for (let i = 0; i < idsToFetch.length; i += CHUNK_SIZE) {
                        chunks.push(idsToFetch.slice(i, i + CHUNK_SIZE));
                    }

                    const batchPromises = chunks.map(chunk =>
                        getDocs(query(collection(db, 'clientes'), where(documentId(), 'in', chunk)))
                    );

                    const snapshots = await Promise.all(batchPromises);
                    const newClients: Client[] = [];
                    snapshots.forEach(snapshot => {
                        snapshot.docs.forEach(docSnap => {
                            if (!fetchedClientIds.current.has(docSnap.id)) {
                                fetchedClientIds.current.add(docSnap.id);
                                newClients.push({ id: docSnap.id, ...docSnap.data() } as Client);
                            }
                        });
                    });
                    setClientsInSales(prev => [...prev, ...newClients]);
                } catch (err) {
                    console.error("Error fetching batched clients", err);
                } finally {
                    setClientsLoading(false);
                }
            };
            fetchClientsBatch();
        }
    }, [sales]);

    const loading = salesLoading || egresosLoading || ingresosLoading || localesLoading || professionalsLoading || usersLoading;

    // 3. Filter in Memory (Local for Egresos/Ingresos if needed - though query constraints handles some, local filtering for egresos/ingresos was partly manual in original?)
    // Original code: egresos = activeFilters.localId === 'todos' ? allEgresos : allEgresos.filter...
    // My constraints for sales included localId.
    // Original code constraints for egresos/ingresos ONLY included dates. Then filter in memory. Why? Maybe to fetch all and filter client side?
    // I will stick to original logic: Fetch by date, Filter by local in memory.

    const egresos = useMemo(() => {
        let filtered = localId === 'todos'
            ? allEgresos
            : allEgresos.filter(e => e.local_id === localId);

        filtered = filtered.filter(e => {
            if (e.source === 'finanzas') return false;
            const financeConcepts = ['Pago de renta', 'Insumos', 'Publicidad', 'Internet', 'Costos fijos', 'Nómina'];
            if (financeConcepts.includes(e.concepto)) return false;
            return true;
        });

        return [...filtered].sort((a, b) => {
            const tA = a.fecha instanceof Timestamp ? a.fecha.toMillis() : 0;
            const tB = b.fecha instanceof Timestamp ? b.fecha.toMillis() : 0;
            return tB - tA;
        });
    }, [allEgresos, localId]);

    const ingresos = useMemo(() => {
        let filtered = localId === 'todos'
            ? allIngresos
            : allIngresos.filter(i => i.local_id === localId);

        return [...filtered].sort((a, b) => {
            const tA = a.fecha instanceof Timestamp ? a.fecha.toMillis() : 0;
            const tB = b.fecha instanceof Timestamp ? b.fecha.toMillis() : 0;
            return tB - tA;
        });
    }, [allIngresos, localId]);

    // 4. Populate Data
    const clientMap = useMemo(() => {
        if (!clientsInSales) return new Map();
        return new Map(clientsInSales.map(c => [c.id, c]));
    }, [clientsInSales]);

    const professionalMap = useMemo(() => {
        if (professionalsLoading || usersLoading) return new Map();
        const map = new Map<string, string>();
        if (professionals) {
            professionals.forEach(p => map.set(p.id, p.name));
        }
        if (users) {
            users.forEach(u => map.set(u.id, u.name));
        }
        return map;
    }, [professionals, users, professionalsLoading, usersLoading]);

    const localMap = useMemo(() => new Map(locales.map(l => [l.id, l.name])), [locales]);


    const salesWithClientData = useMemo(() => {
        if (salesLoading) return [];
        const validSales = sales.filter(
            sale =>
                sale.pago_estado !== 'Pendiente' &&
                (sale.pago_estado as string) !== 'pendiente' &&
                (sale as any).estado_venta !== 'cancelada'
        );
        const sortedSales = [...validSales].sort((a, b) => {
            const tA = a.fecha_hora_venta instanceof Timestamp ? a.fecha_hora_venta.toMillis() : 0;
            const tB = b.fecha_hora_venta instanceof Timestamp ? b.fecha_hora_venta.toMillis() : 0;
            return tB - tA;
        });
        return sortedSales.map(sale => ({
            ...sale,
            client: clientMap.get(sale.cliente_id) || (sale as any).customer || ((sale as any).cliente_nombre ? ({ nombre: (sale as any).cliente_nombre } as Client) : undefined)
        }));
    }, [sales, clientMap, salesLoading]);

    const egresosWithData = useMemo(() => {
        if (egresosLoading || professionalsLoading) return [];
        return egresos.map(egreso => ({
            ...egreso,
            aQuienNombre: professionalMap.get(egreso.aQuien) || egreso.aQuien
        }))
    }, [egresos, professionalMap, egresosLoading, professionalsLoading]);


    // 5. Calculate Totals
    const ingresosManualesTotal = useMemo(() => roundMoney(ingresos.reduce((sum, i) => sum + i.monto, 0)), [ingresos]);

    const totalVentasFacturadas = useMemo(() => roundMoney(salesWithClientData.reduce((sum, sale) => {
        const depositDate = sale.deposit_paid_at?.toDate?.() || 
                           (sale.deposit_paid_at instanceof Date ? sale.deposit_paid_at : null) ||
                           (sale as any).fecha_pago?.toDate?.() ||
                           ((sale as any).fecha_pago instanceof Date ? (sale as any).fecha_pago : null);
        const fromDate = dateRange?.from ? startOfDay(dateRange.from) : null;

        // Si es un anticipo retenido por inasistencia cuyo dinero se cobró en un día anterior al rango, no ingresó dinero hoy
        if (sale.tipo_venta === 'anticipo_retenido' && depositDate && fromDate && depositDate < fromDate) {
            return sum;
        }

        const priorDeposit = Number(sale.anticipoPagado || sale.monto_anticipo || 0);
        const depositPaidBeforeRange = (depositDate && fromDate && depositDate < fromDate && priorDeposit > 0)
            ? priorDeposit
            : 0;

        // Si monto_pagado_real < sale.total y existe deposit_sale_id (o monto_pagado_real ya refleja únicamente
        // el saldo remanente tras restar el anticipo), NO volver a restar depositPaidBeforeRange.
        const netAlreadyExcludesDeposit = Boolean((sale as any).deposit_sale_id) ||
            (priorDeposit > 0 && sale.monto_pagado_real !== undefined &&
                sale.monto_pagado_real <= (sale.total || 0) - priorDeposit + 0.05 + Number(sale.propina || 0));

        const amount = (sale.monto_pagado_real !== undefined && sale.monto_pagado_real < sale.total)
            ? (netAlreadyExcludesDeposit
                ? Math.max(0, sale.monto_pagado_real)
                : Math.max(0, sale.monto_pagado_real - depositPaidBeforeRange))
            : Math.max(0, (sale.total || 0) - depositPaidBeforeRange);
        return sum + amount;
    }, 0)), [salesWithClientData, dateRange]);

    const totalEgresos = useMemo(() => roundMoney(egresos.reduce((sum, egreso) => sum + egreso.monto, 0)), [egresos]);

    return {
        sales: salesWithClientData,
        egresos: egresosWithData,
        ingresos,
        loading,
        totals: {
            ventas: totalVentasFacturadas,
            ingresosManuales: ingresosManualesTotal,
            egresos: totalEgresos,
            flujo: roundMoney(totalVentasFacturadas + ingresosManualesTotal - totalEgresos)
        },
        maps: {
            client: clientMap,
            professional: professionalMap,
            local: localMap
        },
        raw: {
            locales // needed for dropdown
        }
    };
}
