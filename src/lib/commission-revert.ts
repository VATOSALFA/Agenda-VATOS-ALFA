import {
  collection,
  doc,
  getDoc,
  getDocs,
  query,
  Timestamp,
  where,
  type Firestore,
  type WriteBatch,
} from 'firebase/firestore';
import { endOfDay, startOfDay } from 'date-fns';
import type { Egreso, Sale } from '@/lib/types';

/**
 * Añade al batch de eliminación de egreso la reversión completa de pagos de comisión,
 * propinas y efectivo retenido descontado en comisión (ambos flujos: Detalles estructurados
 * y fallback heurístico del mismo día).
 */
export async function appendCommissionRevertToBatch(
  batch: WriteBatch,
  db: Firestore,
  egresoToDelete: Egreso
): Promise<void> {
  if (egresoToDelete.concepto !== 'Pago de Comisión y Propinas') {
    return;
  }

  const professionalId = egresoToDelete.aQuien;
  const details = (egresoToDelete as any).commission_payment_details;

  if (details) {
    const { saleItemIds, tipSaleIds, cashRetainedSaleIds } = details;
    const salesToUpdate = new Map<
      string,
      { itemsToUnpay: number[]; unpayTip: boolean; unmarkCashRetained: boolean }
    >();

    const ensureEntry = (saleId: string) => {
      if (!salesToUpdate.has(saleId)) {
        salesToUpdate.set(saleId, {
          itemsToUnpay: [],
          unpayTip: false,
          unmarkCashRetained: false,
        });
      }
      return salesToUpdate.get(saleId)!;
    };

    saleItemIds?.forEach((detail: { saleId: string; itemIndex: number }) => {
      ensureEntry(detail.saleId).itemsToUnpay.push(detail.itemIndex);
    });

    tipSaleIds?.forEach((saleId: string) => {
      ensureEntry(saleId).unpayTip = true;
    });

    cashRetainedSaleIds?.forEach((saleId: string) => {
      ensureEntry(saleId).unmarkCashRetained = true;
    });

    for (const [saleId, changes] of Array.from(salesToUpdate.entries())) {
      const saleRef = doc(db, 'ventas', saleId);
      const saleSnap = await getDoc(saleRef);
      if (!saleSnap.exists()) continue;

      const saleData = saleSnap.data() as Sale;
      const newItems = [...(saleData.items || [])];
      let modified = false;

      changes.itemsToUnpay.forEach((index) => {
        if (newItems[index]) {
          newItems[index].commissionPaid = false;
          modified = true;
        }
      });

      const updateData: any = {};
      if (modified) updateData.items = newItems;
      if (changes.unpayTip) {
        const currentPaidTo = saleData.tipsPaidTo || [];
        updateData.tipsPaidTo = currentPaidTo.filter((id) => id !== professionalId);
        if (updateData.tipsPaidTo.length === 0) updateData.tipPaid = false;
      }
      if (changes.unmarkCashRetained) {
        updateData.efectivo_descontado_en_comision = false;
      }

      if (Object.keys(updateData).length > 0) {
        batch.update(saleRef, updateData);
      }
    }
    return;
  }

  // Fallback heurístico para pagos antiguos sin commission_payment_details
  const expenseDate =
    egresoToDelete.fecha instanceof Timestamp
      ? egresoToDelete.fecha.toDate()
      : new Date(egresoToDelete.fecha);
  const start = startOfDay(expenseDate);
  const end = endOfDay(expenseDate);

  const salesQuery = query(
    collection(db, 'ventas'),
    where('fecha_hora_venta', '>=', Timestamp.fromDate(start)),
    where('fecha_hora_venta', '<=', Timestamp.fromDate(end))
  );

  const salesSnap = await getDocs(salesQuery);

  salesSnap.forEach((docSnap) => {
    const sale = docSnap.data() as Sale;
    let modified = false;
    const newItems = [...(sale.items || [])];

    newItems.forEach((item, index) => {
      if (item.barbero_id === professionalId && item.commissionPaid) {
        newItems[index].commissionPaid = false;
        modified = true;
      }
    });

    const updateData: any = {};
    if (modified) updateData.items = newItems;

    const isProfessionalInvolved = sale.items?.some((i) => i.barbero_id === professionalId);
    if (isProfessionalInvolved && (sale.tipPaid || (sale.tipsPaidTo && sale.tipsPaidTo.length > 0))) {
      const currentPaidTo = sale.tipsPaidTo || [];
      updateData.tipsPaidTo = currentPaidTo.filter((id) => id !== professionalId);
      if (updateData.tipsPaidTo.length === 0) updateData.tipPaid = false;
    }

    if (isProfessionalInvolved && sale.efectivo_descontado_en_comision) {
      updateData.efectivo_descontado_en_comision = false;
    }

    if (Object.keys(updateData).length > 0) {
      batch.update(docSnap.ref, updateData);
    }
  });
}
