'use client';

import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import {
  User,
  Phone,
  Mail,
  Cake,
  MessageSquare,
  CreditCard,
  Bell,
  Pencil,
  Scissors,
  ShoppingBag,
  Calendar as CalendarIcon,
  Tag,
  Clock,
  Circle,
  Save,
  Trash2,
  Eye,
  Lock,
  Unlock,
  CheckCircle2,
  XCircle,
  DollarSign,
  Send,
  Bot,
  Globe,
  Smartphone,
  Laptop,
  ShieldAlert,
  Sparkles,
  X,
  AlertTriangle,
  MapPin,
  HelpCircle,
  UserCheck,
  Link2,
  KeyRound,
  ShieldCheck,
  AlertCircle,
  FileText,
} from 'lucide-react';
import { Input } from '@/components/ui/input';
import { validateAndConsumeAuthCode } from '@/lib/auth-code-validator';
import { RegisterDepositModal } from './register-deposit-modal';
import { SendConfirmationModal } from './send-confirmation-modal';
import type { Reservation, Sale, Local, Profesional, Client } from '@/lib/types';
import { format, parse, parseISO } from 'date-fns';
import { es } from 'date-fns/locale';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '../ui/tooltip';
import { cn } from '@/lib/utils';
import { useState, useMemo, useEffect, useRef } from 'react';
import { useToast } from '@/hooks/use-toast';
import { doc, getDoc, onSnapshot, deleteDoc, updateDoc, collection, query, where, getDocs, runTransaction, increment, deleteField } from 'firebase/firestore';
import { useAuth } from '@/contexts/firebase-auth-context';
import { Loader2, RefreshCw } from 'lucide-react';
import { CancelReservationModal } from './cancel-reservation-modal';
import { SaleDetailModal } from '../sales/sale-detail-modal';
import { auth as firebaseClientAuth, functions, httpsCallable } from '@/lib/firebase-client';

import { useFirestoreQuery } from '@/hooks/use-firestore';
import { logAuditAction } from '@/lib/audit-logger';
import { formatClientName } from '../agenda/agenda-utils';
import { sendBookingCancellationAction } from '@/lib/actions/booking';
import { isShortNoticeAppointment, isOpeningHourTime, canMarkWaitingRoomInPerson, DEFAULT_BOOKING_RULES, ReglasReservasConfig } from '@/lib/booking-rules';

const addMinutesToTimeStr = (timeStr?: string, mins: number = 60): string => {
  if (!timeStr || !timeStr.includes(':')) return '';
  const [h, m] = timeStr.split(':').map(Number);
  if (isNaN(h) || isNaN(m)) return '';
  const total = h * 60 + m + mins;
  const nh = Math.floor(total / 60) % 24;
  const nm = total % 60;
  return `${String(nh).padStart(2, '0')}:${String(nm).padStart(2, '0')}`;
};

const WhatsAppIcon = ({ className }: { className?: string }) => (
  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 448 512" fill="currentColor" className={className}>
    <path d="M380.9 97.1C339 55.1 283.2 32 223.9 32c-122.4 0-222 99.6-222 222 0 39.1 10.2 77.3 29.6 111L0 480l117.7-30.9c32.4 17.7 68.9 27 106.1 27h.1c122.3 0 224.1-99.6 224.1-222 0-59.3-25.2-115-67.1-157.1zm-157 341.6c-33.2 0-65.7-8.9-94-25.7l-6.7-4-69.8 18.3L72 359.2l-4.4-7c-18.5-29.4-28.2-63.3-28.2-98.2 0-101.7 82.8-184.5 184.6-184.5 49.3 0 95.6 19.2 130.4 54.1 34.8 34.9 56.2 81.2 56.1 130.5 0 101.8-84.9 184.6-186.6 184.6zm101.2-138.2c-5.5-2.8-32.8-16.2-37.9-18-5.1-1.9-8.8-2.8-12.5 2.8-3.7 5.6-14.3 18-17.6 21.8-3.2 3.7-6.5 4.2-12 1.4-32.6-16.3-54-29.1-75.5-66-5.7-9.8 5.7-9.1 16.3-30.3 1.8-3.7 .9-6.9-.5-9.7-1.4-2.8-12.5-30.1-17.1-41.2-4.5-10.8-9.1-9.3-12.5-9.5-3.2-.2-6.9-.2-10.6-.2-3.7 0-9.7 1.4-14.8 6.9-5.1 5.6-19.4 19-19.4 46.3 0 27.3 19.9 53.7 22.6 57.4 2.8 3.7 39.1 59.7 94.8 83.8 35.2 15.2 49 16.5 66.6 13.9 10.7-1.6 32.8-13.4 37.4-26.4 4.6-13 4.6-24.1 3.2-26.4-1.3-2.5-5-3.9-10.5-6.6z"/>
  </svg>
);

interface ReservationDetailModalProps {
  reservation: Reservation;
  isOpen: boolean;
  onOpenChange: (isOpen: boolean) => void;
  onPay: () => void;
  onUpdateStatus: (reservationId: string, status: string) => void;
  onEdit?: () => void;
  onClientClick?: (clientId: string) => void;
  onRegisterDeposit?: (depositAmount: number, paymentMethod: string, computedTotal?: number) => Promise<string | undefined>;
}

const statusOptions = [
  { status: 'Reservado', color: 'bg-blue-500', hex: '#3b82f6', label: 'Reservado' },
  { status: 'Confirmado', color: 'bg-yellow-400', hex: '#facc15', label: 'Confirmado' },
  { status: 'En espera', color: 'bg-emerald-500', hex: '#22c55e', label: 'En Espera' },
  { status: 'Asiste', color: 'bg-pink-400', hex: '#ec4899', label: 'Asiste' },
  { status: 'No asiste', color: 'bg-orange-400', hex: '#f97316', label: 'No Asistió' },
  { status: 'Pendiente', color: 'bg-red-500', hex: '#ef4444', label: 'Pendiente de Pago' },
  { status: 'Cancelado', color: 'bg-slate-400', hex: '#94a3b8', label: 'Cancelado' },
];

export function ReservationDetailModal({
  reservation,
  isOpen,
  onOpenChange,
  onPay,
  onUpdateStatus,
  onEdit,
  onClientClick,
  onRegisterDeposit,
}: ReservationDetailModalProps) {
  const [isCancelModalOpen, setIsCancelModalOpen] = useState(false);
  const [isDepositModalOpen, setIsDepositModalOpen] = useState(false);
  const [isDepositLinkModalOpen, setIsDepositLinkModalOpen] = useState(false);
  const [isSaleDetailModalOpen, setIsSaleDetailModalOpen] = useState(false);
  const [saleForReservation, setSaleForReservation] = useState<Sale | null>(null);
  const [isLoadingSale, setIsLoadingSale] = useState(false);
  const [activeHintId, setActiveHintId] = useState<string | null>(null);
  const longPressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isLongPressRef = useRef(false);

  const [isSendingEmail, setIsSendingEmail] = useState(false);
  
  const [whatsappTemplate, setWhatsappTemplate] = useState<string>('¡Hola *{nombre}*, tu cita está agendada! 🎉\n\n💈 *Servicio(s):* {servicios}\n📅 *Fecha:* {fecha}\n⏰ *Hora:* {hora}\n👤 *Profesional:* {profesional}\n📍 *Ubicación:* {ubicacion}\n\nAgradecemos tu puntualidad y asistencia.\nEn caso de llegar después y tener clientes en espera, la cita podrá reprogramarse según disponibilidad.\n\n¡Te esperamos 💈!\nvatosalfa.com\n\nhttps://vatosalfa.com/terminos\nhttps://vatosalfa.com/privacidad');
  const [whatsappReminderTemplate, setWhatsappReminderTemplate] = useState<string>('¡Hola *{nombre}*, te recordamos tu cita💈\n\n📅 *Fecha:* {fecha}\n⏰ *Hora:* {hora}\n👤 *Profesional:* {profesional}\n💈 *Servicio(s):* {servicios}\n📍 *Ubicación:* {ubicacion}\n\n⚠️ IMPORTANTE: Para mantener tu espacio reservado, por favor confirma respondiendo a este mensaje a más tardar 30 minutos antes de tu hora de cita. De lo contrario, la cita se cancelará automáticamente para liberar el turno.\nAgradecemos tu puntualidad. En caso de llegar con retraso y haber clientes en espera, la cita se reprogramará según disponibilidad.\n\nResponde este mensaje con:\n*Confirmar*\n*Reagendar*\n*Cancelar*\n\nvatosalfa.com\nhttps://vatosalfa.com/terminos\nhttps://vatosalfa.com/privacidad');

  const { toast } = useToast();
  const { db, user } = useAuth();
  const isStaff = user?.role === 'Staff';
  const canViewPhone = useMemo(() => {
    if (isStaff) return false;
    if (user?.role === 'Administrador general' || user?.role === 'Administrador local' || user?.role === 'Recepcionista') return true;
    return Boolean(user?.permissions?.includes('ver_numero_telefono'));
  }, [user, isStaff]);

  const { data: locales } = useFirestoreQuery<Local>('locales');
  const { data: professionals } = useFirestoreQuery<Profesional>('profesionales');
  const [singleClientDoc, setSingleClientDoc] = useState<Client | null>(null);
  const { data: allUsers } = useFirestoreQuery<any>('usuarios');
  const { data: bookingRulesData } = useFirestoreQuery<ReglasReservasConfig>('configuracion', undefined, where('__name__', '==', 'reglas_reservas'));

  useEffect(() => {
    if (!isOpen || !db || !reservation?.cliente_id) {
      setSingleClientDoc(null);
      return;
    }
    const unsub = onSnapshot(
      doc(db, 'clientes', reservation.cliente_id),
      (snap) => {
        if (snap.exists()) {
          setSingleClientDoc({ id: snap.id, ...(snap.data() as any) } as Client);
        } else {
          setSingleClientDoc(null);
        }
      },
      (err) => {
        console.error('Error listening to client doc:', err);
      }
    );
    return () => unsub();
  }, [isOpen, db, reservation?.cliente_id]);

  const bookingRules = bookingRulesData?.[0] || DEFAULT_BOOKING_RULES;
  const maxInasistenciasPermitidas = bookingRules.max_inasistencias_permitidas ?? 2;
  const isPenalizacionActive = bookingRules.penalizacion_inasistencias_activa ?? true;
  const penalizacionPorcentaje = bookingRules.penalizacion_anticipo_porcentaje ?? 50;

  useEffect(() => {
    if (isOpen && db) {
      getDoc(doc(db, 'configuracion', 'whatsapp')).then(snap => {
        if (snap.exists()) {
          const data = snap.data();
          const confTpl = data.whatsappMessageTemplate || data.whatsappConfirmationTemplate || data.whatsappTemplate;
          if (confTpl) setWhatsappTemplate(confTpl);
          if (data.whatsappReminderTemplate) setWhatsappReminderTemplate(data.whatsappReminderTemplate);
        }
      }).catch(console.error);
    }
  }, [isOpen, db]);

  const isShortNotice = useMemo(() => {
    return isShortNoticeAppointment(reservation);
  }, [reservation]);

  const allProfessionalNames = useMemo(() => {
    if (!professionals) return reservation.professionalNames || 'N/A';

    const profIds = new Set<string>();
    if (reservation.items && reservation.items.length > 0) {
      reservation.items.forEach(i => {
        if (i.barbero_id) profIds.add(i.barbero_id);
      });
    }
    if (profIds.size === 0 && reservation.barbero_id) {
      profIds.add(reservation.barbero_id);
    }
    if (profIds.size === 0) return reservation.professionalNames || 'N/A';

    const names = Array.from(profIds)
      .map(id => {
        const prof = professionals.find(p => p.id === id);
        return prof?.publicName || prof?.name;
      })
      .filter(Boolean);

    return names.length > 0 ? names.join(', ') : (reservation.professionalNames || 'N/A');
  }, [reservation.items, reservation.barbero_id, reservation.professionalNames, professionals]);

  // Cliente completo (desde BD o reservation.customer)
  const clientData: Client | null = useMemo(() => {
    if (singleClientDoc) return singleClientDoc;
    return reservation.customer || null;
  }, [singleClientDoc, reservation.customer]);

  // Historial de reservas del cliente para métricas en vivo sincronizadas con su ficha
  const [clientReservations, setClientReservations] = useState<Reservation[]>([]);

  useEffect(() => {
    if (!clientData?.id || !db || !isOpen) {
      setClientReservations([]);
      return;
    }

    let isSubscribed = true;
    const fetchClientReservations = async () => {
      try {
        const q = query(
          collection(db, 'reservas'),
          where('cliente_id', '==', clientData.id)
        );
        const snap = await getDocs(q);
        if (isSubscribed) {
          const list = snap.docs.map(d => ({ id: d.id, ...d.data() } as Reservation));
          setClientReservations(list);
        }
      } catch (err) {
        console.error("Error checking client reservations:", err);
      }
    };
    fetchClientReservations();
    return () => { isSubscribed = false; };
  }, [clientData?.id, db, isOpen]);

  // Estadísticas del cliente sincronizadas con su historial real
  const clientStats = useMemo(() => {
    if (!clientData) {
      return { totalCitas: 0, asistidasCount: 0, inasistenciasCount: 0, canceladasCount: 0 };
    }

    if (clientReservations.length > 0) {
      const total = clientReservations.length;
      const asistidas = clientReservations.filter(r => r.estado === 'Asiste' || r.estado === 'Pagado' || r.pago_estado === 'Pagado').length;
      const inasistencias = clientReservations.filter(r => r.estado === 'No asiste').length;
      const canceladas = clientReservations.filter(r => r.estado === 'Cancelado').length;

      return {
        totalCitas: Math.max(total, Number(clientData.citas_totales) || 0),
        asistidasCount: Math.max(asistidas, Number(clientData.citas_asistidas) || 0),
        inasistenciasCount: Math.max(inasistencias, Number(clientData.citas_no_asistidas) || 0),
        canceladasCount: Math.max(canceladas, Number(clientData.citas_canceladas) || 0),
      };
    }

    return {
      totalCitas: Number(clientData.citas_totales) || 0,
      asistidasCount: Number(clientData.citas_asistidas) || 0,
      inasistenciasCount: Number(clientData.citas_no_asistidas) || 0,
      canceladasCount: Number(clientData.citas_canceladas) || 0,
    };
  }, [clientData, clientReservations]);

  const unattendedCount = clientStats.inasistenciasCount;

  const isNewClient = useMemo(() => {
    if (!clientData) return false;
    return clientStats.totalCitas === 0;
  }, [clientData, clientStats.totalCitas]);

  const isClientExempt = Boolean(
    clientData?.exento_anticipo === true &&
    Number(clientData?.faltas_desde_exencion || 0) < 2
  );
  const isReservationExempt = Boolean(reservation.exento_anticipo === true || isClientExempt);

  const hasUnattendedAlert = !isReservationExempt && isPenalizacionActive && unattendedCount >= maxInasistenciasPermitidas;

  // Resolución de nombre de quién agendó la cita
  const resolvedCreatorName = useMemo(() => {
    const raw = (reservation.creada_por || reservation.creado_por || (reservation as any).created_by || '').trim();

    // 1. Si viene como 'admin' o vacío en una cita de recepción/agenda
    if (!raw || raw.toLowerCase() === 'admin' || raw.toLowerCase() === 'administrador') {
      const adminUser = allUsers?.find((u: any) => u.role === 'Administrador general' || u.email === 'vatosalfa@gmail.com');
      if (adminUser?.name) return adminUser.name;
      if (user?.role === 'Administrador general' && user?.displayName) return user.displayName;
      return 'José Alejandro Pacheco';
    }

    // 2. Si coincide con un usuario de la colección `usuarios` (UID, correo o nombre)
    const foundUser = allUsers?.find((u: any) => 
      u.id === raw || 
      u.uid === raw || 
      (u.email && u.email.toLowerCase() === raw.toLowerCase()) ||
      (u.name && u.name.toLowerCase() === raw.toLowerCase())
    );
    if (foundUser?.name) return foundUser.name;

    // 3. Si coincide con un profesional de la colección `profesionales`
    const foundProf = professionals?.find(p => 
      p.id === raw || 
      (p.email && p.email.toLowerCase() === raw.toLowerCase()) ||
      (p.name && p.name.toLowerCase() === raw.toLowerCase())
    );
    if (foundProf?.name) return foundProf.name;

    // 4. Si es un correo, limpiar el dominio
    if (raw.includes('@')) {
      const prefix = raw.split('@')[0];
      return prefix.charAt(0).toUpperCase() + prefix.slice(1);
    }

    return raw;
  }, [reservation.creada_por, reservation.creado_por, (reservation as any).created_by, allUsers, professionals, user]);

  // Canal de creación y auditoría
  const originInfo = useMemo(() => {
    const canal = (reservation.canal_reserva || reservation.origen || '').toLowerCase();
    const notas = String((reservation as any).notas || '').toLowerCase();

    const JanetAvatarIcon = ({ className }: { className?: string }) => (
      <img
        src="/janet-avatar.png"
        alt="Janeth"
        className={cn("rounded-full object-cover ring-1 ring-blue-500 shrink-0", className)}
      />
    );

    // 1. Chatbot / Janet (Chat App)
    if (
      canal.includes('chatbot') ||
      canal.includes('janet') ||
      canal.includes('bot') ||
      notas.includes('asistente virtual')
    ) {
      return {
        type: 'chatbot',
        label: 'Janeth (Chat App)',
        badgeTitle: 'Janeth (Chat App)',
        icon: JanetAvatarIcon,
        accentColor: 'text-blue-600 dark:text-blue-400',
        badgeClass: 'border-blue-500/40 bg-blue-50 text-blue-700 dark:bg-blue-950/50 dark:text-blue-300',
        cardBg: 'bg-blue-50/40 dark:bg-blue-950/15 border-blue-200/60 dark:border-blue-800/40',
        creator: 'Janeth (Agente Inteligente)',
        description: 'Cita agendada de forma automática por la agente inteligente Janeth a través del chat de la aplicación.',
      };
    }

    // 2. App Móvil (Cliente por su cuenta)
    if (canal.includes('app') || canal.includes('mobile') || notas.includes('app vatos alfa')) {
      return {
        type: 'app',
        label: 'App Móvil Vatos Alfa',
        badgeTitle: 'App Móvil',
        icon: Smartphone,
        accentColor: 'text-sky-500',
        badgeClass: 'border-sky-500/40 bg-sky-500/10 text-sky-500',
        cardBg: 'bg-sky-500/5 border-sky-500/20',
        creator: reservation.creada_por ? resolvedCreatorName : 'Cliente (Vía App)',
        description: 'Cita reservada directamente por el cliente desde la aplicación móvil oficial de Vatos Alfa.',
      };
    }

    // 3. Sitio Web Público
    if (canal.includes('web') || canal.includes('sitio') || canal.includes('publica')) {
      return {
        type: 'web',
        label: 'Sitio Web Público',
        badgeTitle: 'Sitio Web',
        icon: Globe,
        accentColor: 'text-blue-400',
        badgeClass: 'border-blue-500/30 bg-blue-500/10 text-blue-400',
        cardBg: 'bg-slate-50/80 dark:bg-slate-900/40 border-border/60',
        creator: reservation.creada_por ? resolvedCreatorName : 'Cliente (En Línea)',
        description: 'Cita reservada directamente por el cliente desde el sitio web público.',
      };
    }

    // 4. Agenda Sucursal (Recepción / Manual) - Predeterminada
    return {
      type: 'agenda',
      label: 'Agenda Sucursal (Recepción)',
      badgeTitle: 'Agenda Sucursal',
      icon: Laptop,
      accentColor: 'text-blue-600 dark:text-blue-400',
      badgeClass: 'border-blue-500/30 bg-blue-50/80 text-blue-700 dark:bg-blue-950/40 dark:text-blue-300',
      cardBg: 'bg-slate-50/80 dark:bg-slate-900/40 border-slate-200/80 dark:border-slate-800/60',
      creator: resolvedCreatorName,
      description: `Cita registrada manualmente en recepción por ${resolvedCreatorName}.`,
    };
  }, [reservation.canal_reserva, reservation.origen, reservation.creada_por, resolvedCreatorName]);

  // Formateo de fecha y hora exacta de creación
  const creationFormattedDate = useMemo(() => {
    const raw = reservation.creado_en || (reservation as any).createdAt || (reservation as any).creada_el;
    if (!raw) return null;
    try {
      let d: Date | null = null;
      if (typeof (raw as any).toDate === 'function') {
        d = (raw as any).toDate();
      } else if (typeof (raw as any).seconds === 'number') {
        d = new Date((raw as any).seconds * 1000);
      } else if (typeof raw === 'string' || typeof raw === 'number') {
        d = new Date(raw);
      }
      if (d && !isNaN(d.getTime())) {
        return {
          full: format(d, "EEEE dd 'de' MMMM, yyyy 'a las' hh:mm a", { locale: es }),
          short: `${format(d, "dd/MM/yyyy", { locale: es })} - ${format(d, "hh:mm a", { locale: es })}`,
        };
      }
    } catch (e) {
      console.error('Error formatting creation date:', e);
    }
    return null;
  }, [reservation.creado_en, (reservation as any).createdAt, (reservation as any).creada_el]);

  // Notas o especificaciones enviadas por el cliente al agendar
  const customerBookingNotes = useMemo(() => {
    const direct =
      (reservation as any).notas_cliente ||
      (reservation as any).especificaciones ||
      (reservation as any).comentarios_cliente;
    if (direct && typeof direct === 'string' && direct.trim()) {
      return direct.trim();
    }
    const rawNotas = (reservation.notas || '').trim();
    if (!rawNotas) return '';
    const lower = rawNotas.toLowerCase();
    if (
      lower === 'agendado desde app vatos alfa' ||
      lower === 'agendado desde la web' ||
      lower === 'agendada desde la web' ||
      lower === 'agendado desde app' ||
      lower === 'agendado por asistente virtual janet' ||
      lower === 'agendado por janet'
    ) {
      return '';
    }
    return rawNotas;
  }, [reservation.notas, (reservation as any).notas_cliente, (reservation as any).especificaciones, (reservation as any).comentarios_cliente]);

  if (!reservation) return null;

  const handleCancelClick = () => {
    setIsCancelModalOpen(true);
  };

  const handleCancelReservation = async (reservationId: string, reason: string) => {
    setIsCancelModalOpen(false);

    const isSandboxRes = (reservation as any).isSandbox;
    if (!reservation.cliente_id && !isSandboxRes || !db) {
      toast({ variant: 'destructive', title: "Error", description: "La reserva no tiene un cliente asociado o la base de datos no está disponible." });
      return;
    }

    try {
      let refundSummaryDesc = "El estado de la reserva ha sido actualizado a 'Cancelado'.";
      if (isSandboxRes) {
        const resRef = doc(db, 'reservas_sandbox', reservationId);
        await updateDoc(resRef, { estado: 'Cancelado', motivo_cancelacion: reason || '' });
      } else {
        let handledViaApi = false;
        try {
          const idToken = await firebaseClientAuth.currentUser?.getIdToken();
          if (idToken) {
            const resp = await fetch('/api/wallet/refund-reservation', {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${idToken}`,
              },
              body: JSON.stringify({ reservationId, reason: reason || 'Cancelada en Recepción' }),
            });
            if (resp.ok) {
              const rJson = await resp.json();
              handledViaApi = true;
              if (Number(rJson?.refundedAmount) > 0) {
                refundSummaryDesc = `Cancelación a tiempo: se abonaron $${Number(rJson.refundedAmount).toFixed(2)} MXN al Saldo Pase Alfa del cliente.`;
              } else if (Number(rJson?.retainedAmount) > 0) {
                refundSummaryDesc = `Cancelación tardía (< 2h): se retuvo el anticipo de $${Number(rJson.retainedAmount).toFixed(2)} MXN.`;
              }
            }
          }
        } catch (apiErr) {
          console.warn('[Modal] Fallback a transacción local en cancelación:', apiErr);
        }

        if (!handledViaApi) {
          await runTransaction(db, async (transaction) => {
            if (!db) throw new Error("Database not available in transaction");
            const resRef = doc(db, 'reservas', reservationId);
            const clientRef = doc(db, 'clientes', reservation.cliente_id!);

            transaction.update(resRef, { estado: 'Cancelado', motivo_cancelacion: reason || '' });
            transaction.update(clientRef, {
              citas_canceladas: increment(1)
            });
          });
        }

        sendBookingCancellationAction(reservationId, reason).catch((err) => {
          console.error("[Modal] Error al enviar correo de cancelación:", err);
        });
      }

      toast({
        title: "Reserva Cancelada",
        description: isSandboxRes
          ? "La reserva de prueba ha sido cancelada en Sandbox."
          : refundSummaryDesc,
      });

      await logAuditAction({
        action: 'Cancelar Reserva',
        details: `Se canceló la cita del cliente ${reservation.customer?.nombre || 'Desconocido'}. Motivo: ${reason || 'No especificado'}. Fecha: ${reservation.fecha} a las ${reservation.hora_inicio}.`,
        userId: user?.uid || 'unknown',
        userName: user?.displayName || user?.email || 'Unknown',
        userRole: user?.role,
        severity: 'warning',
        localId: reservation.local_id || 'unknown'
      });

      onOpenChange(false);
      onUpdateStatus(reservationId, 'Cancelado');

    } catch (error) {
      console.error("Error canceling reservation: ", error);
      toast({
        variant: "destructive",
        title: "Error",
        description: "No se pudo cancelar la reserva. Inténtalo de nuevo.",
      });
    }
  };

  const [isReactivating, setIsReactivating] = useState(false);
  const [showExemptBox, setShowExemptBox] = useState(false);
  const [exemptAuthCode, setExemptAuthCode] = useState('');
  const [exemptReason, setExemptReason] = useState('');
  const [isValidatingExempt, setIsValidatingExempt] = useState(false);

  const handleExemptDepositWithCode = async () => {
    if (!reservation?.id || !db) return;
    if (!exemptAuthCode.trim()) {
      toast({ variant: 'destructive', title: 'Código requerido', description: 'Ingresa el código de autorización de 4 dígitos o código maestro.' });
      return;
    }
    if (!exemptReason.trim()) {
      toast({ variant: 'destructive', title: 'Motivo requerido', description: 'Especifica el motivo por el cual se exenta el anticipo.' });
      return;
    }

    setIsValidatingExempt(true);
    try {
      const isSandboxRes = Boolean((reservation as any).isSandbox);
      const targetCol = isSandboxRes ? 'reservas_sandbox' : 'reservas';
      const resRef = doc(db, targetCol, reservation.id);

      // Verificar en vivo si el cliente ya pagó anticipo segundos antes (evita borrar un anticipo acreditado)
      const freshSnap = await getDoc(resRef);
      if (freshSnap.exists()) {
        const freshData = freshSnap.data() || {};
        const paidAmt = Math.max(
          Number(freshData.anticipo_pagado || 0),
          Number(freshData.anticipoPagado || 0),
          Number(freshData.monto_pagado_real || 0),
          Number(freshData.monto_pagado || 0)
        );
        const st = String(freshData.pago_estado || '').trim();
        const alreadyPaid =
          paidAmt > 0 ||
          st === 'deposit_paid' ||
          st === 'anticipo_pagado' ||
          st === 'Pagado' ||
          st === 'pagado' ||
          Boolean(freshData.mercado_pago_id || freshData.deposit_payment_id || freshData.deposit_paid_at);

        if (alreadyPaid) {
          toast({
            title: 'Esta cita ya tiene anticipo pagado',
            description: `Se detectó un pago acreditado de $${paidAmt.toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} MXN. No se aplicó exención para conservar el anticipo intacto.`,
          });
          setShowExemptBox(false);
          setIsValidatingExempt(false);
          return;
        }
      }

      const validation = await validateAndConsumeAuthCode({
        db,
        code: exemptAuthCode.trim(),
        requiredPermission: 'exempt_deposits',
        usedBy: user?.displayName || user?.email || 'Recepción',
        usedInModule: 'Exención de Anticipo en Detalle de Reserva',
        usedDetails: `Cliente: ${formatClientName(clientData?.nombre, clientData?.apellido)} | Cita: ${reservation.fecha} ${reservation.hora_inicio} | Motivo: ${exemptReason.trim()}`,
      });

      if (!validation.valid) {
        toast({
          variant: 'destructive',
          title: 'Código inválido',
          description: validation.errorMessage || 'El código ingresado no es válido o ya fue utilizado.',
        });
        setIsValidatingExempt(false);
        return;
      }

      await updateDoc(resRef, {
        exento_anticipo: true,
        exento_por: validation.codeName || 'Código de Autorización',
        exento_motivo: exemptReason.trim(),
        exento_codigo: validation.isOneTime ? `${exemptAuthCode.trim()} (1 uso)` : (validation.codeName || 'Código Maestro'),
        exento_en: new Date().toISOString(),
        requiere_anticipo: false,
        anticipo_esperado: 0,
        estado: 'Confirmado',
        pago_estado: 'Pendiente',
      });

      await logAuditAction({
        action: 'Exención de Anticipo con Código',
        details: `Se omitió el anticipo de la cita de ${formatClientName(clientData?.nombre, clientData?.apellido)} (${reservation.fecha} ${reservation.hora_inicio}). Autorizado por: ${validation.codeName || 'Código'}. Motivo: ${exemptReason.trim()}.`,
        userId: user?.uid || 'unknown',
        userName: user?.displayName || user?.email || 'Unknown',
        userRole: user?.role,
        severity: 'warning',
        localId: reservation.local_id || 'unknown',
      });

      toast({
        title: 'Anticipo Exentado y Cita Confirmada',
        description: `Autorizado con ${validation.codeName || 'código'}. La cita pasó al 100% de espacio confirmado.`,
      });

      setShowExemptBox(false);
      setExemptAuthCode('');
      setExemptReason('');
      onUpdateStatus(reservation.id, 'Confirmado');
    } catch (error) {
      console.error('Error exentando anticipo:', error);
      toast({
        variant: 'destructive',
        title: 'Error',
        description: 'No se pudo exentar el anticipo. Intenta nuevamente.',
      });
    } finally {
      setIsValidatingExempt(false);
    }
  };

  const handleReactivateReservation = async (newStatus: string = 'Confirmado') => {
    if (!reservation?.id || !db || isReactivating) return;
    setIsReactivating(true);
    try {
      const isSandboxRes = Boolean((reservation as any).isSandbox);
      const targetCol = isSandboxRes ? 'reservas_sandbox' : 'reservas';
      const resRef = doc(db, targetCol, reservation.id);

      const needsDepositOnReactivate = !isReservationExempt && !isDepositPaid && reservation.pago_estado !== 'Pagado' && (
        hasUnattendedAlert ||
        reservation.requiere_anticipo ||
        (bookingRules.anticipo_horario_apertura_activo !== false && isOpeningHourTime(reservation.hora_inicio, bookingRules.anticipo_horario_apertura_hora || '10:00', bookingRules.anticipo_horario_apertura_hora_fin || '10:30')) ||
        (bookingRules.anticipo_monto_minimo_activo !== false && (reservation.precio ?? (reservation as any).total ?? 0) >= (Number(bookingRules.anticipo_monto_minimo) || 190))
      );

      const finalStatus = needsDepositOnReactivate ? 'Reservado' : newStatus;
      const updatePayload: any = {
        estado: finalStatus,
        cancelada_automaticamente: deleteField(),
        motivo_cancelacion: deleteField(),
        cancelado_en: deleteField(),
      };
      if (needsDepositOnReactivate) {
        updatePayload.pago_estado = 'pendiente_anticipo';
        updatePayload.requiere_anticipo = true;
        updatePayload.creado_en = new Date();
      } else {
        updatePayload.requiere_anticipo = false;
        updatePayload.anticipo_esperado = 0;
        if (reservation.pago_estado === 'pendiente_anticipo') {
          updatePayload.pago_estado = 'Pendiente';
        }
      }

      await updateDoc(resRef, updatePayload);

      // Decrementar citas_canceladas en el perfil del cliente si aplica
      if (!isSandboxRes && reservation.cliente_id) {
        try {
          const clientRef = doc(db, 'clientes', reservation.cliente_id);
          const cSnap = await getDoc(clientRef);
          if (cSnap.exists()) {
            const currentCancelled = Number(cSnap.data()?.citas_canceladas) || 0;
            if (currentCancelled > 0) {
              await updateDoc(clientRef, { citas_canceladas: increment(-1) });
            }
          }
        } catch (cErr) {
          console.warn('Error decrementando citas_canceladas del cliente:', cErr);
        }
      }

      toast({
        title: 'Cita Reactivada',
        description: needsDepositOnReactivate
          ? 'La cita fue reactivada con 30 minutos de tolerancia para cubrir o exentar el anticipo.'
          : `La cita ha sido reactivada en estado "${finalStatus}".`,
      });

      onUpdateStatus(reservation.id, finalStatus);
    } catch (err: any) {
      console.error('Error reactivando cita:', err);
      toast({
        variant: 'destructive',
        title: 'Error',
        description: 'No se pudo reactivar la cita. Inténtalo de nuevo.',
      });
    } finally {
      setIsReactivating(false);
    }
  };

  const handleViewPayment = async () => {
    if (!db) return;
    setIsLoadingSale(true);
    try {
      let saleData: Sale | null = null;
      let saleId: string | null = null;

      const salesQuery = query(collection(db, 'ventas'), where('reservationId', '==', reservation.id));
      const salesSnapshot = await getDocs(salesQuery);

      if (!salesSnapshot.empty) {
        const candidates = salesSnapshot.docs
          .map((d) => ({ id: d.id, data: d.data() as Sale & Record<string, any> }))
          .filter(({ data }) => {
            const st = String(data.estado_venta || data.status || '').toLowerCase();
            return st !== 'cancelada' && st !== 'cancelled' && data.pago_estado !== 'Anulado' && data.pago_estado !== 'Cancelado';
          });

        const getSaleScore = (entry: { id: string; data: Sale & Record<string, any> }) => {
          const d = entry.data;
          const isDepositDoc = d.tipo_venta === 'anticipo' || entry.id.startsWith('deposit_') || d.pago_estado === 'deposit_paid';
          const isAbsorbed = Boolean(d.absorbed_in_sale_id);
          const isFinalPaid = d.pago_estado === 'Pagado' && !isDepositDoc && !isAbsorbed;
          let score = 0;
          if (isFinalPaid) score += 1000;
          if (!isAbsorbed) score += 500;
          if (!isDepositDoc) score += 200;
          if (d.pago_estado === 'Pagado') score += 100;
          return score;
        };

        const getSaleTs = (d: any): number => {
          const raw = d.fecha_pago || d.fecha_hora_venta || d.creado_en;
          if (raw?.seconds) return raw.seconds * 1000;
          if (raw?.toMillis) return raw.toMillis();
          if (typeof raw === 'string') {
            const parsed = Date.parse(raw);
            return isNaN(parsed) ? 0 : parsed;
          }
          return 0;
        };

        const sorted = (candidates.length > 0 ? candidates : salesSnapshot.docs.map((d) => ({ id: d.id, data: d.data() as Sale & Record<string, any> })))
          .sort((a, b) => {
            const scoreDiff = getSaleScore(b) - getSaleScore(a);
            if (scoreDiff !== 0) return scoreDiff;
            const tsDiff = getSaleTs(b.data) - getSaleTs(a.data);
            if (tsDiff !== 0) return tsDiff;
            return (Number(b.data.total) || 0) - (Number(a.data.total) || 0);
          });

        saleId = sorted[0].id;
        saleData = sorted[0].data as Sale;
      }

      if (saleData && saleId) {
        setSaleForReservation({ ...saleData, id: saleId, client: reservation.customer });
        setIsSaleDetailModalOpen(true);
      } else {
        toast({
          variant: 'destructive',
          title: 'Venta no encontrada',
          description: 'No se encontró el comprobante de pago vinculado a esta cita.',
        });
      }
    } catch (error) {
      console.error("Error fetching sale details:", error);
      toast({ variant: 'destructive', title: 'Error', description: 'No se pudieron obtener los detalles del pago.' });
    } finally {
      setIsLoadingSale(false);
    }
  };

  const handleResendEmail = async () => {
    if (!reservation.id) return;

    if ((reservation as any).isSandbox) {
      toast({
        title: "Modo Sandbox",
        description: "En citas de prueba (Sandbox) el envío de correos reales a clientes está desactivado.",
      });
      return;
    }

    if (!reservation.customer?.correo) {
      toast({
        title: "Atención",
        description: "El cliente no cuenta con correo electrónico registrado.",
        variant: "destructive"
      });
      return;
    }

    setIsSendingEmail(true);
    try {
      const resendFn = httpsCallable(functions, 'resendReservationConfirmation');
      const result = await resendFn({ reservationId: reservation.id });
      const data = result.data as any;

      if (data?.warning) {
        toast({ title: "Atención", description: data.warning, variant: "destructive" });
      } else {
        toast({ title: "Correo enviado", description: "Se ha enviado la confirmación al cliente." });
      }
    } catch (error: any) {
      console.error("Error sending email:", error);
      toast({ variant: "destructive", title: "Error", description: error.message || "No se pudo enviar el correo." });
    } finally {
      setIsSendingEmail(false);
    }
  };

  const generateWhatsAppMessage = () => {
    if (!reservation.customer) return '';
    
    let servicesText = '';
    if (reservation.items && reservation.items.length > 0) {
      servicesText = reservation.items.map(i => i.nombre || i.servicio).join(', ');
    } else {
      servicesText = (reservation as any).servicio || 'Servicio';
    }

    let dateStr = reservation.fecha;
    try {
        dateStr = format(parseISO(reservation.fecha), "EEEE, dd 'de' MMMM, yyyy", { locale: es });
        dateStr = dateStr.charAt(0).toUpperCase() + dateStr.slice(1);
    } catch(e) {}

    const local = locales?.find(l => l.id === reservation.local_id);
    const locationStr = local ? `${local.name} (${local.address})` : 'VATOS ALFA Barber Shop';

    const message = whatsappTemplate
        .replace(/{nombre}/gi, formatClientName(reservation.customer.nombre, reservation.customer.apellido))
        .replace(/{cliente}/gi, formatClientName(reservation.customer.nombre, reservation.customer.apellido))
        .replace(/{servicios}/gi, servicesText)
        .replace(/{servicio}/gi, servicesText)
        .replace(/{fecha}/gi, dateStr)
        .replace(/{hora}/gi, reservation.hora_inicio || '')
        .replace(/{horario}/gi, reservation.hora_inicio || '')
        .replace(/{profesional}/gi, allProfessionalNames)
        .replace(/{barbero}/gi, allProfessionalNames)
        .replace(/{ubicacion}/gi, locationStr)
        .replace(/{sucursal}/gi, locationStr);
    
    return encodeURIComponent(message);
  };

  const generateWhatsAppReminderMessage = () => {
    if (!reservation.customer) return '';
    let dateStr = reservation.fecha;
    try {
        dateStr = format(parseISO(reservation.fecha + 'T12:00:00'), "EEEE, dd 'de' MMMM", { locale: es });
        dateStr = dateStr.charAt(0).toUpperCase() + dateStr.slice(1);
    } catch(e) {}
    const local = locales?.find(l => l.id === reservation.local_id);
    const locationStr = local ? `${local.name} (${local.address})` : 'VATOS ALFA Barber Shop';

    let servicesText = '';
    if (reservation.items && reservation.items.length > 0) {
      servicesText = reservation.items.map(i => i.nombre || i.servicio).join(', ');
    } else {
      servicesText = (reservation as any).servicio || 'Servicio';
    }

    const message = whatsappReminderTemplate
        .replace(/{nombre}/gi, formatClientName(reservation.customer.nombre, reservation.customer.apellido))
        .replace(/{cliente}/gi, formatClientName(reservation.customer.nombre, reservation.customer.apellido))
        .replace(/{servicios}/gi, servicesText)
        .replace(/{servicio}/gi, servicesText)
        .replace(/{fecha}/gi, dateStr)
        .replace(/{hora}/gi, reservation.hora_inicio || '')
        .replace(/{horario}/gi, reservation.hora_inicio || '')
        .replace(/{profesional}/gi, allProfessionalNames)
        .replace(/{barbero}/gi, allProfessionalNames)
        .replace(/{ubicacion}/gi, locationStr)
        .replace(/{sucursal}/gi, locationStr);
    
    return encodeURIComponent(message);
  };

  const matchedClient = singleClientDoc;

  const effectivePhone = useMemo(() => {
    return (
      reservation.customer?.telefono ||
      (reservation as any).cliente_telefono ||
      (reservation as any).telefonoCliente ||
      (reservation as any).telefono ||
      matchedClient?.telefono ||
      ''
    ).trim();
  }, [
    reservation.customer?.telefono,
    (reservation as any).cliente_telefono,
    (reservation as any).telefonoCliente,
    (reservation as any).telefono,
    matchedClient?.telefono,
  ]);

  const handleWhatsAppClick = async (type: 'confirmation' | 'reminder') => {
    if (!effectivePhone || !db) return;
    const rawTel = String(effectivePhone).trim();
    const phone = rawTel.replace(/\D/g, '');
    const formattedPhone = !rawTel.startsWith('+') && phone.length === 10 ? '52' + phone : phone;
    
    const message = type === 'confirmation' ? generateWhatsAppMessage() : generateWhatsAppReminderMessage();
    
    window.open(`https://wa.me/${formattedPhone}?text=${message}`, '_blank');
    
    try {
      const targetCol = (reservation as any).isSandbox ? 'reservas_sandbox' : 'reservas';
      await updateDoc(doc(db, targetCol, reservation.id), {
        [type === 'confirmation' ? 'whatsappConfirmationSent' : 'whatsappReminderSent']: true
      });
      toast({ title: 'Estado actualizado', description: 'Se marcó el mensaje como enviado.', variant: 'default' });
    } catch(e) {
      console.error("Error updating whatsapp status", e);
    }
  };

  const currentLocal = locales?.find(l => l.id === reservation.local_id);
  const totalAmount = reservation.precio ?? (reservation as any).total ?? 0;
  const rawExpectedDepositAmount = Number((reservation as any).anticipo_esperado || reservation.monto_anticipo || 0);
  const rawDepositPaid = Number(
    reservation.anticipo_pagado ||
    reservation.anticipoPagado ||
    reservation.monto_pagado_real ||
    reservation.monto_pagado ||
    (totalAmount > 0 && reservation.saldo_pendiente !== undefined && Number(reservation.saldo_pendiente) < totalAmount
      ? Math.max(0, totalAmount - Number(reservation.saldo_pendiente))
      : 0) ||
    0
  );
  const isDepositPaid = Boolean(
    (rawDepositPaid > 0 || reservation.pago_estado === 'deposit_paid' || reservation.pago_estado === 'anticipo_pagado') &&
    reservation.pago_estado !== 'pendiente_anticipo' &&
    reservation.pago_estado !== 'pending_payment' &&
    reservation.pago_estado !== 'Pendiente' &&
    reservation.pago_estado !== 'pendiente'
  );
  const depositAmount = isDepositPaid ? rawDepositPaid : 0;
  const balancePending = reservation.pago_estado === 'Pagado'
    ? 0
    : Math.max(0, totalAmount - depositAmount);

  // Determinar si la cita ya concluyó (estrictamente pagada al 100% y en estado Asiste/Completado, o fecha pasada si ya fue pagada)
  const todayStr = format(new Date(), 'yyyy-MM-dd');
  const isPastDate = Boolean(reservation.fecha && reservation.fecha < todayStr);
  const isFullyPaidAndAttended = Boolean(
    (reservation.estado === 'Asiste' || reservation.estado === 'Completado' || reservation.estado === 'Venta completada') &&
    reservation.pago_estado === 'Pagado'
  );
  const isConcluded = reservation.pago_estado === 'Pagado' && (isPastDate || isFullyPaidAndAttended);

  // Determinar si la cita realmente requiere anticipo (por inasistencias, franja de apertura 10:00 a 10:30 AM, regla >= umbral o estado)
  const isOpeningRuleRequired = Boolean(
    bookingRules.anticipo_horario_apertura_activo !== false &&
    isOpeningHourTime(
      reservation.hora_inicio,
      bookingRules.anticipo_horario_apertura_hora || '10:00',
      bookingRules.anticipo_horario_apertura_hora_fin || '10:30'
    )
  );
  const isAmountRuleRequired = Boolean(
    bookingRules.anticipo_monto_minimo_activo !== false &&
    totalAmount >= (Number(bookingRules.anticipo_monto_minimo) || 190)
  );
  const isAnticipoRequired = !isReservationExempt && Boolean(
    hasUnattendedAlert ||
    reservation.requiere_anticipo ||
    reservation.pago_estado === 'pendiente_anticipo' ||
    (rawExpectedDepositAmount > 0 && reservation.pago_estado !== 'Pagado' && !isDepositPaid) ||
    (isOpeningRuleRequired && reservation.pago_estado !== 'Pagado' && !isDepositPaid) ||
    (isAmountRuleRequired && reservation.pago_estado !== 'Pagado' && !isDepositPaid)
  );
  const fallbackDepositPct = hasUnattendedAlert
    ? (Number(bookingRules.penalizacion_anticipo_porcentaje) || 50)
    : isOpeningRuleRequired
    ? (Number(bookingRules.anticipo_horario_apertura_porcentaje || bookingRules.anticipo_porcentaje_defecto) || 50)
    : (Number(bookingRules.anticipo_porcentaje_defecto) || 50);
  const ruleExpectedDeposit = (!isReservationExempt && reservation.pago_estado !== 'Pagado' && (hasUnattendedAlert || isOpeningRuleRequired || isAmountRuleRequired) && totalAmount > 0)
    ? Math.round(totalAmount * (fallbackDepositPct / 100))
    : 0;
  const expectedDepositAmount = Math.max(
    rawExpectedDepositAmount,
    ruleExpectedDeposit,
    (isAnticipoRequired && totalAmount > 0 && rawExpectedDepositAmount <= 0)
      ? Math.round(totalAmount * (fallbackDepositPct / 100))
      : 0
  );
  const depositRemaining = (!isReservationExempt && reservation.pago_estado !== 'Pagado')
    ? Math.max(0, expectedDepositAmount - depositAmount)
    : 0;

  // Tolerancia de 30 minutos para anticipo
  const rawTol = Number(bookingRules.tolerancia_anticipo_minutos) || 30;
  const toleranceMins = rawTol === 20 ? 30 : rawTol;
  const rawCreated = reservation.creado_en || (reservation as any).createdAt || (reservation as any).creada_el;
  let createdMs: number | null = null;
  if (typeof (rawCreated as any)?.toMillis === 'function') {
    createdMs = (rawCreated as any).toMillis();
  } else if (typeof (rawCreated as any)?.toDate === 'function') {
    createdMs = (rawCreated as any).toDate().getTime();
  } else if (typeof (rawCreated as any)?.seconds === 'number') {
    createdMs = (rawCreated as any).seconds * 1000;
  } else if (typeof rawCreated === 'string' || typeof rawCreated === 'number') {
    const t = new Date(rawCreated).getTime();
    if (!isNaN(t)) createdMs = t;
  }

  const nowMs = Date.now();
  const diffMinutes = createdMs ? (nowMs - createdMs) / (1000 * 60) : 0;
  const depositMinutesRemaining = createdMs ? Math.max(0, Math.ceil(toleranceMins - diffMinutes)) : toleranceMins;
  const isDepositExpired = createdMs ? diffMinutes > toleranceMins : false;

  // Auto-sync estado a 'Confirmado' si la cita tiene anticipo pagado pero seguía en 'Reservado' o 'Pendiente de pago'
  const effectiveReservationEstado = (isDepositPaid && (!reservation.estado || reservation.estado === 'Reservado' || reservation.estado === 'Pendiente de pago' || reservation.estado === 'Pendiente de Pago'))
    ? 'Confirmado'
    : (reservation.estado || 'Reservado');

  useEffect(() => {
    if (!isOpen || !reservation?.id || !db) return;
    if (isDepositPaid && (!reservation.estado || reservation.estado === 'Reservado' || reservation.estado === 'Pendiente de pago' || reservation.estado === 'Pendiente de Pago')) {
      const targetCol = (reservation as any).isSandbox ? 'reservas_sandbox' : 'reservas';
      updateDoc(doc(db, targetCol, reservation.id), { estado: 'Confirmado' }).catch(console.error);
    }
  }, [isOpen, reservation?.id, reservation?.estado, isDepositPaid, db]);

  // Manejo de candado de profesional editable (abrir / fijar)
  const [isTogglingLock, setIsTogglingLock] = useState(false);
  const [localLockOverride, setLocalLockOverride] = useState<boolean | null>(null);

  useEffect(() => {
    setLocalLockOverride(null);
  }, [reservation?.id, isOpen]);

  const defaultIsLocked = Boolean(
    reservation.professional_lock !== undefined
      ? reservation.professional_lock
      : (reservation.canal_reserva?.startsWith('web_publica') ||
         reservation.origen?.startsWith('web_publica') ||
         reservation.canal_reserva === 'chatbot' ||
         reservation.origen === 'chatbot')
  );

  const currentIsLocked = localLockOverride !== null ? localLockOverride : defaultIsLocked;

  const handleToggleLock = async () => {
    if (!reservation?.id || !db || isTogglingLock) return;
    const newLockState = !currentIsLocked;
    setIsTogglingLock(true);
    setLocalLockOverride(newLockState);

    try {
      const targetCol = (reservation as any).isSandbox ? 'reservas_sandbox' : 'reservas';
      const resRef = doc(db, targetCol, reservation.id);

      const updatedItems = (reservation.items || []).map((item: any) => ({
        ...item,
        professional_lock: newLockState,
      }));

      await updateDoc(resRef, {
        professional_lock: newLockState,
        items: updatedItems,
      });

      toast({
        title: newLockState ? "Candado cerrado" : "Candado abierto",
        description: newLockState
          ? "El profesional quedó fijado exclusivamente para esta cita."
          : "El candado se abrió. La cita ahora permite reasignación flexible de barbero.",
      });
    } catch (err) {
      console.error("Error toggling professional lock:", err);
      setLocalLockOverride(currentIsLocked);
      toast({
        variant: "destructive",
        title: "Error",
        description: "No se pudo actualizar el estado del candado.",
      });
    } finally {
      setIsTogglingLock(false);
    }
  };

  // Verificación automática en tiempo real con Mercado Pago si la reserva tiene preferencia o anticipo pendiente
  useEffect(() => {
    if (!isOpen || !reservation?.id) return;
    if (reservation.pago_estado === 'Pagado' || isDepositPaid) return;
    const hasMpLinkOrDeposit = Boolean(
      (reservation as any).mercado_pago_preference_id ||
      reservation.mercado_pago_link ||
      reservation.requiere_anticipo ||
      isAnticipoRequired
    );
    if (!hasMpLinkOrDeposit) return;

    let cancelled = false;
    fetch(`/api/mercado-pago-webhook?reservationId=${encodeURIComponent(reservation.id)}`)
      .then(res => res.json())
      .then(data => {
        if (!cancelled && data?.verified) {
          toast({
            title: '¡Anticipo Mercado Pago Acreditado!',
            description: `Se verificó el pago de $${Number(data.amount || 0).toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} MXN y la cita quedó Confirmada.`,
          });
        }
      })
      .catch(err => console.warn('[MP Verify] Background check error:', err));

    return () => {
      cancelled = true;
    };
  }, [isOpen, reservation?.id, reservation.pago_estado, isDepositPaid, isAnticipoRequired]);

  return (
    <>
      <Dialog open={isOpen} onOpenChange={onOpenChange}>
        <DialogContent hideCloseButton={true} className="w-[96vw] sm:max-w-3xl lg:max-w-4xl max-h-[92dvh] flex flex-col p-0 overflow-hidden rounded-2xl shadow-[0_10px_30px_rgba(59,130,246,0.18)] border-2 border-blue-500 bg-background">
          {/* HEADER ESTILO VATOS ALFA */}
          <div className="bg-gradient-to-r from-[#10172b] via-[#1c2847] to-[#12192d] text-white px-4 py-3 sm:px-5 sm:py-3.5 border-b border-[#2d3a60]/60 flex items-center justify-between shrink-0 relative overflow-hidden">
            {/* Haz de luz animado sutil */}
            <div className="header-light-beam" aria-hidden="true" />

            <div className="relative z-10 flex items-center justify-between w-full">
              <div className="flex items-center gap-2.5">
                {/* Icono izquierdo sin contenedor */}
                <originInfo.icon className="h-4 w-4 text-slate-300 shrink-0" />
                <div className="space-y-0.5">
                  <DialogTitle className="text-sm sm:text-base font-bold text-white tracking-wide flex items-center gap-2 flex-wrap leading-tight">
                    <span>Detalle de la Reserva</span>
                    {isConcluded ? (
                      <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-slate-800 text-slate-300 border border-slate-700 tracking-wider uppercase">
                        {isPastDate ? 'Cita Pasada' : 'Cita Concluida'}
                      </span>
                    ) : (reservation as any).isSandbox && (
                      <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-blue-500/20 text-blue-300 border border-blue-400/40 tracking-wider uppercase">
                        Sandbox (Test)
                      </span>
                    )}
                  </DialogTitle>
                  <div className="flex items-center gap-2 text-[11px] text-slate-300 flex-wrap">
                    <span className="font-mono bg-white/10 px-1.5 py-0.5 rounded text-[10px] border border-white/10">
                      ID: {reservation.id?.slice(0, 8)}...
                    </span>
                    {currentLocal && (
                      <>
                        <span>•</span>
                        <span className="text-slate-300 font-medium truncate max-w-[180px]">{currentLocal.name}</span>
                      </>
                    )}
                  </div>
                </div>
              </div>

              {/* Botones de acción y cerrar sin contenedor ni texto */}
              <div className="flex items-center gap-1">
                {onEdit && !isConcluded && (
                  <button
                    type="button"
                    onClick={onEdit}
                    className="h-8 w-8 rounded-lg flex items-center justify-center text-slate-400 hover:text-white hover:bg-white/10 transition-colors"
                    title="Editar cita"
                    aria-label="Editar"
                  >
                    <Pencil className="h-4 w-4" />
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleResendEmail}
                  disabled={isSendingEmail}
                  className="h-8 w-8 rounded-lg flex items-center justify-center text-slate-400 hover:text-white hover:bg-white/10 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                  title="Reenviar confirmación por correo"
                  aria-label="Notificar por correo"
                >
                  {isSendingEmail ? <Loader2 className="h-4 w-4 animate-spin" /> : <Mail className="h-4 w-4" />}
                </button>
                <button
                  type="button"
                  onClick={() => onOpenChange(false)}
                  className="h-8 w-8 rounded-lg flex items-center justify-center text-slate-400 hover:text-white hover:bg-white/10 transition-colors"
                  aria-label="Cerrar modal"
                  title="Cerrar"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>
          </div>

          {/* CONTENIDO EN 2 COLUMNAS PARA TABLET HORIZONTAL (1 COLUMNA EN CELULAR) */}
          <div className="flex-1 overflow-y-auto p-3.5 sm:p-4 text-sm">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5 items-start">

              {/* ================= COLUMNA IZQUIERDA: AUDITORÍA, CLIENTE, HORARIO Y SERVICIOS ================= */}
              <div className="space-y-3">

                {/* 1. ORIGEN Y AUDITORÍA DE LA RESERVA */}
                <div className={cn("px-3 py-2 rounded-xl border transition-all text-xs", originInfo.cardBg)}>
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <div className="flex items-center gap-2 min-w-0 flex-wrap">
                      <div className="flex items-center gap-1.5 shrink-0 pr-2 border-r border-border/50">
                        <TooltipProvider delayDuration={100}>
                          <Tooltip open={activeHintId === 'origin'}>
                            <TooltipTrigger asChild>
                              <button
                                type="button"
                                onMouseEnter={() => setActiveHintId('origin')}
                                onMouseLeave={() => setActiveHintId(null)}
                                onTouchStart={() => setActiveHintId(prev => prev === 'origin' ? null : 'origin')}
                                onClick={(e) => {
                                  e.preventDefault();
                                  setActiveHintId(prev => prev === 'origin' ? null : 'origin');
                                }}
                                className="p-1 text-slate-400 hover:text-blue-400 transition-colors cursor-help focus:outline-none"
                                aria-label={originInfo.label}
                                title={originInfo.label}
                              >
                                <originInfo.icon className={cn("w-4 h-4", originInfo.accentColor)} />
                              </button>
                            </TooltipTrigger>
                            <TooltipContent side="top" className="border-2 border-blue-500 rounded-xl bg-[#0d1424] text-white text-xs font-semibold px-3 py-1.5 shadow-lg">
                              <p>{originInfo.label}</p>
                            </TooltipContent>
                          </Tooltip>
                        </TooltipProvider>

                        <TooltipProvider delayDuration={100}>
                          <Tooltip>
                            <TooltipTrigger asChild>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.preventDefault();
                                  e.stopPropagation();
                                  handleToggleLock();
                                }}
                                disabled={isTogglingLock || isConcluded}
                                className={cn(
                                  "p-1 transition-colors focus:outline-none rounded-md group flex items-center justify-center",
                                  isConcluded ? "cursor-not-allowed opacity-60 text-slate-500" : "cursor-pointer",
                                  currentIsLocked ? "text-slate-400 hover:text-blue-400" : "text-blue-400 hover:text-blue-300"
                                )}
                                aria-label={currentIsLocked ? "Candado cerrado: Clic para abrir" : "Candado abierto: Clic para fijar"}
                                title={currentIsLocked ? "Candado cerrado: Clic para abrir" : "Candado abierto: Clic para fijar"}
                              >
                                {isTogglingLock ? (
                                  <Loader2 className="w-4 h-4 animate-spin text-blue-400" />
                                ) : currentIsLocked ? (
                                  <Lock className="w-4 h-4 text-slate-400 group-hover:text-blue-400 transition-colors" />
                                ) : (
                                  <Unlock className="w-4 h-4 text-blue-400 group-hover:text-blue-300 transition-colors" />
                                )}
                              </button>
                            </TooltipTrigger>
                            <TooltipContent side="top" className="border-2 border-blue-500 rounded-xl bg-[#0d1424] text-white text-xs font-semibold px-3 py-1.5 shadow-lg">
                              <p>
                                {currentIsLocked
                                  ? "Candado cerrado: Barbero fijado por cliente (Clic para abrir)"
                                  : "Candado abierto: Barbero flexible (Clic para fijar)"}
                              </p>
                            </TooltipContent>
                          </Tooltip>
                        </TooltipProvider>

                        {reservation.confirmada_por_cliente && (
                          <TooltipProvider delayDuration={100}>
                            <Tooltip open={activeHintId === 'wa_confirmed'}>
                              <TooltipTrigger asChild>
                                <button
                                  type="button"
                                  onMouseEnter={() => setActiveHintId('wa_confirmed')}
                                  onMouseLeave={() => setActiveHintId(null)}
                                  onTouchStart={() => setActiveHintId(prev => prev === 'wa_confirmed' ? null : 'wa_confirmed')}
                                  onClick={(e) => {
                                    e.preventDefault();
                                    setActiveHintId(prev => prev === 'wa_confirmed' ? null : 'wa_confirmed');
                                  }}
                                  className="p-1 text-blue-400 hover:text-blue-300 transition-colors cursor-help focus:outline-none"
                                  aria-label="Confirmada por WhatsApp"
                                  title="Confirmada por WhatsApp"
                                >
                                  <CheckCircle2 className="w-4 h-4 text-blue-400" />
                                </button>
                              </TooltipTrigger>
                              <TooltipContent side="top" className="border-2 border-blue-500 rounded-xl bg-[#0d1424] text-white text-xs font-semibold px-3 py-1.5 shadow-lg">
                                <p>Confirmada por WhatsApp</p>
                              </TooltipContent>
                            </Tooltip>
                          </TooltipProvider>
                        )}
                      </div>

                      <div className="flex items-center gap-1 min-w-0 text-[11px]">
                        <User className="w-3.5 h-3.5 shrink-0 text-slate-500" />
                        <span className="text-muted-foreground shrink-0">Agendó:</span>
                        <strong className="text-foreground font-semibold truncate max-w-[130px]">{originInfo.creator}</strong>
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0 ml-auto">
                      {creationFormattedDate && (
                        <div className="flex items-center gap-1 text-[11px] text-muted-foreground">
                          <Clock className="w-3 h-3 shrink-0 text-slate-500" />
                          <strong className="text-foreground font-semibold whitespace-nowrap">
                            {creationFormattedDate.short}
                          </strong>
                        </div>
                      )}

                      <Badge
                        variant={reservation.pago_estado === 'Pagado' || isDepositPaid ? 'default' : 'secondary'}
                        className={cn(
                          "text-[10px] font-bold px-2 py-0.5",
                          reservation.pago_estado === 'Pagado' ? 'bg-blue-600 text-white' :
                            isDepositPaid ? 'bg-[#C5A880] text-black font-semibold' :
                              reservation.estado === 'Cancelado' ? 'bg-slate-200 text-slate-700 dark:bg-slate-800 dark:text-slate-300' :
                                'bg-slate-700 text-white dark:bg-slate-800 dark:text-slate-200'
                        )}
                      >
                        {reservation.estado === 'Cancelado' ? 'Cancelada' :
                          (reservation.pago_estado === 'pending_payment' || reservation.pago_estado === 'pending' || reservation.pago_estado === 'pendiente_anticipo') ? 'Pendiente Anticipo' :
                            reservation.pago_estado === 'Pagado' ? 'Pagada Completa' :
                              isDepositPaid ? 'Anticipo Pagado' :
                                reservation.pago_estado || 'Sin Pago'}
                      </Badge>
                    </div>
                  </div>
                </div>

                {/* 2. FICHA DEL CLIENTE */}
                <div className="p-3 rounded-xl border border-border/60 bg-card shadow-2xs space-y-2">
                  <div className="flex items-center justify-between gap-2.5">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <Avatar className="h-9 w-9 border border-border shrink-0">
                        <AvatarFallback className="bg-[#1a233a] text-white font-bold text-xs">
                          {clientData?.nombre?.[0] || 'C'}{clientData?.apellido?.[0] || ''}
                        </AvatarFallback>
                      </Avatar>
                      <div className="flex items-center gap-1.5 flex-wrap min-w-0">
                        <h4
                          className={cn(
                            "font-bold text-sm text-foreground transition-colors truncate",
                            canViewPhone && onClientClick && reservation.cliente_id && "cursor-pointer hover:text-primary hover:underline"
                          )}
                          onClick={() => canViewPhone && onClientClick && reservation.cliente_id && onClientClick(reservation.cliente_id)}
                        >
                          {formatClientName(clientData?.nombre, clientData?.apellido)}
                        </h4>

                        {isClientExempt ? (
                          <Badge variant="outline" className="bg-[#C5A880]/15 text-[#C5A880] border-[#C5A880]/40 text-[10px] py-0 px-1.5 font-semibold">
                            ★ Exento de Anticipo
                          </Badge>
                        ) : reservation.exento_anticipo ? (
                          <Badge variant="outline" className="bg-blue-500/10 text-blue-400 border-blue-500/30 text-[10px] py-0 px-1.5 font-semibold">
                            ★ Anticipo Exentado (Código)
                          </Badge>
                        ) : isNewClient ? (
                          <Badge variant="outline" className="bg-blue-500/10 text-blue-600 dark:text-blue-400 border-blue-500/20 text-[10px] py-0 px-1.5 font-semibold">
                            ⭐ Nuevo
                          </Badge>
                        ) : hasUnattendedAlert ? (
                          <Badge variant="outline" className="bg-red-500/10 text-red-600 dark:text-red-400 border-red-500/30 text-[10px] py-0 px-1.5 font-bold animate-pulse">
                            🚨 Anticipo Requerido
                          </Badge>
                        ) : (
                          <Badge variant="outline" className="bg-blue-500/10 text-blue-400 border-blue-500/20 text-[10px] py-0 px-1.5 font-semibold">
                            ✓ Frecuente
                          </Badge>
                        )}
                      </div>
                    </div>

                    {canViewPhone && onClientClick && reservation.cliente_id && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="h-7 px-2.5 text-xs font-semibold text-blue-500 hover:text-blue-400 hover:bg-blue-500/10 rounded-lg shrink-0"
                        onClick={() => onClientClick(reservation.cliente_id!)}
                      >
                        Ver Perfil
                      </Button>
                    )}
                  </div>

                  {/* Notas del perfil del cliente si existen */}
                  {clientData?.notas && (
                    <div className="bg-muted/30 border border-border/60 p-2 rounded-lg text-xs">
                      <span className="font-semibold text-foreground/80 flex items-center gap-1.5 mb-0.5 text-[11px]">
                        <Tag className="w-3 h-3 text-slate-400" /> Notas del Cliente (Perfil):
                      </span>
                      <p className="text-muted-foreground whitespace-pre-wrap leading-snug">{clientData.notas}</p>
                    </div>
                  )}
                </div>

                {/* 3. FECHA, HORARIO Y PROFESIONAL */}
                <div className="p-3 rounded-xl border border-border/60 bg-card space-y-1.5">
                  <p className="font-semibold text-[11px] flex items-center gap-1.5 text-muted-foreground uppercase tracking-wider">
                    <CalendarIcon className="w-3.5 h-3.5 text-slate-400" /> Fecha y Horario
                  </p>
                  <div className="space-y-1 pl-5">
                    <p className="font-bold text-sm text-foreground capitalize">
                      {format(parseISO(reservation.fecha), "EEEE, dd 'de' MMMM", { locale: es })}
                    </p>
                    <p className="text-xs text-muted-foreground flex items-center gap-1.5">
                      <Clock className="w-3.5 h-3.5 shrink-0 text-slate-400" />
                      <span>
                        Inicio: <strong className="text-foreground font-semibold">{reservation.hora_inicio || '--:--'}</strong>
                        {' • '}
                        Fin: <strong className="text-foreground font-semibold">{reservation.hora_fin || addMinutesToTimeStr(reservation.hora_inicio, 60)}</strong>
                      </span>
                    </p>
                    <p className="text-xs text-muted-foreground flex items-center gap-1.5 pt-0.5">
                      <UserCheck className="w-3.5 h-3.5 text-blue-400 shrink-0" />
                      <strong className="text-foreground">{allProfessionalNames}</strong>
                    </p>
                  </div>
                </div>

                {/* 4. SERVICIOS Y PRODUCTOS */}
                {(() => {
                  const rawItems = reservation.items || [];
                  const serviceItems = rawItems.filter(i => (i as any).tipo !== 'producto');
                  const productItemsFromItems = rawItems.filter(i => (i as any).tipo === 'producto');
                  const fallbackProducts = (reservation as any).productos || [];
                  const finalProductItems = productItemsFromItems.length > 0 ? productItemsFromItems : fallbackProducts;

                  const servicesSubtotal = serviceItems.reduce((sum: number, s: any) => sum + (Number((s as any).precio || (s as any).subtotal) || 0), 0);
                  const productsSubtotal = finalProductItems.reduce((sum: number, p: any) => sum + ((Number((p as any).precio || (p as any).public_price) || 0) * (Number((p as any).cantidad) || 1)), 0);

                  return (
                    <div className="space-y-3">
                      <div className="p-3 rounded-xl border border-border/60 bg-card space-y-1.5">
                        <div className="flex items-center justify-between">
                          <p className="font-semibold text-[11px] flex items-center gap-1.5 text-muted-foreground uppercase tracking-wider">
                            <Scissors className="w-3.5 h-3.5 text-slate-400" /> Servicios ({serviceItems.length > 0 ? serviceItems.length : 1})
                          </p>
                          <span className="text-xs font-bold text-foreground font-sans">
                            ${Number(finalProductItems.length > 0 && servicesSubtotal > 0 ? servicesSubtotal : totalAmount).toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} MXN
                          </span>
                        </div>
                        <ul className="space-y-1 text-xs max-h-36 overflow-y-auto pr-1">
                          {serviceItems.length > 0 ? (() => {
                            let runningStart = reservation.hora_inicio || '';
                            return serviceItems.map((i, idx) => {
                              const prof = professionals?.find(p => p.id === i.barbero_id) || professionals?.find(p => p.id === reservation.barbero_id);
                              const dur = Number((i as any).duracion) || 30;
                              const itemStart = (i as any).hora_inicio || runningStart || reservation.hora_inicio || '';
                              const itemEnd = (i as any).hora_fin || (serviceItems.length === 1 && reservation.hora_fin ? reservation.hora_fin : addMinutesToTimeStr(itemStart, dur));
                              runningStart = itemEnd || runningStart;

                              return (
                                <li key={idx} className="flex justify-between items-start py-1 border-b last:border-b-0 border-border/50">
                                  <div className="flex flex-col gap-0.5">
                                    <span className="font-medium text-foreground">{i.nombre || (i as any).servicio}</span>
                                    {itemStart && (
                                      <span className="text-[11px] text-muted-foreground flex items-center gap-1">
                                        <Clock className="w-3 h-3 text-slate-400 shrink-0" />
                                        <span>
                                          {itemStart} - {itemEnd} ({dur} min)
                                        </span>
                                      </span>
                                    )}
                                  </div>
                                  {prof && (
                                    <span className="text-[10px] text-muted-foreground bg-muted/50 px-1.5 py-0.5 rounded ml-2 shrink-0">
                                      {prof.publicName || prof.name}
                                    </span>
                                  )}
                                </li>
                              );
                            });
                          })() : (
                            <li className="flex flex-col gap-0.5 py-1">
                              <span className="font-medium text-foreground">{(reservation as any).servicio || 'Servicio General'}</span>
                              {reservation.hora_inicio && (
                                <span className="text-[11px] text-muted-foreground flex items-center gap-1">
                                  <Clock className="w-3 h-3 text-slate-400 shrink-0" />
                                  <span>{reservation.hora_inicio} - {reservation.hora_fin || addMinutesToTimeStr(reservation.hora_inicio, (reservation as any).duracion || reservation.duration || 30)}</span>
                                </span>
                              )}
                            </li>
                          )}
                        </ul>
                      </div>

                      {finalProductItems.length > 0 && (
                        <div className="p-3 rounded-xl border border-border/60 bg-card space-y-1.5">
                          <div className="flex items-center justify-between">
                            <p className="font-semibold text-[11px] flex items-center gap-1.5 text-muted-foreground uppercase tracking-wider">
                              <ShoppingBag className="w-3.5 h-3.5 text-slate-400" /> Productos ({finalProductItems.length})
                            </p>
                            <span className="text-xs font-bold text-foreground font-sans">
                              ${Number(productsSubtotal).toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} MXN
                            </span>
                          </div>
                          <ul className="space-y-1 text-xs max-h-28 overflow-y-auto pr-1">
                            {finalProductItems.map((p: any, idx: number) => {
                              const qty = Number(p.cantidad) || 1;
                              const unitPrice = Number(p.precio || p.public_price || 0);
                              return (
                                <li key={idx} className="flex justify-between items-center py-1 border-b last:border-b-0 border-border/50">
                                  <div className="flex flex-col gap-0.5">
                                    <span className="font-medium text-foreground">
                                      {qty > 1 ? `${qty}x ` : ''}{p.nombre || p.name || 'Producto'}
                                    </span>
                                    <span className="text-[11px] text-muted-foreground">
                                      Entrega al finalizar cita en sucursal
                                    </span>
                                  </div>
                                  <span className="text-xs font-semibold text-foreground font-sans">
                                    ${(unitPrice * qty).toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} MXN
                                  </span>
                                </li>
                              );
                            })}
                          </ul>
                        </div>
                      )}
                    </div>
                  );
                })()}
              </div>

              {/* ================= COLUMNA DERECHA: ALERTAS, FINANZAS, WHATSAPP, NOTAS Y ESTADO ================= */}
              <div className="space-y-3">

                {/* Alerta de Escudo Antifraude si tiene inasistencias acumuladas */}
                {hasUnattendedAlert && !isStaff && (
                  <div className="p-2.5 rounded-xl border border-red-500/40 bg-red-500/10 text-red-800 dark:text-red-200 flex items-start gap-2.5">
                    <ShieldAlert className="w-4 h-4 text-red-500 dark:text-red-400 shrink-0 mt-0.5" />
                    <div className="text-xs space-y-1 flex-1">
                      <p className="font-bold uppercase tracking-wide text-[11px]">Escudo Antifraude: Cliente con {unattendedCount} Faltas</p>
                      <p className="text-red-700 dark:text-red-300 leading-snug text-[11px]">
                        Según las reglas de reserva, este cliente debe cubrir un <strong>anticipo obligatorio del {penalizacionPorcentaje}%</strong> para apartar su lugar en la agenda.
                      </p>
                      {reservation.pago_estado !== 'Pagado' && reservation.pago_estado !== 'deposit_paid' && (
                        <div className="pt-1">
                          <Button
                            size="sm"
                            type="button"
                            onClick={() => setIsDepositLinkModalOpen(true)}
                            className="h-7 text-xs font-bold bg-[#202A49] hover:bg-[#18223c] text-white rounded-lg gap-1.5 shadow-xs"
                          >
                            <CreditCard className="w-3.5 h-3.5" /> Enviar Enlace SPEI / Mercado Pago
                          </Button>
                        </div>
                      )}
                    </div>
                  </div>
                )}

                {/* Alerta de Cita Tentativa en Espera de Anticipo */}
                {isAnticipoRequired &&
                  reservation.pago_estado !== 'Pagado' &&
                  !isDepositPaid &&
                  reservation.estado !== 'En espera' &&
                  reservation.estado !== 'Asiste' &&
                  reservation.estado !== 'Completado' && (
                  <div className={cn(
                    "p-3 rounded-xl border flex items-start gap-2.5",
                    isDepositExpired
                      ? "border-red-500/40 bg-red-500/10 text-red-800 dark:text-red-200"
                      : "border-blue-500/40 bg-blue-500/10 text-foreground"
                  )}>
                    <Clock className="w-4 h-4 text-blue-400 shrink-0 mt-0.5" />
                    <div className="text-xs space-y-1.5 flex-1">
                      <div className="flex items-center justify-between flex-wrap gap-1">
                        <p className="font-bold uppercase tracking-wide text-[11px] text-blue-400 font-sans">
                          Cita Tentativa: Esperando Anticipo (${expectedDepositAmount.toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} MXN)
                        </p>
                        <span className={cn(
                          "text-[10px] font-bold px-2 py-0.5 rounded-full border whitespace-nowrap font-sans",
                          isDepositExpired
                            ? "bg-red-500/20 text-red-300 border-red-500/40"
                            : "bg-blue-500/20 text-blue-200 border-blue-400/40 animate-pulse"
                        )}>
                          {isDepositExpired ? `Tolerancia ${toleranceMins}m Vencida` : `${depositMinutesRemaining} min restantes`}
                        </span>
                      </div>
                      <p className="text-muted-foreground text-[11px] leading-snug">
                        Cuenta con una tolerancia de {toleranceMins} minutos para registrar el anticipo y pasar al 100% del espacio formal.
                        {canMarkWaitingRoomInPerson(reservation, 90) && (
                          <span className="block mt-1 text-blue-400 font-semibold">
                            ✓ Si el cliente ya está presente en sucursal, puedes activar directamente &ldquo;En espera&rdquo;.
                          </span>
                        )}
                      </p>

                      {!isStaff && reservation.estado !== 'Cancelado' && (
                        <div className="pt-1">
                          {!showExemptBox ? (
                            <button
                              type="button"
                              onClick={() => setShowExemptBox(true)}
                              className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-slate-300 hover:text-white bg-slate-900/60 hover:bg-slate-900 border border-border/70 rounded-lg px-2.5 py-1 transition-colors"
                            >
                              <KeyRound className="h-3.5 w-3.5 text-[#C5A880]" />
                              Omitir anticipo con código de autorización (4 dígitos)
                            </button>
                          ) : (
                            <div className="mt-1.5 p-2.5 rounded-xl border border-blue-500/40 bg-background/95 space-y-2">
                              <div className="flex items-center justify-between">
                                <span className="text-[11px] font-bold text-foreground flex items-center gap-1.5">
                                  <KeyRound className="h-3.5 w-3.5 text-[#C5A880]" />
                                  Exentar Anticipo por esta ocasión
                                </span>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setShowExemptBox(false);
                                    setExemptAuthCode('');
                                    setExemptReason('');
                                  }}
                                  className="text-[11px] text-muted-foreground hover:text-foreground"
                                >
                                  Cancelar
                                </button>
                              </div>
                              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                                <Input
                                  type="password"
                                  placeholder="Código (4 dígitos o maestro)"
                                  value={exemptAuthCode}
                                  onChange={(e) => setExemptAuthCode(e.target.value)}
                                  className="h-8 text-xs font-sans"
                                />
                                <Input
                                  type="text"
                                  placeholder="Motivo (ej. Autorizado por Beatriz)"
                                  value={exemptReason}
                                  onChange={(e) => setExemptReason(e.target.value)}
                                  className="h-8 text-xs"
                                />
                              </div>
                              <Button
                                type="button"
                                size="sm"
                                disabled={isValidatingExempt}
                                onClick={handleExemptDepositWithCode}
                                className="w-full h-8 text-xs font-bold btn-vatos-alfa"
                              >
                                {isValidatingExempt ? (
                                  <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />
                                ) : (
                                  <ShieldCheck className="h-3.5 w-3.5 mr-1.5 text-[#C5A880]" />
                                )}
                                Confirmar Exención y Pasar al 100%
                              </Button>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                )}

                {/* DESGLOSE FINANCIERO / ANTICIPO */}
                {(depositAmount > 0 || (isAnticipoRequired && expectedDepositAmount > 0) || isDepositPaid || reservation.pago_estado === 'Pagado') && (
                  <div className="p-3 rounded-xl border border-border/60 bg-muted/20 flex items-center justify-between gap-2 text-xs flex-wrap">
                    <div className="flex items-center gap-2">
                      <DollarSign className="w-4 h-4 text-blue-400 shrink-0" />
                      <div className="leading-snug">
                        <span className="font-semibold text-foreground font-sans">Total Cita: ${Number(totalAmount).toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} MXN</span>
                        {reservation.pago_estado === 'Pagado' ? (
                          <span className="block text-[11px] text-muted-foreground font-sans">
                            Liquidada al 100%: <strong className="text-blue-400">${Math.max(Number(totalAmount || 0), Number((reservation as any).monto_pagado_real || 0)).toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} MXN</strong>
                          </span>
                        ) : depositAmount > 0 ? (
                          <div className="space-y-0.5">
                            <span className="block text-[11px] text-muted-foreground font-sans">
                              Anticipo pagado: <strong className="text-blue-400">${Number(depositAmount).toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} MXN</strong>
                            </span>
                            {depositRemaining > 0.01 && (
                              <span className="block text-[11px] text-red-400 font-sans font-medium">
                                Requerido ({fallbackDepositPct}%): ${Number(expectedDepositAmount).toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} • Falta: <strong>${Number(depositRemaining).toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} MXN</strong>
                              </span>
                            )}
                          </div>
                        ) : expectedDepositAmount > 0 && isAnticipoRequired ? (
                          <span className="block text-[11px] text-muted-foreground font-sans">
                            Anticipo requerido: <strong className="text-red-400">${Number(expectedDepositAmount).toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} MXN</strong>
                          </span>
                        ) : null}
                      </div>
                    </div>
                    {reservation.pago_estado !== 'Pagado' && balancePending > 0 && (
                      <Badge variant="outline" className="border-border bg-muted/50 text-foreground font-bold text-xs font-sans">
                        Resta: ${Number(balancePending).toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} MXN
                      </Badge>
                    )}
                  </div>
                )}

                {/* COMUNICACIÓN POR WHATSAPP (Oculto para rol Staff por privacidad del cliente) */}
                {canViewPhone && (
                  effectivePhone ? (
                    <div className="p-3 rounded-xl border border-border/60 bg-card space-y-2">
                      <div className="flex items-center justify-between">
                        <span className="text-[11px] font-semibold text-muted-foreground flex items-center gap-1.5 uppercase tracking-wider">
                          <WhatsAppIcon className="w-3.5 h-3.5 text-[#25D366]" /> Notificaciones WhatsApp
                        </span>
                        {reservation.customer?.correo && reservation.notifications?.email_confirmation_sent && (
                          <Badge variant="outline" className="bg-blue-50 text-blue-700 dark:bg-blue-950/50 dark:text-blue-300 border-blue-200 text-[10px] py-0 px-2 flex items-center gap-1">
                            <CheckCircle2 className="w-2.5 h-2.5" /> Correo enviado
                          </Badge>
                        )}
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        {(isAnticipoRequired || depositRemaining > 0.01) && (
                          <div className="flex items-center justify-between bg-muted/40 border border-border/70 p-2 rounded-xl text-xs col-span-1 sm:col-span-2">
                            <div className="flex items-center gap-2 min-w-0">
                              <CreditCard className="w-4 h-4 text-blue-400 shrink-0" />
                              <div className="min-w-0">
                                <span className="font-bold text-foreground block truncate">Enlace de Anticipo (SPEI / MP)</span>
                                <span className="block text-[10px] text-muted-foreground truncate">
                                  {reservation.mercado_pago_link ? 'Enlace generado listo para enviar' : 'Generar enlace dinámico con CLABE SPEI'}
                                </span>
                              </div>
                            </div>
                            <button
                              onClick={() => setIsDepositLinkModalOpen(true)}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11px] font-bold bg-[#202A49] hover:bg-[#18223c] text-white shadow-xs transition-all shrink-0 ml-2"
                            >
                              <Send className="w-3 h-3" /> Enviar Link
                            </button>
                          </div>
                        )}

                        <div className="flex items-center justify-between bg-muted/20 p-2 rounded-xl border border-border/60 text-xs gap-1.5">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <WhatsAppIcon className="w-3.5 h-3.5 text-[#25D366] shrink-0" />
                            <span className="font-medium text-foreground truncate">Confirmación</span>
                          </div>
                          <Button
                            size="sm"
                            variant="alfa"
                            disabled={isConcluded || isPastDate}
                            onClick={() => handleWhatsAppClick('confirmation')}
                            className={cn(
                              "h-7 px-2 rounded-lg text-[11px] font-semibold shadow-xs shrink-0",
                              reservation.whatsappConfirmationSent && "opacity-90",
                              (isConcluded || isPastDate) && "opacity-50 cursor-not-allowed"
                            )}
                          >
                            {reservation.whatsappConfirmationSent ? <><CheckCircle2 className="w-3 h-3" /> Enviada</> : <><Send className="w-3 h-3" /> Enviar</>}
                          </Button>
                        </div>

                        <div className="flex items-center justify-between bg-muted/20 p-2 rounded-xl border border-border/60 text-xs gap-1.5">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <WhatsAppIcon className="w-3.5 h-3.5 text-[#25D366] shrink-0" />
                            <div className="leading-tight min-w-0">
                              <span className="font-medium text-foreground block truncate">Recordatorio</span>
                              {isShortNotice && !reservation.whatsappReminderSent && (
                                <span className="block text-[9px] text-muted-foreground truncate">
                                  Poca anticipación
                                </span>
                              )}
                            </div>
                          </div>
                          <Button
                            size="sm"
                            variant="alfa"
                            disabled={isConcluded || isPastDate}
                            onClick={() => handleWhatsAppClick('reminder')}
                            className={cn(
                              "h-7 px-2 rounded-lg text-[11px] font-semibold shadow-xs shrink-0",
                              reservation.whatsappReminderSent && "opacity-90",
                              (isConcluded || isPastDate) && "opacity-50 cursor-not-allowed"
                            )}
                            title={
                              reservation.whatsappReminderSent
                                ? "Reenviar recordatorio por WhatsApp"
                                : "Enviar recordatorio por WhatsApp"
                            }
                          >
                            {reservation.whatsappReminderSent ? (
                              <><CheckCircle2 className="w-3 h-3" /> Enviado</>
                            ) : (
                              <><Send className="w-3 h-3" /> Enviar</>
                            )}
                          </Button>
                        </div>
                      </div>
                    </div>
                  ) : (
                    <div className="p-3 rounded-xl border border-dashed border-border/70 bg-muted/20 space-y-1.5 text-xs">
                      <span className="text-[11px] font-semibold text-muted-foreground flex items-center gap-1.5 uppercase tracking-wider">
                        <WhatsAppIcon className="w-3.5 h-3.5 text-muted-foreground opacity-60" /> Notificaciones WhatsApp
                      </span>
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 text-muted-foreground min-w-0">
                          <AlertCircle className="w-3.5 h-3.5 text-blue-400 shrink-0" />
                          <span className="truncate text-[11px]">Cliente sin teléfono registrado.</span>
                        </div>
                        {reservation.cliente_id && onClientClick && (
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            onClick={() => onClientClick(reservation.cliente_id!)}
                            className="h-7 px-2 text-xs text-blue-400 hover:text-blue-300 font-medium shrink-0"
                          >
                            Editar Teléfono
                          </Button>
                        )}
                      </div>
                    </div>
                  )
                )}

                {/* NOTAS O ESPECIFICACIONES DEL CLIENTE */}
                {customerBookingNotes && (
                  <div className="p-2.5 rounded-xl border border-blue-500/30 bg-blue-50/40 dark:bg-blue-950/20 text-xs space-y-1">
                    <div className="flex items-center gap-1.5 text-blue-600 dark:text-blue-400 font-bold text-[11px] uppercase tracking-wider">
                      <FileText className="w-3.5 h-3.5" />
                      <span>Notas del cliente</span>
                    </div>
                    <p className="text-foreground text-xs leading-snug pl-5 whitespace-pre-wrap font-medium">
                      {customerBookingNotes}
                    </p>
                  </div>
                )}

                {/* NOTAS INTERNAS O MOTIVO DE CANCELACIÓN */}
                {reservation.estado === 'Cancelado' && (reservation as any).motivo_cancelacion && (
                  <div className="p-2.5 rounded-xl border border-red-200 dark:border-red-900 bg-red-50/50 dark:bg-red-950/20 text-xs space-y-1">
                    <span className="font-bold text-red-700 dark:text-red-300 flex items-center gap-1.5">
                      <XCircle className="w-3.5 h-3.5" /> Motivo de Cancelación:
                    </span>
                    <p className="text-red-800 dark:text-red-200 pl-5">{(reservation as any).motivo_cancelacion}</p>
                  </div>
                )}

                {reservation.nota_interna && (
                  <div className="p-2.5 rounded-xl border border-border/60 bg-muted/30 text-xs space-y-1">
                    <span className="font-semibold text-foreground flex items-center gap-1.5">
                      <MessageSquare className="w-3.5 h-3.5 text-slate-400" /> Nota Interna de la Cita:
                    </span>
                    <p className="text-muted-foreground pl-5 whitespace-pre-wrap">{reservation.nota_interna}</p>
                  </div>
                )}

                {/* SELECTOR DE ESTADOS DE AGENDA */}
                <div className="p-3 rounded-xl border border-border/60 bg-card space-y-2">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <div className="flex items-center gap-1.5">
                      <span className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wider">
                        Estado:
                      </span>
                      <span className="text-xs font-bold text-foreground">
                        {statusOptions.find(s => s.status === effectiveReservationEstado)?.label || effectiveReservationEstado}
                      </span>
                    </div>
                    {isConcluded ? (
                      <span className="text-[10px] text-slate-400 font-medium">
                        (Concluida - Solo lectura)
                      </span>
                    ) : reservation.estado === 'Cancelado' ? (
                      <span className="text-[10px] text-blue-400 font-medium">
                        (Toca un color para reactivar)
                      </span>
                    ) : null}
                  </div>
                  <div className="flex items-center gap-2.5 flex-wrap">
                    {statusOptions.map(({ status, hex, label }) => {
                      const hintKey = `status_${status}`;
                      const isSelected = effectiveReservationEstado === status;
                      const canSetWaitingRoomNow = status === 'En espera' && canMarkWaitingRoomInPerson(reservation, 90);
                      const canAdvanceFromWaitingRoom =
                        (status === 'Asiste' || status === 'En espera') &&
                        (reservation.estado === 'En espera' || reservation.estado === 'Asiste');
                      const isBlockedByPendingDeposit =
                        (status === 'Confirmado' || status === 'En espera' || status === 'Asiste') &&
                        isAnticipoRequired &&
                        !isDepositPaid &&
                        !isReservationExempt &&
                        !canSetWaitingRoomNow &&
                        !canAdvanceFromWaitingRoom;
                      return (
                        <TooltipProvider key={status} delayDuration={80}>
                          <Tooltip open={activeHintId === hintKey}>
                            <TooltipTrigger asChild>
                              <button
                                type="button"
                                disabled={isConcluded}
                                onMouseEnter={() => !isConcluded && setActiveHintId(hintKey)}
                                onMouseLeave={() => setActiveHintId(null)}
                                onTouchStart={() => {
                                  if (isConcluded) return;
                                  isLongPressRef.current = false;
                                  if (longPressTimerRef.current) clearTimeout(longPressTimerRef.current);
                                  longPressTimerRef.current = setTimeout(() => {
                                    isLongPressRef.current = true;
                                    setActiveHintId(hintKey);
                                  }, 220);
                                }}
                                onTouchEnd={() => {
                                  if (longPressTimerRef.current) clearTimeout(longPressTimerRef.current);
                                  setTimeout(() => setActiveHintId(null), 1400);
                                }}
                                onContextMenu={(e) => {
                                  e.preventDefault();
                                  if (!isConcluded) setActiveHintId(hintKey);
                                }}
                                onClick={() => {
                                  if (isConcluded) return;
                                  if (isLongPressRef.current) {
                                    isLongPressRef.current = false;
                                    return;
                                  }
                                  if (reservation.pago_estado === 'Pagado' && (status === 'Cancelado' || status === 'Pendiente' || status === 'No asiste')) return;
                                  if (status === 'Cancelado') {
                                    handleCancelClick();
                                  } else if (reservation.estado === 'Cancelado') {
                                    handleReactivateReservation(status);
                                  } else if (isBlockedByPendingDeposit) {
                                    toast({
                                      variant: 'destructive',
                                      title: status === 'En espera' ? 'Sala de Espera No Disponible Aún' : 'Anticipo Pendiente',
                                      description:
                                        status === 'En espera'
                                          ? 'El estado "En espera" sin anticipo solo se habilita para citas del día de hoy cuando faltan 90 minutos (1h 30m) o menos para su inicio y el cliente ya está presente en la sucursal.'
                                          : 'No es posible cambiar el estado de la cita mientras tenga anticipo pendiente. Primero registra el pago del anticipo o utiliza el botón "Omitir anticipo con código de autorización".',
                                    });
                                    setShowExemptBox(true);
                                  } else {
                                    onUpdateStatus(reservation.id, status);
                                  }
                                }}
                                aria-label={label}
                                title={isConcluded ? `${label} (Cita concluida - Solo lectura)` : label}
                                className={cn(
                                  'w-7 h-7 rounded-full flex items-center justify-center transition-all focus:outline-none',
                                  isConcluded ? 'cursor-default opacity-85' : 'hover:scale-110',
                                  isSelected
                                    ? 'ring-2 ring-blue-500 ring-offset-2 ring-offset-background scale-110 shadow-sm'
                                    : (isConcluded ? 'opacity-35' : 'opacity-80 hover:opacity-100'),
                                  (reservation.pago_estado === 'Pagado' && (status === 'Cancelado' || status === 'Pendiente' || status === 'No asiste') && !isConcluded) && 'cursor-not-allowed opacity-40',
                                  (isBlockedByPendingDeposit && !isConcluded) && 'cursor-not-allowed opacity-45'
                                )}
                              >
                                <span
                                  className="rounded-full shrink-0 shadow-xs"
                                  style={{
                                    backgroundColor: hex,
                                    width: '16px',
                                    height: '16px',
                                    minWidth: '16px',
                                    minHeight: '16px',
                                    borderRadius: '9999px',
                                    display: 'inline-block'
                                  }}
                                />
                              </button>
                            </TooltipTrigger>
                            <TooltipContent side="top" className="border-2 border-blue-500 rounded-xl bg-[#0d1424] text-white text-xs font-semibold px-3 py-1.5 shadow-lg">
                              <p>{label}</p>
                            </TooltipContent>
                          </Tooltip>
                        </TooltipProvider>
                      );
                    })}
                  </div>
                </div>

              </div>
            </div>
          </div>

          {/* FOOTER DE ACCIONES */}
          <DialogFooter className="px-4 py-2.5 sm:px-5 sm:py-3 border-t border-border/80 flex flex-wrap items-center justify-between gap-2 flex-shrink-0 bg-muted/20">
            <div className="shrink-0">
              {reservation.estado !== 'Cancelado' && !isConcluded && (
                <Button
                  variant="destructive"
                  size="sm"
                  onClick={handleCancelClick}
                  disabled={reservation.pago_estado === 'Pagado' || isDepositPaid}
                  className="rounded-xl text-xs shrink-0 whitespace-nowrap h-9 px-3"
                >
                  <Trash2 className="mr-1.5 h-3.5 w-3.5" /> Cancelar Cita
                </Button>
              )}
            </div>

            <div className="flex items-center gap-1.5 sm:gap-2 flex-wrap justify-end">
              {isConcluded ? (
                <div className="flex items-center gap-2">
                  {(reservation.pago_estado === 'Pagado' || isDepositPaid) && (
                    <Button onClick={handleViewPayment} disabled={isLoadingSale} variant="outline" size="sm" className="rounded-xl text-xs h-9">
                      {isLoadingSale ? <Loader2 className="h-3.5 w-3.5 animate-spin mr-1.5" /> : <Eye className="mr-1.5 h-3.5 w-3.5" />}
                      Ver Recibo
                    </Button>
                  )}
                </div>
              ) : reservation.estado !== 'Cancelado' && reservation.pago_estado !== 'Pagado' && (!isDepositPaid || depositRemaining > 0.01) ? (
                <>
                  {/* SOLO se muestra el botón de Link SPEI si la cita realmente requiere anticipo o tiene complemento pendiente */}
                  {(isAnticipoRequired || depositRemaining > 0.01) && (
                    <Button
                      variant="outline"
                      size="sm"
                      className="rounded-xl border-border/80 hover:bg-muted font-bold text-xs h-9 px-2.5"
                      onClick={() => setIsDepositLinkModalOpen(true)}
                    >
                      <Link2 className="mr-1 h-3.5 w-3.5 text-blue-400" /> {isDepositPaid ? `Link Complemento ($${depositRemaining.toFixed(0)})` : 'Link SPEI'}
                    </Button>
                  )}

                  <Button
                    variant="outline"
                    size="sm"
                    className="rounded-xl border-border hover:bg-muted font-bold text-xs h-9 px-2.5"
                    onClick={() => setIsDepositModalOpen(true)}
                  >
                    <DollarSign className="mr-1 h-3.5 w-3.5 text-blue-400" /> {isDepositPaid ? `Completar Anticipo ($${depositRemaining.toFixed(0)})` : 'Registrar Anticipo'}
                  </Button>
                </>
              ) : null}

              {!isConcluded && (
                reservation.estado === 'Cancelado' ? (
                  <div className="flex items-center gap-1.5 sm:gap-2 flex-wrap">
                    <Button
                      variant="outline"
                      size="sm"
                      className="rounded-xl border-blue-500/60 text-blue-400 hover:bg-blue-500/10 font-bold text-xs h-9 px-2.5"
                      onClick={() => setIsDepositModalOpen(true)}
                    >
                      <DollarSign className="mr-1 h-3.5 w-3.5 text-blue-400" /> Registrar Anticipo
                    </Button>
                    <Button
                      onClick={() => handleReactivateReservation('Confirmado')}
                      disabled={isReactivating}
                      size="sm"
                      className="rounded-xl text-xs font-bold transition-all shadow-xs h-9 px-3.5 btn-vatos-alfa"
                    >
                      {isReactivating ? (
                        <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <RefreshCw className="mr-1.5 h-3.5 w-3.5" />
                      )}
                      Reactivar Cita
                    </Button>
                  </div>
                ) : reservation.pago_estado !== 'Pagado' ? (
                  <div className="flex items-center gap-2">
                    {isDepositPaid && (
                      <Button onClick={handleViewPayment} disabled={isLoadingSale} variant="outline" size="sm" className="rounded-xl text-xs h-9">
                        {isLoadingSale ? <Loader2 className="h-3.5 w-3.5 animate-spin mr-1.5" /> : <Eye className="mr-1.5 h-3.5 w-3.5" />}
                        Ver Recibo
                      </Button>
                    )}
                    <Button
                      onClick={onPay}
                      size="sm"
                      className="rounded-xl text-xs font-bold transition-all shadow-xs h-9 px-3.5 btn-vatos-alfa"
                    >
                      <CreditCard className="mr-1.5 h-3.5 w-3.5" />
                      {isDepositPaid
                        ? (balancePending > 0 ? `Cobrar Restante ($${balancePending.toFixed(2)})` : `Cerrar Cita ($0.00)`)
                        : `Cobrar Total ($${totalAmount.toFixed(2)})`}
                    </Button>
                  </div>
                ) : (
                  <div className="flex items-center gap-2">
                    <Button onClick={handleViewPayment} disabled={isLoadingSale} variant="outline" size="sm" className="rounded-xl text-xs h-9">
                      {isLoadingSale ? <Loader2 className="h-3.5 w-3.5 animate-spin mr-1.5" /> : <Eye className="mr-1.5 h-3.5 w-3.5" />}
                      Ver Recibo
                    </Button>
                    {reservation.estado !== 'Asiste' && reservation.estado !== 'Completado' && (
                      <Button
                        onClick={onPay}
                        size="sm"
                        className="rounded-xl text-xs font-bold transition-all shadow-xs h-9 px-3.5 btn-vatos-alfa"
                      >
                        <CreditCard className="mr-1.5 h-3.5 w-3.5" />
                        Cerrar Cita ($0.00)
                      </Button>
                    )}
                  </div>
                )
              )}
            </div>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <RegisterDepositModal
        isOpen={isDepositModalOpen}
        onOpenChange={setIsDepositModalOpen}
        reservation={reservation}
        onConfirmDeposit={async (amount, method, computedTotal) => {
          if (onRegisterDeposit) {
            return await onRegisterDeposit(amount, method, computedTotal);
          }
        }}
      />

      <CancelReservationModal
        isOpen={isCancelModalOpen}
        onOpenChange={setIsCancelModalOpen}
        reservation={reservation}
        onConfirm={handleCancelReservation}
      />

      <SaleDetailModal
        isOpen={isSaleDetailModalOpen}
        onOpenChange={setIsSaleDetailModalOpen}
        sale={saleForReservation}
      />

      <SendConfirmationModal
        isOpen={isDepositLinkModalOpen}
        onOpenChange={setIsDepositLinkModalOpen}
        reservation={reservation}
        forceAnticipoMode={true}
      />
    </>
  );
}