'use client';

import { useState, useEffect, useMemo, useRef } from 'react';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Dialog, DialogContent, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import {
  Bell,
  Clock,
  User,
  XCircle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Globe,
  Calendar,
  AlertCircle,
  BookOpen,
} from 'lucide-react';
import type { Reservation, Profesional, Client } from '@/lib/types';
import { formatClientName } from './agenda-utils';
import { cn } from '@/lib/utils';
import { useAuth } from '@/contexts/firebase-auth-context';
import { db } from '@/lib/firebase-client';
import { collection, doc, getDoc, onSnapshot, query, updateDoc, where, limit, getDocs, documentId } from 'firebase/firestore';
import {
  DEFAULT_BOOKING_RULES,
  DEFAULT_AVISOS_AGENDA_RULES,
  ReglasReservasConfig,
  isShortNoticeAppointment,
} from '@/lib/booking-rules';
import { playStrongNotificationAlert } from '@/lib/notification-sound';
import { useToast } from '@/hooks/use-toast';
import { format, parseISO } from 'date-fns';
import { es } from 'date-fns/locale';

// Icono limpio de WhatsApp sin contenedor de fondo
const WhatsAppIcon = ({ className }: { className?: string }) => (
  <svg
    viewBox="0 0 24 24"
    width="16"
    height="16"
    stroke="currentColor"
    strokeWidth="2"
    fill="none"
    strokeLinecap="round"
    strokeLinejoin="round"
    className={className}
  >
    <path d="M3 21l1.65-3.8a9 9 0 1 1 3.4 2.9L3 21" />
    <path d="M9 10a.5.5 0 0 0 1 0V9a.5.5 0 0 0-1 0v1a5 5 0 0 0 5 5h1a.5.5 0 0 0 0-1h-1a.5.5 0 0 0 0 1" />
  </svg>
);

// Helper para determinar si una reserva ya fue pagada (total o anticipo) o atendida
function isPaidOrCompletedReservation(res: Reservation): boolean {
  const estado = String(res.estado || '').trim();
  if (
    estado === 'Confirmado' ||
    estado === 'Asiste' ||
    estado === 'En espera' ||
    estado === 'Cancelado' ||
    estado === 'No asiste' ||
    estado === 'Completado' ||
    estado === 'Venta completada'
  ) {
    return true;
  }

  const pagoEstado = String(res.pago_estado || '').toLowerCase().trim();
  if (
    pagoEstado === 'pagado' ||
    pagoEstado === 'paid' ||
    pagoEstado === 'deposit_paid' ||
    pagoEstado === 'anticipo_pagado' ||
    pagoEstado === 'approved'
  ) {
    return true;
  }

  if (
    pagoEstado !== 'pendiente_anticipo' &&
    pagoEstado !== 'pending_payment' &&
    pagoEstado !== 'pendiente' &&
    (Number((res as any).anticipo_pagado || 0) > 0 ||
      Number((res as any).anticipoPagado || 0) > 0 ||
      Number((res as any).monto_pagado || 0) > 0 ||
      Number((res as any).monto_pagado_real || 0) > 0)
  ) {
    return true;
  }

  return false;
}

// Helper para determinar si una reserva requiere confirmación manual de recepción
function isEligibleForConfirmation(res: Reservation, todayStr?: string, nowMinutes?: number): boolean {
  if (Boolean((res as any).confirmationSentViaApp)) return false;
  if (res.whatsappConfirmationSent) return false;
  if (isPaidOrCompletedReservation(res)) return false;

  // Si la cita ya pasó (fecha pasada o el horario de hoy ya terminó), no seguir sonando por confirmación
  if (todayStr && res.fecha) {
    if (res.fecha < todayStr) return false;
    if (res.fecha === todayStr && typeof nowMinutes === 'number' && nowMinutes > 0) {
      const endRef = res.hora_fin || res.hora_inicio;
      if (endRef && typeof endRef === 'string') {
        const [h, m] = endRef.split(':').map(Number);
        if (!isNaN(h) && !isNaN(m)) {
          const endMins = h * 60 + m;
          if (nowMinutes > endMins) return false;
        }
      }
    }
  }

  // Descartar citas sin cliente real o bloqueos de agenda
  const clientName = (
    (res as any).cliente_nombre ||
    (res as any).customer?.nombre ||
    (res as any).client?.nombre ||
    (res as any).nombre_cliente ||
    ''
  ).trim();
  if (!clientName || clientName.toLowerCase() === 'undefined' || clientName.toLowerCase() === 'bloqueo') {
    return false;
  }

  const canal = String(res.canal_reserva || '').toLowerCase();
  const origen = String((res as any).origen || '').toLowerCase();
  const creadaPor = String((res as any).creada_por || '').toLowerCase();
  const notas = String((res as any).notas || '').toLowerCase();

  const isJanet =
    canal.includes('janet') ||
    origen.includes('janet') ||
    canal.includes('chatbot') ||
    origen.includes('chatbot') ||
    creadaPor.includes('janet') ||
    notas.includes('janet') ||
    notas.includes('asistente virtual');

  const isWeb =
    canal.startsWith('web') ||
    origen.startsWith('web') ||
    canal === 'online' ||
    origen === 'online';

  const isApp =
    canal.includes('app') ||
    origen.includes('app') ||
    canal.includes('mobile') ||
    origen.includes('mobile');

  return isJanet || isWeb || isApp || res.whatsappConfirmationSent === false;
}

interface OverdueNotificationsPopoverProps {
  reservations: Reservation[];
  professionals: Profesional[];
  clients: Client[];
  selectedLocalId?: string | null;
  onUpdateStatus: (reservationId: string, status: string) => void;
  onSelectReservation: (reservation: any) => void;
  onOpenBookingRules?: () => void;
}

export function OverdueNotificationsPopover({
  reservations,
  professionals,
  clients,
  selectedLocalId,
  onUpdateStatus,
  onSelectReservation,
  onOpenBookingRules,
}: OverdueNotificationsPopoverProps) {
  const { user } = useAuth();
  const { toast } = useToast();
  const isStaff = Boolean(
    user?.role &&
      (user.role.toLowerCase().includes('staff') || user.role.toLowerCase().includes('barbero'))
  );

  const [nowMinutes, setNowMinutes] = useState<number>(0);
  const [todayStr, setTodayStr] = useState<string>('');
  const [isOpen, setIsOpen] = useState(false);
  const [isMinimized, setIsMinimized] = useState(false);
  const [activeTab, setActiveTab] = useState<'all' | 'online' | 'whatsapp' | 'overdue'>('all');

  // Reglas de reserva cargadas en tiempo real desde Firestore
  const [rules, setRules] = useState<ReglasReservasConfig>(DEFAULT_BOOKING_RULES);
  const [whatsappTemplate, setWhatsappTemplate] = useState<string>(
    '¡Hola *{nombre}*, te recordamos tu cita💈\n\n📅 *Fecha:* {fecha}\n⏰ *Hora:* {hora}\n👤 *Profesional:* {profesional}\n💈 *Servicio(s):* {servicios}\n📍 *Ubicación:* {ubicacion}\n\n⚠️ IMPORTANTE: Para mantener tu espacio reservado, por favor confirma respondiendo a este mensaje a más tardar 30 minutos antes de tu hora de cita. De lo contrario, la cita se cancelará automáticamente para liberar el turno.\nAgradecemos tu puntualidad. En caso de llegar con retraso y haber clientes en espera, la cita se reprogramará según disponibilidad.\n\nResponde este mensaje con:\n*Confirmar*\n*Reagendar*\n*Cancelar*\n\nvatosalfa.com\nhttps://vatosalfa.com/terminos\nhttps://vatosalfa.com/privacidad'
  );
  const [whatsappConfirmationTemplate, setWhatsappConfirmationTemplate] = useState<string>(
    '¡Hola *{nombre}*, tu cita está agendada! 🎉\n\n💈 *Servicio(s):* {servicios}\n📅 *Fecha:* {fecha}\n⏰ *Hora:* {hora}\n👤 *Profesional:* {profesional}\n📍 *Ubicación:* {ubicacion}\n\nAgradecemos tu puntualidad y asistencia.\nEn caso de llegar después y tener clientes en espera, la cita podrá reprogramarse según disponibilidad.\n\n¡Te esperamos 💈!\nvatosalfa.com\n\nhttps://vatosalfa.com/terminos\nhttps://vatosalfa.com/privacidad'
  );

  // Escuchar configuración de reglas de reserva y plantilla WhatsApp
  useEffect(() => {
    if (!db || isStaff) return;

    const unsubRules = onSnapshot(
      doc(db, 'configuracion', 'reglas_reservas'),
      (snap) => {
        if (snap.exists()) {
          setRules({
            ...DEFAULT_BOOKING_RULES,
            ...snap.data(),
          });
        }
      },
      (err) => {
        console.error('Error escuchando reglas_reservas:', err);
      }
    );

    const unsubWhatsapp = onSnapshot(
      doc(db, 'configuracion', 'whatsapp'),
      (snap) => {
        if (snap.exists()) {
          const d = snap.data();
          if (d.whatsappReminderTemplate) {
            setWhatsappTemplate(d.whatsappReminderTemplate);
          }
          const confTpl = d.whatsappMessageTemplate || d.whatsappConfirmationTemplate || d.whatsappTemplate;
          if (confTpl) {
            setWhatsappConfirmationTemplate(confTpl);
          }
        }
      },
      (err) => {
        console.error('Error escuchando configuracion whatsapp:', err);
      }
    );

    return () => {
      unsubRules();
      unsubWhatsapp();
    };
  }, [isStaff]);

  // Actualizar hora en tiempo real con zona horaria de México
  useEffect(() => {
    if (isStaff) return;

    const updateCurrentTime = () => {
      const timeZone = 'America/Mexico_City';
      const nowRaw = new Date();

      const mxDateStr = new Intl.DateTimeFormat('en-CA', {
        timeZone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).format(nowRaw);

      const mxTimeParts = new Intl.DateTimeFormat('en-GB', {
        timeZone,
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      }).formatToParts(nowRaw);

      const h = parseInt(mxTimeParts.find((p) => p.type === 'hour')?.value || '0', 10);
      const m = parseInt(mxTimeParts.find((p) => p.type === 'minute')?.value || '0', 10);

      setTodayStr(mxDateStr);
      setNowMinutes(h * 60 + m);
    };

    updateCurrentTime();
    const interval = setInterval(updateCurrentTime, 20000); // Chequeo cada 20s
    return () => clearInterval(interval);
  }, [isStaff]);

  // Escuchar en tiempo real reservas online (web_publica, app_movil, chatbot) desde hoy en adelante
  const [onlineReservationsFromDb, setOnlineReservationsFromDb] = useState<Reservation[]>([]);

  useEffect(() => {
    if (!db || isStaff || !todayStr) return;

    const isLocalhost =
      typeof window !== 'undefined' &&
      (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1');

    const horizonDate = new Date(Date.now() + 21 * 24 * 60 * 60 * 1000);
    const horizonStr = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Mexico_City',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(horizonDate);

    const qOnline = query(
      collection(db, 'reservas'),
      where('fecha', '>=', todayStr),
      where('fecha', '<=', horizonStr),
      ...(selectedLocalId && selectedLocalId !== 'todos' ? [where('local_id', '==', selectedLocalId)] : []),
      limit(250)
    );

    const unsub = onSnapshot(
      qOnline,
      (snap) => {
        const list: Reservation[] = [];
        snap.forEach((d) => {
          const res = { id: d.id, ...d.data() } as unknown as Reservation;
          if (
            selectedLocalId &&
            selectedLocalId !== 'todos' &&
            res.local_id &&
            res.local_id !== selectedLocalId
          ) {
            return;
          }

          if (isEligibleForConfirmation(res)) {
            list.push(res);
          }
        });

        setOnlineReservationsFromDb(list);
      },
      (err) => {
        console.error('Error escuchando citas online en tiempo real:', err);
      }
    );

    let unsubSandbox: (() => void) | undefined;
    if (isLocalhost) {
      try {
        const qSandbox = query(
          collection(db, 'reservas_sandbox'),
          where('fecha', '>=', todayStr),
          where('fecha', '<=', horizonStr),
          limit(100)
        );
        unsubSandbox = onSnapshot(qSandbox, (snap) => {
          const sandboxList: Reservation[] = [];
          snap.forEach((d) => {
            const res = { id: d.id, ...d.data(), isSandbox: true } as unknown as Reservation;
            if (isEligibleForConfirmation(res)) {
              sandboxList.push(res);
            }
          });
          if (sandboxList.length > 0) {
            setOnlineReservationsFromDb((prev) => {
              const combined = [...prev, ...sandboxList];
              return Array.from(new Map(combined.map((r) => [r.id, r])).values());
            });
          }
        });
      } catch (e) {
        console.warn('Sandbox listener omitido:', e);
      }
    }

    return () => {
      unsub();
      if (unsubSandbox) unsubSandbox();
    };
  }, [isStaff, todayStr, selectedLocalId]);

  // Consolidar citas en línea pendientes de confirmación
  const allOnlineReservations = useMemo(() => {
    if (isStaff) return [];

    const map = new Map<string, Reservation>();
    onlineReservationsFromDb.forEach((r) => {
      if (isEligibleForConfirmation(r, todayStr, nowMinutes)) {
        map.set(r.id, r);
      }
    });

    (reservations || []).forEach((r) => {
      if (isEligibleForConfirmation(r, todayStr, nowMinutes)) {
        map.set(r.id, r);
      }
    });

    return Array.from(map.values()).sort((a, b) => {
      if (a.fecha !== b.fecha) return a.fecha.localeCompare(b.fecha);
      return (a.hora_inicio || '').localeCompare(b.hora_inicio || '');
    });
  }, [isStaff, onlineReservationsFromDb, reservations, todayStr, nowMinutes]);

  // Seguimiento de recordatorios omitidos manualmente en esta sesión
  const [dismissedReminderIds, setDismissedReminderIds] = useState<Set<string>>(new Set());

  // Mapa de clientes cargados bajo demanda para citas online y recordatorios
  const [popoverClientsMap, setPopoverClientsMap] = useState<Map<string, Client>>(new Map());
  const fetchedPopoverClientIdsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    if (!db || isStaff) return;

    const allIds: string[] = [];
    (allOnlineReservations || []).forEach((r) => {
      if (r.cliente_id) allIds.push(r.cliente_id);
    });
    (reservations || []).forEach((r) => {
      if (r.cliente_id) allIds.push(r.cliente_id);
    });

    const uniqueIds = Array.from(new Set(allIds)).filter((id) => {
      if (!id || id === 'unknown' || id.startsWith('sandbox_cli_')) return false;
      if (clients.some((c) => c.id === id)) return false;
      if (popoverClientsMap.has(id)) return false;
      if (fetchedPopoverClientIdsRef.current.has(id)) return false;
      return true;
    });

    if (uniqueIds.length === 0) return;

    const fetchMissingClients = async () => {
      try {
        const CHUNK_SIZE = 30;
        const chunks: string[][] = [];
        for (let i = 0; i < uniqueIds.length; i += CHUNK_SIZE) {
          chunks.push(uniqueIds.slice(i, i + CHUNK_SIZE));
        }

        uniqueIds.forEach((id) => fetchedPopoverClientIdsRef.current.add(id));

        const batchPromises = chunks.map((chunk) =>
          getDocs(query(collection(db, 'clientes'), where(documentId(), 'in', chunk)))
        );
        const snapshots = await Promise.all(batchPromises);
        setPopoverClientsMap((prev) => {
          const next = new Map(prev);
          snapshots.forEach((snap) => {
            snap.docs.forEach((d) => {
              next.set(d.id, { id: d.id, ...d.data() } as Client);
            });
          });
          return next;
        });
      } catch (err) {
        console.error('Error fetching clients in popover:', err);
      }
    };

    fetchMissingClients();
  }, [allOnlineReservations, reservations, clients, isStaff, popoverClientsMap]);

  // Resolutores seguros para información del cliente
  const resolveClient = (res: Reservation): Client | null => {
    if (res.customer && (res.customer.nombre || res.customer.telefono)) {
      return res.customer;
    }
    if (res.cliente_id) {
      const fromProps = clients.find((c) => c.id === res.cliente_id);
      if (fromProps) return fromProps;
      const fromPopover = popoverClientsMap.get(res.cliente_id);
      if (fromPopover) return fromPopover;
    }
    return null;
  };

  const getClientDisplayName = (res: Reservation): string => {
    const client = resolveClient(res);
    if (client?.nombre) {
      return formatClientName(client.nombre, client.apellido, 'Cliente');
    }

    // Fallbacks directos desde el documento de la reserva en Firestore
    const rawName =
      (res as any).cliente_nombre ||
      (res as any).client?.nombre ||
      (res as any).client?.name ||
      (res as any).customer?.nombre ||
      (res as any).nombre_cliente;

    if (rawName && typeof rawName === 'string' && rawName.trim().length > 0) {
      return formatClientName(rawName.trim(), undefined, rawName.trim());
    }

    if (client?.apellido) {
      return client.apellido.trim();
    }

    const phone =
      (res as any).cliente_telefono ||
      (res as any).telefono ||
      client?.telefono;

    if (phone && typeof phone === 'string' && phone.trim().length >= 4) {
      const last4 = phone.trim().slice(-4);
      return `Cliente (...${last4})`;
    }

    return 'Cliente';
  };

  const getClientPhone = (res: Reservation): string => {
    const client = resolveClient(res);
    const phoneRaw = String(
      client?.telefono ||
      (res as any).cliente_telefono ||
      (res as any).telefono ||
      ''
    ).trim();
    const digits = phoneRaw.replace(/\D/g, '');
    if (!digits) return '';
    if (phoneRaw.startsWith('+')) return digits;
    return digits.length === 10 ? '52' + digits : digits;
  };

  const handleCardClick = (res: Reservation) => {
    const client = resolveClient(res);
    const clientName = getClientDisplayName(res);
    const enrichedRes = {
      ...res,
      customer: client || (res.customer ? res.customer : ({
        id: res.cliente_id || 'cliente',
        nombre: clientName,
        telefono: (res as any).cliente_telefono || (res as any).telefono || '',
        correo: (res as any).cliente_email || (res as any).correo || '',
      } as Client)),
    };
    onSelectReservation(enrichedRes);
    setIsMinimized(true);
  };

  // Desglosar reglas aplicables
  const avisosList =
    rules.reglas_avisos_agenda && rules.reglas_avisos_agenda.length > 0
      ? rules.reglas_avisos_agenda
      : DEFAULT_AVISOS_AGENDA_RULES;

  const whatsappRule = avisosList.find(
    (r) => r.tipo === 'recordatorio_whatsapp' || r.id === 'aviso_recordatorio_whatsapp'
  );
  const atrasadaRule = avisosList.find(
    (r) => r.tipo === 'cita_atrasada_asistencia' || r.id === 'aviso_cita_atrasada'
  );

  const isWhatsappActive = whatsappRule ? whatsappRule.activa !== false : true;
  const anticipacionMinutos = Number(whatsappRule?.tiempo_anticipacion_minutos) || 120;
  const urgenteMinutos = Number(whatsappRule?.tiempo_urgente_minutos) || 60;
  const omitirCreacionMinutos = Number(whatsappRule?.omitir_si_creada_en_minutos) || 45;

  const isAtrasadaActive = atrasadaRule ? atrasadaRule.activa !== false : true;
  const toleranciaAtrasadaMinutos = Number(atrasadaRule?.tolerancia_retraso_minutos) || 5;

  // 1. Citas que requieren Recordatorio Preventivo por WhatsApp (2h / 1h antes)
  const whatsappReminderReservations = useMemo(() => {
    if (isStaff || !todayStr || !reservations || reservations.length === 0 || !isWhatsappActive) {
      return [];
    }

    return reservations.filter((res) => {
      if (dismissedReminderIds.has(res.id)) return false;
      if (res.fecha !== todayStr) return false;
      if (res.whatsappReminderSent || (res as any).chatReminderSent) return false;
      if (res.whatsappReminderNotNeeded) return false;

      // Si ya se envió recordatorio en el chat de la App del cliente, omitir
      if (Boolean((res as any).chatReminderSent)) return false;

      if (
        res.estado === 'Asiste' ||
        res.estado === 'En espera' ||
        res.estado === 'Cancelado' ||
        res.estado === 'No asiste' ||
        res.estado === 'Completado' ||
        res.estado === 'Venta completada' ||
        String(res.pago_estado || '').toLowerCase() === 'pagado' ||
        String(res.pago_estado || '').toLowerCase() === 'paid'
      ) {
        return false;
      }

      if (isShortNoticeAppointment(res, omitirCreacionMinutos)) return false;

      if (!res.hora_inicio || typeof res.hora_inicio !== 'string') return false;
      const parts = res.hora_inicio.split(':');
      if (parts.length < 2) return false;
      const h = parseInt(parts[0], 10);
      const m = parseInt(parts[1], 10);
      if (isNaN(h) || isNaN(m)) return false;

      const startMin = h * 60 + m;
      const minsUntilStart = startMin - nowMinutes;

      return minsUntilStart <= anticipacionMinutos && minsUntilStart >= -10;
    });
  }, [
    isStaff,
    todayStr,
    reservations,
    isWhatsappActive,
    anticipacionMinutos,
    omitirCreacionMinutos,
    nowMinutes,
    dismissedReminderIds,
  ]);

  // 2. Citas atrasadas sin registrar asistencia (> 5 min de cortesía)
  const overdueReservations = useMemo(() => {
    if (isStaff || !todayStr || !reservations || reservations.length === 0 || !isAtrasadaActive) {
      return [];
    }

    const taggedStatuses = [
      'Confirmado',
      'Asiste',
      'En espera',
      'Completado',
      'Venta completada',
      'No asiste',
      'Cancelado',
    ];

    return reservations.filter((res) => {
      if (res.fecha !== todayStr) return false;
      if (res.estado && taggedStatuses.includes(res.estado)) return false;
      if (isPaidOrCompletedReservation(res)) return false;

      if (!res.hora_inicio || typeof res.hora_inicio !== 'string') return false;
      const parts = res.hora_inicio.split(':');
      if (parts.length < 2) return false;
      const h = parseInt(parts[0], 10);
      const m = parseInt(parts[1], 10);
      if (isNaN(h) || isNaN(m)) return false;

      const startMin = h * 60 + m;
      return nowMinutes >= startMin + toleranciaAtrasadaMinutos;
    });
  }, [isStaff, reservations, todayStr, nowMinutes, isAtrasadaActive, toleranciaAtrasadaMinutos]);

  const totalCount =
    allOnlineReservations.length +
    whatsappReminderReservations.length +
    overdueReservations.length;

  // Autoexpandir al centro y reproducir alerta sonora únicamente cuando aparece un aviso NUEVO (una vez por aviso)
  const alertedNoticeKeysRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (isStaff) return;

    const currentKeys: string[] = [
      ...allOnlineReservations.map((r) => `online_${r.id}`),
      ...whatsappReminderReservations.map((r) => `rem_${r.id}`),
      ...overdueReservations.map((r) => `over_${r.id}`),
    ];

    const hasBrandNewNotice = currentKeys.some((k) => !alertedNoticeKeysRef.current.has(k));
    currentKeys.forEach((k) => alertedNoticeKeysRef.current.add(k));

    if (hasBrandNewNotice && totalCount > 0) {
      const hasOtherOpenDialog =
        typeof document !== 'undefined' &&
        Boolean(
          document.querySelector(
            '[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"]'
          )
        );
      if (hasOtherOpenDialog) {
        setIsMinimized(true);
      } else {
        setIsMinimized(false);
      }
      playStrongNotificationAlert();
    }
  }, [allOnlineReservations, whatsappReminderReservations, overdueReservations, totalCount, isStaff]);

  // Acción: Enviar confirmación por WhatsApp a cita en línea
  const handleSendOnlineConfirmation = async (res: Reservation, e: React.MouseEvent) => {
    e.stopPropagation();
    const phone = getClientPhone(res);
    const formattedPhone = phone.length === 10 ? '52' + phone : phone;

    const prof = professionals.find(
      (p) => p.id === res.barbero_id || res.items?.some((i) => i.barbero_id === p.id)
    );
    const profName = prof ? prof.publicName || prof.name : 'tu barbero';

    let servicesText = '';
    if (res.items && res.items.length > 0) {
      servicesText = res.items.map((i) => i.nombre || i.servicio).join(', ');
    } else {
      servicesText = (res as any).servicio || 'Servicio';
    }

    const clientName = getClientDisplayName(res);
    const locationStr = 'Suc. Sombrerete';

    let datePretty = res.fecha;
    try {
      datePretty = format(parseISO(res.fecha + 'T12:00:00'), "EEEE, dd 'de' MMMM", { locale: es });
      datePretty = datePretty.charAt(0).toUpperCase() + datePretty.slice(1);
    } catch (_) {}

    // Asegurar obtención en vivo de la plantilla configurada en Administración / Ajustes
    let activeTemplate = whatsappConfirmationTemplate;
    if (db) {
      try {
        const snap = await getDoc(doc(db, 'configuracion', 'whatsapp'));
        if (snap.exists()) {
          const d = snap.data();
          const confTpl = d.whatsappMessageTemplate || d.whatsappConfirmationTemplate || d.whatsappTemplate;
          if (confTpl) {
            activeTemplate = confTpl;
            setWhatsappConfirmationTemplate(confTpl);
          }
        }
      } catch (_) {}
    }

    const message = activeTemplate
      .replace(/{nombre}/gi, clientName)
      .replace(/{cliente}/gi, clientName)
      .replace(/{servicios}/gi, servicesText)
      .replace(/{servicio}/gi, servicesText)
      .replace(/{fecha}/gi, datePretty)
      .replace(/{hora}/gi, res.hora_inicio || '')
      .replace(/{horario}/gi, res.hora_inicio || '')
      .replace(/{profesional}/gi, profName)
      .replace(/{barbero}/gi, profName)
      .replace(/{ubicacion}/gi, locationStr)
      .replace(/{sucursal}/gi, locationStr);

    if (formattedPhone) {
      window.open(`https://wa.me/${formattedPhone}?text=${encodeURIComponent(message)}`, '_blank');
    }

    try {
      if (db) {
        const targetCol = (res as any).isSandbox ? 'reservas_sandbox' : 'reservas';
        await updateDoc(doc(db, targetCol, res.id), {
          whatsappConfirmationSent: true,
        });
      }
      toast({
        title: 'Mensaje de WhatsApp abierto',
        description: `WhatsApp abierto para ${clientName}. La confirmación de la cita debe registrarse de manera manual una vez que el cliente confirme.`,
      });
    } catch (err) {
      console.error('Error al registrar envío de confirmación online:', err);
    }
  };

  // Acción directa: Confirmar cita en línea sin abrir WhatsApp
  const handleConfirmDirectly = async (res: Reservation, e: React.MouseEvent) => {
    e.stopPropagation();
    try {
      if (db) {
        const targetCol = (res as any).isSandbox ? 'reservas_sandbox' : 'reservas';
        await updateDoc(doc(db, targetCol, res.id), {
          whatsappConfirmationSent: true,
          estado: 'Confirmado',
        });
      }
      onUpdateStatus(res.id, 'Confirmado');
      toast({
        title: 'Cita Confirmada',
        description: 'La cita fue marcada como confirmada en la agenda.',
      });
    } catch (err) {
      console.error('Error al confirmar directamente:', err);
    }
  };

  // Acción directa: Enviar recordatorio por WhatsApp y marcar como enviado
  const handleSendReminderWhatsApp = async (res: Reservation, e: React.MouseEvent) => {
    e.stopPropagation();
    const phone = getClientPhone(res);
    const formattedPhone = phone.length === 10 ? '52' + phone : phone;

    const prof = professionals.find(
      (p) => p.id === res.barbero_id || res.items?.some((i) => i.barbero_id === p.id)
    );
    const profName = prof ? prof.publicName || prof.name : 'tu barbero';

    let servicesText = '';
    if (res.items && res.items.length > 0) {
      servicesText = res.items.map((i) => i.nombre || i.servicio).join(', ');
    } else {
      servicesText = (res as any).servicio || 'Servicio';
    }

    const clientName = getClientDisplayName(res);
    const locationStr = 'Suc. Sombrerete';

    let datePretty = res.fecha;
    try {
      datePretty = format(parseISO(res.fecha + 'T12:00:00'), "EEEE, dd 'de' MMMM", { locale: es });
      datePretty = datePretty.charAt(0).toUpperCase() + datePretty.slice(1);
    } catch (_) {}

    let activeReminderTemplate = whatsappTemplate;
    if (db) {
      try {
        const snap = await getDoc(doc(db, 'configuracion', 'whatsapp'));
        if (snap.exists()) {
          const d = snap.data();
          if (d.whatsappReminderTemplate) {
            activeReminderTemplate = d.whatsappReminderTemplate;
            setWhatsappTemplate(d.whatsappReminderTemplate);
          }
        }
      } catch (_) {}
    }

    const message = activeReminderTemplate
      .replace(/{nombre}/gi, clientName)
      .replace(/{cliente}/gi, clientName)
      .replace(/{servicios}/gi, servicesText)
      .replace(/{servicio}/gi, servicesText)
      .replace(/{fecha}/gi, datePretty)
      .replace(/{hora}/gi, res.hora_inicio || '')
      .replace(/{horario}/gi, res.hora_inicio || '')
      .replace(/{profesional}/gi, profName)
      .replace(/{barbero}/gi, profName)
      .replace(/{ubicacion}/gi, locationStr)
      .replace(/{sucursal}/gi, locationStr);

    if (formattedPhone) {
      window.open(`https://wa.me/${formattedPhone}?text=${encodeURIComponent(message)}`, '_blank');
    }

    try {
      if (db) {
        const targetCol = (res as any).isSandbox ? 'reservas_sandbox' : 'reservas';
        await updateDoc(doc(db, targetCol, res.id), {
          whatsappReminderSent: true,
        });
      }
      toast({
        title: 'Recordatorio Enviado',
        description: `Se abrió WhatsApp para recordar la cita de ${clientName}.`,
      });
    } catch (err) {
      console.error('Error al actualizar whatsappReminderSent:', err);
    }
  };

  // Acción directa: Omitir recordatorio (sin enviar mensaje al cliente)
  const handleDismissReminder = async (res: Reservation, e: React.MouseEvent) => {
    e.stopPropagation();
    const clientName = getClientDisplayName(res);

    // Actualización optimista inmediata en interfaz
    setDismissedReminderIds((prev) => new Set(prev).add(res.id));

    try {
      if (db) {
        const targetCol = (res as any).isSandbox ? 'reservas_sandbox' : 'reservas';
        await updateDoc(doc(db, targetCol, res.id), {
          whatsappReminderSent: true,
          whatsappReminderNotNeeded: true,
        });
      }
      toast({
        title: 'Aviso Omitido',
        description: `Se omitió el recordatorio para ${clientName}.`,
      });
    } catch (err) {
      console.error('Error al omitir recordatorio:', err);
      setDismissedReminderIds((prev) => {
        const next = new Set(prev);
        next.delete(res.id);
        return next;
      });
      toast({
        variant: 'destructive',
        title: 'Error',
        description: 'No se pudo omitir el recordatorio.',
      });
    }
  };

  const formatReservationDay = (dateStr: string) => {
    if (!dateStr) return '';
    if (dateStr === todayStr) return 'Hoy';
    try {
      const d = parseISO(dateStr);
      const formatted = format(d, "EEE dd 'de' MMM", { locale: es });
      return formatted.charAt(0).toUpperCase() + formatted.slice(1);
    } catch (_) {
      return dateStr;
    }
  };

  if (isStaff) {
    return null;
  }

  // Filtrado según la pestaña seleccionada
  const filteredOnline =
    activeTab === 'all' || activeTab === 'online' ? allOnlineReservations : [];
  const filteredReminders =
    activeTab === 'all' || activeTab === 'whatsapp' ? whatsappReminderReservations : [];
  const filteredOverdues =
    activeTab === 'all' || activeTab === 'overdue' ? overdueReservations : [];

  return (
    <>
      {/* 1. Botón de Campanita en la Barra Superior de la Agenda */}
      <Popover open={isOpen} onOpenChange={setIsOpen}>
        <PopoverTrigger asChild>
          <Button
            variant="ghost"
            size="icon"
            onClick={() => {
              if (totalCount > 0) {
                setIsMinimized(false);
              }
            }}
            className="relative h-8 w-8 rounded-lg text-slate-400 hover:text-foreground hover:bg-muted/40 transition-colors"
            title={`Avisos de Agenda ${totalCount > 0 ? `(${totalCount} pendientes)` : ''}`}
          >
            <Bell className={cn('h-4 w-4', totalCount > 0 && 'text-blue-500')} />

            {totalCount > 0 && (
              <span className="absolute -top-0.5 -right-0.5 bg-red-600 text-white text-[9px] font-bold rounded-full h-3.5 min-w-[14px] px-0.5 flex items-center justify-center shadow-xs animate-pulse">
                {totalCount}
              </span>
            )}
          </Button>
        </PopoverTrigger>

        {/* Solo abrir Popover cuando totalCount === 0 (para informar que todo está al día) */}
        {totalCount === 0 && (
          <PopoverContent
            className="w-80 p-0 shadow-2xl border-2 border-blue-500 rounded-xl bg-background overflow-hidden"
            align="end"
          >
            <div className="p-3.5 bg-gradient-to-r from-[#10172b] via-[#1c2847] to-[#12192d] text-white flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Bell className="h-4 w-4 text-blue-400" />
                <h4 className="font-bold text-sm text-white">Avisos de Agenda</h4>
              </div>
              <Badge
                variant="outline"
                className="text-[10px] font-bold bg-white/10 text-slate-300 border-white/20"
              >
                Al día
              </Badge>
            </div>

            <div className="p-5 text-center text-muted-foreground space-y-2">
              <CheckCircle2 className="h-8 w-8 text-blue-500 mx-auto opacity-80" />
              <p className="text-xs font-semibold text-foreground">¡Todo al día en la agenda!</p>
              <p className="text-[11px] text-muted-foreground leading-relaxed">
                No hay reservas en línea por confirmar, recordatorios pendientes ni citas retrasadas.
              </p>
            </div>

            {onOpenBookingRules && (
              <div className="p-2.5 bg-muted/30 border-t border-border/60 flex items-center justify-center">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setIsOpen(false);
                    onOpenBookingRules();
                  }}
                  className="text-xs text-blue-400 hover:text-blue-300 gap-1.5 h-8 font-semibold"
                >
                  <BookOpen className="w-3.5 h-3.5" />
                  <span>Consultar Reglas de Agendamiento</span>
                </Button>
              </div>
            )}
          </PopoverContent>
        )}
      </Popover>

      {/* 2. MODAL DE AVISOS CENTRADO EN PANTALLA CON PORTAL Y BLOQUEO DE CAPAS INFERIORES */}
      <Dialog
        open={totalCount > 0 && !isMinimized}
        onOpenChange={(open) => {
          if (!open) {
            setIsMinimized(true);
          }
        }}
      >
        <DialogContent
          hideCloseButton={true}
          className="w-[95vw] sm:max-w-3xl lg:max-w-4xl bg-background rounded-2xl shadow-[0_10px_30px_rgba(59,130,246,0.18)] border-2 border-blue-500 p-0 overflow-hidden flex flex-col max-h-[88dvh] gap-0 pointer-events-auto"
          onPointerDownOutside={(e) => {
            e.preventDefault();
            e.stopPropagation();
            setIsMinimized(true);
          }}
          onInteractOutside={(e) => {
            e.preventDefault();
            e.stopPropagation();
            setIsMinimized(true);
          }}
          onClick={(e) => e.stopPropagation()}
        >
            {/* Cabecera Oficial VATOS ALFA con Franja Azul y Haz de Luz Oblicuo */}
            <div className="p-3 sm:p-4 bg-gradient-to-r from-[#10172b] via-[#1c2847] to-[#12192d] text-white flex items-center justify-between border-b border-blue-500/30 relative overflow-hidden gap-2.5">
              <div className="header-light-beam" aria-hidden="true" />
              <div className="relative z-10 flex items-center gap-2.5 min-w-0 flex-1">
                <Bell className="h-4 w-4 text-blue-400 shrink-0" />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <DialogTitle className="font-bold text-sm sm:text-base text-white tracking-wide whitespace-nowrap">
                      Avisos de Agenda
                    </DialogTitle>
                    <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-white/10 border border-white/20 text-[10px] sm:text-[11px] font-bold text-slate-200 whitespace-nowrap shrink-0 shadow-xs">
                      <span className="w-1.5 h-1.5 rounded-full bg-blue-400 animate-pulse" />
                      {totalCount} {totalCount === 1 ? 'pendiente' : 'pendientes'}
                    </span>
                  </div>
                  <DialogDescription className="text-[11px] text-slate-300 font-normal mt-0.5 hidden sm:block truncate">
                    Acción requerida para mantener la agenda sincronizada
                  </DialogDescription>
                </div>
              </div>

              {/* Acciones de la Cabecera */}
              <div className="relative z-10 flex items-center gap-1 shrink-0">
                {onOpenBookingRules && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      setIsMinimized(true);
                      onOpenBookingRules();
                    }}
                    className="h-8 px-2 text-slate-300 hover:text-white hover:bg-white/10 rounded-lg transition-colors gap-1.5 text-xs font-semibold"
                    title="Consultar Reglas de Agendamiento"
                  >
                    <BookOpen className="w-3.5 h-3.5 text-slate-300" />
                    <span className="hidden sm:inline">Reglas</span>
                  </Button>
                )}

                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    setIsMinimized(true);
                  }}
                  className="h-8 px-2.5 text-slate-300 hover:text-white hover:bg-white/10 rounded-lg transition-colors gap-1 text-xs font-semibold"
                  title="Minimizar modal de avisos"
                >
                  <ChevronDown className="w-4 h-4 text-slate-300" />
                  <span>Minimizar</span>
                </Button>
              </div>
            </div>

            {/* Selector de Pestañas */}
            <div className="flex items-center border-b border-border/60 bg-muted/20 px-3 py-2 gap-1.5 text-xs overflow-x-auto">
              <button
                type="button"
                onClick={() => setActiveTab('all')}
                className={cn(
                  'px-2.5 py-1 rounded-md font-semibold transition-colors shrink-0',
                  activeTab === 'all'
                    ? 'bg-[#202A49] text-white'
                    : 'text-muted-foreground hover:text-foreground'
                )}
              >
                Todos ({totalCount})
              </button>

              {allOnlineReservations.length > 0 && (
                <button
                  type="button"
                  onClick={() => setActiveTab('online')}
                  className={cn(
                    'px-2.5 py-1 rounded-md font-semibold transition-colors flex items-center gap-1 shrink-0',
                    activeTab === 'online'
                      ? 'bg-blue-600 text-white'
                      : 'text-muted-foreground hover:text-foreground'
                  )}
                >
                  <Globe className="w-3 h-3 text-blue-400" />
                  Por Confirmar ({allOnlineReservations.length})
                </button>
              )}

              {whatsappReminderReservations.length > 0 && (
                <button
                  type="button"
                  onClick={() => setActiveTab('whatsapp')}
                  className={cn(
                    'px-2.5 py-1 rounded-md font-semibold transition-colors flex items-center gap-1 shrink-0',
                    activeTab === 'whatsapp'
                      ? 'bg-blue-600 text-white'
                      : 'text-muted-foreground hover:text-foreground'
                  )}
                >
                  <WhatsAppIcon className="w-3 h-3 text-blue-400" />
                  Recordatorios ({whatsappReminderReservations.length})
                </button>
              )}

              {overdueReservations.length > 0 && (
                <button
                  type="button"
                  onClick={() => setActiveTab('overdue')}
                  className={cn(
                    'px-2.5 py-1 rounded-md font-semibold transition-colors flex items-center gap-1 shrink-0',
                    activeTab === 'overdue'
                      ? 'bg-red-600 text-white'
                      : 'text-muted-foreground hover:text-foreground'
                  )}
                >
                  <AlertCircle className="w-3 h-3 text-red-300" />
                  Por Etiquetar ({overdueReservations.length})
                </button>
              )}
            </div>

            {/* Listado en 2 columnas para tablet horizontal (1 columna en celular) */}
            <div className="flex-1 overflow-y-auto p-3 sm:p-4 grid grid-cols-1 md:grid-cols-2 gap-3 items-start max-h-[62dvh]">
              {/* 1. SECCIÓN: CITAS AGENDADAS EN LÍNEA PENDIENTES DE CONFIRMACIÓN */}
              {filteredOnline.map((res) => {
                const prof = professionals.find(
                  (p) => p.id === res.barbero_id || res.items?.some((i) => i.barbero_id === p.id)
                );
                const canal = String(res.canal_reserva || '').toLowerCase();
                const origen = String((res as any).origen || '').toLowerCase();
                const creadaPor = String((res as any).creada_por || '').toLowerCase();
                const notas = String((res as any).notas || '').toLowerCase();

                const isJanet =
                  canal.includes('janet') ||
                  origen.includes('janet') ||
                  canal.includes('chatbot') ||
                  origen.includes('chatbot') ||
                  creadaPor.includes('janet') ||
                  notas.includes('janet') ||
                  notas.includes('asistente virtual');

                const isApp =
                  !isJanet && (canal.includes('app') || origen.includes('app') || canal.includes('mobile'));

                const canalLabel = isJanet
                  ? 'Janeth'
                  : isApp
                  ? 'App Móvil'
                  : canal.includes('agenda')
                  ? 'Agenda'
                  : 'Web';

                const isDepositPaid =
                  res.pago_estado === 'deposit_paid' ||
                  res.pago_estado === 'anticipo_pagado' ||
                  Number((res as any).anticipo_pagado || 0) > 0;

                const dayLabel = formatReservationDay(res.fecha);

                let servicesText = '';
                if (res.items && res.items.length > 0) {
                  servicesText = res.items.map((i) => i.nombre || i.servicio).join(', ');
                } else {
                  servicesText = (res as any).servicio || 'Servicio';
                }

                return (
                  <div
                    key={`online_${res.id}`}
                    className="p-3.5 bg-card rounded-xl border border-blue-500/40 hover:border-blue-500 shadow-xs flex flex-col gap-2.5 transition-all group"
                  >
                    <div
                      className="flex items-start justify-between gap-2 cursor-pointer"
                      onClick={() => handleCardClick(res)}
                      title="Ver detalles completos de la reserva"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="font-bold text-sm text-foreground group-hover:text-blue-400 transition-colors flex items-center gap-1.5 truncate">
                            <User className="h-3.5 w-3.5 text-slate-400 shrink-0" />
                            <span className="truncate">
                              {getClientDisplayName(res)}
                            </span>
                          </span>

                          <Badge
                            variant="outline"
                            className="bg-blue-500/10 text-blue-400 border-blue-500/30 text-[10px] font-semibold py-0 px-1.5 flex items-center gap-1"
                          >
                            {isJanet ? (
                              <img
                                src="/janet-avatar.png"
                                alt="Janeth"
                                className="w-3.5 h-3.5 rounded-full object-cover shrink-0 ring-1 ring-blue-500/50"
                              />
                            ) : (
                              <Globe className="w-3 h-3 text-blue-400 shrink-0" />
                            )}
                            {canalLabel}
                          </Badge>

                          {isDepositPaid && (
                            <Badge
                              variant="outline"
                              className="bg-blue-500/15 text-blue-300 border-blue-400/40 text-[10px] font-bold py-0 px-1.5"
                            >
                              Anticipo Pagado
                            </Badge>
                          )}
                        </div>

                        <div className="flex items-center gap-2 text-xs text-muted-foreground mt-1 flex-wrap">
                          <span className="flex items-center gap-1 font-semibold text-foreground">
                            <Calendar className="h-3 w-3 text-slate-400 shrink-0" />
                            {dayLabel}
                          </span>
                          <span className="flex items-center gap-1 font-semibold text-foreground">
                            <Clock className="h-3 w-3 text-slate-400 shrink-0" />
                            {res.hora_inicio} - {res.hora_fin}
                          </span>
                          {prof && (
                            <span className="text-slate-400 text-[11px] truncate">
                              Barbero: <strong className="text-foreground">{prof.publicName || prof.name}</strong>
                            </span>
                          )}
                        </div>

                        <p className="text-[11px] text-muted-foreground mt-0.5 truncate">
                          {servicesText} • <strong className="text-foreground">${Number(res.total || 0).toFixed(2)} MXN</strong>
                        </p>
                      </div>
                    </div>

                    {/* Botones de acción directa */}
                    <div className="flex items-center gap-2 pt-2 border-t border-border/40">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={(e) => handleSendOnlineConfirmation(res, e)}
                        className="flex-1 h-8 text-xs bg-blue-500/10 hover:bg-blue-500/20 text-blue-400 border-blue-500/30 font-bold rounded-lg transition-colors gap-1.5"
                        title="Poner mensaje de confirmación en WhatsApp"
                      >
                        <WhatsAppIcon className="w-3.5 h-3.5 text-blue-400" />
                        <span>Mandar Confirmación</span>
                      </Button>

                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        onClick={(e) => handleConfirmDirectly(res, e)}
                        className="h-8 px-3 text-xs text-slate-300 hover:text-white hover:bg-white/10 border border-border/60 rounded-lg transition-colors gap-1 font-semibold"
                        title="Marcar confirmada sin abrir WhatsApp"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5 text-blue-400" />
                        <span>Confirmar</span>
                      </Button>
                    </div>
                  </div>
                );
              })}

              {/* 2. SECCIÓN: RECORDATORIOS WHATSAPP */}
              {filteredReminders.map((res) => {
                const [h = 0, m = 0] = (res.hora_inicio || '00:00').split(':').map(Number);
                const startMin = h * 60 + m;
                const minsUntil = startMin - nowMinutes;
                const isUrgent = minsUntil <= urgenteMinutos;

                const prof = professionals.find(
                  (p) => p.id === res.barbero_id || res.items?.some((i) => i.barbero_id === p.id)
                );

                return (
                  <div
                    key={`rem_${res.id}`}
                    className="p-3.5 bg-card rounded-xl border border-border/80 hover:border-blue-500/50 shadow-xs flex flex-col gap-2.5 transition-all group"
                  >
                    <div
                      className="flex items-start justify-between gap-2 cursor-pointer"
                      onClick={() => handleCardClick(res)}
                      title="Ver detalles de la cita"
                    >
                      <div className="min-w-0 flex-1">
                        <p className="font-bold text-sm text-foreground group-hover:text-blue-400 transition-colors flex items-center gap-1.5 truncate">
                          <User className="h-3.5 w-3.5 text-slate-400 shrink-0" />
                          <span className="truncate">
                            {getClientDisplayName(res)}
                          </span>
                        </p>
                        <p className="text-xs text-muted-foreground flex items-center gap-1 mt-0.5">
                          <Clock className="h-3 w-3 text-slate-400 shrink-0" />
                          <span className="font-semibold text-foreground">
                            {res.hora_inicio} - {res.hora_fin}
                          </span>
                          {prof && (
                            <span className="ml-1 text-[11px] text-slate-400 truncate">
                              ({prof.publicName || prof.name})
                            </span>
                          )}
                        </p>
                      </div>

                      <Badge
                        variant="outline"
                        className={cn(
                          'text-[10px] font-bold shrink-0',
                          isUrgent
                            ? 'bg-red-500/10 text-red-400 border-red-500/30'
                            : 'bg-blue-500/10 text-blue-400 border-blue-500/30'
                        )}
                      >
                        {isUrgent
                          ? `URGENTE • en ${Math.max(0, minsUntil)}m`
                          : `Recordatorio • en ${minsUntil}m`}
                      </Badge>
                    </div>

                    <div className="flex items-center gap-2 pt-2 border-t border-border/40">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="flex-1 h-8 text-xs bg-blue-500/10 hover:bg-blue-500/20 text-blue-400 border-blue-500/30 font-bold gap-1.5 rounded-lg transition-colors"
                        onClick={(e) => handleSendReminderWhatsApp(res, e)}
                        title="Abrir WhatsApp para enviar recordatorio preventivo"
                      >
                        <WhatsAppIcon className="w-3.5 h-3.5 text-blue-400" />
                        <span>Enviar Recordatorio</span>
                      </Button>

                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        onClick={(e) => handleDismissReminder(res, e)}
                        className="h-8 px-3 text-xs text-slate-300 hover:text-white hover:bg-white/10 border border-border/60 rounded-lg transition-colors gap-1 font-semibold"
                        title="Omitir envío de recordatorio sin mandar mensaje"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5 text-slate-400" />
                        <span>Omitir</span>
                      </Button>
                    </div>
                  </div>
                );
              })}

              {/* 3. SECCIÓN: CITAS ATRASADAS SIN REGISTRAR ASISTENCIA */}
              {filteredOverdues.map((res) => {
                const [h = 0, m = 0] = (res.hora_inicio || '00:00').split(':').map(Number);
                const startMin = h * 60 + m;
                const overdueMins = Math.max(0, nowMinutes - startMin);

                const prof = professionals.find(
                  (p) => p.id === res.barbero_id || res.items?.some((i) => i.barbero_id === p.id)
                );

                return (
                  <div
                    key={`over_${res.id}`}
                    className="p-3.5 bg-card rounded-xl border border-red-500/30 hover:border-red-500/60 shadow-xs flex flex-col gap-2.5 transition-all group"
                  >
                    <div
                      className="flex items-start justify-between gap-2 cursor-pointer"
                      onClick={() => handleCardClick(res)}
                      title="Ver detalles de la cita"
                    >
                      <div className="min-w-0 flex-1">
                        <p className="font-bold text-sm text-foreground group-hover:text-red-400 transition-colors flex items-center gap-1.5 truncate">
                          <User className="h-3.5 w-3.5 text-slate-400 shrink-0" />
                          <span className="truncate">
                            {getClientDisplayName(res)}
                          </span>
                        </p>
                        <p className="text-xs text-muted-foreground flex items-center gap-1 mt-0.5">
                          <Clock className="h-3 w-3 text-slate-400 shrink-0" />
                          <span className="font-semibold text-foreground">
                            {res.hora_inicio} - {res.hora_fin}
                          </span>
                          {prof && (
                            <span className="ml-1 text-[11px] text-slate-400 truncate">
                              ({prof.publicName || prof.name})
                            </span>
                          )}
                        </p>
                      </div>

                      <Badge
                        variant="outline"
                        className="bg-red-500/10 text-red-400 border-red-500/30 text-[10px] font-bold shrink-0"
                      >
                        +{overdueMins} min tarde
                      </Badge>
                    </div>

                    <div className="flex items-center gap-2 pt-2 border-t border-border/40">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="flex-1 h-8 text-xs bg-slate-100 hover:bg-slate-200 text-slate-700 dark:bg-slate-800 dark:text-slate-300 border-border/60 font-semibold rounded-lg"
                        onClick={(e) => {
                          e.stopPropagation();
                          onUpdateStatus(res.id, 'No asiste');
                        }}
                      >
                        <XCircle className="w-3.5 h-3.5 mr-1 text-slate-400" />
                        No Asistió
                      </Button>

                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="flex-1 h-8 text-xs bg-blue-500/10 hover:bg-blue-500/20 text-blue-400 border-blue-500/30 font-semibold rounded-lg"
                        onClick={(e) => {
                          e.stopPropagation();
                          onUpdateStatus(res.id, 'Confirmado');
                        }}
                      >
                        <CheckCircle2 className="w-3.5 h-3.5 mr-1 text-blue-400" />
                        Confirmar
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Pie Informativo */}
            <div className="p-3 bg-muted/30 border-t border-border/60 text-xs text-muted-foreground flex items-center justify-between">
              <span className="text-[11px]">
                💡 Envía confirmación o etiqueta el estado de la cita
              </span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  setIsMinimized(true);
                }}
                className="h-7 text-xs px-3 rounded-lg border-border/60 font-semibold"
              >
                Minimizar
              </Button>
            </div>
        </DialogContent>
      </Dialog>

      {/* 3. DOCK FLOTANTE MINIMIZADO EN LA ESQUINA INFERIOR DERECHA */}
      {totalCount > 0 && isMinimized && (
        <div
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            setIsMinimized(false);
          }}
          className="fixed bottom-4 right-4 sm:bottom-6 sm:right-6 z-30 flex items-center gap-2.5 px-3.5 py-2.5 bg-[#10172b] hover:bg-[#1a233a] text-white rounded-xl shadow-[0_10px_30px_rgba(16,23,43,0.5)] border-2 border-blue-500 cursor-pointer transition-all duration-200 hover:scale-105 active:scale-95 group animate-in slide-in-from-bottom-5"
          title="Click para abrir avisos de agenda"
        >
          <div className="relative flex items-center justify-center">
            <Bell className="w-4 h-4 text-blue-400 animate-bounce" />
            <span className="absolute -top-2 -right-2.5 bg-red-600 text-white text-[10px] font-bold rounded-full h-4 min-w-[16px] px-1 flex items-center justify-center shadow-md animate-pulse">
              {totalCount}
            </span>
          </div>
          <span className="text-xs font-bold tracking-wide">
            {totalCount === 1 ? '1 aviso pendiente' : `${totalCount} avisos pendientes`}
          </span>
          <ChevronUp className="w-4 h-4 text-blue-300 group-hover:-translate-y-0.5 transition-transform ml-1" />
        </div>
      )}
    </>
  );
}
