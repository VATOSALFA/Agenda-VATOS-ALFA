
'use client';

import { useState, useEffect } from 'react';
import dynamic from 'next/dynamic';
import { useAuth } from '@/contexts/firebase-auth-context';
import { useLocal } from '@/contexts/local-context';
import { useFirestoreQuery } from '@/hooks/use-firestore';

const NewReservationForm = dynamic(
  () => import('@/components/reservations/new-reservation-form').then((m) => m.NewReservationForm),
  { ssr: false }
);
const BlockScheduleForm = dynamic(
  () => import('@/components/reservations/block-schedule-form').then((m) => m.BlockScheduleForm),
  { ssr: false }
);
const NewSaleSheet = dynamic(
  () => import('@/components/sales/new-sale-sheet').then((m) => m.NewSaleSheet),
  { ssr: false }
);
const QRScannerModal = dynamic(
  () => import('@/components/qr/qr-scanner-modal').then((m) => m.QRScannerModal),
  { ssr: false }
);

export default function AppInitializer() {
  const { user } = useAuth();
  const { selectedLocalId, setSelectedLocalId } = useLocal();
  const { data: locales } = useFirestoreQuery<any>('locales');

  const [isReservationModalOpen, setIsReservationModalOpen] = useState(false);
  const [reservationInitialData, setReservationInitialData] = useState<any>(null);

  const [isBlockScheduleModalOpen, setIsBlockScheduleModalOpen] = useState(false);
  const [blockInitialData, setBlockInitialData] = useState<any>(null);

  const [isSaleSheetOpen, setIsSaleSheetOpen] = useState(false);
  const [saleInitialData, setSaleInitialData] = useState<any>(null);

  const [isQrScannerOpen, setIsQrScannerOpen] = useState(false);
  const [qrScannerFromCashbox, setQrScannerFromCashbox] = useState(false);

  const [saleTrigger, setSaleTrigger] = useState(0);
  const onDataRefresh = () => {};


  useEffect(() => {
    // Global Local Initialization Logic
    if (user?.local_id) {
      // Enforce assigned local from user profile
      if (selectedLocalId !== user.local_id) {
        setSelectedLocalId(user.local_id);
      }
    } else if (!selectedLocalId && locales.length > 0) {
      // Default to first local if none selected (for admins)
      setSelectedLocalId(locales[0].id);
    }
  }, [user, locales, selectedLocalId, setSelectedLocalId]);

  useEffect(() => {
    const handleNewReservation = (e: Event) => {
      const customEvent = e as CustomEvent;
      setReservationInitialData(customEvent.detail || null);
      setIsReservationModalOpen(true);
    };
    const handleNewBlock = (e: Event) => {
      const customEvent = e as CustomEvent;
      setBlockInitialData(customEvent.detail || null);
      setIsBlockScheduleModalOpen(true);
    };
    const handleNewSale = (e: Event) => {
      const customEvent = e as CustomEvent;
      setSaleInitialData(customEvent.detail || null);
      setIsSaleSheetOpen(true);
      setSaleTrigger(prev => prev + 1);
    };
    const handleOpenQrScanner = (e: Event) => {
      const customEvent = e as CustomEvent;
      setQrScannerFromCashbox(Boolean(customEvent?.detail?.fromCashbox));
      setIsQrScannerOpen(true);
    };

    document.addEventListener('new-reservation', handleNewReservation);
    document.addEventListener('new-block', handleNewBlock);
    document.addEventListener('new-sale', handleNewSale);
    document.addEventListener('open-qr-scanner', handleOpenQrScanner);

    return () => {
      document.removeEventListener('new-reservation', handleNewReservation);
      document.removeEventListener('new-block', handleNewBlock);
      document.removeEventListener('new-sale', handleNewSale);
      document.removeEventListener('open-qr-scanner', handleOpenQrScanner);
    };
  }, []);

  return (
    <>
      {isReservationModalOpen && (
        <NewReservationForm
          isOpen={isReservationModalOpen}
          onOpenChange={setIsReservationModalOpen}
          isDialogChild={false} // It's a standalone dialog
          onFormSubmit={onDataRefresh}
          initialData={reservationInitialData}
          isEditMode={!!reservationInitialData?.id}
        />
      )}

      {isBlockScheduleModalOpen && (
        <BlockScheduleForm
          isOpen={isBlockScheduleModalOpen}
          onOpenChange={setIsBlockScheduleModalOpen}
          onFormSubmit={onDataRefresh}
          initialData={blockInitialData}
        />
      )}

      {isSaleSheetOpen && (
        <NewSaleSheet
          isOpen={isSaleSheetOpen}
          onOpenChange={setIsSaleSheetOpen}
          initialData={saleInitialData}
          onSaleComplete={onDataRefresh}
          forceMaximize={saleTrigger}
        />
      )}

      {isQrScannerOpen && (
        <QRScannerModal
          isOpen={isQrScannerOpen}
          onOpenChange={(open) => {
            setIsQrScannerOpen(open);
            if (!open) setQrScannerFromCashbox(false);
          }}
          fromCashbox={qrScannerFromCashbox}
        />
      )}
    </>
  );
}
