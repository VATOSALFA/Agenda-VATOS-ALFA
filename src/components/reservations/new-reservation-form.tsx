
'use client';

import * as React from 'react';
import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useForm, Controller, useFieldArray } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { addDoc, collection, getDocs, query, where, Timestamp, updateDoc, doc, getDoc, setDoc, limit, increment, deleteField } from 'firebase/firestore';
import { useToast } from '@/hooks/use-toast';
import { useFirestoreQuery } from '@/hooks/use-firestore';
import { cn, formatMoney } from '@/lib/utils';
import { parse, format, set, getDay, addMinutes, getHours, getMinutes, isToday as dateFnsIsToday, parseISO } from 'date-fns';
import { es } from 'date-fns/locale';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { ClientInput } from './client-input';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Calendar } from '@/components/ui/calendar';
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/ui/form';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import { User, Scissors, Tag, Calendar as CalendarIcon, Clock, Loader2, RefreshCw, Circle, UserPlus, Lock, Unlock, Edit, X, Mail, Phone, Bell, Plus, Trash2, Check, ChevronsUpDown, ChevronDown, ChevronUp, AlertTriangle, CalendarPlus, ShieldAlert, CheckCircle2, AlertCircle, Sparkles, CreditCard, DollarSign } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import type { Profesional, Service as ServiceType, Reservation, TimeBlock, Local, SaleItem as SaleItemType, Product } from '@/lib/types';
import type { Client } from '@/lib/types';
import { NewClientForm } from '../clients/new-client-form';
import { sendManualBookingConfirmation } from '@/lib/actions/booking';
import { isShortNoticeAppointment, isOpeningHourTime, isExpiredPendingDepositReservation, canMarkWaitingRoomInPerson, DEFAULT_BOOKING_RULES, ReglasReservasConfig } from '@/lib/booking-rules';
import { Card, CardContent } from '../ui/card';
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from '../ui/accordion';
import { Checkbox } from '../ui/checkbox';
import { Avatar, AvatarFallback, AvatarImage } from '../ui/avatar';
import { useLocal } from '@/contexts/local-context';
import { useAuth } from '@/contexts/firebase-auth-context';
import { ScrollArea } from '../ui/scroll-area';
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command"
import { ServiceInput } from './service-input';
import { SendConfirmationModal } from './send-confirmation-modal';
import {
  computeTimeSelectorOptions,
  getNormalizedDayOfWeek,
  getLocalDaySchedule,
  getEffectiveBarberDaySchedule,
  isTimeRangeCoveredBySpecialSchedule,
} from '@/lib/scheduling/schedule-engine';
import { ClientSummaryAndDepositCard } from './form-parts/client-summary-and-deposit-card';
import { ConfirmBarberLockModal } from './form-parts/confirm-barber-lock-modal';
import { DepositWarningModal } from './form-parts/deposit-warning-modal';

let cachedPopularCounts: Record<string, number> | null = null;

interface ReminderSettings {
  notifications: Record<string, { enabled: boolean }>;
}

interface AgendaSettings {
  overlappingReservations: boolean;
  resourceOverload: boolean;
  simultaneousReservations: boolean;
}

const createReservationSchema = (isEditMode: boolean) => z.object({
  cliente_id: z.string({ required_error: 'Debes seleccionar un cliente.' }).min(1, 'Debes seleccionar un cliente.'),
  items: z.array(
    z.object({
      servicio: z.string({ required_error: 'Debes seleccionar un servicio.' }).min(1, 'Debes seleccionar un servicio.'),
      barbero_id: z.string({ required_error: 'Debes seleccionar un profesional.' }).min(1, 'Debes seleccionar un profesional.'),
      duracion: z.number().optional(),
      hora_inicio_hora: z.string().optional(),
      hora_inicio_minuto: z.string().optional(),
      professional_lock: z.boolean().optional().default(false)
    })
  ).min(1, 'Debes agregar al menos un servicio.'),
  fecha: z.date({ required_error: 'Debes seleccionar una fecha.' }),
  hora_inicio_hora: z.string({ required_error: 'Selecciona una hora.' }).min(1, "Selecciona una hora."),
  hora_inicio_minuto: z.string({ required_error: 'Selecciona un minuto.' }).min(1, "Selecciona un minuto."),
  hora_fin_hora: z.string({ required_error: 'Selecciona una hora de fin.' }).min(1, "Selecciona una hora de fin."),
  hora_fin_minuto: z.string({ required_error: 'Selecciona un minuto de fin.' }).min(1, "Selecciona un minuto de fin."),
  precio: z.coerce.number().optional().default(0),
  estado: z.string().optional(),
  notas: z.string().optional(),
  nota_interna: z.string().optional(),
  notifications: z.object({
    email_notification: z.boolean().default(true),
    whatsapp_notification: z.boolean().default(false),
    whatsapp_reminder: z.boolean().default(false),
  }).optional(),
  local_id: z.string({ required_error: 'Se requiere un local.' }).min(1, 'Se requiere un local.')
}).refine(data => {
  if (data.hora_inicio_hora && data.hora_inicio_minuto && data.hora_fin_hora && data.hora_fin_minuto) {
    const start = parseInt(data.hora_inicio_hora) * 60 + parseInt(data.hora_inicio_minuto);
    const end = parseInt(data.hora_fin_hora) * 60 + parseInt(data.hora_fin_minuto);
    return end > start;
  }
  return true;
}, {
  message: 'La hora de fin debe ser posterior a la hora de inicio.',
  path: ['hora_fin_hora'],
}).refine(data => {
  if (isEditMode) return true; // Don't validate past dates when editing
  if (!data.fecha || !data.hora_inicio_hora || !data.hora_inicio_minuto) return true;

  const now = new Date();
  const selectedDateTime = new Date(data.fecha);
  selectedDateTime.setHours(parseInt(data.hora_inicio_hora, 10), parseInt(data.hora_inicio_minuto, 10), 0, 0);

  // Allow a small grace period (e.g., 1 minute) to account for delays, only if it's today
  if (dateFnsIsToday(selectedDateTime)) {
    now.setMinutes(now.getMinutes() - 1);
  } else {
    selectedDateTime.setHours(0, 0, 0, 0);
    now.setHours(0, 0, 0, 0);
  }

  return selectedDateTime >= now;

}, {
  message: 'No se pueden crear reservas en una fecha u hora pasada.',
  path: ['hora_inicio_hora'],
});


type ReservationFormData = z.infer<ReturnType<typeof createReservationSchema>>;

interface NewReservationFormProps {
  onFormSubmit: (newReservation?: any) => void;
  isOpen?: boolean; // For standalone dialog usage
  onOpenChange?: (isOpen: boolean) => void; // For standalone dialog usage
  isEditMode?: boolean;
  initialData?: Partial<Reservation> & { id?: string };
  isDialogChild?: boolean;
  isSandboxMode?: boolean;
}

const statusOptions = [
  { value: 'Reservado', label: 'Reservado', color: 'bg-blue-500', hex: '#3b82f6' },
  { value: 'Confirmado', label: 'Confirmado', color: 'bg-yellow-400', hex: '#facc15' },
  { value: 'En espera', label: 'En Espera', color: 'bg-emerald-500', hex: '#22c55e' },
  { value: 'Asiste', label: 'Asiste', color: 'bg-pink-400', hex: '#ec4899' },
  { value: 'No asiste', label: 'No Asistió', color: 'bg-orange-400', hex: '#f97316' },
  { value: 'Pendiente', label: 'Pendiente de Pago', color: 'bg-red-500', hex: '#ef4444' },
  { value: 'Cancelado', label: 'Cancelado', color: 'bg-slate-400', hex: '#94a3b8' },
];

const getStatusInfo = (status?: string) => {
  const norm = (status || '').toLowerCase().trim();
  if (norm.includes('confirm')) return { label: 'Confirmado', hex: '#facc15', color: 'bg-yellow-400' };
  if (norm.includes('espera')) return { label: 'En Espera', hex: '#22c55e', color: 'bg-emerald-500' };
  if (norm.includes('asist') && !norm.includes('no')) return { label: 'Asiste', hex: '#ec4899', color: 'bg-pink-400' };
  if (norm.includes('no asist') || norm.includes('no_asist') || norm.includes('inasist')) return { label: 'No Asistió', hex: '#f97316', color: 'bg-orange-400' };
  if (norm.includes('pend') || norm.includes('adeudo')) return { label: 'Pendiente', hex: '#ef4444', color: 'bg-red-500' };
  if (norm.includes('cancel')) return { label: 'Cancelado', hex: '#94a3b8', color: 'bg-slate-400' };
  return { label: 'Reservado', hex: '#3b82f6', color: 'bg-blue-500' };
};

const ClientCombobox = React.memo(({ clients, loading, value, onChange, onSearchChange }: { clients: Client[], loading: boolean, value: string, onChange: (value: string) => void, onSearchChange?: (val: string) => void }) => {
  return (
    <ClientInput
      clients={clients}
      value={value}
      onChange={onChange}
      loading={loading}
      onSearchChange={onSearchChange}
    />
  );
});

ClientCombobox.displayName = 'ClientCombobox';


// Helper function to safely parse date from various formats
const safeParseDate = (rawDate: any): Date | null => {
  if (!rawDate) return null;
  if (rawDate instanceof Date) return rawDate;
  if (typeof rawDate === 'string') return parseISO(rawDate);
  if (typeof rawDate === 'object' && rawDate !== null && typeof (rawDate as any).seconds === 'number') {
    return new Date((rawDate as any).seconds * 1000);
  }
  return null;
}

export function NewReservationForm({
  isOpen,
  onOpenChange,
  onFormSubmit,
  initialData,
  isEditMode = false,
  isDialogChild = false,
  isSandboxMode: propSandboxMode = false
}: NewReservationFormProps) {
  const isTargetSandbox = Boolean((initialData as any)?.isSandbox || propSandboxMode);
  const { toast } = useToast();
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isClientModalOpen, setIsClientModalOpen] = useState(false);
  const [isEditingClient, setIsEditingClient] = useState(false);
  const [availabilityErrors, setAvailabilityErrors] = useState<Record<number, string>>({});
  const [isProfessionalLocked, setIsProfessionalLocked] = useState(false);
  const [showConfirmLockModal, setShowConfirmLockModal] = useState(false);
  const [pendingSubmitData, setPendingSubmitData] = useState<any>(null);
  const [pendingConfirmProfs, setPendingConfirmProfs] = useState<string[]>([]);
  const [currentConfirmIdx, setCurrentConfirmIdx] = useState<number>(-1);
  const [confirmedLocks, setConfirmedLocks] = useState<Record<string, boolean>>({});
  const [isCalendarOpen, setIsCalendarOpen] = useState(false);
  const [clientSearchTerm, setClientSearchTerm] = useState('');
  const [depositPaid, setDepositPaid] = useState<boolean>(false);
  const [existingPaidDepositAmount, setExistingPaidDepositAmount] = useState<number>(0);
  const [depositMethod, setDepositMethod] = useState<string>('efectivo');
  const [manualDepositAmount, setManualDepositAmount] = useState<string>('');
  const [manualDepositEnabled, setManualDepositEnabled] = useState<boolean>(false);
  const [isSendLinkModalOpen, setIsSendLinkModalOpen] = useState<boolean>(false);
  const [createdReservationForLink, setCreatedReservationForLink] = useState<Reservation | null>(null);
  const [showDepositWarningModal, setShowDepositWarningModal] = useState<boolean>(false);
  const [pendingSaveData, setPendingSaveData] = useState<any>(null);
  const [isClientStatsExpanded, setIsClientStatsExpanded] = useState<boolean>(false);
  const [isDepositRuleExpanded, setIsDepositRuleExpanded] = useState<boolean>(false);
  const lastInitializedIdRef = useRef<string | null>(null);
  const isCustomPriceRef = useRef<boolean>(false);
  const { user, db } = useAuth();
  const { selectedLocalId } = useLocal();

  // Helper for checking permissions
  const canSee = useCallback((permission: string) => {
    if (!user || !user.permissions) return false;
    if (user.role === 'Administrador general') return true;
    return user.permissions.includes(permission);
  }, [user]);

  const formSchema = useMemo(() => createReservationSchema(isEditMode), [isEditMode]);

  const form = useForm<ReservationFormData>({
    resolver: zodResolver(formSchema),
    mode: 'onBlur',
    defaultValues: {
      fecha: new Date(),
      notas: '',
      nota_interna: '',
      estado: 'Reservado',
      precio: 0,
      items: [{ servicio: '', barbero_id: '', duracion: 0 }],
      notifications: {
        email_notification: true,
        whatsapp_notification: false,
        whatsapp_reminder: false,
      }
    },
  });

  const { fields, append, remove } = useFieldArray({
    control: form.control,
    name: "items"
  });

  const watchedDate = form.watch('fecha');
  const selectedDateStr = useMemo(() => {
    if (!watchedDate) return format(new Date(), 'yyyy-MM-dd');
    const parsed = safeParseDate(watchedDate);
    return parsed ? format(parsed, 'yyyy-MM-dd') : format(new Date(), 'yyyy-MM-dd');
  }, [watchedDate]);

  const { data: clients, loading: clientsLoading, setKey: setClientQueryKey } = useFirestoreQuery<Client>(isOpen ? 'clientes' : null);
  const { data: rawProfessionals = [], loading: professionalsLoading } = useFirestoreQuery<Profesional>('profesionales');
  const { data: rawServices = [], loading: servicesLoading } = useFirestoreQuery<ServiceType>('servicios');
  const professionals = useMemo(() => rawProfessionals.filter(p => p.active === true), [rawProfessionals]);
  const services = useMemo(() => rawServices.filter(s => s.active === true), [rawServices]);
  const { data: locales } = useFirestoreQuery<Local>('locales');
  const { data: serviceCategories } = useFirestoreQuery<any>('categorias_servicios');
  const { data: products } = useFirestoreQuery<Product>('productos');
  const { data: allReservations, loading: reservationsLoading } = useFirestoreQuery<Reservation>(
    isOpen ? 'reservas' : null,
    `reservations-form-${selectedDateStr}-${selectedLocalId}`,
    where('fecha', '==', selectedDateStr)
  );
  const { data: allTimeBlocks, loading: blocksLoading } = useFirestoreQuery<TimeBlock>(
    isOpen ? 'bloqueos_horario' : null,
    `blocks-form-${selectedDateStr}-${selectedLocalId}`,
    where('fecha', '==', selectedDateStr)
  );
  const { data: reminderSettingsData, loading: reminderSettingsLoading } = useFirestoreQuery<ReminderSettings>(isOpen ? 'configuracion' : null, 'recordatorios-cfg', where('__name__', '==', 'recordatorios'));
  const { data: agendaSettingsData, loading: agendaSettingsLoading } = useFirestoreQuery<AgendaSettings>(isOpen ? 'configuracion' : null, 'agenda-cfg', where('__name__', '==', 'agenda'));
  const { data: bookingRulesData } = useFirestoreQuery<ReglasReservasConfig>(isOpen ? 'configuracion' : null, 'reglas-reservas-cfg', where('__name__', '==', 'reglas_reservas'));
  const { data: specialJourneys, loading: specialJourneysLoading } = useFirestoreQuery<any>(
    isOpen ? 'jornadas_especiales' : null,
    `special-form-${selectedDateStr}-${selectedLocalId}`,
    where('fecha', '==', selectedDateStr)
  );

  const reminderSettings = reminderSettingsData?.[0];
  const agendaSettings = agendaSettingsData?.[0];
  const watchedLocalId = form.watch('local_id');
  const currentLocal = useMemo(() => {
    const locId = watchedLocalId || selectedLocalId;
    if (locId && locId !== 'todos') {
      const found = locales?.find(l => l.id === locId);
      if (found) return found;
    }
    return locales?.[0];
  }, [locales, watchedLocalId, selectedLocalId]);
  const bookingRules = bookingRulesData?.[0] || DEFAULT_BOOKING_RULES;
  const maxInasistenciasPermitidas = Math.max(1, Number(bookingRules.max_inasistencias_permitidas) || 2);
  const penalizacionPorcentaje = Number(bookingRules.penalizacion_anticipo_porcentaje) || 50;
  const isPenalizacionActive = bookingRules.penalizacion_inasistencias_activa !== false;

  const filteredProfessionals = useMemo(() => {
    let pros = professionals;
    if (!canSee('ver_agenda_global')) {
      const myProf = pros.find(p => p.email === user?.email);
      if (myProf) {
        pros = [myProf];
      } else {
        pros = [];
      }
    }
    return pros;
  }, [professionals, canSee, user]);

  const selectedClientId = form.watch('cliente_id');
  const watchedItems = form.watch('items');

  const selectedClient = useMemo(() => {
    return clients.find(c => c.id === selectedClientId)
  }, [selectedClientId, clients]);

  const [selectedClientReservations, setSelectedClientReservations] = useState<Reservation[]>([]);

  useEffect(() => {
    if (!selectedClient || !db) {
      setSelectedClientReservations([]);
      return;
    }
    let isSubscribed = true;
    const fetchReservations = async () => {
      try {
        const q = query(collection(db, 'reservas'), where('cliente_id', '==', selectedClient.id));
        const snap = await getDocs(q);
        if (isSubscribed) {
          const list = snap.docs.map(d => ({ id: d.id, ...d.data() } as Reservation));
          setSelectedClientReservations(list);
        }
      } catch (err) {
        console.error("Error checking client reservations in form:", err);
      }
    };
    fetchReservations();
    return () => { isSubscribed = false; };
  }, [selectedClient, db]);

  const servicesMap = useMemo(() => {
    if (!services) return new Map<string, ServiceType>();
    return new Map(services.map(s => [s.id, s]));
  }, [services]);

  const clientStats = useMemo(() => {
    if (!selectedClient) {
      return { totalCitas: 0, asistidasCount: 0, inasistenciasCount: 0, canceladasCount: 0 };
    }
    if (selectedClientReservations.length > 0) {
      const total = selectedClientReservations.length;
      const asistidas = selectedClientReservations.filter(r => r.estado === 'Asiste' || r.estado === 'Pagado' || r.pago_estado === 'Pagado').length;
      const inasistencias = selectedClientReservations.filter(r => r.estado === 'No asiste').length;
      const canceladas = selectedClientReservations.filter(r => r.estado === 'Cancelado').length;
      return {
        totalCitas: Math.max(total, Number(selectedClient.citas_totales) || 0),
        asistidasCount: Math.max(asistidas, Number(selectedClient.citas_asistidas) || 0),
        inasistenciasCount: Math.max(inasistencias, Number(selectedClient.citas_no_asistidas) || 0),
        canceladasCount: Math.max(canceladas, Number(selectedClient.citas_canceladas) || 0),
      };
    }
    return {
      totalCitas: Number(selectedClient.citas_totales) || 0,
      asistidasCount: Number(selectedClient.citas_asistidas) || 0,
      inasistenciasCount: Number(selectedClient.citas_no_asistidas) || 0,
      canceladasCount: Number(selectedClient.citas_canceladas) || 0,
    };
  }, [selectedClient, selectedClientReservations]);

  const unattendedCount = clientStats.inasistenciasCount;

  const isConcluded = useMemo(() => {
    if (!isEditMode || !initialData) return false;
    const todayStr = format(new Date(), 'yyyy-MM-dd');
    const initialDateStr = initialData.fecha
      ? (typeof initialData.fecha === 'string'
          ? initialData.fecha
          : (typeof (initialData.fecha as any)?.toDate === 'function'
              ? format((initialData.fecha as any).toDate(), 'yyyy-MM-dd')
              : ((initialData.fecha as any) instanceof Date
                  ? format(initialData.fecha as any, 'yyyy-MM-dd')
                  : String(initialData.fecha))))
      : '';
    const isPast = Boolean(initialDateStr && initialDateStr < todayStr);
    const isFullyPaidAndAttended = Boolean(
      (initialData.estado === 'Asiste' || initialData.estado === 'Completado' || initialData.estado === 'Venta completada') &&
      initialData.pago_estado === 'Pagado'
    );
    return isPast || isFullyPaidAndAttended;
  }, [isEditMode, initialData]);

  const isClientExempt = useMemo(() => {
    if (!selectedClient) return false;
    return Boolean(
      selectedClient.exento_anticipo === true &&
      Number(selectedClient.faltas_desde_exencion || 0) < 2
    );
  }, [selectedClient]);

  const isAnticipoRequiredDueToHistory = !isClientExempt && isPenalizacionActive && unattendedCount >= maxInasistenciasPermitidas;

  const isMontoMinimoActive = bookingRules.anticipo_monto_minimo_activo !== false;
  const montoMinimoThreshold = Number(bookingRules.anticipo_monto_minimo) || 190;
  const anticipoPorcentajeDefecto = Number(bookingRules.anticipo_porcentaje_defecto) || 50;

  const isOpeningHourRuleActive = bookingRules.anticipo_horario_apertura_activo !== false;
  const openingHourTarget = bookingRules.anticipo_horario_apertura_hora || '10:00';
  const openingHourTargetEnd = bookingRules.anticipo_horario_apertura_hora_fin || '10:30';
  const openingHourPorcentaje = Number(bookingRules.anticipo_horario_apertura_porcentaje) || anticipoPorcentajeDefecto;
  const watchedStartHour = form.watch('hora_inicio_hora');
  const watchedStartMin = form.watch('hora_inicio_minuto');

  const isOpeningHourSelected = useMemo(() => {
    const mainTime = `${watchedStartHour || ''}:${watchedStartMin || ''}`;
    if (watchedStartHour && watchedStartMin && isOpeningHourTime(mainTime, openingHourTarget, openingHourTargetEnd)) {
      return true;
    }
    return (watchedItems || []).some(
      (item: any) =>
        item?.hora_inicio_hora &&
        item?.hora_inicio_minuto &&
        isOpeningHourTime(`${item.hora_inicio_hora}:${item.hora_inicio_minuto}`, openingHourTarget, openingHourTargetEnd)
    );
  }, [watchedStartHour, watchedStartMin, watchedItems, openingHourTarget, openingHourTargetEnd]);

  const isNewClient = useMemo(() => {
    if (!selectedClient) return false;
    return clientStats.totalCitas === 0;
  }, [selectedClient, clientStats.totalCitas]);

  const watchedPrice = form.watch('precio');

  const currentTotal = useMemo(() => {
    let itemsSum = 0;
    (watchedItems || []).forEach(item => {
      if (item.servicio) {
        const s = servicesMap.get(item.servicio);
        if (s && s.price) {
          itemsSum += Number(s.price);
        } else {
          const p = products?.find(prod => prod.id === item.servicio);
          if (p && p.public_price) itemsSum += Number(p.public_price);
        }
      }
    });
    const rawPriceNum = Number(watchedPrice);
    if (watchedPrice !== undefined && String(watchedPrice).trim() !== '' && !Number.isNaN(rawPriceNum)) {
      if (rawPriceNum > 0 || isCustomPriceRef.current) {
        return Math.round(rawPriceNum * 100) / 100;
      }
    }
    return itemsSum;
  }, [watchedPrice, watchedItems, servicesMap, products]);

  const computeSpecificServiceDeposit = useCallback((itemsList: any[], svcMap: Map<string, ServiceType>) => {
    let sum = 0;
    (itemsList || []).forEach((item: any) => {
      const svcId = item?.servicio || item?.id;
      const svc = svcId ? svcMap.get(svcId) : undefined;
      if (!svc) return;
      const price = Number(item?.precio ?? svc.price) || 0;
      const pType = (svc as any).payment_type || 'no-payment';
      if (pType === 'online-deposit') {
        const amountType = (svc as any).payment_amount_type || '%';
        const amountVal = Number((svc as any).payment_amount_value ?? 0);
        if (amountType === '$' && amountVal > 0) {
          sum += Math.min(amountVal, price);
        } else if (amountType === '%' && amountVal > 0) {
          sum += price * (amountVal / 100);
        } else {
          sum += price * 0.5;
        }
      } else if (pType === 'full-payment') {
        sum += price;
      }
    });
    return Math.round(sum * 100) / 100;
  }, []);

  const specificServiceDepositSum = useMemo(
    () => computeSpecificServiceDeposit(watchedItems || [], servicesMap),
    [watchedItems, servicesMap, computeSpecificServiceDeposit]
  );

  const isAnticipoRequiredDueToOpeningHour = !isClientExempt && isOpeningHourRuleActive && isOpeningHourSelected;
  const isAnticipoRequiredDueToAmount = !isClientExempt && isMontoMinimoActive && montoMinimoThreshold > 0 && currentTotal >= montoMinimoThreshold;
  const isAnticipoRequiredDueToService = !isClientExempt && specificServiceDepositSum > 0;
  const isAnticipoRequired = !isClientExempt && (isAnticipoRequiredDueToHistory || isAnticipoRequiredDueToOpeningHour || isAnticipoRequiredDueToAmount || isAnticipoRequiredDueToService);

  const depositAmountCalculated = useMemo(() => {
    const hasPercentageRule = isAnticipoRequiredDueToHistory || isAnticipoRequiredDueToOpeningHour || isAnticipoRequiredDueToAmount;
    const pct = isAnticipoRequiredDueToHistory
      ? penalizacionPorcentaje
      : isAnticipoRequiredDueToOpeningHour
      ? openingHourPorcentaje
      : anticipoPorcentajeDefecto;
    if (hasPercentageRule || specificServiceDepositSum > 0) {
      const ruleDeposit = hasPercentageRule ? Math.round(currentTotal * (pct / 100)) : 0;
      return Math.min(currentTotal, Math.max(ruleDeposit, Math.round(specificServiceDepositSum)));
    }
    return Math.round(currentTotal * (pct / 100));
  }, [currentTotal, isAnticipoRequiredDueToHistory, isAnticipoRequiredDueToOpeningHour, isAnticipoRequiredDueToAmount, specificServiceDepositSum, penalizacionPorcentaje, openingHourPorcentaje, anticipoPorcentajeDefecto]);

  const isAnyAnticipoActive = isAnticipoRequired || manualDepositEnabled || (isEditMode && depositPaid && existingPaidDepositAmount > 0);

  const effectiveDepositAmount = useMemo(() => {
    if (manualDepositAmount !== '') {
      const parsed = Number(manualDepositAmount);
      return isNaN(parsed) ? 0 : Math.max(0, parsed);
    }
    return depositAmountCalculated;
  }, [manualDepositAmount, depositAmountCalculated]);

  // Popular / Most sold services calculation (cached in memory across modal mounts)
  const [popularCounts, setPopularCounts] = useState<Record<string, number>>(cachedPopularCounts || {});

  useEffect(() => {
    if (!db || (!isOpen && !isDialogChild)) return;
    if (cachedPopularCounts) {
      setPopularCounts(cachedPopularCounts);
      return;
    }
    let isSubscribed = true;

    const fetchPopularServices = async () => {
      try {
        const qReservas = query(collection(db, 'reservas'), limit(300));
        const qVentas = query(collection(db, 'ventas'), limit(300));

        const [snapReservas, snapVentas] = await Promise.allSettled([
          getDocs(qReservas),
          getDocs(qVentas),
        ]);

        const counts: Record<string, number> = {};

        if (snapReservas.status === 'fulfilled') {
          snapReservas.value.forEach(docSnap => {
            const data = docSnap.data();
            if (Array.isArray(data.items)) {
              data.items.forEach((item: any) => {
                if (item.id) {
                  counts[item.id] = (counts[item.id] || 0) + (Number(item.cantidad) || 1);
                }
                if (item.servicio || item.nombre) {
                  const norm = (item.servicio || item.nombre).toLowerCase().trim();
                  counts[norm] = (counts[norm] || 0) + (Number(item.cantidad) || 1);
                }
              });
            } else if (typeof data.servicio === 'string') {
              const names = data.servicio.split(',').map((s: string) => s.toLowerCase().trim());
              names.forEach((name: string) => {
                if (name) counts[name] = (counts[name] || 0) + 1;
              });
            }
          });
        }

        if (snapVentas.status === 'fulfilled') {
          snapVentas.value.forEach(docSnap => {
            const data = docSnap.data();
            if (Array.isArray(data.items)) {
              data.items.forEach((item: any) => {
                if (item.id) {
                  counts[item.id] = (counts[item.id] || 0) + (Number(item.cantidad) || 1);
                }
                if (item.servicio || item.nombre) {
                  const norm = (item.servicio || item.nombre).toLowerCase().trim();
                  counts[norm] = (counts[norm] || 0) + (Number(item.cantidad) || 1);
                }
              });
            }
          });
        }

        cachedPopularCounts = counts;
        if (isSubscribed) {
          setPopularCounts(counts);
        }
      } catch (err) {
        console.warn('Error fetching popular services counts:', err);
      }
    };

    fetchPopularServices();

    return () => {
      isSubscribed = false;
    };
  }, [db, isOpen, isDialogChild]);

  const popularServices = useMemo(() => {
    if (!services || services.length === 0) return [];

    // Calculate score for each service
    const scoredServices = services.map(service => {
      const idCount = popularCounts[service.id] || 0;
      const nameCount = popularCounts[service.name.toLowerCase().trim()] || 0;
      let count = idCount + nameCount;

      if ((service as any).is_popular || (service as any).popular || (service as any).destacado) {
        count += 500;
      }

      return {
        service,
        count
      };
    });

    // Sort descending by sales count
    scoredServices.sort((a, b) => {
      if (b.count !== a.count) return b.count - a.count;
      return (a.service.order ?? 999) - (b.service.order ?? 999);
    });

    const topWithSales = scoredServices.filter(s => s.count > 0).slice(0, 5);
    if (topWithSales.length >= 2) {
      return topWithSales.map(s => s.service);
    }

    // Fallback heuristic for barber shop if no sales recorded yet
    const fallbackKeywords = ['corte', 'barba', 'fade', 'ritual', 'perfilado', 'afeitado', 'express', 'arreglo'];
    const fallbackSorted = [...services].sort((a, b) => {
      const aName = a.name.toLowerCase();
      const bName = b.name.toLowerCase();
      const aMatch = fallbackKeywords.some(kw => aName.includes(kw));
      const bMatch = fallbackKeywords.some(kw => bName.includes(kw));
      if (aMatch && !bMatch) return -1;
      if (!aMatch && bMatch) return 1;
      return (a.order ?? 999) - (b.order ?? 999);
    });

    return fallbackSorted.slice(0, 5);
  }, [services, popularCounts]);

  const groupedServices = useMemo(() => {
    if (!services || !serviceCategories) return [];

    // 1. Create a map of category ID -> Services
    const groups: Record<string, ServiceType[]> = {};
    const uncategorized: ServiceType[] = [];

    services.forEach(service => {
      if (service.category) {
        if (!groups[service.category]) {
          groups[service.category] = [];
        }
        groups[service.category].push(service);
      } else {
        uncategorized.push(service);
      }
    });

    // 2. Sort categories by order
    const sortedCategories = [...serviceCategories].sort((a, b) => (a.order ?? 999) - (b.order ?? 999));

    // 3. Build the result array with MÁS VENDIDOS at top
    const result: Array<{ name: string; isPopular?: boolean; items: ServiceType[] }> = [];

    if (popularServices.length > 0) {
      result.push({
        name: 'MÁS VENDIDOS',
        isPopular: true,
        items: popularServices,
      });
    }

    // 4. Add standard categories
    sortedCategories.forEach(cat => {
      const items = (groups[cat.id] || []).sort((a, b) => (a.order ?? 999) - (b.order ?? 999));
      if (items.length > 0) {
        result.push({
          name: cat.name,
          items,
        });
      }
    });

    // 5. Add uncategorized if any
    if (uncategorized.length > 0) {
      result.push({
        name: 'Otros',
        items: uncategorized.sort((a, b) => (a.order ?? 999) - (b.order ?? 999))
      });
    }

    return result;
  }, [services, serviceCategories, popularServices]);

  const timeOptions = useMemo(() => {
    const targetDate = safeParseDate(watchedDate) || new Date();
    const selectedProfIds = Array.from(
      new Set((watchedItems || []).map((i: any) => i?.barbero_id).filter(Boolean))
    ) as string[];

    return computeTimeSelectorOptions({
      date: targetDate,
      localId: currentLocal?.id,
      localSchedule: currentLocal?.schedule as any,
      specialJourneys: specialJourneys || [],
      timeBlocks: allTimeBlocks || [],
      selectedProfIds,
    });
  }, [watchedDate, currentLocal, specialJourneys, allTimeBlocks, watchedItems]);

  const validateItemsAvailability = useCallback((values: ReservationFormData) => {
    const { items, fecha, hora_inicio_hora, hora_inicio_minuto, hora_fin_hora, hora_fin_minuto } = values;
    const errors: Record<number, string> = {};

    if (!items || !fecha || !hora_inicio_hora || !hora_inicio_minuto || !hora_fin_hora || !hora_fin_minuto) {
      setAvailabilityErrors({});
      return true; // No validation needed yet
    }

    const hora_inicio = `${hora_inicio_hora}:${hora_inicio_minuto}`;
    const hora_fin = `${hora_fin_hora}:${hora_fin_minuto}`;
    const formattedDate = format(fecha, 'yyyy-MM-dd');

    const nowMs = Date.now();

      if (agendaSettings && !agendaSettings.simultaneousReservations && values.cliente_id) {
      const clientConflict = allReservations.some(r => {
        if (r.estado === 'Cancelado' || r.estado === 'No asiste' || r.cliente_id !== values.cliente_id || r.fecha !== formattedDate || (isEditMode && r.id === initialData?.id)) return false;
        if (isExpiredPendingDepositReservation(r, nowMs, 30)) return false;
        return hora_inicio < r.hora_fin && hora_fin > r.hora_inicio;
      });
      if (clientConflict) {
        Object.keys(items).forEach((_, index) => {
          errors[index] = "El cliente ya tiene una cita en este horario.";
        });
        setAvailabilityErrors(errors);
        return false;
      }
    }

    const globalStartMins = parseInt(hora_inicio_hora, 10) * 60 + parseInt(hora_inicio_minuto, 10);
    const profCurrentStartMins = new Map<string, number>();

    let allItemsValid = true;    items.forEach((item, index) => {
      if (!item.barbero_id) return;

      const professional = filteredProfessionals.find(p => p.id === item.barbero_id);
      if (!professional) return;

      // Calculate this item's specific start and end times
      const service = servicesMap.get(item.servicio);
      const customDur = service?.durationPorProfesional?.[item.barbero_id || ''];
      const dur = item.duracion !== undefined ? item.duracion : (customDur !== undefined ? customDur : (service?.duration || 0));
      const profId = item.barbero_id || 'unassigned';

      let item_hora_inicio = '';
      let item_hora_fin = '';

      try {
        let startMins;
        if (items.length > 1 && item.hora_inicio_hora && item.hora_inicio_minuto) {
          item_hora_inicio = `${item.hora_inicio_hora}:${item.hora_inicio_minuto}`;
          const [sh, sm] = item_hora_inicio.split(':').map(Number);
          startMins = sh * 60 + sm;
        } else {
          startMins = profCurrentStartMins.get(profId) ?? globalStartMins;
          const sh = Math.floor(startMins / 60);
          const sm = startMins % 60;
          item_hora_inicio = `${String(sh).padStart(2, '0')}:${String(sm).padStart(2, '0')}`;
        }

        const endMins = startMins + dur;
        profCurrentStartMins.set(profId, endMins);

        const endH = Math.floor(endMins / 60);
        const endM = endMins % 60;
        item_hora_fin = `${String(endH).padStart(2, '0')}:${String(endM).padStart(2, '0')}`;
      } catch (e) {
        console.error("Error calculating item end time in validation", e);
        item_hora_inicio = item_hora_inicio || hora_inicio;
        item_hora_fin = item_hora_fin || item_hora_inicio;
      }

      const dayOfWeek = getNormalizedDayOfWeek(fecha);
      const daySchedule = getEffectiveBarberDaySchedule({
        barber: professional,
        date: fecha,
        localSchedule: currentLocal?.schedule as any,
        specialJourneys,
      });
      const localDay = getLocalDaySchedule(currentLocal?.schedule as any, dayOfWeek);
      const isLocalOpen = localDay.enabled;
      const localStart = localDay.start;
      const localEnd = localDay.end;

      // Get all available blocks for this professional on this date
      const availableBlocks = allTimeBlocks.filter(b => 
        b.barbero_id === item.barbero_id &&
        b.fecha === formattedDate &&
        (b as any).type === 'available'
      );
      const profSpecialJourneys = specialJourneys.filter((sj: any) => 
        (sj.profesionalId === item.barbero_id || sj.barbero_id === item.barbero_id) && 
        sj.fecha === formattedDate
      );

      // Helper function to check if a specific time range is fully covered by an available block or special journey
      const isRangeCovered = (start: string, end: string) =>
        isTimeRangeCoveredBySpecialSchedule(start, end, availableBlocks, profSpecialJourneys);

      // Check for 'block' blocks (overrides schedule)
      const hasBlock = allTimeBlocks.some(b =>
        b.barbero_id === item.barbero_id &&
        b.fecha === formattedDate &&
        (b as any).type !== 'available' &&
        item_hora_inicio < b.hora_fin && item_hora_fin > b.hora_inicio
      );

      if (hasBlock) {
        errors[index] = `El profesional tiene el horario bloqueado.`;
        allItemsValid = false;
        return;
      }

      // 1. Respetar siempre el horario operativo de la sucursal (salvo que exista horario especial habilitado)
      if (!isLocalOpen) {
        if (!isRangeCovered(item_hora_inicio, item_hora_fin)) {
          errors[index] = `La sucursal está cerrada en este día (requiere habilitar horario especial).`;
          allItemsValid = false;
          return;
        }
      } else {
        if (item_hora_inicio < localStart && !isRangeCovered(item_hora_inicio, item_hora_fin < localStart ? item_hora_fin : localStart)) {
          errors[index] = `Fuera del horario operativo de la sucursal (${localStart} a ${localEnd}). Habilita un horario especial para agendar antes.`;
          allItemsValid = false;
          return;
        }
        if ((item_hora_fin > localEnd || item_hora_inicio >= localEnd) && !isRangeCovered(item_hora_inicio > localEnd ? item_hora_inicio : localEnd, item_hora_fin)) {
          errors[index] = `Fuera del horario operativo de la sucursal (${localStart} a ${localEnd}). Habilita un horario especial para agendar después del cierre.`;
          allItemsValid = false;
          return;
        }
      }

      // 2. Validar horario laboral del profesional (acotado al horario de la sucursal, salvo horario especial)
      if (!agendaSettings?.resourceOverload) {
        if (!daySchedule || !daySchedule.enabled) {
          // If schedule is disabled, the entire reservation must be covered by a special schedule
          if (!isRangeCovered(item_hora_inicio, item_hora_fin)) {
            errors[index] = `El profesional no está disponible en este horario.`;
            allItemsValid = false;
            return;
          }
        } else {
          const effectiveStart = daySchedule.start > localStart ? daySchedule.start : localStart;
          const effectiveEnd = daySchedule.end < localEnd ? daySchedule.end : localEnd;

          // Check if any part before schedule start is uncovered
          if (item_hora_inicio < effectiveStart && !isRangeCovered(item_hora_inicio, item_hora_fin < effectiveStart ? item_hora_fin : effectiveStart)) {
            errors[index] = `El profesional no está disponible en este horario.`;
            allItemsValid = false;
            return;
          }
          // Check if any part after schedule end is uncovered
          if ((item_hora_fin > effectiveEnd || item_hora_inicio >= effectiveEnd) && !isRangeCovered(item_hora_inicio > effectiveEnd ? item_hora_inicio : effectiveEnd, item_hora_fin)) {
            errors[index] = `El profesional no está disponible en este horario.`;
            allItemsValid = false;
            return;
          }
        }
      }

      if (!agendaSettings?.overlappingReservations) {
        const reservationConflict = allReservations.some(r => {
          if (r.estado === 'Cancelado' || r.estado === 'No asiste' || !r.items || r.fecha !== formattedDate || (isEditMode && r.id === initialData?.id)) return false;
          if (isExpiredPendingDepositReservation(r, nowMs, 30)) {
            return false;
          }
          const profItems = r.items.filter(i => i.barbero_id === item.barbero_id);
          if (profItems.length === 0) return false;

          // Calculate this professional's actual time range within the existing reservation
          const profIds = new Set(r.items.map(i => i.barbero_id).filter(Boolean));
          let profHoraFin = r.hora_fin; // Default to global end

          if (profIds.size > 1) {
            // Multi-professional reservation: calculate per-professional end time
            const totalProfDurationMins = profItems.reduce((acc, i: any) => acc + (i.duracion || 0), 0);
            if (totalProfDurationMins > 0) {
              const [startH, startM] = r.hora_inicio.split(':').map(Number);
              const endMinutes = startH * 60 + startM + totalProfDurationMins;
              const endH = Math.floor(endMinutes / 60);
              const endM = endMinutes % 60;
              profHoraFin = `${String(endH).padStart(2, '0')}:${String(endM).padStart(2, '0')}`;
            }
          }

          return item_hora_inicio < profHoraFin && item_hora_fin > r.hora_inicio;
        });

        if (reservationConflict) {
          errors[index] = `El profesional ya tiene una cita en este horario.`;
          allItemsValid = false;
          return;
        }
      }

      if (!agendaSettings?.resourceOverload) {
        // Check for breaks on enabled regular schedule (unless covered by an available block or special journey)
        if (daySchedule?.enabled && daySchedule?.breaks && Array.isArray(daySchedule.breaks)) {
          const breakConflict = daySchedule.breaks.some((brk: any) => {
            if (item_hora_inicio >= brk.end || item_hora_fin <= brk.start) return false; // No overlap

            // Calculate exact overlap with this break
            const overlapStart = item_hora_inicio > brk.start ? item_hora_inicio : brk.start;
            const overlapEnd = item_hora_fin < brk.end ? item_hora_fin : brk.end;

            // Is this overlap covered by a special schedule (available block or special journey)?
            return !isRangeCovered(overlapStart, overlapEnd);
          });

          if (breakConflict) {
            errors[index] = `El profesional está en su horario de descanso.`;
            allItemsValid = false;
            return;
          }
        }
      }
    });
    setAvailabilityErrors(errors);
    return allItemsValid;
  }, [filteredProfessionals, allReservations, allTimeBlocks, specialJourneys, isEditMode, initialData, agendaSettings, currentLocal, servicesMap, db]);

  useEffect(() => {
    if (!isOpen) {
      lastInitializedIdRef.current = null;
      isCustomPriceRef.current = false;
      setIsCalendarOpen(false);
      setDepositPaid(false);
      setManualDepositAmount('');
      setManualDepositEnabled(false);
      setIsDepositRuleExpanded(false);
      setShowDepositWarningModal(false);
      setPendingSaveData(null);
      return;
    }

    if (initialData && form) {
      const reservationKey = initialData.id || 'initial-reservation';
      if (lastInitializedIdRef.current === reservationKey && form.formState.isDirty) {
        return;
      }
      lastInitializedIdRef.current = reservationKey;
      const fecha = safeParseDate(initialData.fecha) || new Date();

      const [startHour = '', startMinute = ''] = initialData.hora_inicio?.split(':') || [];
      const [endHour = '', endMinute = ''] = initialData.hora_fin?.split(':') || [];

      const defaultOnlineLock = Boolean(
        isEditMode && (
          initialData.canal_reserva?.startsWith('web_publica') ||
          initialData.origen?.startsWith('web_publica') ||
          initialData.canal_reserva === 'chatbot' ||
          initialData.origen === 'chatbot'
        )
      );
      let itemsToSet: { servicio: string; barbero_id: string; duracion: number; hora_inicio_hora?: string; hora_inicio_minuto?: string; professional_lock?: boolean }[] = [];
      if (isEditMode && initialData.items && Array.isArray(initialData.items)) {
        const hasMultipleItems = initialData.items.length > 1;
        itemsToSet = initialData.items.map((i: SaleItemType) => {
          let itemH = '';
          let itemM = '';
          if (hasMultipleItems && (i as any).hora_inicio && (i as any).hora_inicio !== initialData.hora_inicio) {
            const [h = '', m = ''] = (i as any).hora_inicio.split(':') || [];
            itemH = h;
            itemM = m;
          }
          const itemLock = (i as any).professional_lock !== undefined
            ? (i as any).professional_lock
            : (initialData.professional_lock !== undefined ? initialData.professional_lock : defaultOnlineLock);
          // Try to match with a service
          const service = services?.find(s => s.id === i.id || s.name === i.servicio || s.name === i.nombre);
          if (service) {
            const customDur = service.durationPorProfesional?.[i.barbero_id || ''];
            return {
              servicio: service.id,
              barbero_id: i.barbero_id || '',
              duracion: (i as any).duracion !== undefined ? (i as any).duracion : (customDur !== undefined ? customDur : (service.duration || 0)),
              hora_inicio_hora: itemH,
              hora_inicio_minuto: itemM,
              professional_lock: itemLock
            };
          }

          // Try to match with a product
          const product = products?.find(p => p.id === i.id || p.nombre === i.nombre || p.nombre === i.servicio);
          if (product) {
            return {
              servicio: product.id,
              barbero_id: i.barbero_id || '',
              duracion: (i as any).duracion || 0,
              hora_inicio_hora: itemH,
              hora_inicio_minuto: itemM,
              professional_lock: itemLock
            };
          }

          // Fallback: Use existing ID if available, otherwise try empty
          return {
            servicio: i.id || '',
            barbero_id: i.barbero_id || '',
            duracion: (i as any).duracion || 0,
            hora_inicio_hora: itemH,
            hora_inicio_minuto: itemM,
            professional_lock: itemLock
          };
        });
      } else {
        const preSrvId = (initialData as any).preselectedServiceId || '';
        const srv = services?.find(s => s.id === preSrvId);
        const profId = (initialData as any).barbero_id || '';
        const customDur = srv?.durationPorProfesional?.[profId];
        const dur = srv ? (customDur !== undefined ? customDur : (srv.duration || 0)) : 0;

        itemsToSet = [{
          servicio: preSrvId,
          barbero_id: profId,
          duracion: dur,
          hora_inicio_hora: '',
          hora_inicio_minuto: '',
          professional_lock: false
        }];
      }

      const initialCatalogSum = itemsToSet.reduce((sum, it: any) => {
        const srv = services?.find((s) => s.id === it.servicio);
        if (srv) return sum + Number(srv.price || 0);
        const prd = products?.find((p) => p.id === it.servicio);
        if (prd) return sum + Number(prd.public_price || 0);
        return sum;
      }, 0);
      const initialSavedItemsSum = Array.isArray(initialData.items)
        ? initialData.items.reduce((sum, i: any) => sum + Number(i.precio || 0), 0)
        : 0;
      const initialResolvedPrice =
        Number(initialData.precio) > 0
          ? Number(initialData.precio)
          : Number((initialData as any).total) > 0
            ? Number((initialData as any).total)
            : initialSavedItemsSum > 0
              ? initialSavedItemsSum
              : initialCatalogSum;
      isCustomPriceRef.current = Boolean(
        isEditMode &&
        initialCatalogSum > 0 &&
        Math.abs(initialResolvedPrice - initialCatalogSum) > 0.01
      );

      form.reset({
        ...initialData,
        cliente_id: initialData.cliente_id,
        items: itemsToSet,
        fecha,
        hora_inicio_hora: startHour,
        hora_inicio_minuto: startMinute,
        hora_fin_hora: endHour,
        hora_fin_minuto: endMinute,
        estado: initialData.estado || 'Reservado',
        precio: initialResolvedPrice,
        notas: initialData.notas || '',
        nota_interna: initialData.nota_interna || '',
        notifications: {
          email_notification: initialData.notifications?.email_notification ?? true,
          whatsapp_notification: initialData.notifications?.whatsapp_notification ?? (initialData.notifications ? false : true),
          whatsapp_reminder: initialData.notifications?.whatsapp_reminder ?? (initialData.notifications ? false : true)
        },
        local_id: initialData.local_id || selectedLocalId || ''
      });
      setIsProfessionalLocked(
        initialData.professional_lock !== undefined
          ? initialData.professional_lock
          : (isEditMode && (initialData.canal_reserva?.startsWith('web_publica') || initialData.origen?.startsWith('web_publica') || false))
      );
      const isPendingPaymentState = !initialData.pago_estado ||
        initialData.pago_estado === 'pendiente' ||
        initialData.pago_estado === 'Pendiente' ||
        initialData.pago_estado === 'pendiente_anticipo' ||
        initialData.pago_estado === 'pending_payment' ||
        initialData.pago_estado === 'no_pagado';
      const existingPaidAmt = (isEditMode && !isPendingPaymentState) ? Number(
        (initialData as any).anticipo_pagado ||
        (initialData as any).anticipoPagado ||
        (initialData as any).monto_pagado_real ||
        (initialData as any).monto_pagado ||
        (initialData as any).monto_anticipo ||
        0
      ) : 0;
      const isAlreadyPaidOrDeposit = Boolean(
        isEditMode && !isPendingPaymentState && (
          initialData.pago_estado === 'Pagado' ||
          initialData.pago_estado === 'deposit_paid' ||
          initialData.pago_estado === 'anticipo_pagado' ||
          existingPaidAmt > 0
        )
      );
      setDepositPaid(isAlreadyPaidOrDeposit);
      setExistingPaidDepositAmount(isAlreadyPaidOrDeposit ? existingPaidAmt : 0);
      setDepositMethod(isEditMode ? ((initialData as any).metodo_pago_anticipo || (initialData as any).metodo_pago || 'efectivo') : 'efectivo');

      if (isEditMode && (initialData as any).manual_deposit === true && !isAlreadyPaidOrDeposit) {
        const initManualAmt = Number((initialData as any)?.anticipo_esperado || (initialData as any)?.monto_anticipo || 0);
        setManualDepositAmount(initManualAmt > 0 ? String(initManualAmt) : '');
        setManualDepositEnabled(true);
      } else {
        setManualDepositAmount('');
        setManualDepositEnabled(false);
      }

      // Verificar en Firestore si el pago/anticipo realmente sigue activo en `ventas` y no fue eliminado
      if (isEditMode && initialData.id && db && (isAlreadyPaidOrDeposit || Number((initialData as any).monto_pagado_real || (initialData as any).anticipo_pagado || 0) > 0)) {
        const resId = String(initialData.id);
        const verifyActiveSale = async () => {
          try {
            const activeSalesSnap = await getDocs(
              query(collection(db, 'ventas'), where('reservationId', '==', resId))
            );
            const hasValidSale = activeSalesSnap.docs.some(d => {
              const sData = d.data();
              return sData.estado_venta !== 'cancelada' && sData.status !== 'cancelled';
            });
            if (!hasValidSale) {
              setDepositPaid(false);
              setExistingPaidDepositAmount(0);
              setManualDepositAmount('');
              setManualDepositEnabled(false);
              // Limpiar campos residuales en la reserva para que no revivan pagos eliminados
              await updateDoc(doc(db, 'reservas', resId), {
                pago_estado: 'pendiente',
                pagado: false,
                monto_pagado: 0,
                monto_pagado_real: 0,
                monto_anticipo: 0,
                anticipo_pagado: 0,
                anticipoPagado: 0,
                deposit_payment_id: null,
                deposit_paid_at: null,
                fecha_pago: null,
              }).catch(() => {});
            }
          } catch (_) {}
        };
        verifyActiveSale();
      }
      setIsDepositRuleExpanded(false);
      setIsSendLinkModalOpen(false);
      setCreatedReservationForLink(null);
      setShowDepositWarningModal(false);
      setPendingSaveData(null);
    } else if (isOpen) {
      if (lastInitializedIdRef.current === 'new-reservation' && form.formState.isDirty) {
        return;
      }
      lastInitializedIdRef.current = 'new-reservation';
      form.reset({
        fecha: new Date(),
        notas: '',
        nota_interna: '',
        estado: 'Reservado',
        precio: 0,
        items: [{ servicio: '', barbero_id: '', duracion: 0, professional_lock: false }],
        notifications: {
          whatsapp_notification: true,
          whatsapp_reminder: true
        },
        local_id: selectedLocalId || '',
      });
      setDepositPaid(false);
      setExistingPaidDepositAmount(0);
      setDepositMethod('efectivo');
      setManualDepositAmount('');
      setManualDepositEnabled(false);
      setIsDepositRuleExpanded(false);
      setIsSendLinkModalOpen(false);
      setCreatedReservationForLink(null);
      setIsCalendarOpen(false);
      setShowDepositWarningModal(false);
      setPendingSaveData(null);
    } else {
      setIsCalendarOpen(false);
      setDepositPaid(false);
      setExistingPaidDepositAmount(0);
      setManualDepositAmount('');
      setManualDepositEnabled(false);
      setIsDepositRuleExpanded(false);
      setShowDepositWarningModal(false);
      setPendingSaveData(null);
    }
  }, [initialData, form, isOpen, services, isEditMode, selectedLocalId]);

  useEffect(() => {
    const subscription = form.watch((value, { name, type }) => {
      if (name === 'precio') {
        isCustomPriceRef.current = true;
        return;
      }
      if (name && ['hora_fin_hora', 'hora_fin_minuto'].includes(name)) {
        const { items, hora_inicio_hora, hora_inicio_minuto, hora_fin_hora, hora_fin_minuto } = value;
        if (items && items.length > 0 && hora_inicio_hora && hora_inicio_minuto && hora_fin_hora && hora_fin_minuto) {
          const startMins = parseInt(hora_inicio_hora, 10) * 60 + parseInt(hora_inicio_minuto, 10);
          const endMins = parseInt(hora_fin_hora, 10) * 60 + parseInt(hora_fin_minuto, 10);
          const totalDuration = endMins - startMins;

          if (totalDuration > 0) {
            if (items.length === 1) {
              const currentDur = items[0]?.duracion;
              if (currentDur !== totalDuration) {
                form.setValue('items.0.duracion', totalDuration, { shouldValidate: true });
              }
            } else {
              const lastIdx = items.length - 1;
              const lastItem = items[lastIdx];
              if (lastItem) {
                let lastItemStartMins = startMins;
                if (lastItem.hora_inicio_hora && lastItem.hora_inicio_minuto) {
                  lastItemStartMins = parseInt(lastItem.hora_inicio_hora, 10) * 60 + parseInt(lastItem.hora_inicio_minuto, 10);
                } else {
                  const profCurrentStartMins = new Map<string, number>();
                  for (let i = 0; i < lastIdx; i++) {
                    const currentItem = items[i];
                    if (!currentItem) continue;
                    const service = servicesMap.get(currentItem.servicio || '');
                    const profId = currentItem.barbero_id || 'unassigned';
                    const customDur = service?.durationPorProfesional?.[profId];
                    const dur = currentItem.duracion !== undefined ? currentItem.duracion : (customDur !== undefined ? customDur : (service?.duration || 0));

                    let itemStartMins;
                    if (currentItem.hora_inicio_hora && currentItem.hora_inicio_minuto) {
                      itemStartMins = parseInt(currentItem.hora_inicio_hora, 10) * 60 + parseInt(currentItem.hora_inicio_minuto, 10);
                    } else {
                      itemStartMins = profCurrentStartMins.get(profId) ?? startMins;
                    }
                    const itemEndMins = itemStartMins + dur;
                    profCurrentStartMins.set(profId, itemEndMins);
                  }
                  const lastItemProfId = lastItem.barbero_id || 'unassigned';
                  lastItemStartMins = profCurrentStartMins.get(lastItemProfId) ?? startMins;
                }
                const newLastItemDur = Math.max(0, endMins - lastItemStartMins);
                if (lastItem.duracion !== newLastItemDur) {
                  form.setValue(`items.${lastIdx}.duracion`, newLastItemDur, { shouldValidate: true });
                }
              }
            }
          }
        }
      } else if (
        name &&
        (name.startsWith('items') || ['fecha', 'hora_inicio_hora', 'hora_inicio_minuto'].includes(name))
      ) {
        const { items, fecha, hora_inicio_hora, hora_inicio_minuto } = value;

        if (!items || !servicesMap.size) return;

        const { totalPrice, maxDuration } = (items as { servicio: string; barbero_id: string; duracion?: number }[]).reduce(
          (acc, currentItem) => {
            if (!currentItem) return acc;
            const service = servicesMap.get(currentItem.servicio);
            if (service) {
              acc.totalPrice += service.price || 0;
              const profId = currentItem.barbero_id || 'unassigned';
              const customDur = service.durationPorProfesional?.[profId];
              acc.durations[profId] = (acc.durations[profId] || 0) + (currentItem.duracion !== undefined ? currentItem.duracion : (customDur !== undefined ? customDur : (service.duration || 0)));
              acc.maxDuration = Math.max(acc.maxDuration, acc.durations[profId]);
            }
            return acc;
          },
          { totalPrice: 0, maxDuration: 0, durations: {} as Record<string, number> }
        );

        // Auto-update price only when services change (or initial auto-fill on new reservation without manual override)
        const isServiceChange = Boolean(name && name.startsWith('items') && (name.endsWith('.servicio') || name === 'items'));
        const currentPriceVal = Number(form.getValues('precio')) || 0;
        if (isServiceChange) {
          isCustomPriceRef.current = false;
          if (currentPriceVal !== totalPrice) {
            form.setValue('precio', totalPrice, { shouldValidate: true });
          }
        } else if (!isEditMode && !isCustomPriceRef.current && currentPriceVal <= 0 && totalPrice > 0) {
          form.setValue('precio', totalPrice, { shouldValidate: true });
        }

        if (fecha && hora_inicio_hora && hora_inicio_minuto) {
          try {
            const globalStartMins = parseInt(hora_inicio_hora, 10) * 60 + parseInt(hora_inicio_minuto, 10);
            let latestEndMins = globalStartMins;
            const profCurrentStartMins = new Map<string, number>();

            items.forEach((currentItem: any) => {
              if (!currentItem) return;
              const service = servicesMap.get(currentItem.servicio);
              const profId = currentItem.barbero_id || 'unassigned';
              const customDur = service?.durationPorProfesional?.[profId];
              const dur = currentItem.duracion !== undefined ? currentItem.duracion : (customDur !== undefined ? customDur : (service?.duration || 0));

              let itemStartMins;
              if (items.length > 1 && currentItem.hora_inicio_hora && currentItem.hora_inicio_minuto) {
                itemStartMins = parseInt(currentItem.hora_inicio_hora, 10) * 60 + parseInt(currentItem.hora_inicio_minuto, 10);
              } else {
                itemStartMins = profCurrentStartMins.get(profId) ?? globalStartMins;
              }
              const itemEndMins = itemStartMins + dur;
              profCurrentStartMins.set(profId, itemEndMins);

              if (itemEndMins > latestEndMins) {
                latestEndMins = itemEndMins;
              }
            });

            const globalEndTime = set(fecha, {
              hours: Math.floor(latestEndMins / 60),
              minutes: latestEndMins % 60,
            });

            const newHH = format(globalEndTime, 'HH');
            const newMM = format(globalEndTime, 'mm');

            if (form.getValues('hora_fin_hora') !== newHH) {
              form.setValue('hora_fin_hora', newHH, { shouldValidate: true });
            }
            if (form.getValues('hora_fin_minuto') !== newMM) {
              form.setValue('hora_fin_minuto', newMM, { shouldValidate: true });
            }
          } catch (e) {
            console.error("Error calculating end time", e);
          }
        }
      }
    });
    return () => subscription.unsubscribe();
  }, [form, servicesMap, isEditMode]);

  useEffect(() => {
    const subscription = form.watch((value) => {
      validateItemsAvailability(value as ReservationFormData);
    });
    return () => subscription.unsubscribe();
  }, [form, validateItemsAvailability]);


  async function executeSave(data: any) {
    if (isConcluded) {
      toast({
        variant: 'destructive',
        title: 'Cita concluida',
        description: 'Esta cita ya fue completada o corresponde a un día pasado y no puede ser modificada.',
      });
      return;
    }
    setIsSubmitting(true);
    let success = false;
    let createdReservationObj: any = null;

    try {
      if (!db) throw new Error("Database not available.");

      let earliestStart = Infinity;
      let latestEnd = -Infinity;
      const formattedDate = format(data.fecha, 'yyyy-MM-dd');
      const globalStartMins = parseInt(data.hora_inicio_hora, 10) * 60 + parseInt(data.hora_inicio_minuto, 10);
      const profCurrentStartMins = new Map<string, number>();

      const hasExplicitPrice =
        data.precio !== undefined &&
        data.precio !== '' &&
        !Number.isNaN(Number(data.precio)) &&
        Number(data.precio) >= 0;
      const explicitPriceNum = hasExplicitPrice ? Math.round(Number(data.precio) * 100) / 100 : null;

      const itemsToSave = data.items.map((item: any, idx: number) => {
        // Try to find as service
        const service = services.find(s => s.id === item.servicio);
        let id = '';
        let name = '';
        let precio = 0;
        let duracion = item.duracion || 0;
        let tipo = 'servicio';

        if (service) {
          id = service.id;
          name = service.name;
          precio = data.items.length === 1 && explicitPriceNum !== null
            ? explicitPriceNum
            : (service.price || 0);
          const customDur = service.durationPorProfesional?.[item.barbero_id || ''];
          duracion = item.duracion !== undefined ? item.duracion : (customDur !== undefined ? customDur : (service.duration || 0));
        } else {
          // Try to find as product
          const product = products?.find(p => p.id === item.servicio);
          if (product) {
            id = product.id;
            name = product.nombre;
            precio = data.items.length === 1 && explicitPriceNum !== null
              ? explicitPriceNum
              : (product.public_price || 0);
            duracion = item.duracion !== undefined ? item.duracion : 0;
            tipo = 'producto';
          } else {
            name = item.servicio || '';
            precio = data.items.length === 1 && explicitPriceNum !== null ? explicitPriceNum : 0;
          }
        }

        let item_hora_inicio = undefined;
        let item_hora_fin = undefined;
        const profId = item.barbero_id || 'unassigned';
        const hasAnyCustomStartTime = data.items.length > 1 && data.items.some((i: any) => Boolean(i.hora_inicio_hora && i.hora_inicio_minuto));
        let startMins;

        if (data.items.length > 1 && item.hora_inicio_hora && item.hora_inicio_minuto) {
          item_hora_inicio = `${item.hora_inicio_hora}:${item.hora_inicio_minuto}`;
          try {
            const startParsed = parse(item_hora_inicio, 'HH:mm', new Date());
            const endParsed = addMinutes(startParsed, duracion);
            item_hora_fin = format(endParsed, 'HH:mm');
          } catch (e) {
            console.error("Error parsing item start time", e);
          }
          const [sh, sm] = item_hora_inicio.split(':').map(Number);
          startMins = sh * 60 + sm;
        } else {
          startMins = profCurrentStartMins.get(profId) ?? globalStartMins;
          const sh = String(Math.floor(startMins / 60)).padStart(2, '0');
          const sm = String(startMins % 60).padStart(2, '0');
          const endTotal = startMins + duracion;
          const eh = String(Math.floor(endTotal / 60)).padStart(2, '0');
          const em = String(endTotal % 60).padStart(2, '0');
          item_hora_inicio = `${sh}:${sm}`;
          item_hora_fin = `${eh}:${em}`;
        }

        const endMins = startMins + duracion;
        profCurrentStartMins.set(profId, endMins);

        if (startMins < earliestStart) earliestStart = startMins;
        if (endMins > latestEnd) latestEnd = endMins;

        return {
          id,
          servicio: name,
          nombre: name,
          barbero_id: item.barbero_id,
          precio,
          duracion,
          tipo,
          professional_lock: item.professional_lock ?? false,
          hora_inicio: item_hora_inicio,
          hora_fin: item_hora_fin
        };
      });

      // Si es un solo servicio y el usuario ajustó manualmente la hora de fin en el encabezado
      if (data.items.length === 1 && data.hora_fin_hora && data.hora_fin_minuto) {
        const explicitEndMins = parseInt(data.hora_fin_hora, 10) * 60 + parseInt(data.hora_fin_minuto, 10);
        if (explicitEndMins > globalStartMins) {
          latestEnd = explicitEndMins;
          const totalDur = latestEnd - globalStartMins;
          itemsToSave[0].duracion = totalDur;
          const eh = String(Math.floor(latestEnd / 60)).padStart(2, '0');
          const em = String(latestEnd % 60).padStart(2, '0');
          itemsToSave[0].hora_fin = `${eh}:${em}`;
        }
      }

      const globalStartHour = String(Math.floor(earliestStart / 60)).padStart(2, '0');
      const globalStartMin = String(earliestStart % 60).padStart(2, '0');
      const globalEndHour = String(Math.floor(latestEnd / 60)).padStart(2, '0');
      const globalEndMin = String(latestEnd % 60).padStart(2, '0');

      const hora_inicio = `${globalStartHour}:${globalStartMin}`;
      const hora_fin = `${globalEndHour}:${globalEndMin}`;

      const primaryBarberoId = itemsToSave.find((i: any) => i.barbero_id)?.barbero_id || (initialData as any)?.barbero_id || '';

      const isInitialPendingState = !initialData?.pago_estado ||
        initialData?.pago_estado === 'pendiente' ||
        initialData?.pago_estado === 'Pendiente' ||
        initialData?.pago_estado === 'pendiente_anticipo' ||
        initialData?.pago_estado === 'pending_payment' ||
        initialData?.pago_estado === 'no_pagado';
      const existingDepositPaidAmount = (isEditMode && !isInitialPendingState && depositPaid)
        ? Number((initialData as any)?.anticipo_pagado || (initialData as any)?.anticipoPagado || (initialData as any)?.monto_anticipo || (initialData as any)?.monto_pagado_real || 0)
        : 0;
      const isInitialAlreadyPaid = Boolean(isEditMode && !isInitialPendingState && depositPaid && (
        initialData?.pago_estado === 'Pagado' ||
        initialData?.pago_estado === 'deposit_paid' ||
        initialData?.pago_estado === 'anticipo_pagado' ||
        existingDepositPaidAmount > 0
      ));
      const rawEffectiveDepositPaid = data._depositPaidOverride !== undefined
        ? data._depositPaidOverride
        : depositPaid;
      // Si hay múltiples ítems pero se editó manualmente el Precio total, prorratear proporcionalmente para que Caja reciba el total real
      if (itemsToSave.length > 1 && explicitPriceNum !== null) {
        const currentItemsSum = itemsToSave.reduce((acc: number, it: any) => acc + (Number(it.precio) || 0), 0);
        if (currentItemsSum > 0 && Math.abs(explicitPriceNum - currentItemsSum) > 0.01) {
          let runningAllocated = 0;
          for (let i = 0; i < itemsToSave.length; i++) {
            if (i === itemsToSave.length - 1) {
              itemsToSave[i].precio = Math.max(0, Math.round((explicitPriceNum - runningAllocated) * 100) / 100);
            } else {
              const proportional = Math.max(0, Math.round((explicitPriceNum * ((Number(itemsToSave[i].precio) || 0) / currentItemsSum)) * 100) / 100);
              itemsToSave[i].precio = proportional;
              runningAllocated += proportional;
            }
          }
        }
      }

      const itemsSumTotal = itemsToSave.reduce((acc: number, it: any) => acc + (Number(it.precio) || 0), 0);
      const totalPrecioNum = explicitPriceNum !== null ? explicitPriceNum : itemsSumTotal;

      const selectedClient = clients.find(c => c.id === data.cliente_id);
      const isSelectedClientExempt = Boolean(
        selectedClient?.exento_anticipo === true &&
        Number(selectedClient?.faltas_desde_exencion || 0) < 2
      );
      const isExemptFromDeposit = Boolean(
        data._exemptWithCode ||
        isSelectedClientExempt ||
        (isEditMode && initialData?.exento_anticipo === true)
      );

      const isSaveOpeningHour = isOpeningHourRuleActive && (
        isOpeningHourTime(hora_inicio, openingHourTarget, openingHourTargetEnd) ||
        itemsToSave.some((it: any) => it.hora_inicio && isOpeningHourTime(it.hora_inicio, openingHourTarget, openingHourTargetEnd))
      );
      const isSaveAmountRequired = isMontoMinimoActive && montoMinimoThreshold > 0 && totalPrecioNum >= montoMinimoThreshold;
      const saveSpecificDepositSum = computeSpecificServiceDeposit(itemsToSave, servicesMap);
      const isSaveServiceRequired = saveSpecificDepositSum > 0;
      const isSaveAnticipoRequired = !isExemptFromDeposit && (isAnticipoRequiredDueToHistory || isSaveOpeningHour || isSaveAmountRequired || isSaveServiceRequired);
      const isSaveAnyAnticipoActive = Boolean(isAnyAnticipoActive || isSaveAnticipoRequired || manualDepositEnabled);

      const hasSavePercentageRule = isAnticipoRequiredDueToHistory || isSaveOpeningHour || isSaveAmountRequired;
      const savePct = isAnticipoRequiredDueToHistory
        ? penalizacionPorcentaje
        : isSaveOpeningHour
        ? openingHourPorcentaje
        : anticipoPorcentajeDefecto;
      const saveRuleDeposit = hasSavePercentageRule ? Math.round(totalPrecioNum * (savePct / 100)) : 0;
      const saveCalculatedDeposit = (hasSavePercentageRule || isSaveServiceRequired)
        ? Math.min(totalPrecioNum, Math.max(saveRuleDeposit, Math.round(saveSpecificDepositSum)))
        : Math.round(totalPrecioNum * (savePct / 100));
      const saveEffectiveDeposit = manualDepositAmount !== ''
        ? Math.max(0, Number(manualDepositAmount) || 0)
        : saveCalculatedDeposit;

      const targetDepositAmount = isSaveAnyAnticipoActive
        ? Math.max(existingDepositPaidAmount, saveEffectiveDeposit)
        : Math.max(existingDepositPaidAmount, Number((data as any).monto_anticipo || (isInitialAlreadyPaid ? totalPrecioNum : 0)) || 0);
      const actualPaidDeposit = (isEditMode && isInitialAlreadyPaid)
        ? existingDepositPaidAmount
        : (rawEffectiveDepositPaid ? targetDepositAmount : 0);
      const effectiveDepositPaid = Boolean(rawEffectiveDepositPaid && (actualPaidDeposit > 0 || isInitialAlreadyPaid));

      const isFullPaymentCovered = totalPrecioNum > 0 && actualPaidDeposit >= totalPrecioNum;
      const isEligibleForInPersonWaitingRoom = canMarkWaitingRoomInPerson(
        { fecha: formattedDate, hora_inicio },
        90
      );
      const preservedStatuses = effectiveDepositPaid || isExemptFromDeposit || !isSaveAnyAnticipoActive
        ? ['Asiste', 'En espera', 'Completado', 'Venta completada', 'No asiste', 'Cancelado']
        : isEligibleForInPersonWaitingRoom
        ? ['Asiste', 'En espera', 'Completado', 'Venta completada', 'No asiste', 'Cancelado']
        : ['Completado', 'Venta completada', 'No asiste', 'Cancelado'];
      const wasResetFromWaitingRoomByReschedule =
        isEditMode &&
        (data.estado === 'En espera' || data.estado === 'Asiste') &&
        !effectiveDepositPaid &&
        !isExemptFromDeposit &&
        isSaveAnyAnticipoActive &&
        !isEligibleForInPersonWaitingRoom;
      const cleanInitialEstado =
        data.estado === 'Pendiente de pago' ||
        data.estado === 'Pendiente de Pago' ||
        ((data.estado === 'Confirmado' || wasResetFromWaitingRoomByReschedule) && isSaveAnyAnticipoActive && !effectiveDepositPaid && !isExemptFromDeposit)
          ? 'Reservado'
          : (data.estado || 'Reservado');
      const resolvedEstado = preservedStatuses.includes(data.estado)
        ? data.estado
        : (effectiveDepositPaid
            ? 'Confirmado'
            : (isSaveAnyAnticipoActive && !isExemptFromDeposit ? 'Pendiente de pago' : cleanInitialEstado));

      if (wasResetFromWaitingRoomByReschedule) {
        toast({
          title: 'Cita Reprogramada: Anticipo Requerido',
          description:
            'Como la cita se movió fuera de la ventana presencial de 90 minutos sin anticipo pagado, su estado volvió a "Pendiente de pago".',
        });
      }

      const paidTimestamp = (initialData as any)?.deposit_paid_at || (initialData as any)?.fecha_pago || Timestamp.now();

      const dataToSave: Partial<Reservation> & { hora_inicio?: string; hora_fin?: string; cliente_nombre?: string; cliente_telefono?: string; cliente_email?: string; manual_deposit?: boolean; duracion?: number; duracionMinutos?: number; servicios?: any[]; totalAmount?: number } = {
        cliente_id: data.cliente_id,
        cliente_nombre: selectedClient ? `${selectedClient.nombre || ''} ${selectedClient.apellido || ''}`.trim() : (data.cliente_nombre || ''),
        cliente_telefono: selectedClient?.telefono || data.cliente_telefono || '',
        cliente_email: selectedClient?.correo || (selectedClient as any)?.email || data.cliente_email || '',
        barbero_id: primaryBarberoId,
        items: itemsToSave,
        servicios: itemsToSave.map((i: any) => {
          const profObj = professionals.find(p => p.id === i.barbero_id);
          return {
            ...i,
            profesional: profObj?.publicName || profObj?.name || i.barbero_id || ''
          };
        }),
        servicio: itemsToSave.map((i: any) => i.nombre).join(', '),
        fecha: formattedDate,
        hora_inicio: hora_inicio,
        hora_fin: hora_fin,
        duracion: latestEnd - earliestStart,
        duracionMinutos: latestEnd - earliestStart,
        estado: resolvedEstado,
        precio: totalPrecioNum,
        total: totalPrecioNum,
        totalAmount: totalPrecioNum,
        notas: data.notas || '',
        nota_interna: data.nota_interna || '',
        notifications: data.notifications || { whatsapp_notification: true, whatsapp_reminder: true },
        local_id: data.local_id,
        professional_lock: itemsToSave.some((i: any) => i.professional_lock === true),
        requiere_anticipo: Boolean(isSaveAnyAnticipoActive && !isExemptFromDeposit),
        manual_deposit: Boolean(manualDepositEnabled),
        anticipo_esperado: (!isExemptFromDeposit && (isSaveAnyAnticipoActive || effectiveDepositPaid)) ? targetDepositAmount : 0,
        ...(isExemptFromDeposit
          ? {
              exento_anticipo: true,
              ...(data._exemptWithCode
                ? {
                    exento_por: data._exemptWithCode.codeName,
                    exento_motivo: data._exemptWithCode.reason,
                    exento_codigo: data._exemptWithCode.code,
                    exento_en: Timestamp.now(),
                  }
                : isSelectedClientExempt
                ? {
                    exento_por: selectedClient?.exento_anticipo_por || 'Cliente Exento Permanente',
                    exento_motivo: selectedClient?.exento_anticipo_motivo || 'Cliente Exento de Anticipo',
                  }
                : {}),
            }
          : {
              anticipo_en_sucursal: false,
            }),
        ...(effectiveDepositPaid ? {
          pago_estado: (isFullPaymentCovered || (isInitialAlreadyPaid && !(initialData as any)?.deposit_payment_id && (initialData as any)?.pago_estado === 'Pagado' && actualPaidDeposit >= totalPrecioNum)) ? 'Pagado' : 'deposit_paid',
          monto_anticipo: actualPaidDeposit,
          monto_pagado: actualPaidDeposit,
          monto_pagado_real: actualPaidDeposit,
          anticipo_pagado: actualPaidDeposit,
          anticipoPagado: actualPaidDeposit,
          saldo_pendiente: Math.max(0, totalPrecioNum - actualPaidDeposit),
          metodo_pago_anticipo: depositMethod,
          deposit_paid_at: paidTimestamp,
          anticipo_en_sucursal: true,
        } : {
          pago_estado: (isSaveAnyAnticipoActive && !isExemptFromDeposit) ? 'pendiente_anticipo' : 'Pendiente',
          monto_anticipo: 0,
          monto_pagado: 0,
          monto_pagado_real: 0,
          anticipo_pagado: 0,
          anticipoPagado: 0,
          saldo_pendiente: totalPrecioNum,
        }),
      };

      let reservationId = initialData?.id;

      if (isEditMode && initialData?.id) {
        const targetCollection = (initialData as any)?.isSandbox ? 'reservas_sandbox' : 'reservas';
        const resRef = doc(db, targetCollection, initialData.id);
        const editPayload: Record<string, any> = {
          ...dataToSave,
          customer: {
            id: data.cliente_id || '',
            nombre: dataToSave.cliente_nombre || '',
            telefono: dataToSave.cliente_telefono || '',
            correo: dataToSave.cliente_email || '',
          },
          ...(!effectiveDepositPaid
            ? {
                mercado_pago_link: deleteField(),
                link_pago: deleteField(),
                link_pago_anticipo: deleteField(),
                mercado_pago_preference_id: deleteField(),
                mercado_pago_link_ts: deleteField(),
                mercado_pago_link_amount: deleteField(),
                mercado_pago_link_services: deleteField(),
                mercado_pago_link_total: deleteField(),
                mercado_pago_preference_id_total: deleteField(),
                mercado_pago_link_total_ts: deleteField(),
                mercado_pago_link_total_amount: deleteField(),
                mercado_pago_link_total_services: deleteField(),
              }
            : {}),
        };
        await updateDoc(resRef, editPayload);
      } else {
        const isShortNotice = isShortNoticeAppointment({
          fecha: formattedDate,
          hora_inicio: hora_inicio,
          creado_en: Timestamp.now(),
        });

        const activeCreatorName = (() => {
          if (user?.displayName && user.displayName.trim() && user.displayName.toLowerCase() !== 'admin') {
            return user.displayName.trim();
          }
          if ((user as any)?.name && (user as any).name.trim() && (user as any).name.toLowerCase() !== 'admin') {
            return (user as any).name.trim();
          }
          if (user?.role === 'Administrador general') {
            return 'José Alejandro Pacheco';
          }
          if (user?.role) {
            return user.role;
          }
          if (user?.email) {
            const prefix = user.email.split('@')[0];
            return prefix.charAt(0).toUpperCase() + prefix.slice(1);
          }
          return 'Recepción';
        })();

        const targetCollection = isTargetSandbox ? 'reservas_sandbox' : 'reservas';
        const newRef = await addDoc(collection(db, targetCollection), {
          ...dataToSave,
          isSandbox: isTargetSandbox,
          canal_reserva: isTargetSandbox ? 'agenda_sandbox' : 'agenda',
          creada_por: activeCreatorName,
          creado_en: Timestamp.now(),
          whatsappReminderNotNeeded: isShortNotice,
          whatsappReminderSent: isShortNotice ? true : false,
        });
        reservationId = newRef.id;

        const client = clients.find(c => c.id === data.cliente_id);
        createdReservationObj = {
          id: reservationId,
          ...dataToSave,
          isSandbox: isTargetSandbox,
          canal_reserva: isTargetSandbox ? 'agenda_sandbox' : 'agenda',
          creada_por: activeCreatorName,
          whatsappReminderNotNeeded: isShortNotice,
          whatsappReminderSent: isShortNotice ? true : false,
          customer: client || {
            nombre: data.cliente_nombre || '',
            telefono: data.cliente_telefono || '',
            correo: data.cliente_email || '',
          },
        };
      }

      // Sincronizar documento en `ventas` cuando se marca anticipo o pago completo en recepción
      const isSandboxBooking = isEditMode ? Boolean((initialData as any)?.isSandbox) : isTargetSandbox;
      if (!isSandboxBooking && effectiveDepositPaid && actualPaidDeposit > 0 && reservationId) {
        let depositSaleId = (initialData as any)?.deposit_payment_id || `deposit_${reservationId}_${Date.now()}`;
        let saleRef = doc(db, 'ventas', depositSaleId);
        let existingSaleSnap = await getDoc(saleRef).catch(() => null);

        // Si no existe con el deposit_payment_id, verificar si ya existe una venta con reservationId
        if (!existingSaleSnap || !existingSaleSnap.exists()) {
          const directResSaleRef = doc(db, 'ventas', reservationId);
          const directSnap = await getDoc(directResSaleRef).catch(() => null);
          if (directSnap && directSnap.exists()) {
            existingSaleSnap = directSnap;
            depositSaleId = reservationId;
            saleRef = directResSaleRef;
          }
        }

        if (!existingSaleSnap || !existingSaleSnap.exists()) {
          await setDoc(saleRef, {
            id: depositSaleId,
            reservationId: reservationId,
            cliente_id: data.cliente_id || '',
            cliente_nombre: dataToSave.cliente_nombre || '',
            local_id: data.local_id || selectedLocalId || 'default',
            fecha_hora_venta: paidTimestamp,
            fecha_pago: paidTimestamp,
            creado_en: paidTimestamp,
            tipo_venta: 'anticipo',
            total: totalPrecioNum,
            subtotal: totalPrecioNum,
            anticipo_esperado: targetDepositAmount,
            monto_pagado_real: actualPaidDeposit,
            monto_anticipo: actualPaidDeposit,
            anticipoPagado: actualPaidDeposit,
            anticipo_pagado: actualPaidDeposit,
            monto_pagado: actualPaidDeposit,
            pago_efectivo: depositMethod === 'efectivo' ? actualPaidDeposit : 0,
            pago_tarjeta: depositMethod === 'tarjeta' ? actualPaidDeposit : 0,
            pago_transferencia: depositMethod === 'transferencia' ? actualPaidDeposit : 0,
            saldo_pendiente: Math.max(0, totalPrecioNum - actualPaidDeposit),
            pago_estado: isFullPaymentCovered ? 'Pagado' : 'deposit_paid',
            status: 'completed',
            metodo_pago: depositMethod,
            items: itemsToSave.map((it: any) => ({
              ...it,
              precio_unitario: it.precio || 0,
              cantidad: 1,
              subtotal: it.precio || 0,
              descuento: { valor: 0, tipo: 'fixed', monto: 0 },
            })),
            creado_por: user?.displayName || user?.email || 'recepcion',
            creado_por_id: user?.uid || '',
            creado_por_nombre: user?.displayName || user?.email || 'Recepción',
          }, { merge: true });

          const resRef = doc(db, 'reservas', reservationId);
          await updateDoc(resRef, { deposit_payment_id: depositSaleId }).catch(() => {});
        } else if (isFullPaymentCovered && existingSaleSnap.data()?.pago_estado !== 'Pagado') {
          await updateDoc(saleRef, {
            pago_estado: 'Pagado',
            status: 'completed',
            saldo_pendiente: 0,
          }).catch(() => {});
        }
      }

      // Trigger Email Notification (Server Action) - only for production real bookings
      if (reservationId && !isEditMode && !isTargetSandbox) {
        sendManualBookingConfirmation(reservationId).then((res: any) => {
          if (res?.error) {
            console.error("Email sending failed:", res.error);
            toast({ variant: "destructive", title: "Aviso de Email", description: `Error enviando correo: ${res.error}` });
          } else if (res?.skipped) {
            toast({ description: "Envío de correo omitido." });
          } else {
            console.log("Confirmation email sent successfully.");
            toast({ description: "Correo de confirmación enviado." });
          }
        });
      }

      success = true; // Mark as successful if we reach here

    } catch (error) {
      console.error('Error guardando la reserva: ', error);
      toast({
        variant: 'destructive',
        title: 'Error',
        description: 'No se pudo guardar la reserva. Inténtalo de nuevo.',
      });
    } finally {
      setIsSubmitting(false);
      if (success) {
        toast({
          title: isTargetSandbox ? '¡Cita en Sandbox Registrada!' : '¡Éxito!',
          description: isTargetSandbox
            ? (isEditMode ? 'La reserva de prueba ha sido actualizada en Sandbox.' : 'La reserva de prueba se guardó en Sandbox (no afecta la operación real).')
            : (isEditMode ? 'La reserva ha sido actualizada.' : 'La reserva ha sido creada.')
        });
        if (isAnticipoRequiredDueToHistory && !isEditMode) {
          toast({
            variant: 'destructive',
            title: '🛡️ Escudo de Inasistencias Activo',
            description: `Este cliente acumula ${unattendedCount} inasistencias previas (límite: ${maxInasistenciasPermitidas}). Recuerda cobrarle el anticipo del ${penalizacionPorcentaje}% ($${depositAmountCalculated} MXN).`,
            duration: 10000,
          });
        } else if (isAnticipoRequiredDueToOpeningHour && !isEditMode) {
          toast({
            title: `⏰ Anticipo por Horario de Apertura (${openingHourTarget} AM)`,
            description: `Todas las citas agendadas a las ${openingHourTarget} AM requieren anticipo obligatorio del ${openingHourPorcentaje}% ($${depositAmountCalculated} MXN).`,
            duration: 10000,
          });
        } else if (isAnticipoRequiredDueToAmount && !isEditMode) {
          toast({
            title: '💳 Anticipo Requerido por Monto',
            description: `Esta cita supera los $${montoMinimoThreshold} MXN. Requiere anticipo del ${anticipoPorcentajeDefecto}% ($${depositAmountCalculated} MXN).`,
            duration: 10000,
          });
        } else if (isPenalizacionActive && unattendedCount === (maxInasistenciasPermitidas - 1) && !isEditMode) {
          toast({
            title: `⚠️ Atención: ${unattendedCount} Inasistencia Previa`,
            description: `Este cliente tiene ${unattendedCount} falta previa registrada. Con ${maxInasistenciasPermitidas} faltas se le exigirá anticipo obligatorio del ${penalizacionPorcentaje}%.`,
            duration: 8000,
          });
        }
        onFormSubmit(createdReservationObj);
        if (data._openSendLinkModal && createdReservationObj) {
          setCreatedReservationForLink(createdReservationObj);
          setIsSendLinkModalOpen(true);
        } else {
          if (onOpenChange) onOpenChange(false);
        }
      }
    }
  }

  const handleSaveAndSendLink = async () => {
    setDepositPaid(false);
    setShowDepositWarningModal(false);
    const isValid = await form.trigger();
    if (!isValid) {
      toast({
        variant: "destructive",
        title: "Campos requeridos incompletos",
        description: "Por favor completa el cliente, servicios y horario antes de enviar el enlace."
      });
      return;
    }
    const currentValues = form.getValues();
    if (!validateItemsAvailability(currentValues)) {
      toast({
        variant: "destructive",
        title: "Conflicto de Horario",
        description: "Uno o más profesionales no están disponibles en el horario seleccionado."
      });
      return;
    }
    const dataToSubmit = {
      ...currentValues,
      _openSendLinkModal: true,
      _depositPaidOverride: false,
    };
    await proceedWithSubmission(dataToSubmit, false);
  };

  const proceedWithSubmission = async (dataToSubmit: any, forceDepositPaid?: boolean) => {
    const isPaid = forceDepositPaid !== undefined ? forceDepositPaid : depositPaid;

    if (!isEditMode) {
      const uniqueBarberos = Array.from(
        new Set(
          dataToSubmit.items
            .map((item: any) => item.barbero_id)
            .filter(Boolean)
        )
      ) as string[];

      if (uniqueBarberos.length > 0) {
        setPendingSubmitData({ ...dataToSubmit, _depositPaidOverride: isPaid });
        setPendingConfirmProfs(uniqueBarberos);
        setCurrentConfirmIdx(0);
        setConfirmedLocks({});
        setShowConfirmLockModal(true);
        return;
      }
    }

    await executeSave({ ...dataToSubmit, _depositPaidOverride: isPaid });
  };

  async function onSubmit(data: any) {
    if (!validateItemsAvailability(data)) {
      toast({ variant: "destructive", title: "Conflicto de Horario", description: "Uno o más profesionales no están disponibles en el horario seleccionado." });
      return;
    }

    // Alerta inteligente de anticipo por inasistencias, horario de apertura o regla de monto (>= $190 MXN) antes de guardar
    const isAlreadyPaidOrExempt = Boolean(
      isClientExempt ||
      (isEditMode && (
        initialData?.exento_anticipo === true ||
        initialData?.pago_estado === 'Pagado' ||
        initialData?.pago_estado === 'deposit_paid' ||
        Number(initialData?.anticipo_pagado || initialData?.monto_pagado_real || 0) > 0
      ))
    );
    if (isAnticipoRequired && !depositPaid && !isAlreadyPaidOrExempt) {
      setPendingSaveData(data);
      setShowDepositWarningModal(true);
      return;
    }

    await proceedWithSubmission(data);
  }

  const handleClientCreated = (newClientId: string) => {
    setIsClientModalOpen(false);
    if (setClientQueryKey) setClientQueryKey((prev: number) => prev + 1);
    form.setValue('cliente_id', newClientId, { shouldValidate: true });
  }

  const selectedStatus = form.watch('estado');
  const currentStatusInfo = getStatusInfo(selectedStatus);

  const isAppointmentNotificationEnabled = reminderSettings?.notifications?.['appointment_notification']?.enabled ?? false;
  const isReminderNotificationEnabled = reminderSettings?.notifications?.['appointment_reminder']?.enabled ?? false;




  const formContent = (
    <>
      <Form {...form}>
        <form onSubmit={form.handleSubmit(onSubmit)} className="flex-1 min-h-0 flex flex-col overflow-hidden">
          {/* CABECERA OFICIAL VATOS ALFA */}
          <div className="px-4 sm:px-5 py-3.5 bg-gradient-to-r from-[#10172b] via-[#1c2847] to-[#12192d] text-white flex items-center justify-between border-b border-[#2d3a60]/60 flex-shrink-0 relative overflow-hidden">
            {/* Haz de luz animado sutil */}
            <div className="header-light-beam" aria-hidden="true" />

            <div className="relative z-10 flex items-center justify-between w-full">
              <div className="flex items-center gap-3">
                <CalendarPlus className="h-5 w-5 text-white shrink-0" />
                <div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <DialogTitle className="text-base sm:text-lg font-bold text-white tracking-tight">
                      {isConcluded ? 'Cita Concluida (Solo Lectura)' : (isEditMode ? 'Editar Cita' : 'Nueva Cita en Agenda')}
                    </DialogTitle>
                    {isConcluded ? (
                      <Badge variant="outline" className="bg-slate-800 text-slate-300 border-slate-700 text-[10px] py-0 px-2 font-bold uppercase tracking-wider">
                        Solo Lectura
                      </Badge>
                    ) : (
                      <Badge variant="outline" className="bg-white/10 text-slate-200 border-white/20 text-[10px] py-0 px-2 font-sans">
                        {currentLocal?.name || 'Vatos Alfa'}
                      </Badge>
                    )}
                    {isTargetSandbox && (
                      <Badge variant="outline" className="bg-blue-500/20 text-blue-300 border-blue-400/40 text-[10px] py-0 px-2 font-bold uppercase tracking-wider">
                        Modo Sandbox (Prueba)
                      </Badge>
                    )}
                  </div>
                  <DialogDescription className="text-xs text-slate-300 font-normal mt-0.5 hidden sm:block">
                    {isConcluded
                      ? 'Esta cita ya concluyó o pertenece a una fecha pasada y no puede modificarse.'
                      : (isEditMode ? 'Modifica el horario, profesional o servicios de la reserva.' : 'Registra la cita en la agenda verificando historial del cliente.')}
                  </DialogDescription>
                </div>
              </div>

              <div className="flex items-center gap-2">
                {/* Selector de Estado Integrado */}
                <FormField
                  control={form.control}
                  name="estado"
                  render={({ field }) => (
                    <FormItem className="space-y-0">
                      <Select onValueChange={field.onChange} value={field.value} disabled={isConcluded}>
                        <FormControl>
                          <SelectTrigger className={cn(
                            "h-8.5 px-3 bg-white/10 border-white/20 text-white rounded-xl text-xs font-semibold focus:ring-0 gap-2 shrink-0",
                            isConcluded ? "opacity-60 cursor-not-allowed" : "hover:bg-white/15"
                          )}>
                            <div className="flex items-center gap-2 min-w-0">
                              <span
                                className="rounded-full shrink-0 shadow-xs"
                                style={{
                                  backgroundColor: currentStatusInfo.hex,
                                  boxShadow: '0 0 0 2px rgba(255, 255, 255, 0.45)',
                                  width: '10px',
                                  height: '10px',
                                  minWidth: '10px',
                                  minHeight: '10px',
                                  borderRadius: '9999px',
                                  display: 'inline-block'
                                }}
                              />
                              <SelectValue placeholder={currentStatusInfo.label}>
                                {currentStatusInfo.label}
                              </SelectValue>
                            </div>
                          </SelectTrigger>
                        </FormControl>
                        <SelectContent className="border-2 border-blue-500 rounded-xl shadow-[0_10px_30px_rgba(59,130,246,0.18)]">
                          {statusOptions.map(opt => (
                            <SelectItem key={opt.value} value={opt.value} textValue={opt.label} className="cursor-pointer py-1.5">
                              <div className="flex items-center gap-2.5">
                                <span
                                  className="rounded-full shrink-0 shadow-xs"
                                  style={{
                                    backgroundColor: opt.hex,
                                    width: '10px',
                                    height: '10px',
                                    minWidth: '10px',
                                    minHeight: '10px',
                                    borderRadius: '9999px',
                                    display: 'inline-block'
                                  }}
                                />
                                <span className="font-semibold text-xs text-inherit">{opt.label}</span>
                              </div>
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </FormItem>
                  )}
                />

                {/* Botón Cerrar (X) de Alto Contraste */}
                <button
                  type="button"
                  onClick={() => onOpenChange && onOpenChange(false)}
                  className="p-2 rounded-xl text-slate-200 hover:text-white hover:bg-white/15 transition-all focus:outline-hidden"
                  title="Cerrar modal"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>
            </div>
          </div>

          <div className="flex-1 min-h-0 overflow-y-auto px-4 sm:px-5 py-3.5 space-y-3.5">
            {isConcluded && (
              <div className="p-3 rounded-xl border border-blue-500/40 bg-blue-500/10 text-xs text-blue-200 flex items-center gap-2.5 shadow-xs">
                <ShieldAlert className="h-4 w-4 text-blue-400 shrink-0" />
                <span>
                  <strong>Cita Concluida (Solo Lectura):</strong> Esta cita ya fue finalizada y pagada en su totalidad (o corresponde a una fecha pasada). Sus datos están bloqueados para proteger el registro de ventas, inventario y comisiones.
                </span>
              </div>
            )}
            <div className="space-y-3">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3 items-end">
                <FormField
                  control={form.control}
                  name="fecha"
                  render={({ field }) => (
                    <FormItem className="flex flex-col space-y-1">
                      <FormLabel className="text-xs">Fecha</FormLabel>
                      <Popover open={isCalendarOpen} onOpenChange={setIsCalendarOpen} modal={true}>
                        <PopoverTrigger asChild>
                          <FormControl>
                            <Button
                              type="button"
                              variant="outline"
                              className={cn(
                                "w-full h-10 justify-start text-left font-semibold rounded-xl border-border/80 bg-card hover:bg-muted/20 hover:border-blue-500/50 capitalize transition-all shadow-xs",
                                !field.value && "text-muted-foreground"
                              )}
                            >
                              <CalendarIcon className="mr-2 h-4 w-4 text-blue-500" />
                              {field.value ? (
                                format(field.value, "EEEE dd 'de' MMMM", { locale: es })
                              ) : (
                                format(new Date(), "EEEE dd 'de' MMMM", { locale: es })
                              )}
                            </Button>
                          </FormControl>
                        </PopoverTrigger>
                        <PopoverContent
                          className="pointer-events-auto z-[250] w-auto p-0 border-2 border-blue-500 rounded-2xl shadow-[0_10px_30px_rgba(59,130,246,0.18)] overflow-hidden bg-popover"
                          align="start"
                        >
                          <Calendar
                            locale={es}
                            mode="single"
                            selected={field.value || new Date()}
                            onSelect={(date) => {
                              if (date) {
                                field.onChange(date);
                                setIsCalendarOpen(false);
                              }
                            }}
                            disabled={isEditMode ? undefined : (date) => date < new Date(new Date().setHours(0, 0, 0, 0))}
                            initialFocus
                          />
                          {/* Botones de selección rápida Vatos Alfa */}
                          <div className="p-2 border-t border-border/40 flex items-center justify-between gap-2 bg-muted/15">
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              className="h-7 text-xs font-semibold text-blue-500 hover:text-blue-400 hover:bg-blue-500/10 rounded-lg flex-1 cursor-pointer"
                              onClick={() => {
                                field.onChange(new Date());
                                setIsCalendarOpen(false);
                              }}
                            >
                              Hoy
                            </Button>
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              className="h-7 text-xs font-semibold text-slate-400 hover:text-foreground hover:bg-muted/50 rounded-lg flex-1 cursor-pointer"
                              onClick={() => {
                                const tomorrow = new Date();
                                tomorrow.setDate(tomorrow.getDate() + 1);
                                field.onChange(tomorrow);
                                setIsCalendarOpen(false);
                              }}
                            >
                              Mañana
                            </Button>
                          </div>
                        </PopoverContent>
                      </Popover>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <div className="space-y-1">
                  <FormLabel className="text-xs">Horario</FormLabel>
                  <div className="flex items-center gap-2">
                    {/* Horario Inicio */}
                    <div className="flex-1 bg-card border border-border/80 rounded-xl p-1.5 shadow-xs">
                      <p className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground text-center mb-0.5">Inicio</p>
                      <div className="flex items-center justify-center gap-1">
                        <FormField
                          control={form.control}
                          name="hora_inicio_hora"
                          render={({ field }) => (
                            <FormItem className="flex-1">
                              <Select
                                onValueChange={(value) => {
                                  field.onChange(value);
                                  form.setValue('hora_inicio_minuto', '00');
                                }}
                                value={field.value}
                              >
                                <FormControl>
                                  <SelectTrigger className="h-8 px-2 text-center font-bold text-xs sm:text-sm rounded-lg bg-muted/20 border-border/60 hover:bg-muted/30 focus:border-blue-500">
                                    <SelectValue placeholder="HH" />
                                  </SelectTrigger>
                                </FormControl>
                                <SelectContent className="min-w-[4.5rem] max-h-48 p-1">
                                  {timeOptions.hours.map(h => (
                                    <SelectItem key={h} value={String(h).padStart(2, '0')}>
                                      {String(h).padStart(2, '0')}
                                    </SelectItem>
                                  ))}
                                </SelectContent>
                              </Select>
                            </FormItem>
                          )}
                        />
                        <span className="font-bold text-muted-foreground text-xs">:</span>
                        <FormField
                          control={form.control}
                          name="hora_inicio_minuto"
                          render={({ field }) => (
                            <FormItem className="flex-1">
                              <Select onValueChange={field.onChange} value={field.value}>
                                <FormControl>
                                  <SelectTrigger className="h-8 px-2 text-center font-bold text-xs sm:text-sm rounded-lg bg-muted/20 border-border/60 hover:bg-muted/30 focus:border-blue-500">
                                    <SelectValue placeholder="MM" />
                                  </SelectTrigger>
                                </FormControl>
                                <SelectContent className="min-w-[4.5rem] max-h-48 p-1">
                                  {timeOptions.minutes.map(m => (
                                    <SelectItem key={m} value={m}>{m}</SelectItem>
                                  ))}
                                </SelectContent>
                              </Select>
                            </FormItem>
                          )}
                        />
                      </div>
                    </div>

                    <span className="text-xs font-semibold text-muted-foreground px-0.5">a</span>

                    {/* Horario Fin */}
                    <div className="flex-1 bg-card border border-border/80 rounded-xl p-1.5 shadow-xs">
                      <p className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground text-center mb-0.5">Fin</p>
                      <div className="flex items-center justify-center gap-1">
                        <FormField
                          control={form.control}
                          name="hora_fin_hora"
                          render={({ field }) => (
                            <FormItem className="flex-1">
                              <Select
                                onValueChange={field.onChange}
                                value={field.value}
                                disabled={!watchedItems?.some(item => !!item.servicio)}
                              >
                                <FormControl>
                                  <SelectTrigger className="h-8 px-2 text-center font-bold text-xs sm:text-sm rounded-lg bg-muted/20 border-border/60 hover:bg-muted/30 focus:border-blue-500">
                                    <SelectValue placeholder="HH" />
                                  </SelectTrigger>
                                </FormControl>
                                <SelectContent className="min-w-[4.5rem] max-h-48 p-1">
                                  {timeOptions.endHours.map(h => (
                                    <SelectItem key={`end-h-${h}`} value={String(h).padStart(2, '0')}>
                                      {String(h).padStart(2, '0')}
                                    </SelectItem>
                                  ))}
                                </SelectContent>
                              </Select>
                            </FormItem>
                          )}
                        />
                        <span className="font-bold text-muted-foreground text-xs">:</span>
                        <FormField
                          control={form.control}
                          name="hora_fin_minuto"
                          render={({ field }) => (
                            <FormItem className="flex-1">
                              <Select
                                onValueChange={field.onChange}
                                value={field.value}
                                disabled={!watchedItems?.some(item => !!item.servicio)}
                              >
                                <FormControl>
                                  <SelectTrigger className="h-8 px-2 text-center font-bold text-xs sm:text-sm rounded-lg bg-muted/20 border-border/60 hover:bg-muted/30 focus:border-blue-500">
                                    <SelectValue placeholder="MM" />
                                  </SelectTrigger>
                                </FormControl>
                                <SelectContent className="min-w-[4.5rem] max-h-48 p-1">
                                  {timeOptions.minutes.map(m => (
                                    <SelectItem key={`end-m-${m}`} value={m}>{m}</SelectItem>
                                  ))}
                                </SelectContent>
                              </Select>
                            </FormItem>
                          )}
                        />
                      </div>
                    </div>
                  </div>
                  <FormMessage className="text-center text-xs">
                    {form.formState.errors.hora_inicio_hora?.message}
                  </FormMessage>
                </div>
              </div>

              {selectedClient ? (
                <ClientSummaryAndDepositCard
                  selectedClient={selectedClient}
                  isNewClient={isNewClient}
                  isAnticipoRequired={isAnticipoRequired}
                  isAnyAnticipoActive={isAnyAnticipoActive}
                  isAnticipoRequiredDueToHistory={isAnticipoRequiredDueToHistory}
                  isAnticipoRequiredDueToOpeningHour={isAnticipoRequiredDueToOpeningHour}
                  isAnticipoRequiredDueToAmount={isAnticipoRequiredDueToAmount}
                  openingHourTarget={openingHourTarget}
                  openingHourPorcentaje={openingHourPorcentaje}
                  montoMinimoThreshold={montoMinimoThreshold}
                  penalizacionPorcentaje={penalizacionPorcentaje}
                  anticipoPorcentajeDefecto={anticipoPorcentajeDefecto}
                  maxInasistenciasPermitidas={maxInasistenciasPermitidas}
                  unattendedCount={unattendedCount}
                  currentTotal={currentTotal}
                  depositAmountCalculated={depositAmountCalculated}
                  effectiveDepositAmount={effectiveDepositAmount}
                  existingPaidDeposit={isEditMode && depositPaid ? existingPaidDepositAmount : 0}
                  clientStats={clientStats}
                  isClientStatsExpanded={isClientStatsExpanded}
                  setIsClientStatsExpanded={setIsClientStatsExpanded}
                  isDepositRuleExpanded={isDepositRuleExpanded}
                  setIsDepositRuleExpanded={setIsDepositRuleExpanded}
                  manualDepositEnabled={manualDepositEnabled}
                  setManualDepositEnabled={setManualDepositEnabled}
                  manualDepositAmount={manualDepositAmount}
                  setManualDepositAmount={setManualDepositAmount}
                  depositPaid={depositPaid}
                  setDepositPaid={setDepositPaid}
                  depositMethod={depositMethod}
                  setDepositMethod={setDepositMethod}
                  isSubmitting={isSubmitting}
                  onEditClient={() => {
                    setIsEditingClient(true);
                    setIsClientModalOpen(true);
                  }}
                  onClearClient={() => {
                    form.setValue('cliente_id', '');
                    setDepositPaid(false);
                    setManualDepositEnabled(false);
                    setManualDepositAmount('');
                  }}
                  onSaveAndSendLink={handleSaveAndSendLink}
                />
              ) : (
                <FormField control={form.control} name="cliente_id" render={({ field }) => (
                  <FormItem>
                    <div className="flex justify-between items-center mb-1">
                      <FormLabel className="text-xs">Cliente</FormLabel>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="h-7 w-7 rounded-lg text-slate-400 hover:text-foreground hover:bg-muted/30 transition-colors"
                        onClick={() => { setIsEditingClient(false); setIsClientModalOpen(true); }}
                        title="Registrar nuevo cliente"
                      >
                        <UserPlus className="h-4 w-4" />
                      </Button>
                    </div>
                    <ClientCombobox
                      clients={clients}
                      loading={clientsLoading}
                      value={field.value}
                      onChange={(val) => {
                        field.onChange(val);
                        setDepositPaid(false);
                      }}
                      onSearchChange={setClientSearchTerm}
                    />
                    <FormMessage />
                  </FormItem>
                )} />
              )}

              <div className="space-y-3">
                {fields.map((field, index) => {
                  const currentItem = watchedItems?.[index];
                  const currentItemId = currentItem?.servicio || form.getValues(`items.${index}.servicio`);
                  const isProduct = products?.some(p => p.id === currentItemId) ||
                    (initialData?.items?.[index] && (initialData.items[index] as any).tipo === 'producto');

                  const currentService = servicesMap.get(currentItemId);

                  // Filter professionals based on the selected service
                  const rowProfessionals = filteredProfessionals.filter(p => {
                    if (isProduct) return true; // Professionals can generally sell products
                    if (!currentItemId) return true; // If no service selected, show all available in this context

                    // STRICT VALIDATION: Priority to Professional's list
                    // If the professional has a defined 'services' list, we strictly check against it.
                    if (Array.isArray(p.services)) {
                      return p.services.includes(currentItemId);
                    }

                    // Fallback for legacy records without 'services' array: check the service's list of professionals
                    if (currentService?.professionals && Array.isArray(currentService.professionals)) {
                      return currentService.professionals.includes(p.id);
                    }

                    // If neither has explicit lists (highly unlikely in current version), default to allow to avoid blocking old data
                    return true;
                  });

                  return (
                    <Card key={field.id} className="p-3 sm:p-3.5 relative bg-muted/50">
                      <div className={cn("grid grid-cols-1 gap-3 items-start", fields.length > 1 ? "md:grid-cols-[1fr_1fr_110px]" : "md:grid-cols-2")}>
                        <FormField control={form.control} name={`items.${index}.servicio`} render={({ field }) => (
                          <FormItem>
                            <ServiceInput
                              value={field.value}
                              onChange={(val) => {
                                field.onChange(val);
                                const srv = servicesMap.get(val);
                                if (srv) {
                                  const profId = form.getValues(`items.${index}.barbero_id`);
                                  const customDur = profId ? srv.durationPorProfesional?.[profId] : undefined;
                                  form.setValue(`items.${index}.duracion`, customDur !== undefined ? customDur : (srv.duration || 0), { shouldValidate: true });
                                } else {
                                  form.setValue(`items.${index}.duracion`, 0, { shouldValidate: true });
                                }
                              }}
                              groupedServices={groupedServices}
                              products={products}
                              isProduct={isProduct}
                              loading={servicesLoading}
                            />
                            <FormMessage />
                          </FormItem>
                        )} />

                        <FormField control={form.control} name={`items.${index}.barbero_id`} render={({ field }) => {
                          const itemLock = form.watch(`items.${index}.professional_lock`) ?? false;
                          return (
                            <FormItem>
                              <div className="flex items-center gap-2">
                                <Select 
                                  onValueChange={(val) => {
                                    field.onChange(val);
                                    const srv = servicesMap.get(currentItemId);
                                    if (srv) {
                                      const customDur = srv.durationPorProfesional?.[val];
                                      form.setValue(`items.${index}.duracion`, customDur !== undefined ? customDur : (srv.duration || 0), { shouldValidate: true });
                                    }
                                  }} 
                                  value={field.value} 
                                  disabled={itemLock}
                                >
                                  <FormControl>
                                    <SelectTrigger className={cn(
                                      "h-10 rounded-xl border-border/80 bg-card hover:bg-muted/20 focus:border-blue-500 font-medium text-xs sm:text-sm flex-1",
                                      availabilityErrors[index] && 'border-destructive'
                                    )}>
                                      <SelectValue placeholder={professionalsLoading ? 'Cargando...' : 'Selecciona un profesional'} />
                                    </SelectTrigger>
                                  </FormControl>
                                  <SelectContent className="max-h-60 p-1.5 min-w-[210px]">
                                    {rowProfessionals.length > 0 ? (
                                      rowProfessionals.map((barber) => (
                                        <SelectItem
                                          key={barber.id}
                                          value={barber.id}
                                          textValue={barber.publicName || barber.name}
                                          className="py-1.5 px-2 rounded-lg cursor-pointer my-0.5"
                                        >
                                          <div className="flex items-center gap-2.5">
                                            <Avatar className="h-6 w-6 border border-border/60 shrink-0">
                                              <AvatarImage src={barber.avatarUrl} alt={barber.publicName || barber.name} />
                                              <AvatarFallback className="bg-[#202A49] text-white font-bold text-[9px]">
                                                {(barber.publicName || barber.name || 'P').substring(0, 2).toUpperCase()}
                                              </AvatarFallback>
                                            </Avatar>
                                            <div className="flex flex-col text-left">
                                              <span className="font-semibold text-xs text-inherit leading-tight">
                                                {barber.publicName || barber.name}
                                              </span>
                                            </div>
                                          </div>
                                        </SelectItem>
                                      ))
                                    ) : (
                                      <div className="p-3 text-xs text-muted-foreground text-center">
                                        No hay profesionales disponibles para este servicio.
                                      </div>
                                    )}
                                  </SelectContent>
                                </Select>

                                {/* Icono de candado a la derecha de Selecciona un profesional */}
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="icon"
                                  className={cn(
                                    "h-10 w-10 shrink-0 rounded-xl border bg-card transition-all",
                                    itemLock
                                      ? "border-blue-500/40 text-blue-500 bg-blue-500/10 hover:bg-blue-500/20"
                                      : "border-border/80 text-slate-400 hover:text-foreground hover:bg-muted/30"
                                  )}
                                  onClick={() => form.setValue(`items.${index}.professional_lock`, !itemLock, { shouldValidate: true })}
                                  title={itemLock ? "Desbloquear selección de profesional" : "Bloquear profesional para que no se reasigne"}
                                >
                                  {itemLock ? <Lock className="w-4 h-4" /> : <Unlock className="w-4 h-4" />}
                                </Button>
                              </div>
                              <FormMessage />
                              {availabilityErrors[index] && <p className="text-destructive text-xs font-medium mt-1">{availabilityErrors[index]}</p>}
                            </FormItem>
                          );
                        }} />

                        {!isProduct && fields.length > 1 && (
                          <FormField control={form.control} name={`items.${index}.duracion`} render={({ field }) => (
                            <FormItem>
                              <FormControl>
                                <div className="relative">
                                  <Input
                                    type="number"
                                    className="h-10 rounded-xl pr-8 font-semibold"
                                    placeholder="Duración"
                                    value={field.value || 0}
                                    onChange={(e) => field.onChange(Number(e.target.value))}
                                    min={0}
                                  />
                                  <span className="absolute right-3 top-1/2 -translate-y-1/2 text-xs text-muted-foreground pointer-events-none">
                                    m
                                  </span>
                                </div>
                              </FormControl>
                              <FormMessage />
                            </FormItem>
                          )} />
                        )}
                      </div>
                      {fields.length > 1 && (
                        <div className="mt-3 pt-3 border-t grid grid-cols-1 md:grid-cols-2 gap-4">
                          <FormField
                            control={form.control}
                            name={`items.${index}.hora_inicio_hora`}
                            render={({ field }) => (
                              <FormItem>
                                <FormLabel>Hora de inicio específica (opcional)</FormLabel>
                                <div className="flex items-center gap-2">
                                  <Select
                                    onValueChange={(val) => {
                                      const actualVal = val === "default" ? "" : val;
                                      field.onChange(actualVal);
                                      if (actualVal && !form.getValues(`items.${index}.hora_inicio_minuto`)) {
                                        form.setValue(`items.${index}.hora_inicio_minuto`, '00');
                                      }
                                    }}
                                    value={field.value || "default"}
                                  >
                                    <FormControl>
                                      <SelectTrigger className="h-9 rounded-xl border-border/80 bg-card hover:bg-muted/20 text-xs font-medium">
                                        <SelectValue placeholder="Global / Por defecto" />
                                      </SelectTrigger>
                                    </FormControl>
                                    <SelectContent className="max-h-48 p-1">
                                      <SelectItem value="default">Global / Por defecto</SelectItem>
                                      {timeOptions.getStartHoursForProf(currentItem?.barbero_id).map(h => {
                                        const val = String(h).padStart(2, '0');
                                        return <SelectItem key={`item-h-${index}-${val}`} value={val}>{val}</SelectItem>;
                                      })}
                                    </SelectContent>
                                  </Select>
                                  <span className="font-bold text-muted-foreground text-xs">:</span>
                                  <FormField
                                    control={form.control}
                                    name={`items.${index}.hora_inicio_minuto`}
                                    render={({ field: minField }) => (
                                      <Select
                                        onValueChange={(val) => {
                                          const actualVal = val === "default" ? "" : val;
                                          minField.onChange(actualVal);
                                        }}
                                        value={minField.value || "default"}
                                        disabled={!field.value}
                                      >
                                        <FormControl>
                                          <SelectTrigger className="h-9 rounded-xl border-border/80 bg-card hover:bg-muted/20 text-xs font-medium">
                                            <SelectValue placeholder="MM" />
                                          </SelectTrigger>
                                        </FormControl>
                                        <SelectContent className="min-w-[4.5rem] max-h-48 p-1">
                                          <SelectItem value="default">MM</SelectItem>
                                          {timeOptions.minutes.map(m => (
                                            <SelectItem key={`item-m-${index}-${m}`} value={m}>{m}</SelectItem>
                                          ))}
                                        </SelectContent>
                                      </Select>
                                    )}
                                  />
                                </div>
                              </FormItem>
                            )}
                          />
                        </div>
                      )}
                      {fields.length > 1 && (
                        <Button type="button" variant="ghost" size="icon" className="absolute top-1 right-1 h-7 w-7 text-destructive" onClick={() => remove(index)}>
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      )}
                    </Card>
                  );
                })}
                <Button type="button" variant="outline" size="sm" onClick={() => append({ servicio: '', barbero_id: '', duracion: 0, professional_lock: false })} className="w-full h-9 text-xs">
                  <Plus className="mr-2 h-3.5 w-3.5" /> Agregar otro servicio
                </Button>
              </div>
            </div>

            <Accordion type="single" collapsible className="w-full border-t">
              <AccordionItem value="info" className="border-none">
                <AccordionTrigger className="py-3 text-xs sm:text-sm font-medium hover:no-underline">Información adicional</AccordionTrigger>
                <AccordionContent className="pb-3 space-y-3">
                  <FormField control={form.control} name="notifications.email_notification" render={({ field }) => (
                    <FormItem className="flex flex-row items-center space-x-3 space-y-0 rounded-md border p-3 bg-card">
                      <FormControl>
                        <Checkbox checked={field.value} onCheckedChange={field.onChange} />
                      </FormControl>
                      <div className="space-y-1 leading-none">
                        <FormLabel className="cursor-pointer text-xs">Enviar confirmación por correo</FormLabel>
                      </div>
                    </FormItem>
                  )} />

                  <FormField control={form.control} name="precio" render={({ field }) => (
                    <FormItem>
                      <FormLabel className="text-xs">Precio</FormLabel>
                      <div className="relative">
                        <span className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground">$</span>
                        <FormControl>
                          <Input
                            type="number"
                            className="pl-6"
                            placeholder="0"
                            {...field}
                            onChange={(e) => {
                              isCustomPriceRef.current = true;
                              field.onChange(e);
                            }}
                          />
                        </FormControl>
                      </div>
                      <FormMessage />
                    </FormItem>
                  )} />

                  <FormField control={form.control} name="nota_interna" render={({ field }) => (
                    <FormItem>
                      <FormLabel className="text-xs">Nota interna</FormLabel>
                      <FormControl><Textarea rows={3} placeholder="Estas notas son solo para uso interno" {...field} /></FormControl>
                      <FormMessage />
                    </FormItem>
                  )} />
                </AccordionContent>
              </AccordionItem>
            </Accordion>
          </div>

          {/* BARRA INFERIOR DE ACCIONES VATOS ALFA */}
          <div className="flex-shrink-0 p-3 sm:p-4 border-t bg-muted/10 mt-auto flex items-center justify-between pb-[max(0.75rem,env(safe-area-inset-bottom))]">
            <div className="text-xs text-muted-foreground font-medium flex items-center gap-1.5 flex-wrap">
              <span>Total:</span>
              <span className="text-sm font-bold text-foreground">${formatMoney(currentTotal)} MXN</span>
              {isAnyAnticipoActive && (
                <Badge variant="outline" className={cn("text-[10px] font-bold py-0 ml-1.5", (depositPaid && (existingPaidDepositAmount === 0 || effectiveDepositAmount <= existingPaidDepositAmount)) ? "bg-blue-500/10 text-blue-400 border-blue-500/30" : "bg-red-500/10 text-red-400 border-red-500/30")}>
                  {depositPaid && existingPaidDepositAmount > 0 && effectiveDepositAmount > existingPaidDepositAmount
                    ? `Anticipo $${formatMoney(existingPaidDepositAmount)} / $${formatMoney(effectiveDepositAmount)} (Faltan $${formatMoney(effectiveDepositAmount - existingPaidDepositAmount)})`
                    : depositPaid
                    ? `Anticipo $${formatMoney(existingPaidDepositAmount > 0 ? existingPaidDepositAmount : effectiveDepositAmount)} Pagado`
                    : `Anticipo $${formatMoney(effectiveDepositAmount)} Pendiente`}
                </Badge>
              )}
            </div>

            <div className="flex items-center gap-2">
              {isAnyAnticipoActive && !depositPaid && !isEditMode && (
                <Button
                  type="button"
                  variant="outline"
                  disabled={isSubmitting}
                  className="rounded-xl h-9 sm:h-10 px-3 sm:px-4 text-xs font-bold border-blue-500/40 text-blue-500 hover:bg-blue-600 hover:text-white hidden sm:flex items-center gap-1.5"
                  onClick={handleSaveAndSendLink}
                >
                  <CreditCard className="w-3.5 h-3.5" />
                  <span>Enviar Link</span>
                </Button>
              )}
              <Button
                type="button"
                variant="ghost"
                className="rounded-xl h-9 sm:h-10 px-3 sm:px-4 text-xs font-semibold"
                onClick={() => onOpenChange && onOpenChange(false)}
              >
                {isConcluded ? 'Cerrar' : 'Cancelar'}
              </Button>
              {isConcluded ? (
                <Button
                  type="button"
                  variant="outline"
                  disabled
                  className="rounded-xl h-9 sm:h-10 px-4 sm:px-6 text-xs font-semibold text-slate-400 border-border/60"
                >
                  Cita Concluida
                </Button>
              ) : (
                <Button
                  type="submit"
                  disabled={isSubmitting}
                  className="rounded-xl h-9 sm:h-10 px-4 sm:px-6 text-xs font-bold btn-vatos-alfa"
                >
                  {isSubmitting ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : (isEditMode ? 'Guardar Cambios' : 'Guardar Reserva')}
                </Button>
              )}
            </div>
          </div>
        </form>
      </Form>
      <Dialog open={isClientModalOpen} onOpenChange={(open) => {
        setIsClientModalOpen(open);
        if (!open) {
          setIsEditingClient(false);
          setClientSearchTerm('');
        }
      }}>
        <DialogContent hideCloseButton={true} className="sm:max-w-xl p-0 overflow-hidden border-2 border-blue-500 rounded-2xl shadow-[0_10px_30px_rgba(59,130,246,0.18)] bg-background flex flex-col">
          {/* CABECERA OFICIAL VATOS ALFA */}
          <div className="bg-gradient-to-r from-[#10172b] via-[#1c2847] to-[#12192d] text-white px-4 sm:px-5 py-3 border-b border-blue-900/40 flex items-center justify-between shrink-0 relative overflow-hidden">
            <div className="header-light-beam" aria-hidden="true" />

            <div className="relative z-10 flex items-center justify-between w-full">
              <div className="flex items-center gap-2.5">
                <User className="h-4 w-4 text-slate-300 shrink-0" />
                <div>
                  <DialogTitle className="text-sm sm:text-base font-bold text-white tracking-wide">
                    {isEditingClient && selectedClient ? 'Editar Cliente' : 'Crear Nuevo Cliente'}
                  </DialogTitle>
                  <DialogDescription className="text-xs text-slate-300">
                    {isEditingClient && selectedClient ? 'Completa la información para actualizar al cliente.' : 'Completa la información para registrar al cliente.'}
                  </DialogDescription>
                </div>
              </div>

              <button
                type="button"
                onClick={() => setIsClientModalOpen(false)}
                className="h-8 w-8 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 flex items-center justify-center transition-colors"
                aria-label="Cerrar modal"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>

          <div className="p-4 sm:p-5">
            {isClientModalOpen && (
              <NewClientForm onFormSubmit={(clientId) => { handleClientCreated(clientId); setIsEditingClient(false); }} client={isEditingClient ? selectedClient : null} initialName="" />
            )}
          </div>
        </DialogContent>
      </Dialog>

      <ConfirmBarberLockModal
        open={showConfirmLockModal}
        onOpenChange={setShowConfirmLockModal}
        pendingConfirmProfs={pendingConfirmProfs}
        currentConfirmIdx={currentConfirmIdx}
        professionals={professionals}
        onReset={() => {
          setCurrentConfirmIdx(-1);
          setPendingConfirmProfs([]);
        }}
        onConfirmAnswer={async (locked: boolean) => {
          const currentProfId = pendingConfirmProfs[currentConfirmIdx];
          const newLocks = { ...confirmedLocks, [currentProfId]: locked };
          setConfirmedLocks(newLocks);

          const nextIdx = currentConfirmIdx + 1;
          if (nextIdx < pendingConfirmProfs.length) {
            setCurrentConfirmIdx(nextIdx);
          } else {
            setShowConfirmLockModal(false);
            setCurrentConfirmIdx(-1);
            setPendingConfirmProfs([]);
            if (pendingSubmitData) {
              const updatedItems = pendingSubmitData.items.map((item: any) => ({
                ...item,
                professional_lock: newLocks[item.barbero_id] ?? false,
              }));
              await executeSave({ ...pendingSubmitData, items: updatedItems });
            }
          }
        }}
      />

      <DepositWarningModal
        open={showDepositWarningModal}
        onOpenChange={setShowDepositWarningModal}
        isAnticipoRequiredDueToHistory={isAnticipoRequiredDueToHistory}
        isAnticipoRequiredDueToOpeningHour={isAnticipoRequiredDueToOpeningHour}
        openingHourTarget={openingHourTarget}
        openingHourPorcentaje={openingHourPorcentaje}
        montoMinimoThreshold={montoMinimoThreshold}
        unattendedCount={unattendedCount}
        currentTotal={currentTotal}
        penalizacionPorcentaje={penalizacionPorcentaje}
        anticipoPorcentajeDefecto={anticipoPorcentajeDefecto}
        depositAmountCalculated={depositAmountCalculated}
        effectiveDepositAmount={effectiveDepositAmount}
        clientName={selectedClient ? `${selectedClient.nombre || ''} ${selectedClient.apellido || ''}`.trim() : ''}
        onSendPaymentLink={async () => {
          setDepositPaid(false);
          setShowDepositWarningModal(false);
          if (pendingSaveData) {
            await proceedWithSubmission({ ...pendingSaveData, _openSendLinkModal: true }, false);
          }
        }}
        onLeavePending={async () => {
          setDepositPaid(false);
          setShowDepositWarningModal(false);
          if (pendingSaveData) {
            await proceedWithSubmission(pendingSaveData, false);
          }
        }}
        onExemptWithCode={async (exemptData) => {
          setDepositPaid(false);
          setShowDepositWarningModal(false);
          if (pendingSaveData) {
            await proceedWithSubmission({ ...pendingSaveData, _exemptWithCode: exemptData }, false);
          }
        }}
      />
    </>
  );

  if (isDialogChild) {
    return (
      <>
        {formContent}
        <SendConfirmationModal
          isOpen={isSendLinkModalOpen}
          onOpenChange={(open) => {
            setIsSendLinkModalOpen(open);
            if (!open) {
              setCreatedReservationForLink(null);
              if (onOpenChange) onOpenChange(false);
            }
          }}
          reservation={createdReservationForLink}
          forceAnticipoMode={true}
        />
      </>
    );
  }

  return (
    <>
      <Dialog open={isOpen && !isSendLinkModalOpen} onOpenChange={(open) => {
        if (isSendLinkModalOpen) return;
        onOpenChange && onOpenChange(open);
      }}>
        <DialogContent
          hideCloseButton={true}
          className="max-w-2xl max-h-[85dvh] sm:max-h-[88dvh] h-auto flex flex-col p-0 gap-0 rounded-2xl overflow-hidden shadow-[0_10px_30px_rgba(59,130,246,0.18)] border-2 border-blue-500 bg-background"
          onOpenAutoFocus={(e) => e.preventDefault()}
        >
          {formContent}
        </DialogContent>
      </Dialog>

      <SendConfirmationModal
        isOpen={isSendLinkModalOpen}
        onOpenChange={(open) => {
          setIsSendLinkModalOpen(open);
          if (!open) {
            setCreatedReservationForLink(null);
            if (onOpenChange) onOpenChange(false);
          }
        }}
        reservation={createdReservationForLink}
        forceAnticipoMode={true}
      />
    </>
  );
}
