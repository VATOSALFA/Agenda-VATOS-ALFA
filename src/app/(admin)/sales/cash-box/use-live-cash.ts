import { useMemo } from 'react';
import { useFirestoreQuery } from '@/hooks/use-firestore';
import { where, orderBy, limit, Timestamp, type QueryConstraint } from 'firebase/firestore';
import { startOfDay } from "date-fns";
import type { Sale, Egreso, IngresoManual, CashClosing } from '@/lib/types';
import { roundMoney } from '@/lib/utils';

export function useLiveCash(selectedLocalId: string, queryKey: number) {
    // 1. Get Last Cut
    const lastCutConstraints = useMemo(() => {
        if (selectedLocalId === 'todos') return [orderBy('fecha_corte', 'desc'), limit(1)];
        return [where('local_id', '==', selectedLocalId), orderBy('fecha_corte', 'desc'), limit(1)];
    }, [selectedLocalId]);

    const { data: lastCuts, loading: cutsLoading } = useFirestoreQuery<CashClosing>(
        'cortes_caja',
        `last-cut-${selectedLocalId}`,
        ...lastCutConstraints
    );
    const lastCut = lastCuts?.[0];

    const liveStartDate = useMemo(() => {
        if (lastCut?.fecha_corte) {
            return typeof lastCut.fecha_corte.toDate === 'function'
                ? lastCut.fecha_corte.toDate()
                : new Date(lastCut.fecha_corte as any);
        }
        // Si nunca han hecho un corte, asumimos que el turno empezó hoy. 
        // Esto evita que Firebase descargue todo el historial histórico desde 1970.
        return startOfDay(new Date());
    }, [lastCut]);

    const baseCash = useMemo(() => {
        if (!lastCut) return 0;

        // Use total_sistema as the base for the next period to maintain continuity
        // and ignore manual counts/inputs from the modal ("No impact").
        // This effectively treats the cash cut as a snapshot/audit rather than a reset.
        if (lastCut.total_sistema !== undefined) {
            return lastCut.total_sistema;
        }

        // Fallback for legacy data
        if (lastCut.monto_entregado < 0 && lastCut.total_calculado !== undefined) {
            return lastCut.total_calculado;
        }
        return lastCut.fondo_base || 0;
    }, [lastCut]);

    // 2. Fetch Live Data (Transactions SINCE last cut)
    // Esperar a que lastCuts cargue evita abrir listeners temporales que se destruyen al resolver liveStartDate.
    const liveQueryKey = `live-${selectedLocalId}-${liveStartDate.getTime()}`;

    const { data: liveSales, loading: salesLoading } = useFirestoreQuery<Sale>(!cutsLoading ? 'ventas' : null, `sales-${liveQueryKey}`, ...useMemo(() => {
        const c: QueryConstraint[] = [];
        if (selectedLocalId !== 'todos') c.push(where('local_id', '==', selectedLocalId));
        // Safe fetch: Get everything from the start of the day of the last cut
        c.push(where('fecha_hora_venta', '>=', Timestamp.fromDate(startOfDay(liveStartDate))));
        return c;
    }, [selectedLocalId, liveStartDate]));

    const { data: liveIngresos, loading: ingresosLoading } = useFirestoreQuery<IngresoManual>(!cutsLoading ? 'ingresos_manuales' : null, `ingresos-${liveQueryKey}`, ...useMemo(() => {
        const c: QueryConstraint[] = [];
        if (selectedLocalId !== 'todos') c.push(where('local_id', '==', selectedLocalId));
        c.push(where('fecha', '>=', Timestamp.fromDate(startOfDay(liveStartDate))));
        return c;
    }, [selectedLocalId, liveStartDate]));

    const { data: liveEgresos, loading: egresosLoading } = useFirestoreQuery<Egreso>(!cutsLoading ? 'egresos' : null, `egresos-${liveQueryKey}`, ...useMemo(() => {
        const c: QueryConstraint[] = [];
        if (selectedLocalId !== 'todos') c.push(where('local_id', '==', selectedLocalId));
        c.push(where('fecha', '>=', Timestamp.fromDate(startOfDay(liveStartDate))));
        return c;
    }, [selectedLocalId, liveStartDate]));

    // 3. Calculate Live Cash
    const liveCashInBox = useMemo(() => {
        const isAfterCut = (date: Date | Timestamp | undefined | null) => {
            if (!date) return false;
            const d = date instanceof Timestamp
                ? date.toDate()
                : typeof (date as any).toDate === 'function'
                    ? (date as any).toDate()
                    : new Date(date as any);
            return d > liveStartDate;
        };

        const salesCash = liveSales
            .filter(s => isAfterCut(s.fecha_hora_venta))
            .filter(s => s.pago_estado !== 'Pendiente' && (s.pago_estado as string) !== 'pendiente' && (s as any).estado_venta !== 'cancelada')
            .filter(s => s.modalidad_sucursal !== 'sin_recepcionista' && !(Number(s.efectivo_retenido_barbero || 0) > 0))
            .filter(s => s.metodo_pago === 'efectivo' || s.metodo_pago === 'combinado')
            .reduce((sum, sale) => {
                // If this is a retained deposit whose cash was collected before this cut/shift, it did NOT enter cash in this shift
                if (sale.tipo_venta === 'anticipo_retenido') {
                    const depositDate = sale.deposit_paid_at || (sale as any).fecha_pago || (sale as any).fecha_pago_anticipo;
                    if (!isAfterCut(depositDate)) {
                        return sum;
                    }
                }

                // If this sale had a deposit paid in cash BEFORE this cut, don't count that prior deposit again in this shift
                const priorDeposit = Number(sale.anticipoPagado || sale.monto_anticipo || 0);
                const priorDepositPaidBeforeCut = (sale.deposit_paid_at && !isAfterCut(sale.deposit_paid_at) && priorDeposit > 0)
                    ? priorDeposit
                    : 0;

                const netAlreadyExcludesDeposit = Boolean((sale as any).deposit_sale_id) ||
                    (priorDeposit > 0 && sale.monto_pagado_real !== undefined &&
                        sale.monto_pagado_real <= (sale.total || 0) - priorDeposit + 0.05 + Number(sale.propina || 0));

                if (sale.metodo_pago === 'efectivo') {
                    const amount = (sale.monto_pagado_real !== undefined && sale.monto_pagado_real < sale.total)
                        ? (netAlreadyExcludesDeposit
                            ? Math.max(0, sale.monto_pagado_real)
                            : Math.max(0, sale.monto_pagado_real - priorDepositPaidBeforeCut))
                        : Math.max(0, (sale.total || 0) - priorDepositPaidBeforeCut);
                    return sum + amount;
                }
                const combCash = sale.detalle_pago_combinado?.efectivo || 0;
                const combSum = combCash +
                    (sale.detalle_pago_combinado?.tarjeta || 0) +
                    (sale.detalle_pago_combinado?.transferencia || 0) +
                    (sale.detalle_pago_combinado?.pagos_en_linea || 0);
                const combinedAlreadyExcludesDeposit = Boolean((sale as any).deposit_sale_id) ||
                    (priorDeposit > 0 && combSum <= (sale.total || 0) - priorDeposit + 0.05 + Number(sale.propina || 0));
                return sum + (combinedAlreadyExcludesDeposit ? combCash : Math.max(0, combCash - priorDepositPaidBeforeCut));
            }, 0);

        const ingresosCash = liveIngresos
            .filter(i => isAfterCut(i.fecha))
            .reduce((sum, i) => sum + i.monto, 0);

        const egresosCash = liveEgresos
            .filter(e => {
                if (!isAfterCut(e.fecha)) return false;
                if (e.source === 'finanzas') return false;
                const financeConcepts = ['Pago de renta', 'Insumos', 'Publicidad', 'Internet', 'Costos fijos', 'Nómina'];
                if (financeConcepts.includes(e.concepto)) return false;
                return true;
            })
            .reduce((sum, e) => sum + e.monto, 0);

        return roundMoney(baseCash + salesCash + ingresosCash - egresosCash);
    }, [baseCash, liveSales, liveIngresos, liveEgresos, liveStartDate]);

    return {
        liveCashInBox,
        loading: cutsLoading || salesLoading || ingresosLoading || egresosLoading,
        lastCutDate: liveStartDate
    };
}
