'use client';

import React, { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import {
  addDoc,
  collection,
  doc,
  getDoc,
  increment,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
} from 'firebase/firestore';
import { format, startOfDay, endOfDay } from 'date-fns';
import { es } from 'date-fns/locale';
import {
  Award,
  Banknote,
  BellRing,
  Building2,
  Check,
  CheckCircle2,
  Clock,
  Coins,
  CreditCard,
  Delete,
  KeyRound,
  Loader2,
  Lock,
  LogOut,
  MapPin,
  Play,
  Plus,
  QrCode,
  Scissors,
  ShieldAlert,
  ShoppingBag,
  Smartphone,
  Trash2,
  Unlock,
  User,
  Wallet,
  X,
} from 'lucide-react';
import { auth as firebaseClientAuth, db, functions, httpsCallable } from '@/lib/firebase-client';
import {
  DEFAULT_SALDO_PASE_ALFA_CONFIG,
  getClientWalletBalance,
  normalizeSaldoPaseAlfaConfig,
  type SaldoPaseAlfaConfig,
} from '@/lib/wallet-config';
import { WalletTopupModal } from '@/components/sales/wallet-topup-modal';
import { QRScannerModal } from '@/components/qr/qr-scanner-modal';
import { useAuth } from '@/contexts/firebase-auth-context';
import { useLocal } from '@/contexts/local-context';
import { useFirestoreQuery } from '@/hooks/use-firestore';
import { useToast } from '@/hooks/use-toast';
import { cn, formatMoney } from '@/lib/utils';
import { isClientWithApp } from '@/lib/client-app-helper';
import { validateAndConsumeAuthCode } from '@/lib/auth-code-validator';
import { logAuditAction } from '@/lib/audit-logger';
import {
  cleanFirestoreObject,
  createSmartSaleRecord,
  finalizeSmartSaleLoyalty,
  getQrImageUrl,
  getSmartCartItemPricing,
  getSmartCartTotals,
  hydrateSmartCartItemsFromReservation,
  isAutomatedBranch,
  notifyClientDigitalReceiptInApp,
  notifyClientNoShowAntiFraudInApp,
  playSmartChime,
  revertPendingSmartTerminalSale,
  sendJanethAppNotification,
  type SmartCartItem,
} from '@/lib/smart-branch';
import {
  DEFAULT_COINS_CONFIG,
  DEFAULT_DECIMA_CONFIG,
  evaluateClientAlfaTier,
  type AlfaCoinsConfig,
  type DecimaCorteConfig,
} from '@/lib/benefit-security';
import type {
  Client,
  Local,
  Product,
  Profesional,
  Reservation,
  Sale,
  Service,
} from '@/lib/types';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@/components/ui/dialog';

interface StationDraftItem extends SmartCartItem {
  uid: string;
  isLockedOriginal: boolean;
}

const TIP_PRESETS = [0, 20, 30, 50];

function maskPhoneForStation(phone?: string): string {
  const digits = String(phone || '').replace(/\D/g, '');
  if (digits.length < 4) return 'Sin teléfono';
  return `••••••${digits.slice(-4)}`;
}

function formatTimestampHour(ts: any): string | null {
  if (!ts) return null;
  try {
    const d = ts.toDate ? ts.toDate() : ts.seconds ? new Date(ts.seconds * 1000) : new Date(ts);
    if (isNaN(d.getTime())) return null;
    return format(d, 'HH:mm');
  } catch {
    return null;
  }
}

function EstacionContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { user } = useAuth();
  const { selectedLocalId, setSelectedLocalId } = useLocal();
  const { toast } = useToast();

  const urlLocalId = searchParams.get('local_id');
  const urlBarberId = searchParams.get('barbero_id');

  const { data: locales = [], loading: localesLoading } = useFirestoreQuery<Local>('locales');
  const { data: allProfessionals = [] } = useFirestoreQuery<Profesional>('profesionales');
  const { data: allServices = [] } = useFirestoreQuery<Service>('servicios');
  const { data: allProducts = [] } = useFirestoreQuery<Product>('productos');
  const { data: clients = [] } = useFirestoreQuery<Client>('clientes');
  const { data: terminals = [] } = useFirestoreQuery<any>('terminales');

  const [activeLocalId, setActiveLocalId] = useState<string>('');
  const [currentTime, setCurrentTime] = useState<Date>(() => new Date());

  // Estado de sesión por Barbero en su Mini-Tablet
  const [unlockedBarberId, setUnlockedBarberId] = useState<string | null>(null);
  const [pendingLoginBarber, setPendingLoginBarber] = useState<Profesional | null>(null);
  const [pinInput, setPinInput] = useState('');
  const [newPinToSave, setNewPinToSave] = useState('');
  const [isVerifyingPin, setIsVerifyingPin] = useState(false);

  // Datos bancarios para transferencia SPEI y links de App Móvil
  const [bankInfo, setBankInfo] = useState<{ bank: string; accountHolder: string; clabe: string }>({
    bank: '',
    accountHolder: '',
    clabe: '',
  });
  const [appLinks, setAppLinks] = useState<{ playStoreUrl: string; appStoreUrl: string }>({
    playStoreUrl: '',
    appStoreUrl: '',
  });
  const [isAppQrModalOpen, setIsAppQrModalOpen] = useState(false);

  // Reservas y Ventas del día en tiempo real
  const [todayReservations, setTodayReservations] = useState<Reservation[]>([]);
  const [todayBranchSales, setTodayBranchSales] = useState<Sale[]>([]);
  const knownWaitingIdsRef = useRef<Set<string>>(new Set());
  const initialLoadDoneRef = useRef<boolean>(false);

  // Modal de Cuenta / Extras / Cobro de una Cita
  const [selectedResForManage, setSelectedResForManage] = useState<Reservation | null>(null);
  const [draftItems, setDraftItems] = useState<StationDraftItem[]>([]);
  const [isAddCatalogOpen, setIsAddCatalogOpen] = useState(false);
  const [catalogTab, setCatalogTab] = useState<'servicios' | 'productos'>('servicios');
  const [catalogSearch, setCatalogSearch] = useState('');

  // Desbloqueo antifraude de conceptos preseleccionados (requiere código de 4 dígitos)
  const [isUnlockItemsOpen, setIsUnlockItemsOpen] = useState(false);
  const [unlockAuthCode, setUnlockAuthCode] = useState('');
  const [itemsUnlockedByAdmin, setItemsUnlockedByAdmin] = useState(false);
  const [isValidatingUnlock, setIsValidatingUnlock] = useState(false);

  // Modal de Cobro en Estación
  const [isCheckoutOpen, setIsCheckoutOpen] = useState(false);
  const [paymentMethod, setPaymentMethod] = useState<'mercadopago' | 'efectivo' | 'transferencia'>('mercadopago');
  const [useClientWallet, setUseClientWallet] = useState<boolean>(true);
  const [useStationAlfaCoins, setUseStationAlfaCoins] = useState<boolean>(false);
  const [useStationVipCourtesy, setUseStationVipCourtesy] = useState<boolean>(false);
  const [appliedStationBenefit, setAppliedStationBenefit] = useState<any | null>(null);
  const [isStationQrOpen, setIsStationQrOpen] = useState<boolean>(false);
  const [isWalletTopupOpen, setIsWalletTopupOpen] = useState<boolean>(false);
  const [walletTopupTargetClient, setWalletTopupTargetClient] = useState<Client | null>(null);
  const [tipAmount, setTipAmount] = useState<number>(0);
  const [customTipStr, setCustomTipStr] = useState<string>('');
  const [showCustomTip, setShowCustomTip] = useState(false);
  const [cashReceivedStr, setCashReceivedStr] = useState<string>('');
  const [isSubmittingSale, setIsSubmittingSale] = useState(false);
  const [waitingTerminalSaleId, setWaitingTerminalSaleId] = useState<string | null>(null);
  const terminalUnsubRef = useRef<(() => void) | null>(null);

  // Configuración dinámica de Pase Alfa en Estación
  const [nivelesConfig, setNivelesConfig] = useState<any>(null);
  const [coinsConfig, setCoinsConfig] = useState<AlfaCoinsConfig>(DEFAULT_COINS_CONFIG);
  const [decimaConfig, setDecimaConfig] = useState<DecimaCorteConfig>(DEFAULT_DECIMA_CONFIG);
  const [saldoConfig, setSaldoConfig] = useState<SaldoPaseAlfaConfig>(DEFAULT_SALDO_PASE_ALFA_CONFIG);
  const [targetStampsConfig, setTargetStampsConfig] = useState<number>(10);

  // Modal Antifraude para Cancelar / No Asistió (requiere código de 4 dígitos + alerta a cliente en App)
  const [resForNoShow, setResForNoShow] = useState<Reservation | null>(null);
  const [noShowReason, setNoShowReason] = useState<'No asiste' | 'Cancelada'>('No asiste');
  const [noShowAuthCode, setNoShowAuthCode] = useState('');
  const [isSubmittingNoShow, setIsSubmittingNoShow] = useState(false);

  // Modal Mi Caja Individual y Cierre Express de Turno
  const [isCashDrawerOpen, setIsCashDrawerOpen] = useState(false);
  const [countedCashInput, setCountedCashInput] = useState('');
  const [expressCloseNote, setExpressCloseNote] = useState('');
  const [isSubmittingExpressClose, setIsSubmittingExpressClose] = useState(false);
  const [lastExpressCloseInfo, setLastExpressCloseInfo] = useState<{
    folio: string;
    closedAt: string;
    diferencia: number;
    alertTriggered: boolean;
  } | null>(null);

  // Modal Salida Administrativa
  const [isAdminExitOpen, setIsAdminExitOpen] = useState(false);
  const [adminExitCode, setAdminExitCode] = useState('');
  const [isVerifyingExit, setIsVerifyingExit] = useState(false);

  // Reloj en vivo
  useEffect(() => {
    const t = setInterval(() => setCurrentTime(new Date()), 15000);
    return () => clearInterval(t);
  }, []);

  // Configuración dinámica de Pase Alfa (Niveles, AlfaCoins, 10.° Corte)
  useEffect(() => {
    const unsub = onSnapshot(doc(db, 'configuracion', 'pase_alfa'), (snap) => {
      if (!snap.exists()) return;
      const d = snap.data();
      if (d?.niveles_config) setNivelesConfig(d.niveles_config);
      if (d?.coins_config) setCoinsConfig({ ...DEFAULT_COINS_CONFIG, ...d.coins_config });
      if (d?.decima_config) setDecimaConfig({ ...DEFAULT_DECIMA_CONFIG, ...d.decima_config });
      if (d?.saldo_pase_alfa_config) setSaldoConfig(normalizeSaldoPaseAlfaConfig(d.saldo_pase_alfa_config));
      if (d?.sellosRequeridos) setTargetStampsConfig(Number(d.sellosRequeridos) || 10);
    });
    return () => unsub();
  }, []);

  // Sucursal activa
  useEffect(() => {
    if (localesLoading || locales.length === 0) return;
    if (urlLocalId && locales.some((l) => l.id === urlLocalId)) {
      setActiveLocalId(urlLocalId);
      return;
    }
    if (activeLocalId && locales.some((l) => l.id === activeLocalId)) return;

    const smartBranch = locales.find((l) => l.modoOperacion === 'sin_recepcionista' && l.status === 'active');
    if (smartBranch) {
      setActiveLocalId(smartBranch.id);
    } else if (selectedLocalId && selectedLocalId !== 'todos') {
      setActiveLocalId(selectedLocalId);
    } else {
      setActiveLocalId(locales[0].id);
    }
  }, [locales, localesLoading, urlLocalId, activeLocalId, selectedLocalId]);

  const currentLocal = useMemo(
    () => locales.find((l) => l.id === activeLocalId) || null,
    [locales, activeLocalId]
  );

  const branchProfessionals = useMemo(
    () =>
      allProfessionals
        .filter((p) => p.active && !p.deleted && p.local_id === activeLocalId)
        .sort((a, b) => (a.order ?? 99) - (b.order ?? 99)),
    [allProfessionals, activeLocalId]
  );

  // Si viene ?barbero_id= en la URL, abrir su prompt de PIN de inmediato
  useEffect(() => {
    if (urlBarberId && !unlockedBarberId && branchProfessionals.length > 0 && !pendingLoginBarber) {
      const target = branchProfessionals.find((b) => b.id === urlBarberId);
      if (target) setPendingLoginBarber(target);
    }
  }, [urlBarberId, unlockedBarberId, branchProfessionals, pendingLoginBarber]);

  const activeBarber = useMemo(
    () => branchProfessionals.find((b) => b.id === unlockedBarberId) || null,
    [branchProfessionals, unlockedBarberId]
  );

  // Cargar CLABE SPEI y enlaces App Móvil
  useEffect(() => {
    (async () => {
      try {
        const pagosSnap = await getDoc(doc(db, 'configuracion', 'pagos'));
        if (pagosSnap.exists()) {
          const d = pagosSnap.data();
          setBankInfo({
            bank: d.bank || '',
            accountHolder: d.accountHolder || '',
            clabe: d.clabe || '',
          });
        }
        const appSnap = await getDoc(doc(db, 'configuracion', 'app_movil'));
        if (appSnap.exists()) {
          setAppLinks({
            playStoreUrl: appSnap.data()?.playStoreUrl || '',
            appStoreUrl: appSnap.data()?.appStoreUrl || '',
          });
        }
      } catch {
        // Ignore
      }
    })();
  }, []);

  const todayStr = useMemo(() => format(currentTime, 'yyyy-MM-dd'), [currentTime]);

  // Suscripción en tiempo real a citas de hoy y detección sonora de Check-in en Kiosco
  useEffect(() => {
    if (!activeLocalId) return;
    initialLoadDoneRef.current = false;
    knownWaitingIdsRef.current = new Set();

    const qRes = query(collection(db, 'reservas'), where('fecha', '==', todayStr));
    const unsubRes = onSnapshot(qRes, (snap) => {
      const list = snap.docs
        .map((d) => ({ id: d.id, ...d.data() } as Reservation))
        .filter((r) => !r.local_id || r.local_id === activeLocalId);

      // Detectar si un cliente del barbero activo acaba de hacer Check-in ('En espera')
      if (unlockedBarberId) {
        const waitingForMe = list.filter(
          (r) => r.barbero_id === unlockedBarberId && r.estado === 'En espera'
        );
        if (initialLoadDoneRef.current) {
          for (const w of waitingForMe) {
            if (!knownWaitingIdsRef.current.has(w.id)) {
              playSmartChime('checkin');
            }
          }
        }
        knownWaitingIdsRef.current = new Set(waitingForMe.map((w) => w.id));
      }
      initialLoadDoneRef.current = true;
      setTodayReservations(list);
    });

    const start = Timestamp.fromDate(startOfDay(currentTime));
    const end = Timestamp.fromDate(endOfDay(currentTime));
    const qSales = query(
      collection(db, 'ventas'),
      where('fecha_hora_venta', '>=', start),
      where('fecha_hora_venta', '<=', end)
    );
    const unsubSales = onSnapshot(qSales, (snap) => {
      const list = snap.docs
        .map((d) => ({ id: d.id, ...d.data() } as Sale))
        .filter((s) => s.local_id === activeLocalId && s.pago_estado !== 'Pendiente');
      setTodayBranchSales(list);
    });

    return () => {
      unsubRes();
      unsubSales();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeLocalId, todayStr, unlockedBarberId]);

  const activeTerminalId = useMemo(() => {
    if (currentLocal?.estacionTerminalId) return currentLocal.estacionTerminalId;
    if (currentLocal?.kioscoTerminalId) return currentLocal.kioscoTerminalId;
    const pdv = terminals.find((t: any) => t.operating_mode === 'PDV') || terminals[0];
    return pdv?.id || '';
  }, [currentLocal, terminals]);

  // Citas del día exclusivas del barbero desbloqueado
  const myReservations = useMemo(() => {
    if (!activeBarber) return [];
    return todayReservations
      .filter((r) => r.barbero_id === activeBarber.id)
      .sort((a, b) => String(a.hora_inicio || '').localeCompare(String(b.hora_inicio || '')));
  }, [todayReservations, activeBarber]);

  const activeInChairRes = useMemo(
    () => myReservations.find((r) => r.estado === 'En atención') || null,
    [myReservations]
  );

  const waitingInLoungeList = useMemo(
    () => myReservations.filter((r) => r.estado === 'En espera'),
    [myReservations]
  );

  // Cálculo de Caja Individual y Comisiones Estimadas de HOY para el barbero activo
  const myShiftSummary = useMemo(() => {
    const baseFloat = Number(currentLocal?.fondoFijoEstacion ?? 300);
    if (!activeBarber) {
      return {
        baseFloat,
        cashCollectedSales: 0,
        physicalDrawerTotal: baseFloat,
        estimatedCommission: 0,
        cardTipsEarned: 0,
        completedCuts: 0,
        netBalanceForBarber: 0,
        cashAlertThreshold: Math.max(500, Number((currentLocal as any)?.estacionCashAlertThreshold || 2000)),
      };
    }

    const serviceMap = new Map(allServices.map((s) => [s.id, s]));
    const productMap = new Map(allProducts.map((p) => [p.id, p]));

    let cashCollectedSales = 0;
    let estimatedCommission = 0;
    let cardTipsEarned = 0;

    todayBranchSales.forEach((sale) => {
      if ((sale as any).absorbed_in_sale_id || sale.tipo_venta === 'anticipo') {
        return;
      }

      // Efectivo retenido en la estación de este barbero (incluye recargas en efectivo de Saldo Pase Alfa)
      if (sale.cobrado_por_barbero_id === activeBarber.id && sale.pago_estado === 'Pagado') {
        cashCollectedSales += Number(sale.efectivo_retenido_barbero || 0);
      }

      // Las recargas de monedero no suman comisión en el acto (se comisionan al consumir el servicio)
      if (sale.tipo_venta === 'recarga_monedero' || String(sale.id || '').startsWith('topup_')) {
        return;
      }

      // Comisión por ítems realizados/vendidos por este barbero
      (sale.items || []).forEach((item: any) => {
        if (item.barbero_id !== activeBarber.id) return;
        const grossItemAmount = Number(item.subtotal || item.precio * (item.cantidad || 1) || 0);
        const isClubCourtesy = Boolean(
          item.freeCutDiscountApplied ||
            item.birthdayDiscountApplied ||
            item.vipMonthlyCourtesyItem
        );
        const amount = isClubCourtesy
          ? grossItemAmount
          : Math.max(0, grossItemAmount - Number(item.descuento?.monto || 0));
        let cfg = activeBarber.defaultCommission;
        if (item.tipo === 'servicio') {
          const srv = serviceMap.get(item.id);
          cfg = activeBarber.comisionesPorServicio?.[item.id] || srv?.defaultCommission || cfg;
        } else if (item.tipo === 'producto') {
          const prd = productMap.get(item.id);
          cfg = activeBarber.comisionesPorProducto?.[item.id] || prd?.commission || cfg;
        }
        if (cfg) {
          const comm = cfg.type === '%' ? amount * (cfg.value / 100) : cfg.value;
          estimatedCommission += comm;
        }
      });

      // Propinas en tarjeta / transferencia (las de efectivo ya las tiene en mano)
      const propina = Number(sale.propina || 0);
      const propMetodo = String((sale as any).propina_metodo || sale.metodo_pago || '').toLowerCase();
      if (propina > 0 && propMetodo !== 'efectivo' && !sale.tipPaid) {
        const sellers = Array.from(new Set((sale.items || []).map((i) => i.barbero_id).filter(Boolean)));
        if (sellers.includes(activeBarber.id)) {
          cardTipsEarned += propina / sellers.length;
        }
      }
    });

    const completedCuts = myReservations.filter((r) => r.estado === 'Asiste').length;
    const netBalanceForBarber = Math.round((estimatedCommission + cardTipsEarned - cashCollectedSales) * 100) / 100;

    return {
      baseFloat,
      cashCollectedSales: Math.round(cashCollectedSales * 100) / 100,
      physicalDrawerTotal: Math.round((baseFloat + cashCollectedSales) * 100) / 100,
      estimatedCommission: Math.round(estimatedCommission * 100) / 100,
      cardTipsEarned: Math.round(cardTipsEarned * 100) / 100,
      completedCuts,
      netBalanceForBarber,
      cashAlertThreshold: Math.max(500, Number((currentLocal as any)?.estacionCashAlertThreshold || 2000)),
    };
  }, [currentLocal, activeBarber, allServices, allProducts, todayBranchSales, myReservations]);

  useEffect(() => {
    if (isCashDrawerOpen) {
      setCountedCashInput(myShiftSummary.physicalDrawerTotal.toFixed(2));
      setExpressCloseNote('');
    }
  }, [isCashDrawerOpen, myShiftSummary.physicalDrawerTotal]);

  const handleSubmitExpressShiftClose = async () => {
    if (!activeBarber || !currentLocal || isSubmittingExpressClose) return;
    const parsedCounted = Number(countedCashInput.replace(/[^0-9.]/g, ''));
    if (isNaN(parsedCounted) || parsedCounted < 0) {
      toast({
        variant: 'destructive',
        title: 'Monto inválido',
        description: 'Ingresa el efectivo físico contado en tu cajón.',
      });
      return;
    }

    setIsSubmittingExpressClose(true);
    try {
      const todayKey = format(currentTime, 'yyyy-MM-dd');
      const nowLabel = format(currentTime, 'HH:mm');
      const diferencia = Math.round((parsedCounted - myShiftSummary.physicalDrawerTotal) * 100) / 100;
      const thresholdExceeded = myShiftSummary.cashCollectedSales >= myShiftSummary.cashAlertThreshold;
      const discrepancyFlag = Math.abs(diferencia) >= 50;
      const alertTriggered = thresholdExceeded || discrepancyFlag;

      const folio = `CE-${todayKey.replace(/-/g, '')}-${activeBarber.name.slice(0, 3).toUpperCase()}-${Date.now().toString().slice(-4)}`;

      await addDoc(collection(db, 'cortes_caja'), {
        folio,
        origen: 'estacion_cierre_express',
        tipo_corte: 'cierre_express_estacion',
        fecha: todayKey,
        fecha_corte: serverTimestamp(),
        local_id: currentLocal.id,
        local_nombre: currentLocal.name,
        barbero_id: activeBarber.id,
        barbero_nombre: activeBarber.name,
        cajero_nombre: activeBarber.name,
        fondo_base: myShiftSummary.baseFloat,
        efectivo_retenido_barbero: myShiftSummary.cashCollectedSales,
        efectivo_esperado: myShiftSummary.physicalDrawerTotal,
        efectivo_contado: parsedCounted,
        diferencia,
        comisiones_estimadas: myShiftSummary.estimatedCommission,
        propinas_tarjeta: myShiftSummary.cardTipsEarned,
        balance_neto_barbero: myShiftSummary.netBalanceForBarber,
        servicios_atendidos: myShiftSummary.completedCuts,
        umbral_alerta_efectivo: myShiftSummary.cashAlertThreshold,
        alerta_ceo_activada: alertTriggered,
        notas: expressCloseNote.trim() || null,
        creado_en: serverTimestamp(),
      });

      await logAuditAction({
        userId: activeBarber.userId || user?.uid || activeBarber.id,
        userName: activeBarber.name,
        userRole: 'Barbero / Estación',
        action: 'CIERRE_EXPRESS_ESTACION',
        entityId: folio,
        details: `Cierre Express ${currentLocal.name}: Contado $${formatMoney(parsedCounted)} vs Esperado $${formatMoney(myShiftSummary.physicalDrawerTotal)} (Dif: $${formatMoney(diferencia)}). Retenido ventas: $${formatMoney(myShiftSummary.cashCollectedSales)}.`,
        localId: currentLocal.id,
        severity: alertTriggered ? 'warning' : 'info',
      });

      if (alertTriggered) {
        const alertReasons: string[] = [];
        if (thresholdExceeded) {
          alertReasons.push(
            `efectivo retenido en estación ($${formatMoney(myShiftSummary.cashCollectedSales)}) superó el umbral de $${formatMoney(myShiftSummary.cashAlertThreshold)}`
          );
        }
        if (discrepancyFlag) {
          alertReasons.push(`diferencia en arqueo físico de $${formatMoney(diferencia)}`);
        }
        await addDoc(collection(db, 'gerencia_recordatorios'), {
          categoria: 'operacion_general',
          prioridad: 'alta',
          titulo: `Alerta Cierre Express — ${activeBarber.name} (${currentLocal.name})`,
          detalle: `Cierre Express ${folio}: ${alertReasons.join(' y ')}. Esperado en cajón: $${formatMoney(myShiftSummary.physicalDrawerTotal)} MXN | Contado: $${formatMoney(parsedCounted)} MXN.`,
          origen: 'Alerta Automática Estación / CEO',
          local_id: currentLocal.id,
          barbero_id: activeBarber.id,
          completado: false,
          creado_en: serverTimestamp(),
        });
      }

      setLastExpressCloseInfo({
        folio,
        closedAt: nowLabel,
        diferencia,
        alertTriggered,
      });
      playSmartChime('payment_ok');
      toast({
        title: `Cierre Express registrado (${folio})`,
        description: alertTriggered
          ? 'Tu arqueo fue guardado y se notificó automáticamente a Dirección / Gerencia.'
          : 'Tu arqueo de estación quedó conciliado correctamente.',
      });
    } catch (err: any) {
      toast({
        variant: 'destructive',
        title: 'Error en Cierre Express',
        description: err?.message || 'No se pudo registrar el cierre de turno.',
      });
    } finally {
      setIsSubmittingExpressClose(false);
    }
  };

  // Desbloqueo de Estación con PIN de 4 dígitos (o Código Admin si aún no tiene PIN configurado)
  const handleUnlockBarberStation = async () => {
    if (!pendingLoginBarber || !pinInput.trim()) return;
    setIsVerifyingPin(true);
    try {
      const configuredPin = String(pendingLoginBarber.pinEstacion || '').trim();
      if (configuredPin && pinInput.trim() === configuredPin) {
        playSmartChime('tap');
        setUnlockedBarberId(pendingLoginBarber.id);
        setPendingLoginBarber(null);
        setPinInput('');
        return;
      }

      // Respaldo: validar si es un código de autorización administrativo
      const authRes = await validateAndConsumeAuthCode({
        db,
        code: pinInput.trim(),
        requiredPermission: 'any',
        userId: pendingLoginBarber.userId || user?.uid || 'estacion',
        userName: pendingLoginBarber.name,
        userRole: 'Barbero / Estación',
        localId: activeLocalId,
        operationDescription: `Acceso administrativo a estación de ${pendingLoginBarber.name}`,
        moduleLabel: 'Estación Sin Recepcionista',
      });

      if (!authRes.valid) {
        playSmartChime('alert');
        toast({
          variant: 'destructive',
          title: 'PIN incorrecto',
          description: configuredPin
            ? 'Verifica tu PIN de 4 dígitos de estación.'
            : 'Este barbero aún no tiene PIN asignado. Ingresa un código de autorización para configurarlo.',
        });
        return;
      }

      // Si no tenía PIN y escribió nuevo PIN para guardar, persistirlo
      if (!configuredPin && /^\d{4}$/.test(newPinToSave.trim())) {
        await updateDoc(doc(db, 'profesionales', pendingLoginBarber.id), {
          pinEstacion: newPinToSave.trim(),
        });
        toast({
          title: 'PIN de Estación guardado',
          description: `A partir de ahora ${pendingLoginBarber.name} puede entrar con su nuevo PIN.`,
        });
      }

      setUnlockedBarberId(pendingLoginBarber.id);
      setPendingLoginBarber(null);
      setPinInput('');
      setNewPinToSave('');
    } finally {
      setIsVerifyingPin(false);
    }
  };

  // Pasar cliente a sillón ("En atención" + sello exacto para auditoría con cámaras)
  const handleStartChairService = async (res: Reservation) => {
    if (!activeBarber || !currentLocal) return;
    if (activeInChairRes && activeInChairRes.id !== res.id) {
      toast({
        variant: 'destructive',
        title: 'Ya tienes un cliente en atención',
        description: 'Finaliza y cobra primero el servicio actual en sillón antes de iniciar el siguiente.',
      });
      return;
    }

    try {
      await updateDoc(doc(db, 'reservas', res.id), {
        estado: 'En atención',
        hora_inicio_atencion: serverTimestamp(),
      });

      const clientObj = clients.find((c) => c.id === res.cliente_id) || res.customer;
      if (clientObj) {
        await sendJanethAppNotification({
          db,
          client: clientObj,
          message: `¡Es tu turno, ${clientObj.nombre}! ${activeBarber.publicName || activeBarber.name}${activeBarber.numeroEstacion ? ` te espera en la Estación ${activeBarber.numeroEstacion}` : ' ya te espera en su estación'}.`,
          actionType: 'chair_called',
          reservationId: res.id,
        });
      }

      playSmartChime('tap');
      toast({
        title: 'Cliente en sillón',
        description: 'Hora de inicio registrada. El nombre del cliente ya está activo en pantalla.',
      });
    } catch (err: any) {
      toast({
        variant: 'destructive',
        title: 'No se pudo actualizar estado',
        description: err?.message || 'Intenta nuevamente.',
      });
    }
  };

  const activeManageClient = useMemo(() => {
    if (!selectedResForManage) return null;
    return (
      clients.find((c) => c.id === selectedResForManage.cliente_id) ||
      selectedResForManage.customer ||
      null
    );
  }, [selectedResForManage, clients]);

  const activeManageClientTier = useMemo(() => {
    if (!activeManageClient || !isClientWithApp(activeManageClient)) return null;
    return evaluateClientAlfaTier(activeManageClient, nivelesConfig);
  }, [activeManageClient, nivelesConfig]);

  // Abrir gestor de cuenta de la cita (hidrata promos/referidos de App y respeta candado antifraude)
  const openManageReservationModal = (res: Reservation) => {
    if (!activeBarber) return;
    const resClient = clients.find((c) => c.id === res.cliente_id) || res.customer;
    const resTier =
      resClient && isClientWithApp(resClient)
        ? evaluateClientAlfaTier(resClient, nivelesConfig)
        : null;
    const hydrated = hydrateSmartCartItemsFromReservation({
      reservation: res,
      fallbackBarberId: activeBarber.id,
      allServices,
      tierProductDiscountPct: Number(resTier?.productDiscountPct || 0),
    });
    const rawItems: StationDraftItem[] = hydrated.items.map((it: SmartCartItem, idx: number) => ({
      ...it,
      uid: `orig-${idx}-${it.id || 'srv'}`,
      isLockedOriginal: true,
    }));

    setSelectedResForManage(res);
    setDraftItems(rawItems);
    setItemsUnlockedByAdmin(false);
    setAppliedStationBenefit(hydrated.initialAppliedBenefit || null);
    setUseStationAlfaCoins(false);
    setUseStationVipCourtesy(false);
    setTipAmount(0);
    setCustomTipStr('');
    setShowCustomTip(false);
    setCashReceivedStr('');
  };

  // Agregar extra (servicio adicional o producto de inventario con descuento automático por Nivel Pase Alfa)
  const handleAddExtraItem = (entry: Service | Product, tipo: 'servicio' | 'producto') => {
    if (!activeBarber) return;
    const precio =
      tipo === 'servicio'
        ? Number((entry as Service).price || 0)
        : Number((entry as Product).public_price || 0);
    const nombre = tipo === 'servicio' ? (entry as Service).name : (entry as Product).nombre;

    const prodDiscPct =
      tipo === 'producto' && activeManageClientTier
        ? Number(activeManageClientTier.productDiscountPct || 0)
        : 0;
    const prodDiscMonto =
      prodDiscPct > 0 ? Math.round(precio * (prodDiscPct / 100) * 100) / 100 : 0;

    setDraftItems((prev) => [
      ...prev,
      {
        uid: `extra-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        id: entry.id,
        nombre,
        precio,
        cantidad: 1,
        tipo,
        barbero_id: activeBarber.id,
        duracion: tipo === 'servicio' ? Number((entry as Service).duration || 20) : 0,
        presentation_id: tipo === 'producto' ? (entry as Product).presentation_id : undefined,
        ...(prodDiscMonto > 0
          ? {
              tierDiscountApplied: true,
              tierProductDiscountApplied: true,
              discountValue: prodDiscPct,
              discountType: 'percentage' as const,
              descuento: {
                valor: prodDiscPct,
                tipo: 'porcentaje' as const,
                monto: prodDiscMonto,
              },
            }
          : {}),
        pagado_en_kiosco: false,
        bloqueado_kiosco: false,
        isLockedOriginal: false,
      },
    ]);
    playSmartChime('tap');
    setIsAddCatalogOpen(false);
  };

  // Aplicar Cortesía Mensual VIP (Barba Express Gratis 1 vez al mes para Alfa Black VIP)
  const canApplyVipCourtesyThisMonth = useMemo(() => {
    if (!activeManageClient || !activeManageClientTier) return false;
    if (activeManageClientTier.tierId !== 'vip') return false;
    const currentMonthKey = format(currentTime, 'yyyy-MM');
    const lastVipMonth =
      (activeManageClient as any).ultimo_canje_cortesia_vip_mes ||
      (activeManageClient as any).ultimo_mes_cortesia_vip;
    return lastVipMonth !== currentMonthKey;
  }, [activeManageClient, activeManageClientTier, currentTime]);

  const handleToggleStationVipCourtesy = () => {
    if (!canApplyVipCourtesyThisMonth) return;
    if (useStationVipCourtesy) {
      setUseStationVipCourtesy(false);
      setDraftItems((prev) =>
        prev.map((it) =>
          it.vipMonthlyCourtesyItem
            ? { ...it, vipMonthlyCourtesyItem: false, descuento: undefined }
            : it
        )
      );
      return;
    }

    let appliedToExisting = false;
    const updated = draftItems.map((it) => {
      if (appliedToExisting || it.pagado_en_kiosco || it.tipo !== 'servicio') return it;
      const nm = String(it.nombre || '').toLowerCase();
      if (nm.includes('barba') && !nm.includes('corte') && !nm.includes('paquete') && !nm.includes('ritual')) {
        appliedToExisting = true;
        return {
          ...it,
          vipMonthlyCourtesyItem: true,
          descuento: {
            valor: it.precio,
            tipo: 'monto' as const,
            monto: it.precio,
          },
        };
      }
      return it;
    });

    if (!appliedToExisting && activeBarber) {
      const barbaSrv =
        allServices.find(
          (s) =>
            s.active &&
            s.name.toLowerCase().includes('barba express')
        ) ||
        allServices.find(
          (s) =>
            s.active &&
            s.name.toLowerCase().includes('barba') &&
            !s.name.toLowerCase().includes('corte') &&
            !s.name.toLowerCase().includes('paquete')
        );
      if (!barbaSrv) {
        toast({
          variant: 'destructive',
          title: 'Servicio Barba Express no encontrado',
          description: 'Agrega manualmente el servicio de Barba Express al ticket antes de aplicar la cortesía VIP.',
        });
        return;
      }
      updated.push({
        uid: `vip-${Date.now()}`,
        id: barbaSrv.id,
        nombre: barbaSrv.name,
        precio: Number(barbaSrv.price || 0),
        cantidad: 1,
        tipo: 'servicio',
        barbero_id: activeBarber.id,
        duracion: Number(barbaSrv.duration || 15),
        vipMonthlyCourtesyItem: true,
        descuento: {
          valor: Number(barbaSrv.price || 0),
          tipo: 'monto',
          monto: Number(barbaSrv.price || 0),
        },
        pagado_en_kiosco: false,
        bloqueado_kiosco: false,
        isLockedOriginal: false,
      });
    }

    setDraftItems(updated);
    setUseStationVipCourtesy(true);
    playSmartChime('payment_ok');
    toast({
      title: 'Cortesía Mensual VIP Aplicada',
      description: 'Barba Express bonificada al 100% (tu comisión se paga íntegra sobre precio regular).',
    });
  };

  // Aplicar código QR o beneficio escaneado desde la Estación del Barbero
  const handleStationQrApplied = useCallback(
    (payload: { client?: Client; benefitRedeemed?: any; useWallet?: boolean }) => {
      const { client: qrClient, benefitRedeemed, useWallet } = payload;
      if (useWallet) {
        setUseClientWallet(true);
      }
      if (!benefitRedeemed) {
        if (qrClient) {
          toast({
            title: `Pase Alfa verificado: ${qrClient.nombre}`,
            description: 'Su monedero y AlfaCoins están listos para aplicarse en el cobro.',
          });
        }
        return;
      }

      const bId = String(benefitRedeemed.benefitId || '').toLowerCase();
      const isReferral = Boolean(benefitRedeemed.isReferralBenefit || bId === 'invita_amigo');

      // Validar correspondencia de identidad para beneficios personales
      if (
        !isReferral &&
        activeManageClient &&
        qrClient &&
        qrClient.id !== activeManageClient.id
      ) {
        playSmartChime('alert');
        toast({
          variant: 'destructive',
          title: '⛔ El código pertenece a otro cliente',
          description: `El beneficio escaneado es de ${qrClient.nombre}, pero estás atendiendo a ${activeManageClient.nombre}.`,
        });
        return;
      }

      if (bId === 'decimo_corte' || bId === 'corte_gratis') {
        const allowCombo = decimaConfig.solo_corte_individual === false;
        const fixedCap =
          decimaConfig.cobertura_tipo === 'monto_fijo' && Number(decimaConfig.cobertura_monto) > 0
            ? Number(decimaConfig.cobertura_monto)
            : 0;
        let applied = false;
        const nextItems = draftItems.map((it) => {
          if (applied || it.pagado_en_kiosco || it.tipo !== 'servicio') return it;
          const srvObj = allServices.find((s) => s.id === it.id);
          const cat = String(srvObj?.category || '').toLowerCase();
          const nm = String(it.nombre || '').toLowerCase();
          const isPkg =
            Boolean((srvObj as any)?.isPackage) ||
            cat.includes('paquete') ||
            nm.includes('paquete') ||
            nm.includes('ritual');
          if (!allowCombo && (isPkg || !nm.includes('corte') || nm.includes('barba'))) return it;
          applied = true;
          const discountAmt = fixedCap > 0 ? Math.min(it.precio, fixedCap) : it.precio;
          return {
            ...it,
            freeCutDiscountApplied: true,
            descuento: {
              valor: discountAmt,
              tipo: 'monto' as const,
              monto: discountAmt,
            },
          };
        });

        if (!applied) {
          toast({
            variant: 'destructive',
            title: 'Sin corte individual elegible en la cuenta',
            description: 'El 10.° Corte Gratis aplica exclusivamente sobre Corte de cabello individual (no paquetes).',
          });
          return;
        }

        setDraftItems(nextItems);
        setAppliedStationBenefit(benefitRedeemed);
        playSmartChime('payment_ok');
        toast({
          title: '🎉 10.° Corte Gratis Aplicado',
          description: 'Se descontó el corte al 100% y tu comisión se pagará íntegra sobre el precio regular.',
        });
        return;
      }

      if (bId === 'regalo_cumpleanos' || String(benefitRedeemed.folio || '').includes('CUMPLE')) {
        const chosenOpt = benefitRedeemed.birthdayOption;
        const targetItemId = chosenOpt?.targetItemId || chosenOpt?.servicioId;
        if (!chosenOpt || chosenOpt.tipo === 'servicio_gratis') {
          let applied = false;
          const nextItems = draftItems.map((it) => {
            if (applied || it.pagado_en_kiosco || it.tipo !== 'servicio') return it;
            if (targetItemId && it.id !== targetItemId) return it;
            applied = true;
            return {
              ...it,
              birthdayDiscountApplied: true,
              descuento: {
                valor: it.precio,
                tipo: 'monto' as const,
                monto: it.precio,
              },
            };
          });

          if (!applied && draftItems.some((i) => !i.pagado_en_kiosco && i.tipo === 'servicio')) {
            const fallbackItems = draftItems.map((it) => {
              if (applied || it.pagado_en_kiosco || it.tipo !== 'servicio') return it;
              applied = true;
              return {
                ...it,
                birthdayDiscountApplied: true,
                descuento: {
                  valor: it.precio,
                  tipo: 'monto' as const,
                  monto: it.precio,
                },
              };
            });
            setDraftItems(fallbackItems);
          } else {
            setDraftItems(nextItems);
          }
        } else if (chosenOpt.tipo === 'descuento_servicio') {
          const pct = Math.max(1, Math.min(100, Number(chosenOpt.descuentoPct || 25)));
          const cap = Number(chosenOpt.topeMonto || 0);
          let applied = false;
          const nextItems = draftItems.map((it) => {
            if (applied || it.pagado_en_kiosco || it.tipo !== 'servicio') return it;
            if (targetItemId && it.id !== targetItemId) return it;
            applied = true;
            const rawDisc = Math.round(it.precio * (pct / 100) * 100) / 100;
            const finalDisc = cap > 0 ? Math.min(rawDisc, cap) : rawDisc;
            return {
              ...it,
              birthdayDiscountApplied: true,
              descuento: {
                valor: finalDisc,
                tipo: 'monto' as const,
                monto: finalDisc,
              },
            };
          });
          setDraftItems(nextItems);
        } else if (chosenOpt.tipo === 'producto_gratis') {
          const cap = Number(chosenOpt.topeMonto || 0);
          let applied = false;
          const nextItems = draftItems.map((it) => {
            if (applied || it.pagado_en_kiosco || it.tipo !== 'producto') return it;
            if (targetItemId && it.id !== targetItemId) return it;
            applied = true;
            const finalDisc = cap > 0 ? Math.min(it.precio, cap) : it.precio;
            return {
              ...it,
              birthdayDiscountApplied: true,
              descuento: {
                valor: finalDisc,
                tipo: 'monto' as const,
                monto: finalDisc,
              },
            };
          });
          setDraftItems(nextItems);
        }
        setAppliedStationBenefit({
          ...benefitRedeemed,
          ...(chosenOpt?.id ? { birthdayOptionId: chosenOpt.id } : {}),
        });
        playSmartChime('payment_ok');
        toast({
          title: '🎂 Regalo de Cumpleaños Aplicado',
          description: 'Recuerda verificar la fecha de nacimiento en la INE del cliente antes de cerrar.',
        });
        return;
      }

      if (isReferral) {
        if (activeManageClient && benefitRedeemed.referrerId === activeManageClient.id) {
          toast({
            variant: 'destructive',
            title: '⛔ Auto-referido no permitido',
            description: 'El titular no puede usar su propio código de invitación.',
          });
          return;
        }
        const pct = Number(benefitRedeemed.discount || 20);
        const nextItems = draftItems.map((it) => {
          if (it.pagado_en_kiosco || it.tipo !== 'servicio') return it;
          const gross = it.precio * it.cantidad;
          const monto = Math.round(gross * (pct / 100) * 100) / 100;
          return {
            ...it,
            referralDiscountApplied: true,
            descuento: {
              valor: pct,
              tipo: 'porcentaje' as const,
              monto,
            },
          };
        });
        setDraftItems(nextItems);
        setAppliedStationBenefit(benefitRedeemed);
        playSmartChime('payment_ok');
        toast({
          title: `🤝 Código Amigo Aplicado (-${pct}%)`,
          description: `Al cobrar se acreditarán +${benefitRedeemed.rewardCoins || 500} AlfaCoins a ${benefitRedeemed.referrerName || 'su anfitrión'}.`,
        });
        return;
      }

      // Juntos es Mejor u otro beneficio de AlfaCoins al cierre
      setAppliedStationBenefit(benefitRedeemed);
      playSmartChime('payment_ok');
      toast({
        title: `Beneficio vinculado: ${benefitRedeemed.benefitTitle || benefitRedeemed.folio}`,
        description: 'Se procesará automáticamente al liquidar la cuenta.',
      });
    },
    [activeManageClient, draftItems, allServices, toast]
  );

  const handleRemoveDraftItem = (targetUid: string) => {
    const item = draftItems.find((i) => i.uid === targetUid);
    if (!item) return;
    if (item.pagado_en_kiosco) {
      toast({
        variant: 'destructive',
        title: 'Concepto ya pagado en Kiosco',
        description: 'No se puede eliminar un servicio que el cliente ya liquidó.',
      });
      return;
    }
    if (item.isLockedOriginal && !itemsUnlockedByAdmin) {
      setIsUnlockItemsOpen(true);
      return;
    }
    if (draftItems.length <= 1) {
      toast({
        variant: 'destructive',
        title: 'La cita debe conservar al menos 1 concepto',
      });
      return;
    }
    setDraftItems((prev) => prev.filter((i) => i.uid !== targetUid));
  };

  const handleConfirmUnlockOriginalItems = async () => {
    if (!activeBarber || !selectedResForManage) return;
    setIsValidatingUnlock(true);
    try {
      const res = await validateAndConsumeAuthCode({
        db,
        code: unlockAuthCode,
        requiredPermission: 'reserves',
        userId: activeBarber.userId || user?.uid || activeBarber.id,
        userName: activeBarber.name,
        userRole: 'Barbero / Estación',
        localId: activeLocalId,
        operationDescription: `Desbloquear edición de servicio preseleccionado en cita #${selectedResForManage.id.slice(0, 6)}`,
        moduleLabel: 'Estación Antifraude',
      });

      if (!res.valid) {
        playSmartChime('alert');
        toast({
          variant: 'destructive',
          title: 'Código inválido',
          description: res.error || 'Solicita a Administración un código de 4 dígitos válido.',
        });
        return;
      }

      await logAuditAction({
        action: 'DESBLOQUEO_SERVICIO_ESTACION',
        details: `Barbero ${activeBarber.name} desbloqueó edición de servicios originales en cita ${selectedResForManage.id}`,
        userId: activeBarber.id,
        userName: activeBarber.name,
        userRole: 'Barbero',
        authCode: unlockAuthCode,
        severity: 'warning',
        entityId: selectedResForManage.id,
        localId: activeLocalId,
      });

      setItemsUnlockedByAdmin(true);
      setUnlockAuthCode('');
      setIsUnlockItemsOpen(false);
      toast({
        title: 'Edición autorizada',
        description: 'Ahora puedes ajustar el servicio preseleccionado.',
      });
    } finally {
      setIsValidatingUnlock(false);
    }
  };

  // Totales de la cita gestionada (incluye descuentos de App, Nivel, Cortesías y Referidos)
  const manageFinancials = useMemo(() => {
    if (!selectedResForManage) {
      return {
        grossSubtotal: 0,
        itemDiscountsTotal: 0,
        fullSubtotal: 0,
        paidPreviously: 0,
        pendingToCollect: 0,
        unpaidItems: [] as StationDraftItem[],
        wasOriginalPaidAtKiosk: false,
      };
    }

    const allTotals = getSmartCartTotals(draftItems);
    const fullSubtotal = allTotals.netTotal;
    // Solo tratar como pagado en Kiosco si realmente existe kiosco_venta_id (o ítems marcados pagado_en_kiosco).
    // Si la cita fue 100% prepagada desde la App (pago_estado === 'Pagado' SIN kiosco_venta_id), se evalúa
    // en el bloque inferior usando paidDeposit para evitar cobrar doble el corte original y permitir extras limpios.
    const hasKioskPaidItems = draftItems.some((i) => Boolean(i.pagado_en_kiosco));
    const wasOriginalPaidAtKiosk = Boolean(
      selectedResForManage.kiosco_venta_id || (selectedResForManage.pago_estado === 'Pagado' && hasKioskPaidItems)
    );

    if (wasOriginalPaidAtKiosk) {
      const unpaidExtras = draftItems.filter((i) => !i.pagado_en_kiosco);
      const extrasTotals = getSmartCartTotals(unpaidExtras);
      const pendingExtrasTotal = extrasTotals.netTotal;
      const paidKioskTotal = Math.max(0, Math.round((fullSubtotal - pendingExtrasTotal) * 100) / 100);
      return {
        grossSubtotal: allTotals.grossSubtotal,
        itemDiscountsTotal: allTotals.itemDiscountsTotal,
        fullSubtotal,
        paidPreviously: paidKioskTotal,
        pendingToCollect: Math.max(0, Math.round(pendingExtrasTotal * 100) / 100),
        unpaidItems: unpaidExtras,
        wasOriginalPaidAtKiosk: true,
      };
    }

    const isDepositUnpaid =
      selectedResForManage.pago_estado === 'pendiente_anticipo' ||
      selectedResForManage.pago_estado === 'pending_payment' ||
      selectedResForManage.pago_estado === 'Pendiente' ||
      selectedResForManage.pago_estado === 'pendiente';

    const paidDeposit = isDepositUnpaid
      ? 0
      : Math.max(
          Number(selectedResForManage.anticipo_pagado || 0),
          Number(selectedResForManage.anticipoPagado || 0),
          Number(selectedResForManage.monto_pagado || 0),
          Number((selectedResForManage as any).pagado_con_monedero || 0),
          Number(selectedResForManage.monto_pagado_real || 0)
        );

    return {
      grossSubtotal: allTotals.grossSubtotal,
      itemDiscountsTotal: allTotals.itemDiscountsTotal,
      fullSubtotal,
      paidPreviously: paidDeposit,
      pendingToCollect: Math.max(0, Math.round((fullSubtotal - paidDeposit) * 100) / 100),
      unpaidItems: draftItems,
      wasOriginalPaidAtKiosk: false,
    };
  }, [selectedResForManage, draftItems]);

  const stationClientCoins = useMemo(() => {
    if (!activeManageClient || !isClientWithApp(activeManageClient) || coinsConfig.activo === false) {
      return 0;
    }
    return Math.max(
      0,
      Math.floor(
        Number(
          activeManageClient.alfaCoins ??
            (activeManageClient as any).alfa_coins ??
            activeManageClient.puntosLealtad ??
            activeManageClient.puntos ??
            0
        )
      )
    );
  }, [activeManageClient, coinsConfig.activo]);

  const stationMinCoinsRequired = Math.max(0, Number(coinsConfig.minimo_canje_coins ?? 0));

  const stationCoinsRedemption = useMemo(() => {
    if (
      !useStationAlfaCoins ||
      coinsConfig.activo === false ||
      stationClientCoins <= 0 ||
      stationClientCoins < stationMinCoinsRequired ||
      manageFinancials.pendingToCollect <= 0
    ) {
      return { coinsUsed: 0, discountMxn: 0 };
    }
    const coinVal = Number(activeManageClientTier?.coinValue || 0.03);
    const maxPct = Math.min(100, Math.max(1, Number(coinsConfig.tope_descuento_pct ?? 100)));
    const targetItems = manageFinancials.wasOriginalPaidAtKiosk
      ? manageFinancials.unpaidItems
      : draftItems;
    const eligibleSubtotal = targetItems.reduce((acc, it) => {
      if (coinsConfig.aplicable_en === 'servicios' && it.tipo !== 'servicio') return acc;
      if (coinsConfig.aplicable_en === 'productos' && it.tipo !== 'producto') return acc;
      return acc + getSmartCartItemPricing(it).net;
    }, 0);
    const maxDiscountByRule = Math.min(
      manageFinancials.pendingToCollect,
      Math.round(eligibleSubtotal * (maxPct / 100) * 100) / 100
    );
    if (maxDiscountByRule <= 0 || coinVal <= 0) return { coinsUsed: 0, discountMxn: 0 };

    const maxCoinsNeeded = Math.floor(maxDiscountByRule / coinVal);
    const coinsUsed = Math.min(stationClientCoins, maxCoinsNeeded);
    if (coinsUsed < stationMinCoinsRequired) return { coinsUsed: 0, discountMxn: 0 };
    const discountMxn = Math.min(
      manageFinancials.pendingToCollect,
      Math.round(coinsUsed * coinVal * 100) / 100
    );
    return { coinsUsed, discountMxn };
  }, [
    useStationAlfaCoins,
    coinsConfig,
    stationClientCoins,
    stationMinCoinsRequired,
    manageFinancials,
    draftItems,
    activeManageClientTier,
  ]);

  const clientWalletAvailable = useMemo(() => {
    if (!activeManageClient) return 0;
    return getClientWalletBalance(activeManageClient);
  }, [activeManageClient]);

  const walletAmountToApply = useMemo(() => {
    if (saldoConfig.activo === false) return 0;
    if (!useClientWallet || clientWalletAvailable <= 0) return 0;
    const pendingAfterCoins = Math.max(
      0,
      Math.round((manageFinancials.pendingToCollect - stationCoinsRedemption.discountMxn) * 100) / 100
    );
    let maxEligible = pendingAfterCoins;
    if (saldoConfig.aplicable_en === 'servicios') {
      const servicesUnpaidNet = draftItems
        .filter((it) => !it.pagado_en_kiosco && it.tipo !== 'producto')
        .reduce((acc, it) => acc + getSmartCartItemPricing(it).net, 0);
      maxEligible = Math.min(pendingAfterCoins, Math.max(0, Math.round(servicesUnpaidNet * 100) / 100));
    }
    return Math.max(0, Math.min(clientWalletAvailable, maxEligible));
  }, [
    saldoConfig,
    useClientWallet,
    clientWalletAvailable,
    manageFinancials.pendingToCollect,
    stationCoinsRedemption.discountMxn,
    draftItems,
  ]);

  const remainingAfterWallet = useMemo(() => {
    return Math.max(
      0,
      Math.round(
        (manageFinancials.pendingToCollect - stationCoinsRedemption.discountMxn - walletAmountToApply) * 100
      ) / 100
    );
  }, [manageFinancials.pendingToCollect, stationCoinsRedemption.discountMxn, walletAmountToApply]);

  const effectiveStationTip = useMemo(() => {
    if (showCustomTip) {
      const p = parseFloat(customTipStr);
      return isNaN(p) || p < 0 ? 0 : Math.round(p * 100) / 100;
    }
    return tipAmount;
  }, [showCustomTip, customTipStr, tipAmount]);

  // Cerrar cita que YA fue pagada en su totalidad en el Kiosco o Prepagada 100% desde la App (sin extras ni canjes nuevos pendientes)
  const handleCompleteAlreadyPaidReservation = async () => {
    if (!selectedResForManage || !activeBarber || !currentLocal) return;
    setIsSubmittingSale(true);
    try {
      const clientObj =
        clients.find((c) => c.id === selectedResForManage.cliente_id) ||
        selectedResForManage.customer;

      const isPrepaidOnlineWithoutKioskLoyalty =
        !selectedResForManage.kiosco_venta_id &&
        !(selectedResForManage as any).lealtad_acreditada_estacion;

      await updateDoc(doc(db, 'reservas', selectedResForManage.id), {
        estado: 'Asiste',
        hora_fin_atencion: serverTimestamp(),
        ...(isPrepaidOnlineWithoutKioskLoyalty ? { lealtad_acreditada_estacion: true } : {}),
      });

      // Si fue prepagada 100% en línea/App (no pasó por checkout de Kiosco), acreditar sellos y Alfa Coins al concluir la atención
      if (isPrepaidOnlineWithoutKioskLoyalty && clientObj) {
        const prepaidSaleId = String(
          (selectedResForManage as any).deposit_payment_id || `deposit_${selectedResForManage.id}`
        );
        await finalizeSmartSaleLoyalty({
          db,
          client: clientObj as Client,
          cartItems: draftItems,
          saleTotal: 0,
          anticipoPagado: manageFinancials.paidPreviously,
          walletAmountUsed: Number((selectedResForManage as any).pagado_con_monedero || 0),
          alfaCoinsToUse: 0,
          pointsDiscount: 0,
          appliedBenefit: appliedStationBenefit,
          vipMonthlyCourtesyApplied: false,
          localName: currentLocal.name,
          saleId: prepaidSaleId,
          allServices,
        }).catch((lErr) => console.warn('[Estacion] Error acreditando lealtad en cita prepagada:', lErr));
      }

      if (clientObj) {
        await sendJanethAppNotification({
          db,
          client: clientObj,
          message: `¡Gracias por tu visita hoy en ${currentLocal.name}, ${clientObj.nombre}! Tu servicio con ${activeBarber.publicName || activeBarber.name} ha concluido. Cualquier detalle cuentas con garantía escribiéndome aquí en la App.`,
          actionType: 'service_completed',
          reservationId: selectedResForManage.id,
        });
      }

      playSmartChime('payment_ok');
      toast({
        title: 'Servicio finalizado con éxito',
        description: 'La cita quedó cerrada como Asiste y tu comisión ya está registrada.',
      });
      setSelectedResForManage(null);
    } catch (err: any) {
      toast({
        variant: 'destructive',
        title: 'Error al finalizar cita',
        description: err?.message || 'Intenta nuevamente.',
      });
    } finally {
      setIsSubmittingSale(false);
    }
  };

  // Ejecutar cobro en Estación (100% Cortesía / AlfaCoins / Saldo Pase Alfa, Combinado o Efectivo / Point Smart / SPEI)
  const handleExecuteStationPayment = async () => {
    if (!selectedResForManage || !activeBarber || !currentLocal) return;

    const clientObj: Client =
      clients.find((c) => c.id === selectedResForManage.cliente_id) ||
      selectedResForManage.customer || {
        id: selectedResForManage.cliente_id || 'cliente_general',
        nombre: 'Cliente',
        apellido: '',
        correo: '',
        telefono: '',
        creado_en: Timestamp.now(),
      };

    const itemsToCharge = manageFinancials.wasOriginalPaidAtKiosk
      ? manageFinancials.unpaidItems
      : draftItems;

    const anticipoForThisSale = manageFinancials.wasOriginalPaidAtKiosk
      ? 0
      : manageFinancials.paidPreviously;

    const hasCourtesyOrBenefit = Boolean(
      appliedStationBenefit ||
        useStationVipCourtesy ||
        itemsToCharge.some(
          (i) => i.freeCutDiscountApplied || i.birthdayDiscountApplied || i.vipMonthlyCourtesyItem
        )
    );

    const isCoveredCompletelyDigital =
      (walletAmountToApply > 0 ||
        stationCoinsRedemption.discountMxn > 0 ||
        hasCourtesyOrBenefit ||
        anticipoForThisSale > 0) &&
      remainingAfterWallet <= 0 &&
      effectiveStationTip <= 0;

    // FLUJO 0: 100% CUBIERTO CON SALDO PASE ALFA / ALFACOINS / CORTESÍA DEL CLUB (Sin propina pendiente)
    if (isCoveredCompletelyDigital) {
      setIsSubmittingSale(true);
      try {
        const zeroMethod =
          walletAmountToApply > 0
            ? 'monedero'
            : hasCourtesyOrBenefit
              ? 'cortesia'
              : stationCoinsRedemption.discountMxn > 0
                ? 'alfacoins'
                : 'monedero';

        const { saleId } = await createSmartSaleRecord({
          db,
          local: currentLocal,
          client: clientObj,
          cartItems: itemsToCharge,
          fullReservationItems: draftItems,
          paymentMethod: zeroMethod,
          pagoEstadoInitial: 'Pagado',
          origin: 'estacion',
          tipAmount: 0,
          tipMethod: 'monedero',
          anticipoPagado: anticipoForThisSale,
          walletAmountUsed: walletAmountToApply,
          alfaCoinsToUse: stationCoinsRedemption.coinsUsed,
          pointsDiscount: stationCoinsRedemption.discountMxn,
          appliedBenefit: appliedStationBenefit,
          vipMonthlyCourtesyApplied: useStationVipCourtesy,
          reservationId: selectedResForManage.id,
          collectedByBarber: activeBarber,
          isComplementaryExtraSale: manageFinancials.wasOriginalPaidAtKiosk,
          allServices,
        });

        const loyalty = await finalizeSmartSaleLoyalty({
          db,
          client: clientObj,
          cartItems: itemsToCharge,
          saleTotal: 0,
          anticipoPagado: anticipoForThisSale,
          walletAmountUsed: walletAmountToApply,
          alfaCoinsToUse: stationCoinsRedemption.coinsUsed,
          pointsDiscount: stationCoinsRedemption.discountMxn,
          appliedBenefit: appliedStationBenefit,
          vipMonthlyCourtesyApplied: useStationVipCourtesy,
          localName: currentLocal.name,
          saleId,
          allServices,
        });

        const summaryLabels: string[] = [];
        if (appliedStationBenefit?.benefitTitle) summaryLabels.push(appliedStationBenefit.benefitTitle);
        if (useStationVipCourtesy) summaryLabels.push('Cortesía Mensual VIP');
        if (stationCoinsRedemption.discountMxn > 0) {
          summaryLabels.push(`${stationCoinsRedemption.coinsUsed} AlfaCoins`);
        }
        if (walletAmountToApply > 0) {
          summaryLabels.push(`Saldo Pase Alfa ($${formatMoney(walletAmountToApply)})`);
        }

        await notifyClientDigitalReceiptInApp({
          db,
          client: clientObj,
          localName: currentLocal.name,
          barberName: activeBarber.publicName || activeBarber.name,
          items: itemsToCharge.map((i) => ({
            nombre: i.nombre,
            cantidad: i.cantidad,
            subtotal: getSmartCartItemPricing(i).net,
          })),
          totalPaid: walletAmountToApply,
          tipAmount: 0,
          paymentMethodLabel: summaryLabels.join(' + ') || 'Beneficio Pase Alfa (100%)',
          stampsAdded: loyalty.stampsAdded,
          currentStamps: loyalty.currentStamps,
          targetStamps: loyalty.targetStamps,
          coinsEarned: loyalty.coinsEarned,
          saleId,
          reservationId: selectedResForManage.id,
        });

        playSmartChime('payment_ok');
        setIsCheckoutOpen(false);
        setSelectedResForManage(null);
        toast({
          title:
            walletAmountToApply > 0
              ? `Liquidado con Saldo Pase Alfa ($${formatMoney(walletAmountToApply)})`
              : 'Beneficio / Cortesía Canjeado con Éxito',
          description: 'Tu comisión quedó registrada íntegra y se envió el comprobante digital a la App del cliente.',
        });
      } catch (err: any) {
        playSmartChime('alert');
        toast({
          variant: 'destructive',
          title: 'Error al registrar canje o cobro',
          description: err?.message || 'Intenta nuevamente.',
        });
      } finally {
        setIsSubmittingSale(false);
      }
      return;
    }

    // FLUJO A: TERMINAL POINT SMART
    if (paymentMethod === 'mercadopago') {
      if (!activeTerminalId) {
        toast({
          variant: 'destructive',
          title: 'Sin terminal Point configurada',
          description: 'Configura la terminal en Ajustes o cobra en Efectivo / Transferencia.',
        });
        return;
      }

      setIsSubmittingSale(true);
      let createdSaleId: string | null = null;
      try {
        const totalOnTerminal =
          Math.round((remainingAfterWallet + effectiveStationTip) * 100) / 100;

        const { saleId } = await createSmartSaleRecord({
          db,
          local: currentLocal,
          client: clientObj,
          cartItems: itemsToCharge,
          fullReservationItems: draftItems,
          paymentMethod: 'mercadopago',
          pagoEstadoInitial: 'Pendiente',
          origin: 'estacion',
          tipAmount: effectiveStationTip,
          tipMethod: 'mercadopago',
          anticipoPagado: anticipoForThisSale,
          walletAmountUsed: walletAmountToApply,
          alfaCoinsToUse: stationCoinsRedemption.coinsUsed,
          pointsDiscount: stationCoinsRedemption.discountMxn,
          appliedBenefit: appliedStationBenefit,
          vipMonthlyCourtesyApplied: useStationVipCourtesy,
          reservationId: selectedResForManage.id,
          collectedByBarber: activeBarber,
          isComplementaryExtraSale: manageFinancials.wasOriginalPaidAtKiosk,
          allServices,
        });

        createdSaleId = saleId;
        setWaitingTerminalSaleId(saleId);

        const createPayment = httpsCallable(functions, 'createPointPayment');
        const resFn: any = await createPayment({
          amount: totalOnTerminal,
          terminalId: activeTerminalId,
          referenceId: saleId,
          payer: {
            email: clientObj.correo || 'cliente@vatosalfa.com',
            name: `${clientObj.nombre} ${clientObj.apellido || ''}`.trim(),
          },
        });

        if (!resFn?.data?.success) {
          throw new Error(resFn?.data?.message || 'Error al enviar cobro a la terminal.');
        }

        if (terminalUnsubRef.current) terminalUnsubRef.current();
        let done = false;

        const unsub = onSnapshot(doc(db, 'ventas', saleId), async (snap) => {
          if (done || !snap.exists()) return;
          const sData = snap.data();
          if (sData && (sData.pago_estado === 'Pagado' || sData.mercado_pago_status === 'approved')) {
            done = true;
            if (terminalUnsubRef.current) {
              terminalUnsubRef.current();
              terminalUnsubRef.current = null;
            }
            setWaitingTerminalSaleId(null);

            await updateDoc(doc(db, 'ventas', saleId), {
              pago_estado: 'Pagado',
              saldo_pendiente: 0,
              monto_pagado_real: remainingAfterWallet,
            }).catch(() => {});

            const finalResItems = draftItems.map((it) => {
              const pricing = getSmartCartItemPricing(it);
              return {
                id: it.id,
                nombre: it.nombre,
                servicio: it.nombre,
                tipo: it.tipo,
                barbero_id: it.barbero_id,
                precio: it.precio,
                subtotal: pricing.gross,
                ...(pricing.discountObj ? { descuento: pricing.discountObj } : {}),
                duracion: it.duracion || 0,
                cantidad: it.cantidad,
                pagado_en_kiosco: Boolean(it.pagado_en_kiosco),
                bloqueado_kiosco: true,
              };
            });

            await updateDoc(
              doc(db, 'reservas', selectedResForManage.id),
              cleanFirestoreObject({
                estado: 'Asiste',
                hora_fin_atencion: serverTimestamp(),
                pago_estado: 'Pagado',
                monto_pagado: manageFinancials.fullSubtotal,
                monto_pagado_real: remainingAfterWallet,
                saldo_pendiente: 0,
                items: finalResItems,
                precio: manageFinancials.fullSubtotal,
                total: manageFinancials.fullSubtotal,
                servicio: finalResItems.map((i) => i.nombre).join(', '),
              })
            ).catch(() => {});

            const loyalty = await finalizeSmartSaleLoyalty({
              db,
              client: clientObj,
              cartItems: itemsToCharge,
              saleTotal: remainingAfterWallet,
              anticipoPagado: anticipoForThisSale,
              walletAmountUsed: walletAmountToApply,
              alfaCoinsToUse: stationCoinsRedemption.coinsUsed,
              pointsDiscount: stationCoinsRedemption.discountMxn,
              appliedBenefit: appliedStationBenefit,
              vipMonthlyCourtesyApplied: useStationVipCourtesy,
              localName: currentLocal.name,
              saleId,
              allServices,
            });

            await notifyClientDigitalReceiptInApp({
              db,
              client: clientObj,
              localName: currentLocal.name,
              barberName: activeBarber.publicName || activeBarber.name,
              items: itemsToCharge.map((i) => ({
                nombre: i.nombre,
                cantidad: i.cantidad,
                subtotal: getSmartCartItemPricing(i).net,
              })),
              totalPaid: remainingAfterWallet + walletAmountToApply,
              tipAmount: effectiveStationTip,
              paymentMethodLabel:
                walletAmountToApply > 0
                  ? `Saldo Pase Alfa ($${formatMoney(walletAmountToApply)}) + Terminal ($${formatMoney(remainingAfterWallet)})`
                  : 'Tarjeta en Estación (Point Smart)',
              stampsAdded: loyalty.stampsAdded,
              currentStamps: loyalty.currentStamps,
              targetStamps: loyalty.targetStamps,
              coinsEarned: loyalty.coinsEarned,
              saleId,
              reservationId: selectedResForManage.id,
            });

            playSmartChime('payment_ok');
            setIsSubmittingSale(false);
            setIsCheckoutOpen(false);
            setSelectedResForManage(null);
            toast({
              title: 'Cobro en terminal aprobado',
              description: 'Servicio cerrado y comprobante enviado a la App del cliente.',
            });
          }
        });

        terminalUnsubRef.current = unsub;
      } catch (err: any) {
        const saleToRevert = createdSaleId || waitingTerminalSaleId;
        if (saleToRevert) {
          await revertPendingSmartTerminalSale(db, saleToRevert);
          setWaitingTerminalSaleId(null);
        }
        setIsSubmittingSale(false);
        playSmartChime('alert');
        toast({
          variant: 'destructive',
          title: 'Error en Terminal',
          description: err?.message || 'Revisa que la terminal esté encendida.',
        });
      }
      return;
    }

    // FLUJO B: EFECTIVO (CAJA INDIVIDUAL DE ESTACIÓN) O TRANSFERENCIA (CON O SIN SALDO PASE ALFA / ALFACOINS)
    setIsSubmittingSale(true);
    try {
      const { saleId } = await createSmartSaleRecord({
        db,
        local: currentLocal,
        client: clientObj,
        cartItems: itemsToCharge,
        fullReservationItems: draftItems,
        paymentMethod,
        pagoEstadoInitial: 'Pagado',
        origin: 'estacion',
        tipAmount: effectiveStationTip,
        tipMethod: paymentMethod,
        anticipoPagado: anticipoForThisSale,
        walletAmountUsed: walletAmountToApply,
        alfaCoinsToUse: stationCoinsRedemption.coinsUsed,
        pointsDiscount: stationCoinsRedemption.discountMxn,
        appliedBenefit: appliedStationBenefit,
        vipMonthlyCourtesyApplied: useStationVipCourtesy,
        reservationId: selectedResForManage.id,
        collectedByBarber: activeBarber,
        isComplementaryExtraSale: manageFinancials.wasOriginalPaidAtKiosk,
        allServices,
      });

      const loyalty = await finalizeSmartSaleLoyalty({
        db,
        client: clientObj,
        cartItems: itemsToCharge,
        saleTotal: remainingAfterWallet,
        anticipoPagado: anticipoForThisSale,
        walletAmountUsed: walletAmountToApply,
        alfaCoinsToUse: stationCoinsRedemption.coinsUsed,
        pointsDiscount: stationCoinsRedemption.discountMxn,
        appliedBenefit: appliedStationBenefit,
        vipMonthlyCourtesyApplied: useStationVipCourtesy,
        localName: currentLocal.name,
        saleId,
        allServices,
      });

      const baseMethodLabel =
        paymentMethod === 'efectivo' ? 'Efectivo en Estación' : 'Transferencia SPEI';

      await notifyClientDigitalReceiptInApp({
        db,
        client: clientObj,
        localName: currentLocal.name,
        barberName: activeBarber.publicName || activeBarber.name,
        items: itemsToCharge.map((i) => ({
          nombre: i.nombre,
          cantidad: i.cantidad,
          subtotal: getSmartCartItemPricing(i).net,
        })),
        totalPaid: remainingAfterWallet + walletAmountToApply,
        tipAmount: effectiveStationTip,
        paymentMethodLabel:
          walletAmountToApply > 0
            ? `Saldo Pase Alfa ($${formatMoney(walletAmountToApply)}) + ${baseMethodLabel} ($${formatMoney(remainingAfterWallet)})`
            : baseMethodLabel,
        stampsAdded: loyalty.stampsAdded,
        currentStamps: loyalty.currentStamps,
        targetStamps: loyalty.targetStamps,
        coinsEarned: loyalty.coinsEarned,
        saleId,
        reservationId: selectedResForManage.id,
      });

      if (paymentMethod === 'transferencia') {
        await logAuditAction({
          action: 'COBRO_TRANSFERENCIA_ESTACION',
          details: `Barbero ${activeBarber.name} registró cobro por transferencia de $${formatMoney(remainingAfterWallet)} a ${clientObj.nombre}`,
          userId: activeBarber.id,
          userName: activeBarber.name,
          userRole: 'Barbero',
          severity: 'info',
          entityId: saleId,
          localId: activeLocalId,
        });
      }

      playSmartChime('payment_ok');
      setIsCheckoutOpen(false);
      setSelectedResForManage(null);
      toast({
        title:
          paymentMethod === 'efectivo'
            ? `Cobro en efectivo registrado ($${formatMoney(remainingAfterWallet)})`
            : 'Cobro por transferencia registrado',
        description:
          paymentMethod === 'efectivo'
            ? 'Registrado en tu caja individual de estación para tu corte semanal.'
            : 'Comprobante digital enviado al chat de Janeth en la App.',
      });
    } catch (err: any) {
      playSmartChime('alert');
      toast({
        variant: 'destructive',
        title: 'No se pudo completar el cobro',
        description: err?.message || 'Intenta nuevamente.',
      });
    } finally {
      setIsSubmittingSale(false);
    }
  };

  const handleCancelTerminalAttempt = async () => {
    if (terminalUnsubRef.current) {
      terminalUnsubRef.current();
      terminalUnsubRef.current = null;
    }
    if (waitingTerminalSaleId) {
      await revertPendingSmartTerminalSale(db, waitingTerminalSaleId);
      setWaitingTerminalSaleId(null);
    }
    setIsSubmittingSale(false);
  };

  // Reportar Inasistencia / Cancelación Antifraude (Requiere código de 4 dígitos + alerta a cliente en App)
  const handleConfirmAuthorizedNoShow = async () => {
    if (!resForNoShow || !activeBarber || !currentLocal) return;
    setIsSubmittingNoShow(true);
    try {
      const authRes = await validateAndConsumeAuthCode({
        db,
        code: noShowAuthCode,
        requiredPermission: 'reserves',
        userId: activeBarber.userId || user?.uid || activeBarber.id,
        userName: activeBarber.name,
        userRole: 'Barbero / Estación',
        localId: activeLocalId,
        operationDescription: `Marcar cita de las ${resForNoShow.hora_inicio} como ${noShowReason} desde Estación`,
        moduleLabel: 'Estación Antifraude',
      });

      if (!authRes.valid) {
        playSmartChime('alert');
        toast({
          variant: 'destructive',
          title: 'Código de autorización inválido',
          description: authRes.error || 'Solicita un código temporal de 4 dígitos a Administración.',
        });
        return;
      }

      const clientObj =
        clients.find((c) => c.id === resForNoShow.cliente_id) || resForNoShow.customer;

      if (noShowReason === 'Cancelada') {
        let handledCancelApi = false;
        try {
          const idToken = await firebaseClientAuth.currentUser?.getIdToken();
          if (idToken) {
            const resp = await fetch('/api/wallet/refund-reservation', {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${idToken}`,
              },
              body: JSON.stringify({
                reservationId: resForNoShow.id,
                reason: `Cancelada desde Estación (${activeBarber.name}) con código autorizado`,
              }),
            });
            if (resp.ok) handledCancelApi = true;
          }
        } catch (cancelApiErr) {
          console.warn('[Estacion] Fallback cancelación local:', cancelApiErr);
        }
        await updateDoc(doc(db, 'reservas', resForNoShow.id), {
          ...(handledCancelApi ? {} : { estado: 'Cancelado' }),
          cancelado_por_barbero_id: activeBarber.id,
          codigo_autorizacion_usado: noShowAuthCode.trim(),
          cancelado_en: serverTimestamp(),
        });
      } else {
        // Inasistencia ("No asiste"): retener anticipo si existía (respetando proporción de Saldo Pase Alfa para no duplicar efectivo en Caja)
        const depositPaidOnRes = Math.max(
          Number(resForNoShow.anticipo_pagado || 0),
          Number(resForNoShow.anticipoPagado || 0),
          Number(resForNoShow.monto_pagado || 0),
          Number((resForNoShow as any).pagado_con_monedero || 0),
          Number(resForNoShow.monto_pagado_real || 0)
        );
        const walletPart = Math.max(
          0,
          Math.min(
            depositPaidOnRes,
            Number(
              (resForNoShow as any).pagado_con_monedero ||
                ((resForNoShow as any).metodo_pago_anticipo === 'monedero' ? depositPaidOnRes : 0)
            )
          )
        );
        const freshPart = Math.max(0, Math.round((depositPaidOnRes - walletPart) * 100) / 100);

        if (depositPaidOnRes > 0) {
          const totalRes = Number(resForNoShow.total || resForNoShow.precio || depositPaidOnRes || 1);
          const ratio = depositPaidOnRes / (totalRes || 1);
          const scaledItems = Array.isArray(resForNoShow.items) && resForNoShow.items.length > 0
            ? resForNoShow.items.map((item: any) => ({
                ...item,
                precio: Math.round(Number(item.precio || item.subtotal || 0) * ratio * 100) / 100,
                subtotal: Math.round(Number(item.subtotal || item.precio || 0) * ratio * 100) / 100,
              }))
            : [
                {
                  id: 'anticipo-retenido',
                  nombre: 'Anticipo Retenido por Inasistencia',
                  tipo: 'servicio',
                  precio: depositPaidOnRes,
                  subtotal: depositPaidOnRes,
                  barbero_id: activeBarber.id,
                },
              ];
          const depSaleId = (resForNoShow as any).deposit_payment_id || `deposit_${resForNoShow.id}`;
          await setDoc(
            doc(db, 'ventas', depSaleId),
            {
              id: depSaleId,
              reservationId: resForNoShow.id,
              cliente_id: resForNoShow.cliente_id || '',
              cliente_nombre: clientObj ? `${clientObj.nombre} ${clientObj.apellido || ''}`.trim() : 'Cliente',
              local_id: activeLocalId || 'default',
              fecha_hora_venta: Timestamp.now(),
              fecha_pago: Timestamp.now(),
              monto_anticipo: depositPaidOnRes,
              anticipoPagado: depositPaidOnRes,
              anticipo_pagado: depositPaidOnRes,
              tipo_venta: 'anticipo_retenido',
              total: depositPaidOnRes,
              subtotal: depositPaidOnRes,
              monto_pagado_real: freshPart,
              ...(walletPart > 0 ? { pago_monedero: walletPart, monedero_descontado: true } : {}),
              saldo_pendiente: 0,
              pago_estado: 'Pagado',
              metodo_pago:
                walletPart > 0 && freshPart > 0
                  ? 'combinado'
                  : walletPart > 0
                    ? 'monedero'
                    : (resForNoShow as any).metodo_pago_anticipo || 'mercadopago',
              items: scaledItems,
              motivo: 'Anticipo Retenido por Inasistencia (Estación)',
            },
            { merge: true }
          );
        }

        await updateDoc(doc(db, 'reservas', resForNoShow.id), {
          estado: 'No asiste',
          ...(depositPaidOnRes > 0
            ? {
                pago_estado: 'Pagado',
                saldo_pendiente: 0,
                anticipo_retenido: true,
                monto_retenido: depositPaidOnRes,
              }
            : {}),
          cancelado_por_barbero_id: activeBarber.id,
          codigo_autorizacion_usado: noShowAuthCode.trim(),
          cancelado_en: serverTimestamp(),
        });

        if (resForNoShow.cliente_id) {
          await updateDoc(doc(db, 'clientes', resForNoShow.cliente_id), {
            citas_no_asistidas: increment(1),
          }).catch(() => {});
        }
      }

      if (clientObj) {
        await notifyClientNoShowAntiFraudInApp({
          db,
          client: clientObj,
          localName: currentLocal.name,
          barberName: activeBarber.publicName || activeBarber.name,
          horaInicio: resForNoShow.hora_inicio,
          reasonLabel: noShowReason === 'No asiste' ? 'No asistió' : 'Cancelada',
          reservationId: resForNoShow.id,
        });
      }

      await logAuditAction({
        action: 'CITA_INASISTENCIA_ESTACION',
        details: `${activeBarber.name} marcó "${noShowReason}" en cita de ${clientObj?.nombre || 'Cliente'} (${resForNoShow.hora_inicio}) con código autorizado y se envió verificación automática a la App del cliente.`,
        userId: activeBarber.id,
        userName: activeBarber.name,
        userRole: 'Barbero',
        authCode: noShowAuthCode.trim(),
        severity: 'warning',
        entityId: resForNoShow.id,
        localId: activeLocalId,
      });

      setNoShowAuthCode('');
      setResForNoShow(null);
      toast({
        title: `Cita marcada como "${noShowReason}"`,
        description: 'Se envió mensaje automático de confirmación al cliente en la App.',
      });
    } finally {
      setIsSubmittingNoShow(false);
    }
  };

  const handleVerifyAdminExit = async () => {
    setIsVerifyingExit(true);
    try {
      const res = await validateAndConsumeAuthCode({
        db,
        code: adminExitCode,
        requiredPermission: 'any',
        userId: user?.uid || 'estacion',
        userName: user?.displayName || 'Admin Estación',
        userRole: user?.role,
        localId: activeLocalId,
        operationDescription: 'Salir de modo Estación al panel administrativo',
        moduleLabel: 'Estación Sin Recepcionista',
      });
      if (!res.valid) {
        toast({ variant: 'destructive', title: 'Código inválido', description: res.error });
        return;
      }
      setAdminExitCode('');
      setIsAdminExitOpen(false);
      router.push('/settings/locales');
    } finally {
      setIsVerifyingExit(false);
    }
  };

  // Guardia de aislamiento si la sucursal NO tiene activado el interruptor
  if (!localesLoading && currentLocal && !isAutomatedBranch(currentLocal)) {
    const smartLocals = locales.filter((l) => isAutomatedBranch(l));
    return (
      <div className="min-h-screen bg-gradient-to-b from-[#070D1B] via-[#0E182E] to-[#070D1B] text-white flex items-center justify-center p-6">
        <div className="max-w-lg w-full rounded-2xl border-2 border-blue-500 bg-[#10172b] shadow-2xl overflow-hidden">
          <div className="relative overflow-hidden bg-gradient-to-r from-[#10172b] via-[#1c2847] to-[#12192d] p-5 border-b border-slate-800">
            <div className="header-light-beam absolute inset-0 pointer-events-none" />
            <div className="relative z-10 flex items-center gap-3">
              <Lock className="h-5 w-5 text-blue-400 shrink-0" />
              <div>
                <h1 className="text-base font-bold text-white">
                  Modo Estación Desactivado en {currentLocal.name}
                </h1>
                <p className="text-xs text-slate-300">
                  Esta sucursal opera de manera tradicional con recepcionista.
                </p>
              </div>
            </div>
          </div>
          <div className="p-5 space-y-4">
            <p className="text-xs text-slate-300">
              Activa el interruptor <strong className="text-white">Sucursal Automatizada (Sin Recepcionista)</strong> únicamente en el local correspondiente desde Configuración → Locales.
            </p>
            {smartLocals.length > 0 && (
              <div className="grid gap-2">
                {smartLocals.map((sl) => (
                  <Button
                    key={sl.id}
                    variant="outline"
                    onClick={() => {
                      setActiveLocalId(sl.id);
                      setSelectedLocalId(sl.id);
                    }}
                    className="justify-between border-blue-500/40 bg-[#151f38] text-white hover:bg-blue-500/15 text-xs h-10"
                  >
                    <span>{sl.name}</span>
                    <span className="text-blue-400 font-semibold">Abrir Estación →</span>
                  </Button>
                ))}
              </div>
            )}
            <div className="flex justify-end">
              <Button variant="alfa" size="sm" onClick={() => router.push('/settings/locales')} className="h-9 px-4 text-xs font-semibold">
                Ir a Locales
              </Button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-gradient-to-b from-[#070D1B] via-[#0B1426] to-[#060B16] text-white flex flex-col select-none">
      {/* CABECERA COMPACTA DE MINI-TABLET DE ESTACIÓN */}
      <header className="relative overflow-hidden bg-gradient-to-r from-[#0d1426] via-[#17223d] to-[#0d1426] border-b border-slate-800 px-3.5 sm:px-6 py-2.5 shrink-0">
        <div className="header-light-beam absolute inset-0 pointer-events-none" />
        <div className="relative z-10 flex items-center justify-between gap-3 max-w-6xl mx-auto w-full">
          <div className="flex items-center gap-2.5 min-w-0">
            <Scissors className="h-5 w-5 text-[#C5A880] shrink-0" />
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-sm sm:text-base font-black tracking-wide text-white">
                  ESTACIÓN VATOS ALFA
                </span>
                {currentLocal && (
                  <Badge
                    variant="outline"
                    className="border-blue-500/40 bg-blue-500/10 text-blue-300 text-[10px] font-sans font-semibold px-2 py-0"
                  >
                    <MapPin className="h-2.5 w-2.5 text-blue-400 mr-1" />
                    {currentLocal.name}
                  </Badge>
                )}
              </div>
              {activeBarber && (
                <p className="text-[11px] text-slate-300 truncate">
                  Barbero activo: <strong className="text-white">{activeBarber.name}</strong>
                  {activeBarber.numeroEstacion ? ` • Estación ${activeBarber.numeroEstacion}` : ''}
                </p>
              )}
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setIsAppQrModalOpen(true)}
              className="h-8 px-2.5 rounded-lg border-[#C5A880]/40 bg-[#141d34] text-[#C5A880] text-xs font-semibold gap-1.5"
              title="Mostrar QR de la App al cliente"
            >
              <QrCode className="h-3.5 w-3.5 text-[#C5A880]" />
              <span className="hidden sm:inline">QR App</span>
            </Button>

            {activeBarber && (
              <>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setWalletTopupTargetClient(null);
                    setIsWalletTopupOpen(true);
                  }}
                  className="h-8 px-2.5 rounded-lg border-blue-400/50 bg-blue-600/20 hover:bg-blue-600/30 text-blue-100 text-xs font-semibold gap-1.5 font-sans"
                >
                  <Plus className="h-3.5 w-3.5 text-blue-300" />
                  <span>Recargar Saldo Alfa</span>
                </Button>

                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setIsCashDrawerOpen(true)}
                  className={cn(
                    'h-8 px-2.5 rounded-lg text-white text-xs font-semibold gap-1.5 font-sans',
                    myShiftSummary.cashCollectedSales >= myShiftSummary.cashAlertThreshold
                      ? 'border-red-500/50 bg-red-950/40'
                      : 'border-blue-500/40 bg-[#141e38]'
                  )}
                >
                  <Wallet className={cn('h-3.5 w-3.5', myShiftSummary.cashCollectedSales >= myShiftSummary.cashAlertThreshold ? 'text-red-400' : 'text-blue-400')} />
                  <span>Mi Caja: ${formatMoney(myShiftSummary.cashCollectedSales)}</span>
                </Button>

                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => setUnlockedBarberId(null)}
                  className="h-8 px-2 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 text-xs gap-1"
                  title="Bloquear mi estación / Cambiar barbero"
                >
                  <LogOut className="h-3.5 w-3.5 text-slate-400" />
                  <span className="hidden md:inline">Bloquear</span>
                </Button>
              </>
            )}

            <span className="text-xs sm:text-sm font-bold text-white font-sans pl-2 border-l border-slate-800">
              {format(currentTime, 'HH:mm')}
            </span>

            <button
              type="button"
              onClick={() => setIsAdminExitOpen(true)}
              className="h-8 w-8 rounded-lg text-slate-500 hover:text-white hover:bg-white/10 flex items-center justify-center"
              title="Salida administrativa"
            >
              <Lock className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </header>

      {/* CUERPO PRINCIPAL DE ESTACIÓN */}
      <main className="flex-1 max-w-6xl w-full mx-auto p-3.5 sm:p-5 overflow-y-auto scrollbar-thin flex flex-col gap-4">
        {/* ==================== SELECCIÓN DE BARBERO Y DESBLOQUEO PIN ==================== */}
        {!activeBarber ? (
          <div className="max-w-3xl w-full mx-auto my-auto space-y-5">
            <div className="text-center space-y-1">
              <h1 className="text-xl sm:text-2xl font-black text-white">
                Selecciona tu Estación para Iniciar Turno
              </h1>
              <p className="text-xs text-slate-400">
                Cada estación es individual y está protegida con tu PIN personal de 4 dígitos.
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3.5">
              {branchProfessionals.map((prof) => {
                const waitingCount = todayReservations.filter(
                  (r) => r.barbero_id === prof.id && r.estado === 'En espera'
                ).length;
                return (
                  <button
                    key={prof.id}
                    type="button"
                    onClick={() => {
                      setPendingLoginBarber(prof);
                      setPinInput('');
                      setNewPinToSave('');
                    }}
                    className="rounded-2xl border-2 border-slate-800 hover:border-blue-500 bg-[#10172b] hover:bg-[#15203c] p-5 text-left transition-all flex flex-col justify-between gap-4"
                  >
                    <div className="flex items-center gap-3">
                      <Avatar className="h-12 w-12 border border-slate-700">
                        <AvatarImage src={prof.avatarUrl} alt={prof.name} />
                        <AvatarFallback className="bg-[#202A49] text-white font-bold">
                          {prof.name.slice(0, 2).toUpperCase()}
                        </AvatarFallback>
                      </Avatar>
                      <div className="min-w-0">
                        <p className="text-sm font-bold text-white truncate">{prof.name}</p>
                        <p className="text-xs text-slate-400 font-sans">
                          {prof.numeroEstacion ? `Estación ${prof.numeroEstacion}` : 'Estación Individual'}
                        </p>
                      </div>
                    </div>

                    <div className="pt-3 border-t border-slate-800 flex items-center justify-between text-xs">
                      {waitingCount > 0 ? (
                        <span className="text-blue-400 font-bold flex items-center gap-1.5 font-sans">
                          <BellRing className="h-3.5 w-3.5 text-blue-400" />
                          {waitingCount} en espera
                        </span>
                      ) : (
                        <span className="text-slate-400 flex items-center gap-1.5">
                          <KeyRound className="h-3.5 w-3.5 text-slate-400" />
                          Ingresar PIN
                        </span>
                      )}
                      <span className="text-blue-400 font-semibold">Abrir →</span>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        ) : (
          /* ==================== PANEL OPERATIVO DE LA ESTACIÓN DEL BARBERO ==================== */
          <>
            {/* ALERTA EN VIVO DE CLIENTES EN SALA DE ESPERA */}
            {waitingInLoungeList.length > 0 && (
              <div className="rounded-2xl border-2 border-blue-500 bg-gradient-to-r from-[#132347] via-[#192e5c] to-[#122040] p-3.5 sm:p-4 shadow-[0_8px_28px_rgba(59,130,246,0.25)] space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs sm:text-sm font-black text-white flex items-center gap-2">
                    <BellRing className="h-4 w-4 text-blue-300 animate-pulse" />
                    ¡TIENES {waitingInLoungeList.length}{' '}
                    {waitingInLoungeList.length === 1 ? 'CLIENTE EN SALA DE ESPERA' : 'CLIENTES EN SALA DE ESPERA'}!
                  </span>
                  <span className="text-[11px] text-blue-200 font-sans">
                    Llámalo por su nombre al pasar al sillón
                  </span>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                  {waitingInLoungeList.map((wRes) => {
                    const cl = clients.find((c) => c.id === wRes.cliente_id) || wRes.customer;
                    const isPaid = wRes.pago_estado === 'Pagado';
                    return (
                      <div
                        key={wRes.id}
                        className="rounded-xl border border-blue-400/30 bg-[#0d162c]/90 p-3 flex items-center justify-between gap-3"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="text-sm font-bold text-white truncate">
                              {cl ? `${cl.nombre} ${cl.apellido || ''}`.trim() : 'Cliente'}
                            </span>
                            <Badge
                              variant="outline"
                              className={cn(
                                'text-[10px] font-sans font-semibold py-0 px-2',
                                isPaid
                                  ? 'border-blue-400/50 bg-blue-500/20 text-blue-200'
                                  : 'border-slate-600 bg-slate-800 text-slate-300'
                              )}
                            >
                              {isPaid
                                ? 'Pagado en Kiosco'
                                : `Por cobrar $${formatMoney(Number(wRes.saldo_pendiente ?? wRes.precio ?? 0))}`}
                            </Badge>
                          </div>
                          <p className="text-xs text-slate-300 truncate mt-0.5">
                            {wRes.servicio} • Turno {wRes.hora_inicio}
                          </p>
                        </div>
                        <Button
                          type="button"
                          variant="alfa"
                          size="sm"
                          onClick={() => handleStartChairService(wRes)}
                          className="h-9 px-3.5 text-xs font-bold shrink-0"
                        >
                          <Play className="h-3.5 w-3.5 mr-1.5 text-white" />
                          Pasar a Sillón
                        </Button>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* BANNER DE CLIENTE ACTUALMENTE EN SILLÓN (REGLA DE TRANSPARENCIA FRENTE AL ESPEJO) */}
            {activeInChairRes && (() => {
              const chairClient =
                clients.find((c) => c.id === activeInChairRes.cliente_id) || activeInChairRes.customer;
              const startedHour = formatTimestampHour(activeInChairRes.hora_inicio_atencion);
              const isPaidKiosk = activeInChairRes.pago_estado === 'Pagado';
              const chairTier =
                chairClient && isClientWithApp(chairClient)
                  ? evaluateClientAlfaTier(chairClient, nivelesConfig)
                  : null;
              const reqStamps = Math.max(1, targetStampsConfig === 10 ? 9 : targetStampsConfig);

              return (
                <div className="rounded-2xl border-2 border-[#C5A880] bg-gradient-to-r from-[#131d36] via-[#192646] to-[#11192e] p-4 sm:p-5 shadow-xl flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                  <div className="space-y-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <Badge
                        variant="outline"
                        className="border-[#C5A880]/60 bg-[#C5A880]/15 text-[#C5A880] text-[11px] font-sans font-bold"
                      >
                        EN ATENCIÓN EN SILLÓN {startedHour ? `• Inicio ${startedHour}` : ''}
                      </Badge>
                      <Badge
                        variant="outline"
                        className="border-blue-500/40 bg-blue-500/10 text-blue-300 text-[11px] font-sans"
                      >
                        {isPaidKiosk ? 'Pagado en Kiosco' : 'Pendiente de cobro al cerrar'}
                      </Badge>
                      {chairTier && (
                        <Badge
                          variant="outline"
                          className="border-blue-400/50 bg-blue-600/20 text-blue-200 text-[11px] font-sans font-semibold"
                        >
                          <Award className="h-3 w-3 text-blue-300 mr-1" />
                          {chairTier.tierName} • {Number(chairClient?.cortes_acumulados || 0)}/{reqStamps} sellos
                        </Badge>
                      )}
                    </div>
                    <h2 className="text-xl sm:text-2xl font-black text-white tracking-tight">
                      Atendiendo a:{' '}
                      {chairClient
                        ? `${chairClient.nombre} ${chairClient.apellido || ''}`.trim()
                        : 'Cliente Registrado'}
                    </h2>
                    <p className="text-xs sm:text-sm text-slate-300 font-sans">
                      {activeInChairRes.servicio} • Total actual: $
                      {formatMoney(Number(activeInChairRes.precio ?? activeInChairRes.total ?? 0))} MXN
                    </p>
                  </div>

                  <div className="flex items-center gap-2.5 shrink-0">
                    <Button
                      type="button"
                      variant="alfa"
                      onClick={() => openManageReservationModal(activeInChairRes)}
                      className="h-11 px-5 text-xs sm:text-sm font-bold"
                    >
                      <CheckCircle2 className="h-4 w-4 mr-2 text-white" />
                      Extras / Finalizar y Cobrar
                    </Button>
                  </div>
                </div>
              );
            })()}

            {/* AGENDA COMPACTA DE HOY DEL BARBERO */}
            <div className="rounded-2xl border border-slate-800 bg-[#0f1629] overflow-hidden flex-1 flex flex-col">
              <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between bg-[#131c34]">
                <div className="flex items-center gap-2">
                  <Clock className="h-4 w-4 text-slate-400" />
                  <h3 className="text-xs sm:text-sm font-bold text-white">
                    Mis Citas y Turnos de Hoy ({myReservations.length})
                  </h3>
                </div>
                <span className="text-xs text-slate-400 font-sans">
                  Completados hoy: <strong className="text-white">{myShiftSummary.completedCuts}</strong>
                </span>
              </div>

              <div className="divide-y divide-slate-800/70 overflow-y-auto scrollbar-thin">
                {myReservations.length === 0 ? (
                  <div className="py-14 text-center space-y-2">
                    <Scissors className="h-7 w-7 text-slate-600 mx-auto" />
                    <p className="text-xs text-slate-400">
                      Aún no tienes citas registradas hoy. Cuando un cliente se anote en el Kiosco o en la App, aparecerá aquí al instante.
                    </p>
                  </div>
                ) : (
                  myReservations.map((res) => {
                    const cl = clients.find((c) => c.id === res.cliente_id) || res.customer;
                    const st = String(res.estado || '');
                    const isCancelledOrNoShow =
                      st === 'Cancelado' || st === 'Cancelada' || st === 'No asiste';
                    const isDone = st === 'Asiste';
                    const isPaid = res.pago_estado === 'Pagado';
                    const hasApp = isClientWithApp(cl);

                    return (
                      <div
                        key={res.id}
                        className={cn(
                          'p-3.5 sm:px-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 transition-colors',
                          isDone || isCancelledOrNoShow ? 'opacity-60 bg-[#0b101f]' : 'hover:bg-white/[0.03]'
                        )}
                      >
                        <div className="flex items-start sm:items-center gap-3.5 min-w-0">
                          <div className="text-left min-w-[62px] shrink-0">
                            <span className="text-sm font-bold text-white font-sans block">
                              {res.hora_inicio}
                            </span>
                            <span className="text-[11px] text-slate-400 font-sans">{res.hora_fin}</span>
                          </div>

                          <div className="min-w-0 space-y-0.5">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="text-sm font-bold text-white truncate">
                                {cl ? `${cl.nombre} ${cl.apellido || ''}`.trim() : 'Cliente'}
                              </span>
                              {hasApp && cl && (() => {
                                const rowTier = evaluateClientAlfaTier(cl, nivelesConfig);
                                return (
                                  <Badge
                                    variant="outline"
                                    className="border-[#C5A880]/40 bg-[#C5A880]/10 text-[#C5A880] text-[10px] font-sans py-0 px-1.5"
                                  >
                                    <Smartphone className="h-2.5 w-2.5 text-[#C5A880] mr-1" />
                                    {rowTier.tierName}
                                  </Badge>
                                );
                              })()}
                              <Badge
                                variant="outline"
                                className={cn(
                                  'text-[10px] font-sans font-medium py-0 px-2',
                                  st === 'En atención'
                                    ? 'border-[#C5A880]/50 text-[#C5A880] bg-[#C5A880]/10'
                                    : st === 'En espera'
                                    ? 'border-blue-400/50 text-blue-300 bg-blue-500/15'
                                    : isDone
                                    ? 'border-slate-700 text-slate-300 bg-slate-800/60'
                                    : isCancelledOrNoShow
                                    ? 'border-red-500/30 text-red-400 bg-red-500/10'
                                    : 'border-slate-700 text-slate-400'
                                )}
                              >
                                {st}
                              </Badge>
                            </div>
                            <p className="text-xs text-slate-300 truncate font-sans">
                              {res.servicio} •{' '}
                              <strong className="text-white">
                                ${formatMoney(Number(res.precio ?? res.total ?? 0))}
                              </strong>{' '}
                              • {isPaid ? 'Pagado' : 'Por cobrar'} • Tel: {maskPhoneForStation(cl?.telefono)}
                            </p>
                          </div>
                        </div>

                        {!isDone && !isCancelledOrNoShow && (
                          <div className="flex items-center gap-2 self-end sm:self-center shrink-0">
                            {st !== 'En atención' && (
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                onClick={() => handleStartChairService(res)}
                                className="h-8 px-3 rounded-lg border-blue-500/40 bg-[#15203c] text-blue-300 hover:text-white text-xs font-semibold gap-1.5"
                              >
                                <Play className="h-3.5 w-3.5 text-blue-400" />
                                Iniciar Corte
                              </Button>
                            )}

                            <Button
                              type="button"
                              variant="alfa"
                              size="sm"
                              onClick={() => openManageReservationModal(res)}
                              className="h-8 px-3 text-xs font-semibold"
                            >
                              {isPaid ? 'Extras / Cerrar' : 'Cobrar / Extras'}
                            </Button>

                            {!isPaid && (
                              <button
                                type="button"
                                onClick={() => {
                                  setResForNoShow(res);
                                  setNoShowReason('No asiste');
                                  setNoShowAuthCode('');
                                }}
                                className="h-8 w-8 rounded-lg text-slate-400 hover:text-red-400 hover:bg-white/5 flex items-center justify-center transition-colors"
                                title="Reportar No Asistió / Cancelar (Requiere código)"
                              >
                                <X className="h-4 w-4" />
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          </>
        )}
      </main>

      {/* ==================== MODAL PIN DE ACCESO A ESTACIÓN ==================== */}
      <Dialog
        open={Boolean(pendingLoginBarber)}
        onOpenChange={(open) => !open && setPendingLoginBarber(null)}
      >
        <DialogContent
          hideCloseButton={true}
          className="max-w-sm p-0 overflow-hidden rounded-2xl border-2 border-blue-500 bg-[#10172b] text-white shadow-2xl"
        >
          <div className="relative overflow-hidden bg-gradient-to-r from-[#10172b] via-[#1c2847] to-[#12192d] p-4 border-b border-slate-800 flex items-center justify-between">
            <div className="header-light-beam absolute inset-0 pointer-events-none" />
            <div className="relative z-10 flex items-center gap-2.5">
              <KeyRound className="h-4 w-4 text-blue-400" />
              <div>
                <DialogTitle className="text-sm font-bold text-white">
                  Desbloquear Estación — {pendingLoginBarber?.name}
                </DialogTitle>
                <DialogDescription className="text-xs text-slate-300">
                  {pendingLoginBarber?.pinEstacion
                    ? 'Ingresa tu PIN personal de 4 dígitos'
                    : 'Ingresa código de autorización para asignar tu PIN'}
                </DialogDescription>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setPendingLoginBarber(null)}
              className="relative z-10 h-8 w-8 rounded-lg text-slate-400 hover:text-white flex items-center justify-center"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="p-5 space-y-4">
            <div className="h-12 rounded-xl border border-slate-700 bg-[#090f1d] flex items-center justify-center">
              <span className="text-2xl font-bold tracking-[0.5em] font-mono text-white">
                {pinInput ? '•'.repeat(pinInput.length) : '••••'}
              </span>
            </div>

            <div className="grid grid-cols-3 gap-2">
              {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((d) => (
                <button
                  key={d}
                  type="button"
                  onClick={() => pinInput.length < 6 && setPinInput((p) => p + d)}
                  className="h-12 rounded-xl border border-slate-700 bg-[#16213c] hover:bg-[#1e2d52] text-lg font-bold text-white font-sans"
                >
                  {d}
                </button>
              ))}
              <button
                type="button"
                onClick={() => setPinInput('')}
                className="h-12 rounded-xl border border-slate-800 bg-[#11192e] text-xs font-semibold text-slate-400"
              >
                Borrar
              </button>
              <button
                type="button"
                onClick={() => pinInput.length < 6 && setPinInput((p) => p + '0')}
                className="h-12 rounded-xl border border-slate-700 bg-[#16213c] hover:bg-[#1e2d52] text-lg font-bold text-white font-sans"
              >
                0
              </button>
              <button
                type="button"
                onClick={() => setPinInput((p) => p.slice(0, -1))}
                className="h-12 rounded-xl border border-slate-800 bg-[#11192e] flex items-center justify-center"
              >
                <Delete className="h-4 w-4 text-slate-400" />
              </button>
            </div>

            {!pendingLoginBarber?.pinEstacion && (
              <div className="space-y-1 pt-2 border-t border-slate-800">
                <Label className="text-[11px] text-slate-300">
                  Nuevo PIN personal de 4 dígitos para este barbero (opcional):
                </Label>
                <Input
                  type="text"
                  inputMode="numeric"
                  maxLength={4}
                  placeholder="Ej. 4829"
                  value={newPinToSave}
                  onChange={(e) => setNewPinToSave(e.target.value.replace(/\D/g, '').slice(0, 4))}
                  className="h-9 text-xs font-mono tracking-widest bg-[#090f1d] border-slate-700 text-white"
                />
              </div>
            )}

            <Button
              type="button"
              variant="alfa"
              disabled={isVerifyingPin || pinInput.length < 4}
              onClick={handleUnlockBarberStation}
              className="w-full h-10 text-xs font-bold"
            >
              {isVerifyingPin && <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />}
              Entrar a mi Estación
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* ==================== MODAL DE CUENTA / EXTRAS / CANDADO ANTIFRAUDE ==================== */}
      <Dialog
        open={Boolean(selectedResForManage) && !isCheckoutOpen}
        onOpenChange={(open) => !open && setSelectedResForManage(null)}
      >
        <DialogContent
          hideCloseButton={true}
          className="max-w-xl p-0 overflow-hidden rounded-2xl border-2 border-blue-500 bg-[#10172b] text-white shadow-2xl"
        >
          <div className="relative overflow-hidden bg-gradient-to-r from-[#10172b] via-[#1c2847] to-[#12192d] p-4 border-b border-slate-800 flex items-center justify-between">
            <div className="header-light-beam absolute inset-0 pointer-events-none" />
            <div className="relative z-10 flex items-center gap-2.5">
              <Scissors className="h-5 w-5 text-slate-300" />
              <div>
                <DialogTitle className="text-base font-bold text-white">
                  Cuenta del Servicio en Estación
                </DialogTitle>
                <DialogDescription className="text-xs text-slate-300">
                  Los servicios elegidos en Kiosco/App están protegidos contra bajas de precio
                </DialogDescription>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setSelectedResForManage(null)}
              className="relative z-10 h-8 w-8 rounded-lg text-slate-400 hover:text-white flex items-center justify-center"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="p-5 space-y-4 max-h-[75vh] overflow-y-auto scrollbar-thin">
            {/* Barra de Beneficios Pase Alfa y Escáner QR en Estación */}
            <div className="rounded-xl border border-blue-500/40 bg-[#0d162c] p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
              <div className="space-y-0.5">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-xs font-bold text-white">
                    {activeManageClient
                      ? `${activeManageClient.nombre} ${activeManageClient.apellido || ''}`.trim()
                      : 'Cliente'}
                  </span>
                  {activeManageClientTier && (
                    <Badge
                      variant="outline"
                      className="border-blue-400/50 bg-blue-600/20 text-blue-200 text-[10px] font-sans py-0 px-1.5"
                    >
                      {activeManageClientTier.tierName}
                      {activeManageClientTier.productDiscountPct > 0
                        ? ` • -${activeManageClientTier.productDiscountPct}% prod.`
                        : ''}
                    </Badge>
                  )}
                </div>
                <p className="text-[11px] text-slate-300 font-sans">
                  {appliedStationBenefit
                    ? `✓ Aplicado: ${appliedStationBenefit.benefitTitle} (${appliedStationBenefit.folio})`
                    : 'Escanea aquí 10.° Corte, Cumpleaños, Juntos es Mejor o Código Amigo'}
                </p>
              </div>
              <div className="flex items-center gap-1.5 shrink-0 flex-wrap">
                {canApplyVipCourtesyThisMonth && (
                  <button
                    type="button"
                    onClick={handleToggleStationVipCourtesy}
                    className={cn(
                      'px-2.5 py-1.5 rounded-lg border text-[11px] font-bold transition-all',
                      useStationVipCourtesy
                        ? 'border-blue-400 bg-blue-600 text-white'
                        : 'border-blue-500/40 bg-[#14203d] text-blue-200 hover:bg-blue-600/20'
                    )}
                  >
                    {useStationVipCourtesy ? '✓ Barba VIP Aplicada' : '+ Barba Express VIP'}
                  </button>
                )}
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setIsStationQrOpen(true)}
                  className="h-8 px-2.5 rounded-lg border-[#C5A880]/50 bg-[#16203a] hover:bg-[#1e2c4f] text-[#C5A880] text-[11px] font-bold gap-1.5"
                >
                  <QrCode className="h-3.5 w-3.5 text-[#C5A880]" />
                  QR / Código Beneficio
                </Button>
              </div>
            </div>

            {appliedStationBenefit &&
              (appliedStationBenefit.benefitId === 'regalo_cumpleanos' ||
                String(appliedStationBenefit.folio || '').includes('CUMPLE')) && (
                <div className="rounded-xl border border-blue-400/50 bg-blue-500/15 p-3 text-xs text-blue-200 font-sans">
                  <strong className="text-white block">🎂 Validación de Cumpleaños requerida:</strong>
                  Solicita la identificación oficial (INE) del cliente para corroborar su mes de nacimiento antes de finalizar.
                </div>
              )}

            {/* Lista de conceptos */}
            <div className="space-y-2">
              {draftItems.map((item) => {
                const pricing = getSmartCartItemPricing(item);
                return (
                  <div
                    key={item.uid}
                    className="rounded-xl border border-slate-800 bg-[#0b1222] p-3 flex items-center justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-xs sm:text-sm font-bold text-white">{item.nombre}</span>
                        {item.pagado_en_kiosco ? (
                          <Badge
                            variant="outline"
                            className="border-blue-500/40 bg-blue-500/15 text-blue-300 text-[10px] font-sans py-0 px-1.5"
                          >
                            <Check className="h-2.5 w-2.5 text-blue-400 mr-1" />
                            Pagado en Kiosco
                          </Badge>
                        ) : item.isLockedOriginal && !itemsUnlockedByAdmin ? (
                          <Badge
                            variant="outline"
                            className="border-slate-700 bg-slate-800/80 text-slate-300 text-[10px] font-sans py-0 px-1.5"
                          >
                            <Lock className="h-2.5 w-2.5 text-slate-400 mr-1" />
                            Protegido
                          </Badge>
                        ) : (
                          <Badge
                            variant="outline"
                            className="border-[#C5A880]/40 bg-[#C5A880]/10 text-[#C5A880] text-[10px] font-sans py-0 px-1.5"
                          >
                            Extra agregado
                          </Badge>
                        )}
                        {item.freeCutDiscountApplied && (
                          <Badge variant="outline" className="border-blue-400/50 bg-blue-600/20 text-blue-200 text-[10px] py-0 px-1.5">
                            10.° Corte Gratis
                          </Badge>
                        )}
                        {item.birthdayDiscountApplied && (
                          <Badge variant="outline" className="border-blue-400/50 bg-blue-600/20 text-blue-200 text-[10px] py-0 px-1.5">
                            Cumpleaños
                          </Badge>
                        )}
                        {item.vipMonthlyCourtesyItem && (
                          <Badge variant="outline" className="border-blue-400/50 bg-blue-600/20 text-blue-200 text-[10px] py-0 px-1.5">
                            Cortesía VIP
                          </Badge>
                        )}
                        {item.referralDiscountApplied && (
                          <Badge variant="outline" className="border-blue-400/50 bg-blue-600/20 text-blue-200 text-[10px] py-0 px-1.5">
                            Código Amigo
                          </Badge>
                        )}
                        {item.tierProductDiscountApplied && (
                          <Badge variant="outline" className="border-blue-400/50 bg-blue-600/20 text-blue-200 text-[10px] py-0 px-1.5">
                            Desc. Nivel
                          </Badge>
                        )}
                      </div>
                      <span className="text-[11px] text-slate-400 capitalize">{item.tipo}</span>
                    </div>

                    <div className="flex items-center gap-2.5 shrink-0">
                      {pricing.discountAmount > 0 && (
                        <span className="text-xs text-slate-500 line-through font-sans">
                          ${formatMoney(pricing.gross)}
                        </span>
                      )}
                      <span className="text-xs sm:text-sm font-semibold text-white font-sans">
                        ${formatMoney(pricing.net)}
                      </span>
                      {!item.pagado_en_kiosco && (
                        <button
                          type="button"
                          onClick={() => handleRemoveDraftItem(item.uid)}
                          className="text-slate-400 hover:text-red-400 p-1 transition-colors"
                          title={
                            item.isLockedOriginal && !itemsUnlockedByAdmin
                              ? 'Requiere código de autorización para retirar'
                              : 'Quitar concepto extra'
                          }
                        >
                          {item.isLockedOriginal && !itemsUnlockedByAdmin ? (
                            <Unlock className="h-4 w-4 text-slate-500" />
                          ) : (
                            <Trash2 className="h-4 w-4 text-red-400" />
                          )}
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Botón para agregar servicio extra o producto */}
            <Button
              type="button"
              variant="outline"
              onClick={() => setIsAddCatalogOpen(true)}
              className="w-full h-10 rounded-xl border-dashed border-blue-500/50 bg-[#141f3a] hover:bg-[#1a284b] text-blue-300 text-xs font-bold gap-2"
            >
              <Plus className="h-4 w-4 text-blue-400" />
              Agregar Servicio Extra o Producto (Barba, Ceja, Cera...)
            </Button>

            {/* Resumen económico */}
            <div className="rounded-xl border border-slate-800 bg-[#0b1222] p-3.5 space-y-1.5 font-sans">
              {manageFinancials.itemDiscountsTotal > 0 && (
                <>
                  <div className="flex justify-between text-xs text-slate-400">
                    <span>Subtotal regular:</span>
                    <span>${formatMoney(manageFinancials.grossSubtotal)}</span>
                  </div>
                  <div className="flex justify-between text-xs text-blue-400">
                    <span>Beneficios / Descuentos Pase Alfa:</span>
                    <span>-${formatMoney(manageFinancials.itemDiscountsTotal)}</span>
                  </div>
                </>
              )}
              <div className="flex justify-between text-xs text-slate-300">
                <span>Valor neto de la cita:</span>
                <span className="font-semibold text-white">${formatMoney(manageFinancials.fullSubtotal)}</span>
              </div>
              {manageFinancials.paidPreviously > 0 && (
                <div className="flex justify-between text-xs text-blue-400">
                  <span>Pagado previamente (Kiosco / Anticipo):</span>
                  <span>-${formatMoney(manageFinancials.paidPreviously)}</span>
                </div>
              )}
              <div className="flex justify-between text-sm font-bold text-white pt-1.5 border-t border-slate-800">
                <span>Saldo pendiente por cobrar ahora:</span>
                <span>${formatMoney(manageFinancials.pendingToCollect)} MXN</span>
              </div>
            </div>

            {/* Acción principal según exista o no saldo pendiente */}
            {manageFinancials.pendingToCollect <= 0 ? (
              manageFinancials.wasOriginalPaidAtKiosk &&
              !appliedStationBenefit &&
              !useStationVipCourtesy ? (
                <Button
                  type="button"
                  variant="alfa"
                  disabled={isSubmittingSale}
                  onClick={handleCompleteAlreadyPaidReservation}
                  className="w-full h-11 text-xs sm:text-sm font-bold"
                >
                  {isSubmittingSale ? (
                    <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                  ) : (
                    <CheckCircle2 className="h-4 w-4 mr-2 text-white" />
                  )}
                  Finalizar Corte (Pagado en Kiosco)
                </Button>
              ) : (
                <Button
                  type="button"
                  variant="alfa"
                  disabled={isSubmittingSale}
                  onClick={handleExecuteStationPayment}
                  className="w-full h-11 text-xs sm:text-sm font-bold"
                >
                  {isSubmittingSale ? (
                    <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                  ) : (
                    <CheckCircle2 className="h-4 w-4 mr-2 text-white" />
                  )}
                  Confirmar Cortesía / Liquidación ($0.00 MXN) y Cerrar
                </Button>
              )
            ) : (
              <Button
                type="button"
                variant="alfa"
                onClick={() => {
                  setPaymentMethod(activeTerminalId ? 'mercadopago' : 'efectivo');
                  setIsCheckoutOpen(true);
                }}
                className="w-full h-11 text-xs sm:text-sm font-bold"
              >
                Continuar a Cobrar ${formatMoney(manageFinancials.pendingToCollect)} MXN →
              </Button>
            )}
          </div>
        </DialogContent>
      </Dialog>

      {/* ==================== MODAL CATÁLOGO RÁPIDO PARA AGREGAR EXTRA / PRODUCTO ==================== */}
      <Dialog open={isAddCatalogOpen} onOpenChange={setIsAddCatalogOpen}>
        <DialogContent
          hideCloseButton={true}
          className="max-w-lg p-0 overflow-hidden rounded-2xl border-2 border-blue-500 bg-[#10172b] text-white shadow-2xl"
        >
          <div className="relative overflow-hidden bg-gradient-to-r from-[#10172b] via-[#1c2847] to-[#12192d] p-4 border-b border-slate-800 flex items-center justify-between">
            <div className="header-light-beam absolute inset-0 pointer-events-none" />
            <div className="relative z-10 flex items-center gap-2.5">
              <ShoppingBag className="h-4 w-4 text-slate-300" />
              <div>
                <DialogTitle className="text-sm font-bold text-white">
                  Agregar Extra o Producto
                </DialogTitle>
                <DialogDescription className="text-xs text-slate-300">
                  Suma servicios adicionales o productos con stock disponible
                </DialogDescription>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setIsAddCatalogOpen(false)}
              className="relative z-10 h-8 w-8 rounded-lg text-slate-400 hover:text-white flex items-center justify-center"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="p-4 space-y-3">
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setCatalogTab('servicios')}
                className={cn(
                  'h-9 rounded-xl text-xs font-bold border transition-all flex items-center justify-center gap-1.5',
                  catalogTab === 'servicios'
                    ? 'border-blue-500 bg-[#202A49] text-white'
                    : 'border-slate-800 bg-[#0b1222] text-slate-400'
                )}
              >
                <Scissors className="h-3.5 w-3.5 text-slate-300" />
                Servicios
              </button>
              <button
                type="button"
                onClick={() => setCatalogTab('productos')}
                className={cn(
                  'h-9 rounded-xl text-xs font-bold border transition-all flex items-center justify-center gap-1.5',
                  catalogTab === 'productos'
                    ? 'border-blue-500 bg-[#202A49] text-white'
                    : 'border-slate-800 bg-[#0b1222] text-slate-400'
                )}
              >
                <ShoppingBag className="h-3.5 w-3.5 text-slate-300" />
                Productos
              </button>
            </div>

            <Input
              placeholder="Buscar..."
              value={catalogSearch}
              onChange={(e) => setCatalogSearch(e.target.value)}
              className="h-9 text-xs bg-[#090f1d] border-slate-700 text-white"
            />

            <div className="max-h-72 overflow-y-auto space-y-1.5 scrollbar-thin pr-1">
              {catalogTab === 'servicios'
                ? allServices
                    .filter(
                      (s) =>
                        s.active &&
                        s.name.toLowerCase().includes(catalogSearch.toLowerCase())
                    )
                    .map((srv) => (
                      <button
                        key={srv.id}
                        type="button"
                        onClick={() => handleAddExtraItem(srv, 'servicio')}
                        className="w-full text-left rounded-xl border border-slate-800 hover:border-blue-500 bg-[#0b1222] p-3 flex items-center justify-between text-xs"
                      >
                        <span className="font-semibold text-white">{srv.name}</span>
                        <span className="font-semibold text-white font-sans shrink-0">
                          ${formatMoney(srv.price)}
                        </span>
                      </button>
                    ))
                : allProducts
                    .filter(
                      (p) =>
                        p.active &&
                        p.stock > 0 &&
                        p.nombre.toLowerCase().includes(catalogSearch.toLowerCase())
                    )
                    .map((prd) => (
                      <button
                        key={prd.id}
                        type="button"
                        onClick={() => handleAddExtraItem(prd, 'producto')}
                        className="w-full text-left rounded-xl border border-slate-800 hover:border-blue-500 bg-[#0b1222] p-3 flex items-center justify-between text-xs"
                      >
                        <div>
                          <span className="font-semibold text-white block">{prd.nombre}</span>
                          <span className="text-[10px] text-slate-400 font-sans">
                            Stock disponible: {prd.stock}
                          </span>
                        </div>
                        <span className="font-semibold text-white font-sans shrink-0">
                          ${formatMoney(prd.public_price)}
                        </span>
                      </button>
                    ))}
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* ==================== MODAL DE COBRO EN ESTACIÓN ==================== */}
      <Dialog
        open={isCheckoutOpen}
        onOpenChange={(open) => {
          if (!open && !waitingTerminalSaleId) setIsCheckoutOpen(false);
        }}
      >
        <DialogContent
          hideCloseButton={true}
          className="max-w-lg p-0 overflow-hidden rounded-2xl border-2 border-blue-500 bg-[#10172b] text-white shadow-2xl"
        >
          <div className="relative overflow-hidden bg-gradient-to-r from-[#10172b] via-[#1c2847] to-[#12192d] p-4 border-b border-slate-800 flex items-center justify-between">
            <div className="header-light-beam absolute inset-0 pointer-events-none" />
            <div className="relative z-10 flex items-center gap-2.5">
              <CreditCard className="h-5 w-5 text-blue-400" />
              <div>
                <DialogTitle className="text-base font-bold text-white">
                  Cobrar en Estación
                </DialogTitle>
                <DialogDescription className="text-xs text-slate-300">
                  Saldo por cobrar: ${formatMoney(manageFinancials.pendingToCollect)} MXN
                </DialogDescription>
              </div>
            </div>
            {!waitingTerminalSaleId && (
              <button
                type="button"
                onClick={() => setIsCheckoutOpen(false)}
                className="relative z-10 h-8 w-8 rounded-lg text-slate-400 hover:text-white flex items-center justify-center"
              >
                <X className="h-4 w-4" />
              </button>
            )}
          </div>

          {waitingTerminalSaleId ? (
            <div className="p-6 text-center space-y-4">
              <Loader2 className="h-10 w-10 text-blue-400 animate-spin mx-auto" />
              <div className="space-y-1">
                <h3 className="text-base font-bold text-white">
                  Esperando Pago en Terminal Point Smart...
                </h3>
                <p className="text-xs text-slate-300 font-sans">
                  Monto enviado: $
                  {formatMoney(remainingAfterWallet + effectiveStationTip)} MXN
                </p>
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={handleCancelTerminalAttempt}
                className="border-slate-700 text-slate-300 text-xs h-9"
              >
                Cancelar envío a terminal
              </Button>
            </div>
          ) : (
            <div className="p-5 space-y-4 max-h-[78vh] overflow-y-auto scrollbar-thin">
              {/* Canje de AlfaCoins del Cliente en Estación */}
              {activeManageClient &&
                isClientWithApp(activeManageClient) &&
                coinsConfig.activo !== false &&
                stationClientCoins >= stationMinCoinsRequired &&
                manageFinancials.pendingToCollect > 0 && (
                  <div className="rounded-xl border border-blue-500/40 bg-blue-600/10 p-3.5 flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Coins className="h-4 w-4 text-blue-400 shrink-0" />
                      <div>
                        <p className="text-xs font-bold text-white">
                          AlfaCoins disponibles: {stationClientCoins.toLocaleString()} Coins
                        </p>
                        <p className="text-[11px] text-slate-300 font-sans">
                          {useStationAlfaCoins && stationCoinsRedemption.discountMxn > 0
                            ? `Se aplican ${stationCoinsRedemption.coinsUsed} Coins (-$${formatMoney(stationCoinsRedemption.discountMxn)} MXN • tope ${coinsConfig.tope_descuento_pct || 50}%)`
                            : `Equivalen hasta $${formatMoney(stationClientCoins * Number(activeManageClientTier?.coinValue || 0.03))} MXN`}
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setUseStationAlfaCoins((prev) => !prev)}
                      className={cn(
                        'px-2.5 py-1 rounded-lg border text-[11px] font-bold shrink-0 transition-all',
                        useStationAlfaCoins
                          ? 'border-blue-400 bg-blue-600 text-white'
                          : 'border-slate-700 bg-[#0b1222] text-slate-300'
                      )}
                    >
                      {useStationAlfaCoins ? '✓ Coins Aplicados' : 'Usar AlfaCoins'}
                    </button>
                  </div>
                )}

              {/* Tarjeta de Saldo Pase Alfa del Cliente */}
              {saldoConfig.activo !== false && activeManageClient && isClientWithApp(activeManageClient) && (
                <div className="rounded-xl border border-blue-500/40 bg-blue-600/10 p-3.5 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Wallet className="h-4 w-4 text-blue-400 shrink-0" />
                      <div>
                        <p className="text-xs font-bold text-white">
                          Saldo Pase Alfa: ${formatMoney(clientWalletAvailable)} MXN
                        </p>
                        <p className="text-[11px] text-slate-300 font-sans">
                          {clientWalletAvailable > 0
                            ? walletAmountToApply > 0
                              ? remainingAfterWallet <= 0
                                ? `Cubre el 100% del servicio ($${formatMoney(walletAmountToApply)})`
                                : `Aplica -$${formatMoney(walletAmountToApply)} • Resta $${formatMoney(remainingAfterWallet)} por cobrar`
                              : 'Toca "Aplicar Saldo" para descontarlo de esta cuenta'
                            : 'Sin saldo disponible • Puede recargar ahora mismo contigo'}
                        </p>
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      {clientWalletAvailable > 0 && (
                        <button
                          type="button"
                          onClick={() => setUseClientWallet((prev) => !prev)}
                          className={cn(
                            'px-2.5 py-1 rounded-lg border text-[11px] font-bold transition-all',
                            useClientWallet
                              ? 'border-blue-400 bg-blue-600 text-white'
                              : 'border-slate-700 bg-[#0b1222] text-slate-300'
                          )}
                        >
                          {useClientWallet ? '✓ Saldo Aplicado' : 'Aplicar Saldo'}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          setWalletTopupTargetClient(activeManageClient);
                          setIsWalletTopupOpen(true);
                        }}
                        className="px-2.5 py-1 rounded-lg border border-blue-400/50 bg-[#141e38] hover:bg-blue-600/20 text-[11px] font-bold text-blue-200"
                      >
                        + Recargar
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {/* Selector de método para el remanente o propina */}
              {(remainingAfterWallet > 0 || effectiveStationTip > 0 || walletAmountToApply <= 0) && (
                <div className="grid grid-cols-3 gap-2">
                  <button
                    type="button"
                    onClick={() => setPaymentMethod('mercadopago')}
                    className={cn(
                      'p-3 rounded-xl border text-xs font-bold flex flex-col items-center gap-1.5 transition-all',
                      paymentMethod === 'mercadopago'
                        ? 'border-blue-500 bg-[#202A49] text-white'
                        : 'border-slate-800 bg-[#0b1222] text-slate-400'
                    )}
                  >
                    <CreditCard className="h-4 w-4 text-blue-400" />
                    <span>Terminal</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setPaymentMethod('efectivo')}
                    className={cn(
                      'p-3 rounded-xl border text-xs font-bold flex flex-col items-center gap-1.5 transition-all',
                      paymentMethod === 'efectivo'
                        ? 'border-blue-500 bg-[#202A49] text-white'
                        : 'border-slate-800 bg-[#0b1222] text-slate-400'
                    )}
                  >
                    <Banknote className="h-4 w-4 text-slate-300" />
                    <span>Efectivo</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setPaymentMethod('transferencia')}
                    className={cn(
                      'p-3 rounded-xl border text-xs font-bold flex flex-col items-center gap-1.5 transition-all',
                      paymentMethod === 'transferencia'
                        ? 'border-blue-500 bg-[#202A49] text-white'
                        : 'border-slate-800 bg-[#0b1222] text-slate-400'
                    )}
                  >
                    <Building2 className="h-4 w-4 text-slate-300" />
                    <span>SPEI</span>
                  </button>
                </div>
              )}

              {/* Propina */}
              <div className="space-y-2">
                <Label className="text-xs font-semibold text-slate-300 flex items-center gap-1.5">
                  <Coins className="h-3.5 w-3.5 text-[#C5A880]" />
                  Propina del cliente (opcional)
                </Label>
                <div className="grid grid-cols-5 gap-1.5">
                  {TIP_PRESETS.map((amt) => {
                    const active = !showCustomTip && tipAmount === amt;
                    return (
                      <button
                        key={amt}
                        type="button"
                        onClick={() => {
                          setShowCustomTip(false);
                          setTipAmount(amt);
                        }}
                        className={cn(
                          'h-8 rounded-lg border text-[11px] font-bold font-sans',
                          active
                            ? 'border-blue-500 bg-[#202A49] text-white'
                            : 'border-slate-800 bg-[#0b1222] text-slate-300'
                        )}
                      >
                        {amt === 0 ? 'No' : `+$${formatMoney(amt)}`}
                      </button>
                    );
                  })}
                  <button
                    type="button"
                    onClick={() => setShowCustomTip(true)}
                    className={cn(
                      'h-8 rounded-lg border text-[11px] font-bold font-sans',
                      showCustomTip
                        ? 'border-blue-500 bg-[#202A49] text-white'
                        : 'border-slate-800 bg-[#0b1222] text-slate-300'
                    )}
                  >
                    Otro
                  </button>
                </div>
                {showCustomTip && (
                  <Input
                    type="number"
                    min="0"
                    placeholder="Propina en MXN"
                    value={customTipStr}
                    onChange={(e) => setCustomTipStr(e.target.value)}
                    className="h-8 text-xs font-sans bg-[#090f1d] border-slate-700 text-white"
                  />
                )}
              </div>

              {/* Calculadora rápida de cambio en Efectivo */}
              {paymentMethod === 'efectivo' && (remainingAfterWallet > 0 || effectiveStationTip > 0) && (
                <div className="rounded-xl border border-slate-800 bg-[#0b1222] p-3.5 space-y-2.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-slate-300 font-semibold">Billete recibido (calcula cambio):</span>
                    <div className="flex gap-1.5">
                      {[200, 500, 1000].map((bill) => (
                        <button
                          key={bill}
                          type="button"
                          onClick={() => setCashReceivedStr(String(bill))}
                          className="px-2 py-0.5 rounded border border-slate-700 bg-[#141e38] text-[11px] font-sans text-slate-200 hover:text-white"
                        >
                          ${bill}
                        </button>
                      ))}
                    </div>
                  </div>
                  <Input
                    type="number"
                    placeholder="Monto recibido del cliente en efectivo"
                    value={cashReceivedStr}
                    onChange={(e) => setCashReceivedStr(e.target.value)}
                    className="h-9 text-xs font-sans bg-[#090f1d] border-slate-700 text-white"
                  />
                  {Number(cashReceivedStr) >= remainingAfterWallet + effectiveStationTip && (
                    <div className="flex items-center justify-between text-xs font-bold text-blue-400 font-sans pt-1">
                      <span>Cambio a devolver de tu caja:</span>
                      <span>
                        $
                        {formatMoney(
                          Number(cashReceivedStr) -
                            (remainingAfterWallet + effectiveStationTip)
                        )}{' '}
                        MXN
                      </span>
                    </div>
                  )}
                  <p className="text-[10px] text-slate-400">
                    El importe en efectivo (${formatMoney(remainingAfterWallet)}) quedará registrado en tu caja individual para tu corte semanal.
                  </p>
                </div>
              )}

              {/* Datos SPEI */}
              {paymentMethod === 'transferencia' && (remainingAfterWallet > 0 || effectiveStationTip > 0) && (
                <div className="rounded-xl border border-blue-500/30 bg-blue-500/10 p-3.5 space-y-1 text-xs font-sans">
                  <p className="font-bold text-white">Datos Oficiales para Transferencia SPEI:</p>
                  <p className="text-slate-300">Banco: {bankInfo.bank || 'Configurar en Ajustes → Pagos'}</p>
                  <p className="text-slate-300">Beneficiario: {bankInfo.accountHolder || 'VATOS ALFA'}</p>
                  <p className="text-blue-300 font-bold">CLABE: {bankInfo.clabe || 'Sin configurar'}</p>
                  <p className="text-[10px] text-slate-400 pt-1">
                    Verifica en la pantalla del cliente que la transferencia haya sido enviada antes de confirmar.
                  </p>
                </div>
              )}

              <div className="flex items-center justify-between pt-2 border-t border-slate-800 font-sans">
                <span className="text-xs text-slate-300">
                  {walletAmountToApply > 0 && remainingAfterWallet <= 0 && effectiveStationTip <= 0
                    ? 'Cubierto con Saldo Pase Alfa:'
                    : 'Total a cobrar ahora (con propina):'}
                </span>
                <span className="text-xl font-black text-white">
                  $
                  {formatMoney(
                    walletAmountToApply > 0 && remainingAfterWallet <= 0 && effectiveStationTip <= 0
                      ? walletAmountToApply
                      : remainingAfterWallet + effectiveStationTip
                  )}{' '}
                  MXN
                </span>
              </div>

              <Button
                type="button"
                variant="alfa"
                disabled={isSubmittingSale}
                onClick={handleExecuteStationPayment}
                className="w-full h-11 text-xs sm:text-sm font-bold"
              >
                {isSubmittingSale && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
                {walletAmountToApply > 0 && remainingAfterWallet <= 0 && effectiveStationTip <= 0
                  ? `Confirmar Liquidación con Saldo Pase Alfa ($${formatMoney(walletAmountToApply)})`
                  : paymentMethod === 'mercadopago'
                    ? `Enviar $${formatMoney(remainingAfterWallet + effectiveStationTip)} a Terminal Point Smart`
                    : paymentMethod === 'efectivo'
                      ? `Confirmar Efectivo Recibido ($${formatMoney(remainingAfterWallet + effectiveStationTip)}) y Cerrar`
                      : `Confirmar SPEI ($${formatMoney(remainingAfterWallet + effectiveStationTip)}) y Cerrar`}
              </Button>
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* ==================== MODAL DESBLOQUEO ANTIFRAUDE DE SERVICIO ORIGINAL ==================== */}
      <Dialog open={isUnlockItemsOpen} onOpenChange={setIsUnlockItemsOpen}>
        <DialogContent
          hideCloseButton={true}
          className="max-w-sm p-0 overflow-hidden rounded-2xl border-2 border-blue-500 bg-[#10172b] text-white shadow-2xl"
        >
          <div className="relative overflow-hidden bg-gradient-to-r from-[#10172b] via-[#1c2847] to-[#12192d] p-4 border-b border-slate-800 flex items-center justify-between">
            <div className="header-light-beam absolute inset-0 pointer-events-none" />
            <div className="relative z-10 flex items-center gap-2.5">
              <ShieldAlert className="h-4 w-4 text-slate-300" />
              <div>
                <DialogTitle className="text-sm font-bold text-white">
                  Servicio Protegido
                </DialogTitle>
                <DialogDescription className="text-xs text-slate-300">
                  Requiere código de 4 dígitos para retirar o bajar un servicio
                </DialogDescription>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setIsUnlockItemsOpen(false)}
              className="relative z-10 h-8 w-8 rounded-lg text-slate-400 hover:text-white flex items-center justify-center"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          <div className="p-4 space-y-3">
            <p className="text-xs text-slate-300">
              Para agregar servicios extras usa el botón <strong className="text-white">Agregar Extra</strong>. Si el cliente se equivocó al elegir su corte en el Kiosco, solicita un código temporal a Administración.
            </p>
            <Input
              type="password"
              inputMode="numeric"
              placeholder="••••"
              value={unlockAuthCode}
              onChange={(e) => setUnlockAuthCode(e.target.value)}
              className="h-10 text-center tracking-widest font-mono bg-[#090f1d] border-slate-700 text-white"
            />
            <Button
              type="button"
              variant="alfa"
              disabled={isValidatingUnlock || !unlockAuthCode}
              onClick={handleConfirmUnlockOriginalItems}
              className="w-full h-9 text-xs font-bold"
            >
              {isValidatingUnlock && <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />}
              Autorizar Ajuste
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* ==================== MODAL ANTIFRAUDE PARA INASISTENCIA / CANCELACIÓN ==================== */}
      <Dialog open={Boolean(resForNoShow)} onOpenChange={(open) => !open && setResForNoShow(null)}>
        <DialogContent
          hideCloseButton={true}
          className="max-w-md p-0 overflow-hidden rounded-2xl border-2 border-blue-500 bg-[#10172b] text-white shadow-2xl"
        >
          <div className="relative overflow-hidden bg-gradient-to-r from-[#10172b] via-[#1c2847] to-[#12192d] p-4 border-b border-slate-800 flex items-center justify-between">
            <div className="header-light-beam absolute inset-0 pointer-events-none" />
            <div className="relative z-10 flex items-center gap-2.5">
              <ShieldAlert className="h-5 w-5 text-red-400" />
              <div>
                <DialogTitle className="text-sm font-bold text-white">
                  Autorización de Inasistencia / Cancelación
                </DialogTitle>
                <DialogDescription className="text-xs text-slate-300">
                  Notifica automáticamente al cliente en su App VATOS ALFA
                </DialogDescription>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setResForNoShow(null)}
              className="relative z-10 h-8 w-8 rounded-lg text-slate-400 hover:text-white flex items-center justify-center"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="p-5 space-y-4">
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setNoShowReason('No asiste')}
                className={cn(
                  'h-9 rounded-xl border text-xs font-bold',
                  noShowReason === 'No asiste'
                    ? 'border-blue-500 bg-[#202A49] text-white'
                    : 'border-slate-800 bg-[#0b1222] text-slate-400'
                )}
              >
                No asistió
              </button>
              <button
                type="button"
                onClick={() => setNoShowReason('Cancelada')}
                className={cn(
                  'h-9 rounded-xl border text-xs font-bold',
                  noShowReason === 'Cancelada'
                    ? 'border-blue-500 bg-[#202A49] text-white'
                    : 'border-slate-800 bg-[#0b1222] text-slate-400'
                )}
              >
                Cancelada
              </button>
            </div>

            <p className="text-xs text-slate-300 leading-relaxed">
              Ingresa el código temporal de 4 dígitos proporcionado por Administración. Al confirmar, Janeth enviará una verificación automática al chat del cliente en la App.
            </p>

            <Input
              type="password"
              inputMode="numeric"
              placeholder="Código de 4 dígitos"
              value={noShowAuthCode}
              onChange={(e) => setNoShowAuthCode(e.target.value)}
              className="h-10 text-center tracking-widest font-mono bg-[#090f1d] border-slate-700 text-white"
            />

            <Button
              type="button"
              variant="alfa"
              disabled={isSubmittingNoShow || !noShowAuthCode}
              onClick={handleConfirmAuthorizedNoShow}
              className="w-full h-10 text-xs font-bold"
            >
              {isSubmittingNoShow && <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />}
              Confirmar con Código y Notificar
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* ==================== MODAL MI CAJA INDIVIDUAL Y CIERRE EXPRESS DE TURNO ==================== */}
      <Dialog open={isCashDrawerOpen} onOpenChange={setIsCashDrawerOpen}>
        <DialogContent
          hideCloseButton={true}
          className="sm:max-w-3xl lg:max-w-4xl p-0 overflow-hidden rounded-2xl border-2 border-blue-500 bg-[#10172b] text-white shadow-2xl"
        >
          <div className="relative overflow-hidden bg-gradient-to-r from-[#10172b] via-[#1c2847] to-[#12192d] p-4 border-b border-slate-800 flex items-center justify-between">
            <div className="header-light-beam absolute inset-0 pointer-events-none" />
            <div className="relative z-10 flex items-center gap-2.5">
              <Wallet className="h-5 w-5 text-slate-300" />
              <div>
                <DialogTitle className="text-base font-bold text-white">
                  Mi Caja y Cierre Express — {activeBarber?.name}
                </DialogTitle>
                <DialogDescription className="text-xs text-slate-300">
                  Conciliación individual de efectivo retenido, comisiones y arqueo rápido del turno
                </DialogDescription>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setIsCashDrawerOpen(false)}
              className="relative z-10 h-8 w-8 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 flex items-center justify-center"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="p-4 sm:p-5 font-sans space-y-3.5">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
              {/* Columna Izquierda: Arqueo y Comisiones */}
              <div className="space-y-3">
                <div className="rounded-xl border border-slate-800 bg-[#0b1222] p-3.5 space-y-2 text-xs">
                  <div className="flex justify-between text-slate-300">
                    <span>Fondo fijo base bajo llave:</span>
                    <span className="font-semibold text-white">${formatMoney(myShiftSummary.baseFloat)} MXN</span>
                  </div>
                  <div className="flex justify-between text-slate-300">
                    <span>(+) Efectivo de ventas cobrado hoy ({myShiftSummary.completedCuts} citas):</span>
                    <span className="font-semibold text-white">
                      ${formatMoney(myShiftSummary.cashCollectedSales)} MXN
                    </span>
                  </div>
                  <div className="flex justify-between text-sm font-bold text-blue-400 pt-2 border-t border-slate-800">
                    <span>Efectivo físico esperado en cajón:</span>
                    <span>${formatMoney(myShiftSummary.physicalDrawerTotal)} MXN</span>
                  </div>
                </div>

                <div className="rounded-xl border border-slate-800 bg-[#0b1222] p-3.5 space-y-2 text-xs">
                  <div className="flex justify-between text-slate-300">
                    <span>Comisiones generadas hoy:</span>
                    <span className="font-semibold text-white">
                      ${formatMoney(myShiftSummary.estimatedCommission)} MXN
                    </span>
                  </div>
                  <div className="flex justify-between text-slate-300">
                    <span>(+) Propinas en tarjeta hoy:</span>
                    <span className="font-semibold text-white">
                      ${formatMoney(myShiftSummary.cardTipsEarned)} MXN
                    </span>
                  </div>
                  <div className="flex justify-between text-slate-400">
                    <span>(-) Efectivo ya en tu estación (a descontar):</span>
                    <span>-${formatMoney(myShiftSummary.cashCollectedSales)} MXN</span>
                  </div>
                  <div className="flex justify-between text-sm font-bold pt-2 border-t border-slate-800">
                    <span className="text-white">Balance neto hoy:</span>
                    <span
                      className={cn(
                        myShiftSummary.netBalanceForBarber >= 0 ? 'text-blue-400' : 'text-red-400'
                      )}
                    >
                      {myShiftSummary.netBalanceForBarber >= 0
                        ? `+$${formatMoney(myShiftSummary.netBalanceForBarber)} a tu favor`
                        : `-$${formatMoney(Math.abs(myShiftSummary.netBalanceForBarber))} por entregar`}
                    </span>
                  </div>
                </div>
              </div>

              {/* Columna Derecha: Cierre Express */}
              <div className="rounded-xl border border-slate-800 bg-[#0b1222] p-3.5 space-y-3 flex flex-col justify-between">
                <div className="space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold uppercase tracking-wider text-slate-300">
                      Cierre Express de Turno
                    </span>
                    <span className="text-[11px] font-medium text-slate-400">
                      Umbral alerta CEO: ${formatMoney(myShiftSummary.cashAlertThreshold)}
                    </span>
                  </div>

                  {myShiftSummary.cashCollectedSales >= myShiftSummary.cashAlertThreshold && (
                    <div className="rounded-lg border border-red-500/30 bg-red-950/30 p-2.5 flex items-start gap-2 text-[11px] text-red-200">
                      <ShieldAlert className="h-4 w-4 text-red-400 shrink-0 mt-0.5" />
                      <span>
                        Retención de efectivo superior al umbral (${formatMoney(myShiftSummary.cashAlertThreshold)} MXN). Al cerrar el turno se notificará a Dirección / Gerencia.
                      </span>
                    </div>
                  )}

                  <div className="space-y-1">
                    <Label className="text-xs text-slate-300 font-medium">
                      Efectivo físico contado en cajón (MXN)
                    </Label>
                    <Input
                      type="number"
                      step="0.01"
                      min="0"
                      value={countedCashInput}
                      onChange={(e) => setCountedCashInput(e.target.value)}
                      className="h-9 bg-[#10172b] border-slate-700 text-white text-sm font-semibold font-sans"
                      placeholder={myShiftSummary.physicalDrawerTotal.toFixed(2)}
                    />
                  </div>

                  {(() => {
                    const counted = Number(countedCashInput || 0);
                    const diff = Math.round((counted - myShiftSummary.physicalDrawerTotal) * 100) / 100;
                    const isMatched = Math.abs(diff) < 1;
                    return (
                      <div className="flex items-center justify-between text-xs px-2.5 py-2 rounded-lg bg-[#10172b] border border-slate-800">
                        <span className="text-slate-400">Diferencia vs esperado:</span>
                        <span className={cn('font-semibold', isMatched ? 'text-blue-400' : 'text-red-400')}>
                          {diff >= 0 ? `+$${formatMoney(diff)}` : `-$${formatMoney(Math.abs(diff))}`} MXN
                        </span>
                      </div>
                    );
                  })()}

                  <div className="space-y-1">
                    <Label className="text-xs text-slate-300 font-medium">Notas del turno (opcional)</Label>
                    <Input
                      type="text"
                      value={expressCloseNote}
                      onChange={(e) => setExpressCloseNote(e.target.value)}
                      className="h-9 bg-[#10172b] border-slate-700 text-white text-xs font-sans"
                      placeholder="Ej. Sobres en caja fuerte o cambio entregado"
                    />
                  </div>
                </div>

                {lastExpressCloseInfo && (
                  <div className="rounded-lg border border-blue-500/40 bg-blue-950/30 p-2.5 text-[11px] text-slate-200 flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <CheckCircle2 className="h-4 w-4 text-blue-400 shrink-0" />
                      <span>
                        Último cierre: <strong className="font-mono">{lastExpressCloseInfo.folio}</strong> ({lastExpressCloseInfo.closedAt} hrs)
                      </span>
                    </div>
                  </div>
                )}
              </div>
            </div>

            <div className="flex flex-col sm:flex-row items-center justify-between gap-3 pt-2 border-t border-slate-800">
              <p className="text-[11px] text-slate-400 leading-relaxed">
                Fondo fijo base: ${formatMoney(myShiftSummary.baseFloat)} MXN. El efectivo retenido se descuenta automáticamente en tu liquidación de nómina.
              </p>
              <div className="flex items-center gap-2 shrink-0 w-full sm:w-auto justify-end">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => setIsCashDrawerOpen(false)}
                  className="text-slate-300 hover:text-white"
                >
                  Cerrar
                </Button>
                <Button
                  type="button"
                  variant="alfa"
                  size="sm"
                  disabled={isSubmittingExpressClose}
                  onClick={handleSubmitExpressShiftClose}
                  className="gap-1.5"
                >
                  {isSubmittingExpressClose ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <CheckCircle2 className="h-3.5 w-3.5" />
                  )}
                  <span>Confirmar Cierre Express</span>
                </Button>
              </div>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* ==================== MODAL QR APP PARA MOSTRAR AL CLIENTE ==================== */}
      <Dialog open={isAppQrModalOpen} onOpenChange={setIsAppQrModalOpen}>
        <DialogContent
          hideCloseButton={true}
          className="max-w-md p-0 overflow-hidden rounded-2xl border-2 border-blue-500 bg-[#10172b] text-white shadow-2xl"
        >
          <div className="relative overflow-hidden bg-gradient-to-r from-[#10172b] via-[#1c2847] to-[#12192d] p-4 border-b border-slate-800 flex items-center justify-between">
            <div className="header-light-beam absolute inset-0 pointer-events-none" />
            <div className="relative z-10 flex items-center gap-2.5">
              <Award className="h-5 w-5 text-[#C5A880]" />
              <div>
                <DialogTitle className="text-sm font-bold text-white">
                  Invita a tu Cliente a la App VATOS ALFA
                </DialogTitle>
                <DialogDescription className="text-xs text-slate-300">
                  Para que reciba su ticket digital y hable con Janeth
                </DialogDescription>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setIsAppQrModalOpen(false)}
              className="relative z-10 h-8 w-8 rounded-lg text-slate-400 hover:text-white flex items-center justify-center"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          <div className="p-5 grid grid-cols-2 gap-3 text-center">
            <div className="rounded-xl border border-slate-800 bg-[#0b1222] p-3 space-y-2">
              <span className="text-xs font-bold text-white block">Google Play</span>
              {appLinks.playStoreUrl ? (
                <img
                  src={getQrImageUrl(appLinks.playStoreUrl, 150)}
                  alt="Google Play QR"
                  className="h-32 w-32 mx-auto rounded-lg bg-white p-1"
                />
              ) : (
                <p className="text-[11px] text-slate-400 py-8">VATOS ALFA en Play Store</p>
              )}
            </div>
            <div className="rounded-xl border border-slate-800 bg-[#0b1222] p-3 space-y-2">
              <span className="text-xs font-bold text-white block">App Store</span>
              {appLinks.appStoreUrl ? (
                <img
                  src={getQrImageUrl(appLinks.appStoreUrl, 150)}
                  alt="App Store QR"
                  className="h-32 w-32 mx-auto rounded-lg bg-white p-1"
                />
              ) : (
                <p className="text-[11px] text-slate-400 py-8">VATOS ALFA en App Store</p>
              )}
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* ==================== MODAL SALIDA ADMINISTRATIVA ==================== */}
      <Dialog open={isAdminExitOpen} onOpenChange={setIsAdminExitOpen}>
        <DialogContent
          hideCloseButton={true}
          className="max-w-sm p-0 overflow-hidden rounded-2xl border-2 border-blue-500 bg-[#10172b] text-white shadow-2xl"
        >
          <div className="relative overflow-hidden bg-gradient-to-r from-[#10172b] via-[#1c2847] to-[#12192d] p-4 border-b border-slate-800 flex items-center justify-between">
            <div className="header-light-beam absolute inset-0 pointer-events-none" />
            <div className="relative z-10 flex items-center gap-2.5">
              <Lock className="h-4 w-4 text-slate-300" />
              <div>
                <DialogTitle className="text-sm font-bold text-white">Salir de Modo Estación</DialogTitle>
                <DialogDescription className="text-xs text-slate-300">
                  Requiere código administrativo
                </DialogDescription>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setIsAdminExitOpen(false)}
              className="relative z-10 h-8 w-8 rounded-lg text-slate-400 hover:text-white flex items-center justify-center"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          <div className="p-4 space-y-3">
            <Input
              type="password"
              inputMode="numeric"
              placeholder="••••"
              value={adminExitCode}
              onChange={(e) => setAdminExitCode(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && handleVerifyAdminExit()}
              className="h-10 text-center tracking-widest font-mono bg-[#090f1d] border-slate-700 text-white"
            />
            <Button
              type="button"
              variant="alfa"
              disabled={isVerifyingExit || !adminExitCode}
              onClick={handleVerifyAdminExit}
              className="w-full h-9 text-xs font-bold"
            >
              {isVerifyingExit && <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />}
              Desbloquear y Salir
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* ==================== MODAL RECARGA DE SALDO PASE ALFA DESDE ESTACIÓN ==================== */}
      <WalletTopupModal
        isOpen={isWalletTopupOpen}
        onOpenChange={setIsWalletTopupOpen}
        client={walletTopupTargetClient}
        localId={activeLocalId}
        collectedByBarber={activeBarber}
      />

      {/* ==================== MODAL ESCÁNER QR / BENEFICIOS DESDE ESTACIÓN ==================== */}
      <QRScannerModal
        isOpen={isStationQrOpen}
        onOpenChange={setIsStationQrOpen}
        fromCashbox={true}
        onApplyToSale={handleStationQrApplied}
      />
    </div>
  );
}

export default function EstacionPage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen bg-[#070D1B] flex items-center justify-center">
          <Loader2 className="h-8 w-8 animate-spin text-blue-400" />
        </div>
      }
    >
      <EstacionContent />
    </Suspense>
  );
}
