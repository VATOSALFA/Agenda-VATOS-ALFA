
'use client';

import { useMemo } from 'react';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Badge } from '@/components/ui/badge';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Skeleton } from '@/components/ui/skeleton';
import { Calendar, ShoppingCart, User, Phone, Mail, Cake, MessageSquare, PlusCircle, VenetianMask, UserCheck, UserX, PiggyBank, XCircle, Sparkles, Scissors, Award, Smartphone, Gift, CheckCircle2, Check, QrCode, X, Pencil, ShieldCheck, Wallet, Plus, Trash2, Loader2, ShieldAlert, type LucideIcon } from 'lucide-react';
import { Avatar, AvatarImage, AvatarFallback } from '@/components/ui/avatar';
import { Switch } from '@/components/ui/switch';
import { useToast } from '@/hooks/use-toast';
import { logAuditAction } from '@/lib/audit-logger';
import type { Client, Profesional, CanjeBeneficio } from '@/lib/types';
import { useFirestoreQuery } from '@/hooks/use-firestore';
import { where, doc, updateDoc, deleteDoc, deleteField, onSnapshot, collection, query } from 'firebase/firestore';
import { db } from '@/lib/firebase-client';
import { format, parseISO } from 'date-fns';
import { es } from 'date-fns/locale';
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from '../ui/card';
import { useAuth } from '@/contexts/firebase-auth-context';
import { useState, useEffect } from 'react';
import { cn } from '@/lib/utils';
import { ArrowUpDown } from 'lucide-react';
import { NewClientForm } from './new-client-form';
import { getClientAppInfo, isClientWithApp } from '@/lib/client-app-helper';
import { parseBirthMonthAndDay, formatBirthdaySpanish, calculatePaseAlfaStatsFromSales, evaluateClientAlfaTier } from '@/lib/benefit-security';
import { getClientWalletBalance } from '@/lib/wallet-config';
import { WalletTopupModal } from '@/components/sales/wallet-topup-modal';

interface ClientDetailModalProps {
  client: Client;
  isOpen: boolean;
  onOpenChange: (isOpen: boolean) => void;
  onNewReservation?: () => void;
  onClientUpdated?: (updatedClient: Client) => void;
}

interface Reservation {
  id: string;
  fecha: string;
  hora_inicio?: string;
  hora_fin?: string;
  servicio: string;
  barbero_id: string;
  estado: string;
  items?: { barbero_id?: string; [key: string]: any }[];
}

interface Sale {
  id: string;
  fecha_hora_venta: { seconds: number; nanoseconds: number; };
  total: number;
  metodo_pago: string;
  items: { nombre: string; cantidad: number; precio_unitario: number; barbero_id?: string }[];
  pago_estado?: string;
  monto_pagado_real?: number;
  tipo_venta?: string;
  deposit_sale_id?: string;
  anticipo_pagado?: number;
}

const WhatsAppIcon = ({ className }: { className?: string }) => (
  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 448 512" fill="currentColor" className={className}>
    <path d="M380.9 97.1C339 55.1 283.2 32 223.9 32c-122.4 0-222 99.6-222 222 0 39.1 10.2 77.3 29.6 111L0 480l117.7-30.9c32.4 17.7 68.9 27 106.1 27h.1c122.3 0 224.1-99.6 224.1-222 0-59.3-25.2-115-67.1-157.1zm-157 341.6c-33.2 0-65.7-8.9-94-25.7l-6.7-4-69.8 18.3L72 359.2l-4.4-7c-18.5-29.4-28.2-63.3-28.2-98.2 0-101.7 82.8-184.5 184.6-184.5 49.3 0 95.6 19.2 130.4 54.1 34.8 34.9 56.2 81.2 56.1 130.5 0 101.8-84.9 184.6-186.6 184.6zm101.2-138.2c-5.5-2.8-32.8-16.2-37.9-18-5.1-1.9-8.8-2.8-12.5 2.8-3.7 5.6-14.3 18-17.6 21.8-3.2 3.7-6.5 4.2-12 1.4-32.6-16.3-54-29.1-75.5-66-5.7-9.8 5.7-9.1 16.3-30.3 1.8-3.7 .9-6.9-.5-9.7-1.4-2.8-12.5-30.1-17.1-41.2-4.5-10.8-9.1-9.3-12.5-9.5-3.2-.2-6.9-.2-10.6-.2-3.7 0-9.7 1.4-14.8 6.9-5.1 5.6-19.4 19-19.4 46.3 0 27.3 19.9 53.7 22.6 57.4 2.8 3.7 39.1 59.7 94.8 83.8 35.2 15.2 49 16.5 66.6 13.9 10.7-1.6 32.8-13.4 37.4-26.4 4.6-13 4.6-24.1 3.2-26.4-1.3-2.5-5-3.9-10.5-6.6z" />
  </svg>
);

const StatCard = ({ title, value, icon: Icon, description }: { title: string, value: string | number, icon: LucideIcon, description?: string }) => (
  <div className="rounded-xl border border-border/60 bg-card p-3.5 shadow-xs hover:border-primary/30 transition-all flex flex-col justify-between">
    <div className="flex items-center justify-between gap-2 mb-1.5">
      <span className="text-xs font-medium text-muted-foreground truncate">{title}</span>
      <Icon className="h-4 w-4 text-slate-400 shrink-0" />
    </div>
    <div>
      <div className="text-xl font-bold tracking-tight text-foreground">{value}</div>
      {description && <p className="text-[11px] text-muted-foreground mt-0.5 truncate">{description}</p>}
    </div>
  </div>
);

export function ClientDetailModal({ client, isOpen, onOpenChange, onNewReservation, onClientUpdated }: ClientDetailModalProps) {
  const { data: reservations, loading: reservationsLoading } = useFirestoreQuery<Reservation>(
    isOpen && client?.id ? 'reservas' : null,
    where('cliente_id', '==', client?.id || '__none__')
  );

  const { data: sales, loading: salesLoading } = useFirestoreQuery<Sale>(
    isOpen && client?.id ? 'ventas' : null,
    where('cliente_id', '==', client?.id || '__none__')
  );

  const { data: professionals, loading: professionalsLoading } = useFirestoreQuery<Profesional>(
    isOpen ? 'profesionales' : null
  );

  const [liveClient, setLiveClient] = useState<Client>(client);
  const [isEditModalOpen, setIsEditModalOpen] = useState(false);
  const [isWalletTopupOpen, setIsWalletTopupOpen] = useState(false);
  const [walletMovements, setWalletMovements] = useState<any[]>([]);
  const [walletMovementsLoading, setWalletMovementsLoading] = useState(false);

  useEffect(() => {
    setLiveClient(client);
    if (!isOpen || !client?.id || !db) return;
    try {
      const unsub = onSnapshot(doc(db, 'clientes', client.id), (snap) => {
        if (snap.exists()) {
          setLiveClient({ id: snap.id, ...snap.data() } as Client);
        }
      });
      return () => unsub();
    } catch (_) {}
  }, [isOpen, client?.id]);

  const [redemptions, setRedemptions] = useState<CanjeBeneficio[]>([]);
  const [redemptionsLoading, setRedemptionsLoading] = useState(false);
  const [nivelesConfig, setNivelesConfig] = useState<any>(null);

  useEffect(() => {
    if (!isOpen || !db) return;
    try {
      const unsub = onSnapshot(doc(db, 'configuracion', 'pase_alfa'), (snap) => {
        if (snap.exists()) {
          const data = snap.data();
          setNivelesConfig(data.niveles_config || null);
        }
      });
      return () => unsub();
    } catch (_) {}
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen || !client?.id || !db) {
      setRedemptions([]);
      return;
    }
    setRedemptionsLoading(true);
    try {
      const q = query(
        collection(db, 'canjes_beneficios'),
        where('clienteId', '==', client.id)
      );
      const unsub = onSnapshot(
        q,
        (snap) => {
          const list = snap.docs.map(d => ({ id: d.id, ...d.data() })) as CanjeBeneficio[];
          setRedemptions(list);
          setRedemptionsLoading(false);
        },
        (err) => {
          console.warn('Advertencia consultando canjes_beneficios:', err);
          setRedemptionsLoading(false);
        }
      );
      return () => unsub();
    } catch (err) {
      console.warn('Error inicializando consulta de canjes_beneficios:', err);
      setRedemptionsLoading(false);
    }
  }, [isOpen, client?.id]);

  const clientPhoto = liveClient.fotoUrl || liveClient.avatarUrl || (liveClient as any).foto_perfil_url || (liveClient as any).photoURL || (liveClient as any).photoUrl;
  const appInfo = useMemo(() => getClientAppInfo(liveClient), [liveClient]);
  const hasAppLinked = appInfo.hasApp;
  const alfaCoins = hasAppLinked ? Number(liveClient.alfaCoins ?? liveClient.alfa_coins ?? liveClient.puntosLealtad ?? liveClient.puntos_lealtad ?? liveClient.puntos ?? 0) : 0;
  const walletBalance = hasAppLinked ? getClientWalletBalance(liveClient) : 0;

  useEffect(() => {
    if (!isOpen || !client?.id || !db) {
      setWalletMovements([]);
      return;
    }
    setWalletMovementsLoading(true);
    try {
      const qMovs = query(
        collection(db, 'movimientos_monedero'),
        where('cliente_id', '==', client.id)
      );
      const unsubMovs = onSnapshot(
        qMovs,
        (snap) => {
          const rows = snap.docs
            .map((d) => ({ id: d.id, ...d.data() } as any))
            .sort((a, b) => {
              const tA = a.fecha?.seconds ? a.fecha.seconds * 1000 : new Date(a.fecha || 0).getTime();
              const tB = b.fecha?.seconds ? b.fecha.seconds * 1000 : new Date(b.fecha || 0).getTime();
              return (tB || 0) - (tA || 0);
            });
          setWalletMovements(rows);
          setWalletMovementsLoading(false);
        },
        () => setWalletMovementsLoading(false)
      );
      return () => unsubMovs();
    } catch {
      setWalletMovementsLoading(false);
    }
  }, [isOpen, client?.id]);
  const stamps = hasAppLinked ? Number(liveClient.cortes_acumulados ?? liveClient.cortesAcumulados ?? 0) : 0;
  const freeCutReady = hasAppLinked && Boolean(liveClient.corte_gratis_disponible ?? liveClient.corteGratisDisponible ?? stamps >= 9);

  const rawClientBirthday =
    liveClient.fecha_nacimiento ||
    (liveClient as any).cumpleanos ||
    (liveClient as any).fechaNacimiento ||
    null;

  const formattedClientBirthday = useMemo(() => {
    if (!rawClientBirthday) return '';
    return formatBirthdaySpanish(rawClientBirthday);
  }, [rawClientBirthday]);

  const isBirthdayMonth = useMemo(() => {
    const parsed = parseBirthMonthAndDay(rawClientBirthday);
    if (!parsed) return false;
    const currentMonth = new Date().getMonth() + 1;
    return parsed.month === currentMonth;
  }, [rawClientBirthday]);

  const { user } = useAuth();
  const { toast } = useToast();
  const canViewPhone = useMemo(() => user?.role === 'Administrador general' || user?.role === 'Administrador local' || Boolean(user?.permissions?.includes('ver_numero_telefono')), [user]);
  const canEditClient = useMemo(() => user?.role === 'Administrador general' || user?.role === 'Administrador local' || Boolean(user?.permissions?.includes('editar_clientes')), [user]);
  const canManageExemption = useMemo(() => user?.role === 'Administrador general' || user?.role === 'Administrador local', [user]);
  const canDeleteRedemption = canManageExemption;
  const [redemptionToDelete, setRedemptionToDelete] = useState<any | null>(null);
  const [isDeletingRedemption, setIsDeletingRedemption] = useState(false);

  const handleConfirmDeleteRedemption = async () => {
    if (!db || !liveClient?.id || !redemptionToDelete || !canDeleteRedemption || isDeletingRedemption) return;
    setIsDeletingRedemption(true);
    try {
      const targetId = String(redemptionToDelete.id || redemptionToDelete.folio || '');
      const targetFolio = String(redemptionToDelete.folio || targetId);
      const originalFolio = String(redemptionToDelete.originalFolio || '');
      const idsToDelete = new Set<string>();
      if (targetId) idsToDelete.add(targetId);
      if (originalFolio) idsToDelete.add(originalFolio);

      // Si el registro seleccionado es un folio original o de grupo de Juntos, limpiar su pareja vinculada del mismo cliente
      redemptions.forEach((r: any) => {
        const rId = String(r.id || r.folio || '');
        if (!rId) return;
        if (
          (targetFolio && String(r.originalFolio || '') === targetFolio) ||
          (redemptionToDelete.grupoId && r.grupoId === redemptionToDelete.grupoId)
        ) {
          idsToDelete.add(rId);
        }
      });

      await Promise.all(
        Array.from(idsToDelete).map((docId) =>
          deleteDoc(doc(db, 'canjes_beneficios', docId)).catch(() => {})
        )
      );

      // Limpiar automáticamente el candado de límite diario / de periodo en la ficha del cliente
      const isJuntosRedemption =
        redemptionToDelete.benefitId === 'juntos_es_mejor' ||
        redemptionToDelete.isJuntosBenefit === true ||
        targetFolio.startsWith('VA-JUNTOS');
      const isBirthdayRedemption =
        redemptionToDelete.benefitId === 'regalo_cumpleanos' ||
        targetFolio.includes('CUMPLE');
      const isVipCourtesyRedemption =
        redemptionToDelete.benefitId === 'cortesia_vip_mensual' ||
        targetFolio.includes('VIP');

      const clientResetPayload: Record<string, any> = {};
      if (isJuntosRedemption) {
        const remainingJuntosDates = redemptions
          .filter((r: any) => {
            const rId = String(r.id || r.folio || '');
            if (idsToDelete.has(rId)) return false;
            if (r.estado !== 'canjeado') return false;
            return (
              r.benefitId === 'juntos_es_mejor' ||
              r.isJuntosBenefit === true ||
              String(r.folio || '').startsWith('VA-JUNTOS')
            );
          })
          .map((r: any) => String(r.fecha_canje_dia || r.fechaStr || ''))
          .filter(Boolean)
          .sort();
        clientResetPayload.ultimo_canje_juntos_fecha =
          remainingJuntosDates.length > 0 ? remainingJuntosDates[remainingJuntosDates.length - 1] : '';
      }
      if (isBirthdayRedemption) {
        clientResetPayload.ultimo_canje_cumpleanos_anio = deleteField();
      }
      if (isVipCourtesyRedemption) {
        clientResetPayload.ultimo_canje_cortesia_vip_mes = deleteField();
      }

      if (Object.keys(clientResetPayload).length > 0) {
        await updateDoc(doc(db, 'clientes', liveClient.id), clientResetPayload).catch(() => {});
      }

      await logAuditAction({
        action: 'Eliminar Canje de Beneficio',
        details: `Se eliminó el registro de canje "${redemptionToDelete.benefitTitle || redemptionToDelete.titulo || 'Beneficio'}" (folio ${targetFolio}) del cliente ${liveClient.nombre} ${liveClient.apellido || ''} y se restableció su límite de escaneo.`,
        userId: user?.uid || 'unknown',
        userName: user?.displayName || user?.email || 'Administración',
        userRole: user?.role || 'Administrador',
        severity: 'warning',
        entityId: liveClient.id,
        localId: user?.local_id || 'todos',
      });

      toast({
        title: 'Canje eliminado',
        description: 'Se eliminó el registro y se liberó el límite de escaneo para este cliente.',
      });
      setRedemptionToDelete(null);
    } catch (err) {
      console.error('Error eliminando canje de beneficio:', err);
      toast({
        variant: 'destructive',
        title: 'Error al eliminar',
        description: 'No se pudo eliminar el registro de canje. Intenta nuevamente.',
      });
    } finally {
      setIsDeletingRedemption(false);
    }
  };

  const [movementToDelete, setMovementToDelete] = useState<any | null>(null);
  const [isDeletingMovement, setIsDeletingMovement] = useState(false);

  const handleConfirmDeleteMovement = async () => {
    if (!db || !liveClient?.id || !movementToDelete || !canManageExemption || isDeletingMovement) return;
    setIsDeletingMovement(true);
    try {
      const movId = String(movementToDelete.id);
      await deleteDoc(doc(db, 'movimientos_monedero', movId));
      await logAuditAction({
        action: 'Eliminar Movimiento de Monedero',
        details: `Se eliminó el movimiento de saldo "${movementToDelete.concepto || movementToDelete.tipo}" (monto $${movementToDelete.monto || 0}) del cliente ${liveClient.nombre} ${liveClient.apellido || ''}.`,
        userId: user?.uid || 'unknown',
        userName: user?.displayName || user?.email || 'Administración',
        userRole: user?.role || 'Administrador',
        severity: 'warning',
        localId: (liveClient as any).local_id || 'general',
      });
      toast({
        title: 'Movimiento eliminado',
        description: 'Se eliminó el registro de saldo correctamente de la ficha.',
      });
      setMovementToDelete(null);
    } catch (err: any) {
      console.error('Error eliminando movimiento de monedero:', err);
      toast({
        variant: 'destructive',
        title: 'Error al eliminar',
        description: err?.message || 'No se pudo eliminar el movimiento de saldo.',
      });
    } finally {
      setIsDeletingMovement(false);
    }
  };
  const isClientExempt = Boolean(liveClient.exento_anticipo === true && (Number(liveClient.faltas_desde_exencion) || 0) < 2);
  const [isTogglingExemption, setIsTogglingExemption] = useState(false);

  const visibleRedemptions = useMemo(() => {
    if (!redemptions || redemptions.length === 0) return [];
    const activeEntries = redemptions.filter((r: any) => {
      const st = String(r.estado || '').trim();
      return st !== 'pendiente_escaneo' && st !== 'en_proceso' && st !== 'esperando_acompanante';
    });
    const folioSet = new Set(activeEntries.map((r: any) => String(r.folio || r.id || '')).filter(Boolean));
    const deduped = activeEntries.filter((r: any) => {
      const f = String(r.folio || r.id || '');
      const orig = String(r.originalFolio || '');
      if (f.startsWith('VA-JUNTOS-GRP-') && orig && folioSet.has(orig)) {
        return false;
      }
      return true;
    });
    const toMs = (raw: any) => {
      if (!raw) return 0;
      if (typeof raw?.toDate === 'function') return raw.toDate().getTime();
      if (typeof raw?.seconds === 'number') return raw.seconds * 1000;
      if (typeof raw?._seconds === 'number') return raw._seconds * 1000;
      const d = new Date(raw);
      return isNaN(d.getTime()) ? 0 : d.getTime();
    };
    return [...deduped].sort((a: any, b: any) => {
      const ta = toMs(a.fechaCanje || a.canjeadoEn || a.fecha_aplicacion || a.fechaCreacion || a.creadoEn);
      const tb = toMs(b.fechaCanje || b.canjeadoEn || b.fecha_aplicacion || b.fechaCreacion || b.creadoEn);
      return tb - ta;
    });
  }, [redemptions]);

  const redeemedCount = useMemo(
    () => visibleRedemptions.filter((r: any) => !r.estado || r.estado === 'canjeado').length,
    [visibleRedemptions]
  );

  const handleToggleExemption = async (nextExempt: boolean) => {
    if (!db || !liveClient?.id || !canManageExemption || isTogglingExemption) return;
    setIsTogglingExemption(true);
    const adminName = user?.displayName || user?.email || 'Administración';
    try {
      const clientRef = doc(db, 'clientes', liveClient.id);
      if (nextExempt) {
        await updateDoc(clientRef, {
          exento_anticipo: true,
          faltas_desde_exencion: 0,
          exento_anticipo_por: adminName,
          exento_anticipo_fecha: new Date().toISOString(),
          exento_anticipo_motivo: 'Marcado como Exento de Anticipo desde Perfil del Cliente',
        });
      } else {
        await updateDoc(clientRef, {
          exento_anticipo: false,
          exento_revocado_en: new Date().toISOString(),
          exento_revocado_motivo: `Exención desactivada manualmente por ${adminName}`,
        });
      }

      await logAuditAction({
        action: nextExempt ? 'Activar Exención de Anticipo a Cliente' : 'Revocar Exención de Anticipo a Cliente',
        details: `${nextExempt ? 'Se activó Exento de Anticipo' : 'Se desactivó Exento de Anticipo'} para ${liveClient.nombre} ${liveClient.apellido || ''} (#${liveClient.numero_cliente || liveClient.id.slice(0, 6)}).`,
        userId: user?.uid || 'unknown',
        userName: adminName,
        userRole: user?.role,
        severity: 'info',
        localId: user?.local_id || 'default',
      });

      toast({
        title: nextExempt ? '★ Exento de Anticipo Activado' : 'Exención de Anticipo Desactivada',
        description: nextExempt
          ? 'No se le solicitará anticipo en ninguna cita (se revoca automáticamente si acumula 2 inasistencias).'
          : 'El cliente volverá a regirse por las reglas estándar de anticipo.',
      });
    } catch (error) {
      console.error('Error updating client exemption:', error);
      toast({
        variant: 'destructive',
        title: 'Error',
        description: 'No se pudo actualizar el estado de exención del cliente.',
      });
    } finally {
      setIsTogglingExemption(false);
    }
  };

  const [resSortConfig, setResSortConfig] = useState<{ key: string; direction: 'asc' | 'desc' }>({ key: 'fecha', direction: 'desc' });
  const [salesSortConfig, setSalesSortConfig] = useState<{ key: string; direction: 'asc' | 'desc' }>({ key: 'fecha', direction: 'desc' });

  const professionalMap = useMemo(() => {
    if (professionalsLoading) return new Map();
    return new Map(professionals.map(p => [p.id, p.name]));
  }, [professionals, professionalsLoading]);

  const sortedReservations = useMemo(() => {
    if (!reservations) return [];
    const sorted = [...reservations];
    const { key, direction } = resSortConfig;
    const dir = direction === 'asc' ? 1 : -1;

    sorted.sort((a, b) => {
      if (key === 'fecha') {
        const timeA = a.hora_inicio ? a.hora_inicio.slice(0, 5) : '00:00';
        const timeB = b.hora_inicio ? b.hora_inicio.slice(0, 5) : '00:00';
        const dateStrA = `${a.fecha || ''}T${timeA}:00`;
        const dateStrB = `${b.fecha || ''}T${timeB}:00`;
        const dateA = new Date(dateStrA).getTime() || (a.fecha ? new Date(a.fecha).getTime() : 0);
        const dateB = new Date(dateStrB).getTime() || (b.fecha ? new Date(b.fecha).getTime() : 0);
        return (dateA - dateB) * dir;
      }
      if (key === 'servicio') return (a.servicio || '').localeCompare(b.servicio || '') * dir;
      if (key === 'profesional') {
        const profA = a.items?.find((i: any) => i.barbero_id)?.barbero_id || a.barbero_id;
        const profB = b.items?.find((i: any) => i.barbero_id)?.barbero_id || b.barbero_id;
        const nameA = professionalMap.get(profA) || '';
        const nameB = professionalMap.get(profB) || '';
        return nameA.localeCompare(nameB) * dir;
      }
      if (key === 'estado') return (a.estado || '').localeCompare(b.estado || '') * dir;
      return 0;
    });
    return sorted;
  }, [reservations, resSortConfig, professionalMap]);

  const sortedSales = useMemo(() => {
    if (!sales) return [];
    const sorted = [...sales];
    const { key, direction } = salesSortConfig;
    const dir = direction === 'asc' ? 1 : -1;

    sorted.sort((a, b) => {
      if (key === 'fecha') {
        const dateA = a.fecha_hora_venta?.seconds || 0;
        const dateB = b.fecha_hora_venta?.seconds || 0;
        return (dateA - dateB) * dir;
      }
      if (key === 'total') {
        const amountA = (a.monto_pagado_real !== undefined && a.monto_pagado_real !== null) ? a.monto_pagado_real : (a.total || 0);
        const amountB = (b.monto_pagado_real !== undefined && b.monto_pagado_real !== null) ? b.monto_pagado_real : (b.total || 0);
        return (amountA - amountB) * dir;
      }
      if (key === 'metodo_pago') return (a.metodo_pago || '').localeCompare(b.metodo_pago || '') * dir;
      if (key === 'profesional') {
        const getNames = (s: Sale) => Array.from(new Set(s.items?.map(i => (i.barbero_id ? professionalMap.get(i.barbero_id) : null) || (i as any).barbero_nombre || (i as any).barbero || (s as any).barbero_nombre || (s as any).profesional_nombre).filter(Boolean))).join(', ');
        return getNames(a).localeCompare(getNames(b)) * dir;
      }
      return 0;
    });
    return sorted;
  }, [sales, salesSortConfig, professionalMap]);


  const formatDate = (date: any, includeTime = false, timeStr?: string) => {
    if (!date) return 'N/A';
    let dateObj: Date;
    if (date.seconds) { // Firestore Timestamp
      dateObj = new Date(date.seconds * 1000);
    } else if (typeof date === 'string') { // ISO String or YYYY-MM-DD
      dateObj = parseISO(date);
    } else {
      return 'Fecha inválida';
    }

    if (isNaN(dateObj.getTime())) return 'Fecha inválida';

    const formattedDateOnly = format(dateObj, 'PPP', { locale: es });

    if (includeTime) {
      if (timeStr) {
        return `${formattedDateOnly} ${timeStr.slice(0, 5)}`;
      }
      return format(dateObj, 'PPP p', { locale: es });
    }

    return formattedDateOnly;
  };

  const validSales = useMemo(() => {
    if (salesLoading || !sales) return [];
    return sales.filter(sale => !['Pendiente', 'Anulado', 'Cancelado'].includes(sale.pago_estado || ''));
  }, [sales, salesLoading]);

  const serviceConsumptionSales = useMemo(() => {
    return validSales.filter(
      (sale: any) =>
        !sale.absorbed_in_sale_id &&
        sale.tipo_venta !== 'recarga_monedero' &&
        !String(sale.id || '').startsWith('topup_')
    );
  }, [validSales]);

  const totalSpent = salesLoading
    ? 0
    : serviceConsumptionSales.reduce((acc, sale: any) => {
      const walletUsed = Number(sale.pago_monedero || sale.detalle_pago_combinado?.monedero || 0);
      const amount = (sale.monto_pagado_real !== undefined && sale.monto_pagado_real !== null)
        ? sale.monto_pagado_real + walletUsed
        : (sale.total || 0);
      return acc + amount;
    }, 0);

  const clientLevelInfo = useMemo(() => {
    if (!hasAppLinked) {
      return {
        nombre: 'Sin Nivel',
        color: '#64748B',
        colorTexto: '#94A3B8',
        id: 'none',
        nextNombre: null,
        faltanVisitas: 0,
        faltaGasto: 0,
        visitasPaseAlfa: 0,
        consumoPaseAlfa: 0,
      };
    }

    const paseAlfaFromSales = calculatePaseAlfaStatsFromSales(validSales, liveClient);
    const storedPaseAlfaVisits = Math.max(
      Number((liveClient as any).visitas_pase_alfa ?? 0),
      stamps
    );
    const storedPaseAlfaSpend = Number((liveClient as any).consumo_pase_alfa ?? 0);

    const effectivePaseAlfaVisits = Math.max(storedPaseAlfaVisits, paseAlfaFromSales.visits);
    const effectivePaseAlfaSpend = Math.max(storedPaseAlfaSpend, paseAlfaFromSales.spend);

    const evaluated = evaluateClientAlfaTier(liveClient, nivelesConfig, {
      overrideVisits: effectivePaseAlfaVisits,
      overrideSpend: effectivePaseAlfaSpend,
      forceEvaluateWhenPaused: true,
    });

    return {
      nombre: evaluated.tierName || 'Alfa Member',
      color: evaluated.color || '#2563EB',
      colorTexto: evaluated.colorTexto || '#FFFFFF',
      id: evaluated.tierId,
      nextNombre: evaluated.nextTierName,
      faltanVisitas: evaluated.faltanVisitas,
      faltaGasto: evaluated.faltaGasto,
      visitasPaseAlfa: effectivePaseAlfaVisits,
      consumoPaseAlfa: effectivePaseAlfaSpend,
    };
  }, [nivelesConfig, stamps, validSales, liveClient, hasAppLinked]);

  const clientLevel = hasAppLinked ? clientLevelInfo.nombre : 'Sin Nivel';

  const attendedAppointments = (!reservationsLoading && reservations) ? Math.max(reservations.filter(r => r.estado === 'Asiste' || r.estado === 'Pagado').length, Number(liveClient.citas_asistidas || (liveClient as any).citasAsistidas || (liveClient as any).visitas_totales || 0)) : (liveClient.citas_asistidas || 0);
  const unattendedAppointments = (!reservationsLoading && reservations) ? Math.max(reservations.filter(r => r.estado === 'No asiste').length, Number(liveClient.citas_no_asistidas || (liveClient as any).citasNoAsistidas || 0)) : (liveClient.citas_no_asistidas || 0);
  const cancelledAppointments = (!reservationsLoading && reservations) ? Math.max(reservations.filter(r => r.estado === 'Cancelado').length, Number(liveClient.citas_canceladas || (liveClient as any).citasCanceladas || 0)) : (liveClient.citas_canceladas || 0);
  const totalAppointments = (!reservationsLoading && reservations) ? Math.max(reservations.length, Number(liveClient.citas_totales || (liveClient as any).citasTotales || attendedAppointments + unattendedAppointments + cancelledAppointments || 0)) : (liveClient.citas_totales || 0);

  const SortableHeader = ({ label, sortKey, config, onSort, className, align = 'left' }: { 
    label: string; 
    sortKey: string; 
    config: { key: string; direction: 'asc' | 'desc' }; 
    onSort: (key: string) => void;
    className?: string;
    align?: 'left' | 'right' | 'center';
  }) => (
    <TableHead className={cn("py-1 px-3 text-xs font-semibold", className, align === 'right' && "text-right")}>
      <Button
        variant="ghost"
        className={cn(
          "h-auto p-0 font-bold hover:bg-transparent flex items-center gap-1.5 text-xs",
          align === 'right' && "ml-auto"
        )}
        onClick={() => onSort(sortKey)}
      >
        {label}
        <ArrowUpDown className={cn("h-3 w-3", config.key === sortKey ? "text-primary" : "text-muted-foreground/30")} />
      </Button>
    </TableHead>
  );

  const handleResSort = (key: string) => {
    setResSortConfig(prev => ({
      key,
      direction: prev.key === key && prev.direction === 'asc' ? 'desc' : 'asc'
    }));
  };

  const handleSalesSort = (key: string) => {
    setSalesSortConfig(prev => ({
      key,
      direction: prev.key === key && prev.direction === 'asc' ? 'desc' : 'asc'
    }));
  };


  return (
    <>
    <Dialog open={isOpen} onOpenChange={onOpenChange}>
      <DialogContent hideCloseButton={true} className="sm:max-w-6xl h-[92vh] max-h-[92vh] flex flex-col p-0 overflow-hidden rounded-2xl border-2 border-blue-500 shadow-[0_10px_30px_rgba(59,130,246,0.18)] bg-background">
        {/* HEADER ESTILO VATOS ALFA */}
        <div className="bg-gradient-to-r from-[#10172b] via-[#1c2847] to-[#12192d] text-white p-4 sm:p-5 border-b border-[#2d3a60]/60 flex items-center justify-between shrink-0 relative overflow-hidden">
          {/* Haz de luz animado sutil */}
          <div className="header-light-beam" aria-hidden="true" />

          <div className="relative z-10 flex items-center justify-between w-full">
            <div className="flex items-center gap-2.5 sm:gap-3.5 min-w-0 flex-1">
              <Avatar className="h-10 w-10 sm:h-11 sm:w-11 border-2 border-white/20 shadow-md shrink-0">
                <AvatarImage src={clientPhoto} alt={liveClient.nombre} className="object-cover" />
                <AvatarFallback className="text-sm font-bold bg-[#1e293b] text-white">
                  {liveClient.nombre?.charAt(0)}{liveClient.apellido?.charAt(0)}
                </AvatarFallback>
              </Avatar>

              <div className="min-w-0 space-y-1">
                <DialogTitle className="text-base sm:text-lg font-bold text-white tracking-wide flex flex-wrap items-center gap-1.5 min-w-0">
                  <span className="truncate max-w-[170px] sm:max-w-none">{liveClient.nombre} {liveClient.apellido}</span>
                  {isClientExempt && (
                    <Badge
                      variant="outline"
                      className="bg-[#C5A880]/15 text-[#C5A880] border-[#C5A880]/40 text-[10px] px-1.5 py-0.5 font-semibold shrink-0 whitespace-nowrap"
                    >
                      <span className="sm:hidden">★ Exento</span>
                      <span className="hidden sm:inline">★ Exento de Anticipo</span>
                    </Badge>
                  )}
                  {freeCutReady && (
                    <Badge className="bg-[#C5A880] text-black font-extrabold text-[10px] px-1.5 py-0.5 border-none shadow-sm shadow-[#C5A880]/30 shrink-0 whitespace-nowrap">
                      10.° CORTE GRATIS
                    </Badge>
                  )}
                  {isBirthdayMonth && (
                    <Badge className="bg-[#C5A880]/20 text-[#C5A880] border-[#C5A880]/40 text-[10px] px-1.5 py-0.5 shrink-0 whitespace-nowrap">
                      🎉 CUMPLEAÑOS
                    </Badge>
                  )}
                </DialogTitle>
                <DialogDescription className="sr-only">
                  Información detallada, historial y acciones para este cliente.
                </DialogDescription>
                <div className="flex items-center gap-2 text-xs text-slate-300 flex-wrap">
                  <span className="font-mono bg-white/10 px-2 py-0.5 rounded text-[11px] border border-white/10">
                    ID: #{liveClient.numero_cliente || liveClient.id?.slice(0, 6) || 'N/A'}
                  </span>
                  {hasAppLinked && clientLevel && clientLevel !== 'Sin Nivel' && (
                    <>
                      <span>•</span>
                      <span
                        className="font-bold px-1.5 py-0.5 rounded text-[11px]"
                        style={{
                          backgroundColor: `${clientLevelInfo.color}33`,
                          color: clientLevelInfo.color === '#0F172A' ? '#E2E8F0' : clientLevelInfo.color,
                          border: `1px solid ${clientLevelInfo.color}66`,
                        }}
                      >
                        {clientLevel}
                      </span>
                    </>
                  )}
                  {hasAppLinked && (
                    <>
                      <span>•</span>
                      <span className="inline-flex items-center gap-1 text-blue-400 text-[11px]">
                        <span className="h-1.5 w-1.5 rounded-full bg-blue-400 animate-pulse" />
                        App Vinculada
                      </span>
                    </>
                  )}
                </div>
              </div>
            </div>

            {/* Acciones del header y botón cerrar */}
            <div className="flex items-center gap-1 sm:gap-2 shrink-0 ml-2 sm:ml-3">
              {onNewReservation && (
                <>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={onNewReservation}
                    className="hidden sm:inline-flex items-center gap-1.5 text-xs font-semibold bg-white/10 hover:bg-white/20 text-white border-white/20 h-8 px-3 rounded-lg"
                  >
                    <Calendar className="h-3.5 w-3.5 text-slate-200" />
                    <span>Agendar Cita</span>
                  </Button>
                  <button
                    type="button"
                    onClick={onNewReservation}
                    className="sm:hidden h-8 w-8 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 flex items-center justify-center transition-colors"
                    title="Agendar Cita"
                    aria-label="Agendar Cita"
                  >
                    <Calendar className="h-4 w-4" />
                  </button>
                </>
              )}

              {/* Botón Editar Cliente - Icono de lápiz sin contenedor */}
              {canEditClient && (
                <button
                  type="button"
                  onClick={() => setIsEditModalOpen(true)}
                  className="h-8 w-8 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 flex items-center justify-center transition-colors"
                  title="Editar Cliente"
                  aria-label="Editar Cliente"
                >
                  <Pencil className="h-4 w-4" />
                </button>
              )}

              {liveClient.telefono && canViewPhone && (
                <a
                  href={`https://wa.me/${!String(liveClient.telefono).trim().startsWith('+') && liveClient.telefono.replace(/\D/g, '').length === 10 ? '52' + liveClient.telefono.replace(/\D/g, '') : liveClient.telefono.replace(/\D/g, '')}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="h-8 w-8 rounded-lg text-slate-400 hover:text-[#25D366] hover:bg-white/10 flex items-center justify-center transition-colors"
                  title="Enviar WhatsApp"
                  aria-label="WhatsApp"
                >
                  <WhatsAppIcon className="h-4 w-4" />
                </a>
              )}

              <button
                type="button"
                onClick={() => onOpenChange(false)}
                className="h-8 w-8 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 flex items-center justify-center transition-colors"
                aria-label="Cerrar modal"
                title="Cerrar"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto custom-scrollbar md:overflow-hidden md:grid md:grid-cols-4">
          {/* Lateral Izquierdo Minimalista y Elegante */}
          <div className="md:col-span-1 flex flex-col justify-between p-3.5 sm:p-5 border-b md:border-b-0 md:border-r border-border/60 bg-muted/15 md:overflow-y-auto md:custom-scrollbar space-y-4 shrink-0 md:shrink">
            <div className="space-y-4">
              {/* Mini Perfil Minimalista */}
              <div className="hidden md:flex flex-col items-center text-center pb-3 border-b border-border/40">
                <Avatar className="h-16 w-16 border-2 border-primary/20 shadow-sm mb-2">
                  <AvatarImage src={clientPhoto} alt={liveClient.nombre} className="object-cover" />
                  <AvatarFallback className="text-lg font-bold bg-primary/10 text-primary">
                    {liveClient.nombre?.charAt(0)}{liveClient.apellido?.charAt(0)}
                  </AvatarFallback>
                </Avatar>
                <div className="flex items-center justify-center gap-1.5">
                  <h3 className="font-bold text-base text-foreground leading-tight">
                    {liveClient.nombre} {liveClient.apellido}
                  </h3>
                  {canEditClient && (
                    <button
                      type="button"
                      onClick={() => setIsEditModalOpen(true)}
                      className="text-slate-400 hover:text-foreground transition-colors p-1"
                      title="Editar Cliente"
                      aria-label="Editar Cliente"
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
                <span className="text-[11px] font-mono text-muted-foreground mt-0.5">
                  Cliente #{liveClient.numero_cliente || 'N/A'}
                </span>
              </div>

              {/* Datos de Contacto Minimalistas */}
              <div className="space-y-2 text-xs">
                <div className="flex items-center justify-between py-1 border-b border-border/30">
                  <span className="flex items-center gap-1.5 text-muted-foreground">
                    <Phone className="h-3.5 w-3.5 text-muted-foreground/70" /> Teléfono
                  </span>
                  <span className="font-medium text-foreground text-right">
                    {canViewPhone ? (
                      liveClient.telefono || <span className="text-muted-foreground/50 italic">Sin registrar</span>
                    ) : (
                      '••••-••••'
                    )}
                  </span>
                </div>

                <div className="flex items-center justify-between py-1 border-b border-border/30">
                  <span className="flex items-center gap-1.5 text-muted-foreground">
                    <Mail className="h-3.5 w-3.5 text-muted-foreground/70" /> Correo
                  </span>
                  <span className="font-medium text-foreground text-right truncate max-w-[130px]" title={liveClient.correo || ''}>
                    {liveClient.correo || <span className="text-muted-foreground/50 italic">Sin registrar</span>}
                  </span>
                </div>

                <div className="flex items-center justify-between py-1 border-b border-border/30">
                  <span className="flex items-center gap-1.5 text-muted-foreground">
                    <Cake className="h-3.5 w-3.5 text-muted-foreground/70" /> Cumpleaños
                  </span>
                  <span className="font-medium text-foreground text-right">
                    {formattedClientBirthday ? (
                      <span className="flex items-center gap-1">
                        {formattedClientBirthday}
                        {isBirthdayMonth && <span title="¡Mes de cumpleaños!">🎉</span>}
                      </span>
                    ) : (
                      <span className="text-muted-foreground/50 italic">Sin registrar</span>
                    )}
                  </span>
                </div>

                <div className="flex items-center justify-between py-1">
                  <span className="flex items-center gap-1.5 text-muted-foreground">
                    <Calendar className="h-3.5 w-3.5 text-muted-foreground/70" /> Registro
                  </span>
                  <span className="font-medium text-foreground text-right">
                    {liveClient.creado_en ? formatDate(liveClient.creado_en) : <span className="text-muted-foreground/50 italic">Sin registrar</span>}
                  </span>
                </div>
              </div>

              {/* Notas (si existen) */}
              {liveClient.notas && (
                <div className="rounded-xl bg-[#C5A880]/10 border border-[#C5A880]/20 p-2.5 text-xs">
                  <p className="text-[10px] font-bold text-[#C5A880] uppercase tracking-wider mb-1 flex items-center gap-1">
                    <MessageSquare className="h-3 w-3" /> Notas
                  </p>
                  <p className="text-foreground/90 italic leading-snug line-clamp-3 hover:line-clamp-none transition-all">
                    {liveClient.notas}
                  </p>
                </div>
              )}

              {/* Control de Exención de Anticipos (Confianza / VIP) */}
              {(canManageExemption || isClientExempt) && (
                <div className={cn(
                  "rounded-xl border p-3 text-xs space-y-2 transition-all",
                  isClientExempt
                    ? "bg-[#C5A880]/10 border-[#C5A880]/40"
                    : "bg-card border-border/60"
                )}>
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <ShieldCheck className={cn("h-4 w-4 shrink-0", isClientExempt ? "text-[#C5A880]" : "text-slate-400")} />
                      <span className="font-bold text-foreground truncate">Exento de Anticipo</span>
                    </div>
                    {canManageExemption ? (
                      <Switch
                        checked={isClientExempt}
                        disabled={isTogglingExemption}
                        onCheckedChange={handleToggleExemption}
                        className="scale-90"
                      />
                    ) : (
                      <Badge variant="outline" className="border-[#C5A880]/40 text-[#C5A880] text-[10px] py-0 px-1.5">
                        Activo
                      </Badge>
                    )}
                  </div>
                  <p className="text-[11px] text-muted-foreground leading-snug">
                    {isClientExempt
                      ? `No se le solicita anticipo en ninguna cita (${Number(liveClient.faltas_desde_exencion) || 0}/2 inasistencias de margen antes de revocarse).`
                      : liveClient.exento_revocado_motivo
                        ? `Exención revocada: ${liveClient.exento_revocado_motivo}`
                        : "Actívalo para no solicitar anticipo a este cliente de confianza (se revoca automáticamente si acumula 2 faltas)."}
                  </p>
                </div>
              )}

              {/* Pase Alfa Mini Card (Minimalista & Elegante con Nivel Dinámico) */}
              <div className="rounded-xl bg-gradient-to-br from-[#10172b] to-[#1c2847] border border-border/40 p-3 text-white space-y-2 shadow-sm">
                <div className="flex items-center justify-between">
                  <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider flex items-center gap-1">
                    <Scissors className="h-3 w-3 text-slate-400" /> Pase Alfa
                  </span>
                  <Badge
                    className="text-[10px] px-2 py-0 h-4 font-semibold border-none shadow-xs"
                    style={{
                      backgroundColor: hasAppLinked ? clientLevelInfo.color : '#334155',
                      color: hasAppLinked ? (clientLevelInfo.colorTexto || '#FFFFFF') : '#94A3B8',
                    }}
                  >
                    {hasAppLinked ? clientLevel : 'Requiere App'}
                  </Badge>
                </div>

                {hasAppLinked ? (
                  <>
                    <div className="space-y-1">
                      <div className="flex justify-between text-[11px] text-slate-300">
                        <span>Visitas acumuladas</span>
                        <span className="font-bold text-[#C5A880]">{stamps} / 10</span>
                      </div>
                      <div className="w-full bg-slate-800 rounded-full h-1.5 overflow-hidden">
                        <div
                          className="bg-[#C5A880] h-full rounded-full transition-all duration-500"
                          style={{ width: `${Math.min(100, (stamps / 10) * 100)}%` }}
                        />
                      </div>
                    </div>

                    {clientLevelInfo.nextNombre && (
                      <div className="text-[10px] text-slate-300 bg-white/5 rounded px-2 py-1 flex items-center justify-between">
                        <span className="text-slate-400">Próximo rango:</span>
                        <span className="font-semibold text-blue-400">
                          {clientLevelInfo.faltanVisitas > 0 ? `${clientLevelInfo.faltanVisitas} visitas` : ''}
                          {clientLevelInfo.faltanVisitas > 0 && clientLevelInfo.faltaGasto > 0 ? ' o ' : ''}
                          {clientLevelInfo.faltaGasto > 0 ? `$${clientLevelInfo.faltaGasto.toLocaleString('es-MX')}` : ''}
                        </span>
                      </div>
                    )}

                    <div className="flex items-center justify-between text-[11px] pt-1 text-slate-300 border-t border-white/10">
                      <span className="flex items-center gap-1 text-slate-400">
                        <Sparkles className="h-3 w-3 text-[#C5A880]" /> Balance
                      </span>
                      <span className="font-bold text-[#C5A880]">{alfaCoins} ALFA COINS</span>
                    </div>

                    {freeCutReady && (
                      <div className="mt-1 text-[10px] font-bold bg-[#C5A880]/20 text-[#C5A880] border border-[#C5A880]/40 rounded px-1.5 py-0.5 text-center">
                        ✨ ¡10.° Corte Gratis Listo!
                      </div>
                    )}
                  </>
                ) : (
                  <p className="text-[11px] text-slate-400 leading-snug">
                    El Pase Alfa y los niveles de lealtad están disponibles al usar la App Móvil.
                  </p>
                )}
              </div>

              {/* Estado de App Móvil */}
              {hasAppLinked ? (
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between py-1.5 px-2.5 rounded-lg bg-blue-500/10 border border-blue-500/20 text-blue-400 text-xs font-medium">
                    <div className="flex items-center gap-1.5">
                      <Smartphone className="h-3.5 w-3.5 text-blue-400" />
                      <span>App Móvil Activa</span>
                    </div>
                    {appInfo.platformName && (
                      <span className="text-[10px] text-blue-300/80 bg-blue-500/20 px-1.5 py-0.5 rounded">
                        {appInfo.platformName}
                      </span>
                    )}
                  </div>
                  {appInfo.lastAccess && (
                    <p className="text-[11px] text-muted-foreground text-center">
                      Último acceso: <span className="text-foreground font-medium">{appInfo.relativeTime || appInfo.lastAccessFormatted}</span>
                    </p>
                  )}
                </div>
              ) : (
                <div className="flex items-center justify-center gap-1.5 py-1.5 px-2 rounded-lg bg-muted/40 border border-border/50 text-muted-foreground text-[11px]">
                  <Smartphone className="h-3 w-3 text-muted-foreground/60" />
                  <span>Sin cuenta en App Móvil</span>
                </div>
              )}
            </div>

            {/* Botones de acción rápida al pie */}
            <div className="pt-2 space-y-2">
              {liveClient.telefono && canViewPhone && (
                <a
                  href={`https://wa.me/${!String(liveClient.telefono).trim().startsWith('+') && liveClient.telefono.replace(/\D/g, '').length === 10 ? '52' + liveClient.telefono.replace(/\D/g, '') : liveClient.telefono.replace(/\D/g, '')}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="block w-full"
                >
                  <Button variant="outline" size="sm" className="w-full text-xs font-semibold gap-1.5 hover:border-[#25D366]/50 hover:text-[#25D366]">
                    <WhatsAppIcon className="h-3.5 w-3.5 text-[#25D366]" /> Enviar WhatsApp
                  </Button>
                </a>
              )}
              {onNewReservation && (
                <Button
                  size="sm"
                  onClick={onNewReservation}
                  className="w-full text-xs font-semibold gap-1.5 btn-vatos-alfa rounded-xl"
                >
                  <Calendar className="h-3.5 w-3.5" /> Nueva Cita
                </Button>
              )}
            </div>
          </div>

          {/* History Tabs */}
          <div className="md:col-span-3 flex flex-col min-h-0 min-w-0 p-3.5 sm:p-5 md:overflow-hidden">
            <Tabs defaultValue="general" className="flex-1 flex flex-col min-h-0 min-w-0">
              <TabsList className="w-full justify-start mb-3 bg-muted/40 p-1 rounded-xl h-auto flex-wrap gap-1 border border-border/40 shrink-0 sticky top-0 z-10 md:static backdrop-blur-md bg-background/90">
                <TabsTrigger value="general" className="rounded-lg text-xs font-semibold data-[state=active]:bg-background data-[state=active]:shadow-xs">
                  Información General
                </TabsTrigger>
                <TabsTrigger value="reservations" className="rounded-lg text-xs font-semibold data-[state=active]:bg-background data-[state=active]:shadow-xs">
                  Historial de Reservas
                </TabsTrigger>
                <TabsTrigger value="sales" className="rounded-lg text-xs font-semibold data-[state=active]:bg-background data-[state=active]:shadow-xs">
                  Historial de Compras
                </TabsTrigger>
                <TabsTrigger
                  value="app"
                  className="rounded-lg text-xs font-semibold flex items-center gap-1.5 text-[#C5A880] hover:text-[#d4ba94] data-[state=active]:text-[#C5A880] data-[state=active]:bg-background data-[state=active]:shadow-xs"
                >
                  <Smartphone className="h-3.5 w-3.5 text-[#C5A880]" />
                  <span>App & Pase Alfa</span>
                  {freeCutReady && (
                    <span className="h-2 w-2 rounded-full bg-[#C5A880] animate-ping" />
                  )}
                </TabsTrigger>
              </TabsList>

              <div className="md:flex-1 md:overflow-y-auto md:custom-scrollbar md:pr-1">
                <TabsContent value="general" className="space-y-4">
                  <div className="grid grid-cols-2 md:grid-cols-4 gap-3 sm:gap-4">
                    <StatCard title="Citas totales" value={reservationsLoading ? '...' : totalAppointments} icon={Calendar} />
                    <StatCard title="Citas asistidas" value={reservationsLoading ? '...' : attendedAppointments} icon={UserCheck} />
                    <StatCard title="Citas no asistidas" value={reservationsLoading ? '...' : unattendedAppointments} icon={UserX} />
                    <StatCard title="Citas canceladas" value={reservationsLoading ? '...' : cancelledAppointments} icon={XCircle} />
                    <StatCard title="Gasto Total" value={salesLoading ? '...' : `$${totalSpent.toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`} icon={PiggyBank} description={`${serviceConsumptionSales.length} compras`} />
                    <StatCard title="ALFA COINS (App)" value={hasAppLinked ? alfaCoins : 0} icon={Sparkles} description={hasAppLinked ? "Monedas digitales en app" : "Requiere App Móvil"} />
                    <StatCard title="Pase Alfa" value={hasAppLinked ? `${stamps} / 10` : "No activo"} icon={Scissors} description={hasAppLinked ? (freeCutReady ? '¡10.° Corte DISPONIBLE!' : `Faltan ${Math.max(0, 10 - stamps)} visitas`) : "Disponible con App"} />
                    <StatCard title="Nivel del Cliente" value={hasAppLinked ? clientLevel : "Sin Nivel"} icon={Award} description={hasAppLinked ? "Categoría Pase Alfa" : "Requiere App Móvil"} />
                  </div>
                </TabsContent>
                <TabsContent value="reservations" className="m-0 h-full">
                  {reservationsLoading ? <Skeleton className="h-60 w-full" /> : (
                    sortedReservations.length > 0 ? (
                      <div className="overflow-x-auto">
                        <Table>
                          <TableHeader>
                            <TableRow className="h-8 bg-muted/30 hover:bg-muted/30 border-b border-border/60">
                              <SortableHeader label="Fecha" sortKey="fecha" config={resSortConfig} onSort={handleResSort} />
                              <SortableHeader label="Servicio" sortKey="servicio" config={resSortConfig} onSort={handleResSort} />
                              <SortableHeader label="Profesional" sortKey="profesional" config={resSortConfig} onSort={handleResSort} />
                              <SortableHeader label="Estado" sortKey="estado" config={resSortConfig} onSort={handleResSort} />
                            </TableRow>
                          </TableHeader>
                          <TableBody>
                            {sortedReservations.map(res => (
                              <TableRow key={res.id} className="h-9 hover:bg-muted/30 transition-colors border-b border-border/40">
                                <TableCell className="py-1.5 px-3 text-xs">{formatDate(res.fecha, true, res.hora_inicio)}</TableCell>
                                <TableCell className="py-1.5 px-3 text-xs">{res.servicio}</TableCell>
                                <TableCell className="py-1.5 px-3 text-xs">{(() => {
                                  const profId = res.items?.find((i: any) => i.barbero_id)?.barbero_id || res.barbero_id;
                                  return professionalMap.get(profId) || profId || 'Sin asignar';
                                })()}</TableCell>
                                <TableCell className="py-1.5 px-3 text-xs"><Badge variant="outline" className="text-[10px]">{res.estado}</Badge></TableCell>
                              </TableRow>
                            ))}
                          </TableBody>
                        </Table>
                      </div>
                    ) : (
                      <p className="text-muted-foreground text-center py-10">No hay reservas registradas.</p>
                    )
                  )}
                </TabsContent>

                <TabsContent value="sales" className="m-0 h-full">
                  {salesLoading ? <Skeleton className="h-60 w-full" /> : (
                    sortedSales.length > 0 ? (
                      <div className="overflow-x-auto">
                        <Table>
                          <TableHeader>
                            <TableRow className="h-8 bg-muted/30 hover:bg-muted/30 border-b border-border/60">
                              <SortableHeader label="Fecha" sortKey="fecha" config={salesSortConfig} onSort={handleSalesSort} />
                              <TableHead className="py-1 px-3 text-xs font-semibold">Items</TableHead>
                              <SortableHeader label="Profesional" sortKey="profesional" config={salesSortConfig} onSort={handleSalesSort} />
                              <TableHead className="py-1 px-3 text-xs font-semibold">Tipo de Pago</TableHead>
                              <SortableHeader label="Método de pago" sortKey="metodo_pago" config={salesSortConfig} onSort={handleSalesSort} />
                              <SortableHeader label="Monto Pagado" sortKey="total" config={salesSortConfig} onSort={handleSalesSort} align="right" />
                            </TableRow>
                          </TableHeader>
                          <TableBody>
                            {sortedSales.map(sale => {
                              const professionalNames = Array.from(
                                new Set(sale.items?.map(item => (item.barbero_id ? professionalMap.get(item.barbero_id) : null) || (item as any).barbero_nombre || (item as any).barbero || (sale as any).barbero_nombre || (sale as any).profesional_nombre).filter(Boolean))
                              ).join(', ') || 'N/A';

                              const isAnticipo = sale.tipo_venta === 'anticipo' || sale.pago_estado === 'deposit_paid' || sale.id.startsWith('deposit_');
                              const isLiquidacion = Boolean(sale.deposit_sale_id || ((sale as any).anticipo_pagado && !isAnticipo) || ((sale as any).anticipoPagado && !isAnticipo));
                              const paidAmount = (sale.monto_pagado_real !== undefined && sale.monto_pagado_real !== null)
                                ? sale.monto_pagado_real
                                : (isAnticipo && sale.total ? (sale.total / 2) : (sale.total ?? 0));
                              const fullServiceTotal = sale.total ?? 0;

                              return (
                                <TableRow key={sale.id} className="h-9 hover:bg-muted/30 transition-colors border-b border-border/40">
                                  <TableCell className="py-1.5 px-3 text-xs">{formatDate(sale.fecha_hora_venta, true)}</TableCell>
                                  <TableCell className="py-1.5 px-3 text-xs">
                                    <ul className="list-disc pl-4 text-xs">
                                      {sale.items?.map((item, index) => (
                                        <li key={index}>{item.cantidad}x {item.nombre}</li>
                                      ))}
                                    </ul>
                                  </TableCell>
                                  <TableCell className="py-1.5 px-3 text-xs">{professionalNames}</TableCell>
                                  <TableCell className="py-1.5 px-3 text-xs">
                                    {sale.tipo_venta === 'recarga_monedero' || sale.id.startsWith('topup_') ? (
                                      <span className="inline-flex items-center text-xs font-semibold text-[#C5A880]">
                                        Recarga Saldo
                                      </span>
                                    ) : isAnticipo ? (
                                      <span className="inline-flex items-center text-xs font-semibold text-blue-400">
                                        Anticipo (50%)
                                      </span>
                                    ) : isLiquidacion ? (
                                      <span className="inline-flex items-center text-xs font-medium text-slate-300">
                                        Liquidación (Saldo)
                                      </span>
                                    ) : (
                                      <span className="inline-flex items-center text-xs text-muted-foreground">
                                        Pago Completo
                                      </span>
                                    )}
                                  </TableCell>
                                  <TableCell className="py-1.5 px-3 text-xs capitalize text-foreground font-medium">
                                    {sale.metodo_pago === 'monedero' ? 'Saldo Pase Alfa' : (sale.metodo_pago || 'N/A')}
                                  </TableCell>
                                  <TableCell className="py-1.5 px-3 text-xs text-right">
                                    <div className="flex flex-col items-end">
                                      <span className="font-semibold text-foreground font-sans">
                                        ${paidAmount.toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                                      </span>
                                      {(isAnticipo || isLiquidacion) && fullServiceTotal > paidAmount && (
                                        <span className="text-[10px] text-muted-foreground leading-tight font-sans">
                                          Total servicio: ${fullServiceTotal.toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                                        </span>
                                      )}
                                    </div>
                                  </TableCell>
                                </TableRow>
                              );
                            })}
                          </TableBody>
                        </Table>
                      </div>
                    ) : (
                      <p className="text-muted-foreground text-center py-10">No hay ventas registradas.</p>
                    )
                  )}
                </TabsContent>

                <TabsContent value="app" className="m-0 space-y-4">
                  {!hasAppLinked ? (
                    <div className="bg-[#0F172A] border border-border/60 rounded-2xl p-6 sm:p-8 text-white shadow-xl text-center space-y-3">
                      <Smartphone className="h-10 w-10 text-slate-400 mx-auto" />
                      <h4 className="text-base sm:text-lg font-bold text-white">Programa Pase Alfa No Disponible</h4>
                      <p className="text-xs sm:text-sm text-gray-300 max-w-lg mx-auto leading-relaxed">
                        Este cliente aún no ha descargado ni iniciado sesión en la <strong>App Móvil VATOS ALFA</strong>. Los niveles de lealtad (Alfa Member, Alfa Gold, Alfa Black VIP), los sellos para el 10.º corte gratis y la acumulación de ALFA COINS están reservados exclusivamente para clientes con la aplicación móvil activa.
                      </p>
                      <div className="pt-2">
                        <span className="inline-flex items-center gap-1.5 text-xs text-slate-400 font-medium">
                          <Smartphone className="h-3.5 w-3.5 text-slate-400" />
                          Sin cuenta registrada en la aplicación
                        </span>
                      </div>
                    </div>
                  ) : (
                    <>
                  {/* Tarjeta Digital Pase Alfa */}
                  <div className="bg-[#0F172A] border border-[#C5A880]/30 rounded-2xl p-5 text-white shadow-xl relative overflow-hidden">
                    <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 border-b border-[#C5A880]/20 pb-4">
                      <div>
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-bold text-[#C5A880] tracking-wider uppercase">Programa de Lealtad</span>
                          <Badge className="bg-[#C5A880]/20 text-[#C5A880] border-[#C5A880]/40 text-xs">
                            {clientLevel}
                          </Badge>
                        </div>
                        <h4 className="text-xl font-bold text-white mt-1">PASE ALFA • {liveClient.nombre}</h4>
                        <p className="text-xs text-gray-300">
                          {stamps} de 10 visitas registradas en sucursales oficiales de VATOS ALFA Barber Shop
                        </p>
                      </div>

                      <div className="flex flex-wrap items-center gap-2.5">
                        <div className="bg-[#1E293B] border border-blue-500/35 rounded-xl px-3.5 py-2 flex items-center gap-3">
                          <div>
                            <p className="text-[10px] text-gray-400 font-bold uppercase tracking-wider">Saldo Pase Alfa</p>
                            <p className="text-base sm:text-lg font-black text-blue-300 flex items-center gap-1.5 font-sans">
                              <Wallet className="h-4 w-4 text-blue-400" />
                              ${walletBalance.toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                            </p>
                          </div>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={() => setIsWalletTopupOpen(true)}
                            className="h-7 px-2.5 text-[11px] font-semibold border-blue-500/50 bg-blue-500/10 text-blue-200 hover:bg-blue-500/20 hover:text-white cursor-pointer"
                          >
                            <Plus className="h-3 w-3 mr-1 text-blue-300" />
                            Recargar
                          </Button>
                        </div>

                        <div className="bg-[#1E293B] border border-[#C5A880]/30 rounded-xl px-4 py-2 text-center">
                          <p className="text-[10px] text-gray-400 font-bold uppercase tracking-wider">Balance ALFA COINS</p>
                          <p className="text-lg font-black text-[#C5A880] flex items-center justify-center gap-1 font-sans">
                            <Sparkles className="h-4 w-4 text-[#C5A880]" />
                            {alfaCoins}
                          </p>
                        </div>
                      </div>
                    </div>

                    {/* Grilla visual de 10 casillas de visitas */}
                    <div className="my-4">
                      <p className="text-xs font-semibold text-gray-300 mb-2">Progreso de Visitas (La Décima va por la Casa):</p>
                      <div className="grid grid-cols-5 md:grid-cols-10 gap-2">
                        {Array.from({ length: 10 }).map((_, idx) => {
                          const isFilled = idx < stamps;
                          const isTenth = idx === 9;
                          return (
                            <div
                              key={idx}
                              className={cn(
                                'h-12 rounded-xl flex flex-col items-center justify-center border font-bold text-xs transition-all shadow-sm',
                                isFilled
                                  ? isTenth
                                    ? 'bg-[#C5A880] border-[#C5A880] text-black shadow-[#C5A880]/30'
                                    : 'bg-[#C5A880] border-[#C5A880] text-black'
                                  : isTenth
                                  ? 'bg-[#C5A880]/15 border-dashed border-[#C5A880]/50 text-[#C5A880]'
                                  : 'bg-[#1E293B] border-white/10 text-gray-400'
                              )}
                            >
                              {isFilled ? (
                                isTenth ? (
                                  <>
                                    <Sparkles className="h-4 w-4" />
                                    <span className="text-[9px]">GRATIS</span>
                                  </>
                                ) : (
                                  <>
                                    <Check className="h-4 w-4 stroke-[3]" />
                                    <span className="text-[9px]">{idx + 1}</span>
                                  </>
                                )
                              ) : isTenth ? (
                                <>
                                  <Scissors className="h-4 w-4" />
                                  <span className="text-[9px]">10.º</span>
                                </>
                              ) : (
                                <span>{idx + 1}</span>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>

                    {/* Banner si el corte gratis está disponible */}
                    {freeCutReady && (
                      <div className="p-3.5 rounded-xl bg-gradient-to-r from-[#10172b] via-[#1c2847] to-[#12192d] border border-[#C5A880]/50 flex items-center justify-between">
                        <div className="flex items-center gap-3">
                          <div className="h-9 w-9 rounded-full bg-[#C5A880]/20 flex items-center justify-center text-[#C5A880]">
                            <Sparkles className="h-5 w-5 animate-bounce" />
                          </div>
                          <div>
                            <p className="text-sm font-bold text-[#C5A880]">¡10.° Corte de Cortesía Disponible!</p>
                            <p className="text-xs text-gray-300">
                              El cliente completó sus visitas acumuladas y puede disfrutar de su corte gratis hoy.
                            </p>
                          </div>
                        </div>
                        <Badge className="bg-[#C5A880] text-black font-bold">Elegible</Badge>
                      </div>
                    )}

                    {/* Alerta de Cumpleaños si aplica */}
                    {isBirthdayMonth && (
                      <div className="mt-3 p-3 rounded-xl bg-gradient-to-r from-[#10172b] to-[#1c2847] border border-blue-500/40 flex items-center gap-3">
                        <Gift className="h-5 w-5 text-blue-400 shrink-0" />
                        <div>
                          <p className="text-xs font-bold text-blue-300">🎉 ¡Mes de Cumpleaños del Cliente!</p>
                          <p className="text-[11px] text-gray-300">
                            Tiene activo su beneficio de cortesía de cumpleaños en la app móvil.
                          </p>
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Historial de Movimientos de Saldo Pase Alfa */}
                  <Card>
                    <CardHeader className="pb-3">
                      <div className="flex items-center justify-between gap-2">
                        <div>
                          <CardTitle className="text-base flex items-center gap-2">
                            <Wallet className="h-4 w-4 text-blue-400" />
                            Movimientos de Saldo Pase Alfa
                          </CardTitle>
                          <CardDescription className="text-xs">
                            Registro de recargas, consumos en sucursal y pagos de citas con monedero prepago.
                          </CardDescription>
                        </div>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() => setIsWalletTopupOpen(true)}
                          className="h-8 px-3 text-xs font-semibold rounded-xl cursor-pointer"
                        >
                          <Plus className="h-3.5 w-3.5 mr-1 text-slate-400" />
                          Recargar Saldo
                        </Button>
                      </div>
                    </CardHeader>
                    <CardContent>
                      {walletMovementsLoading ? (
                        <Skeleton className="h-24 w-full" />
                      ) : walletMovements.length > 0 ? (
                        <div className="overflow-x-auto">
                          <Table>
                            <TableHeader>
                              <TableRow className="h-8 bg-muted/30 hover:bg-muted/30 border-b border-border/60">
                                <TableHead className="py-1 px-3 text-xs font-semibold">Fecha</TableHead>
                                <TableHead className="py-1 px-3 text-xs font-semibold">Concepto</TableHead>
                                <TableHead className="py-1 px-3 text-xs font-semibold text-right">Movimiento</TableHead>
                                <TableHead className="py-1 px-3 text-xs font-semibold text-right">Saldo Final</TableHead>
                                {canManageExemption && (
                                  <TableHead className="py-1 px-2 text-xs font-semibold text-right w-10" />
                                )}
                              </TableRow>
                            </TableHeader>
                            <TableBody>
                              {walletMovements.slice(0, 15).map((mov: any) => {
                                const isCredit = Boolean(mov.es_abono);
                                return (
                                  <TableRow key={mov.id} className="h-9 hover:bg-muted/30 transition-colors border-b border-border/40">
                                    <TableCell className="py-1.5 px-3 text-xs whitespace-nowrap">
                                      {formatDate(mov.fecha, true)}
                                    </TableCell>
                                    <TableCell className="py-1.5 px-3 text-xs font-medium text-foreground">
                                      {mov.concepto || mov.tipo}
                                    </TableCell>
                                    <TableCell
                                      className={cn(
                                        'py-1.5 px-3 text-xs text-right font-semibold font-sans',
                                        isCredit ? 'text-blue-400' : 'text-foreground'
                                      )}
                                    >
                                      {isCredit ? '+' : '-'}${Number(mov.monto || 0).toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                                    </TableCell>
                                    <TableCell className="py-1.5 px-3 text-xs text-right font-medium text-muted-foreground font-sans">
                                      ${Number(mov.saldo_nuevo || 0).toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                                    </TableCell>
                                    {canManageExemption && (
                                      <TableCell className="py-1.5 px-2 text-right">
                                        <button
                                          type="button"
                                          onClick={() => setMovementToDelete(mov)}
                                          className="text-slate-400 hover:text-red-400 transition-colors p-1"
                                          title="Eliminar movimiento de saldo"
                                          aria-label="Eliminar movimiento de saldo"
                                        >
                                          <Trash2 className="h-4 w-4" />
                                        </button>
                                      </TableCell>
                                    )}
                                  </TableRow>
                                );
                              })}
                            </TableBody>
                          </Table>
                        </div>
                      ) : (
                        <div className="text-center py-6 text-muted-foreground space-y-1">
                          <Wallet className="h-6 w-6 mx-auto text-muted-foreground/40" />
                          <p className="text-xs">Sin movimientos de Saldo Pase Alfa registrados.</p>
                        </div>
                      )}
                    </CardContent>
                  </Card>

                  {/* Historial de Canjes de Beneficios con QR */}
                  <Card>
                    <CardHeader className="pb-3">
                      <div className="flex items-center justify-between">
                        <div>
                          <CardTitle className="text-base flex items-center gap-2">
                            <QrCode className="h-4 w-4 text-primary" />
                            Historial de Canjes de Beneficios
                          </CardTitle>
                          <CardDescription className="text-xs">
                            Registro de folios y promociones escaneadas en recepción para este cliente.
                          </CardDescription>
                        </div>
                        {redeemedCount > 0 && (
                          <Badge variant="outline" className="text-xs">
                            {redeemedCount} {redeemedCount === 1 ? 'canje' : 'canjes'}
                          </Badge>
                        )}
                      </div>
                    </CardHeader>
                    <CardContent>
                      {redemptionsLoading ? (
                        <Skeleton className="h-28 w-full" />
                      ) : visibleRedemptions.length > 0 ? (
                        <div className="overflow-x-auto">
                          <Table>
                            <TableHeader>
                              <TableRow className="h-8 bg-muted/30 hover:bg-muted/30 border-b border-border/60">
                                <TableHead className="py-1 px-3 text-xs font-semibold">Fecha de Canje</TableHead>
                                <TableHead className="py-1 px-3 text-xs font-semibold">Beneficio</TableHead>
                                <TableHead className="py-1 px-3 text-xs font-semibold">Folio QR</TableHead>
                                <TableHead className="py-1 px-3 text-xs font-semibold">Sucursal</TableHead>
                                <TableHead className="py-1 px-3 text-xs font-semibold text-right">Estado</TableHead>
                                {canDeleteRedemption && (
                                  <TableHead className="py-1 px-2 text-xs font-semibold text-right w-10" />
                                )}
                              </TableRow>
                            </TableHeader>
                            <TableBody>
                              {visibleRedemptions.map((redemption: any) => {
                                const st = String(redemption.estado || 'canjeado').trim();
                                const isPendingGroup = st === 'pendiente_cobro_grupo';
                                const isCancelled = st !== 'canjeado' && !isPendingGroup;
                                return (
                                  <TableRow key={redemption.id || redemption.folio} className="h-9 hover:bg-muted/30 transition-colors border-b border-border/40">
                                    <TableCell className="py-1.5 px-3 text-xs font-medium">
                                      {formatDate(redemption.fechaCanje || redemption.canjeadoEn || redemption.fecha_aplicacion || redemption.fechaCreacion || redemption.creadoEn, true)}
                                    </TableCell>
                                    <TableCell className="py-1.5 px-3 font-semibold text-xs text-primary">
                                      {redemption.benefitTitle || redemption.titulo || 'Beneficio Alfa'}
                                    </TableCell>
                                    <TableCell className="py-1.5 px-3 font-mono text-xs text-muted-foreground">
                                      {redemption.folio}
                                    </TableCell>
                                    <TableCell className="py-1.5 px-3 text-xs">
                                      {redemption.sucursal || 'Sombrerete'}
                                    </TableCell>
                                    <TableCell className="py-1.5 px-3 text-right">
                                      {isPendingGroup ? (
                                        <Badge className="bg-muted/40 text-muted-foreground border-border/60 text-[10px]">
                                          Pendiente grupo
                                        </Badge>
                                      ) : isCancelled ? (
                                        <Badge className="bg-muted/40 text-muted-foreground border-border/60 text-[10px]">
                                          Cancelado
                                        </Badge>
                                      ) : (
                                        <Badge className="bg-blue-500/10 text-blue-400 border-blue-500/30 text-[10px]">
                                          Canjeado
                                        </Badge>
                                      )}
                                    </TableCell>
                                    {canDeleteRedemption && (
                                      <TableCell className="py-1.5 px-2 text-right">
                                        <button
                                          type="button"
                                          onClick={() => setRedemptionToDelete(redemption)}
                                          className="text-slate-400 hover:text-red-400 transition-colors p-1"
                                          title="Eliminar escaneo y liberar límite"
                                          aria-label="Eliminar escaneo de beneficio"
                                        >
                                          <Trash2 className="h-4 w-4" />
                                        </button>
                                      </TableCell>
                                    )}
                                  </TableRow>
                                );
                              })}
                            </TableBody>
                          </Table>
                        </div>
                      ) : (
                        <div className="text-center py-8 text-muted-foreground space-y-2">
                          <Gift className="h-8 w-8 mx-auto text-muted-foreground/40" />
                          <p className="text-xs">No hay canjes de beneficios registrados aún para este cliente.</p>
                          <p className="text-[11px] text-muted-foreground/70">
                            Cuando el cliente presente su código QR de cumpleaños, amigo o pase alfa y sea escaneado en recepción, se registrará aquí de forma automática.
                          </p>
                        </div>
                      )}
                    </CardContent>
                  </Card>
                    </>
                  )}
                </TabsContent>
              </div>
            </Tabs>
          </div>
        </div>
      </DialogContent>
    </Dialog>

    {/* MODAL EDITAR CLIENTE */}
    <Dialog open={isEditModalOpen} onOpenChange={setIsEditModalOpen}>
      <DialogContent
        hideCloseButton={true}
        className="sm:max-w-xl p-0 overflow-hidden rounded-2xl shadow-2xl border-2 border-blue-500 bg-background"
      >
        {/* Cabecera Oficial Vatos Alfa */}
        <div className="bg-gradient-to-r from-[#10172b] via-[#1c2847] to-[#12192d] p-4 sm:p-5 border-b border-[#2d3a60]/60 flex items-center justify-between relative overflow-hidden">
          <div className="header-light-beam" aria-hidden="true" />

          <div className="relative z-10 flex items-center justify-between w-full">
            <div className="flex items-center gap-2.5">
              <Pencil className="h-4 w-4 text-slate-300 shrink-0" />
              <div>
                <DialogTitle className="text-sm sm:text-base font-bold text-white tracking-wide">
                  Editar Cliente
                </DialogTitle>
                <DialogDescription className="text-xs text-slate-300">
                  Modifica los datos del cliente.
                </DialogDescription>
              </div>
            </div>

            <button
              type="button"
              onClick={() => setIsEditModalOpen(false)}
              className="h-8 w-8 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 flex items-center justify-center transition-colors"
              aria-label="Cerrar modal"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div className="p-4 sm:p-5 max-h-[80vh] overflow-y-auto custom-scrollbar">
          <NewClientForm
            client={liveClient}
            onFormSubmit={() => {
              setIsEditModalOpen(false);
              onClientUpdated?.(liveClient);
            }}
            onCancel={() => {
              setIsEditModalOpen(false);
            }}
          />
        </div>
      </DialogContent>
    </Dialog>

    <WalletTopupModal
      isOpen={isWalletTopupOpen}
      onOpenChange={setIsWalletTopupOpen}
      client={liveClient}
    />

    {/* MODAL CONFIRMAR ELIMINACIÓN DE CANJE DE BENEFICIO */}
    <Dialog open={Boolean(redemptionToDelete)} onOpenChange={(open) => { if (!open && !isDeletingRedemption) setRedemptionToDelete(null); }}>
      <DialogContent
        hideCloseButton={true}
        className="sm:max-w-md p-0 overflow-hidden rounded-2xl shadow-[0_10px_30px_rgba(59,130,246,0.18)] border-2 border-blue-500 bg-background"
      >
        <div className="bg-gradient-to-r from-[#10172b] via-[#1c2847] to-[#12192d] p-4 sm:p-5 border-b border-slate-800 flex items-center justify-between relative overflow-hidden">
          <div className="header-light-beam" aria-hidden="true" />
          <div className="relative z-10 flex items-center gap-2.5">
            <ShieldAlert className="h-4 w-4 text-slate-300 shrink-0" />
            <div>
              <DialogTitle className="text-sm sm:text-base font-bold text-white tracking-wide">
                Eliminar Escaneo de Beneficio
              </DialogTitle>
              <DialogDescription className="text-xs text-slate-300">
                Libera el límite de escaneo por periodo para este cliente.
              </DialogDescription>
            </div>
          </div>
          <button
            type="button"
            onClick={() => !isDeletingRedemption && setRedemptionToDelete(null)}
            className="relative z-10 h-8 w-8 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 flex items-center justify-center transition-colors"
            aria-label="Cerrar modal"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="p-4 sm:p-5 space-y-3 text-xs sm:text-sm text-muted-foreground">
          <p>
            ¿Seguro que deseas eliminar el registro de{' '}
            <strong className="text-foreground">
              {redemptionToDelete?.benefitTitle || redemptionToDelete?.titulo || 'Beneficio Alfa'}
            </strong>{' '}
            con folio <span className="font-mono text-foreground">{redemptionToDelete?.folio}</span>?
          </p>
          <p className="text-xs text-muted-foreground/90">
            Al eliminarlo, se borrará el folio (y su registro de grupo vinculado si aplica) y se restablecerá automáticamente el límite de escaneo diario/de periodo en la ficha del cliente.
          </p>
        </div>

        <div className="p-3 sm:p-4 border-t border-border/60 bg-muted/10 flex justify-end gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={isDeletingRedemption}
            onClick={() => setRedemptionToDelete(null)}
            className="rounded-xl h-9 text-xs"
          >
            Cancelar
          </Button>
          <Button
            type="button"
            variant="alfa"
            size="sm"
            disabled={isDeletingRedemption}
            onClick={handleConfirmDeleteRedemption}
            className="rounded-xl h-9 px-4 text-xs font-bold"
          >
            {isDeletingRedemption && <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />}
            Eliminar y Liberar
          </Button>
        </div>
      </DialogContent>
    </Dialog>

    {/* MODAL CONFIRMAR ELIMINACIÓN DE MOVIMIENTO DE SALDO */}
    <Dialog open={Boolean(movementToDelete)} onOpenChange={(open) => { if (!open && !isDeletingMovement) setMovementToDelete(null); }}>
      <DialogContent
        hideCloseButton={true}
        className="sm:max-w-md p-0 overflow-hidden rounded-2xl shadow-[0_10px_30px_rgba(59,130,246,0.18)] border-2 border-blue-500 bg-background"
      >
        <div className="relative overflow-hidden bg-gradient-to-r from-[#10172b] via-[#1c2847] to-[#12192d] p-4 text-white">
          <div className="header-light-beam" />
          <div className="relative z-10 flex items-center justify-between">
            <div className="flex items-center gap-2.5">
              <Trash2 className="h-4 w-4 text-slate-300" />
              <div>
                <DialogTitle className="text-sm font-bold text-white tracking-wide">
                  Eliminar Registro de Movimiento
                </DialogTitle>
                <DialogDescription className="text-xs text-slate-300">
                  Ficha de {liveClient.nombre} {liveClient.apellido || ''}
                </DialogDescription>
              </div>
            </div>
            <button
              type="button"
              onClick={() => !isDeletingMovement && setMovementToDelete(null)}
              className="relative z-10 h-8 w-8 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 flex items-center justify-center transition-colors"
              aria-label="Cerrar modal"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div className="p-4 sm:p-5 space-y-3 text-xs sm:text-sm text-muted-foreground">
          <p>
            ¿Seguro que deseas eliminar el registro de{' '}
            <strong className="text-foreground">
              {movementToDelete?.concepto || movementToDelete?.tipo || 'Movimiento de Saldo'}
            </strong>{' '}
            por un monto de <strong className="text-foreground">${Number(movementToDelete?.monto || 0).toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} MXN</strong>?
          </p>
          <p className="text-xs text-muted-foreground/90">
            Esta acción eliminará de forma permanente el registro del historial de movimientos de Saldo Pase Alfa.
          </p>
        </div>

        <div className="p-3 sm:p-4 border-t border-border/60 bg-muted/10 flex justify-end gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={isDeletingMovement}
            onClick={() => setMovementToDelete(null)}
            className="rounded-xl h-9 text-xs"
          >
            Cancelar
          </Button>
          <Button
            type="button"
            variant="alfa"
            size="sm"
            disabled={isDeletingMovement}
            onClick={handleConfirmDeleteMovement}
            className="rounded-xl h-9 px-4 text-xs font-bold"
          >
            {isDeletingMovement && <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />}
            Sí, eliminar registro
          </Button>
        </div>
      </DialogContent>
    </Dialog>
    </>
  );
}
