'use client';

import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import {
  QrCode,
  Camera,
  CheckCircle2,
  Sparkles,
  Scissors,
  CreditCard,
  Calendar,
  User,
  Plus,
  Minus,
  Smartphone,
  RotateCcw,
  Volume2,
  Search,
  AlertCircle,
  ExternalLink,
  Award,
  Clock,
  Tag,
  Loader2,
  X,
  Gift,
  Coins,
  FileText,
  Users,
  Crown,
  Percent,
  Wallet,
} from 'lucide-react';
import { useToast } from '@/hooks/use-toast';
import { useAuth } from '@/contexts/firebase-auth-context';
import { db } from '@/lib/firebase-client';
import {
  doc,
  getDoc,
  setDoc,
  deleteDoc,
  collection,
  query,
  where,
  getDocs,
  updateDoc,
  runTransaction,
  serverTimestamp,
  increment,
  onSnapshot,
} from 'firebase/firestore';
import type { Client } from '@/lib/types';
import { ClientDetailModal } from '@/components/clients/client-detail-modal';
import { WalletTopupModal } from '@/components/sales/wallet-topup-modal';
import { isClientWithApp } from '@/lib/client-app-helper';
import { getClientWalletBalance } from '@/lib/wallet-config';
import { cn, formatMoney } from '@/lib/utils';
import { format } from 'date-fns';
import {
  validateClientBirthdayForBenefit,
  verifyBenefitSignature,
  findMatchingReferrerClient,
  REFERRAL_DISCOUNT_PERCENT,
  REFERRAL_HOST_REWARD_COINS,
  calculateReferralMinNetPurchase,
  validateJuntosSchedule,
  isSameJuntosWeek,
  isSameJuntosPeriod,
  DEFAULT_JUNTOS_CONFIG,
  type JuntosEsMejorConfig,
  DEFAULT_DECIMA_CONFIG,
  type DecimaCorteConfig,
  DEFAULT_REFERRAL_CONFIG,
  type ReferralProgramConfig,
  JUNTOS_REWARD_COINS_PER_PERSON,
  getCurrentHaircutPrice,
  evaluateClientAlfaTier,
  MIN_BIRTHDAY_ELIGIBLE_VISITS,
  countEligibleHaircutVisitsFromSales,
  evaluateClientSalesForJuntosToday,
  formatJuntosDaysEs,
  formatJuntosHour12,
  type ClientTodayJuntosStatus,
  DEFAULT_CUMPLEANOS_CONFIG,
  resolveClientBirthdayGifts,
  formatBirthdayOptionSummary,
  type CumpleanosBenefitConfig,
  type BirthdayGiftOption,
} from '@/lib/benefit-security';

interface QRScannerModalProps {
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
  onClientSelectedForSale?: (client: Client) => void;
  onApplyToSale?: (payload: {
    client?: Client;
    benefitRedeemed?: any;
    useWallet?: boolean;
  }) => void;
  fromCashbox?: boolean;
}

// Sonido nativo de escaneo usando Web Audio API (cero dependencias externas)
function playBeep(success = true) {
  try {
    const AudioContextClass = window.AudioContext || (window as any).webkitAudioContext;
    if (!AudioContextClass) return;
    const ctx = new AudioContextClass();

    if (success) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.type = 'sine';
      osc.frequency.setValueAtTime(880, ctx.currentTime); // A5
      osc.frequency.exponentialRampToValueAtTime(1760, ctx.currentTime + 0.08); // A6
      gain.gain.setValueAtTime(0.25, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.01, ctx.currentTime + 0.12);
      osc.start(ctx.currentTime);
      osc.stop(ctx.currentTime + 0.12);
    } else {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(280, ctx.currentTime);
      gain.gain.setValueAtTime(0.25, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.01, ctx.currentTime + 0.2);
      osc.start(ctx.currentTime);
      osc.stop(ctx.currentTime + 0.2);
    }
  } catch (_) {}
}

export function QRScannerModal({
  isOpen,
  onOpenChange,
  onClientSelectedForSale,
  onApplyToSale,
  fromCashbox = false,
}: QRScannerModalProps) {
  const { toast } = useToast();
  const { user } = useAuth();
  const canViewPhone = React.useMemo(() => {
    if (user?.role === 'Administrador general' || user?.role === 'Administrador local') return true;
    return Boolean(user?.permissions?.includes('ver_numero_telefono'));
  }, [user]);

  const [activeTab, setActiveTab] = useState<'camera' | 'manual'>('camera');
  const [manualInput, setManualInput] = useState('');
  const [isProcessing, setIsProcessing] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [availableCameras, setAvailableCameras] = useState<Array<{ id: string; label: string }>>([]);
  const [selectedCameraId, setSelectedCameraId] = useState<string | null>(null);

  // Datos del escaneo
  const [scannedClient, setScannedClient] = useState<Client | null>(null);
  const [scannedPromo, setScannedPromo] = useState<any | null>(null);
  const [scannedBenefit, setScannedBenefit] = useState<any | null>(null);
  const [isRedeemingBenefit, setIsRedeemingBenefit] = useState(false);
  const [todayReservation, setTodayReservation] = useState<any | null>(null);
  const [isDetailModalOpen, setIsDetailModalOpen] = useState(false);
  const [isWalletTopupOpen, setIsWalletTopupOpen] = useState(false);
  const [isUpdatingStamp, setIsUpdatingStamp] = useState(false);
  const [isCheckingIn, setIsCheckingIn] = useState(false);
  const [targetStamps, setTargetStamps] = useState<number>(10);
  const [rewardName, setRewardName] = useState<string>('Corte de Cortesía');
  const [beneficiosList, setBeneficiosList] = useState<any[]>([]);
  const [currentHaircutPrice, setCurrentHaircutPrice] = useState<number>(140);
  const [nivelesConfig, setNivelesConfig] = useState<any>(null);

  // Estados interactivos para promoción "JUNTOS ES MEJOR" en Recepción
  const [juntosOption, setJuntosOption] = useState<'minors' | 'companions_app' | null>(null);
  const [juntosMinorsCount, setJuntosMinorsCount] = useState<number>(1);
  const [juntosCompanions, setJuntosCompanions] = useState<
    Array<{
      id: string;
      nombre: string;
      telefono?: string;
      folio?: string;
      todaySales?: ClientTodayJuntosStatus | null;
      todayReservation?: any | null;
      clientObj?: Client;
    }>
  >([]);
  const [titularTodaySales, setTitularTodaySales] = useState<ClientTodayJuntosStatus | null>(null);
  const [juntosCompletedSummary, setJuntosCompletedSummary] = useState<{
    coinsPerPerson: number;
    totalCoins: number;
    mode: 'minors' | 'companions';
    members: Array<{ nombre: string; coins: number }>;
  } | null>(null);
  const [isScanningCompanion, setIsScanningCompanion] = useState<boolean>(false);
  const [moreCompanionsChoice, setMoreCompanionsChoice] = useState<'unknown' | 'yes' | 'no'>('unknown');
  const [codeEntryMode, setCodeEntryMode] = useState<'beneficio' | 'referido' | 'libre'>('beneficio');
  const [benefitPrefix, setBenefitPrefix] = useState<'VA-JUNTOS' | 'VA-CUMPLE' | 'VA-CORTE' | 'VA-REF' | 'VA-BNF' | 'VA-PASE'>('VA-JUNTOS');
  const [benefitPhonePart, setBenefitPhonePart] = useState<string>('');
  const [benefitSuffixPart, setBenefitSuffixPart] = useState<string>('');
  const [refNamePart, setRefNamePart] = useState<string>('');
  const [refSuffixPart, setRefSuffixPart] = useState<string>('');
  const benefitSuffixInputRef = useRef<HTMLInputElement>(null);
  const refSuffixInputRef = useRef<HTMLInputElement>(null);
  const [waitingJuntosClients, setWaitingJuntosClients] = useState<
    Array<{
      docId: string;
      clienteId: string;
      clienteNombre: string;
      numeroCliente?: string | number;
      telefono?: string;
      fotoUrl?: string;
      originalFolio?: string;
      pagado?: boolean;
      montoPagadoHoy?: number;
      fechaStr?: string;
      companions?: Array<{ id: string; nombre: string; telefono?: string; folio?: string }>;
    }>
  >([]);
  const [isAssociatingWaiting, setIsAssociatingWaiting] = useState<string | null>(null);
  const [juntosConfig, setJuntosConfig] = useState<JuntosEsMejorConfig>(DEFAULT_JUNTOS_CONFIG);
  const [decimaConfig, setDecimaConfig] = useState<DecimaCorteConfig>(DEFAULT_DECIMA_CONFIG);
  const [referralConfig, setReferralConfig] = useState<ReferralProgramConfig>(DEFAULT_REFERRAL_CONFIG);
  const [cumpleanosConfig, setCumpleanosConfig] = useState<CumpleanosBenefitConfig>(DEFAULT_CUMPLEANOS_CONFIG);
  const [selectedBirthdayOptionId, setSelectedBirthdayOptionId] = useState<string>('');

  useEffect(() => {
    if (!db) return;
    async function loadPaseAlfaConfig() {
      try {
        const [snap, snapApp, snapServices] = await Promise.all([
          getDoc(doc(db, 'configuracion', 'pase_alfa')),
          getDoc(doc(db, 'configuracion', 'app_movil')),
          getDocs(collection(db, 'servicios')),
        ]);
        if (!snapServices.empty) {
          const sList = snapServices.docs.map(d => ({ id: d.id, ...d.data() }));
          setCurrentHaircutPrice(getCurrentHaircutPrice(sList));
        }
        let bList: any[] = [];
        if (snap.exists()) {
          const d = snap.data();
          if (Number(d.sellosRequeridos) > 0) setTargetStamps(Number(d.sellosRequeridos));
          if (d.recompensa) setRewardName(d.recompensa);
          if (Array.isArray(d.beneficios_detallados) && d.beneficios_detallados.length > 0) {
            bList = d.beneficios_detallados;
          }
          if (d.niveles_config) setNivelesConfig(d.niveles_config);
          if (d.juntos_config) setJuntosConfig({ ...DEFAULT_JUNTOS_CONFIG, ...d.juntos_config });
          if (d.decima_config) setDecimaConfig({ ...DEFAULT_DECIMA_CONFIG, ...d.decima_config });
          if (d.referral_config) setReferralConfig({ ...DEFAULT_REFERRAL_CONFIG, ...d.referral_config });
          if (d.cumpleanos_config) setCumpleanosConfig({ ...DEFAULT_CUMPLEANOS_CONFIG, ...d.cumpleanos_config });
        }
        if (snapApp.exists()) {
          const rawApp = snapApp.data();
          const d = rawApp.pase_alfa || rawApp;
          if (Number(d.sellosRequeridos) > 0 && !snap.exists()) setTargetStamps(Number(d.sellosRequeridos));
          if (d.recompensa && !snap.exists()) setRewardName(d.recompensa);
          if (bList.length === 0 && Array.isArray(d.beneficios_detallados)) {
            bList = d.beneficios_detallados;
          }
          const niv = rawApp.niveles_config || d.niveles_config || rawApp['pase_alfa.niveles_config'];
          if (niv) setNivelesConfig((prev: any) => prev || niv);
          const jun = rawApp.juntos_config || d.juntos_config || rawApp['pase_alfa.juntos_config'];
          if (jun && !snap.data()?.juntos_config) setJuntosConfig({ ...DEFAULT_JUNTOS_CONFIG, ...jun });
          const dec = rawApp.decima_config || d.decima_config || rawApp['pase_alfa.decima_config'];
          if (dec && !snap.data()?.decima_config) setDecimaConfig({ ...DEFAULT_DECIMA_CONFIG, ...dec });
          const refCfg = rawApp.referral_config || d.referral_config || rawApp['pase_alfa.referral_config'];
          if (refCfg && !snap.data()?.referral_config) setReferralConfig({ ...DEFAULT_REFERRAL_CONFIG, ...refCfg });
          const cumpCfg = rawApp.cumpleanos_config || d.cumpleanos_config || rawApp['pase_alfa.cumpleanos_config'];
          if (cumpCfg && !snap.data()?.cumpleanos_config) setCumpleanosConfig({ ...DEFAULT_CUMPLEANOS_CONFIG, ...cumpCfg });
        }
        setBeneficiosList(bList);
      } catch (_) {}
    }
    loadPaseAlfaConfig();

    const unsubPase = onSnapshot(
      doc(db, 'configuracion', 'pase_alfa'),
      (snap) => {
        if (snap.exists()) {
          const d = snap.data();
          if (d.niveles_config) setNivelesConfig(d.niveles_config);
          if (d.juntos_config) setJuntosConfig({ ...DEFAULT_JUNTOS_CONFIG, ...d.juntos_config });
          if (d.decima_config) setDecimaConfig({ ...DEFAULT_DECIMA_CONFIG, ...d.decima_config });
          if (d.referral_config) setReferralConfig({ ...DEFAULT_REFERRAL_CONFIG, ...d.referral_config });
          if (d.cumpleanos_config) setCumpleanosConfig({ ...DEFAULT_CUMPLEANOS_CONFIG, ...d.cumpleanos_config });
          if (Number(d.sellosRequeridos) > 0) setTargetStamps(Number(d.sellosRequeridos));
          if (d.recompensa) setRewardName(d.recompensa);
          if (Array.isArray(d.beneficios_detallados) && d.beneficios_detallados.length > 0) {
            setBeneficiosList(d.beneficios_detallados);
          }
        }
      },
      () => {}
    );

    return () => unsubPase();
  }, []);

  const scannedClientTier = React.useMemo(
    () => evaluateClientAlfaTier(scannedClient, nivelesConfig),
    [scannedClient, nivelesConfig]
  );

  const scannerRef = useRef<any>(null);
  const scannerContainerId = 'vatos-qr-reader-element';
  const fileInputRef = useRef<HTMLInputElement>(null);
  const isProcessingRef = useRef<boolean>(false);
  const lastScanLockRef = useRef<{ text: string; ts: number }>({ text: '', ts: 0 });
  const handleScanTextRef = useRef<(decodedText: string) => void>(() => {});
  const juntosConfigRef = useRef<JuntosEsMejorConfig>(DEFAULT_JUNTOS_CONFIG);

  useEffect(() => {
    juntosConfigRef.current = juntosConfig;
  }, [juntosConfig]);

  // Suscripción en tiempo real a clientes de "Juntos es Mejor" en espera de su acompañante hoy
  useEffect(() => {
    if (!isOpen || !db) {
      setWaitingJuntosClients([]);
      return;
    }
    const todayStr = format(new Date(), 'yyyy-MM-dd');
    const qWait = query(
      collection(db, 'canjes_beneficios'),
      where('estado', '==', 'esperando_acompanante')
    );
    const unsub = onSnapshot(
      qWait,
      (snap) => {
        const list = snap.docs
          .map((d) => ({ docId: d.id, ...(d.data() as any) }))
          .filter((item) => !item.fechaStr || item.fechaStr === todayStr)
          .sort((a, b) => {
            const ta = a.creadoEn?.seconds || a.creadoEn?._seconds || 0;
            const tb = b.creadoEn?.seconds || b.creadoEn?._seconds || 0;
            return ta - tb;
          });
        setWaitingJuntosClients(list);
      },
      () => {}
    );
    return () => unsub();
  }, [isOpen]);

  const getJuntosUnitMinPrice = useCallback(
    (cfg: JuntosEsMejorConfig = juntosConfigRef.current) =>
      cfg.consumo_minimo_tipo === 'monto_fijo'
        ? Number(cfg.consumo_minimo_monto) || currentHaircutPrice || 140
        : currentHaircutPrice || 140,
    [currentHaircutPrice]
  );

  const buildPreloadedItemsFromRes = useCallback((resObj: any) => {
    if (!resObj) return [];
    if (Array.isArray(resObj.items) && resObj.items.length > 0) return resObj.items;
    if (Array.isArray(resObj.servicios) && resObj.servicios.length > 0) {
      return resObj.servicios.map((s: any) => ({
        id: s.id,
        nombre: s.nombre,
        precio: s.precio,
        cantidad: s.cantidad || 1,
        tipo: 'servicio',
        barbero_id: resObj.barbero_id || resObj.barberoId || '',
      }));
    }
    return [];
  }, []);

  const fetchClientTodayJuntosSales = useCallback(
    async (clientId: string, unitMinPrice: number): Promise<ClientTodayJuntosStatus> => {
      const todayStr = format(new Date(), 'yyyy-MM-dd');
      const emptyStatus: ClientTodayJuntosStatus = {
        hasPaidToday: false,
        meetsIndividualMin: false,
        totalQualifyingMoney: 0,
        totalQualifyingServices: 0,
        qualifyingSales: [],
      };
      if (!db || !clientId) return emptyStatus;
      try {
        const snap = await getDocs(query(collection(db, 'ventas'), where('cliente_id', '==', clientId)));
        const docs = snap.docs.map(d => ({ id: d.id, ...d.data() }));
        return evaluateClientSalesForJuntosToday(docs, todayStr, unitMinPrice);
      } catch (err) {
        console.warn('Error consultando ventas de hoy para Juntos es Mejor:', err);
        return emptyStatus;
      }
    },
    []
  );

  const findClientAndTodayReservations = useCallback(
    async (opts: { clientId?: string; phone?: string; clientNumber?: string }) => {
      if (!db) return { client: null as Client | null, unpaidRes: null as any, anyRes: null as any };
      let found: Client | null = null;
      if (opts.clientId) {
        const snap = await getDoc(doc(db, 'clientes', opts.clientId));
        if (snap.exists()) found = { id: snap.id, ...snap.data() } as Client;
      }
      if (!found && opts.phone) {
        const cleanPhone = opts.phone.replace(/\D/g, '').slice(-10);
        if (cleanPhone) {
          const snapPhone = await getDocs(query(collection(db, 'clientes'), where('telefono', '==', cleanPhone)));
          if (!snapPhone.empty) found = { id: snapPhone.docs[0].id, ...snapPhone.docs[0].data() } as Client;
        }
      }
      if (!found && opts.clientNumber) {
        const snapNumStr = await getDocs(query(collection(db, 'clientes'), where('numero_cliente', '==', opts.clientNumber)));
        if (!snapNumStr.empty) {
          found = { id: snapNumStr.docs[0].id, ...snapNumStr.docs[0].data() } as Client;
        } else {
          const snapNumInt = await getDocs(query(collection(db, 'clientes'), where('numero_cliente', '==', Number(opts.clientNumber))));
          if (!snapNumInt.empty) found = { id: snapNumInt.docs[0].id, ...snapNumInt.docs[0].data() } as Client;
        }
      }

      let unpaidRes: any = null;
      let anyRes: any = null;
      if (found) {
        try {
          const todayStr = format(new Date(), 'yyyy-MM-dd');
          const snapRes = await getDocs(query(collection(db, 'reservas'), where('fecha', '==', todayStr)));
          const excludedStatuses = ['cancelado', 'cancelada', 'no asiste', 'no_asiste'];
          const cleanClientPhone = (found.telefono || '').replace(/\D/g, '').slice(-10);
          const clientMatches = snapRes.docs
            .map(d => ({ id: d.id, ...d.data() }))
            .filter((r: any) => {
              const st = String(r.estado || '').toLowerCase().trim();
              if (excludedStatuses.includes(st)) return false;
              const resPhone = String(r.telefono || r.cliente_telefono || '').replace(/\D/g, '').slice(-10);
              return r.cliente_id === found?.id || (cleanClientPhone && resPhone === cleanClientPhone);
            });
          anyRes = clientMatches[0] || null;
          const unpaidCandidates = clientMatches.filter((r: any) => {
            const st = String(r.estado || '').toLowerCase().trim();
            return st !== 'completado' && st !== 'finalizado' && r.pago_estado !== 'Pagado';
          });
          unpaidRes =
            unpaidCandidates.find((r: any) => {
              const srvTxt = [
                r.servicio || '',
                ...(Array.isArray(r.items) ? r.items.map((i: any) => i.nombre || i.servicio || '') : []),
              ]
                .join(' ')
                .toLowerCase();
              return srvTxt.includes('corte') && !srvTxt.includes('paquete') && !srvTxt.includes('ritual');
            }) ||
            unpaidCandidates[0] ||
            null;
        } catch (e) {
          console.warn('Error buscando cita de hoy:', e);
        }
      }
      return { client: found, unpaidRes, anyRes };
    },
    []
  );

  const checkClientJuntosPeriodUsed = useCallback(
    async (
      clientId: string,
      lastJuntosDate: string | undefined,
      cfg: JuntosEsMejorConfig = juntosConfigRef.current
    ): Promise<{ used: boolean; usedDate?: string; freqLabel: string }> => {
      const todayStr = format(new Date(), 'yyyy-MM-dd');
      const freqLabel = cfg.limite_frecuencia === 'diario' ? 'hoy' : cfg.limite_frecuencia === 'mensual' ? 'este mes' : 'esta semana';
      if (isSameJuntosPeriod(lastJuntosDate, todayStr, cfg.limite_frecuencia)) {
        return { used: true, usedDate: lastJuntosDate, freqLabel };
      }
      if (!db || !clientId) return { used: false, freqLabel };
      try {
        const snapCanjes = await getDocs(query(collection(db, 'canjes_beneficios'), where('clienteId', '==', clientId)));
        let foundDate = '';
        const foundUsed = snapCanjes.docs.some(dSnap => {
          const d = dSnap.data();
          if (d.estado !== 'canjeado') return false;
          const isJuntosDoc =
            d.benefitId === 'juntos_es_mejor' ||
            d.isJuntosBenefit === true ||
            (d.folio || '').startsWith('VA-JUNTOS');
          if (!isJuntosDoc) return false;
          let dStr = d.fecha_canje_dia || d.fechaStr || '';
          if (!dStr) {
            const dt = d.fechaCanje?.toDate
              ? d.fechaCanje.toDate()
              : d.canjeadoEn?.toDate
              ? d.canjeadoEn.toDate()
              : d.fecha_aplicacion?.toDate
              ? d.fecha_aplicacion.toDate()
              : null;
            dStr = dt ? format(dt, 'yyyy-MM-dd') : '';
          }
          if (dStr && isSameJuntosPeriod(dStr, todayStr, cfg.limite_frecuencia)) {
            foundDate = dStr;
            return true;
          }
          return false;
        });
        return { used: foundUsed, usedDate: foundDate || undefined, freqLabel };
      } catch {
        return { used: false, freqLabel };
      }
    },
    []
  );

  // Iniciar / detener cámara
  const stopCamera = useCallback(async () => {
    if (scannerRef.current) {
      try {
        if (scannerRef.current.isScanning) {
          await scannerRef.current.stop();
        }
        await scannerRef.current.clear();
      } catch (err) {
        console.warn('Error al detener scanner QR:', err);
      }
      scannerRef.current = null;
    }
  }, []);

  const handleScanText = useCallback(
    async (decodedText: string) => {
      if (isProcessingRef.current) return;
      isProcessingRef.current = true;
      setIsProcessing(true);

      // Pausar de inmediato el lector para evitar lecturas múltiples en frames consecutivos (tablet)
      try {
        if (scannerRef.current?.isScanning) {
          scannerRef.current.pause(true);
        }
      } catch (_) {}

      try {
        let clientIdToSearch = '';
        let phoneToSearch = '';
        let clientNumberToSearch = '';
        let promoCodeToSearch = '';
        let isOfficialAppQr = false;
        let detectedBenefit: any = null;
        const activeJuntosCfg = juntosConfigRef.current;

        // Intentar parsear como JSON
        try {
          const parsed = JSON.parse(decodedText);
          if (parsed && typeof parsed === 'object') {
            if (parsed.type === 'VATOS_ALFA_BENEFIT_REDEMPTION' || parsed.benefitId) {
              isOfficialAppQr = true;
              const isSaldoWalletQR =
                parsed.benefitId === 'saldo_pase_alfa' ||
                String(parsed.benefitTitle || parsed.titulo || '')
                  .toLowerCase()
                  .includes('saldo pase alfa');
              if (isSaldoWalletQR) {
                clientIdToSearch = parsed.clientId || '';
                phoneToSearch = parsed.phone || parsed.clientPhone || '';
              } else {
              const rawFolio = parsed.folio || `VA-BNF-${Date.now().toString().slice(-6)}`;
              const isRefQR =
                parsed.benefitId === 'invita_amigo' ||
                rawFolio.startsWith('VA-REF') ||
                (parsed.benefitTitle || '').toLowerCase().includes('amigo') ||
                (parsed.benefitTitle || '').toLowerCase().includes('invita');

              const isJuntosQR =
                parsed.benefitId === 'juntos_es_mejor' ||
                rawFolio.startsWith('VA-JUNTOS') ||
                (parsed.benefitTitle || '').toLowerCase().includes('juntos');

              const schedJuntos = isJuntosQR ? validateJuntosSchedule(new Date(), undefined, activeJuntosCfg) : { isValid: true, reason: undefined };

              detectedBenefit = {
                folio: rawFolio,
                benefitId: isRefQR ? 'invita_amigo' : isJuntosQR ? 'juntos_es_mejor' : (parsed.benefitId || 'beneficio_alfa'),
                rawBenefitId: parsed.benefitId || (isJuntosQR ? 'juntos_es_mejor' : 'beneficio_alfa'),
                benefitTitle: isJuntosQR ? 'JUNTOS ES MEJOR' : (parsed.benefitTitle || parsed.titulo || 'Beneficio Pase Alfa'),
                clientId: parsed.clientId || '',
                phone: parsed.phone || parsed.clientPhone || '',
                clientName: parsed.clientName || '',
                discount: isRefQR ? REFERRAL_DISCOUNT_PERCENT : isJuntosQR ? 0 : (parsed.discount || 100),
                isReferralBenefit: isRefQR,
                isJuntosBenefit: isJuntosQR,
                referralCode: parsed.referralCode || '',
                rewardCoins: isRefQR
                  ? REFERRAL_HOST_REWARD_COINS
                  : isJuntosQR
                  ? (Number(activeJuntosCfg.coins_por_persona) || JUNTOS_REWARD_COINS_PER_PERSON)
                  : undefined,
                minPurchase: isRefQR ? calculateReferralMinNetPurchase(currentHaircutPrice) : undefined,
                terminos: parsed.terminos || parsed.terms || '',
                descripcion: parsed.descripcion || parsed.description || '',
                fechaLimite: parsed.fechaLimite || parsed.expiresAt || null,
                signature: parsed.sig || parsed.signature || '',
                year: parsed.year || new Date().getFullYear(),
                isScheduleValid: schedJuntos.isValid,
                scheduleWarning: !schedJuntos.isValid ? schedJuntos.reason : undefined,
                minorsCount: 0,
              };
              clientIdToSearch = parsed.clientId || '';
              phoneToSearch = parsed.phone || parsed.clientPhone || '';
              }
            } else if (parsed.type === 'VATOS_ALFA_CLIENT_PASS') {
              isOfficialAppQr = true;
              clientIdToSearch = parsed.clientId || '';
              phoneToSearch = parsed.phone || '';
            } else if (parsed.type === 'VATOS_ALFA_PROMO') {
              promoCodeToSearch = parsed.code || '';
            } else if (parsed.clientId) {
              clientIdToSearch = parsed.clientId;
            } else if (parsed.telefono || parsed.phone) {
              phoneToSearch = parsed.telefono || parsed.phone;
            }
          }
        } catch {
          // No es JSON, puede ser formato compacto (VA:P: / VA:T: / VA:B: / VA:F:) o texto plano / folio manual
          const clean = decodedText.trim();
          const cleanUpper = clean.toUpperCase();
          if (cleanUpper.startsWith('VA:P:')) {
            isOfficialAppQr = true;
            clientIdToSearch = clean.slice(5).trim();
          } else if (cleanUpper.startsWith('VA:T:')) {
            phoneToSearch = clean.slice(5).trim();
          } else if (cleanUpper.startsWith('VA:F:')) {
            // QR ultra-simplificado por folio registrado en Firestore (`VA:F:VA-JUNTOS-XXXX-XXXX`)
            const fCode = cleanUpper.slice(5).trim();
            const isRefFolio = fCode.startsWith('VA-REF-');
            const isJuntosFolio = fCode.startsWith('VA-JUNTOS-');
            const schedJuntos = isJuntosFolio ? validateJuntosSchedule(new Date(), undefined, activeJuntosCfg) : { isValid: true, reason: undefined };

            detectedBenefit = {
              folio: fCode,
              benefitTitle: fCode.includes('CUMPLE') ? 'Regalo de Cumpleaños' : fCode.includes('CORTE') ? '10.° Corte Gratis' : isRefFolio ? 'Invita a un Amigo' : isJuntosFolio ? 'JUNTOS ES MEJOR' : 'Beneficio Pase Alfa',
              benefitId: fCode.includes('CUMPLE') ? 'regalo_cumpleanos' : fCode.includes('CORTE') ? 'decimo_corte' : isRefFolio ? 'invita_amigo' : isJuntosFolio ? 'juntos_es_mejor' : 'beneficio_alfa',
              isReferralBenefit: isRefFolio,
              isJuntosBenefit: isJuntosFolio,
              discount: isRefFolio ? REFERRAL_DISCOUNT_PERCENT : isJuntosFolio ? 0 : 100,
              rewardCoins: isRefFolio
                ? REFERRAL_HOST_REWARD_COINS
                : isJuntosFolio
                ? (Number(activeJuntosCfg.coins_por_persona) || JUNTOS_REWARD_COINS_PER_PERSON)
                : undefined,
              minPurchase: isRefFolio ? calculateReferralMinNetPurchase(currentHaircutPrice) : undefined,
              isScheduleValid: schedJuntos.isValid,
              scheduleWarning: !schedJuntos.isValid ? schedJuntos.reason : undefined,
              minorsCount: 0,
            };
          } else if (clean.startsWith('VA:B:')) {
            isOfficialAppQr = true;
            const parts = clean.split(':');
            const bId = parts[2] || 'beneficio_alfa';
            const cId = parts[3] || '';
            if (bId === 'saldo_pase_alfa') {
              clientIdToSearch = cId;
            } else {
            const bFolio = parts[4] || '';
            const bSig = parts[5] || '';
            const bRefCode = parts[6] || '';
            const isRefB = bId === 'invita_amigo';
            const isJuntosB = bId === 'juntos_es_mejor';
            const schedJuntos = isJuntosB ? validateJuntosSchedule(new Date(), undefined, activeJuntosCfg) : { isValid: true, reason: undefined };

            clientIdToSearch = cId;
            detectedBenefit = {
              folio: bFolio,
              clientId: cId,
              rawBenefitId: bId,
              benefitTitle:
                bId === 'decimo_corte'
                  ? '10.° Corte Gratis'
                  : bId === 'regalo_cumpleanos'
                  ? 'Regalo de Cumpleaños'
                  : isRefB
                  ? 'Invita a un Amigo'
                  : isJuntosB
                  ? 'JUNTOS ES MEJOR'
                  : 'Beneficio Pase Alfa',
              benefitId: bId,
              isReferralBenefit: isRefB,
              isJuntosBenefit: isJuntosB,
              referralCode: bRefCode,
              discount: isRefB ? REFERRAL_DISCOUNT_PERCENT : isJuntosB ? 0 : 100,
              rewardCoins: isRefB
                ? REFERRAL_HOST_REWARD_COINS
                : isJuntosB
                ? (Number(activeJuntosCfg.coins_por_persona) || JUNTOS_REWARD_COINS_PER_PERSON)
                : undefined,
              minPurchase: isRefB ? calculateReferralMinNetPurchase(currentHaircutPrice) : undefined,
              signature: bSig,
              year: new Date().getFullYear(),
              isScheduleValid: schedJuntos.isValid,
              scheduleWarning: !schedJuntos.isValid ? schedJuntos.reason : undefined,
              minorsCount: 0,
            };
            }
          } else if (
            cleanUpper.startsWith('VA-BNF-') ||
            cleanUpper.startsWith('VA-CUMPLE-') ||
            cleanUpper.startsWith('VA-REF-') ||
            cleanUpper.startsWith('VA-CORTE-') ||
            cleanUpper.startsWith('VA-JUNTOS-') ||
            cleanUpper.startsWith('VA-PASE-')
          ) {
            const isRefFolio = cleanUpper.startsWith('VA-REF-');
            const isJuntosFolio = cleanUpper.startsWith('VA-JUNTOS-');
            const isPaseFolio = cleanUpper.startsWith('VA-PASE-');
            const schedJuntos = isJuntosFolio ? validateJuntosSchedule(new Date(), undefined, activeJuntosCfg) : { isValid: true, reason: undefined };

            detectedBenefit = {
              folio: cleanUpper,
              benefitTitle: isPaseFolio ? 'Pase Alfa • Identificación' : cleanUpper.includes('CUMPLE') ? 'Regalo de Cumpleaños' : cleanUpper.includes('CORTE') ? '10.° Corte Gratis' : isRefFolio ? 'Invita a un Amigo' : isJuntosFolio ? 'JUNTOS ES MEJOR' : 'Beneficio Pase Alfa',
              benefitId: isPaseFolio ? 'pase_alfa' : cleanUpper.includes('CUMPLE') ? 'regalo_cumpleanos' : cleanUpper.includes('CORTE') ? 'decimo_corte' : isRefFolio ? 'invita_amigo' : isJuntosFolio ? 'juntos_es_mejor' : 'beneficio_alfa',
              isReferralBenefit: isRefFolio,
              isJuntosBenefit: isJuntosFolio,
              discount: isRefFolio ? REFERRAL_DISCOUNT_PERCENT : isJuntosFolio ? 0 : 100,
              rewardCoins: isRefFolio
                ? REFERRAL_HOST_REWARD_COINS
                : isJuntosFolio
                ? (Number(activeJuntosCfg.coins_por_persona) || JUNTOS_REWARD_COINS_PER_PERSON)
                : undefined,
              minPurchase: isRefFolio ? calculateReferralMinNetPurchase(currentHaircutPrice) : undefined,
              isScheduleValid: schedJuntos.isValid,
              scheduleWarning: !schedJuntos.isValid ? schedJuntos.reason : undefined,
              minorsCount: 0,
              ...(isRefFolio ? {
                isBlocked: true,
                blockReason: '⛔ FOLIO INCOMPLETO: Para aplicar el beneficio "Invita a un Amigo", ingresa el código oficial ALFA-NOMBRE-XXXX para identificar al anfitrión.',
              } : {}),
            };
          } else if (clean.length === 10 && /^\d+$/.test(clean)) {
            phoneToSearch = clean;
          } else if (/^\d{1,5}$/.test(clean)) {
            clientNumberToSearch = clean;
          } else if (clean.length >= 15 && clean.length <= 30 && !clean.includes(' ')) {
            clientIdToSearch = clean;
          } else if (clean.toUpperCase().startsWith('ALFA-')) {
            // Validación Zero-Trust de Doble Factor para Código de Referido (ALFA-NOMBRE-XXXX)
            let hostClient: Client | null = null;
            let referralError: string | undefined;
            let suffixPart = clean.toUpperCase().split('-')[2] || 'ALFA';

            if (db) {
              try {
                const qSnap = await getDocs(collection(db, 'clientes'));
                const allClients = qSnap.docs.map(d => ({ id: d.id, ...d.data() } as Client));
                const matchResult = findMatchingReferrerClient(allClients, clean);
                hostClient = matchResult.hostClient;
                referralError = matchResult.error;
                if (matchResult.parsed.suffix) {
                  suffixPart = matchResult.parsed.suffix;
                }
              } catch (err) {
                console.warn('Error buscando anfitrión por código ALFA:', err);
                referralError = 'Error al verificar el código en la base de datos.';
              }
            }

            const hostFullName = hostClient
              ? `${hostClient.nombre} ${hostClient.apellido || ''}`.trim()
              : '';
            const refDiscountPct = Number(referralConfig.descuento_amigo_pct ?? REFERRAL_DISCOUNT_PERCENT);
            const refHostCoins = Number(referralConfig.recompensa_anfitrion_coins ?? REFERRAL_HOST_REWARD_COINS);
            const refBaseMin =
              referralConfig.consumo_minimo_tipo === 'monto_fijo' && Number(referralConfig.consumo_minimo_monto || 0) > 0
                ? Number(referralConfig.consumo_minimo_monto)
                : currentHaircutPrice;
            const dynamicMinNet = Math.round(refBaseMin * (1 - refDiscountPct / 100) * 100) / 100;
            const isRefPaused = referralConfig.activo === false;

            detectedBenefit = {
              folio: `VA-REF-${suffixPart}-${Date.now().toString().slice(-4)}`,
              benefitTitle: 'Invita a un Amigo',
              benefitId: 'invita_amigo',
              isReferralBenefit: true,
              referralCode: clean.toUpperCase(),
              referrerId: hostClient?.id || '',
              referrerName: hostFullName || 'No identificado',
              referrerPhone: hostClient?.telefono || '',
              discount: refDiscountPct,
              rewardCoins: refHostCoins,
              minPurchase: dynamicMinNet,
              isBlocked: !hostClient || isRefPaused,
              blockReason: isRefPaused
                ? '⛔ BENEFICIO PAUSADO: El programa "Invita a un Amigo" se encuentra desactivado temporalmente desde el panel administrativo.'
                : !hostClient
                ? (referralError || '⛔ CÓDIGO INVÁLIDO: No existe ningún cliente titular con este código de invitación.')
                : undefined,
              descripcion: hostClient
                ? `Invitación oficial de ${hostFullName}. El amigo invitado (cliente nuevo) recibe ${refDiscountPct}% de descuento en su primer servicio y ${hostFullName} gana ${refHostCoins} Alfa Coins al completarse una compra de al menos $${formatMoney(refBaseMin)} MXN regular ($${formatMoney(dynamicMinNet)} MXN neto).`
                : `Código no válido (${clean.toUpperCase()}).`,
            };
          } else {
            // Posible código de cupón
            promoCodeToSearch = clean;
          }
        }

        // Cruzar y enriquecer beneficio con los términos y configuración guardada en el sistema
        if (detectedBenefit) {
          const matchedConfig = beneficiosList.find(b =>
            (b.id && detectedBenefit.benefitId && String(b.id).toLowerCase() === String(detectedBenefit.benefitId).toLowerCase()) ||
            (b.titulo && detectedBenefit.benefitTitle && String(b.titulo).toLowerCase().trim() === String(detectedBenefit.benefitTitle).toLowerCase().trim())
          );

          if (matchedConfig) {
            if (!detectedBenefit.benefitTitle || detectedBenefit.benefitTitle === 'Beneficio Pase Alfa') {
              detectedBenefit.benefitTitle = matchedConfig.titulo;
            }
            if (!detectedBenefit.descripcion) detectedBenefit.descripcion = matchedConfig.descripcion || '';
            if (!detectedBenefit.terminos) detectedBenefit.terminos = matchedConfig.terminos || '';
            if (!detectedBenefit.fechaLimite) detectedBenefit.fechaLimite = matchedConfig.fechaLimite || null;
          }

          // Verificar si el beneficio cuenta con fecha límite y ya expiró
          if (detectedBenefit.fechaLimite) {
            try {
              const expDate = new Date(detectedBenefit.fechaLimite + 'T23:59:59');
              if (!isNaN(expDate.getTime()) && expDate < new Date()) {
                detectedBenefit.isExpired = true;
              }
            } catch (_) {}
          }
        }

        if (!db) {
          throw new Error('Base de datos no disponible');
        }

        // Verificar / hidratar folio de beneficio desde `canjes_beneficios`
        // Soporta tanto el QR simplificado (`VA:F:<folio>`) como la captura manual del código (`VA-JUNTOS-...`, `VA-CUMPLE-...`, `VA-CORTE-...`, etc.)
        if (detectedBenefit?.folio) {
          try {
            const normalizedFolio = String(detectedBenefit.folio).trim().toUpperCase();
            detectedBenefit.folio = normalizedFolio;
            const canjeSnap = await getDoc(doc(db, 'canjes_beneficios', normalizedFolio));
            if (canjeSnap.exists()) {
              const cData = canjeSnap.data();
              if (cData.estado === 'canjeado') {
                playBeep(false);
                let fechaStr = 'una fecha previa';
                try {
                  const dObj = cData.fechaCanje?.toDate ? cData.fechaCanje.toDate() : (cData.canjeadoEn?.toDate ? cData.canjeadoEn.toDate() : null);
                  if (dObj) fechaStr = format(dObj, 'PPP p');
                } catch (_) {}
                toast({
                  variant: 'destructive',
                  title: '⚠️ Beneficio Ya Canjeado',
                  description: `El folio "${normalizedFolio}" ya fue utilizado el ${fechaStr} en ${cData.sucursal || 'Sombrerete'}.`,
                });
                return;
              }
              if (cData.estado === 'cancelado_por_cita_cancelada') {
                playBeep(false);
                toast({
                  variant: 'destructive',
                  title: '⛔ Folio Invalidado',
                  description: `El folio "${normalizedFolio}" quedó invalidado porque su cita asociada fue cancelada. Solicita al cliente abrir nuevamente su QR si agendó otra cita hoy.`,
                });
                return;
              }
              if (cData.expiraEn) {
                const expDt = cData.expiraEn?.toDate ? cData.expiraEn.toDate() : new Date(cData.expiraEn);
                if (!isNaN(expDt.getTime()) && expDt < new Date()) {
                  playBeep(false);
                  toast({
                    variant: 'destructive',
                    title: '⛔ Código Temporal Expirado',
                    description: `El código "${normalizedFolio}" expiró. Pide al cliente volver a abrir su código QR en la App.`,
                  });
                  return;
                }
              }
              if (cData.clienteId && cData.signature) {
                isOfficialAppQr = true;
                clientIdToSearch = clientIdToSearch || String(cData.clienteId);
                if (normalizedFolio.startsWith('VA-PASE-') || cData.benefitId === 'pase_alfa' || cData.benefitId === 'saldo_pase_alfa') {
                  detectedBenefit = null;
                } else {
                  detectedBenefit.clientId = detectedBenefit.clientId || String(cData.clienteId);
                  detectedBenefit.signature = detectedBenefit.signature || String(cData.signature);
                  detectedBenefit.year = Number(cData.year || detectedBenefit.year || new Date().getFullYear());
                  if (cData.benefitId) {
                    detectedBenefit.benefitId = String(cData.benefitId);
                    detectedBenefit.rawBenefitId = String(cData.benefitId);
                  }
                  if (cData.benefitTitle) {
                    detectedBenefit.benefitTitle = String(cData.benefitTitle);
                  }
                  if (cData.referralCode) {
                    detectedBenefit.referralCode = String(cData.referralCode);
                  }
                  if (detectedBenefit.isReferralBenefit && detectedBenefit.isBlocked && (cData.referralCode || cData.clienteId)) {
                    detectedBenefit.isBlocked = false;
                    detectedBenefit.blockReason = undefined;
                  }
                }
              }
            } else if (normalizedFolio.startsWith('VA-PASE-')) {
              detectedBenefit = null;
            }
          } catch (e) {
            console.warn('Error verificando/hidratando canjes_beneficios:', e);
          }
        }

        // MODO ESCANEO DE ACOMPAÑANTE CON APP ("JUNTOS ES MEJOR")
        if (isScanningCompanion && scannedBenefit?.isJuntosBenefit) {
          if (!isOfficialAppQr) {
            playBeep(false);
            toast({
              variant: 'destructive',
              title: '⛔ QR Oficial Requerido',
              description: 'Escanea el código QR oficial de la App Móvil del acompañante (Beneficio Juntos es Mejor o Pase Alfa).',
            });
            return;
          }

          const { client: compClient, unpaidRes: compUnpaidRes } = await findClientAndTodayReservations({
            clientId: clientIdToSearch,
            phone: phoneToSearch,
            clientNumber: clientNumberToSearch,
          });

          if (!compClient) {
            playBeep(false);
            toast({
              variant: 'destructive',
              title: '⛔ Acompañante no encontrado',
              description: 'El código escaneado no pertenece a ningún cliente registrado con la App de VATOS ALFA.',
            });
            return;
          }

          if (scannedClient && compClient.id === scannedClient.id) {
            playBeep(false);
            toast({
              variant: 'destructive',
              title: '⛔ Mismo Cliente',
              description: 'No puedes escanear al titular como su propio acompañante. Escanea el QR de su amigo o familiar.',
            });
            return;
          }

          if (juntosCompanions.some(c => c.id === compClient.id)) {
            playBeep(false);
            toast({
              variant: 'destructive',
              title: 'Acompañante ya agregado',
              description: `${compClient.nombre} ya está en la lista de acompañantes verificados.`,
            });
            return;
          }

          // Validar firma criptográfica si el acompañante mostró un QR de beneficio
          if (detectedBenefit?.signature && detectedBenefit?.clientId && detectedBenefit?.folio) {
            const sigOk = await verifyBenefitSignature(
              detectedBenefit.clientId,
              detectedBenefit.folio,
              detectedBenefit.benefitId || 'juntos_es_mejor',
              detectedBenefit.year || new Date().getFullYear(),
              detectedBenefit.signature,
              detectedBenefit.rawBenefitId
            );
            if (!sigOk) {
              playBeep(false);
              toast({
                variant: 'destructive',
                title: '⛔ QR de Acompañante Inválido',
                description: 'La firma criptográfica del QR del acompañante no es válida.',
              });
              return;
            }
          }

          // Verificar que el acompañante no haya canjeado ya en el periodo configurado "Juntos es Mejor"
          const compPeriodCheck = await checkClientJuntosPeriodUsed(
            compClient.id,
            (compClient as any).ultimo_canje_juntos_fecha,
            activeJuntosCfg
          );
          if (compPeriodCheck.used) {
            playBeep(false);
            toast({
              variant: 'destructive',
              title: '⛔ Límite de Frecuencia Alcanzado',
              description: `${compClient.nombre} ya utilizó la promoción "Juntos es Mejor" ${compPeriodCheck.freqLabel}${compPeriodCheck.usedDate ? ` (${compPeriodCheck.usedDate})` : ''}.`,
            });
            return;
          }

          const unitMin = getJuntosUnitMinPrice(activeJuntosCfg);
          const compSales = await fetchClientTodayJuntosSales(compClient.id, unitMin);
          const compFullName = `${compClient.nombre} ${compClient.apellido || ''}`.trim();
          const rewardCoinsCfg = Number(activeJuntosCfg.coins_por_persona) || JUNTOS_REWARD_COINS_PER_PERSON;
          const compDayCompact = format(new Date(), 'yyyyMMdd');

          setJuntosCompanions(prev => [
            ...prev,
            {
              id: compClient.id,
              nombre: compFullName,
              telefono: compClient.telefono || '',
              folio: detectedBenefit?.folio || `VA-JUNTOS-${compDayCompact}-${compClient.id.slice(0, 5).toUpperCase()}`,
              todaySales: compSales,
              todayReservation: compUnpaidRes,
              clientObj: compClient,
            },
          ]);
          setMoreCompanionsChoice('unknown');
          setIsScanningCompanion(false);
          await stopCamera();
          playBeep(true);
          toast({
            title: '✓ Acompañante Verificado',
            description: compSales.meetsIndividualMin
              ? `${compFullName} agregado (Ya pagó $${formatMoney(compSales.totalQualifyingMoney)} hoy ✓).`
              : `${compFullName} agregado al grupo (+${rewardCoinsCfg} Alfa Coins).`,
          });
          return;
        }

        // Reiniciar estados de Juntos es Mejor al escanear un nuevo titular
        setJuntosOption(null);
        setJuntosMinorsCount(1);
        setJuntosCompanions([]);
        setMoreCompanionsChoice('unknown');
        setTitularTodaySales(null);
        setJuntosCompletedSummary(null);
        setIsScanningCompanion(false);

        // 1. Buscar si es un Cliente y sus citas de hoy (una sola consulta consolidada)
        const {
          client: resolvedClient,
          unpaidRes: clientResForToday,
          anyRes: clientAnyResToday,
        } = await findClientAndTodayReservations({
          clientId: clientIdToSearch,
          phone: phoneToSearch,
          clientNumber: clientNumberToSearch,
        });
        let foundClient: Client | null = resolvedClient;
        setTodayReservation(clientResForToday);

        if (detectedBenefit) {
          // 0. Verificar firma criptográfica si proviene de un QR firmado de la App
          if (detectedBenefit.signature && detectedBenefit.clientId && detectedBenefit.folio) {
            const sigOk = await verifyBenefitSignature(
              detectedBenefit.clientId,
              detectedBenefit.folio,
              detectedBenefit.benefitId || 'beneficio_alfa',
              detectedBenefit.year || new Date().getFullYear(),
              detectedBenefit.signature,
              detectedBenefit.rawBenefitId
            );
            if (!sigOk) {
              detectedBenefit.isBlocked = true;
              detectedBenefit.blockReason =
                '⛔ FIRMA CRIPTOGRÁFICA INVÁLIDA: Este código QR fue alterado o generado fuera de la aplicación oficial de VATOS ALFA.';
            }
          }

          // Validación Zero-Trust para "JUNTOS ES MEJOR"
          const isJuntos =
            detectedBenefit.isJuntosBenefit ||
            detectedBenefit.benefitId === 'juntos_es_mejor' ||
            detectedBenefit.folio?.startsWith('VA-JUNTOS') ||
            (detectedBenefit.benefitTitle || '').toLowerCase().includes('juntos');

          if (isJuntos) {
            detectedBenefit.isJuntosBenefit = true;
            detectedBenefit.benefitId = 'juntos_es_mejor';
            detectedBenefit.benefitTitle = 'JUNTOS ES MEJOR';

            // 1. Exigir QR oficial firmado desde la App (prohibir folios manuales sin firma)
            if (!detectedBenefit.signature || !detectedBenefit.clientId) {
              detectedBenefit.isBlocked = true;
              detectedBenefit.blockReason =
                '⛔ QR OFICIAL REQUERIDO: Para aplicar la promoción "Juntos es Mejor", debes escanear el código QR oficial desde la aplicación móvil del cliente.';
            } else if (!foundClient) {
              detectedBenefit.isBlocked = true;
              detectedBenefit.blockReason =
                '⛔ CLIENTE NO ENCONTRADO: Este código QR no pertenece a ningún cliente registrado en el sistema oficial de VATOS ALFA.';
            } else if (!detectedBenefit.isBlocked) {
              const unitMin = getJuntosUnitMinPrice(activeJuntosCfg);
              const titularSales = await fetchClientTodayJuntosSales(foundClient.id, unitMin);
              setTitularTodaySales(titularSales);

              // 2. Validar día y horario oficial configurado (por hora actual, hora de cita o venta pagada hoy)
              let schedResult = validateJuntosSchedule(new Date(), clientAnyResToday?.hora_inicio, activeJuntosCfg);
              if (!schedResult.isValid && titularSales.qualifyingSales.length > 0) {
                const saleSchedResult = validateJuntosSchedule(
                  new Date(titularSales.qualifyingSales[0].createdAtIso),
                  clientAnyResToday?.hora_inicio,
                  activeJuntosCfg
                );
                if (saleSchedResult.isValid) {
                  schedResult = saleSchedResult;
                }
              }

              detectedBenefit.isScheduleValid = schedResult.isValid;
              detectedBenefit.scheduleWarning = schedResult.reason;

              if (!schedResult.isValid) {
                detectedBenefit.isBlocked = true;
                detectedBenefit.blockReason = schedResult.reason;
              } else {
                // 3. Validar Anti-Farming según frecuencia configurada (semanal / mensual / diario)
                const periodCheck = await checkClientJuntosPeriodUsed(
                  foundClient.id,
                  (foundClient as any).ultimo_canje_juntos_fecha,
                  activeJuntosCfg
                );
                if (periodCheck.used) {
                  detectedBenefit.isBlocked = true;
                  detectedBenefit.blockReason = `⛔ LÍMITE DE FRECUENCIA ALCANZADO: "${foundClient.nombre}" ya utilizó la promoción "Juntos es Mejor" ${periodCheck.freqLabel}${periodCheck.usedDate ? ` (el ${periodCheck.usedDate})` : ''}.`;
                } else {
                  setJuntosOption('companions_app');
                }
              }
            }
          }

          const isReferral =
            detectedBenefit.isReferralBenefit ||
            detectedBenefit.benefitId === 'invita_amigo' ||
            detectedBenefit.folio?.startsWith('VA-REF');

          if (isReferral) {
            const refDiscountPct = Number(referralConfig.descuento_amigo_pct ?? REFERRAL_DISCOUNT_PERCENT);
            const refHostCoins = Number(referralConfig.recompensa_anfitrion_coins ?? REFERRAL_HOST_REWARD_COINS);
            const refBaseMin =
              referralConfig.consumo_minimo_tipo === 'monto_fijo' && Number(referralConfig.consumo_minimo_monto || 0) > 0
                ? Number(referralConfig.consumo_minimo_monto)
                : currentHaircutPrice;
            const dynamicMinNet = Math.round(refBaseMin * (1 - refDiscountPct / 100) * 100) / 100;
            detectedBenefit.isReferralBenefit = true;
            detectedBenefit.benefitId = 'invita_amigo';
            detectedBenefit.discount = refDiscountPct;
            detectedBenefit.rewardCoins = refHostCoins;
            detectedBenefit.minPurchase = dynamicMinNet;

            if (referralConfig.activo === false) {
              detectedBenefit.isBlocked = true;
              detectedBenefit.blockReason =
                '⛔ BENEFICIO PAUSADO: El programa "Invita a un Amigo" se encuentra desactivado temporalmente desde el panel administrativo.';
            }

            // Si se escaneó el QR de invitación del anfitrión, foundClient es el anfitrión (quien invita), NO el cliente nuevo
            if (!detectedBenefit.referrerId && foundClient) {
              const hostFullName = `${foundClient.nombre} ${foundClient.apellido || ''}`.trim();
              detectedBenefit.referrerId = foundClient.id;
              detectedBenefit.referrerName = hostFullName;
              detectedBenefit.referrerPhone = foundClient.telefono || '';
              detectedBenefit.descripcion = `Invitación oficial de ${hostFullName}. El amigo invitado (cliente nuevo) recibe ${refDiscountPct}% de descuento en su primer servicio y ${hostFullName} gana ${refHostCoins} Alfa Coins al completarse un consumo mínimo de $${formatMoney(refBaseMin)} MXN regular ($${formatMoney(dynamicMinNet)} MXN neto con descuento).`;
            }

            // Validar límite mensual de invitaciones del anfitrión si está configurado (> 0)
            const monthlyLimit = Number(referralConfig.limite_mensual_invitaciones || 0);
            if (!detectedBenefit.isBlocked && monthlyLimit > 0 && detectedBenefit.referrerId && db) {
              try {
                const now = new Date();
                const curYear = now.getFullYear();
                const curMonth = now.getMonth();
                const qRefMonth = query(
                  collection(db, 'canjes_beneficios'),
                  where('referrerId', '==', detectedBenefit.referrerId)
                );
                const snapRefMonth = await getDocs(qRefMonth);
                const usedThisMonth = snapRefMonth.docs.filter((dSnap) => {
                  const data = dSnap.data();
                  if (data.estado !== 'canjeado') return false;
                  const dt = data.fechaCanje?.toDate?.() || data.canjeadoEn?.toDate?.();
                  return dt && dt.getFullYear() === curYear && dt.getMonth() === curMonth;
                }).length;
                if (usedThisMonth >= monthlyLimit) {
                  detectedBenefit.isBlocked = true;
                  detectedBenefit.blockReason = `⛔ LÍMITE MENSUAL ALCANZADO: El anfitrión ya completó ${usedThisMonth} de ${monthlyLimit} invitaciones permitidas este mes.`;
                }
              } catch (_) {}
            }

            // Limpiar foundClient para que en Caja se seleccione o registre al AMIGO NUEVO, no al anfitrión
            foundClient = null;
            detectedBenefit.clientName = '';
            detectedBenefit.clientId = '';
            detectedBenefit.phone = '';

            if (!detectedBenefit.referrerId && !detectedBenefit.isBlocked) {
              detectedBenefit.isBlocked = true;
              detectedBenefit.blockReason =
                '⛔ ANFITRIÓN NO ENCONTRADO: Este código de invitación no pertenece a ningún miembro registrado en el sistema oficial de VATOS ALFA.';
            }
          }

          const isBirthday =
            detectedBenefit.benefitId === 'regalo_cumpleanos' ||
            detectedBenefit.folio?.includes('CUMPLE') ||
            (detectedBenefit.benefitTitle || '').toLowerCase().includes('cumple');

          if (isBirthday) {
            detectedBenefit.isBirthdayBenefit = true;
            detectedBenefit.benefitId = 'regalo_cumpleanos';
            const minVisitsReq = Math.max(0, Number(cumpleanosConfig.visitas_minimas ?? MIN_BIRTHDAY_ELIGIBLE_VISITS));

            if (cumpleanosConfig.activo === false) {
              detectedBenefit.isBlocked = true;
              detectedBenefit.blockReason =
                '⛔ BENEFICIO PAUSADO: "Regalo de Cumpleaños" se encuentra desactivado temporalmente desde el panel administrativo.';
            } else if (!detectedBenefit.signature || !detectedBenefit.clientId) {
              // 1. Exigir QR oficial firmado desde la App y cliente existente en la base de datos oficial
              detectedBenefit.isBlocked = true;
              detectedBenefit.blockReason =
                '⛔ QR OFICIAL REQUERIDO: Para validar el Regalo de Cumpleaños, debes escanear el código QR oficial firmado desde la aplicación móvil del cliente.';
            } else if (!foundClient) {
              detectedBenefit.isBlocked = true;
              detectedBenefit.blockReason =
                '⛔ CÓDIGO INVÁLIDO: Este código QR no está vinculado a ningún cliente registrado en el sistema oficial. Posible código generado externamente o alterado.';
            } else if (!detectedBenefit.isBlocked) {
              // 2. Validar mes de cumpleaños oficial directamente en Firestore
              const bdayResult = validateClientBirthdayForBenefit(foundClient);
              if (!bdayResult.isEligible) {
                detectedBenefit.isBlocked = true;
                detectedBenefit.blockReason = bdayResult.rejectionReason;
              } else {
                // 3. Validar requisito anti-abuso: mínimo N visitas válidas pagadas con consumo >= corte vigente
                let eligibleVisits = 0;
                try {
                  const qClientSales = query(
                    collection(db, 'ventas'),
                    where('cliente_id', '==', foundClient.id)
                  );
                  const snapSales = await getDocs(qClientSales);
                  const salesDocs = snapSales.docs.map(sDoc => ({
                    id: sDoc.id,
                    ...sDoc.data(),
                  }));
                  eligibleVisits = countEligibleHaircutVisitsFromSales(
                    salesDocs,
                    currentHaircutPrice,
                    foundClient
                  );
                } catch (_) {
                  eligibleVisits = countEligibleHaircutVisitsFromSales(
                    [],
                    currentHaircutPrice,
                    foundClient
                  );
                }

                if (eligibleVisits < minVisitsReq) {
                  const missing = Math.max(1, minVisitsReq - eligibleVisits);
                  detectedBenefit.isBlocked = true;
                  detectedBenefit.blockReason = `⛔ ANTIGÜEDAD MÍNIMA NO CUMPLIDA: Para canjear el Regalo de Cumpleaños se requieren al menos ${minVisitsReq} visitas válidas pagadas (con consumo mínimo individual equivalente al corte de cabello vigente: $${formatMoney(currentHaircutPrice)} MXN). Este cliente registra ${eligibleVisits} de ${minVisitsReq} visitas válidas (le ${missing === 1 ? 'falta 1 visita válida' : `faltan ${missing} visitas válidas`}).`;
                } else {
                  // 4. Validar que no haya sido canjeado en este año (Anti-Replay / 1 cortesía por año calendario)
                  const currentYear = new Date().getFullYear();
                  const clientLastYear = Number((foundClient as any).ultimo_canje_cumpleanos_anio || 0);

                  const assignTierGifts = () => {
                    const tierEval = evaluateClientAlfaTier(foundClient!, nivelesConfig);
                    const effTierKey: 'member' | 'gold' | 'vip' =
                      tierEval.tierId === 'none' ? 'member' : tierEval.tierId;
                    const tierOpts = resolveClientBirthdayGifts(effTierKey, cumpleanosConfig);
                    detectedBenefit.isEligible = true;
                    detectedBenefit.birthdayTierId = effTierKey;
                    detectedBenefit.birthdayTierName =
                      tierEval.tierName === 'Sin Nivel' ? 'Alfa Member' : tierEval.tierName;
                    detectedBenefit.birthdayOptions = tierOpts;
                    setSelectedBirthdayOptionId(tierOpts[0]?.id || '');
                    detectedBenefit.birthdayNotice = `🎂 ¡Mes de Cumpleaños y Antigüedad Confirmados! (${bdayResult.birthDateFormatted} • ${eligibleVisits} visitas válidas ✓)`;
                  };

                  if (clientLastYear === currentYear) {
                    detectedBenefit.isBlocked = true;
                    detectedBenefit.blockReason = `⛔ BENEFICIO YA CANJEADO: Este cliente ya utilizó su Regalo de Cumpleaños correspondiente al año ${currentYear}. Su próximo regalo estará disponible hasta ${bdayResult.birthMonthName || 'su mes de cumpleaños'} de ${currentYear + 1}.`;
                  } else {
                    try {
                      const qCanjes = query(
                        collection(db, 'canjes_beneficios'),
                        where('clienteId', '==', foundClient.id)
                      );
                      const snapCanjes = await getDocs(qCanjes);
                      const alreadyRedeemed = snapCanjes.docs.some(dSnap => {
                        const d = dSnap.data();
                        if (d.estado !== 'canjeado') return false;
                        const isBdayDoc =
                          d.benefitId === 'regalo_cumpleanos' ||
                          String(d.folio || '').includes('CUMPLE') ||
                          String(d.benefitTitle || '').toLowerCase().includes('cumple');
                        if (!isBdayDoc) return false;
                        if (Number(d.anio || 0) === currentYear) return true;
                        const ts = d.canjeadoEn || d.fechaCanje || d.fecha_aplicacion;
                        const dt = ts?.toDate
                          ? ts.toDate()
                          : ts?.seconds
                          ? new Date(ts.seconds * 1000)
                          : null;
                        return Boolean(dt && dt.getFullYear() === currentYear);
                      });

                      if (alreadyRedeemed) {
                        detectedBenefit.isBlocked = true;
                        detectedBenefit.blockReason = `⛔ BENEFICIO YA CANJEADO: Se encontró un canje de Regalo de Cumpleaños ya registrado en ${currentYear}. El siguiente canje estará disponible hasta ${currentYear + 1}.`;
                      } else {
                        assignTierGifts();
                      }
                    } catch (errCanjes) {
                      console.error('Error verificando historial de canjes de cumpleaños:', errCanjes);
                      assignTierGifts();
                    }
                  }
                }
              }
            }
          }

          const isFreeCut =
            detectedBenefit.benefitId === 'decimo_corte' ||
            detectedBenefit.benefitId === 'corte_gratis' ||
            detectedBenefit.folio?.includes('CORTE') ||
            (detectedBenefit.benefitTitle || '').toLowerCase().includes('10') ||
            (detectedBenefit.benefitTitle || '').toLowerCase().includes('corte gratis');

          if (isFreeCut) {
            detectedBenefit.benefitId = 'decimo_corte';
            const requiredPaidStamps = targetStamps === 10 ? 9 : Math.max(1, targetStamps);
            const todayDow = new Date().getDay();
            const allowedDays =
              Array.isArray(decimaConfig.dias_semana) && decimaConfig.dias_semana.length > 0
                ? decimaConfig.dias_semana
                : [1, 2, 3, 4, 5];

            if (decimaConfig.activo === false) {
              detectedBenefit.isBlocked = true;
              detectedBenefit.blockReason =
                '⛔ BENEFICIO PAUSADO: "La Décima Va por la Casa" se encuentra desactivado temporalmente desde el panel administrativo.';
            } else if (!detectedBenefit.signature || !detectedBenefit.clientId) {
              detectedBenefit.isBlocked = true;
              detectedBenefit.blockReason =
                '⛔ QR OFICIAL REQUERIDO: Para canjear el 10.° Corte Gratis, debes escanear el código QR oficial firmado desde la aplicación del cliente.';
            } else if (!foundClient) {
              detectedBenefit.isBlocked = true;
              detectedBenefit.blockReason =
                '⛔ CLIENTE NO ENCONTRADO: Este código QR no pertenece a ningún cliente registrado en el sistema oficial.';
            } else if (!allowedDays.includes(todayDow)) {
              const dayNames = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];
              detectedBenefit.isBlocked = true;
              detectedBenefit.blockReason = `⛔ DÍA NO VÁLIDO: El 10.° Corte Gratis aplica únicamente en días permitidos (${allowedDays.map((d: number) => dayNames[d]).filter(Boolean).join(', ')}). Hoy es ${dayNames[todayDow]}.`;
            } else if (decimaConfig.exigir_cita_previa !== false && !clientResForToday) {
              detectedBenefit.isBlocked = true;
              detectedBenefit.blockReason =
                '⛔ CITA PREVIA REQUERIDA: El cliente no tiene una cita agendada para hoy. Este beneficio requiere cita previa en agenda.';
            } else if (!detectedBenefit.isBlocked) {
              const currentStamps = Number(foundClient.cortes_acumulados || 0);
              const hasFreeCutFlag = Boolean((foundClient as any).corte_gratis_disponible);
              if (currentStamps < requiredPaidStamps && !hasFreeCutFlag) {
                detectedBenefit.isBlocked = true;
                detectedBenefit.blockReason = `⛔ SELLOS INSUFICIENTES: ${foundClient.nombre} lleva ${currentStamps} de ${requiredPaidStamps} sellos requeridos en su Pase Alfa. Aún no desbloquea su corte de cortesía.`;
              }
            }
          }
        }

        if (foundClient || detectedBenefit) {
          const isBlocked = Boolean(detectedBenefit?.isBlocked);
          playBeep(!isBlocked);
          setScannedClient(foundClient);
          setScannedBenefit(detectedBenefit);
          setScannedPromo(null);
          await stopCamera();

          if (isBlocked) {
            toast({
              variant: 'destructive',
              title: '⛔ Canje No Permitido',
              description: detectedBenefit?.blockReason || 'El beneficio no es válido.',
            });
          } else {
            toast({
              title: detectedBenefit ? '🎉 ¡Beneficio Alfa Identificado!' : '¡Cliente Identificado!',
              description: detectedBenefit
                ? `${detectedBenefit.benefitTitle} (${detectedBenefit.folio}) listo para validar.`
                : `${foundClient?.nombre} ${foundClient?.apellido || ''} escaneado con éxito.`,
            });
          }
          return;
        }

        // 2. Si no es cliente, buscar si es un Cupón / Promoción (colección oficial `promociones` y fallback legado `configuracion/app_movil`)
        if (promoCodeToSearch) {
          try {
            const targetUpper = promoCodeToSearch.trim().toUpperCase();
            const todayIsoStr = format(new Date(), 'yyyy-MM-dd');
            const snapPromos = await getDocs(collection(db, 'promociones'));
            let matched: any = null;

            snapPromos.docs.forEach((pDoc) => {
              if (matched) return;
              const pd = pDoc.data();
              if (pd.active === false || pd.activo === false) return;
              if (pd.endDate && String(pd.endDate) < todayIsoStr) return;
              const rawCode = String(pd.codigo || pd.codigoDescuento || pd.code || '').trim().toUpperCase();
              const textForCode = `${pd.description || ''} ${pd.termsAndConditions || ''}`;
              const regexCodeMatch = textForCode.match(/(?:c[oó]digo|cup[oó]n)[:\s]+([A-Z0-9_-]{3,20})/i);
              const extractedCode = regexCodeMatch ? regexCodeMatch[1].toUpperCase() : '';
              if (rawCode === targetUpper || extractedCode === targetUpper) {
                const descMatch = `${pd.name || ''} ${pd.description || ''} ${pd.termsAndConditions || ''}`.match(/(\d+(?:\.\d+)?)\s*%/);
                matched = {
                  id: pDoc.id,
                  titulo: pd.name || pd.titulo || 'Promoción Especial',
                  descripcion: pd.description || pd.descripcion || '',
                  codigoDescuento: rawCode || extractedCode || targetUpper,
                  descuento: Number(pd.descuento || pd.discount || (descMatch ? descMatch[1] : 0)) || 0,
                  terminos: pd.termsAndConditions || pd.terminos || '',
                };
              }
            });

            if (!matched) {
              const appMovilRef = doc(db, 'configuracion', 'app_movil');
              const snapAppMovil = await getDoc(appMovilRef);
              if (snapAppMovil.exists()) {
                const promos: any[] = snapAppMovil.data().promociones || [];
                const legacyMatch = promos.find(
                  p =>
                    p.activo !== false &&
                    p.codigoDescuento?.trim().toUpperCase() === targetUpper
                );
                if (legacyMatch) {
                  matched = legacyMatch;
                }
              }
            }

            if (matched) {
              playBeep(true);
              setScannedPromo(matched);
              setScannedClient(null);
              await stopCamera();
              toast({
                title: '¡Promoción Válida!',
                description: `Cupón "${matched.titulo}" verificado correctamente.`,
              });
              return;
            }
          } catch (_) {}
        }

        // Si llegó aquí no se encontró nada
        playBeep(false);
        toast({
          variant: 'destructive',
          title: 'Código no reconocido',
          description: 'No se encontró ningún cliente o promoción activa con este código.',
        });
      } catch (err: any) {
        console.error('Error procesando escaneo QR:', err);
        playBeep(false);
        toast({
          variant: 'destructive',
          title: 'Error al escanear',
          description: err.message || 'No se pudo procesar el código.',
        });
      } finally {
        isProcessingRef.current = false;
        setIsProcessing(false);
        // Si la cámara sigue activa y quedó en pausa (p. ej. QR inválido o acompañante duplicado), reanudar suavemente
        setTimeout(() => {
          try {
            if (scannerRef.current && typeof scannerRef.current.resume === 'function') {
              scannerRef.current.resume();
            }
          } catch (_) {}
        }, 900);
      }
    },
    [
      stopCamera,
      toast,
      isScanningCompanion,
      scannedBenefit,
      scannedClient,
      juntosCompanions,
      beneficiosList,
      findClientAndTodayReservations,
      fetchClientTodayJuntosSales,
      checkClientJuntosPeriodUsed,
      getJuntosUnitMinPrice,
      currentHaircutPrice,
      decimaConfig,
      referralConfig,
      targetStamps,
    ]
  );

  useEffect(() => {
    handleScanTextRef.current = handleScanText;
  }, [handleScanText]);

  const handleScanFile = useCallback(
    async (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      if (!file) return;

      setIsProcessing(true);
      setCameraError(null);

      try {
        const { Html5Qrcode, Html5QrcodeSupportedFormats } = await import('html5-qrcode');
        let scanner = scannerRef.current;
        let createdTemporary = false;

        if (!scanner) {
          const container = document.getElementById(scannerContainerId);
          if (container) {
            scanner = new Html5Qrcode(scannerContainerId, {
              formatsToSupport: [Html5QrcodeSupportedFormats.QR_CODE],
              verbose: false,
            });
            createdTemporary = true;
          }
        }

        if (!scanner) {
          throw new Error('No se pudo inicializar el lector de imagen.');
        }

        const decodedText = await scanner.scanFile(file, false);
        if (decodedText) {
          handleScanTextRef.current(decodedText);
        }

        if (createdTemporary) {
          try {
            await scanner.clear();
          } catch (_) {}
        }
      } catch (err: any) {
        console.warn('Error decodificando QR desde archivo:', err);
        toast({
          variant: 'destructive',
          title: 'Código QR no detectado',
          description: 'No se detectó un código QR legible en la imagen. Intenta con una foto más nítida o escribe el código manualmente.',
        });
      } finally {
        setIsProcessing(false);
        if (fileInputRef.current) fileInputRef.current.value = '';
      }
    },
    [toast]
  );

  const startCamera = useCallback(async (forcedDeviceId?: string) => {
    if (!isOpen || (!isScanningCompanion && (scannedClient || scannedPromo || scannedBenefit)) || activeTab !== 'camera') return;
    setCameraError(null);

    // 1. Verificación de entorno seguro y disponibilidad de WebRTC
    if (typeof window !== 'undefined') {
      const isLocalhost =
        window.location.hostname === 'localhost' ||
        window.location.hostname === '127.0.0.1' ||
        window.location.hostname === '::1';
      if (!window.isSecureContext && !isLocalhost) {
        setCameraError(
          'El acceso a la cámara en vivo requiere un entorno seguro (HTTPS o localhost). Para escanear en red local o celular, usa el botón "Tomar Foto / Subir QR".'
        );
        return;
      }
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        setCameraError(
          'Este navegador no soporta acceso directo a la cámara. Puedes tomar una foto o escribir el código abajo.'
        );
        return;
      }
    }

    try {
      const { Html5Qrcode, Html5QrcodeSupportedFormats } = await import('html5-qrcode');

      // Si ya hay un scanner activo, detenerlo limpiamente
      await stopCamera();

      // Esperar brevemente a que el modal y el contenedor estén montados en el DOM
      await new Promise(r => setTimeout(r, 200));

      const container = document.getElementById(scannerContainerId);
      if (!container) return;
      container.innerHTML = '';

      // Configuración de escaneo fluida pero controlada para evitar ráfagas en tablet
      const qrScanConfig: any = {
        fps: 12,
        disableFlip: false,
      };

      // Determinar la lista de configuraciones a probar en orden de preferencia (con resolución HD y enfoque continuo)
      const targetCamId = forcedDeviceId !== undefined ? forcedDeviceId : selectedCameraId;
      const configsToTry: any[] = [];
      if (targetCamId) {
        configsToTry.push({ deviceId: { exact: targetCamId }, width: { ideal: 1280 }, height: { ideal: 720 } });
        configsToTry.push({ deviceId: { exact: targetCamId } });
        configsToTry.push(targetCamId);
      }
      // En móviles/tablets, cámara trasera HD como primera opción nativa
      configsToTry.push({ facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 720 } });
      configsToTry.push({ facingMode: 'environment' });
      // Fallback a cámara frontal o webcam
      configsToTry.push({ facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 720 } });
      configsToTry.push({ facingMode: 'user' });

      let started = false;
      let lastError: any = null;

      for (const config of configsToTry) {
        // En cada intento, limpiar el contenedor y crear una nueva instancia limpia para evitar errores de estado interno
        if (scannerRef.current) {
          try {
            await scannerRef.current.stop().catch(() => {});
            scannerRef.current.clear();
          } catch (_) {}
          scannerRef.current = null;
        }
        container.innerHTML = '';

        const html5QrCode = new Html5Qrcode(scannerContainerId, {
          formatsToSupport: [Html5QrcodeSupportedFormats.QR_CODE],
          verbose: false,
          experimentalFeatures: {
            useBarCodeDetectorIfSupported: true,
          },
        });

        try {
          await html5QrCode.start(
            config,
            qrScanConfig,
            decodedText => {
              const nowMs = Date.now();
              if (isProcessingRef.current) return;
              if (lastScanLockRef.current.text === decodedText && nowMs - lastScanLockRef.current.ts < 2500) {
                return;
              }
              lastScanLockRef.current = { text: decodedText, ts: nowMs };
              handleScanTextRef.current(decodedText);
            },
            _error => {
              // Frame continuo sin código detectado
            }
          );
          scannerRef.current = html5QrCode;
          started = true;

          // Activar autoenfoque continuo por hardware si la cámara lo soporta
          try {
            const videoEl = container.querySelector('video') as HTMLVideoElement | null;
            const stream = videoEl?.srcObject as MediaStream | null;
            const track = stream?.getVideoTracks?.()?.[0];
            const caps = track?.getCapabilities?.() as any;
            if (track && caps?.focusMode && Array.isArray(caps.focusMode) && caps.focusMode.includes('continuous')) {
              await track.applyConstraints({ advanced: [{ focusMode: 'continuous' } as any] });
            }
          } catch (_) {}

          break;
        } catch (attemptErr: any) {
          lastError = attemptErr;
          console.warn('Intento de iniciar cámara con config falló:', config, attemptErr);
          try {
            html5QrCode.clear();
          } catch (_) {}
        }
      }

      if (!started) {
        throw lastError || new Error('No se pudo acceder a la cámara.');
      }

      // Una vez iniciada la cámara con éxito, obtener la lista de dispositivos disponibles para el selector
      try {
        const rawDevices = await Html5Qrcode.getCameras();
        if (rawDevices && rawDevices.length > 0) {
          const devs = rawDevices.map(d => ({ id: d.id, label: d.label || `Cámara ${d.id}` }));
          setAvailableCameras(devs);
        }
      } catch (_) {}
    } catch (err: any) {
      console.warn('Error iniciando cámara:', err);
      const errStr = typeof err === 'string' ? err : `${err?.name || ''} ${err?.message || ''} ${String(err || '')}`;
      let msg = 'No se pudo acceder a la cámara.';

      if (/NotAllowedError|Permission|denied|dismissed/i.test(errStr)) {
        msg = 'Permiso de cámara denegado. Por favor toca el icono del candado o ajustes del navegador (o la barra de direcciones) y permite el acceso a la cámara.';
      } else if (/NotFoundError|not found|DevicesNotFoundError|No camera/i.test(errStr)) {
        msg = 'No se detectó ninguna cámara disponible en tu equipo o celular.';
      } else if (/NotReadableError|in use|TrackStartError|Could not start video source|allocate/i.test(errStr)) {
        msg = 'La cámara está siendo usada por otra aplicación o tardó en responder. Toca "Reintentar Cámara".';
      } else if (/OverconstrainedError|constraint/i.test(errStr)) {
        msg = 'Tu cámara no soporta la resolución solicitada. Intenta con "Tomar Foto / Subir QR".';
      } else if (/secure context|https/i.test(errStr)) {
        msg = 'El acceso a la cámara en vivo requiere HTTPS o localhost. En red local puedes usar el botón "Tomar Foto / Subir QR".';
      }

      setCameraError(msg);
    }
  }, [isOpen, isScanningCompanion, scannedClient, scannedPromo, scannedBenefit, activeTab, selectedCameraId, stopCamera]);

  // Manejar apertura y cierre del modal
  useEffect(() => {
    if (isOpen) {
      isProcessingRef.current = false;
      lastScanLockRef.current = { text: '', ts: 0 };
      setScannedClient(null);
      setScannedPromo(null);
      setScannedBenefit(null);
      setTodayReservation(null);
      setJuntosOption(null);
      setJuntosMinorsCount(1);
      setJuntosCompanions([]);
      setMoreCompanionsChoice('unknown');
      setTitularTodaySales(null);
      setJuntosCompletedSummary(null);
      setIsScanningCompanion(false);
      setManualInput('');
      setBenefitPhonePart('');
      setBenefitSuffixPart('');
      setRefNamePart('');
      setRefSuffixPart('');
      setActiveTab('camera');
      const timer = setTimeout(() => {
        startCamera();
      }, 300);
      return () => clearTimeout(timer);
    } else {
      isProcessingRef.current = false;
      lastScanLockRef.current = { text: '', ts: 0 };
      stopCamera();
    }
  }, [isOpen]);

  // Iniciar cámara limpiamente al activar escaneo de acompañante en "Juntos es Mejor"
  useEffect(() => {
    if (isOpen && isScanningCompanion && activeTab === 'camera') {
      isProcessingRef.current = false;
      lastScanLockRef.current = { text: '', ts: 0 };
      const timer = setTimeout(() => {
        startCamera();
      }, 180);
      return () => clearTimeout(timer);
    }
  }, [isOpen, isScanningCompanion, activeTab, startCamera]);

  // Limpieza al desmontar
  useEffect(() => {
    return () => {
      stopCamera();
    };
  }, [stopCamera]);

  // Listener para pistola lectora física (captura enter rápido)
  useEffect(() => {
    if (!isOpen) return;

    let buffer = '';
    let lastKeyTime = Date.now();

    const handleKeyDown = (e: KeyboardEvent) => {
      // Ignorar si el usuario está escribiendo conscientemente en un input
      if ((e.target as HTMLElement)?.tagName === 'INPUT' || (e.target as HTMLElement)?.tagName === 'TEXTAREA') {
        return;
      }

      const currentTime = Date.now();
      if (currentTime - lastKeyTime > 100) {
        buffer = '';
      }
      lastKeyTime = currentTime;

      if (e.key === 'Enter') {
        if (buffer.length >= 3) {
          e.preventDefault();
          handleScanText(buffer);
          buffer = '';
        }
      } else if (e.key.length === 1) {
        buffer += e.key;
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, handleScanText]);

  // Acción: Sumar 1 sello de visita
  const handleAddStamp = async () => {
    if (!scannedClient || !db) return;
    setIsUpdatingStamp(true);

    try {
      const currentStamps = Number(scannedClient.cortes_acumulados || 0);
      const newStamps = currentStamps + 1;
      const isFreeEligible = newStamps >= targetStamps;
      const todayStr = format(new Date(), 'yyyy-MM-dd');

      const nextTierInfo = evaluateClientAlfaTier(scannedClient, nivelesConfig, {
        extraVisits: 1,
        forceEvaluateWhenPaused: true,
      });

      await updateDoc(doc(db, 'clientes', scannedClient.id), {
        cortes_acumulados: increment(1),
        citas_asistidas: increment(1),
        visitas_totales: increment(1),
        ultima_visita_fecha: todayStr,
        corte_gratis_disponible: isFreeEligible,
        nivel: nextTierInfo.tierName,
        actualizado_en: serverTimestamp(),
      });

      playBeep(true);
      setScannedClient({
        ...scannedClient,
        cortes_acumulados: newStamps,
        citas_asistidas: nextTierInfo.visitasHistoricas,
        corte_gratis_disponible: isFreeEligible,
        nivel: nextTierInfo.tierName,
        ultima_visita_fecha: todayStr,
      } as any);

      toast({
        title: '¡Sello de Visita Registrado!',
        description: isFreeEligible
          ? `¡Felicidades! ${scannedClient.nombre} completó sus ${targetStamps} visitas y tiene su ${rewardName}.`
          : `Sello añadido con éxito. Ahora tiene ${newStamps} de ${targetStamps} sellos (${nextTierInfo.visitasHistoricas} visitas históricas).`,
      });
    } catch (err: any) {
      console.error('Error sumando sello:', err);
      toast({
        variant: 'destructive',
        title: 'Error al sumar sello',
        description: err.message,
      });
    } finally {
      setIsUpdatingStamp(false);
    }
  };

  // Acción: Canjear corte gratis
  const handleRedeemFreeCut = async () => {
    if (!scannedClient || !db) return;
    setIsUpdatingStamp(true);

    try {
      await updateDoc(doc(db, 'clientes', scannedClient.id), {
        cortes_acumulados: 0,
        corte_gratis_disponible: false,
        actualizado_en: serverTimestamp(),
      });

      playBeep(true);
      setScannedClient({
        ...scannedClient,
        cortes_acumulados: 0,
        corte_gratis_disponible: false,
      });

      toast({
        title: '¡Corte de Cortesía Canjeado!',
        description: `Se ha aplicado el corte gratuito para ${scannedClient.nombre}. El Pase Alfa se reinició a 0 visitas.`,
      });
    } catch (err: any) {
      console.error('Error al canjear corte:', err);
      toast({
        variant: 'destructive',
        title: 'Error al canjear',
        description: err.message,
      });
    } finally {
      setIsUpdatingStamp(false);
    }
  };

  // Acción: Check-in de cita de hoy
  const handleCheckIn = async () => {
    if (!todayReservation || !db) return;
    setIsCheckingIn(true);

    try {
      await updateDoc(doc(db, 'reservas', todayReservation.id), {
        estado: 'Asiste',
        checkInTime: serverTimestamp(),
        actualizado_en: serverTimestamp(),
      });

      setTodayReservation({
        ...todayReservation,
        estado: 'Asiste',
      });

      playBeep(true);
      toast({
        title: '¡Check-in Confirmado!',
        description: `La cita de las ${todayReservation.hora_inicio || ''} quedó marcada como "Asiste".`,
      });
    } catch (err: any) {
      toast({
        variant: 'destructive',
        title: 'Error en check-in',
        description: err.message,
      });
    } finally {
      setIsCheckingIn(false);
    }
  };

  // Acción: Canjear beneficio QR específico
  const handleRedeemBenefit = async (applyToCashbox = false) => {
    if (!scannedBenefit || !db) return;
    if (scannedBenefit.isBlocked) {
      toast({
        variant: 'destructive',
        title: '⛔ Canje No Permitido',
        description: scannedBenefit.blockReason || 'Este beneficio no cumple con los requisitos para ser canjeado.',
      });
      return;
    }
    setIsRedeemingBenefit(true);

    try {
      const folio = scannedBenefit.folio || `VA-BNF-${Date.now().toString().slice(-6)}`;
      const clientName = scannedClient ? `${scannedClient.nombre} ${scannedClient.apellido || ''}`.trim() : (scannedBenefit.clientName || 'Cliente Alfa');
      const clientPhone = scannedClient?.telefono || scannedBenefit.phone || '';
      const clientId = scannedClient?.id || scannedBenefit.clientId || '';
      const currentYear = new Date().getFullYear();
      const isBirthday =
        scannedBenefit.benefitId === 'regalo_cumpleanos' ||
        scannedBenefit.folio?.includes('CUMPLE') ||
        (scannedBenefit.benefitTitle || '').toLowerCase().includes('cumple');

      const chosenBirthdayOption: BirthdayGiftOption | undefined = isBirthday
        ? (scannedBenefit.birthdayOptions || []).find((o: any) => o.id === selectedBirthdayOptionId) ||
          (scannedBenefit.birthdayOptions || [])[0]
        : undefined;

      // Si applyToCashbox === true, NO quemamos aún el folio ni el año de cumpleaños (se confirma atómicamente al cobrar en Caja).
      // Si applyToCashbox === false ("Solo Canjear"), ejecutamos transacción atómica para evitar doble canje simultáneo.
      const targetState = applyToCashbox ? 'en_proceso' : 'canjeado';
      const folioRef = doc(db, 'canjes_beneficios', folio);
      const refHostCoins = Number(referralConfig.recompensa_anfitrion_coins ?? REFERRAL_HOST_REWARD_COINS);

      await runTransaction(db, async (tx) => {
        const existingSnap = await tx.get(folioRef);
        if (existingSnap.exists() && existingSnap.data()?.estado === 'canjeado') {
          throw new Error('Este folio ya fue canjeado anteriormente.');
        }
        let bdayCoinsToAward = 0;
        let bdayPrevCoins = 0;
        let clientRef: any = null;
        if (!applyToCashbox && isBirthday && clientId) {
          clientRef = doc(db, 'clientes', clientId);
          if (chosenBirthdayOption?.tipo === 'alfa_coins' && Number(chosenBirthdayOption.coinsCantidad || 0) > 0) {
            const clientSnap = await tx.get(clientRef);
            const cData: any = clientSnap.exists() ? clientSnap.data() : {};
            bdayPrevCoins = Number(
              cData?.alfaCoins ?? cData?.alfa_coins ?? cData?.puntosLealtad ?? cData?.puntos_lealtad ?? cData?.puntos ?? 0
            );
            bdayCoinsToAward = Math.floor(Number(chosenBirthdayOption.coinsCantidad));
          }
        }

        tx.set(
          folioRef,
          {
            folio,
            benefitId: isBirthday ? 'regalo_cumpleanos' : (scannedBenefit.benefitId || 'beneficio_alfa'),
            benefitTitle: scannedBenefit.benefitTitle || 'Beneficio Pase Alfa',
            clienteId: clientId,
            clienteNombre: clientName,
            telefono: clientPhone,
            estado: targetState,
            anio: currentYear,
            ...(applyToCashbox ? { iniciadoEn: serverTimestamp() } : { canjeadoEn: serverTimestamp(), fechaCanje: serverTimestamp() }),
            sucursal: todayReservation?.local_nombre || 'Sucursal Principal',
            registradoPor: 'Recepción',
            ...(chosenBirthdayOption ? { birthdayOption: chosenBirthdayOption } : {}),
            ...(bdayCoinsToAward > 0 ? { rewardCoins: bdayCoinsToAward, recompensaAcreditada: true } : {}),
            ...(scannedBenefit.isReferralBenefit ? {
              isReferralBenefit: true,
              referralCode: scannedBenefit.referralCode || null,
              referrerId: scannedBenefit.referrerId || null,
              referrerName: scannedBenefit.referrerName || null,
              referrerPhone: scannedBenefit.referrerPhone || null,
              rewardCoins: refHostCoins,
            } : {}),
          },
          { merge: true }
        );

        // Solo al finalizar sin pasar por Caja (applyToCashbox === false) quemamos en perfil del cliente aquí.
        if (!applyToCashbox && isBirthday && clientId && clientRef) {
          const bdayClientUpdate: Record<string, any> = {
            ultimo_canje_cumpleanos_anio: currentYear,
            ultimo_canje_cumpleanos_folio: folio,
            fecha_ultimo_canje_cumpleanos: serverTimestamp(),
            actualizado_en: serverTimestamp(),
          };
          if (bdayCoinsToAward > 0) {
            bdayClientUpdate.puntos = increment(bdayCoinsToAward);
            bdayClientUpdate.alfaCoins = increment(bdayCoinsToAward);
            bdayClientUpdate.alfa_coins = increment(bdayCoinsToAward);
            bdayClientUpdate.puntosLealtad = increment(bdayCoinsToAward);
            bdayClientUpdate.puntos_lealtad = increment(bdayCoinsToAward);
            bdayClientUpdate.recompensa_pendiente = {
              id: `bday_${Date.now()}`,
              tipo_recompensa: 'cumpleanos',
              sello_agregado: false,
              sellos_ganados: 0,
              sellos_anteriores: Number(scannedClient?.cortes_acumulados || 0),
              sellos_actuales: Number(scannedClient?.cortes_acumulados || 0),
              meta_sellos: targetStamps,
              corte_gratis_desbloqueado: false,
              coins_ganadas: bdayCoinsToAward,
              coins_anteriores: bdayPrevCoins,
              coins_actuales: bdayPrevCoins + bdayCoinsToAward,
              fecha: new Date().toISOString(),
            };
          }
          tx.update(clientRef, bdayClientUpdate);
        }
        if (!applyToCashbox && (scannedBenefit.benefitId === 'decimo_corte' || scannedBenefit.benefitId === 'corte_gratis') && clientId) {
          tx.update(doc(db, 'clientes', clientId), {
            cortes_acumulados: 0,
            corte_gratis_disponible: false,
            actualizado_en: serverTimestamp(),
          });
        }
      });

      if (!applyToCashbox && isBirthday && scannedClient) {
        (scannedClient as any).ultimo_canje_cumpleanos_anio = currentYear;
      }
      if (!applyToCashbox && (scannedBenefit.benefitId === 'decimo_corte' || scannedBenefit.benefitId === 'corte_gratis') && scannedClient) {
        setScannedClient({ ...scannedClient, cortes_acumulados: 0, corte_gratis_disponible: false });
      }

      playBeep(true);
      toast({
        title: '🎉 ¡Beneficio Canjeado con Éxito!',
        description: chosenBirthdayOption
          ? `Se registró "${chosenBirthdayOption.titulo}" para ${clientName}.`
          : `Se registró el canje de "${scannedBenefit.benefitTitle}" para ${clientName}.`,
      });

      const benefitPayload = {
        ...scannedBenefit,
        folio,
        ...(chosenBirthdayOption ? { birthdayOption: chosenBirthdayOption } : {}),
      };

      if (applyToCashbox) {
        onOpenChange(false);
        if (onApplyToSale) {
          onApplyToSale({
            client: scannedClient || undefined,
            benefitRedeemed: benefitPayload,
          });
        } else if (fromCashbox) {
          document.dispatchEvent(
            new CustomEvent('apply-qr-to-sale', {
              detail: {
                client: scannedClient || undefined,
                benefitRedeemed: benefitPayload,
              },
            })
          );
        } else {
          const preloadedItems = todayReservation?.items && todayReservation.items.length > 0
            ? todayReservation.items
            : todayReservation?.servicios && todayReservation.servicios.length > 0
            ? todayReservation.servicios.map((s: any) => ({
                id: s.id,
                nombre: s.nombre,
                precio: s.precio,
                cantidad: s.cantidad || 1,
                tipo: 'servicio',
                barbero_id: todayReservation.barbero_id || todayReservation.barberoId || '',
              }))
            : [];
          document.dispatchEvent(
            new CustomEvent('new-sale', {
              detail: {
                client: scannedClient || undefined,
                benefitRedeemed: benefitPayload,
                items: preloadedItems,
                reservationId: todayReservation?.id || undefined,
                anticipoPagado: todayReservation?.anticipoPagado || 0,
              },
            })
          );
        }
      } else {
        setScannedBenefit({ ...benefitPayload, isRedeemed: true });
      }
    } catch (err: any) {
      console.error('Error al canjear beneficio:', err);
      toast({
        variant: 'destructive',
        title: 'Error al canjear',
        description: err.message,
      });
    } finally {
      setIsRedeemingBenefit(false);
    }
  };

  const allowedDecimaDays = Array.isArray(decimaConfig.dias_semana) && decimaConfig.dias_semana.length > 0
    ? decimaConfig.dias_semana
    : [1, 2, 3, 4, 5];
  const todayDowNow = new Date().getDay();
  const decimaDayOk = allowedDecimaDays.includes(todayDowNow);
  const decimaApptOk = decimaConfig.exigir_cita_previa === false || Boolean(todayReservation);

  // Acción: Cobrar en Caja de Ventas
  const handleOpenInCashbox = (applyFreeCutFromPass = false, preferWallet = false) => {
    if (!scannedClient && !scannedBenefit) return;

    const requiredPaidStampsForPass = Math.max(1, targetStamps === 10 ? 9 : targetStamps);
    const hasFreeCutReady = Boolean(
      scannedClient &&
        (scannedClient.corte_gratis_disponible ||
          Number(scannedClient.cortes_acumulados || 0) >= requiredPaidStampsForPass)
    );

    if (applyFreeCutFromPass && !scannedBenefit) {
      if (!hasFreeCutReady) {
        toast({
          variant: 'destructive',
          title: 'Sellos insuficientes',
          description: 'El cliente aún no completa los sellos requeridos para su corte gratis.',
        });
        return;
      }
      if (decimaConfig.activo === false) {
        toast({
          variant: 'destructive',
          title: 'Beneficio Pausado',
          description: 'El beneficio "La Décima va por la Casa" está pausado temporalmente.',
        });
        return;
      }
      if (!decimaDayOk) {
        toast({
          variant: 'destructive',
          title: '⛔ Día No Válido',
          description: `El 10.° Corte Gratis solo se canjea ${formatJuntosDaysEs(allowedDecimaDays)}.`,
        });
        return;
      }
      if (!decimaApptOk) {
        toast({
          variant: 'destructive',
          title: '⛔ Cita Previa Requerida',
          description: 'El cliente no tiene cita agendada hoy para canjear su 10.° Corte Gratis.',
        });
        return;
      }
    }

    onOpenChange(false);

    if (onClientSelectedForSale && scannedClient && !applyFreeCutFromPass && !scannedBenefit && !preferWallet && !onApplyToSale) {
      onClientSelectedForSale(scannedClient);
    } else {
      // Disparar evento para abrir NewSaleSheet automáticamente con el cliente precargado
      // Seguridad: NUNCA reenviar a Caja un beneficio que haya sido bloqueado por reglas antifraude
      let safeBenefitToPass =
        scannedBenefit && !scannedBenefit.isBlocked && !scannedBenefit.isRedeemed
          ? scannedBenefit
          : undefined;

      // Solo inyectar 10.° Corte Gratis cuando el operador eligió explícitamente canjearlo y hoy cumple requisitos
      if (!safeBenefitToPass && applyFreeCutFromPass && scannedClient && decimaDayOk && decimaApptOk) {
        safeBenefitToPass = {
          folio: `VA-CORTE-${Date.now().toString().slice(-6)}`,
          benefitId: 'decimo_corte',
          benefitTitle: '10.° Corte Gratis (La Décima Va por la Casa)',
          clientId: scannedClient.id,
          clientName: `${scannedClient.nombre} ${scannedClient.apellido || ''}`.trim(),
          phone: scannedClient.telefono || '',
          discount: 100,
        };
      }

      if (onApplyToSale) {
        onApplyToSale({
          client: scannedClient || undefined,
          benefitRedeemed: safeBenefitToPass,
          useWallet: preferWallet,
        });
        return;
      }

      if (fromCashbox) {
        document.dispatchEvent(
          new CustomEvent('apply-qr-to-sale', {
            detail: {
              client: scannedClient || undefined,
              benefitRedeemed: safeBenefitToPass,
              useWallet: preferWallet,
            },
          })
        );
        return;
      }

      const preloadedItems = todayReservation?.items && todayReservation.items.length > 0
        ? todayReservation.items
        : todayReservation?.servicios && todayReservation.servicios.length > 0
        ? todayReservation.servicios.map((s: any) => ({
            id: s.id,
            nombre: s.nombre,
            precio: s.precio,
            cantidad: s.cantidad || 1,
            tipo: 'servicio',
            barbero_id: todayReservation.barbero_id || todayReservation.barberoId || '',
          }))
        : [];

      document.dispatchEvent(
        new CustomEvent('new-sale', {
          detail: {
            client: scannedClient || undefined,
            benefitRedeemed: safeBenefitToPass,
            items: preloadedItems,
            reservationId: todayReservation?.id || undefined,
            anticipoPagado: todayReservation?.anticipoPagado || 0,
            useWallet: preferWallet,
          },
        })
      );
    }
  };

  // Acción: Acreditar Post-Pago atómicamente en "Juntos es Mejor" (cuando el ticket o grupo ya pagó hoy)
  const handleCreditJuntosPostPayment = async (mode: 'minors' | 'companions') => {
    if (!scannedBenefit || !scannedClient || scannedBenefit.isBlocked || !db) return;
    if (mode === 'companions' && juntosCompanions.length === 0) return;

    setIsRedeemingBenefit(true);
    try {
      const todayStr = format(new Date(), 'yyyy-MM-dd');
      const todayCompact = format(new Date(), 'yyyyMMdd');
      const nowIso = new Date().toISOString();
      const juntosCoins = Number(juntosConfig.coins_por_persona) || JUNTOS_REWARD_COINS_PER_PERSON;
      const safeMinors = mode === 'minors' ? Math.max(1, juntosMinorsCount) : 0;
      const titularFullName = `${scannedClient.nombre} ${scannedClient.apellido || ''}`.trim();
      const groupId = `VA-JUNTOS-GRP-${todayStr}-${scannedClient.id}`;

      const participants =
        mode === 'minors'
          ? [
              {
                id: scannedClient.id,
                nombre: titularFullName,
                telefono: scannedClient.telefono || '',
                folio: scannedBenefit?.folio || `VA-JUNTOS-${todayCompact}-${scannedClient.id.slice(0, 5).toUpperCase()}`,
                coins: juntosCoins * (1 + safeMinors),
                sales: titularTodaySales?.qualifyingSales || [],
                primarySaleId: titularTodaySales?.primarySaleId || '',
              },
            ]
          : [
              {
                id: scannedClient.id,
                nombre: titularFullName,
                telefono: scannedClient.telefono || '',
                folio: scannedBenefit?.folio || `VA-JUNTOS-${todayCompact}-${scannedClient.id.slice(0, 5).toUpperCase()}`,
                coins: juntosCoins,
                sales: titularTodaySales?.qualifyingSales || [],
                primarySaleId: titularTodaySales?.primarySaleId || '',
              },
              ...juntosCompanions.map(c => ({
                id: c.id,
                nombre: c.nombre,
                telefono: c.telefono || '',
                folio: c.folio || `VA-JUNTOS-${todayCompact}-${c.id.slice(0, 5).toUpperCase()}`,
                coins: juntosCoins,
                sales: c.todaySales?.qualifyingSales || [],
                primarySaleId: c.todaySales?.primarySaleId || '',
              })),
            ];

      await runTransaction(db, async (tx) => {
        // 1. TODAS LAS LECTURAS PRIMERO (clientes, canjes_beneficios, ventas)
        const clientRefs = participants.map(p => doc(db, 'clientes', p.id));
        const clientSnaps = await Promise.all(clientRefs.map(r => tx.get(r)));

        const grpRefs = participants.map(p => doc(db, 'canjes_beneficios', `VA-JUNTOS-GRP-${todayStr}-${p.id}`));
        const grpSnaps = await Promise.all(grpRefs.map(r => tx.get(r)));

        const uniqueOrigFolios = Array.from(new Set(participants.map(p => p.folio).filter(Boolean)));
        const origFolioRefs = uniqueOrigFolios.map(f => doc(db, 'canjes_beneficios', f));
        const origFolioSnaps = await Promise.all(origFolioRefs.map(r => tx.get(r)));

        const allSaleRefsMap = new Map<string, any>();
        for (const p of participants) {
          for (const s of p.sales) {
            if (s.saleId && !allSaleRefsMap.has(s.saleId)) {
              allSaleRefsMap.set(s.saleId, doc(db, 'ventas', s.saleId));
            }
          }
        }
        const uniqueSaleIds = Array.from(allSaleRefsMap.keys());
        const saleSnapsArr = await Promise.all(uniqueSaleIds.map(id => tx.get(allSaleRefsMap.get(id))));
        const saleSnapsById = new Map<string, any>();
        uniqueSaleIds.forEach((id, idx) => saleSnapsById.set(id, saleSnapsArr[idx]));

        // 2. VALIDACIONES DENTRO DE TRANSACCIÓN
        if (uniqueSaleIds.length === 0) {
          throw new Error('No se encontraron ventas pagadas calificables hoy para acreditar este beneficio.');
        }

        for (let i = 0; i < participants.length; i++) {
          const p = participants[i];
          const cSnap = clientSnaps[i];
          if (!cSnap.exists()) {
            throw new Error(`El cliente "${p.nombre}" no existe en la base de datos.`);
          }
          const cData = cSnap.data() || {};
          if (isSameJuntosPeriod(cData.ultimo_canje_juntos_fecha, todayStr, juntosConfig.limite_frecuencia)) {
            throw new Error(`"${p.nombre}" ya recibió el beneficio "Juntos es Mejor" en este periodo.`);
          }
          const gData = grpSnaps[i].exists() ? grpSnaps[i].data() : null;
          if (gData && (gData.estado === 'canjeado' || gData.recompensaAcreditada === true)) {
            throw new Error(`El registro grupal de "${p.nombre}" ya fue acreditado anteriormente.`);
          }
        }

        for (const oSnap of origFolioSnaps) {
          if (oSnap.exists() && oSnap.data()?.estado === 'canjeado') {
            throw new Error(`El folio "${oSnap.id}" ya fue canjeado anteriormente.`);
          }
        }

        for (const sId of uniqueSaleIds) {
          const sSnap = saleSnapsById.get(sId);
          if (!sSnap?.exists()) {
            throw new Error('Una de las ventas del día ya no se encuentra disponible.');
          }
          const sData = sSnap.data() || {};
          const stLower = String(sData.status || '').toLowerCase();
          if (stLower === 'cancelled' || stLower === 'cancelada' || stLower === 'eliminada' || sData.pago_estado === 'Cancelado') {
            throw new Error('Una de las ventas de hoy fue cancelada.');
          }
          if (sData.lealtad_aplicada?.is_juntos_applied === true) {
            throw new Error('Una de las ventas seleccionadas ya acreditó un canje de "Juntos es Mejor".');
          }
        }

        // 3. TODAS LAS ESCRITURAS DESPUÉS DE LECTURAS
        const resolvedJuntosMode = mode === 'minors' ? 'minors_post_paid' : 'companions_post_paid';
        const primaryPayerIdx = participants.findIndex(m => m.sales.length > 0 && Boolean(m.primarySaleId));
        const fallbackPrimarySaleId = primaryPayerIdx >= 0 ? participants[primaryPayerIdx].primarySaleId : null;

        for (let i = 0; i < participants.length; i++) {
          const p = participants[i];
          const cData = clientSnaps[i].data() || {};
          const prevCoins = Number(
            cData.alfaCoins ?? cData.alfa_coins ?? cData.puntosLealtad ?? cData.puntos_lealtad ?? cData.puntos ?? 0
          );
          const currStamps = Number(cData.cortes_acumulados ?? cData.cortesAcumulados ?? 0);
          const rewardId = `reward_juntos_${Date.now()}_${i}`;

          tx.update(clientRefs[i], {
            puntos: increment(p.coins),
            alfaCoins: increment(p.coins),
            alfa_coins: increment(p.coins),
            puntosLealtad: increment(p.coins),
            puntos_lealtad: increment(p.coins),
            ultimo_canje_juntos_fecha: todayStr,
            actualizado_en: serverTimestamp(),
            recompensa_pendiente: {
              id: rewardId,
              tipo_recompensa: 'juntos_es_mejor',
              sello_agregado: false,
              sellos_ganados: 0,
              sellos_anteriores: currStamps,
              sellos_actuales: currStamps,
              meta_sellos: targetStamps,
              corte_gratis_desbloqueado: Boolean(cData.corte_gratis_disponible),
              coins_ganadas: p.coins,
              coins_anteriores: prevCoins,
              coins_actuales: prevCoins + p.coins,
              fecha: nowIso,
            },
          });

          const grpDocId = `VA-JUNTOS-GRP-${todayStr}-${p.id}`;
          const canonicalFolio = p.folio || grpDocId;
          const baseCanjePayload = {
            benefitId: 'juntos_es_mejor',
            benefitTitle: 'JUNTOS ES MEJOR',
            isJuntosBenefit: true,
            juntosMode: resolvedJuntosMode,
            grupoId: groupId,
            grupoMiembros: participants.map(m => ({ id: m.id, nombre: m.nombre })),
            clienteId: p.id,
            clienteNombre: p.nombre,
            telefono: p.telefono,
            grupoTitularId: scannedClient.id,
            grupoTitularNombre: titularFullName,
            fechaStr: todayStr,
            fecha_canje_dia: todayStr,
            anio: new Date().getFullYear(),
            estado: 'canjeado',
            pagado: true,
            utilizado_en_venta: true,
            recompensaAcreditada: true,
            rewardCoins: p.coins,
            minorsCount: mode === 'minors' ? safeMinors : 0,
            ventaId: p.primarySaleId || fallbackPrimarySaleId || null,
            canjeadoEn: serverTimestamp(),
            fechaCanje: serverTimestamp(),
            sucursal: 'Sombrerete',
          };

          // Registrar UN SOLO documento canónico en canjes_beneficios por participante (su folio QR),
          // eliminando cualquier documento temporal VA-JUNTOS-GRP-* o VA-JUNTOS-WAIT-* previo para evitar duplicados.
          tx.set(doc(db, 'canjes_beneficios', canonicalFolio), { folio: canonicalFolio, ...baseCanjePayload }, { merge: true });
          if (grpSnaps[i].exists() && grpDocId !== canonicalFolio) {
            tx.delete(grpRefs[i]);
          }
          tx.delete(doc(db, 'canjes_beneficios', `VA-JUNTOS-WAIT-${todayStr}-${p.id}`));

          const unlinkedCompanionsAwarded =
            i === primaryPayerIdx && mode === 'companions'
              ? participants
                  .filter((comp, idx) => idx !== primaryPayerIdx && comp.sales.length === 0)
                  .map(comp => ({
                    id: comp.id,
                    coins: comp.coins,
                    folio: comp.folio || `VA-JUNTOS-GRP-${todayStr}-${comp.id}`,
                  }))
              : [];

          for (const s of p.sales) {
            const sSnap = saleSnapsById.get(s.saleId);
            const prevLoyalty = sSnap?.data()?.lealtad_aplicada || {};
            const isPrimary = s.saleId === p.primarySaleId;
            tx.update(allSaleRefsMap.get(s.saleId), {
              beneficio_aplicado: 'JUNTOS ES MEJOR',
              beneficio_folio: canonicalFolio,
              lealtad_aplicada: {
                ...prevLoyalty,
                is_juntos_applied: true,
                juntos_mode: resolvedJuntosMode,
                beneficio_folio: canonicalFolio,
                prev_ultimo_canje_juntos_fecha: String(cData.ultimo_canje_juntos_fecha || ''),
                juntos_titular_coins_awarded: isPrimary ? p.coins : 0,
                ...(isPrimary && unlinkedCompanionsAwarded.length > 0
                  ? { juntos_companions_awarded: unlinkedCompanionsAwarded }
                  : {}),
              },
            });
          }
        }
      });

      const totalAwarded = participants.reduce((acc, p) => acc + p.coins, 0);
      playBeep(true);
      setJuntosCompletedSummary({
        coinsPerPerson: juntosCoins,
        totalCoins: totalAwarded,
        mode,
        members: participants.map(p => ({ nombre: p.nombre, coins: p.coins })),
      });
      toast({
        title: '🪙 ¡Juntos es Mejor Acreditado!',
        description:
          mode === 'minors'
            ? `Se abonaron +${totalAwarded} Alfa Coins a ${titularFullName} (Titular + ${safeMinors} menor(es)).`
            : `Se abonaron +${juntosCoins} Alfa Coins a cada cuenta (${participants.map(p => p.nombre).join(', ')}).`,
      });
    } catch (err: any) {
      console.error('Error acreditando Juntos es Mejor post-pago:', err);
      playBeep(false);
      toast({
        variant: 'destructive',
        title: 'No se pudo acreditar',
        description: err.message || 'Ocurrió un error validando las ventas.',
      });
    } finally {
      setIsRedeemingBenefit(false);
    }
  };

  // Acción: Aplicar "Juntos es Mejor" en modalidad Menores de Edad (Sin App) y abrir Caja
  const handleApplyJuntosMinors = () => {
    if (!scannedBenefit || !scannedClient || scannedBenefit.isBlocked) return;
    const safeMinors = Math.max(1, juntosMinorsCount);
    const totalParticipants = 1 + safeMinors;
    const juntosCoins = Number(juntosConfig.coins_por_persona) || JUNTOS_REWARD_COINS_PER_PERSON;
    const juntosUnitMin = getJuntosUnitMinPrice();
    const totalCoins = juntosCoins * totalParticipants;
    const minPurchaseAmount = juntosUnitMin * totalParticipants;

    onOpenChange(false);
    const juntosPayload = {
      ...scannedBenefit,
      isJuntosBenefit: true,
      benefitId: 'juntos_es_mejor',
      benefitTitle: 'JUNTOS ES MEJOR',
      juntosMode: 'minors',
      minorsCount: safeMinors,
      companionsWithApp: [],
      rewardCoins: totalCoins,
      minPurchase: minPurchaseAmount,
    };
    const preloadedItems = buildPreloadedItemsFromRes(todayReservation);
    document.dispatchEvent(
      new CustomEvent(fromCashbox ? 'apply-qr-to-sale' : 'new-sale', {
        detail: fromCashbox
          ? { client: scannedClient, benefitRedeemed: juntosPayload }
          : {
              client: scannedClient,
              benefitRedeemed: juntosPayload,
              items: preloadedItems,
              reservationId: todayReservation?.id || undefined,
              anticipoPagado: todayReservation?.anticipoPagado || 0,
            },
      })
    );
  };

  // Acción: Aplicar "Juntos es Mejor" en modalidad Acompañantes con App (1 Ticket, Tickets Separados/Mixto o Solo Vincular)
  const handleApplyJuntosCompanions = async (
    action: 'single_ticket' | 'separate_tickets_cashbox' | 'link_only'
  ) => {
    if (!scannedBenefit || !scannedClient || scannedBenefit.isBlocked || !db) return;
    if (juntosCompanions.length === 0) {
      toast({
        variant: 'destructive',
        title: 'Escanea al acompañante',
        description: 'Primero debes escanear el código QR de al menos 1 acompañante con la aplicación.',
      });
      return;
    }

    setIsRedeemingBenefit(true);
    try {
      const todayStr = format(new Date(), 'yyyy-MM-dd');
      const todayCompact = format(new Date(), 'yyyyMMdd');
      const titularFullName = `${scannedClient.nombre} ${scannedClient.apellido || ''}`.trim();
      const groupId = `VA-JUNTOS-GRP-${todayStr}-${scannedClient.id}`;
      const separateTickets = action !== 'single_ticket';

      const allGroupMembers = [
        {
          id: scannedClient.id,
          nombre: titularFullName,
          telefono: scannedClient.telefono || '',
          folio: scannedBenefit?.folio || `VA-JUNTOS-${todayCompact}-${scannedClient.id.slice(0, 5).toUpperCase()}`,
          hasPaidQualifying: Boolean(titularTodaySales?.meetsIndividualMin),
          primarySaleId: titularTodaySales?.primarySaleId || null,
          todayReservation,
          clientObj: scannedClient,
        },
        ...juntosCompanions.map(c => ({
          id: c.id,
          nombre: c.nombre,
          telefono: c.telefono || '',
          folio: c.folio || `VA-JUNTOS-${todayCompact}-${c.id.slice(0, 5).toUpperCase()}`,
          hasPaidQualifying: Boolean(c.todaySales?.meetsIndividualMin),
          primarySaleId: c.todaySales?.primarySaleId || null,
          todayReservation: c.todayReservation || null,
          clientObj: c.clientObj || ({ id: c.id, nombre: c.nombre, telefono: c.telefono } as Client),
        })),
      ];

      const juntosCoins = Number(juntosConfig.coins_por_persona) || JUNTOS_REWARD_COINS_PER_PERSON;
      const juntosUnitMin = getJuntosUnitMinPrice();

      if (separateTickets) {
        // Guardar autorización de grupo pre-verificada para TODOS (incluyendo quién ya pagó hoy en escenario mixto)
        await Promise.all(
          allGroupMembers.map(member => {
            const docId = `VA-JUNTOS-GRP-${todayStr}-${member.id}`;
            return setDoc(
              doc(db, 'canjes_beneficios', docId),
              {
                folio: docId,
                originalFolio: member.folio || docId,
                grupoId: groupId,
                grupoMiembros: allGroupMembers.map(m => ({ id: m.id, nombre: m.nombre })),
                benefitId: 'juntos_es_mejor',
                benefitTitle: 'JUNTOS ES MEJOR',
                isJuntosBenefit: true,
                juntosMode: 'companions_separate_tickets',
                clienteId: member.id,
                clienteNombre: member.nombre,
                telefono: member.telefono || '',
                grupoTitularId: scannedClient.id,
                grupoTitularNombre: titularFullName,
                fechaStr: todayStr,
                anio: new Date().getFullYear(),
                estado: 'pendiente_cobro_grupo',
                pagado: member.hasPaidQualifying,
                utilizado_en_venta: member.hasPaidQualifying,
                ...(member.primarySaleId ? { ventaId: member.primarySaleId } : {}),
                recompensaAcreditada: false,
                rewardCoins: juntosCoins,
                creadoEn: serverTimestamp(),
                sucursal: 'Sombrerete',
              },
              { merge: true }
            );
          })
        );

        if (action === 'link_only') {
          playBeep(true);
          toast({
            title: '🤝 Grupo Vinculado para Hoy',
            description: `${allGroupMembers.map(m => m.nombre).join(' + ')} quedaron vinculados. Cuando completen sus pagos en Caja recibirán +${juntosCoins} Alfa Coins c/u.`,
          });
          await Promise.all(
        allGroupMembers.map(member =>
          deleteDoc(doc(db, 'canjes_beneficios', `VA-JUNTOS-WAIT-${todayStr}-${member.id}`)).catch(() => {})
        )
      );

      onOpenChange(false);
          return;
        }
      }

      // Elegir cliente objetivo para abrir Caja:
      // En tickets separados / mixto, abrir directamente con el primer integrante pendiente de cobro
      const targetMemberToCharge = separateTickets
        ? allGroupMembers.find(m => !m.hasPaidQualifying) || allGroupMembers[0]
        : allGroupMembers[0];

      const totalParticipantsInTicket = separateTickets ? 1 : allGroupMembers.length;

      if (separateTickets) {
        const alreadyPaidNames = allGroupMembers.filter(m => m.hasPaidQualifying).map(m => m.nombre);
        toast({
          title: '✓ Grupo Vinculado para Cobro Separado',
          description:
            alreadyPaidNames.length > 0
              ? `${alreadyPaidNames.join(', ')} ya pagó hoy. Al cobrar ahora a ${targetMemberToCharge.nombre} se acreditarán los +${juntosCoins} Alfa Coins a todos.`
              : `Cobra a ${targetMemberToCharge.nombre} y después al siguiente integrante. Los +${juntosCoins} Alfa Coins de cada uno se acreditarán al pagar todos hoy.`,
        });
      }

      await Promise.all(
        allGroupMembers.map(member =>
          deleteDoc(doc(db, 'canjes_beneficios', `VA-JUNTOS-WAIT-${todayStr}-${member.id}`)).catch(() => {})
        )
      );

      onOpenChange(false);
      const juntosCompanionsPayload = {
        ...scannedBenefit,
        folio: separateTickets ? `VA-JUNTOS-GRP-${todayStr}-${targetMemberToCharge.id}` : scannedBenefit.folio,
        isJuntosBenefit: true,
        benefitId: 'juntos_es_mejor',
        benefitTitle: 'JUNTOS ES MEJOR',
        juntosMode: separateTickets ? 'companions_separate_tickets' : 'companions_single_ticket',
        juntosGroupId: separateTickets ? groupId : undefined,
        minorsCount: 0,
        companions: separateTickets
          ? allGroupMembers.map(m => ({ id: m.id, name: m.nombre }))
          : juntosCompanions.map(c => ({ id: c.id, name: c.nombre, folio: c.folio })),
        companionsWithApp: juntosCompanions,
        rewardCoins: juntosCoins * totalParticipantsInTicket,
        minPurchase: juntosUnitMin * totalParticipantsInTicket,
      };
      const targetRes = targetMemberToCharge.todayReservation;
      const preloadedItems = buildPreloadedItemsFromRes(targetRes);

      document.dispatchEvent(
        new CustomEvent(fromCashbox ? 'apply-qr-to-sale' : 'new-sale', {
          detail: fromCashbox
            ? { client: targetMemberToCharge.clientObj, benefitRedeemed: juntosCompanionsPayload }
            : {
                client: targetMemberToCharge.clientObj,
                benefitRedeemed: juntosCompanionsPayload,
                items: preloadedItems,
                reservationId: targetRes?.id || undefined,
                anticipoPagado: targetRes?.anticipoPagado || 0,
              },
        })
      );
    } catch (err: any) {
      toast({
        variant: 'destructive',
        title: 'Error al vincular acompañantes',
        description: err.message,
      });
    } finally {
      setIsRedeemingBenefit(false);
    }
  };

  // Acción: Guardar al Cliente 1 en lista de espera del día ("Escanear más tarde")
  const handleSaveJuntosForLater = async () => {
    if (!scannedClient || !db) return;
    setIsRedeemingBenefit(true);
    try {
      const todayStr = format(new Date(), 'yyyy-MM-dd');
      const todayCompact = format(new Date(), 'yyyyMMdd');
      const fullName = `${scannedClient.nombre} ${scannedClient.apellido || ''}`.trim();
      const waitDocId = `VA-JUNTOS-WAIT-${todayStr}-${scannedClient.id}`;
      const origFolio =
        scannedBenefit?.folio || `VA-JUNTOS-${todayCompact}-${scannedClient.id.slice(0, 5).toUpperCase()}`;

      await setDoc(doc(db, 'canjes_beneficios', waitDocId), {
        folio: waitDocId,
        originalFolio: origFolio,
        benefitId: 'juntos_es_mejor',
        benefitTitle: 'JUNTOS ES MEJOR',
        isJuntosBenefit: true,
        clienteId: scannedClient.id,
        clienteNombre: fullName,
        numeroCliente: scannedClient.numero_cliente || null,
        telefono: scannedClient.telefono || '',
        fotoUrl:
          scannedClient.fotoUrl ||
          scannedClient.avatarUrl ||
          (scannedClient as any).foto_perfil_url ||
          null,
        fechaStr: todayStr,
        estado: 'esperando_acompanante',
        pagado: Boolean(titularTodaySales?.meetsIndividualMin),
        montoPagadoHoy: Number(titularTodaySales?.totalQualifyingMoney || 0),
        companions: juntosCompanions.map(c => ({
          id: c.id,
          nombre: c.nombre,
          telefono: c.telefono || '',
          folio: c.folio || '',
        })),
        creadoEn: serverTimestamp(),
      });

      playBeep(true);
      toast({
        title: '⏳ Guardado en espera para más tarde',
        description:
          juntosCompanions.length > 0
            ? `${fullName} + ${juntosCompanions.length} acompañante(s) quedaron en espera para asociar al siguiente integrante.`
            : `${fullName} quedó en espera. Cuando llegue o termine su acompañante, podrás asociarlos fácilmente.`,
      });
      onOpenChange(false);
    } catch (err: any) {
      toast({
        variant: 'destructive',
        title: 'No se pudo guardar en espera',
        description: err.message || 'Intenta nuevamente.',
      });
    } finally {
      setIsRedeemingBenefit(false);
    }
  };

  // Acción: Asociar un cliente (y sus acompañantes previos si aplica) que estaba en espera hoy con el cliente actual
  const handleAssociateWaitingClient = async (waitingItem: {
    docId: string;
    clienteId: string;
    clienteNombre: string;
    telefono?: string;
    originalFolio?: string;
    companions?: Array<{ id: string; nombre: string; telefono?: string; folio?: string }>;
  }) => {
    if (!db || !scannedClient || isAssociatingWaiting) return;
    if (waitingItem.clienteId === scannedClient.id) return;
    if (juntosCompanions.some(c => c.id === waitingItem.clienteId)) {
      toast({
        variant: 'destructive',
        title: 'Acompañante ya agregado',
        description: `${waitingItem.clienteNombre} ya forma parte de este grupo.`,
      });
      return;
    }

    setIsAssociatingWaiting(waitingItem.docId);
    try {
      const activeJuntosCfg = juntosConfigRef.current;
      const unitMin = getJuntosUnitMinPrice(activeJuntosCfg);
      const todayStr = format(new Date(), 'yyyy-MM-dd');
      const todayCompact = format(new Date(), 'yyyyMMdd');

      const candidatesToLink = [
        {
          id: waitingItem.clienteId,
          nombre: waitingItem.clienteNombre,
          telefono: waitingItem.telefono || '',
          folio: waitingItem.originalFolio || '',
        },
        ...((Array.isArray(waitingItem.companions) ? waitingItem.companions : []).filter(
          c => c.id && c.id !== scannedClient.id && !juntosCompanions.some(existing => existing.id === c.id)
        )),
      ];

      const resolvedNewCompanions: Array<{
        id: string;
        nombre: string;
        telefono?: string;
        folio?: string;
        todaySales?: ClientTodayJuntosStatus | null;
        todayReservation?: any | null;
        clientObj?: Client;
      }> = [];

      for (const cand of candidatesToLink) {
        const { client: waitClient, unpaidRes: waitUnpaidRes } = await findClientAndTodayReservations({
          clientId: cand.id,
        });
        if (!waitClient) {
          throw new Error(`No se encontró al cliente "${cand.nombre}".`);
        }

        const periodCheck = await checkClientJuntosPeriodUsed(
          waitClient.id,
          (waitClient as any).ultimo_canje_juntos_fecha,
          activeJuntosCfg
        );
        if (periodCheck.used) {
          throw new Error(
            `${waitClient.nombre} ya utilizó "Juntos es Mejor" ${periodCheck.freqLabel}${periodCheck.usedDate ? ` (${periodCheck.usedDate})` : ''}.`
          );
        }

        const waitSales = await fetchClientTodayJuntosSales(waitClient.id, unitMin);
        const waitFullName = `${waitClient.nombre} ${waitClient.apellido || ''}`.trim();

        resolvedNewCompanions.push({
          id: waitClient.id,
          nombre: waitFullName,
          telefono: waitClient.telefono || cand.telefono || '',
          folio: cand.folio || `VA-JUNTOS-${todayCompact}-${waitClient.id.slice(0, 5).toUpperCase()}`,
          todaySales: waitSales,
          todayReservation: waitUnpaidRes,
          clientObj: waitClient,
        });
      }

      setJuntosCompanions(prev => [
        ...prev,
        ...resolvedNewCompanions.filter(rc => !prev.some(p => p.id === rc.id)),
      ]);
      setMoreCompanionsChoice('unknown');

      await Promise.all([
        deleteDoc(doc(db, 'canjes_beneficios', waitingItem.docId)).catch(() => {}),
        deleteDoc(doc(db, 'canjes_beneficios', `VA-JUNTOS-WAIT-${todayStr}-${scannedClient.id}`)).catch(() => {}),
      ]);

      playBeep(true);
      toast({
        title: '✓ Grupo Asociado',
        description: `${resolvedNewCompanions.map(c => c.nombre).join(' + ')} y ${scannedClient.nombre} quedaron asociados.`,
      });
    } catch (err: any) {
      playBeep(false);
      toast({
        variant: 'destructive',
        title: 'No se pudo asociar',
        description: err.message || 'Error asociando cliente en espera.',
      });
    } finally {
      setIsAssociatingWaiting(null);
    }
  };

  // Acción: Retomar un cliente en espera desde el inicio del Lector QR para escanear a su acompañante
  const handleResumeWaitingClientInScanner = async (waitingItem: {
    docId: string;
    clienteId: string;
    clienteNombre: string;
    originalFolio?: string;
    companions?: Array<{ id: string; nombre: string; telefono?: string; folio?: string }>;
  }) => {
    if (!db || isAssociatingWaiting) return;
    setIsAssociatingWaiting(waitingItem.docId);
    try {
      const { client: waitClient, unpaidRes: waitUnpaidRes } = await findClientAndTodayReservations({
        clientId: waitingItem.clienteId,
      });
      if (!waitClient) {
        throw new Error(`No se encontró al cliente "${waitingItem.clienteNombre}".`);
      }

      const activeJuntosCfg = juntosConfigRef.current;
      const unitMin = getJuntosUnitMinPrice(activeJuntosCfg);
      const [waitSales, periodCheck] = await Promise.all([
        fetchClientTodayJuntosSales(waitClient.id, unitMin),
        checkClientJuntosPeriodUsed(waitClient.id, (waitClient as any).ultimo_canje_juntos_fecha, activeJuntosCfg),
      ]);

      if (periodCheck.used) {
        await deleteDoc(doc(db, 'canjes_beneficios', waitingItem.docId)).catch(() => {});
        throw new Error(`${waitClient.nombre} ya utilizó "Juntos es Mejor" ${periodCheck.freqLabel}.`);
      }

      const todayCompact = format(new Date(), 'yyyyMMdd');
      const restoredCompanions: Array<{
        id: string;
        nombre: string;
        telefono?: string;
        folio?: string;
        todaySales?: ClientTodayJuntosStatus | null;
        todayReservation?: any | null;
        clientObj?: Client;
      }> = [];
      for (const comp of Array.isArray(waitingItem.companions) ? waitingItem.companions : []) {
        if (!comp.id) continue;
        const { client: cObj, unpaidRes: cRes } = await findClientAndTodayReservations({ clientId: comp.id });
        if (cObj) {
          const cSales = await fetchClientTodayJuntosSales(cObj.id, unitMin);
          restoredCompanions.push({
            id: cObj.id,
            nombre: `${cObj.nombre} ${cObj.apellido || ''}`.trim(),
            telefono: cObj.telefono || comp.telefono || '',
            folio: comp.folio || `VA-JUNTOS-${todayCompact}-${cObj.id.slice(0, 5).toUpperCase()}`,
            todaySales: cSales,
            todayReservation: cRes,
            clientObj: cObj,
          });
        }
      }

      const schedJuntos = validateJuntosSchedule(new Date(), undefined, activeJuntosCfg);
      const rewardCoinsCfg = Number(activeJuntosCfg.coins_por_persona) || JUNTOS_REWARD_COINS_PER_PERSON;

      setScannedClient(waitClient);
      setTodayReservation(waitUnpaidRes);
      setTitularTodaySales(waitSales);
      setJuntosCompanions(restoredCompanions);
      setMoreCompanionsChoice('unknown');
      setJuntosOption('companions_app');
      setScannedPromo(null);
      setScannedBenefit({
        folio: waitingItem.originalFolio || `VA-JUNTOS-${todayCompact}-${waitClient.id.slice(0, 5).toUpperCase()}`,
        clientId: waitClient.id,
        benefitId: 'juntos_es_mejor',
        benefitTitle: 'JUNTOS ES MEJOR',
        isJuntosBenefit: true,
        discount: 0,
        rewardCoins: rewardCoinsCfg,
        isScheduleValid: schedJuntos.isValid,
        scheduleWarning: !schedJuntos.isValid ? schedJuntos.reason : undefined,
        minorsCount: 0,
      });
      setIsScanningCompanion(true);
      setActiveTab('camera');
    } catch (err: any) {
      playBeep(false);
      toast({
        variant: 'destructive',
        title: 'No se pudo retomar',
        description: err.message || 'Error al cargar cliente en espera.',
      });
    } finally {
      setIsAssociatingWaiting(null);
    }
  };

  // Acción: Descartar manualmente un cliente en espera
  const handleRemoveWaitingClient = async (waitingDocId: string) => {
    if (!db) return;
    await deleteDoc(doc(db, 'canjes_beneficios', waitingDocId)).catch(() => {});
  };

  // Acción: Volver a escanear otro cliente
  const handleResetScanner = () => {
    isProcessingRef.current = false;
    lastScanLockRef.current = { text: '', ts: 0 };
    setScannedClient(null);
    setScannedPromo(null);
    setScannedBenefit(null);
    setSelectedBirthdayOptionId('');
    setTodayReservation(null);
    setJuntosOption(null);
    setJuntosMinorsCount(1);
    setJuntosCompanions([]);
    setMoreCompanionsChoice('unknown');
    setTitularTodaySales(null);
    setJuntosCompletedSummary(null);
    setIsScanningCompanion(false);
    setManualInput('');
    setBenefitPhonePart('');
    setBenefitSuffixPart('');
    setRefNamePart('');
    setRefSuffixPart('');
    setActiveTab('camera');
    setTimeout(() => {
      startCamera();
    }, 200);
  };

  const handleSegmentedPaste = (e: React.ClipboardEvent<HTMLInputElement>) => {
    const pasted = e.clipboardData.getData('text').trim().toUpperCase();
    const benefitMatch = pasted.match(/^(VA-(?:JUNTOS|CUMPLE|CORTE|REF|BNF|PASE))-([0-9A-Z]{4})-([0-9A-Z]{4,5})$/);
    if (benefitMatch) {
      e.preventDefault();
      setCodeEntryMode('beneficio');
      setBenefitPrefix(benefitMatch[1] as typeof benefitPrefix);
      setBenefitPhonePart(benefitMatch[2]);
      setBenefitSuffixPart(benefitMatch[3]);
      return;
    }
    const refMatch = pasted.match(/^ALFA-([A-Z0-9]+)-([A-Z0-9]{4})$/);
    if (refMatch) {
      e.preventDefault();
      setCodeEntryMode('referido');
      setRefNamePart(refMatch[1]);
      setRefSuffixPart(refMatch[2]);
    }
  };

  const renderCodeEntryBar = (autoFocusMain = false) => {
    const canSubmit =
      codeEntryMode === 'beneficio'
        ? Boolean(benefitPhonePart.trim().length >= 4 && benefitSuffixPart.trim().length >= 4)
        : codeEntryMode === 'referido'
        ? Boolean(refNamePart.trim() && refSuffixPart.trim().length >= 4)
        : Boolean(manualInput.trim());

    const handleSegmentedSubmit = (e: React.FormEvent) => {
      e.preventDefault();
      if (isProcessing) return;
      if (codeEntryMode === 'beneficio') {
        const phone = benefitPhonePart.trim();
        const suffix = benefitSuffixPart.trim().toUpperCase();
        if (phone && suffix) {
          handleScanText(`${benefitPrefix}-${phone}-${suffix}`);
        }
        return;
      }
      if (codeEntryMode === 'referido') {
        const name = refNamePart.trim().toUpperCase().replace(/\s+/g, '');
        const suffix = refSuffixPart.trim().toUpperCase();
        if (name && suffix) {
          handleScanText(`ALFA-${name}-${suffix}`);
        }
        return;
      }
      if (manualInput.trim()) {
        handleScanText(manualInput.trim());
      }
    };

    return (
      <div className="space-y-2">
        <div className="flex flex-wrap items-center gap-1 bg-[#0F172A] p-1 rounded-lg border border-white/10">
          <button
            type="button"
            onClick={() => setCodeEntryMode('beneficio')}
            className={cn(
              'flex-1 py-1 px-2 rounded-md text-[11px] font-semibold transition-colors whitespace-nowrap',
              codeEntryMode === 'beneficio'
                ? 'bg-[#202A49] text-[#C5A880] border border-[#C5A880]/40'
                : 'text-slate-400 hover:text-white border border-transparent'
            )}
          >
            Beneficio (VA-...)
          </button>
          <button
            type="button"
            onClick={() => setCodeEntryMode('referido')}
            className={cn(
              'flex-1 py-1 px-2 rounded-md text-[11px] font-semibold transition-colors whitespace-nowrap',
              codeEntryMode === 'referido'
                ? 'bg-[#202A49] text-[#C5A880] border border-[#C5A880]/40'
                : 'text-slate-400 hover:text-white border border-transparent'
            )}
          >
            Referido (ALFA-...)
          </button>
          <button
            type="button"
            onClick={() => setCodeEntryMode('libre')}
            className={cn(
              'flex-1 py-1 px-2 rounded-md text-[11px] font-semibold transition-colors whitespace-nowrap',
              codeEntryMode === 'libre'
                ? 'bg-[#202A49] text-[#C5A880] border border-[#C5A880]/40'
                : 'text-slate-400 hover:text-white border border-transparent'
            )}
          >
            Tel / # / Pistola
          </button>
        </div>

        <form onSubmit={handleSegmentedSubmit} className="flex flex-col sm:flex-row gap-2">
          {codeEntryMode === 'beneficio' && (
            <div className="flex items-center gap-1 flex-1 min-w-0">
              <select
                value={benefitPrefix}
                onChange={e => setBenefitPrefix(e.target.value as typeof benefitPrefix)}
                aria-label="Prefijo de beneficio"
                className="h-10 rounded-md bg-[#161E35] border border-white/20 text-[#C5A880] font-semibold text-xs px-2 focus:outline-none focus:border-blue-500 shrink-0"
              >
                <option value="VA-JUNTOS">VA-JUNTOS</option>
                <option value="VA-CUMPLE">VA-CUMPLE</option>
                <option value="VA-CORTE">VA-CORTE</option>
                <option value="VA-PASE">VA-PASE</option>
                <option value="VA-REF">VA-REF</option>
                <option value="VA-BNF">VA-BNF</option>
              </select>
              <span className="text-slate-400 font-bold select-none shrink-0">-</span>
              <Input
                autoFocus={autoFocusMain}
                value={benefitPhonePart}
                onPaste={handleSegmentedPaste}
                onChange={e => {
                  const clean = e.target.value.replace(/\D/g, '').slice(0, 4);
                  setBenefitPhonePart(clean);
                  if (clean.length === 4) {
                    benefitSuffixInputRef.current?.focus();
                  }
                }}
                inputMode="numeric"
                maxLength={4}
                placeholder="6820"
                aria-label="Últimos 4 dígitos de teléfono"
                className="bg-[#161E35] border-white/20 text-white placeholder:text-slate-500 text-xs sm:text-sm h-10 text-center tracking-wider font-semibold w-20 shrink-0"
              />
              <span className="text-slate-400 font-bold select-none shrink-0">-</span>
              <Input
                ref={benefitSuffixInputRef}
                value={benefitSuffixPart}
                onPaste={handleSegmentedPaste}
                onChange={e => {
                  const clean = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 5);
                  setBenefitSuffixPart(clean);
                }}
                maxLength={5}
                placeholder="9914"
                aria-label="Folio del código"
                className="bg-[#161E35] border-white/20 text-white placeholder:text-slate-500 text-xs sm:text-sm h-10 text-center tracking-wider font-semibold flex-1 min-w-[74px]"
              />
            </div>
          )}

          {codeEntryMode === 'referido' && (
            <div className="flex items-center gap-1 flex-1 min-w-0">
              <span className="h-10 px-2.5 rounded-md bg-[#0F172A] border border-white/20 text-[#C5A880] font-bold text-xs flex items-center select-none shrink-0">
                ALFA
              </span>
              <span className="text-slate-400 font-bold select-none shrink-0">-</span>
              <Input
                autoFocus={autoFocusMain}
                value={refNamePart}
                onPaste={handleSegmentedPaste}
                onChange={e => {
                  const clean = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 20);
                  setRefNamePart(clean);
                }}
                placeholder="CARLOS"
                aria-label="Nombre del referido"
                className="bg-[#161E35] border-white/20 text-white placeholder:text-slate-500 text-xs sm:text-sm h-10 font-semibold flex-1 min-w-[90px]"
              />
              <span className="text-slate-400 font-bold select-none shrink-0">-</span>
              <Input
                ref={refSuffixInputRef}
                value={refSuffixPart}
                onPaste={handleSegmentedPaste}
                onChange={e => {
                  const clean = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4);
                  setRefSuffixPart(clean);
                }}
                maxLength={4}
                placeholder="4567"
                aria-label="Últimos 4 caracteres del referido"
                className="bg-[#161E35] border-white/20 text-white placeholder:text-slate-500 text-xs sm:text-sm h-10 text-center tracking-wider font-semibold w-20 shrink-0"
              />
            </div>
          )}

          {codeEntryMode === 'libre' && (
            <Input
              autoFocus={autoFocusMain}
              value={manualInput}
              onChange={e => setManualInput(e.target.value)}
              placeholder="Teléfono (10 dígitos), # cliente o código..."
              className="bg-[#161E35] border-white/20 text-white placeholder:text-gray-400 text-xs sm:text-sm h-10 flex-1"
            />
          )}

          <Button
            type="submit"
            disabled={!canSubmit || isProcessing}
            className="bg-[#C5A880] hover:bg-[#b0936b] text-black font-bold text-xs h-10 px-4 shrink-0 shadow-md"
          >
            {isProcessing ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Buscar'}
          </Button>
        </form>
      </div>
    );
  };

  const clientStamps = Number(scannedClient?.cortes_acumulados || 0);
  const totalSlots = targetStamps;
  const requiredPaidStampsForGoal = Math.max(1, targetStamps === 10 ? 9 : targetStamps);
  const freeCutAvailable = Boolean(scannedClient?.corte_gratis_disponible || clientStamps >= requiredPaidStampsForGoal);
  const canRedeemFreeCutToday = freeCutAvailable && decimaConfig.activo !== false && decimaDayOk && decimaApptOk;
  const freeCutTodayBlockedReason = !freeCutAvailable
    ? ''
    : decimaConfig.activo === false
    ? 'Beneficio pausado temporalmente.'
    : !decimaDayOk
    ? `Canje válido únicamente ${formatJuntosDaysEs(allowedDecimaDays)}.`
    : !decimaApptOk
    ? 'Requiere cita previa agendada para hoy.'
    : '';
  const decimaCoveragePreview =
    decimaConfig.cobertura_tipo === 'monto_fijo' && Number(decimaConfig.cobertura_monto || 0) > 0
      ? Number(decimaConfig.cobertura_monto)
      : currentHaircutPrice;

  const isBenefitDecimoCorte = Boolean(
    scannedBenefit &&
      !scannedBenefit.isBlocked &&
      (scannedBenefit.benefitId === 'decimo_corte' ||
        scannedBenefit.benefitId === 'corte_gratis' ||
        String(scannedBenefit.folio || '').startsWith('VA-CORTE-'))
  );
  const isFreeCutRedemptionView = Boolean(
    !isScanningCompanion &&
      ((isBenefitDecimoCorte && !scannedBenefit?.isRedeemed) ||
        (fromCashbox && Boolean(scannedClient) && canRedeemFreeCutToday && !scannedBenefit))
  );
  const isJuntosRedemptionView = Boolean(
    !isScanningCompanion && scannedBenefit?.isJuntosBenefit && !scannedBenefit?.isRedeemed
  );

  return (
    <>
      <Dialog open={isOpen} onOpenChange={onOpenChange}>
        <DialogContent className="w-[96vw] sm:max-w-3xl lg:max-w-4xl bg-[#0F172A] border-2 border-blue-500 rounded-2xl text-white shadow-[0_10px_30px_rgba(59,130,246,0.18)] p-0 overflow-hidden z-[200]" overlayClassName="z-[190]">
          {/* Header */}
          <DialogHeader className="bg-gradient-to-r from-[#10172b] via-[#1c2847] to-[#12192d] px-4 py-3 sm:px-5 sm:py-3.5 border-b border-blue-500/30 relative overflow-hidden">
            {/* Haz de luz animado sutil */}
            <div className="header-light-beam" aria-hidden="true" />

            <div className="relative z-10 flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                {isFreeCutRedemptionView ? (
                  <Scissors className="h-4 w-4 text-[#C5A880] shrink-0" />
                ) : isJuntosRedemptionView ? (
                  <Users className="h-4 w-4 text-[#C5A880] shrink-0" />
                ) : (
                  <QrCode className="h-4 w-4 text-[#C5A880] shrink-0" />
                )}
                <div>
                  <DialogTitle className="text-sm sm:text-base font-bold text-white tracking-wide flex items-center gap-2 leading-tight">
                    {isFreeCutRedemptionView
                      ? 'DÉCIMO CORTE GRATIS'
                      : isJuntosRedemptionView
                      ? 'JUNTOS ES MEJOR'
                      : 'Lector QR • VATOS ALFA'}
                  </DialogTitle>
                  <DialogDescription className="text-[11px] text-[#C5A880]/90">
                    {isFreeCutRedemptionView
                      ? 'Confirmación de canje de cortesía en caja'
                      : isJuntosRedemptionView
                      ? `+${Number(juntosConfig.coins_por_persona) || JUNTOS_REWARD_COINS_PER_PERSON} Alfa Coins c/u • ${formatJuntosDaysEs(juntosConfig.dias_semana)} ${formatJuntosHour12(juntosConfig.hora_inicio)} a ${formatJuntosHour12(juntosConfig.hora_fin)}`
                      : 'Escanea el Pase Alfa o cupón del cliente desde su app móvil'}
                  </DialogDescription>
                </div>
              </div>
            </div>
          </DialogHeader>

          <div className="p-3.5 sm:p-4 space-y-3 max-h-[84dvh] overflow-y-auto scrollbar-thin">
            {/* VISTA SIMPLIFICADA: DÉCIMO CORTE GRATIS (SOLO CLIENTE + EQUIVALENCIA + APLICAR) */}
            {isFreeCutRedemptionView && (
              <div className="space-y-4 animate-in fade-in zoom-in-95 duration-200">
                <div className="bg-[#161E35] border border-[#C5A880]/40 rounded-2xl p-5 shadow-lg space-y-4">
                  {/* Nombre del cliente */}
                  <div className="flex items-center gap-3.5">
                    <Avatar className="h-12 w-12 border-2 border-[#C5A880] shadow-md shrink-0">
                      <AvatarImage
                        src={scannedClient?.fotoUrl || scannedClient?.avatarUrl || (scannedClient as any)?.foto_perfil_url}
                        alt={scannedClient?.nombre || scannedBenefit?.clientName || 'Cliente'}
                        className="object-cover"
                      />
                      <AvatarFallback className="text-base font-bold bg-[#202A49] text-[#C5A880]">
                        {(scannedClient?.nombre || scannedBenefit?.clientName || 'C').charAt(0)}
                        {scannedClient?.apellido?.charAt(0) || ''}
                      </AvatarFallback>
                    </Avatar>
                    <div className="min-w-0">
                      <p className="text-[11px] uppercase tracking-wider font-semibold text-slate-400">
                        Cliente
                      </p>
                      <h3 className="text-base font-bold text-white truncate">
                        {scannedClient
                          ? `${scannedClient.nombre} ${scannedClient.apellido || ''}`.trim()
                          : (scannedBenefit?.clientName || 'Cliente Verificado')}
                      </h3>
                    </div>
                  </div>

                  {/* Equivalencia del canje */}
                  <div className="p-3.5 rounded-xl bg-[#0F172A]/85 border border-[#C5A880]/35 flex items-start gap-3">
                    <Sparkles className="h-5 w-5 text-[#C5A880] shrink-0 mt-0.5" />
                    <div className="space-y-0.5">
                      <p className="text-[11px] uppercase tracking-wider font-semibold text-slate-400">
                        Equivalencia del canje
                      </p>
                      <p className="text-sm font-bold text-[#C5A880]">
                        Décimo Corte Gratis
                      </p>
                      <p className="text-xs text-slate-300">
                        Cubre {decimaConfig.cobertura_tipo === 'monto_fijo' ? `hasta $${formatMoney(decimaCoveragePreview)} MXN` : `el 100% del Corte de cabello ($${formatMoney(decimaCoveragePreview)} MXN)`}.
                      </p>
                    </div>
                  </div>

                  <Button
                    type="button"
                    disabled={isRedeemingBenefit}
                    onClick={() => (scannedBenefit ? handleRedeemBenefit(true) : handleOpenInCashbox(true))}
                    className="w-full bg-[#C5A880] hover:bg-[#b0936b] text-black font-bold text-xs h-10 shadow-md"
                  >
                    {isRedeemingBenefit ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin mr-1.5" />
                    ) : (
                      <Scissors className="h-4 w-4 mr-1.5" />
                    )}
                    Aplicar en Caja
                  </Button>
                </div>

                <div className="pt-1 text-center">
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={handleResetScanner}
                    className="text-xs text-gray-400 hover:text-white"
                  >
                    <RotateCcw className="h-3.5 w-3.5 mr-1" />
                    Escanear otro código
                  </Button>
                </div>
              </div>
            )}

            {/* VISTA SIMPLIFICADA: JUNTOS ES MEJOR */}
            {isJuntosRedemptionView && (() => {
              const juntosCoins = Number(juntosConfig.coins_por_persona) || JUNTOS_REWARD_COINS_PER_PERSON;
              const unitMinPrice = getJuntosUnitMinPrice();
              const titularFullName = scannedClient
                ? `${scannedClient.nombre} ${scannedClient.apellido || ''}`.trim()
                : (scannedBenefit?.clientName || 'Cliente');

              // Caso 1: Beneficio acreditado con éxito en este flujo (post-pago)
              if (juntosCompletedSummary) {
                return (
                  <div className="space-y-4 animate-in fade-in zoom-in-95 duration-200">
                    <div className="bg-[#161E35] border-2 border-blue-500/60 rounded-2xl p-5 shadow-lg space-y-4">
                      <div className="flex items-center gap-3">
                        <CheckCircle2 className="h-6 w-6 text-blue-400 shrink-0" />
                        <div>
                          <h3 className="text-base font-bold text-white">Beneficio Acreditado en Cuentas</h3>
                          <p className="text-xs text-slate-300">
                            Se abonaron +{juntosCompletedSummary.totalCoins} Alfa Coins en total.
                          </p>
                        </div>
                      </div>

                      <div className="space-y-1.5">
                        {juntosCompletedSummary.members.map((m, idx) => (
                          <div
                            key={`${m.nombre}-${idx}`}
                            className="p-2.5 rounded-xl bg-[#0F172A] border border-white/10 flex items-center justify-between text-xs"
                          >
                            <span className="text-white font-semibold truncate">{m.nombre}</span>
                            <span className="text-[#C5A880] font-bold font-sans shrink-0">
                              +{m.coins} Alfa Coins
                            </span>
                          </div>
                        ))}
                      </div>

                      <div className="grid grid-cols-2 gap-2 pt-1">
                        <Button
                          type="button"
                          variant="outline"
                          onClick={handleResetScanner}
                          className="bg-transparent border-white/20 text-slate-200 hover:bg-white/10 text-xs h-10"
                        >
                          <RotateCcw className="h-3.5 w-3.5 mr-1.5 text-slate-400" />
                          Escanear otro código
                        </Button>
                        <Button
                          type="button"
                          variant="alfa"
                          onClick={() => onOpenChange(false)}
                          className="text-xs h-10 text-white"
                        >
                          Cerrar
                        </Button>
                      </div>
                    </div>
                  </div>
                );
              }

              // Caso 2: Beneficio bloqueado por horario, día, firma o límite de frecuencia
              if (scannedBenefit?.isBlocked) {
                return (
                  <div className="space-y-4 animate-in fade-in zoom-in-95 duration-200">
                    <div className="bg-[#161E35] border border-red-500/40 rounded-2xl p-5 shadow-lg space-y-4">
                      {scannedClient && (
                        <div className="flex items-center gap-3">
                          <Avatar className="h-11 w-11 border border-[#C5A880]/60 shrink-0">
                            <AvatarImage
                              src={scannedClient.fotoUrl || scannedClient.avatarUrl || (scannedClient as any)?.foto_perfil_url}
                              alt={titularFullName}
                              className="object-cover"
                            />
                            <AvatarFallback className="text-sm font-bold bg-[#202A49] text-[#C5A880]">
                              {scannedClient.nombre?.charAt(0)}
                              {scannedClient.apellido?.charAt(0) || ''}
                            </AvatarFallback>
                          </Avatar>
                          <div className="min-w-0">
                            <p className="text-[11px] uppercase tracking-wider font-semibold text-slate-400">Titular</p>
                            <h3 className="text-sm font-bold text-white truncate">{titularFullName}</h3>
                          </div>
                        </div>
                      )}

                      <div className="p-3.5 rounded-xl bg-red-500/15 border border-red-500/40 text-red-200 space-y-1">
                        <span className="font-bold text-red-400 flex items-center gap-1.5 text-xs uppercase tracking-wide">
                          <AlertCircle className="h-4 w-4 text-red-400 shrink-0" />
                          Canje Denegado
                        </span>
                        <p className="text-xs text-red-100 leading-relaxed">{scannedBenefit.blockReason}</p>
                      </div>

                      <Button
                        type="button"
                        variant="outline"
                        onClick={handleResetScanner}
                        className="w-full bg-transparent border-white/20 text-slate-200 hover:bg-white/10 text-xs h-10"
                      >
                        <RotateCcw className="h-3.5 w-3.5 mr-1.5 text-slate-400" />
                        Escanear otro código
                      </Button>
                    </div>
                  </div>
                );
              }

              // Caso 3: Beneficio válido — Flujo simplificado con soporte Pre-Pago, Al Llegar, Post-Pago y Mixto
              const safeMinors = Math.max(1, juntosMinorsCount);
              const minorsTotalParticipants = 1 + safeMinors;
              const minorsReqAmount = unitMinPrice * minorsTotalParticipants;
              const minorsTotalCoins = juntosCoins * minorsTotalParticipants;
              const titularPaidMinorsCover = Boolean(
                titularTodaySales &&
                  titularTodaySales.totalQualifyingMoney >= minorsReqAmount &&
                  titularTodaySales.totalQualifyingServices >= minorsTotalParticipants
              );

              const groupSize = 1 + juntosCompanions.length;
              const groupMinTotal = unitMinPrice * groupSize;
              const titularPaidOk = Boolean(titularTodaySales?.meetsIndividualMin);
              const groupMembersStatus = [
                {
                  id: scannedClient?.id || '',
                  nombre: titularFullName,
                  isTitular: true,
                  todaySales: titularTodaySales,
                  hasPaidIndividual: titularPaidOk,
                },
                ...juntosCompanions.map(c => ({
                  id: c.id,
                  nombre: c.nombre,
                  isTitular: false,
                  todaySales: c.todaySales || null,
                  hasPaidIndividual: Boolean(c.todaySales?.meetsIndividualMin),
                })),
              ];

              const unpaidMembers = groupMembersStatus.filter(m => !m.hasPaidIndividual);
              const allPaidSeparately = juntosCompanions.length > 0 && unpaidMembers.length === 0;
              const singleTicketPayer =
                juntosCompanions.length > 0 && !allPaidSeparately
                  ? groupMembersStatus.find(
                      m =>
                        m.todaySales &&
                        m.todaySales.totalQualifyingMoney >= groupMinTotal &&
                        m.todaySales.totalQualifyingServices >= groupSize
                    ) || null
                  : null;
              const allGroupPaid = allPaidSeparately || Boolean(singleTicketPayer);
              const hasMixedPayments = !allGroupPaid && unpaidMembers.length < groupMembersStatus.length;

              return (
                <div className="space-y-3.5 animate-in fade-in zoom-in-95 duration-200">
                  {/* Tarjeta compacta del Titular */}
                  <div className="bg-[#161E35] border border-white/15 rounded-2xl p-3.5 space-y-2">
                    <div className="flex items-center justify-between gap-2.5">
                      <div className="flex items-center gap-3 min-w-0">
                        <Avatar className="h-11 w-11 border-2 border-[#C5A880] shrink-0">
                          <AvatarImage
                            src={scannedClient?.fotoUrl || scannedClient?.avatarUrl || (scannedClient as any)?.foto_perfil_url}
                            alt={titularFullName}
                            className="object-cover"
                          />
                          <AvatarFallback className="text-sm font-bold bg-[#202A49] text-[#C5A880]">
                            {(scannedClient?.nombre || 'C').charAt(0)}
                            {scannedClient?.apellido?.charAt(0) || ''}
                          </AvatarFallback>
                        </Avatar>
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <h3 className="text-sm font-bold text-white truncate">{titularFullName}</h3>
                            {scannedClient?.numero_cliente && (
                              <span className="text-[11px] font-medium text-[#C5A880]">
                                #{scannedClient.numero_cliente}
                              </span>
                            )}
                          </div>
                          <p className="text-[11px] text-slate-400 truncate">
                            Folio: <span className="font-mono">{scannedBenefit?.folio}</span>
                          </p>
                        </div>
                      </div>

                      {titularTodaySales?.meetsIndividualMin ? (
                        <Badge className="bg-blue-500/15 text-blue-300 border-blue-500/40 text-[11px] font-semibold font-sans shrink-0">
                          ✓ Pagó hoy ${formatMoney(titularTodaySales.totalQualifyingMoney)}
                        </Badge>
                      ) : todayReservation ? (
                        <Badge className="bg-[#202A49] text-slate-200 border-blue-500/30 text-[11px] font-medium font-sans shrink-0">
                          Cita hoy {todayReservation.hora_inicio || ''}
                        </Badge>
                      ) : (
                        <Badge className="bg-white/5 text-slate-300 border-white/15 text-[11px] font-medium font-sans shrink-0">
                          Pendiente de cobro
                        </Badge>
                      )}
                    </div>

                    {titularTodaySales?.ineligibleSalesNote && (
                      <p className="text-[11px] text-slate-400 border-t border-white/10 pt-1.5">
                        Nota: {titularTodaySales.ineligibleSalesNote}
                      </p>
                    )}
                  </div>

                  {/* Selector limpio de Modalidad */}
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => setJuntosOption('companions_app')}
                      className={cn(
                        'p-3 rounded-xl border text-left transition-all flex flex-col gap-1',
                        juntosOption === 'companions_app'
                          ? 'bg-[#202A49] border-2 border-blue-500 shadow-md'
                          : 'bg-[#161E35] border-white/15 hover:border-blue-400/60'
                      )}
                    >
                      <div className="flex items-center justify-between gap-1">
                        <span className="text-xs font-bold text-white flex items-center gap-1.5">
                          <Smartphone className="h-4 w-4 text-blue-400 shrink-0" />
                          Amigos / Familia (App)
                        </span>
                        {juntosOption === 'companions_app' && (
                          <CheckCircle2 className="h-4 w-4 text-blue-400 shrink-0" />
                        )}
                      </div>
                      <span className="text-[11px] text-slate-300 leading-tight font-sans">
                        +{juntosCoins} Alfa Coins a la cuenta de cada uno.
                      </span>
                    </button>

                    <button
                      type="button"
                      onClick={() => setJuntosOption('minors')}
                      className={cn(
                        'p-3 rounded-xl border text-left transition-all flex flex-col gap-1',
                        juntosOption === 'minors'
                          ? 'bg-[#202A49] border-2 border-blue-500 shadow-md'
                          : 'bg-[#161E35] border-white/15 hover:border-blue-400/60'
                      )}
                    >
                      <div className="flex items-center justify-between gap-1">
                        <span className="text-xs font-bold text-white flex items-center gap-1.5">
                          <Users className="h-4 w-4 text-[#C5A880] shrink-0" />
                          Hijos menores (sin App)
                        </span>
                        {juntosOption === 'minors' && (
                          <CheckCircle2 className="h-4 w-4 text-blue-400 shrink-0" />
                        )}
                      </div>
                      <span className="text-[11px] text-slate-300 leading-tight font-sans">
                        +{juntosCoins} Alfa Coins por hijo directo al titular.
                      </span>
                    </button>
                  </div>

                  {/* Opción A: Amigos / Familia con App */}
                  {juntosOption === 'companions_app' && (
                    <div className="p-3.5 rounded-xl bg-[#161E35] border border-blue-500/40 space-y-3 animate-in fade-in duration-150">
                      <div className="space-y-1.5">
                        <p className="text-[11px] font-semibold text-slate-400 uppercase tracking-wide">
                          Integrantes del grupo
                        </p>

                        {groupMembersStatus.map((member, idx) => (
                          <div
                            key={member.id || idx}
                            className="p-2.5 rounded-lg bg-[#0F172A] border border-white/10 flex items-center justify-between gap-2 text-xs"
                          >
                            <div className="min-w-0">
                              <p className="text-white font-semibold truncate">
                                {idx + 1}. {member.nombre} {member.isTitular ? '(Titular)' : ''}
                              </p>
                              <p
                                className={cn(
                                  'text-[11px] font-sans',
                                  member.hasPaidIndividual ? 'text-blue-400' : 'text-slate-400'
                                )}
                              >
                                {member.hasPaidIndividual
                                  ? `✓ Pagó hoy $${formatMoney(member.todaySales?.totalQualifyingMoney || 0)} MXN`
                                  : 'Por cobrar'}
                              </p>
                              {!member.hasPaidIndividual && !member.isTitular && member.todaySales?.ineligibleSalesNote && (
                                <p className="text-[10px] text-slate-400">{member.todaySales.ineligibleSalesNote}</p>
                              )}
                            </div>

                            <div className="flex items-center gap-2 shrink-0">
                              <span className="text-[#C5A880] font-bold font-sans">+{juntosCoins} Coins</span>
                              {!member.isTitular && (
                                <button
                                  type="button"
                                  onClick={() => setJuntosCompanions(prev => prev.filter(c => c.id !== member.id))}
                                  className="text-slate-400 hover:text-red-400 p-1 transition-colors"
                                  title="Quitar acompañante"
                                >
                                  <X className="h-3.5 w-3.5" />
                                </button>
                              )}
                            </div>
                          </div>
                        ))}
                      </div>

                      {juntosCompanions.length === 0 ? (
                        <>
                          <Button
                            type="button"
                            variant="outline"
                            onClick={() => {
                              setIsScanningCompanion(true);
                              setActiveTab('camera');
                            }}
                            className="w-full bg-transparent border-blue-500/50 text-blue-300 hover:bg-blue-500/15 text-xs font-semibold h-9"
                          >
                            <QrCode className="h-4 w-4 mr-1.5 text-blue-400" />
                            Escanear QR del Acompañante
                          </Button>

                          <Button
                            type="button"
                            variant="outline"
                            disabled={isRedeemingBenefit}
                            onClick={handleSaveJuntosForLater}
                            className="w-full bg-transparent border-white/20 text-slate-200 hover:bg-white/10 text-xs font-medium h-9"
                          >
                            {isRedeemingBenefit ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin mr-1.5" />
                            ) : (
                              <Clock className="h-3.5 w-3.5 mr-1.5 text-slate-300" />
                            )}
                            Escanear más tarde
                          </Button>
                        </>
                      ) : (
                        <div className="pt-2 border-t border-white/10 space-y-2">
                          <div className="flex items-center justify-between gap-2">
                            <p className="text-xs font-semibold text-white">
                              ¿Viene otro acompañante?
                            </p>
                            <span className="text-[11px] text-slate-400">
                              {groupSize} en grupo
                            </span>
                          </div>
                          <div className="grid grid-cols-2 gap-2">
                            <Button
                              type="button"
                              variant="outline"
                              disabled={isRedeemingBenefit}
                              onClick={() => setMoreCompanionsChoice('yes')}
                              className={`h-9 text-xs font-semibold ${
                                moreCompanionsChoice === 'yes'
                                  ? 'bg-blue-500/20 border-blue-500 text-blue-200'
                                  : 'bg-transparent border-white/20 text-slate-200 hover:bg-white/10'
                              }`}
                            >
                              Sí, viene otro
                            </Button>
                            <Button
                              type="button"
                              variant={allGroupPaid ? 'alfa' : 'outline'}
                              disabled={isRedeemingBenefit}
                              onClick={() => {
                                if (allGroupPaid) {
                                  handleCreditJuntosPostPayment('companions');
                                } else {
                                  setMoreCompanionsChoice('no');
                                }
                              }}
                              className={`h-9 text-xs font-semibold ${
                                allGroupPaid
                                  ? 'text-white'
                                  : moreCompanionsChoice === 'no'
                                  ? 'bg-blue-500/20 border-blue-500 text-blue-200'
                                  : 'bg-transparent border-white/20 text-slate-200 hover:bg-white/10'
                              }`}
                            >
                              {isRedeemingBenefit && allGroupPaid ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin mr-1.5" />
                              ) : null}
                              {allGroupPaid ? 'No, acreditar ahora' : 'No, ya somos todos'}
                            </Button>
                          </div>

                          {moreCompanionsChoice === 'yes' && (
                            <div className="pt-1.5 space-y-2">
                              <Button
                                type="button"
                                variant="outline"
                                onClick={() => {
                                  setIsScanningCompanion(true);
                                  setActiveTab('camera');
                                }}
                                className="w-full bg-transparent border-blue-500/50 text-blue-300 hover:bg-blue-500/15 text-xs font-semibold h-9"
                              >
                                <QrCode className="h-4 w-4 mr-1.5 text-blue-400" />
                                Escanear QR del siguiente acompañante
                              </Button>

                              <Button
                                type="button"
                                variant="outline"
                                disabled={isRedeemingBenefit}
                                onClick={handleSaveJuntosForLater}
                                className="w-full bg-transparent border-white/20 text-slate-200 hover:bg-white/10 text-xs font-medium h-9"
                              >
                                {isRedeemingBenefit ? (
                                  <Loader2 className="h-3.5 w-3.5 animate-spin mr-1.5" />
                                ) : (
                                  <Clock className="h-3.5 w-3.5 mr-1.5 text-slate-300" />
                                )}
                                Sigue en espera (Escanear más tarde)
                              </Button>
                            </div>
                          )}
                        </div>
                      )}

                      {(juntosCompanions.length === 0 || moreCompanionsChoice === 'yes') && (() => {
                        const availableWaitingClients = waitingJuntosClients.filter(
                          w =>
                            w.clienteId !== scannedClient?.id &&
                            !juntosCompanions.some(c => c.id === w.clienteId)
                        );
                        if (availableWaitingClients.length === 0) return null;
                        return (
                          <div className="pt-2 border-t border-white/10 space-y-2">
                            <p className="text-[11px] font-semibold text-slate-400 uppercase tracking-wide flex items-center gap-1.5">
                              <Clock className="h-3.5 w-3.5 text-blue-400 shrink-0" />
                              En espera para asociar hoy ({availableWaitingClients.length})
                            </p>
                            <div className="space-y-1.5">
                              {availableWaitingClients.map((w) => (
                                <div
                                  key={w.docId}
                                  className="p-2.5 rounded-lg bg-[#0F172A] border border-blue-500/35 flex items-center justify-between gap-2 text-xs"
                                >
                                  <div className="min-w-0">
                                    <p className="text-white font-semibold truncate">
                                      {w.clienteNombre}
                                      {w.numeroCliente ? (
                                        <span className="text-[#C5A880] ml-1.5 font-normal">#{w.numeroCliente}</span>
                                      ) : null}
                                      {Array.isArray(w.companions) && w.companions.length > 0 ? (
                                        <span className="text-blue-300 ml-1.5 font-normal text-[11px]">
                                          +{w.companions.length} acomp.
                                        </span>
                                      ) : null}
                                    </p>
                                    <p className={cn('text-[11px] font-sans', w.pagado ? 'text-blue-400' : 'text-slate-400')}>
                                      {w.pagado
                                        ? `✓ Pagó hoy $${formatMoney(w.montoPagadoHoy || 0)} MXN`
                                        : 'Por cobrar'}
                                    </p>
                                  </div>
                                  <div className="flex items-center gap-1.5 shrink-0">
                                    <Button
                                      type="button"
                                      size="sm"
                                      variant="alfa"
                                      disabled={isAssociatingWaiting === w.docId}
                                      onClick={() => handleAssociateWaitingClient(w)}
                                      className="h-7 px-3 text-[11px] font-bold text-white"
                                    >
                                      {isAssociatingWaiting === w.docId ? (
                                        <Loader2 className="h-3 w-3 animate-spin" />
                                      ) : (
                                        'Asociar'
                                      )}
                                    </Button>
                                    <button
                                      type="button"
                                      onClick={() => handleRemoveWaitingClient(w.docId)}
                                      className="text-slate-400 hover:text-red-400 p-1 transition-colors"
                                      title="Quitar de espera"
                                    >
                                      <X className="h-3.5 w-3.5" />
                                    </button>
                                  </div>
                                </div>
                              ))}
                            </div>
                          </div>
                        );
                      })()}

                      {juntosCompanions.length > 0 && moreCompanionsChoice === 'no' && (
                        <div className="pt-2.5 border-t border-white/10 space-y-2.5">
                          {allGroupPaid ? (
                            <>
                              <div className="p-2.5 rounded-lg bg-blue-500/15 border border-blue-500/40 text-xs text-blue-200 font-sans">
                                ✓ Pago verificado hoy para todos (
                                {singleTicketPayer
                                  ? `1 ticket de $${formatMoney(singleTicketPayer.todaySales?.totalQualifyingMoney || 0)} MXN`
                                  : `${groupSize} tickets individuales`}
                                ). Listos para recibir +{juntosCoins} Alfa Coins cada uno.
                              </div>
                              <Button
                                type="button"
                                variant="alfa"
                                disabled={isRedeemingBenefit}
                                onClick={() => handleCreditJuntosPostPayment('companions')}
                                className="w-full text-xs h-10 text-white"
                              >
                                {isRedeemingBenefit ? (
                                  <Loader2 className="h-4 w-4 animate-spin mr-1.5" />
                                ) : (
                                  <Coins className="h-4 w-4 mr-1.5 text-[#C5A880]" />
                                )}
                                Acreditar +{juntosCoins} Coins a c/u Ahora
                              </Button>
                            </>
                          ) : hasMixedPayments ? (
                            <>
                              <div className="p-2.5 rounded-lg bg-[#0F172A] border border-blue-500/30 text-xs text-slate-300 font-sans">
                                Falta cobrar a:{' '}
                                <strong className="text-white">
                                  {unpaidMembers.map(u => u.nombre).join(', ')}
                                </strong>
                                . Quien ya pagó quedará registrado automáticamente en el grupo.
                              </div>
                              <Button
                                type="button"
                                variant="alfa"
                                disabled={isRedeemingBenefit}
                                onClick={() => handleApplyJuntosCompanions('separate_tickets_cashbox')}
                                className="w-full text-xs h-10 text-white"
                              >
                                {isRedeemingBenefit ? (
                                  <Loader2 className="h-4 w-4 animate-spin mr-1.5" />
                                ) : (
                                  <CreditCard className="h-4 w-4 mr-1.5" />
                                )}
                                Vincular y Cobrar a {unpaidMembers[0]?.nombre}
                              </Button>
                              {!fromCashbox && (
                                <Button
                                  type="button"
                                  variant="outline"
                                  disabled={isRedeemingBenefit}
                                  onClick={() => handleApplyJuntosCompanions('link_only')}
                                  className="w-full bg-transparent border-white/20 text-slate-200 hover:bg-white/10 text-xs h-9"
                                >
                                  Solo Vincular (Cobrar después)
                                </Button>
                              )}
                            </>
                          ) : (
                            <>
                              <p className="text-[11px] text-slate-400 text-center">
                                ¿Cómo realizarán el cobro en recepción?
                              </p>
                              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                                <Button
                                  type="button"
                                  variant="alfa"
                                  disabled={isRedeemingBenefit}
                                  onClick={() => handleApplyJuntosCompanions('single_ticket')}
                                  className="text-xs h-10 text-white font-sans"
                                >
                                  <CreditCard className="h-4 w-4 mr-1.5" />
                                  1 Solo Ticket (${formatMoney(groupMinTotal)})
                                </Button>
                                <Button
                                  type="button"
                                  variant="outline"
                                  disabled={isRedeemingBenefit}
                                  onClick={() => handleApplyJuntosCompanions('separate_tickets_cashbox')}
                                  className="bg-transparent border-blue-500/60 text-blue-300 hover:bg-blue-500/15 font-bold text-xs h-10 font-sans"
                                >
                                  <Users className="h-4 w-4 mr-1.5 text-blue-400" />
                                  Tickets Separados (${formatMoney(unitMinPrice)} c/u)
                                </Button>
                              </div>
                              {!fromCashbox && (
                                <Button
                                  type="button"
                                  variant="outline"
                                  disabled={isRedeemingBenefit}
                                  onClick={() => handleApplyJuntosCompanions('link_only')}
                                  className="w-full bg-transparent border-white/20 text-slate-300 hover:bg-white/10 text-xs h-9"
                                >
                                  Solo Vincular al Llegar (Cobrar después)
                                </Button>
                              )}
                            </>
                          )}
                        </div>
                      )}
                    </div>
                  )}

                  {/* Opción B: Hijos Menores sin App */}
                  {juntosOption === 'minors' && (
                    <div className="p-3.5 rounded-xl bg-[#161E35] border border-white/15 space-y-3 animate-in fade-in duration-150">
                      <div className="flex items-center justify-between gap-2">
                        <div>
                          <p className="text-xs font-bold text-white">¿Cuántos hijos menores asisten?</p>
                          <p className="text-[11px] text-slate-400 font-sans">
                            +{juntosCoins} Alfa Coins por cada hijo (sin límite)
                          </p>
                        </div>

                        <div className="flex items-center gap-2 bg-[#0F172A] px-2.5 py-1.5 rounded-lg border border-white/15">
                          <button
                            type="button"
                            onClick={() => setJuntosMinorsCount(prev => Math.max(1, prev - 1))}
                            disabled={juntosMinorsCount <= 1}
                            className="text-slate-300 hover:text-white disabled:opacity-30 p-1 transition-colors"
                          >
                            <Minus className="h-4 w-4" />
                          </button>
                          <span className="text-sm font-bold text-white min-w-[24px] text-center font-sans">
                            {safeMinors}
                          </span>
                          <button
                            type="button"
                            onClick={() => setJuntosMinorsCount(prev => prev + 1)}
                            className="text-slate-300 hover:text-white p-1 transition-colors"
                          >
                            <Plus className="h-4 w-4" />
                          </button>
                        </div>
                      </div>

                      <div className="p-2.5 rounded-lg bg-[#0F172A]/90 border border-white/10 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1 text-xs font-sans">
                        <span className="text-slate-300">
                          Consumo mínimo ({minorsTotalParticipants} serv.):{' '}
                          <strong className="text-white font-semibold">${formatMoney(minorsReqAmount)} MXN</strong>
                        </span>
                        <span className="text-[#C5A880] font-bold">+{minorsTotalCoins} Alfa Coins</span>
                      </div>

                      {titularPaidMinorsCover ? (
                        <>
                          <div className="p-2.5 rounded-lg bg-blue-500/15 border border-blue-500/40 text-xs text-blue-200 font-sans">
                            ✓ Pago de ${formatMoney(titularTodaySales!.totalQualifyingMoney)} MXN ({titularTodaySales!.totalQualifyingServices} serv.) detectado hoy.
                          </div>
                          <Button
                            type="button"
                            variant="alfa"
                            disabled={isRedeemingBenefit}
                            onClick={() => handleCreditJuntosPostPayment('minors')}
                            className="w-full text-xs h-10 text-white"
                          >
                            {isRedeemingBenefit ? (
                              <Loader2 className="h-4 w-4 animate-spin mr-1.5" />
                            ) : (
                              <Coins className="h-4 w-4 mr-1.5 text-[#C5A880]" />
                            )}
                            Acreditar +{minorsTotalCoins} Alfa Coins Ahora
                          </Button>
                        </>
                      ) : (
                        <>
                          {titularTodaySales?.hasPaidToday && (
                            <p className="text-[11px] text-slate-400 font-sans">
                              Pagó hoy ${formatMoney(titularTodaySales.totalQualifyingMoney)} ({titularTodaySales.totalQualifyingServices} serv.) — para acreditar sin volver a cobrar se requieren ${formatMoney(minorsReqAmount)} ({minorsTotalParticipants} serv.).
                            </p>
                          )}
                          <Button
                            type="button"
                            variant="alfa"
                            onClick={handleApplyJuntosMinors}
                            className="w-full text-xs h-10 text-white"
                          >
                            <CreditCard className="h-4 w-4 mr-1.5" />
                            Aplicar con {safeMinors} {safeMinors === 1 ? 'Menor' : 'Menores'} en Caja
                          </Button>
                        </>
                      )}
                    </div>
                  )}

                  <div className="pt-1 text-center">
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={handleResetScanner}
                      className="text-xs text-slate-400 hover:text-white"
                    >
                      <RotateCcw className="h-3.5 w-3.5 mr-1 text-slate-400" />
                      Escanear otro código
                    </Button>
                  </div>
                </div>
              );
            })()}

            {/* VISTA 1: RESULTADO DE CLIENTE O BENEFICIO ESCANEADO */}
            {!isFreeCutRedemptionView && !isJuntosRedemptionView && !isScanningCompanion && (scannedClient || scannedBenefit) && (
              <div className="space-y-4 animate-in fade-in zoom-in-95 duration-200">
                {/* TARJETA DESTACADA DE BENEFICIO ESCANEADO */}
                {scannedBenefit && (
                  <div className="bg-gradient-to-r from-[#10172b] via-[#161E35] to-[#10172b] border-2 border-[#C5A880]/60 rounded-2xl p-4 shadow-xl relative overflow-hidden">
                    <div className="absolute top-0 right-0 w-32 h-32 bg-[#C5A880]/10 rounded-full blur-2xl pointer-events-none" />

                    <div className="flex items-start justify-between gap-3 relative z-10">
                      <div className="flex items-center gap-3">
                        <Gift className="h-6 w-6 text-[#C5A880] shrink-0" />
                        <div>
                          <div className="flex items-center gap-2">
                            <Badge className="bg-[#C5A880]/20 text-[#C5A880] border-[#C5A880]/50 text-[10px] font-bold">
                              BENEFICIO ALFA APP
                            </Badge>
                            {scannedBenefit.folio && (
                              <span className="text-[10px] text-gray-300 font-mono bg-black/40 px-1.5 py-0.5 rounded border border-white/10">
                                Folio: {scannedBenefit.folio}
                              </span>
                            )}
                          </div>
                          <h4 className="text-base font-bold text-white mt-1">
                            {scannedBenefit.benefitTitle || 'Beneficio Exclusivo'}
                          </h4>
                          {(scannedBenefit.clientName || scannedClient) && (
                            <p className="text-xs text-gray-300 mt-0.5">
                              Cliente:{' '}
                              <span className="text-white font-medium">
                                {scannedClient
                                  ? `${scannedClient.nombre} ${scannedClient.apellido || ''}`.trim()
                                  : scannedBenefit.clientName}
                              </span>
                              {scannedBenefit.phone && (
                                <span className="text-gray-400 ml-1">({scannedBenefit.phone})</span>
                              )}
                            </p>
                          )}
                          {scannedBenefit.descripcion && !scannedBenefit.isJuntosBenefit && (
                            <p className="text-xs text-slate-300 mt-1 leading-snug">
                              {scannedBenefit.descripcion}
                            </p>
                          )}
                          {scannedBenefit.fechaLimite && (
                            <div className="flex items-center gap-1.5 mt-1 text-[11px] text-slate-300">
                              <Calendar className="h-3 w-3 text-slate-400 shrink-0" />
                              <span>Vigencia: hasta {scannedBenefit.fechaLimite}</span>
                              {scannedBenefit.isExpired && (
                                <span className="text-[10px] font-bold text-red-400 bg-red-500/10 border border-red-500/30 px-1.5 py-0.5 rounded ml-1">
                                  Expirado
                                </span>
                              )}
                            </div>
                          )}
                        </div>
                      </div>

                      {scannedBenefit.isRedeemed ? (
                        <Badge className="bg-blue-500/20 text-blue-300 border-blue-500/40 text-xs px-2.5 py-1">
                          <CheckCircle2 className="h-3.5 w-3.5 mr-1 text-blue-400" />
                          Canjeado
                        </Badge>
                      ) : scannedBenefit.isBlocked ? (
                        <Badge className="bg-red-500/20 text-red-300 border-red-500/50 text-xs px-2.5 py-1">
                          <AlertCircle className="h-3.5 w-3.5 mr-1 text-red-400" />
                          Canje Bloqueado
                        </Badge>
                      ) : scannedBenefit.isExpired ? (
                        <Badge className="bg-red-500/20 text-red-300 border-red-500/40 text-xs px-2.5 py-1">
                          Expirado
                        </Badge>
                      ) : (
                        <Badge className="bg-[#C5A880]/20 text-[#C5A880] border-[#C5A880]/40 text-xs px-2.5 py-1 animate-pulse">
                          Listo para Canjear
                        </Badge>
                      )}
                    </div>

                    {/* Alerta de Rechazo si el beneficio está bloqueado */}
                    {scannedBenefit.isBlocked && (
                      <div className="mt-3 p-3.5 rounded-xl bg-red-500/15 border-2 border-red-500/50 text-red-200 space-y-1 relative z-10">
                        <span className="font-bold text-red-400 flex items-center gap-1.5 text-xs uppercase tracking-wide">
                          <AlertCircle className="h-4 w-4 shrink-0" /> Canje Denegado por el Sistema
                        </span>
                        <p className="text-xs text-red-100 font-medium leading-relaxed">
                          {scannedBenefit.blockReason}
                        </p>
                      </div>
                    )}

                    {/* Aviso y Selector de Regalo de Cumpleaños según Nivel */}
                    {scannedBenefit.birthdayNotice && !scannedBenefit.isBlocked && (
                      <div className="mt-3 p-3.5 rounded-xl bg-blue-500/15 border border-blue-500/40 text-blue-100 relative z-10 space-y-2.5">
                        <div className="flex items-start gap-2.5">
                          <Gift className="h-4 w-4 text-blue-400 shrink-0 mt-0.5" />
                          <div className="space-y-0.5 flex-1">
                            <p className="text-xs font-bold text-white">{scannedBenefit.birthdayNotice}</p>
                            <p className="text-[11px] text-blue-200 font-semibold">
                              Nivel actual: {scannedBenefit.birthdayTierName || scannedClientTier.tierName || 'Alfa Member'}
                            </p>
                          </div>
                        </div>

                        {Array.isArray(scannedBenefit.birthdayOptions) && scannedBenefit.birthdayOptions.length > 0 && (
                          <div className="space-y-1.5 pt-1 border-t border-blue-500/30">
                            <p className="text-[10px] font-bold uppercase tracking-wider text-blue-300">
                              {scannedBenefit.birthdayOptions.length > 1
                                ? 'Elige cuál regalo desea canjear el cliente:'
                                : 'Regalo de cumpleaños a aplicar:'}
                            </p>
                            <div className="space-y-1.5">
                              {scannedBenefit.birthdayOptions.map((opt: BirthdayGiftOption) => {
                                const isSel =
                                  (selectedBirthdayOptionId && selectedBirthdayOptionId === opt.id) ||
                                  (!selectedBirthdayOptionId && scannedBenefit.birthdayOptions[0]?.id === opt.id);
                                return (
                                  <button
                                    key={opt.id}
                                    type="button"
                                    onClick={() => setSelectedBirthdayOptionId(opt.id)}
                                    className={cn(
                                      'w-full text-left p-2.5 rounded-lg border transition-all flex items-start justify-between gap-2 cursor-pointer',
                                      isSel
                                        ? 'bg-blue-600/30 border-blue-400 text-white shadow-sm'
                                        : 'bg-[#0F172A]/70 border-white/10 text-slate-300 hover:border-blue-400/50'
                                    )}
                                  >
                                    <div className="space-y-0.5 min-w-0">
                                      <p className="text-xs font-bold leading-snug">{opt.titulo}</p>
                                      <p className="text-[10px] text-blue-200 leading-snug">
                                        {formatBirthdayOptionSummary(opt)}
                                      </p>
                                    </div>
                                    <span
                                      className={cn(
                                        'h-4 w-4 rounded-full border flex items-center justify-center shrink-0 mt-0.5',
                                        isSel ? 'border-blue-300 bg-blue-500 text-white' : 'border-slate-500'
                                      )}
                                    >
                                      {isSel && <CheckCircle2 className="h-3 w-3" />}
                                    </span>
                                  </button>
                                );
                              })}
                            </div>
                          </div>
                        )}
                      </div>
                    )}

                    {/* Aviso de Invitación de Amigo */}
                    {scannedBenefit.isReferralBenefit && !scannedBenefit.isBlocked && (() => {
                      const refPctShow = Number(scannedBenefit.discount ?? referralConfig.descuento_amigo_pct ?? REFERRAL_DISCOUNT_PERCENT);
                      const refCoinsShow = Number(scannedBenefit.rewardCoins ?? referralConfig.recompensa_anfitrion_coins ?? REFERRAL_HOST_REWARD_COINS);
                      const refBaseShow =
                        referralConfig.consumo_minimo_tipo === 'monto_fijo' && Number(referralConfig.consumo_minimo_monto || 0) > 0
                          ? Number(referralConfig.consumo_minimo_monto)
                          : currentHaircutPrice;
                      const refMinNetShow = Math.round(refBaseShow * (1 - refPctShow / 100) * 100) / 100;
                      return (
                        <div className="mt-3 p-3.5 rounded-xl bg-blue-500/15 border border-blue-500/40 text-blue-200 relative z-10 flex items-start gap-2.5">
                          <Users className="h-4 w-4 text-blue-400 shrink-0 mt-0.5" />
                          <div className="space-y-1">
                            <p className="text-xs font-bold text-blue-300">
                              {scannedBenefit.referrerName
                                ? `Anfitrión Verificado: ${scannedBenefit.referrerName}${scannedBenefit.referralCode ? ` (${scannedBenefit.referralCode})` : ''}`
                                : 'Invitación Amigo Alfa'}
                            </p>
                            <p className="text-[11px] text-[#C5A880] font-semibold">
                              🎁 Amigo Invitado (Cliente Nuevo): {refPctShow}% de Descuento automático en su primer servicio.
                            </p>
                            <p className="text-[10px] text-gray-300">
                              🪙 Recompensa al Anfitrión: Al cobrarse la primera visita de al menos ${formatMoney(refBaseShow)} MXN regular (${formatMoney(refMinNetShow)} MXN neto con desc.), su anfitrión recibirá {refCoinsShow} Alfa Coins y notificación en su App.
                            </p>
                          </div>
                        </div>
                      );
                    })()}

                    {/* Términos y Condiciones Oficiales del Beneficio */}
                    {scannedBenefit.terminos && !scannedBenefit.isJuntosBenefit && (
                      <div className="mt-3 p-3 rounded-xl bg-black/40 border border-[#C5A880]/30 text-xs space-y-1 relative z-10">
                        <span className="font-semibold text-[#C5A880] flex items-center gap-1.5 text-[11px] uppercase tracking-wide">
                          <FileText className="h-3.5 w-3.5" /> Términos y Condiciones del Beneficio
                        </span>
                        <p className="text-[11px] text-slate-300 leading-relaxed whitespace-pre-line font-normal">
                          {scannedBenefit.terminos}
                        </p>
                      </div>
                    )}

                    {!scannedBenefit.isRedeemed && !scannedBenefit.isBlocked && !scannedBenefit.isJuntosBenefit && (() => {
                      const activeBdayOpt: BirthdayGiftOption | undefined = scannedBenefit.isBirthdayBenefit
                        ? (scannedBenefit.birthdayOptions || []).find((o: any) => o.id === selectedBirthdayOptionId) ||
                          (scannedBenefit.birthdayOptions || [])[0]
                        : undefined;
                      const requiresCashboxDiscount = Boolean(
                        scannedBenefit.isBirthdayBenefit &&
                          activeBdayOpt &&
                          (activeBdayOpt.tipo === 'servicio_gratis' ||
                            activeBdayOpt.tipo === 'producto_gratis' ||
                            activeBdayOpt.tipo === 'descuento_servicio')
                      );
                      return (
                        <div className="mt-4 pt-3 border-t border-[#C5A880]/20 flex gap-2 relative z-10">
                          <Button
                            disabled={isRedeemingBenefit}
                            onClick={() => handleRedeemBenefit(true)}
                            className="flex-1 bg-[#C5A880] hover:bg-[#b0936b] text-black font-bold text-xs h-10 shadow-md"
                          >
                            {isRedeemingBenefit ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin mr-1.5" />
                            ) : (
                              <CreditCard className="h-4 w-4 mr-1.5" />
                            )}
                            Canjear y Aplicar en Caja
                          </Button>
                          {!requiresCashboxDiscount && (
                            <Button
                              variant="outline"
                              disabled={isRedeemingBenefit}
                              onClick={() => handleRedeemBenefit(false)}
                              className="border-[#C5A880]/40 text-[#C5A880] hover:bg-[#C5A880]/10 text-xs h-10 px-3"
                            >
                              <CheckCircle2 className="h-3.5 w-3.5 mr-1 text-blue-400" />
                              Solo Canjear
                            </Button>
                          )}
                        </div>
                      );
                    })()}

                    {scannedBenefit.isBlocked && (
                      <div className="mt-4 pt-3 border-t border-red-500/20 text-center relative z-10">
                        <p className="text-xs font-semibold text-red-300 bg-red-950/40 py-2 px-3 rounded-lg border border-red-500/30">
                          ⛔ Los botones de canje han sido bloqueados por las políticas de seguridad.
                        </p>
                      </div>
                    )}
                  </div>
                )}

                {/* Tarjeta de Identificación del Cliente */}
                {scannedClient && (
                  <>
                    <div className="bg-[#161E35] border border-[#C5A880]/30 rounded-2xl p-4 shadow-lg relative overflow-hidden">
                    <div className="absolute top-0 right-0 w-32 h-32 bg-[#C5A880]/5 rounded-full blur-2xl pointer-events-none" />

                    <div className="flex items-start gap-3.5">
                      <Avatar className="h-16 w-16 border-2 border-[#C5A880] shadow-md shrink-0">
                        <AvatarImage
                          src={scannedClient.fotoUrl || scannedClient.avatarUrl || (scannedClient as any).foto_perfil_url}
                          alt={scannedClient.nombre}
                          className="object-cover"
                        />
                        <AvatarFallback className="text-lg font-bold bg-[#202A49] text-[#C5A880]">
                          {scannedClient.nombre?.charAt(0)}
                          {scannedClient.apellido?.charAt(0)}
                        </AvatarFallback>
                      </Avatar>

                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <h3 className="text-base font-bold text-white truncate">
                            {scannedClient.nombre} {scannedClient.apellido || ''}
                          </h3>
                          {scannedClient.numero_cliente && (
                            <Badge variant="outline" className="text-[10px] border-[#C5A880]/50 text-[#C5A880] px-1.5 py-0">
                              #{scannedClient.numero_cliente}
                            </Badge>
                          )}
                        </div>

                        <div className="flex items-center gap-2 text-xs text-gray-300 mt-1">
                          <span>{canViewPhone ? (scannedClient.telefono || 'Sin teléfono') : '••••-••••'}</span>
                          {scannedClient.correo && (
                            <>
                              <span>&bull;</span>
                              <span className="truncate">{scannedClient.correo}</span>
                            </>
                          )}
                        </div>

                        {/* Nivel / Tier y AlfaCoins */}
                        <div className="mt-2 flex items-center gap-2 flex-wrap">
                          {scannedClientTier.activo && (
                            <Badge
                              className={cn(
                                'text-[10px] font-bold px-2 py-0.5 border',
                                scannedClientTier.tierId === 'vip' || scannedClientTier.tierId === 'gold'
                                  ? 'bg-[#C5A880]/20 text-[#C5A880] border-[#C5A880]/50'
                                  : 'bg-slate-700/50 text-slate-200 border-slate-600'
                              )}
                            >
                              {scannedClientTier.tierId === 'vip' ? (
                                <Crown className="h-3 w-3 mr-1 inline text-[#C5A880]" />
                              ) : (
                                <Award className="h-3 w-3 mr-1 inline text-[#C5A880]" />
                              )}
                              {scannedClientTier.tierName} ({scannedClientTier.cashbackPct}% Cashback)
                            </Badge>
                          )}

                          <Badge className="bg-[#C5A880]/10 border border-[#C5A880]/30 text-[#C5A880] text-[10px] font-bold px-2 py-0.5">
                            <Coins className="h-3 w-3 mr-1 inline text-[#C5A880]" />
                            {Number(scannedClient.alfaCoins ?? (scannedClient as any).alfa_coins ?? scannedClient.puntosLealtad ?? (scannedClient as any).puntos_lealtad ?? 0)} ALFA COINS
                          </Badge>

                          {isClientWithApp(scannedClient) && (
                            <Badge className="bg-blue-500/15 border border-blue-400/40 text-blue-300 text-[10px] font-bold px-2 py-0.5 font-sans">
                              <Wallet className="h-3 w-3 mr-1 inline text-blue-400" />
                              SALDO: ${formatMoney(getClientWalletBalance(scannedClient))} MXN
                            </Badge>
                          )}

                          <span className="text-[10px] text-slate-300 bg-black/30 px-2 py-0.5 rounded border border-white/10 font-sans">
                            {scannedClientTier.visitasHistoricas} visitas &bull; ${formatMoney(scannedClientTier.consumoHistorico)} MXN
                          </span>

                          {scannedClient.appVinculada && (
                            <span className="text-[10px] text-blue-400 font-semibold flex items-center">
                              <span className="h-1.5 w-1.5 rounded-full bg-blue-400 mr-1 animate-pulse" />
                              App Vinculada
                            </span>
                          )}
                        </div>
                      </div>
                    </div>

                    {/* Privilegios Activos + Tarjeta de Sellos en 2 columnas para tablet horizontal */}
                    <div className={cn(
                      "mt-3 pt-3 border-t border-[#C5A880]/20 grid grid-cols-1 gap-3 items-start",
                      scannedClientTier.activo && scannedClientTier.beneficios.length > 0 && "md:grid-cols-2"
                    )}>
                    {scannedClientTier.activo && scannedClientTier.beneficios.length > 0 && (
                      <div className="p-3 rounded-xl bg-[#0F172A]/85 border border-[#C5A880]/35 space-y-1.5">
                        <div className="flex items-center justify-between gap-2 flex-wrap">
                          <span className="text-[10px] font-bold uppercase tracking-wider text-[#C5A880] flex items-center gap-1.5">
                            <Crown className="h-3.5 w-3.5 text-[#C5A880]" />
                            Privilegios Activos • {scannedClientTier.tierName}
                          </span>
                          {scannedClientTier.productDiscountPct > 0 && (
                            <Badge className="bg-blue-500/20 text-blue-300 border-blue-500/40 text-[9px] font-bold px-1.5 py-0">
                              <Percent className="h-2.5 w-2.5 mr-0.5 inline" />
                              {scannedClientTier.productDiscountPct}% Desc. Productos
                            </Badge>
                          )}
                        </div>
                        <div className="space-y-0.5">
                          {scannedClientTier.beneficios.map((perk: string, idx: number) => (
                            <p key={idx} className="text-[11px] text-slate-200 leading-snug flex items-start gap-1.5">
                              <span className="text-[#C5A880] font-bold">✓</span>
                              <span>{perk}</span>
                            </p>
                          ))}
                        </div>
                      </div>
                    )}

                  {/* Pase Alfa: Tarjeta de Sellos Visual */}
                  <div className="p-3 rounded-xl bg-[#0F172A]/60 border border-white/10">
                    <div className="flex items-center justify-between mb-2">
                      <div className="flex items-center gap-1.5 text-xs font-bold text-[#C5A880]">
                        <Scissors className="h-3.5 w-3.5" />
                        <span>PASE ALFA (VISITAS)</span>
                      </div>
                      <span className="text-xs font-bold text-white">
                        {clientStamps} / {totalSlots} Sellos
                      </span>
                    </div>

                    {/* Grilla de Sellos */}
                    <div className="grid grid-cols-5 sm:grid-cols-10 gap-1.5 my-2">
                      {Array.from({ length: totalSlots }).map((_, idx) => {
                        const isFilled = idx < clientStamps;
                        const isLast = idx === totalSlots - 1;
                        return (
                          <div
                            key={idx}
                            className={cn(
                              'h-8 rounded-lg flex items-center justify-center border text-[11px] font-bold transition-all',
                              isFilled
                                ? isLast
                                  ? 'bg-[#C5A880] border-[#C5A880] text-black shadow-lg shadow-[#C5A880]/30'
                                  : 'bg-[#C5A880] border-[#C5A880] text-black shadow-sm'
                                : isLast
                                ? 'bg-[#C5A880]/10 border-dashed border-[#C5A880]/40 text-[#C5A880]'
                                : 'bg-[#0F172A] border-white/10 text-gray-500'
                            )}
                          >
                            {isFilled ? (
                              isLast ? (
                                <Sparkles className="h-4 w-4" />
                              ) : (
                                <CheckCircle2 className="h-3.5 w-3.5" />
                              )
                            ) : isLast ? (
                              <Scissors className="h-3.5 w-3.5" />
                            ) : (
                              idx + 1
                            )}
                          </div>
                        );
                      })}
                    </div>

                    {/* Banner si el corte gratis está listo */}
                    {freeCutAvailable ? (
                      <div className="mt-2 p-2.5 rounded-xl bg-gradient-to-r from-[#10172b] via-[#161E35] to-[#10172b] border border-[#C5A880]/50 flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <Sparkles className="h-4 w-4 text-[#C5A880] shrink-0" />
                          <div className="min-w-0">
                            <p className="text-xs font-bold text-[#C5A880]">¡{rewardName} Disponible!</p>
                            <p className="text-[10px] text-gray-300">
                              {canRedeemFreeCutToday
                                ? `El cliente completó sus ${requiredPaidStampsForGoal} sellos en la app.`
                                : `Disponible (${clientStamps}/${requiredPaidStampsForGoal}). ${freeCutTodayBlockedReason}`}
                            </p>
                          </div>
                        </div>
                        <Button
                          size="sm"
                          disabled={!canRedeemFreeCutToday}
                          onClick={() => handleOpenInCashbox(true)}
                          className="bg-[#C5A880] hover:bg-[#b0936b] text-black text-xs font-bold shadow-md disabled:opacity-45 shrink-0"
                        >
                          Aplicar Corte Gratis
                        </Button>
                      </div>
                    ) : (
                      <div className="mt-1.5 flex items-center justify-between text-[11px] text-gray-400">
                        <span>
                          Faltan {Math.max(0, requiredPaidStampsForGoal - clientStamps)} visitas para su corte de cortesía.
                        </span>
                      </div>
                    )}
                  </div>
                  </div>
                </div>

                {/* Saldo Pase Alfa (Monedero Prepago) */}
                {isClientWithApp(scannedClient) && (
                  <div className="bg-[#161E35] border border-blue-500/35 rounded-xl p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <Wallet className="h-4 w-4 text-[#C5A880] shrink-0" />
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-bold text-white">Saldo Pase Alfa</span>
                          <span className="text-xs font-bold text-blue-300 font-sans">
                            ${formatMoney(getClientWalletBalance(scannedClient))} MXN
                          </span>
                        </div>
                        <p className="text-[11px] text-slate-300 truncate">
                          Monedero prepago disponible para servicios y productos
                        </p>
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => setIsWalletTopupOpen(true)}
                        className="h-8 px-2.5 text-xs font-semibold border-blue-500/50 bg-blue-500/10 text-blue-200 hover:bg-blue-500/20 hover:text-white cursor-pointer"
                      >
                        <Plus className="h-3.5 w-3.5 mr-1 text-blue-300" />
                        Recargar Saldo
                      </Button>

                      {getClientWalletBalance(scannedClient) > 0 && (
                        <Button
                          type="button"
                          size="sm"
                          onClick={() => handleOpenInCashbox(false, true)}
                          className="h-8 px-2.5 text-xs font-bold bg-[#C5A880] hover:bg-[#b0936b] text-black cursor-pointer"
                        >
                          <Wallet className="h-3.5 w-3.5 mr-1" />
                          Cobrar con Saldo
                        </Button>
                      )}
                    </div>
                  </div>
                )}

                {/* Cita de hoy para Check-in */}
                {todayReservation && (
                  <div className="bg-[#1f2742] border border-blue-500/30 rounded-xl p-3 flex items-center justify-between">
                    <div className="flex items-center gap-2.5">
                      <div className="h-8 w-8 rounded-lg bg-blue-500/20 border border-blue-400/30 flex items-center justify-center text-blue-300">
                        <Clock className="h-4 w-4" />
                      </div>
                      <div>
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-bold text-white">Cita Hoy: {todayReservation.hora_inicio}</span>
                          <Badge
                            className={cn(
                              'text-[9px] px-1.5 py-0',
                              todayReservation.estado === 'Asiste'
                                ? 'bg-blue-600/30 text-blue-200 border-blue-400/40'
                                : 'bg-blue-500/20 text-blue-300 border-blue-500/40'
                            )}
                          >
                            {todayReservation.estado}
                          </Badge>
                        </div>
                        <p className="text-[11px] text-gray-300">
                          {todayReservation.servicio || 'Servicio General'} &bull; Barbero:{' '}
                          {todayReservation.profesional_nombre || todayReservation.barbero_nombre || 'Asignado'}
                        </p>
                      </div>
                    </div>

                    {todayReservation.estado !== 'Asiste' && (
                      <Button
                        size="sm"
                        disabled={isCheckingIn}
                        onClick={handleCheckIn}
                        className="bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold h-8"
                      >
                        {isCheckingIn ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : 'Confirmar Asiste'}
                      </Button>
                    )}
                  </div>
                )}

                {/* Acciones Rápidas: Solo cuando se abre desde la caja de ventas */}
                {fromCashbox && (
                  <Button
                    onClick={() => handleOpenInCashbox(false)}
                    className="w-full bg-[#C5A880] hover:bg-[#b0936b] text-black font-bold text-xs h-10 shadow-lg"
                  >
                    <CheckCircle2 className="h-4 w-4 mr-1.5" />
                    Aplicar en Caja
                  </Button>
                )}
                </>
                )}

                <div className="pt-2 text-center">
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={handleResetScanner}
                    className="text-xs text-gray-400 hover:text-white"
                  >
                    <RotateCcw className="h-3.5 w-3.5 mr-1" />
                    Escanear a otro cliente / código
                  </Button>
                </div>
              </div>
            )}

            {/* VISTA 2: RESULTADO DE PROMOCIÓN / CUPÓN ESCANEADO */}
            {scannedPromo && (
              <div className="space-y-4 animate-in fade-in zoom-in-95 duration-200">
                <div className="bg-[#161E35] border border-[#C5A880]/40 rounded-2xl p-5 shadow-lg text-center space-y-3">
                  <div className="mx-auto h-12 w-12 rounded-2xl bg-[#C5A880]/20 border border-[#C5A880]/50 flex items-center justify-center text-[#C5A880]">
                    <Tag className="h-6 w-6" />
                  </div>
                  <div>
                    <Badge className="bg-[#C5A880]/20 text-[#C5A880] border-[#C5A880]/40 text-xs font-bold px-3 py-1">
                      CÓDIGO: {scannedPromo.codigoDescuento}
                    </Badge>
                    <h3 className="text-lg font-bold text-white mt-2">{scannedPromo.titulo}</h3>
                    {scannedPromo.descripcion && (
                      <p className="text-xs text-gray-300 mt-1">{scannedPromo.descripcion}</p>
                    )}
                  </div>

                  <div className="pt-3 border-t border-white/10 flex gap-2">
                    <Button
                      onClick={() => {
                        onOpenChange(false);
                        document.dispatchEvent(
                          new CustomEvent(fromCashbox ? 'apply-qr-to-sale' : 'new-sale', {
                            detail: fromCashbox
                              ? { promoCode: scannedPromo.codigoDescuento, promoRedeemed: scannedPromo }
                              : { promoCode: scannedPromo.codigoDescuento, promoRedeemed: scannedPromo, items: [] },
                          })
                        );
                      }}
                      className="flex-1 bg-[#C5A880] hover:bg-[#b0936b] text-black font-bold text-xs h-10"
                    >
                      <CreditCard className="h-4 w-4 mr-1.5" />
                      {fromCashbox ? 'Aplicar en Caja' : 'Aplicar en Caja de Ventas'}
                    </Button>
                    <Button
                      variant="outline"
                      onClick={handleResetScanner}
                      className="border-white/20 text-gray-200 text-xs h-10"
                    >
                      Volver a escanear
                    </Button>
                  </div>
                </div>
              </div>
            )}

            {/* VISTA 3: ESCÁNER ACTIVO (CÁMARA / MANUAL) */}
            {(isScanningCompanion || (!scannedClient && !scannedPromo && !scannedBenefit)) && (
              <div className="space-y-3">
                {isScanningCompanion && (
                  <div className="p-3 rounded-xl bg-[#161E35] border-2 border-blue-500/60 flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <Users className="h-4 w-4 text-blue-400 shrink-0" />
                      <div className="min-w-0">
                        <p className="text-xs font-bold text-white truncate">
                          Escaneando acompañante de {scannedClient?.nombre || 'Titular'}
                        </p>
                        <p className="text-[11px] text-slate-300 truncate">
                          Muestra el QR de Juntos es Mejor o Pase Alfa del acompañante.
                        </p>
                      </div>
                    </div>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={async () => {
                        setIsScanningCompanion(false);
                        await stopCamera();
                      }}
                      className="bg-transparent border-white/20 text-slate-200 hover:bg-white/10 text-xs h-8 shrink-0"
                    >
                      Cancelar
                    </Button>
                  </div>
                )}
                {!isScanningCompanion && waitingJuntosClients.length > 0 && (
                  <div className="p-3 rounded-xl bg-[#161E35] border border-blue-500/40 space-y-2">
                    <p className="text-[11px] font-semibold text-blue-300 uppercase tracking-wide flex items-center gap-1.5">
                      <Clock className="h-3.5 w-3.5 text-blue-400 shrink-0" />
                      En espera hoy • Juntos es Mejor ({waitingJuntosClients.length})
                    </p>
                    <div className="space-y-1.5 max-h-36 overflow-y-auto scrollbar-thin pr-0.5">
                      {waitingJuntosClients.map((w) => (
                        <div
                          key={w.docId}
                          className="p-2 rounded-lg bg-[#0F172A] border border-white/10 flex items-center justify-between gap-2 text-xs"
                        >
                          <div className="min-w-0">
                            <p className="text-white font-semibold truncate">
                              {w.clienteNombre}
                              {w.numeroCliente ? (
                                <span className="text-[#C5A880] ml-1.5 font-normal">#{w.numeroCliente}</span>
                              ) : null}
                              {Array.isArray(w.companions) && w.companions.length > 0 ? (
                                <span className="text-blue-300 ml-1.5 font-normal text-[10px]">
                                  +{w.companions.length} acomp.
                                </span>
                              ) : null}
                            </p>
                            <p className={cn('text-[10px] font-sans', w.pagado ? 'text-blue-400' : 'text-slate-400')}>
                              {w.pagado
                                ? `✓ Pagó hoy $${formatMoney(w.montoPagadoHoy || 0)} MXN`
                                : 'Por cobrar'}
                            </p>
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0">
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              disabled={isAssociatingWaiting === w.docId}
                              onClick={() => handleResumeWaitingClientInScanner(w)}
                              className="h-7 px-2.5 text-[11px] bg-transparent border-blue-500/50 text-blue-300 hover:bg-blue-500/15"
                            >
                              {isAssociatingWaiting === w.docId ? (
                                <Loader2 className="h-3 w-3 animate-spin" />
                              ) : (
                                'Elegir'
                              )}
                            </Button>
                            <button
                              type="button"
                              onClick={() => handleRemoveWaitingClient(w.docId)}
                              className="text-slate-400 hover:text-red-400 p-1 transition-colors"
                              title="Quitar de espera"
                            >
                              <X className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
                {/* Selector de modo */}
                <div className="flex bg-[#161E35] p-1 rounded-xl border border-white/10">
                  <button
                    onClick={() => {
                      setActiveTab('camera');
                      setTimeout(() => startCamera(), 150);
                    }}
                    className={cn(
                      'flex-1 py-1.5 text-xs font-semibold rounded-lg transition-all flex items-center justify-center gap-1.5',
                      activeTab === 'camera'
                        ? 'bg-[#202A49] text-[#C5A880] shadow border border-[#C5A880]/30'
                        : 'text-gray-400 hover:text-white'
                    )}
                  >
                    <Camera className="h-3.5 w-3.5" />
                    Cámara Web / Tablet
                  </button>
                  <button
                    onClick={() => {
                      setActiveTab('manual');
                      stopCamera();
                    }}
                    className={cn(
                      'flex-1 py-1.5 text-xs font-semibold rounded-lg transition-all flex items-center justify-center gap-1.5',
                      activeTab === 'manual'
                        ? 'bg-[#202A49] text-[#C5A880] shadow border border-[#C5A880]/30'
                        : 'text-gray-400 hover:text-white'
                    )}
                  >
                    <Search className="h-3.5 w-3.5" />
                    Pistola USB / Búsqueda
                  </button>
                </div>

                {activeTab === 'camera' ? (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-center">
                    {/* Input oculto para tomar foto o subir archivo de QR */}
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept="image/*"
                      capture="environment"
                      className="hidden"
                      onChange={handleScanFile}
                    />

                    {/* COLUMNA IZQUIERDA: Visor de Cámara y selector */}
                    <div className="space-y-2">
                      <div className="relative w-full aspect-square max-h-[250px] mx-auto rounded-2xl overflow-hidden bg-black border-2 border-[#C5A880]/40 shadow-inner flex items-center justify-center">
                        <div id={scannerContainerId} className="w-full h-full object-cover [&>video]:w-full [&>video]:h-full [&>video]:object-cover" />

                        <div className="absolute inset-0 pointer-events-none flex items-center justify-center">
                          <div className="w-40 h-40 border-2 border-[#C5A880]/80 rounded-2xl relative shadow-[0_0_15px_rgba(197,168,128,0.3)]">
                            <div className="absolute -top-1 -left-1 w-4 h-4 border-t-2 border-l-2 border-[#C5A880]" />
                            <div className="absolute -top-1 -right-1 w-4 h-4 border-t-2 border-r-2 border-[#C5A880]" />
                            <div className="absolute -bottom-1 -left-1 w-4 h-4 border-b-2 border-l-2 border-[#C5A880]" />
                            <div className="absolute -bottom-1 -right-1 w-4 h-4 border-b-2 border-r-2 border-[#C5A880]" />
                            <div className="w-full h-0.5 bg-gradient-to-r from-transparent via-[#C5A880] to-transparent shadow-[0_0_8px_#C5A880] animate-bounce mt-20" />
                          </div>
                        </div>

                        {cameraError && (
                          <div className="absolute inset-0 bg-black/90 flex flex-col items-center justify-center p-4 text-center space-y-2.5 z-20">
                            <AlertCircle className="h-7 w-7 text-red-400" />
                            <p className="text-xs text-gray-200 max-w-xs">{cameraError}</p>
                            <div className="flex flex-col sm:flex-row gap-2 mt-1">
                              <Button
                                size="sm"
                                variant="secondary"
                                onClick={async () => {
                                  setCameraError(null);
                                  if (navigator?.mediaDevices?.getUserMedia) {
                                    try {
                                      const stream = await navigator.mediaDevices.getUserMedia({ video: true });
                                      stream.getTracks().forEach(t => t.stop());
                                    } catch (permErr) {
                                      console.warn('Permiso directo:', permErr);
                                    }
                                  }
                                  startCamera();
                                }}
                                className="text-xs"
                              >
                                Reintentar Cámara
                              </Button>
                              <Button
                                size="sm"
                                variant="outline"
                                onClick={() => fileInputRef.current?.click()}
                                className="text-xs border-[#C5A880]/50 text-[#C5A880] hover:bg-[#C5A880]/20"
                              >
                                <Camera className="h-3.5 w-3.5 mr-1.5" />
                                Tomar Foto / Subir QR
                              </Button>
                            </div>
                          </div>
                        )}

                        {isProcessing && (
                          <div className="absolute inset-0 bg-black/75 flex flex-col items-center justify-center space-y-2 z-20">
                            <Loader2 className="h-8 w-8 text-[#C5A880] animate-spin" />
                            <p className="text-xs font-semibold text-white">Identificando cliente...</p>
                          </div>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center justify-center gap-2">
                        {availableCameras.length > 1 && (
                          <div className="flex items-center gap-1.5 bg-[#161E35] border border-white/10 rounded-lg px-2 py-1">
                            <Camera className="h-3.5 w-3.5 text-gray-400" />
                            <select
                              value={selectedCameraId || ''}
                              onChange={e => {
                                const newId = e.target.value;
                                setSelectedCameraId(newId);
                                startCamera(newId);
                              }}
                              className="bg-transparent text-xs text-gray-300 focus:outline-none cursor-pointer"
                            >
                              {availableCameras.map(cam => (
                                <option key={cam.id} value={cam.id} className="bg-slate-900 text-white">
                                  {cam.label}
                                </option>
                              ))}
                            </select>
                          </div>
                        )}

                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() => fileInputRef.current?.click()}
                          className="h-8 text-xs text-[#C5A880] hover:text-[#e4cfb4] hover:bg-[#C5A880]/10 rounded-lg gap-1.5 font-medium"
                        >
                          <Camera className="h-3.5 w-3.5" />
                          <span>Tomar foto o subir QR</span>
                        </Button>
                      </div>
                    </div>

                    {/* COLUMNA DERECHA: Instrucciones y barra rápida de código segmentado */}
                    <div className="space-y-3 bg-[#161E35]/70 border border-white/10 rounded-2xl p-3.5">
                      <div className="space-y-1">
                        <p className="text-xs font-bold text-white flex items-center gap-1.5">
                          <QrCode className="h-3.5 w-3.5 text-[#C5A880]" />
                          Escaneo o Captura Rápida
                        </p>
                        <p className="text-[11px] text-gray-400 leading-snug">
                          Pide al cliente que muestre el código QR de su tarjeta o cupón frente a la cámara, o captura el folio directamente aquí:
                        </p>
                      </div>

                      <div className="pt-2 border-t border-white/10">
                        {renderCodeEntryBar(false)}
                      </div>
                    </div>
                  </div>
                ) : (
                  /* Modo Manual / Pistola Lectora */
                  <div className="space-y-4 py-4">
                    <div className="p-4 rounded-xl bg-[#161E35] border border-white/10 text-center space-y-2">
                      <QrCode className="h-8 w-8 text-[#C5A880] mx-auto" />
                      <p className="text-xs text-gray-200 font-medium">
                        Elige el tipo de código con sus guiones fijos (Beneficio o Referido), o cambia a Tel / # / Pistola para disparar tu lectora USB:
                      </p>
                    </div>

                    {renderCodeEntryBar(true)}
                  </div>
                )}
              </div>
            )}
          </div>
        </DialogContent>
      </Dialog>

      {/* Modal Ficha Completa del Cliente */}
      {isDetailModalOpen && scannedClient && (
        <ClientDetailModal
          client={scannedClient}
          isOpen={isDetailModalOpen}
          onOpenChange={setIsDetailModalOpen}
          onNewReservation={() => {
            setIsDetailModalOpen(false);
            onOpenChange(false);
            document.dispatchEvent(
              new CustomEvent('new-reservation', {
                detail: {
                  client: scannedClient,
                },
              })
            );
          }}
        />
      )}

      {/* Modal Recarga de Saldo Pase Alfa en Recepción */}
      {scannedClient && (
        <WalletTopupModal
          isOpen={isWalletTopupOpen}
          onOpenChange={setIsWalletTopupOpen}
          client={scannedClient}
          onSuccess={({ newBalance, bonusCoins }) => {
            setScannedClient((prev) =>
              prev
                ? {
                    ...prev,
                    saldo_monedero: newBalance,
                    saldoMonedero: newBalance,
                    saldo_pase_alfa: newBalance,
                    ...(bonusCoins > 0
                      ? {
                          alfaCoins:
                            Number(
                              prev.alfaCoins ??
                                (prev as any).alfa_coins ??
                                prev.puntosLealtad ??
                                prev.puntos ??
                                0
                            ) + bonusCoins,
                        }
                      : {}),
                  }
                : prev
            );
          }}
        />
      )}
    </>
  );
}
