
'use client';

import React, { useState, useMemo, useEffect, useRef, useCallback } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { PlusCircle, Search, Upload, Combine, Download, ChevronDown, AlertTriangle, Edit, ChevronLeft, ChevronRight, X, Calendar as CalendarIcon, User, UserPlus, Trash2, ArrowUpDown, ArrowUp, ArrowDown, Mail, MessageCircle, SlidersHorizontal, ShieldAlert, ShieldCheck, Filter, Loader2, Smartphone, Check } from "lucide-react";
import { validateAndConsumeAuthCode } from "@/lib/auth-code-validator";
import { isClientWithApp, isClientActiveInApp, getClientLastAppAccess, getClientAppInfo } from "@/lib/client-app-helper";
import { parseBirthMonthAndDay } from "@/lib/benefit-security";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { useFirestoreQuery } from "@/hooks/use-firestore";
import type { Client, Local, Reservation, Sale, Profesional } from "@/lib/types";
import { Skeleton } from "@/components/ui/skeleton";
import { Avatar, AvatarImage, AvatarFallback } from "@/components/ui/avatar";
import { cn } from "@/lib/utils";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import { NewClientForm } from "@/components/clients/new-client-form";
import { ClientDetailModal } from "@/components/clients/client-detail-modal";
import { NewReservationForm } from "@/components/reservations/new-reservation-form";
import { CombineClientsModal } from "@/components/clients/combine-clients-modal";
import { format, startOfDay, endOfDay, parseISO, getMonth, getYear, subMonths } from "date-fns";
import { es } from 'date-fns/locale';
import { DateRange } from 'react-day-picker';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { deleteDoc, doc, updateDoc, where, orderBy, limit, Timestamp, collection, query, getDocs } from "firebase/firestore";
import { useToast } from "@/hooks/use-toast";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Label } from "@/components/ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Calendar } from "@/components/ui/calendar";
import { UploadClientsModal } from "@/components/clients/upload-clients-modal";
import { useAuth } from "@/contexts/firebase-auth-context";
import { useLocal } from "@/contexts/local-context";
import { useDebounce } from "@/hooks/use-debounce";
import { useFeatures } from "@/hooks/use-features";
import Image from 'next/image';
import { logAuditAction } from '@/lib/audit-logger';

interface EmpresaSettings {
  receipt_logo_url?: string;
}

export const dynamic = 'force-dynamic';

const months = Array.from({ length: 12 }, (_, i) => ({
  value: i.toString(),
  label: format(new Date(2000, i, 1), 'LLLL', { locale: es })
}));

const currentCalendarYear = new Date().getFullYear();
const availableYears = Array.from({ length: 6 }, (_, i) => currentCalendarYear - i);


const FiltersSidebar = ({
  onApply,
  onReset,
  onClose,
  dateRange, setDateRange,
  localFilter, setLocalFilter,
  birthdayMonthFilter, setBirthdayMonthFilter,
  newClientsMonthFilter, setNewClientsMonthFilter,
  newClientsYearFilter, setNewClientsYearFilter,
  professionalFilter, setProfessionalFilter,
  inactiveTimeFilter, setInactiveTimeFilter,
  topSpentFilter, setTopSpentFilter,
  appFilter, setAppFilter,
  depositExemptionFilter, setDepositExemptionFilter,
  locales,
  professionals,
  isLoading,
  isLocalAdmin,
  logoUrl,
  empresaLoading
}: {
  onApply: () => void,
  onReset: () => void,
  onClose?: () => void,
  dateRange: DateRange | undefined,
  setDateRange: (range: DateRange | undefined) => void,
  localFilter: string,
  setLocalFilter: (val: string) => void,
  birthdayMonthFilter: string,
  setBirthdayMonthFilter: (val: string) => void,
  newClientsMonthFilter: string,
  setNewClientsMonthFilter: (val: string) => void,
  newClientsYearFilter: string,
  setNewClientsYearFilter: (val: string) => void,
  professionalFilter: string,
  setProfessionalFilter: (val: string) => void,
  inactiveTimeFilter: string,
  setInactiveTimeFilter: (val: string) => void,
  topSpentFilter: string,
  appFilter: string,
  setAppFilter: (val: string) => void,
  depositExemptionFilter: string,
  setDepositExemptionFilter: (val: string) => void,
  setTopSpentFilter: (val: string) => void,
  locales: Local[],
  professionals: Profesional[],
  isLoading: boolean,
  isLocalAdmin: boolean,
  logoUrl?: string,
  empresaLoading: boolean
}) => {

  return (
    <div className="space-y-3 flex flex-col h-full text-xs">
      <div className="flex items-center justify-between pb-2 border-b border-border/50 text-foreground font-semibold">
        <div className="flex items-center gap-2">
          <SlidersHorizontal className="h-4 w-4 text-slate-400 shrink-0" />
          <span className="text-sm">Filtros avanzados</span>
        </div>
        {onClose && (
          <button
            type="button"
            onClick={onClose}
            className="h-6 w-6 flex items-center justify-center rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-white hover:bg-muted/40 transition-colors"
            title="Ocultar filtros"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        )}
      </div>

      <div className="space-y-2.5">
        <div className="space-y-1">
          <Label className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider">Periodo de consumo</Label>
          <Popover>
            <PopoverTrigger asChild>
              <Button variant={"outline"} className="w-full justify-start text-left font-normal h-8 text-xs px-2.5">
                <CalendarIcon className="mr-2 h-3.5 w-3.5 text-slate-400 shrink-0" />
                <span className="flex-grow truncate">
                  {dateRange?.from ? (
                    dateRange.to ? (
                      <>{format(dateRange.from, "dd/MM/yy", { locale: es })} - {format(dateRange.to, "dd/MM/yy", { locale: es })}</>
                    ) : (
                      format(dateRange.from, "dd/MM/yy", { locale: es })
                    )
                  ) : (
                    <span className="text-muted-foreground">Desde / hasta</span>
                  )}
                </span>
                {dateRange && (
                  <X className="ml-1 h-3.5 w-3.5 text-muted-foreground hover:text-foreground shrink-0" onClick={(e) => { e.stopPropagation(); setDateRange(undefined); }} />
                )}
              </Button>
            </PopoverTrigger>
            <PopoverContent className="w-auto p-0" align="start">
              <Calendar initialFocus mode="range" defaultMonth={dateRange?.from} selected={dateRange} onSelect={setDateRange} numberOfMonths={1} locale={es} />
            </PopoverContent>
          </Popover>
        </div>

        <div className="space-y-1">
          <Label className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider">Clientes nuevos</Label>
          <div className="grid grid-cols-2 gap-1.5">
            <Select value={newClientsMonthFilter} onValueChange={setNewClientsMonthFilter} disabled={isLoading}>
              <SelectTrigger className="w-full h-8 text-xs px-2"><SelectValue placeholder="Mes" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="todos">Todos los meses</SelectItem>
                {months.map((m) => <SelectItem key={m.value} value={m.value}>{m.label}</SelectItem>)}
              </SelectContent>
            </Select>
            <Select value={newClientsYearFilter} onValueChange={setNewClientsYearFilter} disabled={isLoading}>
              <SelectTrigger className="w-full h-8 text-xs px-2"><SelectValue placeholder="Año" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="todos">Todos los años</SelectItem>
                {availableYears.map((year) => (
                  <SelectItem key={year} value={year.toString()}>{year}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>

        <div className="space-y-1">
          <Label className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider">Mejores clientes</Label>
          <Select value={topSpentFilter} onValueChange={setTopSpentFilter} disabled={isLoading}>
            <SelectTrigger className="h-8 text-xs"><SelectValue placeholder="Seleccione..." /></SelectTrigger>
            <SelectContent>
              <SelectItem value="todos">Todos los clientes</SelectItem>
              <SelectItem value="top10">Top 10 que más consumen</SelectItem>
              <SelectItem value="top25">Top 25 que más consumen</SelectItem>
              <SelectItem value="top50">Top 50 que más consumen</SelectItem>
              <SelectItem value="min500">Consumo mayor a $500</SelectItem>
              <SelectItem value="min1000">Consumo mayor a $1,000</SelectItem>
              <SelectItem value="min2000">Consumo mayor a $2,000</SelectItem>
              <SelectItem value="min5000">Consumo mayor a $5,000</SelectItem>
            </SelectContent>
          </Select>
        </div>

        <div className="space-y-1">
          <Label className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider flex items-center gap-1.5">
            <ShieldCheck className="h-3 w-3 text-[#C5A880]" />
            <span>Anticipo / Confianza</span>
          </Label>
          <Select value={depositExemptionFilter} onValueChange={setDepositExemptionFilter} disabled={isLoading}>
            <SelectTrigger className="h-8 text-xs"><SelectValue placeholder="Seleccione..." /></SelectTrigger>
            <SelectContent>
              <SelectItem value="todos">Todos los clientes</SelectItem>
              <SelectItem value="candidatos">Sugeridos (5+ asistencias y 0 faltas)</SelectItem>
              <SelectItem value="exentos">★ Exentos de anticipo activos</SelectItem>
              <SelectItem value="penalizados">Con 2+ inasistencias (Penalizados)</SelectItem>
            </SelectContent>
          </Select>
        </div>

        <div className="space-y-1">
          <Label className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider flex items-center gap-1.5">
            <Smartphone className="h-3 w-3 text-slate-400" />
            <span>App Móvil</span>
          </Label>
          <Select value={appFilter} onValueChange={setAppFilter} disabled={isLoading}>
            <SelectTrigger className="h-8 text-xs"><SelectValue placeholder="Seleccione..." /></SelectTrigger>
            <SelectContent>
              <SelectItem value="todos">Todos los clientes</SelectItem>
              <SelectItem value="con_app">Solo con App móvil</SelectItem>
              <SelectItem value="activos_30d">App activa (últimos 30 días)</SelectItem>
              <SelectItem value="sin_app">Sin App móvil</SelectItem>
            </SelectContent>
          </Select>
        </div>

        <div className="space-y-1">
          <Label className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider">Tiempo sin visita</Label>
          <Select value={inactiveTimeFilter} onValueChange={setInactiveTimeFilter} disabled={isLoading}>
            <SelectTrigger className="h-8 text-xs"><SelectValue placeholder="Seleccione..." /></SelectTrigger>
            <SelectContent>
              <SelectItem value="todos">Todos</SelectItem>
              <SelectItem value="2">Más de 2 meses</SelectItem>
              <SelectItem value="3">Más de 3 meses</SelectItem>
              <SelectItem value="4">Más de 4 meses</SelectItem>
              <SelectItem value="6">Más de 6 meses</SelectItem>
              <SelectItem value="12">Más de 1 año</SelectItem>
            </SelectContent>
          </Select>
        </div>

        <div className="space-y-1">
          <Label className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider">Mes de cumpleaños</Label>
          <Select value={birthdayMonthFilter} onValueChange={setBirthdayMonthFilter} disabled={isLoading}>
            <SelectTrigger className="h-8 text-xs"><SelectValue placeholder="Seleccione un mes" /></SelectTrigger>
            <SelectContent>
              <SelectItem value="todos">Todos los meses</SelectItem>
              {months.map((m) => <SelectItem key={m.value} value={m.value}>{m.label}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>

        <div className="space-y-1">
          <Label className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider">Local / Sede</Label>
          <Select value={localFilter} onValueChange={setLocalFilter} disabled={isLoading || isLocalAdmin}>
            <SelectTrigger className="h-8 text-xs"><SelectValue placeholder="Seleccione..." /></SelectTrigger>
            <SelectContent>
              {!isLocalAdmin && <SelectItem value="todos">Todos los locales</SelectItem>}
              {locales.map((l: Local) => <SelectItem key={l.id} value={l.id}>{l.name}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>

        <div className="space-y-1">
          <Label className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider">Profesional</Label>
          <Select value={professionalFilter} onValueChange={setProfessionalFilter} disabled={isLoading}>
            <SelectTrigger className="h-8 text-xs"><SelectValue placeholder="Seleccione..." /></SelectTrigger>
            <SelectContent>
              <SelectItem value="todos">Todos</SelectItem>
              {professionals.map((p) => <SelectItem key={p.id} value={p.id}>{p.name}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
      </div>

      <div className="space-y-1.5 pt-2 border-t border-border/50">
        <Button
          className="btn-vatos-alfa w-full h-8 rounded-xl text-xs font-bold text-white tracking-wide shadow-sm"
          onClick={onApply}
          disabled={isLoading}
        >
          {isLoading ? (
            <span className="flex items-center justify-center gap-1.5">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              <span>Buscando...</span>
            </span>
          ) : (
            <span className="flex items-center justify-center gap-1.5">
              <Search className="h-3.5 w-3.5" />
              <span>Buscar</span>
            </span>
          )}
        </Button>
        <Button
          variant="ghost"
          className="w-full h-7 text-xs text-muted-foreground hover:text-foreground"
          onClick={onReset}
          disabled={isLoading}
        >
          Restablecer filtros
        </Button>
      </div>

      {logoUrl && !empresaLoading && (
        <div className="mt-auto pt-3 flex justify-center pb-1 opacity-70 hover:opacity-100 transition-opacity">
          <Image src={logoUrl} alt="Logo" width={120} height={50} className="max-h-10 w-auto object-contain" />
        </div>
      )}
    </div>
  );
}

const ClientSearchBar = React.memo(function ClientSearchBar({
  onSearch,
}: {
  onSearch: (term: string) => void;
}) {
  const [localValue, setLocalValue] = useState('');
  const debounceTimerRef = useRef<NodeJS.Timeout | null>(null);

  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const val = e.target.value;
    setLocalValue(val);

    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
    }

    debounceTimerRef.current = setTimeout(() => {
      onSearch(val);
    }, 250);
  };

  const handleClear = () => {
    setLocalValue('');
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
    }
    onSearch('');
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
      }
      onSearch(localValue);
    }
  };

  return (
    <div className="relative flex-1">
      <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
      <Input
        placeholder="Busca por nombre, apellido, email, teléfono o número de cliente"
        className="pl-10 pr-10 h-10"
        value={localValue}
        onChange={handleChange}
        onKeyDown={handleKeyDown}
        autoComplete="off"
        autoCorrect="off"
        autoCapitalize="off"
        spellCheck={false}
        name="client_search_query"
      />
      {localValue && (
        <button
          type="button"
          onClick={handleClear}
          className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground p-1 rounded-sm focus:outline-none"
        >
          <X className="h-4 w-4" />
        </button>
      )}
    </div>
  );
});

export default function ClientsPage() {
  const { user, db } = useAuth();
  const { selectedLocalId } = useLocal();
  const router = useRouter();
  const { toast } = useToast();

  const canSeeClientes = useMemo(() => {
    if (!user) return false;
    if (user.role === 'Administrador general') return true;
    return user.permissions?.includes('ver_clientes') ?? false;
  }, [user]);

  useEffect(() => {
    if (user && !canSeeClientes) {
      toast({
        variant: 'destructive',
        title: 'Acceso no autorizado',
        description: 'No tienes permisos para ver la sección de clientes.'
      });
      router.replace('/agenda');
    }
  }, [user, canSeeClientes, router, toast]);

  const { enableMarketing } = useFeatures();
  const [searchTerm, setSearchTerm] = useState('');
  const handleSearchChange = useCallback((term: string) => {
    setSearchTerm(term);
  }, []);
  const [isClientModalOpen, setIsClientModalOpen] = useState(false);
  const [editingClient, setEditingClient] = useState<Client | null>(null);
  const [isReservationModalOpen, setIsReservationModalOpen] = useState(false);
  const [reservationInitialData, setReservationInitialData] = useState<any>(null);
  const [isDetailModalOpen, setIsDetailModalOpen] = useState(false);
  const [isCombineModalOpen, setIsCombineModalOpen] = useState(false);
  const [isUploadModalOpen, setIsUploadModalOpen] = useState(false);
  const [selectedClient, setSelectedClient] = useState<Client | null>(null);
  const [clientToDelete, setClientToDelete] = useState<Client | null>(null);
  const [deleteConfirmationText, setDeleteConfirmationText] = useState('');
  const [isDownloadModalOpen, setIsDownloadModalOpen] = useState(false);
  const [isDownloading, setIsDownloading] = useState(false);
  const [showMobileFilters, setShowMobileFilters] = useState(false);
  const [showDesktopSidebar, setShowDesktopSidebar] = useState(true);
  const [authCode, setAuthCode] = useState('');
  const [currentPage, setCurrentPage] = useState(1);
  const [itemsPerPage, setItemsPerPage] = useState(10);

  type SortField = 'numero_cliente' | 'nombre' | 'apellido' | 'creado_en' | 'ultima_visita' | 'gasto_total' | 'app' | null;
  type SortDirection = 'asc' | 'desc';
  const [sortField, setSortField] = useState<SortField>(null);
  const [sortDirection, setSortDirection] = useState<SortDirection>('asc');

  const [dateRange, setDateRange] = useState<DateRange | undefined>(undefined);
  const [localFilter, setLocalFilter] = useState('todos');
  const [birthdayMonthFilter, setBirthdayMonthFilter] = useState('todos');
  const [newClientsMonthFilter, setNewClientsMonthFilter] = useState('todos');
  const [newClientsYearFilter, setNewClientsYearFilter] = useState('todos');
  const [professionalFilter, setProfessionalFilter] = useState('todos');
  const [inactiveTimeFilter, setInactiveTimeFilter] = useState('todos');
  const [topSpentFilter, setTopSpentFilter] = useState('todos');
  const [appFilter, setAppFilter] = useState('todos');
  const [depositExemptionFilter, setDepositExemptionFilter] = useState('todos');

  const [activeFilters, setActiveFilters] = useState({
    dateRange: dateRange,
    local: 'todos',
    birthdayMonth: 'todos',
    newClientsMonth: 'todos',
    newClientsYear: 'todos',
    professional: 'todos',
    inactiveTime: 'todos',
    topSpent: 'todos',
    app: 'todos',
    depositExemption: 'todos'
  });

  const [queryKey, setQueryKey] = useState(0);

  const { data: clients, loading: clientsLoading } = useFirestoreQuery<Client>('clientes');
  const { data: locales, loading: localesLoading } = useFirestoreQuery<Local>('locales');
  const { data: professionals, loading: professionalsLoading } = useFirestoreQuery<Profesional>('profesionales');
  const { data: empresaData, loading: empresaLoading } = useFirestoreQuery<EmpresaSettings>('empresa', 'main', where('__name__', '==', 'main'));
  const logoUrl = empresaData?.[0]?.receipt_logo_url;

  const historyQueryConstraints = useMemo(() => {
    const constraints = [];
    if (activeFilters.dateRange?.from) {
      constraints.push(where('fecha_hora_venta', '>=', Timestamp.fromDate(startOfDay(activeFilters.dateRange.from))));
      if (activeFilters.dateRange?.to) {
        constraints.push(where('fecha_hora_venta', '<=', Timestamp.fromDate(endOfDay(activeFilters.dateRange.to))));
      }
      constraints.push(orderBy('fecha_hora_venta', 'desc'));
      constraints.push(limit(1000));
    } else {
      const ninetyDaysAgo = subMonths(new Date(), 3);
      constraints.push(where('fecha_hora_venta', '>=', Timestamp.fromDate(startOfDay(ninetyDaysAgo))));
      constraints.push(orderBy('fecha_hora_venta', 'desc'));
      constraints.push(limit(600));
    }
    return constraints;
  }, [activeFilters.dateRange]);

  const { data: sales, loading: salesLoading } = useFirestoreQuery<Sale>('ventas', 'clients-sales-recent', ...historyQueryConstraints);

  // LAZY LOAD STATE: Store history only when needed
  const [historicalSales, setHistoricalSales] = useState<Sale[]>([]);
  const [historicalReservations, setHistoricalReservations] = useState<Reservation[]>([]);
  const [isHistoryLoading, setIsHistoryLoading] = useState(false);
  const [hasLoadedHistory, setHasLoadedHistory] = useState(false);

  // ON-DEMAND SEARCH ENRICHMENT: Cuando el usuario busca un cliente específico, consulta su historial completo
  // (solo para los resultados filtrados, máx. 12, con caché en sesión para optimizar costos de Firestore)
  const [enrichedClientStats, setEnrichedClientStats] = useState<
    Record<string, { lastVisit: Date | null; totalSpent: number; sales: Sale[]; attended: number; noShows: number }>
  >({});
  const fetchedEnrichedIdsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    fetchedEnrichedIdsRef.current.clear();
    setEnrichedClientStats({});
  }, [queryKey]);

  const parseStoredVisitDate = useCallback((raw: any): Date | null => {
    if (!raw) return null;
    if (raw instanceof Date) return isNaN(raw.getTime()) ? null : raw;
    if (raw instanceof Timestamp) return raw.toDate();
    if (typeof raw?.seconds === 'number') return new Date(raw.seconds * 1000);
    if (typeof raw === 'string' && raw.trim()) {
      const trimmed = raw.trim();
      const parsed = /^\d{4}-\d{2}-\d{2}$/.test(trimmed)
        ? parseISO(`${trimmed}T12:00:00`)
        : parseISO(trimmed);
      return isNaN(parsed.getTime()) ? null : parsed;
    }
    return null;
  }, []);

  const isValidSpendSale = useCallback((sale: any): boolean => {
    if (!sale) return false;
    if (['Pendiente', 'Anulado', 'Cancelado'].includes(String(sale.pago_estado || ''))) return false;
    if (['cancelada', 'cancelled'].includes(String(sale.estado_venta || sale.status || '').toLowerCase())) return false;
    if (sale.absorbed_in_sale_id) return false;
    if (sale.tipo_venta === 'recarga_monedero' || String(sale.id || '').startsWith('topup_')) return false;
    return true;
  }, []);

  const getSaleRealAmount = useCallback((sale: any): number => {
    const walletUsed = Number(sale.pago_monedero || sale.detalle_pago_combinado?.monedero || 0);
    if (sale.monto_pagado_real !== undefined && sale.monto_pagado_real !== null) {
      return Number(sale.monto_pagado_real) + walletUsed;
    }
    return Number(sale.total) || 0;
  }, []);

  // Precargar reservas recientes (últimos 90 días) para enriquecer la fecha de última visita sin descargar toda la colección histórica
  useEffect(() => {
    if (!db) return;
    let isCancelled = false;
    const cutoffStr = format(subMonths(new Date(), 3), 'yyyy-MM-dd');
    const recentResQuery = query(
      collection(db, 'reservas'),
      where('fecha', '>=', cutoffStr),
      orderBy('fecha', 'desc'),
      limit(600)
    );
    getDocs(recentResQuery)
      .then(snap => {
        if (isCancelled) return;
        const resList = snap.docs.map(doc => ({ id: doc.id, ...doc.data() } as Reservation));
        setHistoricalReservations(resList);
      })
      .catch(err => {
        console.warn("No se pudieron precargar reservas para última visita:", err);
      });
    return () => { isCancelled = true; };
  }, [db]);

  const clientLastVisitMap = useMemo(() => {
    const map = new Map<string, Date>();
    const salesSource = hasLoadedHistory ? historicalSales : sales;
    const reservationsSource = historicalReservations;

    // 1. Base ligera sin lecturas extra: leer fecha guardada en cada ficha de cliente
    clients.forEach(c => {
      const storedDate =
        parseStoredVisitDate((c as any).ultima_visita) ||
        parseStoredVisitDate((c as any).ultima_visita_fecha) ||
        parseStoredVisitDate((c as any).ultimo_corte);
      if (storedDate) {
        map.set(c.id, storedDate);
      }
    });

    // 2. Superponer ventas recientes (ventana ligera de 600 o historial cargado)
    if (salesSource && salesSource.length > 0) {
      salesSource.forEach(s => {
        const clientId = s.cliente_id;
        if (!clientId || !isValidSpendSale(s)) return;

        const saleDate = parseStoredVisitDate(s.fecha_hora_venta);
        if (saleDate) {
          const currentLast = map.get(clientId);
          if (!currentLast || saleDate > currentLast) {
            map.set(clientId, saleDate);
          }
        }
      });
    }

    // 3. Superponer reservas asistidas/pagadas recientes
    if (reservationsSource && reservationsSource.length > 0) {
      reservationsSource.forEach(r => {
        const clientId = r.cliente_id;
        if (!clientId) return;
        if (r.estado !== 'Asiste' && r.estado !== 'Pagado' && r.pago_estado !== 'Pagado') return;

        const resDate = parseStoredVisitDate(r.fecha);
        if (resDate) {
          const currentLast = map.get(clientId);
          if (!currentLast || resDate > currentLast) {
            map.set(clientId, resDate);
          }
        }
      });
    }

    // 4. Superponer historial exacto consultado bajo demanda al buscar un cliente específico
    Object.entries(enrichedClientStats).forEach(([cid, stats]) => {
      if (stats.lastVisit) {
        map.set(cid, stats.lastVisit);
      }
    });

    return map;
  }, [clients, sales, historicalSales, historicalReservations, hasLoadedHistory, enrichedClientStats, parseStoredVisitDate, isValidSpendSale]);

  const appClientIdsFromReservations = useMemo(() => {
    const set = new Set<string>();
    if (historicalReservations && historicalReservations.length > 0) {
      historicalReservations.forEach(r => {
        const canal = String(r.canal || r.canal_reserva || '').toLowerCase();
        const origen = String(r.origen || '').toLowerCase();
        const notas = String(r.notas || '').toLowerCase();
        if (canal.includes('app') || canal.includes('mobile') || origen.includes('app') || origen.includes('mobile') || notas.includes('app vatos alfa')) {
          if (r.cliente_id) set.add(r.cliente_id);
        }
      });
    }
    return set;
  }, [historicalReservations]);

  const clientSpentMap = useMemo(() => {
    const map = new Map<string, number>();
    const salesSource = hasLoadedHistory ? historicalSales : sales;

    // 1. Inicializar con gasto_total / consumo_total guardado en el cliente (si no hay filtro de rango de fechas)
    clients.forEach(c => {
      if (activeFilters.dateRange) {
        map.set(c.id, 0);
      } else {
        const stored = typeof c.gasto_total === 'number'
          ? c.gasto_total
          : (typeof (c as any).consumo_total === 'number' ? Number((c as any).consumo_total) : 0);
        map.set(c.id, stored);
      }
    });

    // 2. Sumar ventas de la ventana activa
    if (salesSource && salesSource.length > 0) {
      const salesSum = new Map<string, number>();
      salesSource.forEach(sale => {
        const clientId = sale.cliente_id;
        if (!clientId || !isValidSpendSale(sale)) return;

        if (activeFilters.dateRange) {
          const saleDate = parseStoredVisitDate(sale.fecha_hora_venta);
          if (saleDate) {
            if (activeFilters.dateRange.from && saleDate < startOfDay(activeFilters.dateRange.from)) return;
            if (activeFilters.dateRange.to && saleDate > endOfDay(activeFilters.dateRange.to)) return;
          }
        }

        const amount = getSaleRealAmount(sale);
        salesSum.set(clientId, (salesSum.get(clientId) || 0) + amount);
      });

      salesSum.forEach((amt, clientId) => {
        if (activeFilters.dateRange || hasLoadedHistory) {
          map.set(clientId, amt);
        } else {
          // Ventana parcial (últimas 600 ventas): nunca degradar un gasto histórico mayor guardado en la ficha
          map.set(clientId, Math.max(map.get(clientId) || 0, amt));
        }
      });
    }

    // 3. Superponer consumo exacto de clientes buscados bajo demanda
    Object.entries(enrichedClientStats).forEach(([cid, stats]) => {
      if (activeFilters.dateRange) {
        const periodSum = stats.sales.reduce((acc, sale) => {
          const saleDate = parseStoredVisitDate(sale.fecha_hora_venta);
          if (saleDate) {
            if (activeFilters.dateRange?.from && saleDate < startOfDay(activeFilters.dateRange.from)) return acc;
            if (activeFilters.dateRange?.to && saleDate > endOfDay(activeFilters.dateRange.to)) return acc;
          }
          return acc + getSaleRealAmount(sale);
        }, 0);
        map.set(cid, periodSum);
      } else {
        map.set(cid, stats.totalSpent);
      }
    });

    return map;
  }, [clients, sales, historicalSales, hasLoadedHistory, activeFilters.dateRange, enrichedClientStats, isValidSpendSale, getSaleRealAmount, parseStoredVisitDate]);

  const isLoading = clientsLoading || localesLoading || professionalsLoading || isHistoryLoading;

  const canViewPhone = useMemo(() => {
    if (user?.role === 'Administrador general' || user?.role === 'Administrador local') return true;
    return user?.permissions?.includes('ver_numero_telefono');
  }, [user]);

  const canEditClient = useMemo(() => {
    if (user?.role === 'Administrador general' || user?.role === 'Administrador local') return true;
    return Boolean(user?.permissions?.includes('editar_clientes'));
  }, [user]);

  const canManageExemption = useMemo(() => {
    return user?.role === 'Administrador general' || user?.role === 'Administrador local';
  }, [user]);

  const clientAttendanceStatsMap = useMemo(() => {
    const map = new Map<string, { asistidas: number; noAsistidas: number; isExempt: boolean; isCandidate: boolean; isPenalized: boolean }>();
    const attendedByClient = new Map<string, number>();
    const noShowByClient = new Map<string, number>();

    historicalReservations.forEach((r) => {
      if (!r.cliente_id) return;
      if (r.estado === 'Asiste' || r.estado === 'Pagado' || r.pago_estado === 'Pagado') {
        attendedByClient.set(r.cliente_id, (attendedByClient.get(r.cliente_id) || 0) + 1);
      } else if (r.estado === 'No asiste') {
        noShowByClient.set(r.cliente_id, (noShowByClient.get(r.cliente_id) || 0) + 1);
      }
    });

    clients.forEach((c) => {
      const enriched = enrichedClientStats[c.id];
      const asistidas = enriched
        ? Math.max(Number(c.citas_asistidas) || 0, enriched.attended)
        : Math.max(Number(c.citas_asistidas) || 0, attendedByClient.get(c.id) || 0);
      const noAsistidas = enriched
        ? Math.max(Number(c.citas_no_asistidas) || 0, enriched.noShows)
        : Math.max(Number(c.citas_no_asistidas) || 0, noShowByClient.get(c.id) || 0);
      const isExempt = Boolean(c.exento_anticipo === true && (Number(c.faltas_desde_exencion) || 0) < 2);
      const isCandidate = !isExempt && asistidas >= 5 && noAsistidas === 0;
      const isPenalized = !isExempt && noAsistidas >= 2;
      map.set(c.id, { asistidas, noAsistidas, isExempt, isCandidate, isPenalized });
    });

    return map;
  }, [clients, historicalReservations, enrichedClientStats]);

  const exemptionCounts = useMemo(() => {
    let exemptCount = 0;
    let candidateCount = 0;
    clientAttendanceStatsMap.forEach((st) => {
      if (st.isExempt) exemptCount++;
      if (st.isCandidate) candidateCount++;
    });
    return { exemptCount, candidateCount };
  }, [clientAttendanceStatsMap]);

  const handleToggleClientExemption = async (client: Client) => {
    if (!db || !canManageExemption) return;
    const currentlyExempt = Boolean(client.exento_anticipo === true && (Number(client.faltas_desde_exencion) || 0) < 2);
    const nextExempt = !currentlyExempt;
    const adminName = user?.displayName || user?.email || 'Administración';

    try {
      const clientRef = doc(db, 'clientes', client.id);
      if (nextExempt) {
        await updateDoc(clientRef, {
          exento_anticipo: true,
          faltas_desde_exencion: 0,
          exento_anticipo_por: adminName,
          exento_anticipo_fecha: new Date().toISOString(),
          exento_anticipo_motivo: 'Marcado como Exento de Anticipo desde Base de Clientes',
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
        details: `${nextExempt ? 'Se marcó como EXENTO DE ANTICIPO' : 'Se retiró la exención de anticipo'} al cliente ${client.nombre} ${client.apellido || ''} (#${client.numero_cliente || client.id.slice(0, 6)}).`,
        userId: user?.uid || 'unknown',
        userName: adminName,
        userRole: user?.role,
        severity: 'info',
        localId: user?.local_id || 'default',
      });

      toast({
        title: nextExempt ? '★ Cliente Exento de Anticipo' : 'Exención Desactivada',
        description: nextExempt
          ? `${client.nombre} ${client.apellido || ''} ya no requerirá anticipo en ninguna cita (se revoca automáticamente si acumula 2 faltas).`
          : `${client.nombre} ${client.apellido || ''} volverá a regirse por las reglas estándar de anticipo.`,
      });

      setQueryKey((prev) => prev + 1);
    } catch (error) {
      console.error('Error toggling client exemption:', error);
      toast({
        variant: 'destructive',
        title: 'Error',
        description: 'No se pudo actualizar el estado de exención del cliente.',
      });
    }
  };

  useEffect(() => {
    if (user?.local_id) {
      setLocalFilter(user.local_id);
      setActiveFilters(prev => ({ ...prev, local: user.local_id! }));
    }
  }, [user]);

  const handleApplyFilters = async () => {
    if (!db) return;

    // Check if we need historical data for the selected filters
    const needsHistory =
      inactiveTimeFilter !== 'todos' ||
      professionalFilter !== 'todos' ||
      localFilter !== 'todos' ||
      topSpentFilter !== 'todos' ||
      dateRange !== undefined;

    if (needsHistory && !hasLoadedHistory) {
      setIsHistoryLoading(true);
      toast({ title: "Cargando historial...", description: "Obteniendo datos para filtros avanzados." });

      try {
        // Evitar full-collection scans: acotar por rango de fechas, sucursal o últimos 2,500 registros recientes
        const salesHistoryConstraints: any[] = [];
        const reservationsHistoryConstraints: any[] = [];

        if (dateRange?.from) {
          salesHistoryConstraints.push(where('fecha_hora_venta', '>=', Timestamp.fromDate(startOfDay(dateRange.from))));
          reservationsHistoryConstraints.push(where('fecha', '>=', format(dateRange.from, 'yyyy-MM-dd')));
          if (dateRange?.to) {
            salesHistoryConstraints.push(where('fecha_hora_venta', '<=', Timestamp.fromDate(endOfDay(dateRange.to))));
            reservationsHistoryConstraints.push(where('fecha', '<=', format(dateRange.to, 'yyyy-MM-dd')));
          }
          salesHistoryConstraints.push(limit(2500));
          reservationsHistoryConstraints.push(limit(2500));
        } else if (
          localFilter !== 'todos' &&
          inactiveTimeFilter === 'todos' &&
          topSpentFilter === 'todos'
        ) {
          salesHistoryConstraints.push(where('local_id', '==', localFilter), limit(2000));
          if (professionalFilter !== 'todos') {
            reservationsHistoryConstraints.push(where('local_id', '==', localFilter), limit(2000));
          }
        } else {
          salesHistoryConstraints.push(orderBy('fecha_hora_venta', 'desc'), limit(2500));
          if (professionalFilter !== 'todos' || inactiveTimeFilter !== 'todos') {
            reservationsHistoryConstraints.push(orderBy('fecha', 'desc'), limit(2500));
          }
        }

        const [salesSnap, reservationsSnap] = await Promise.all([
          getDocs(query(collection(db, 'ventas'), ...salesHistoryConstraints)),
          reservationsHistoryConstraints.length > 0
            ? getDocs(query(collection(db, 'reservas'), ...reservationsHistoryConstraints))
            : Promise.resolve(null),
        ]);

        const salesData = salesSnap.docs.map(doc => ({ id: doc.id, ...doc.data() } as Sale));
        const reservationsData = reservationsSnap
          ? reservationsSnap.docs.map(doc => ({ id: doc.id, ...doc.data() } as Reservation))
          : historicalReservations;

        setHistoricalSales(salesData);
        if (reservationsSnap) setHistoricalReservations(reservationsData);
        setHasLoadedHistory(true);
      } catch (error) {
        console.error("Error loading history for filters:", error);
        toast({
          variant: "destructive",
          title: "Error al cargar filtros",
          description: "No se pudo obtener el historial completo."
        });
      } finally {
        setIsHistoryLoading(false);
      }
    }

    if (topSpentFilter !== 'todos') {
      setSortField('gasto_total');
      setSortDirection('desc');
    } else if (appFilter === 'con_app' && !sortField) {
      setSortField('app');
      setSortDirection('desc');
    } else if ((newClientsMonthFilter !== 'todos' || newClientsYearFilter !== 'todos') && !sortField) {
      setSortField('creado_en');
      setSortDirection('desc');
    }

    setActiveFilters({
      dateRange,
      local: localFilter,
      birthdayMonth: birthdayMonthFilter,
      newClientsMonth: newClientsMonthFilter,
      newClientsYear: newClientsYearFilter,
      professional: professionalFilter,
      inactiveTime: inactiveTimeFilter,
      topSpent: topSpentFilter,
      app: appFilter,
      depositExemption: depositExemptionFilter
    });
    setCurrentPage(1);
    toast({ title: "Filtros aplicados" });
  };

  const handleResetFilters = () => {
    setDateRange(undefined);
    setLocalFilter(user?.local_id || 'todos');
    setBirthdayMonthFilter('todos');
    setNewClientsMonthFilter('todos');
    setNewClientsYearFilter('todos');
    setProfessionalFilter('todos');
    setInactiveTimeFilter('todos');
    setTopSpentFilter('todos');
    setAppFilter('todos');
    setDepositExemptionFilter('todos');
    setSortField(null);
    setSortDirection('asc');
    setActiveFilters({
      dateRange: undefined,
      local: user?.local_id || 'todos',
      birthdayMonth: 'todos',
      newClientsMonth: 'todos',
      newClientsYear: 'todos',
      professional: 'todos',
      inactiveTime: 'todos',
      topSpent: 'todos',
      app: 'todos',
      depositExemption: 'todos'
    });
    setCurrentPage(1);
    setQueryKey(prev => prev + 1);
    toast({ title: "Filtros restablecidos" });
  };

  const totalClientsWithApp = useMemo(() => {
    return clients.filter(c => isClientWithApp(c, appClientIdsFromReservations)).length;
  }, [clients, appClientIdsFromReservations]);

  const filteredClients = useMemo(() => {
    let filtered = [...clients];

    const hasAdvancedFilters =
      activeFilters.local !== 'todos' ||
      activeFilters.dateRange !== undefined ||
      activeFilters.birthdayMonth !== 'todos' ||
      activeFilters.newClientsMonth !== 'todos' ||
      activeFilters.newClientsYear !== 'todos' ||
      activeFilters.professional !== 'todos' ||
      activeFilters.inactiveTime !== 'todos' ||
      activeFilters.topSpent !== 'todos' ||
      activeFilters.app !== 'todos' ||
      activeFilters.depositExemption !== 'todos';

    if (hasAdvancedFilters) {
      // Filter by Inactive Time
      if (activeFilters.inactiveTime !== 'todos') {
        const monthsInactive = parseInt(activeFilters.inactiveTime, 10);
        const thresholdDate = subMonths(new Date(), monthsInactive);

        if (hasLoadedHistory) {
          filtered = filtered.filter(client => {
            const lastVisit = clientLastVisitMap.get(client.id);

            if (lastVisit) {
              return lastVisit < thresholdDate;
            } else {
              // If never visited, check creation date
              let createdDate: Date = new Date();
              if (client.creado_en instanceof Timestamp) {
                createdDate = client.creado_en.toDate();
              } else if ((client.creado_en as any)?.seconds) {
                createdDate = new Date((client.creado_en as any).seconds * 1000);
              }
              return createdDate < thresholdDate;
            }
          });
        }
      }

      if (activeFilters.local !== 'todos' || activeFilters.professional !== 'todos' || activeFilters.dateRange) {
        const clientIdsFromHistory = new Set<string>();

        const salesToCheck = hasLoadedHistory ? historicalSales : sales;

        // Optimization: Use Sets for faster lookup if list is large
        salesToCheck.forEach(s => {
          if (activeFilters.local !== 'todos' && s.local_id !== activeFilters.local) return;

          if (activeFilters.dateRange && hasLoadedHistory) {
            let saleDate: Date | null = null;
            if (s.fecha_hora_venta instanceof Timestamp) saleDate = s.fecha_hora_venta.toDate();
            else if ((s.fecha_hora_venta as any)?.seconds) saleDate = new Date((s.fecha_hora_venta as any).seconds * 1000);
            else if (typeof s.fecha_hora_venta === 'string') saleDate = parseISO(s.fecha_hora_venta);

            if (saleDate) {
              if (activeFilters.dateRange.from && saleDate < activeFilters.dateRange.from) return;
              if (activeFilters.dateRange.to && saleDate > endOfDay(activeFilters.dateRange.to)) return;
            }
          }

          let matchesProfessional = true;
          if (activeFilters.professional !== 'todos') {
            matchesProfessional = s.items?.some(item => item.barbero_id === activeFilters.professional) || false;
          }

          if (matchesProfessional && s.cliente_id) {
            clientIdsFromHistory.add(s.cliente_id);
          }
        });

        if (activeFilters.professional !== 'todos' && hasLoadedHistory) {
          historicalReservations.forEach(r => {
            if (r.estado === 'Cancelado') return;
            if (activeFilters.local !== 'todos' && r.local_id !== activeFilters.local) return;
            // Date logic optimization
            if (activeFilters.dateRange) {
              const resDate = typeof r.fecha === 'string' ? parseISO(r.fecha) : new Date();
              if (activeFilters.dateRange.from && resDate < activeFilters.dateRange.from) return;
              if (activeFilters.dateRange.to && resDate > endOfDay(activeFilters.dateRange.to)) return;
            }

            const matchesProf = r.items?.some(i => i.barbero_id === activeFilters.professional) || r.barbero_id === activeFilters.professional;
            if (matchesProf && r.cliente_id) {
              clientIdsFromHistory.add(r.cliente_id);
            }
          });
        }

        filtered = filtered.filter(c => clientIdsFromHistory.has(c.id));
      }

      if (activeFilters.birthdayMonth !== 'todos') {
        const monthToFilter = parseInt(activeFilters.birthdayMonth, 10);
        filtered = filtered.filter(client => {
          const rawBday = client.fecha_nacimiento || (client as any).cumpleanos;
          if (!rawBday) return false;
          const parsed = parseBirthMonthAndDay(rawBday);
          if (!parsed) return false;
          return parsed.month - 1 === monthToFilter;
        });
      }

      // Filter by New Clients (Registration Month & Year)
      if (activeFilters.newClientsMonth !== 'todos' || activeFilters.newClientsYear !== 'todos') {
        const monthToFilter = activeFilters.newClientsMonth !== 'todos' ? parseInt(activeFilters.newClientsMonth, 10) : null;
        const yearToFilter = activeFilters.newClientsYear !== 'todos' ? parseInt(activeFilters.newClientsYear, 10) : null;

        filtered = filtered.filter(client => {
          if (!client.creado_en) return false;
          let createdDate: Date | null = null;
          if (client.creado_en instanceof Timestamp) {
            createdDate = client.creado_en.toDate();
          } else if ((client.creado_en as any)?.seconds) {
            createdDate = new Date((client.creado_en as any).seconds * 1000);
          } else if (typeof client.creado_en === 'string') {
            createdDate = parseISO(client.creado_en);
          }
          if (!createdDate || isNaN(createdDate.getTime())) return false;

          if (monthToFilter !== null && getMonth(createdDate) !== monthToFilter) {
            return false;
          }
          if (yearToFilter !== null && getYear(createdDate) !== yearToFilter) {
            return false;
          }
          return true;
        });
      }

      // Filter by App Móvil
      if (activeFilters.app !== 'todos') {
        if (activeFilters.app === 'con_app') {
          filtered = filtered.filter(c => isClientWithApp(c, appClientIdsFromReservations));
        } else if (activeFilters.app === 'activos_30d') {
          filtered = filtered.filter(c => isClientActiveInApp(c, 30, appClientIdsFromReservations));
        } else if (activeFilters.app === 'sin_app') {
          filtered = filtered.filter(c => !isClientWithApp(c, appClientIdsFromReservations));
        }
      }

      // Filter by Exención de Anticipo / Confianza
      if (activeFilters.depositExemption !== 'todos') {
        filtered = filtered.filter(c => {
          const st = clientAttendanceStatsMap.get(c.id);
          if (!st) return false;
          if (activeFilters.depositExemption === 'exentos') return st.isExempt;
          if (activeFilters.depositExemption === 'candidatos') return st.isCandidate;
          if (activeFilters.depositExemption === 'penalizados') return st.isPenalized;
          return true;
        });
      }

      // Filter by Top Spenders (Mejores Clientes)
      if (activeFilters.topSpent !== 'todos') {
        if (activeFilters.topSpent === 'top10') {
          filtered = [...filtered]
            .sort((a, b) => (clientSpentMap.get(b.id) || 0) - (clientSpentMap.get(a.id) || 0))
            .filter(c => (clientSpentMap.get(c.id) || 0) > 0)
            .slice(0, 10);
        } else if (activeFilters.topSpent === 'top25') {
          filtered = [...filtered]
            .sort((a, b) => (clientSpentMap.get(b.id) || 0) - (clientSpentMap.get(a.id) || 0))
            .filter(c => (clientSpentMap.get(c.id) || 0) > 0)
            .slice(0, 25);
        } else if (activeFilters.topSpent === 'top50') {
          filtered = [...filtered]
            .sort((a, b) => (clientSpentMap.get(b.id) || 0) - (clientSpentMap.get(a.id) || 0))
            .filter(c => (clientSpentMap.get(c.id) || 0) > 0)
            .slice(0, 50);
        } else if (activeFilters.topSpent.startsWith('min')) {
          const minAmount = parseInt(activeFilters.topSpent.replace('min', ''), 10);
          filtered = filtered.filter(c => (clientSpentMap.get(c.id) || 0) >= minAmount);
        }
      }
    }


    if (searchTerm) {
      const normalizeText = (text: string) => text ? text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase() : '';
      const searchTerms = normalizeText(searchTerm).split(' ').filter(Boolean);

      filtered = filtered.filter(client => {
        const clientDataString = normalizeText([
          client.nombre,
          client.apellido,
          client.telefono,
          client.correo,
          client.numero_cliente,
        ].join(' '));

        return searchTerms.every(term => clientDataString.includes(term));
      });
    }

    return filtered;
  }, [clients, sales, searchTerm, activeFilters, historicalSales, historicalReservations, hasLoadedHistory, clientSpentMap, clientLastVisitMap, appClientIdsFromReservations, clientAttendanceStatsMap]);

  useEffect(() => {
    setCurrentPage(1);
  }, [searchTerm]);

  // Enriquecimiento bajo demanda al buscar clientes específicos (<= 12 resultados)
  // Trae el historial exacto de ventas y reservas solo para los resultados buscados, con caché por sesión
  useEffect(() => {
    const trimmedSearch = searchTerm.trim();
    if (!db || trimmedSearch.length < 2) return;
    if (filteredClients.length === 0 || filteredClients.length > 12) return;

    const missingIds = filteredClients
      .map(c => c.id)
      .filter(id => id && !fetchedEnrichedIdsRef.current.has(id));
    if (missingIds.length === 0) return;

    let cancelled = false;
    const timer = setTimeout(async () => {
      missingIds.forEach(id => fetchedEnrichedIdsRef.current.add(id));
      try {
        const results = await Promise.all(
          missingIds.map(async (cid) => {
            const [salesSnap, resSnap] = await Promise.all([
              getDocs(query(collection(db, 'ventas'), where('cliente_id', '==', cid))),
              getDocs(query(collection(db, 'reservas'), where('cliente_id', '==', cid))),
            ]);
            const clientSales = salesSnap.docs
              .map(d => ({ id: d.id, ...d.data() } as Sale))
              .filter(s => isValidSpendSale(s));
            const clientRes = resSnap.docs.map(d => ({ id: d.id, ...d.data() } as Reservation));

            let lastVisit: Date | null = null;
            const consider = (d: Date | null) => {
              if (d && (!lastVisit || d > lastVisit)) lastVisit = d;
            };
            let totalSpent = 0;
            clientSales.forEach(s => {
              totalSpent += getSaleRealAmount(s);
              consider(parseStoredVisitDate(s.fecha_hora_venta));
            });

            let attended = 0;
            let noShows = 0;
            clientRes.forEach(r => {
              if (r.estado === 'Asiste' || r.estado === 'Pagado' || r.pago_estado === 'Pagado') {
                attended += 1;
                consider(parseStoredVisitDate(r.fecha));
              } else if (r.estado === 'No asiste') {
                noShows += 1;
              }
            });

            return {
              cid,
              stats: {
                lastVisit,
                totalSpent: Math.round(totalSpent * 100) / 100,
                sales: clientSales,
                attended,
                noShows,
              },
            };
          })
        );

        if (!cancelled) {
          setEnrichedClientStats(prev => {
            const next = { ...prev };
            results.forEach(({ cid, stats }) => {
              next[cid] = stats;
            });
            return next;
          });
        }
      } catch (err) {
        missingIds.forEach(id => fetchedEnrichedIdsRef.current.delete(id));
        console.warn('Error enriqueciendo historial de clientes buscados:', err);
      }
    }, 350);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [db, searchTerm, filteredClients, isValidSpendSale, getSaleRealAmount, parseStoredVisitDate]);

  const getDateValue = (date: any): number => {
    if (!date) return 0;
    if (date instanceof Date) return date.getTime();
    if (date instanceof Timestamp) return date.toDate().getTime();
    if (date?.seconds) return date.seconds * 1000;
    if (typeof date === 'string') return parseISO(date).getTime();
    return 0;
  };

  const sortedClients = useMemo(() => {
    if (!sortField) return filteredClients;

    return [...filteredClients].sort((a, b) => {
      let valA: any;
      let valB: any;

      switch (sortField) {
        case 'numero_cliente':
          valA = Number(a.numero_cliente) || 0;
          valB = Number(b.numero_cliente) || 0;
          break;
        case 'nombre':
          valA = `${a.nombre || ''} ${a.apellido || ''}`.trim().toLowerCase();
          valB = `${b.nombre || ''} ${b.apellido || ''}`.trim().toLowerCase();
          break;
        case 'apellido':
          valA = (a.apellido || '').toLowerCase();
          valB = (b.apellido || '').toLowerCase();
          break;
        case 'creado_en':
          valA = getDateValue(a.creado_en);
          valB = getDateValue(b.creado_en);
          break;
        case 'ultima_visita':
          valA = clientLastVisitMap.get(a.id)?.getTime() || 0;
          valB = clientLastVisitMap.get(b.id)?.getTime() || 0;
          break;
        case 'app':
          valA = isClientWithApp(a, appClientIdsFromReservations) ? (getClientLastAppAccess(a)?.getTime() || 1) : 0;
          valB = isClientWithApp(b, appClientIdsFromReservations) ? (getClientLastAppAccess(b)?.getTime() || 1) : 0;
          break;
        case 'gasto_total':
          valA = clientSpentMap.get(a.id) || 0;
          valB = clientSpentMap.get(b.id) || 0;
          break;
        default:
          return 0;
      }

      if (valA < valB) return sortDirection === 'asc' ? -1 : 1;
      if (valA > valB) return sortDirection === 'asc' ? 1 : -1;
      return 0;
    });
  }, [filteredClients, sortField, sortDirection, clientSpentMap, clientLastVisitMap, appClientIdsFromReservations]);

  const handleSort = (field: SortField) => {
    if (sortField === field) {
      if (sortDirection === 'asc') {
        setSortDirection('desc');
      } else {
        setSortField(null);
        setSortDirection('asc');
      }
    } else {
      setSortField(field);
      setSortDirection((field === 'gasto_total' || field === 'ultima_visita' || field === 'app') ? 'desc' : 'asc');
    }
    setCurrentPage(1);
  };

  const SortIcon = ({ field }: { field: SortField }) => {
    if (sortField !== field) return <ArrowUpDown className="ml-1 h-3.5 w-3.5 text-muted-foreground/50" />;
    if (sortDirection === 'asc') return <ArrowUp className="ml-1 h-3.5 w-3.5 text-primary" />;
    return <ArrowDown className="ml-1 h-3.5 w-3.5 text-primary" />;
  };

  const activeFilterCount = useMemo(() => {
    let count = 0;
    if (activeFilters.local !== 'todos') count++;
    if (activeFilters.dateRange !== undefined) count++;
    if (activeFilters.birthdayMonth !== 'todos') count++;
    if (activeFilters.newClientsMonth !== 'todos') count++;
    if (activeFilters.newClientsYear !== 'todos') count++;
    if (activeFilters.professional !== 'todos') count++;
    if (activeFilters.inactiveTime !== 'todos') count++;
    if (activeFilters.topSpent !== 'todos') count++;
    if (activeFilters.app !== 'todos') count++;
    if (activeFilters.depositExemption !== 'todos') count++;
    return count;
  }, [activeFilters]);

  const sortLabel = useMemo(() => {
    if (!sortField) return 'Ordenar';
    switch (sortField) {
      case 'gasto_total':
        return sortDirection === 'desc' ? 'Mayor consumo' : 'Menor consumo';
      case 'ultima_visita':
        return sortDirection === 'desc' ? 'Última visita' : 'Más inactivos';
      case 'nombre':
        return sortDirection === 'asc' ? 'Nombre (A-Z)' : 'Nombre (Z-A)';
      case 'numero_cliente':
        return sortDirection === 'asc' ? '# Cliente (1-9)' : '# Cliente (9-1)';
      case 'creado_en':
        return sortDirection === 'desc' ? 'Más recientes' : 'Más antiguos';
      case 'app':
        return 'Con App móvil';
      default:
        return 'Ordenar';
    }
  }, [sortField, sortDirection]);

  const sortOptions = [
    { label: 'Mayor consumo ($)', field: 'gasto_total' as SortField, dir: 'desc' as SortDirection },
    { label: 'Menor consumo ($)', field: 'gasto_total' as SortField, dir: 'asc' as SortDirection },
    { label: 'Última visita más reciente', field: 'ultima_visita' as SortField, dir: 'desc' as SortDirection },
    { label: 'Más tiempo sin visita', field: 'ultima_visita' as SortField, dir: 'asc' as SortDirection },
    { label: 'Nombre (A → Z)', field: 'nombre' as SortField, dir: 'asc' as SortDirection },
    { label: 'Nombre (Z → A)', field: 'nombre' as SortField, dir: 'desc' as SortDirection },
    { label: '# Cliente (1 → 9999)', field: 'numero_cliente' as SortField, dir: 'asc' as SortDirection },
    { label: 'Más recientes (Registro)', field: 'creado_en' as SortField, dir: 'desc' as SortDirection },
    { label: 'Con App móvil primero', field: 'app' as SortField, dir: 'desc' as SortDirection },
  ];

  const renderSortDropdown = (isMobile: boolean = false) => (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="outline"
          size="sm"
          className={cn(
            "h-9 px-2.5 text-xs flex items-center gap-1.5 shrink-0 rounded-xl border-border/80 transition-colors",
            sortField && "border-blue-500 bg-blue-500/10 text-blue-500 font-semibold"
          )}
        >
          <ArrowUpDown className="h-3.5 w-3.5 text-slate-400" />
          <span className={cn("truncate", isMobile ? "max-w-[130px]" : "max-w-[150px]")}>
            {sortField ? sortLabel : 'Ordenar'}
          </span>
          <ChevronDown className="h-3 w-3 text-slate-400 opacity-60" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align={isMobile ? "start" : "end"}
        className="w-60 border-2 border-blue-500 rounded-xl shadow-[0_10px_30px_rgba(59,130,246,0.18)] p-1.5 space-y-0.5 z-50 bg-popover"
      >
        <div className="px-2 py-1 text-[10px] font-semibold text-muted-foreground uppercase tracking-wider">
          Ordenar clientes por
        </div>
        {sortOptions.map((opt) => {
          const isSelected = sortField === opt.field && sortDirection === opt.dir;
          return (
            <DropdownMenuItem
              key={opt.field + '-' + opt.dir}
              onClick={() => {
                setSortField(opt.field);
                setSortDirection(opt.dir);
                setCurrentPage(1);
              }}
              className={cn(
                "text-xs py-2 px-2.5 rounded-lg cursor-pointer flex items-center justify-between",
                isSelected && "bg-blue-500/15 text-blue-500 font-semibold"
              )}
            >
              <span>{opt.label}</span>
              {isSelected && <Check className="w-3.5 h-3.5 text-blue-500" />}
            </DropdownMenuItem>
          );
        })}
        {sortField && (
          <>
            <div className="border-t border-border/40 my-1" />
            <DropdownMenuItem
              onClick={() => {
                setSortField(null);
                setSortDirection('asc');
                setCurrentPage(1);
              }}
              className="text-xs py-1.5 px-2.5 rounded-lg text-muted-foreground hover:text-foreground cursor-pointer flex items-center gap-1.5"
            >
              <X className="w-3.5 h-3.5" />
              <span>Restablecer orden</span>
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );

  const hasActiveFilters = useMemo(() => {
    return (
      activeFilters.local !== 'todos' ||
      activeFilters.dateRange !== undefined ||
      activeFilters.birthdayMonth !== 'todos' ||
      activeFilters.newClientsMonth !== 'todos' ||
      activeFilters.newClientsYear !== 'todos' ||
      activeFilters.professional !== 'todos' ||
      activeFilters.inactiveTime !== 'todos' ||
      activeFilters.topSpent !== 'todos' ||
      activeFilters.app !== 'todos' ||
      activeFilters.depositExemption !== 'todos' ||
      Boolean(searchTerm)
    );
  }, [activeFilters, searchTerm]);

  const totalPages = Math.ceil(sortedClients.length / itemsPerPage);
  const paginatedClients = sortedClients.slice(
    (currentPage - 1) * itemsPerPage,
    currentPage * itemsPerPage
  );


  const handleViewDetails = (client: Client) => {
    setSelectedClient(client);
    setIsDetailModalOpen(true);
  };

  const handleOpenEditModal = (client: Client) => {
    setEditingClient(client);
    setIsClientModalOpen(true);
  };

  const handleOpenNewModal = () => {
    setEditingClient(null);
    setIsClientModalOpen(true);
  }

  const handleDeleteClient = async () => {
    if (!clientToDelete || deleteConfirmationText !== 'ELIMINAR' || !db) return;
    try {
      await deleteDoc(doc(db, "clientes", clientToDelete.id));
      toast({
        title: "Cliente Eliminado",
        description: `${clientToDelete.nombre} ${clientToDelete.apellido} ha sido eliminado permanentemente.`,
      });
      setQueryKey(prevKey => prevKey + 1);
    } catch (error) {
      console.error("Error deleting client: ", error);
      toast({
        variant: "destructive",
        title: "Error",
        description: "No se pudo eliminar el cliente. Inténtalo de nuevo.",
      });
    } finally {
      setClientToDelete(null);
      setDeleteConfirmationText('');
    }
  };

  const handleDataUpdated = () => {
    setQueryKey(prevKey => prevKey + 1);
  };

  const formatDate = (date: any, formatString: string = 'PP') => {
    if (!date) return 'N/A';
    let dateObj: Date;
    if (date instanceof Date) {
      dateObj = date;
    } else if (date.seconds) {
      dateObj = new Date(date.seconds * 1000);
    } else if (typeof date === 'string') {
      dateObj = parseISO(date);
    } else {
      return 'Fecha inválida';
    }

    if (isNaN(dateObj.getTime())) return 'Fecha inválida';

    return format(dateObj, formatString, { locale: es });
  };

  const triggerDownload = async () => {
    if (filteredClients.length === 0) {
      toast({
        title: "No hay datos para exportar",
        description: "No hay clientes en la lista actual.",
        variant: "destructive"
      });
      return;
    }

    toast({
      title: "Generando reporte...",
      description: "Esto puede tardar unos segundos.",
    });

    // Ensure history is loaded for accurate report (total spent, visits)
    let salesForReport = historicalSales;
    let reservationsForReport = historicalReservations;

    if (!hasLoadedHistory && db) {
      toast({ title: "Cargando historial...", description: "Obteniendo datos recientes para el reporte." });
      try {
        const [salesSnap, reservationsSnap] = await Promise.all([
          getDocs(query(collection(db, 'ventas'), orderBy('fecha_hora_venta', 'desc'), limit(3000))),
          getDocs(query(collection(db, 'reservas'), orderBy('fecha', 'desc'), limit(3000)))
        ]);
        salesForReport = salesSnap.docs.map(doc => ({ id: doc.id, ...doc.data() } as Sale));
        reservationsForReport = reservationsSnap.docs.map(doc => ({ id: doc.id, ...doc.data() } as Reservation));

        setHistoricalSales(salesForReport);
        setHistoricalReservations(reservationsForReport);
        setHasLoadedHistory(true);
      } catch (e) {
        console.error("Error fetching for export", e);
        toast({ variant: "destructive", title: "Error en reporte", description: "No se pudieron cargar todos los datos." })
      }
    }

    const dataForExcel = filteredClients.map(client => {
      const clientReservations = reservationsForReport.filter(r => r.cliente_id === client.id);
      const clientSales = salesForReport.filter(s => s.cliente_id === client.id);

      const totalAppointments = clientReservations.length;
      const attendedAppointments = clientReservations.filter(r => r.estado === 'Asiste' || r.estado === 'Pagado').length;
      const unattendedAppointments = clientReservations.filter(r => r.estado === 'No asiste').length;
      const cancelledAppointments = clientReservations.filter(r => r.estado === 'Cancelado').length;
      const totalSpent = clientSales.reduce((acc, sale) => acc + (sale.total || 0), 0);
      const lastVisit = clientLastVisitMap.get(client.id);

      return {
        'Nombre': client.nombre || '',
        'Apellido': client.apellido || '',
        'Correo': client.correo || '',
        'Teléfono': client.telefono || '',
        'Fecha de Nacimiento': client.fecha_nacimiento ? formatDate(client.fecha_nacimiento, 'dd/MM/yy') : 'N/A',
        'Cliente desde': client.creado_en ? formatDate(client.creado_en, 'dd/MM/yy') : 'N/A',
        'Última visita': lastVisit ? formatDate(lastVisit, 'dd/MM/yy') : 'Sin visitas',
        'Número de cliente': client.numero_cliente || '',
        'Tiene App Móvil': isClientWithApp(client, appClientIdsFromReservations) ? 'SÍ' : 'NO',
        'Último acceso App': getClientAppInfo(client, appClientIdsFromReservations).lastAccessFormatted,
        'Citas totales': client.citas_totales ?? totalAppointments,
        'Citas asistidas': client.citas_asistidas ?? attendedAppointments,
        'Citas no asistidas': client.citas_no_asistidas ?? unattendedAppointments,
        'Citas canceladas': client.citas_canceladas ?? cancelledAppointments,
        'Gasto total': client.gasto_total ?? totalSpent,
      };
    });

    const XLSX = await import('xlsx');
    const worksheet = XLSX.utils.json_to_sheet(dataForExcel);
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, "Clientes");

    XLSX.writeFile(workbook, `clientes_VATOS_ALFA_${format(new Date(), 'yyyy-MM-dd')}.xlsx`);

    toast({
      title: "Descarga iniciada",
      description: "Tu archivo de Excel se está descargando.",
    });
  };

  const handleDownloadRequest = async () => {
    if (!authCode || !db) {
      toast({ variant: 'destructive', title: 'Código requerido' });
      return;
    }
    const validation = await validateAndConsumeAuthCode({
      db,
      code: authCode,
      requiredPermission: 'download',
      usedBy: user?.displayName || user?.email || 'Unknown',
      usedInModule: 'Descarga de Base de Clientes',
      usedDetails: `Exportación Excel de ${filteredClients.length} clientes`,
    });
    if (!validation.valid) {
      toast({ variant: 'destructive', title: 'Código inválido o sin permiso', description: validation.errorMessage });
    } else {
      toast({ title: 'Código correcto', description: 'Iniciando descarga...' });
      triggerDownload();
      setIsDownloadModalOpen(false);
      await logAuditAction({
        action: 'Autorización por Código',
        details: `Acción autorizada: Descargar reporte de clientes filtrado.`,
        userId: user?.uid || 'unknown',
        userName: user?.displayName || user?.email || 'Unknown',
        userRole: user?.role,
        authCode: validation.isOneTime ? `${authCode.trim()} (1 uso)` : (validation.codeName || authCode),
        severity: 'info',
        localId: localFilter !== 'todos' ? localFilter : 'unknown'
      });
      setAuthCode('');
    }
  };

  const isLocalAdmin = user?.role !== 'Administrador general';

  if (user && !canSeeClientes) {
    return (
      <div className="flex flex-col items-center justify-center p-12 text-center h-[60vh] space-y-3">
        <AlertTriangle className="h-12 w-12 text-destructive" />
        <h2 className="text-xl font-bold">Acceso no autorizado</h2>
        <p className="text-muted-foreground max-w-md">No tienes permiso para ver la base de clientes. Redirigiendo a tu agenda...</p>
      </div>
    );
  }

  return (
    <>
      <div className="flex-1 space-y-4 p-3 sm:p-4 lg:p-6 pt-4 sm:pt-6">
        <div className="flex items-center justify-between space-y-2">
          <h2 className="text-3xl font-bold tracking-tight">Base de clientes</h2>
          <div className="flex items-center space-x-1">
            <button
              type="button"
              onClick={() => setIsUploadModalOpen(true)}
              title="Cargar clientes"
              aria-label="Cargar clientes"
              className="h-8 w-8 flex items-center justify-center text-slate-400 hover:text-slate-800 dark:hover:text-white transition-colors"
            >
              <Upload className="h-5 w-5" />
            </button>
            <button
              type="button"
              onClick={handleOpenNewModal}
              title="Nuevo cliente"
              aria-label="Nuevo cliente"
              className="h-8 w-8 flex items-center justify-center text-slate-400 hover:text-slate-800 dark:hover:text-white transition-colors"
            >
              <UserPlus className="h-5 w-5" />
            </button>
          </div>
        </div>

        {/* MODAL DE FILTROS EN MÓVIL (< lg) */}
        <Dialog open={showMobileFilters} onOpenChange={setShowMobileFilters}>
          <DialogContent
            hideCloseButton={true}
            className="p-0 overflow-hidden rounded-2xl shadow-2xl border-2 border-blue-500 max-w-md w-[94vw] sm:w-full max-h-[90vh] flex flex-col bg-background"
          >
            {/* Cabecera oficial Vatos Alfa */}
            <div className="relative px-5 py-3.5 bg-gradient-to-r from-[#10172b] via-[#1c2847] to-[#12192d] border-b border-blue-500/20 flex items-center justify-between overflow-hidden shrink-0">
              <div className="header-light-beam" />
              <div className="flex items-center gap-2.5 z-10">
                <SlidersHorizontal className="h-4 w-4 text-slate-300 shrink-0" />
                <div>
                  <h3 className="text-sm font-bold text-white leading-tight">Filtros de Clientes</h3>
                  <p className="text-[10px] text-slate-300">
                    {activeFilterCount > 0 ? (activeFilterCount + ' filtro(s) activo(s)') : 'Filtra por consumo, fechas o actividad'}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowMobileFilters(false)}
                className="z-10 rounded-lg p-1 text-slate-400 hover:text-white hover:bg-white/10 transition-colors"
                title="Cerrar filtros"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* Contenido scrolleable de filtros */}
            <div className="p-4 overflow-y-auto flex-1 max-h-[calc(90vh-130px)]">
              <FiltersSidebar
                onApply={() => {
                  handleApplyFilters();
                  setShowMobileFilters(false);
                }}
                onReset={() => {
                  handleResetFilters();
                  setShowMobileFilters(false);
                }}
                dateRange={dateRange} setDateRange={setDateRange}
                localFilter={localFilter} setLocalFilter={setLocalFilter}
                birthdayMonthFilter={birthdayMonthFilter} setBirthdayMonthFilter={setBirthdayMonthFilter}
                newClientsMonthFilter={newClientsMonthFilter} setNewClientsMonthFilter={setNewClientsMonthFilter}
                newClientsYearFilter={newClientsYearFilter} setNewClientsYearFilter={setNewClientsYearFilter}
                professionalFilter={professionalFilter}
                setProfessionalFilter={setProfessionalFilter}
                inactiveTimeFilter={inactiveTimeFilter}
                setInactiveTimeFilter={setInactiveTimeFilter}
                topSpentFilter={topSpentFilter}
                setTopSpentFilter={setTopSpentFilter}
                appFilter={appFilter}
                setAppFilter={setAppFilter}
                depositExemptionFilter={depositExemptionFilter}
                setDepositExemptionFilter={setDepositExemptionFilter}
                professionals={professionals}
                locales={locales}
                isLoading={isLoading}
                isLocalAdmin={user?.role === 'Administrador local' || Boolean(user?.local_id)}
                logoUrl={logoUrl}
                empresaLoading={empresaLoading}
              />
            </div>
          </DialogContent>
        </Dialog>

        <div className="flex flex-col lg:flex-row gap-4 lg:gap-5">
          {/* SIDEBAR DE FILTROS EN DESKTOP (fijo en columna izquierda) */}
          {showDesktopSidebar && (
            <aside className="hidden lg:block w-56 xl:w-64 shrink-0">
              <div className="rounded-2xl border border-border/60 bg-card p-3 shadow-sm sticky top-4">
                <FiltersSidebar
                  onClose={() => setShowDesktopSidebar(false)}
                  onApply={handleApplyFilters}
                  onReset={handleResetFilters}
                  dateRange={dateRange} setDateRange={setDateRange}
                  localFilter={localFilter} setLocalFilter={setLocalFilter}
                  birthdayMonthFilter={birthdayMonthFilter} setBirthdayMonthFilter={setBirthdayMonthFilter}
                  newClientsMonthFilter={newClientsMonthFilter} setNewClientsMonthFilter={setNewClientsMonthFilter}
                  newClientsYearFilter={newClientsYearFilter} setNewClientsYearFilter={setNewClientsYearFilter}
                  professionalFilter={professionalFilter}
                  setProfessionalFilter={setProfessionalFilter}
                  inactiveTimeFilter={inactiveTimeFilter}
                  setInactiveTimeFilter={setInactiveTimeFilter}
                  topSpentFilter={topSpentFilter}
                  setTopSpentFilter={setTopSpentFilter}
                  appFilter={appFilter}
                  setAppFilter={setAppFilter}
                  depositExemptionFilter={depositExemptionFilter}
                  setDepositExemptionFilter={setDepositExemptionFilter}
                  professionals={professionals}
                  locales={locales}
                  isLoading={isLoading}
                  isLocalAdmin={user?.role === 'Administrador local' || Boolean(user?.local_id)}
                  logoUrl={logoUrl}
                  empresaLoading={empresaLoading}
                />
              </div>
            </aside>
          )}

          <main className="flex-1 min-w-0 space-y-3 sm:space-y-4">
            {/* Barra de Búsqueda, Filtros, Ordenar y Acciones */}
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2 sm:gap-3">
                <div className="flex-1 flex items-center gap-2">
                  <ClientSearchBar onSearch={handleSearchChange} />
                  
                  {/* Botón Filtros (visible en móvil y tablet/desktop para alternar panel) */}
                  <Button
                    variant="outline"
                    size="sm"
                    type="button"
                    onClick={() => {
                      if (typeof window !== 'undefined' && window.innerWidth >= 1024) {
                        setShowDesktopSidebar(prev => !prev);
                      } else {
                        setShowMobileFilters(true);
                      }
                    }}
                    className={cn(
                      "h-9 px-2.5 text-xs flex items-center gap-1.5 shrink-0 rounded-xl border-border/80 transition-colors",
                      (activeFilterCount > 0 || (showDesktopSidebar && typeof window !== 'undefined' && window.innerWidth >= 1024))
                        ? "border-blue-500 bg-blue-500/10 text-blue-500 font-semibold"
                        : "text-muted-foreground hover:text-foreground"
                    )}
                    title={showDesktopSidebar ? "Ocultar panel de filtros" : "Mostrar panel de filtros"}
                  >
                    <SlidersHorizontal className="h-3.5 w-3.5 text-slate-400" />
                    <span>Filtros</span>
                    {activeFilterCount > 0 && (
                      <span className="h-4 min-w-4 px-1 rounded-full bg-blue-500 text-white text-[10px] font-bold flex items-center justify-center">
                        {activeFilterCount}
                      </span>
                    )}
                  </Button>

                  {/* Botón Ordenar (Desktop) */}
                  <div className="hidden sm:block">
                    {renderSortDropdown(false)}
                  </div>
                </div>

                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button variant="outline" className="h-9 text-xs rounded-xl">
                      Acciones <ChevronDown className="ml-1.5 h-3.5 w-3.5 text-slate-400" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="border-2 border-blue-500 rounded-xl shadow-[0_10px_30px_rgba(59,130,246,0.18)] p-1.5">
                    <DropdownMenuItem onSelect={() => {
                      setTimeout(() => setIsCombineModalOpen(true), 150);
                    }}>
                      <Combine className="mr-2 h-4 w-4" />
                      <span>Combinar clientes</span>
                    </DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => {
                      setTimeout(() => setIsDownloadModalOpen(true), 150);
                    }}>
                      <Download className="mr-2 h-4 w-4" />
                      <span>Descargar este listado</span>
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>

              {/* Barra Rápida de Filtros de Anticipo y Confianza + Ordenar */}
              <div className="flex items-center gap-1.5 overflow-x-auto pb-1 scrollbar-none">
                <div className="sm:hidden">
                  {renderSortDropdown(true)}
                </div>

                {/* Chip Rápido: Candidatos Sugeridos (5+ asistencias y 0 faltas) */}
                <button
                  type="button"
                  onClick={() => {
                    const newFilter = activeFilters.depositExemption === 'candidatos' ? 'todos' : 'candidatos';
                    setDepositExemptionFilter(newFilter);
                    setActiveFilters(prev => ({ ...prev, depositExemption: newFilter }));
                    setCurrentPage(1);
                  }}
                  className={cn(
                    "h-8 px-2.5 text-xs rounded-xl border flex items-center gap-1.5 shrink-0 transition-colors whitespace-nowrap font-sans",
                    activeFilters.depositExemption === 'candidatos'
                      ? "border-blue-500 bg-blue-500/15 text-blue-400 font-bold"
                      : "border-border/80 bg-background text-muted-foreground hover:text-foreground"
                  )}
                  title="Clientes con 5 o más asistencias y 0 inasistencias ideales para marcar como Exentos de Anticipo"
                >
                  <ShieldCheck className="h-3.5 w-3.5 text-blue-400" />
                  <span>Sugeridos 5+ Asistencias / 0 Faltas ({exemptionCounts.candidateCount})</span>
                </button>

                {/* Chip Rápido: Exentos de Anticipo Activos */}
                <button
                  type="button"
                  onClick={() => {
                    const newFilter = activeFilters.depositExemption === 'exentos' ? 'todos' : 'exentos';
                    setDepositExemptionFilter(newFilter);
                    setActiveFilters(prev => ({ ...prev, depositExemption: newFilter }));
                    setCurrentPage(1);
                  }}
                  className={cn(
                    "h-8 px-2.5 text-xs rounded-xl border flex items-center gap-1.5 shrink-0 transition-colors whitespace-nowrap font-sans",
                    activeFilters.depositExemption === 'exentos'
                      ? "border-[#C5A880] bg-[#C5A880]/15 text-[#C5A880] font-bold"
                      : "border-border/80 bg-background text-muted-foreground hover:text-foreground"
                  )}
                  title="Clientes marcados manualmente como Exentos de Anticipo"
                >
                  <ShieldCheck className="h-3.5 w-3.5 text-[#C5A880]" />
                  <span>★ Exentos de Anticipo ({exemptionCounts.exemptCount})</span>
                </button>

                {/* Chip Rápido: Con App */}
                <button
                  type="button"
                  onClick={() => {
                    const newFilter = activeFilters.app === 'con_app' ? 'todos' : 'con_app';
                    setAppFilter(newFilter);
                    setActiveFilters(prev => ({ ...prev, app: newFilter }));
                    if (newFilter === 'con_app' && !sortField) {
                      setSortField('app');
                      setSortDirection('desc');
                    }
                    setCurrentPage(1);
                  }}
                  className={cn(
                    "h-8 px-2.5 text-xs rounded-xl border flex items-center gap-1 shrink-0 transition-colors whitespace-nowrap sm:hidden",
                    activeFilters.app === 'con_app'
                      ? "border-blue-500 bg-blue-500/15 text-blue-500 font-bold"
                      : "border-border/80 bg-background text-muted-foreground hover:text-foreground"
                  )}
                >
                  <Smartphone className="h-3 w-3" />
                  <span>Con App ({totalClientsWithApp})</span>
                </button>

                {/* Chip Rápido: Top Consumo */}
                <button
                  type="button"
                  onClick={() => {
                    const newFilter = activeFilters.topSpent === 'top25' ? 'todos' : 'top25';
                    setTopSpentFilter(newFilter);
                    setActiveFilters(prev => ({ ...prev, topSpent: newFilter }));
                    if (newFilter === 'top25') {
                      setSortField('gasto_total');
                      setSortDirection('desc');
                    }
                    setCurrentPage(1);
                  }}
                  className={cn(
                    "h-8 px-2.5 text-xs rounded-xl border flex items-center gap-1 shrink-0 transition-colors whitespace-nowrap sm:hidden",
                    activeFilters.topSpent === 'top25'
                      ? "border-[#C5A880] bg-[#C5A880]/15 text-[#C5A880] font-bold"
                      : "border-border/80 bg-background text-muted-foreground hover:text-foreground"
                  )}
                >
                  <span>Top Consumo</span>
                </button>

                {/* Chip Rápido: Inactivos (+2 meses) */}
                <button
                  type="button"
                  onClick={() => {
                    const newFilter = activeFilters.inactiveTime === '2' ? 'todos' : '2';
                    setInactiveTimeFilter(newFilter);
                    setActiveFilters(prev => ({ ...prev, inactiveTime: newFilter }));
                    if (newFilter === '2') {
                      setSortField('ultima_visita');
                      setSortDirection('asc');
                    }
                    setCurrentPage(1);
                  }}
                  className={cn(
                    "h-8 px-2.5 text-xs rounded-xl border flex items-center gap-1 shrink-0 transition-colors whitespace-nowrap sm:hidden",
                    activeFilters.inactiveTime === '2'
                      ? "border-blue-500 bg-blue-500/15 text-blue-500 font-bold"
                      : "border-border/80 bg-background text-muted-foreground hover:text-foreground"
                  )}
                >
                  <span>+2 Meses sin visita</span>
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground px-0.5">
              <span>
                {isLoading ? (
                  "Cargando clientes..."
                ) : (
                  <>
                    Se {filteredClients.length === 1 ? 'encontró' : 'encontraron'}{' '}
                    <strong className="text-slate-900 font-semibold">{filteredClients.length.toLocaleString('es-MX')}</strong>{' '}
                    {filteredClients.length === 1 ? 'cliente' : 'clientes'}
                    {hasActiveFilters && (
                      <span className="text-slate-500 ml-1">
                        (de {clients.length.toLocaleString('es-MX')} en total)
                      </span>
                    )}
                    <span className="text-muted-foreground mx-1.5">•</span>
                    <button
                      type="button"
                      onClick={() => {
                        const newFilter = activeFilters.app === 'con_app' ? 'todos' : 'con_app';
                        setAppFilter(newFilter);
                        setActiveFilters(prev => ({ ...prev, app: newFilter }));
                        if (newFilter === 'con_app' && !sortField) {
                          setSortField('app');
                          setSortDirection('desc');
                        }
                        setCurrentPage(1);
                      }}
                      className={cn(
                        "inline-flex items-center gap-1 font-medium transition-colors hover:underline cursor-pointer",
                        activeFilters.app === 'con_app' ? "text-blue-500 font-bold" : "text-blue-600 dark:text-blue-400"
                      )}
                      title="Haz clic para alternar filtro de usuarios con la App"
                    >
                      <Smartphone className="h-3.5 w-3.5" />
                      <span>{totalClientsWithApp.toLocaleString('es-MX')} con App móvil</span>
                    </button>
                  </>
                )}
              </span>

              {!isLoading && paginatedClients.length > 0 && (
                <div className="flex items-center gap-3 ml-auto">
                  <div className="flex items-center gap-1.5">
                    <span className="text-xs">Por pág:</span>
                    <Select
                      value={`${itemsPerPage}`}
                      onValueChange={(value) => {
                        setItemsPerPage(Number(value));
                        setCurrentPage(1);
                      }}
                    >
                      <SelectTrigger className="h-7 w-[64px] text-xs px-2">
                        <SelectValue placeholder={itemsPerPage} />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="10">10</SelectItem>
                        <SelectItem value="20">20</SelectItem>
                        <SelectItem value="50">50</SelectItem>
                        <SelectItem value="100">100</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>

                  <span className="text-xs text-slate-700 font-medium whitespace-nowrap">
                    Página {currentPage} de {Math.max(1, totalPages)}
                  </span>

                  <div className="flex items-center gap-1">
                    <Button
                      variant="outline"
                      size="sm"
                      className="h-7 px-2 text-xs"
                      onClick={() => setCurrentPage(prev => Math.max(prev - 1, 1))}
                      disabled={currentPage === 1}
                    >
                      <ChevronLeft className="h-3.5 w-3.5 mr-1" />
                      Anterior
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      className="h-7 px-2 text-xs"
                      onClick={() => setCurrentPage(prev => Math.min(prev + 1, totalPages))}
                      disabled={currentPage === totalPages || totalPages === 0}
                    >
                      Siguiente
                      <ChevronRight className="h-3.5 w-3.5 ml-1" />
                    </Button>
                  </div>
                </div>
              )}
            </div>

            {/* VISTA MÓVIL: Tarjetas compactas sin scroll horizontal (sm:hidden) */}
            <div className="sm:hidden space-y-2.5">
              {isLoading ? (
                Array.from({ length: 5 }).map((_, i) => (
                  <Card key={i} className="p-3">
                    <div className="flex items-center gap-3">
                      <Skeleton className="h-9 w-9 rounded-full" />
                      <div className="space-y-1.5 flex-1">
                        <Skeleton className="h-4 w-32" />
                        <Skeleton className="h-3 w-24" />
                      </div>
                    </div>
                  </Card>
                ))
              ) : paginatedClients.map((client) => {
                const spent = clientSpentMap.get(client.id) || 0;
                const formattedSpent = `$${spent.toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
                const hasPhone = client.telefono && client.telefono.trim().length > 0;
                const cleanPhone = client.telefono?.replace(/\D/g, '') || '';
                const whatsappUrl = hasPhone
                  ? `https://wa.me/${cleanPhone.length === 10 ? '52' + cleanPhone : cleanPhone}?text=Hola+${client.nombre},+te+extrañamos+en+VATOS+ALFA!`
                  : '#';

                return (
                  <div
                    key={client.id}
                    className="rounded-xl border border-border/70 bg-card p-3 shadow-sm space-y-2"
                  >
                    {/* Fila superior: Avatar, Nombre, ID y Acciones */}
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <Avatar className="h-9 w-9 border border-border/60 shrink-0">
                          <AvatarImage src={client.fotoUrl || client.avatarUrl || (client as any).foto_perfil_url} alt={client.nombre} className="object-cover" />
                          <AvatarFallback className="text-xs font-bold bg-muted text-foreground">
                            {client.nombre?.charAt(0)}{client.apellido?.charAt(0)}
                          </AvatarFallback>
                        </Avatar>
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="font-semibold text-sm text-foreground truncate">
                              {client.nombre} {client.apellido}
                            </span>
                            {client.numero_cliente && (
                              <span className="font-mono text-[10px] text-muted-foreground bg-muted/60 px-1.5 py-0.5 rounded border border-border/40">
                                #{client.numero_cliente}
                              </span>
                            )}
                            {clientAttendanceStatsMap.get(client.id)?.isExempt && (
                              <span className="text-[10px] font-semibold text-[#C5A880] bg-[#C5A880]/15 border border-[#C5A880]/40 px-1.5 py-0 rounded-full">
                                ★ Exento
                              </span>
                            )}
                          </div>
                          <p className="text-xs text-muted-foreground truncate">
                            {client.correo || 'Sin correo registrado'}
                          </p>
                        </div>
                      </div>

                      {/* Iconos limpios de acción */}
                      <div className="flex items-center shrink-0">
                        {canManageExemption && (
                          <button
                            type="button"
                            onClick={() => handleToggleClientExemption(client)}
                            className={cn(
                              "h-8 w-8 flex items-center justify-center transition-colors",
                              clientAttendanceStatsMap.get(client.id)?.isExempt
                                ? "text-[#C5A880] hover:text-[#d8bc96]"
                                : "text-slate-400 hover:text-[#C5A880]"
                            )}
                            title={
                              clientAttendanceStatsMap.get(client.id)?.isExempt
                                ? "Cliente Exento de Anticipo (Toca para desactivar exención)"
                                : "Marcar cliente como Exento de Anticipo (No pedir anticipo)"
                            }
                          >
                            <ShieldCheck className="h-4 w-4" />
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => handleViewDetails(client)}
                          className="h-8 w-8 flex items-center justify-center text-slate-400 hover:text-slate-800 dark:hover:text-white transition-colors"
                          title="Ver detalles"
                        >
                          <User className="h-4 w-4" />
                        </button>
                        {canEditClient && (
                          <button
                            type="button"
                            onClick={() => handleOpenEditModal(client)}
                            className="h-8 w-8 flex items-center justify-center text-slate-400 hover:text-slate-800 dark:hover:text-white transition-colors"
                            title="Editar"
                          >
                            <Edit className="h-4 w-4" />
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => setClientToDelete(client)}
                          className="h-8 w-8 flex items-center justify-center text-slate-400 hover:text-destructive transition-colors"
                          title="Eliminar"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>
                    </div>

                    {/* Fila inferior: Teléfono, Registro, Última visita y Consumo */}
                    <div className="flex flex-col gap-1.5 pt-2 border-t border-border/40 text-xs">
                      <div className="flex items-center justify-between text-muted-foreground">
                        <div className="flex items-center gap-2">
                          {canViewPhone && hasPhone ? (
                            <span className="font-medium text-foreground">{client.telefono}</span>
                          ) : (
                            <span>{canViewPhone ? 'Sin teléfono' : '****-****'}</span>
                          )}
                          {hasPhone && enableMarketing && (
                            <a
                              href={whatsappUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="text-slate-400 hover:text-slate-800 dark:hover:text-white transition-colors"
                              title="Enviar WhatsApp"
                            >
                              <MessageCircle className="h-3.5 w-3.5" />
                            </a>
                          )}
                        </div>
                        <span className="font-bold text-slate-900 dark:text-white bg-muted/60 px-2 py-0.5 rounded text-xs">
                          {formattedSpent}
                        </span>
                      </div>
                      <div className="flex items-center justify-between text-[11px] text-muted-foreground">
                        <span>Desde: {formatDate(client.creado_en, 'dd/MM/yy')}</span>
                        {(() => {
                          const hasApp = isClientWithApp(client, appClientIdsFromReservations);
                          if (hasApp) {
                            return (
                              <span className="inline-flex items-center gap-1 text-blue-500 font-medium">
                                <Smartphone className="h-3 w-3 shrink-0" />
                                <span>App móvil</span>
                              </span>
                            );
                          }
                          return <span className="text-muted-foreground/50">Sin app</span>;
                        })()}
                      </div>
                      <div className="flex items-center justify-between text-[11px] text-muted-foreground">
                        {(() => {
                          const hasApp = isClientWithApp(client, appClientIdsFromReservations);
                          const appInfo = hasApp ? getClientAppInfo(client, appClientIdsFromReservations) : null;
                          return appInfo?.lastAccess ? (
                            <span className="text-muted-foreground/80">
                              Acceso app: <span className="text-foreground font-medium">{appInfo.relativeTime}</span>
                            </span>
                          ) : <span />;
                        })()}
                        {(() => {
                          const lv = clientLastVisitMap.get(client.id);
                          return (
                            <span>
                              Últ. visita: <span className={lv ? "text-foreground font-medium" : "italic text-muted-foreground/60"}>{lv ? formatDate(lv, 'dd/MM/yy') : 'Sin visitas'}</span>
                            </span>
                          );
                        })()}
                      </div>
                    </div>
                  </div>
                );
              })}
              {!isLoading && paginatedClients.length === 0 && (
                <p className="text-center py-8 text-muted-foreground text-xs">
                  {searchTerm ? "No se encontraron clientes." : "No hay clientes que coincidan con los filtros."}
                </p>
              )}
            </div>

            {/* VISTA ESCRITORIO: Tabla compacta de alta densidad (hidden sm:block) */}
            <Card className="hidden sm:block">
              <CardContent className="p-0">
                <Table>
                  <TableHeader>
                    <TableRow className="h-8 bg-muted/30">
                      <TableHead className="py-1.5 px-2 text-xs h-8 cursor-pointer select-none hover:bg-muted/50 transition-colors w-[65px] text-center" onClick={() => handleSort('numero_cliente')}>
                        <span className="flex items-center justify-center">Nº <SortIcon field="numero_cliente" /></span>
                      </TableHead>
                      <TableHead className="py-1.5 px-2.5 text-xs h-8 cursor-pointer select-none hover:bg-muted/50 transition-colors min-w-[140px]" onClick={() => handleSort('nombre')}>
                        <span className="flex items-center">Cliente <SortIcon field="nombre" /></span>
                      </TableHead>
                      <TableHead className="py-1.5 px-2 text-xs h-8 hidden xl:table-cell max-w-[150px]">Correo</TableHead>
                      <TableHead className="py-1.5 px-2 text-xs h-8 w-[100px]">Teléfono</TableHead>
                      <TableHead className="py-1.5 px-1 text-xs h-8 cursor-pointer select-none hover:bg-muted/50 transition-colors text-center w-[48px]" onClick={() => handleSort('app')}>
                        <span className="flex items-center justify-center">App <SortIcon field="app" /></span>
                      </TableHead>
                      <TableHead className="py-1.5 px-2 text-xs h-8 cursor-pointer select-none hover:bg-muted/50 transition-colors hidden 2xl:table-cell w-[105px]" onClick={() => handleSort('creado_en')}>
                        <span className="flex items-center">Cliente desde <SortIcon field="creado_en" /></span>
                      </TableHead>
                      <TableHead className="py-1.5 px-2 text-xs h-8 cursor-pointer select-none hover:bg-muted/50 transition-colors w-[100px]" onClick={() => handleSort('ultima_visita')}>
                        <span className="flex items-center">Última visita <SortIcon field="ultima_visita" /></span>
                      </TableHead>
                      <TableHead className="py-1.5 px-2 text-xs h-8 cursor-pointer select-none hover:bg-muted/50 transition-colors text-right w-[95px]" onClick={() => handleSort('gasto_total')}>
                        <span className="flex items-center justify-end">Consumo <SortIcon field="gasto_total" /></span>
                      </TableHead>
                      {enableMarketing && <TableHead className="py-1.5 px-1 text-xs h-8 w-[40px] text-center">Contacto</TableHead>}
                      <TableHead className="py-1.5 px-2 text-xs h-8 text-right w-[125px] shrink-0">Opciones</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {isLoading ? (
                      Array.from({ length: itemsPerPage }).map((_, i) => (
                        <TableRow key={i} className="h-9">
                          <TableCell className="py-1.5 px-2 text-xs text-center"><Skeleton className="h-4 w-10 mx-auto" /></TableCell>
                          <TableCell className="py-1.5 px-2.5 text-xs"><Skeleton className="h-4 w-32" /></TableCell>
                          <TableCell className="py-1.5 px-2 text-xs hidden xl:table-cell"><Skeleton className="h-4 w-28" /></TableCell>
                          <TableCell className="py-1.5 px-2 text-xs"><Skeleton className="h-4 w-20" /></TableCell>
                          <TableCell className="py-1.5 px-1 text-xs text-center"><Skeleton className="h-4 w-4 mx-auto" /></TableCell>
                          <TableCell className="py-1.5 px-2 text-xs hidden 2xl:table-cell"><Skeleton className="h-4 w-20" /></TableCell>
                          <TableCell className="py-1.5 px-2 text-xs"><Skeleton className="h-4 w-20" /></TableCell>
                          <TableCell className="py-1.5 px-2 text-xs text-right"><Skeleton className="h-4 w-16 ml-auto" /></TableCell>
                          {enableMarketing && <TableCell className="py-1.5 px-1 text-xs text-center"><Skeleton className="h-6 w-6 mx-auto" /></TableCell>}
                          <TableCell className="py-1.5 px-2 text-xs text-right"><Skeleton className="h-6 w-16 ml-auto" /></TableCell>
                        </TableRow>
                      ))
                    ) : paginatedClients.map((client) => {
                      const hasPhone = client.telefono && client.telefono.trim().length > 0;
                      const cleanPhone = client.telefono?.replace(/\D/g, '') || '';

                      return (
                        <TableRow key={client.id} className="h-9 hover:bg-muted/30 transition-colors">
                          <TableCell className="py-1.5 px-2 text-xs font-mono text-center text-muted-foreground">{client.numero_cliente || 'N/A'}</TableCell>
                          <TableCell className="py-1.5 px-2.5 text-xs font-medium">
                            <div className="flex items-center gap-2 min-w-0">
                              <Avatar
                                className="h-6 w-6 border border-primary/20 shrink-0 cursor-pointer"
                                onClick={() => handleViewDetails(client)}
                                title="Ver detalles"
                              >
                                <AvatarImage src={client.fotoUrl || client.avatarUrl || (client as any).foto_perfil_url} alt={client.nombre} className="object-cover" />
                                <AvatarFallback className="text-[9px] font-bold bg-primary/10 text-primary">
                                  {client.nombre?.charAt(0)}{client.apellido?.charAt(0)}
                                </AvatarFallback>
                              </Avatar>
                              <div className="flex flex-col min-w-0">
                                <div className="flex items-center gap-1.5 min-w-0">
                                  <button
                                    type="button"
                                    onClick={() => handleViewDetails(client)}
                                    className="truncate text-foreground font-medium hover:underline text-left"
                                    title="Ver ficha del cliente"
                                  >
                                    {client.nombre} {client.apellido}
                                  </button>
                                  {clientAttendanceStatsMap.get(client.id)?.isExempt && (
                                    <span
                                      className="text-[10px] font-semibold text-[#C5A880] bg-[#C5A880]/15 border border-[#C5A880]/40 px-1.5 py-0 rounded-full shrink-0"
                                      title="Cliente Exento de Anticipo"
                                    >
                                      ★ Exento
                                    </span>
                                  )}
                                </div>
                                {client.correo && (
                                  <span className="text-[11px] text-muted-foreground truncate max-w-[150px] xl:hidden" title={client.correo}>
                                    {client.correo}
                                  </span>
                                )}
                              </div>
                            </div>
                          </TableCell>
                          <TableCell className="py-1.5 px-2 text-xs truncate max-w-[150px] hidden xl:table-cell" title={client.correo || ''}>
                            {client.correo || <span className="text-muted-foreground/30 text-[11px] select-none">—</span>}
                          </TableCell>
                          <TableCell className="py-1.5 px-2 text-xs whitespace-nowrap">
                            {hasPhone ? (canViewPhone ? client.telefono : '****-****') : <span className="text-muted-foreground/30 text-[11px] select-none">—</span>}
                          </TableCell>
                          <TableCell className="py-1.5 px-1 text-xs text-center w-[48px]">
                            {(() => {
                              const hasApp = isClientWithApp(client, appClientIdsFromReservations);
                              if (!hasApp) return <span className="text-muted-foreground/30 text-[11px] select-none">—</span>;
                              const appInfo = getClientAppInfo(client, appClientIdsFromReservations);
                              return (
                                <div
                                  className="flex items-center justify-center cursor-help"
                                  title={`App móvil activa\n• Último acceso: ${appInfo.lastAccessFormatted}${appInfo.relativeTime ? ` (${appInfo.relativeTime})` : ''}\n• Plataforma: ${appInfo.platformName}`}
                                >
                                  <Smartphone className="h-4 w-4 text-blue-500 shrink-0 mx-auto" />
                                </div>
                              );
                            })()}
                          </TableCell>
                          <TableCell className="py-1.5 px-2 text-xs whitespace-nowrap hidden 2xl:table-cell">
                            {formatDate(client.creado_en)}
                          </TableCell>
                          <TableCell className="py-1.5 px-2 text-xs whitespace-nowrap">
                            {(() => {
                              const lv = clientLastVisitMap.get(client.id);
                              return lv ? (
                                <span className="text-foreground font-medium">{formatDate(lv)}</span>
                              ) : (
                                <span className="text-muted-foreground/60 italic text-[11px]">Sin visitas</span>
                              );
                            })()}
                          </TableCell>
                          <TableCell className="py-1.5 px-2 text-xs text-right font-semibold text-slate-800 dark:text-slate-200 whitespace-nowrap font-sans">
                            {(() => {
                              const spent = clientSpentMap.get(client.id) || 0;
                              return `$${spent.toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
                            })()}
                          </TableCell>
                          {enableMarketing && (
                            <TableCell className="py-1 px-1 text-center w-[40px]">
                              <DropdownMenu>
                                <DropdownMenuTrigger asChild>
                                  <Button variant="ghost" size="icon" className="h-7 w-7 text-slate-400 hover:text-slate-800 dark:hover:text-white mx-auto">
                                    <MessageCircle className="h-3.5 w-3.5" />
                                  </Button>
                                </DropdownMenuTrigger>
                                <DropdownMenuContent align="end">
                                  {hasPhone && (
                                    <DropdownMenuItem onClick={() => {
                                      const message = activeFilters.inactiveTime !== 'todos'
                                        ? `Hola ${client.nombre}, te extrañamos en VATOS ALFA. ¡Vuelve pronto!`
                                        : `Hola ${client.nombre}`;
                                      window.open(`https://wa.me/${cleanPhone.length === 10 ? '52' + cleanPhone : cleanPhone}?text=${encodeURIComponent(message)}`, '_blank');
                                    }}>
                                      <MessageCircle className="mr-2 h-4 w-4" /> WhatsApp
                                    </DropdownMenuItem>
                                  )}
                                  {client.correo && (
                                    <DropdownMenuItem onClick={() => {
                                      const subject = activeFilters.inactiveTime !== 'todos' ? "¡Te extrañamos!" : "Hola desde VATOS ALFA";
                                      const body = activeFilters.inactiveTime !== 'todos' ? `Hola ${client.nombre},\n\nHace tiempo que no te vemos. ¡Reserva tu próxima cita hoy!` : `Hola ${client.nombre},`;
                                      window.open(`mailto:${client.correo}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`);
                                    }}>
                                      <Mail className="mr-2 h-4 w-4" /> Email
                                    </DropdownMenuItem>
                                  )}
                                  {!hasPhone && !client.correo && (
                                    <div className="p-2 text-xs text-muted-foreground">Sin datos de contacto</div>
                                  )}
                                </DropdownMenuContent>
                              </DropdownMenu>
                            </TableCell>
                          )}
                          <TableCell className="py-1 px-2 text-right w-[125px] shrink-0">
                            <div className="flex items-center justify-end gap-1">
                              {canManageExemption && (
                                <button
                                  type="button"
                                  className={cn(
                                    "h-7 w-7 flex items-center justify-center transition-colors rounded-md",
                                    clientAttendanceStatsMap.get(client.id)?.isExempt
                                      ? "text-[#C5A880] hover:text-[#d8bc96]"
                                      : "text-slate-400 hover:text-[#C5A880]"
                                  )}
                                  onClick={() => handleToggleClientExemption(client)}
                                  title={
                                    clientAttendanceStatsMap.get(client.id)?.isExempt
                                      ? "Cliente Exento de Anticipo (Haz clic para retirar exención)"
                                      : "Marcar cliente como Exento de Anticipo (No pedir anticipo)"
                                  }
                                >
                                  <ShieldCheck className="h-3.5 w-3.5" />
                                </button>
                              )}
                              <button
                                type="button"
                                className="h-7 w-7 flex items-center justify-center text-slate-400 hover:text-slate-800 dark:hover:text-white transition-colors rounded-md"
                                onClick={() => handleViewDetails(client)}
                                title="Ver detalles"
                              >
                                <User className="h-3.5 w-3.5" />
                              </button>
                              {canEditClient && (
                                <button
                                  type="button"
                                  className="h-7 w-7 flex items-center justify-center text-slate-400 hover:text-slate-800 dark:hover:text-white transition-colors rounded-md"
                                  onClick={() => handleOpenEditModal(client)}
                                  title="Editar"
                                >
                                  <Edit className="h-3.5 w-3.5" />
                                </button>
                              )}
                              <button
                                type="button"
                                className="h-7 w-7 flex items-center justify-center text-slate-400 hover:text-destructive transition-colors rounded-md"
                                onClick={() => setClientToDelete(client)}
                                title="Eliminar"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
                {!isLoading && paginatedClients.length === 0 && (
                  <p className="text-center py-10 text-muted-foreground text-xs">
                    {searchTerm ? "No se encontraron clientes." : "No hay clientes que coincidan con los filtros."}
                  </p>
                )}
              </CardContent>
            </Card>

            {!isLoading && paginatedClients.length > 0 && (
              <div className="flex flex-col sm:flex-row items-center justify-end gap-4 sm:gap-6 py-4">
                <div className="flex items-center space-x-2">
                  <p className="text-sm font-medium">Resultados por página</p>
                  <Select
                    value={`${itemsPerPage}`}
                    onValueChange={(value) => {
                      setItemsPerPage(Number(value));
                      setCurrentPage(1);
                    }}
                  >
                    <SelectTrigger className="h-8 w-[70px]">
                      <SelectValue placeholder={itemsPerPage} />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="10">10</SelectItem>
                      <SelectItem value="20">20</SelectItem>
                      <SelectItem value="50">50</SelectItem>
                      <SelectItem value="100">100</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="text-sm font-medium">
                  Página {currentPage} de {totalPages}
                </div>
                <div className="flex space-x-2">
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setCurrentPage(prev => Math.max(prev - 1, 1))}
                    disabled={currentPage === 1}
                  >
                    <ChevronLeft className="h-4 w-4 mr-2" />
                    Anterior
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setCurrentPage(prev => Math.min(prev + 1, totalPages))}
                    disabled={currentPage === totalPages}
                  >
                    Siguiente
                    <ChevronRight className="h-4 w-4 ml-2" />
                  </Button>
                </div>
              </div>
            )}
          </main>
        </div>
      </div>

      <Dialog open={isClientModalOpen} onOpenChange={setIsClientModalOpen}>
        <DialogContent hideCloseButton={true} className="max-w-xl p-0 overflow-hidden rounded-2xl shadow-[0_10px_30px_rgba(59,130,246,0.18)] border-2 border-blue-500 bg-background flex flex-col">
          {/* CABECERA OFICIAL VATOS ALFA */}
          <div className="bg-gradient-to-r from-[#10172b] via-[#1c2847] to-[#12192d] text-white px-4 sm:px-5 py-3 border-b border-blue-900/40 flex items-center justify-between shrink-0 relative overflow-hidden">
            <div className="header-light-beam" aria-hidden="true" />

            <div className="relative z-10 flex items-center justify-between w-full">
              <div className="flex items-center gap-2.5">
                <User className="h-4 w-4 text-slate-300 shrink-0" />
                <div>
                  <DialogTitle className="text-sm sm:text-base font-bold text-white tracking-wide">
                    {editingClient ? 'Editar Cliente' : 'Nuevo Cliente'}
                  </DialogTitle>
                  <DialogDescription className="text-xs text-slate-300">
                    {editingClient ? 'Modifica los datos del cliente.' : 'Registra un nuevo cliente en el sistema.'}
                  </DialogDescription>
                </div>
              </div>

              <button
                type="button"
                onClick={() => {
                  setIsClientModalOpen(false);
                  setEditingClient(null);
                }}
                className="h-8 w-8 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 flex items-center justify-center transition-colors"
                aria-label="Cerrar modal"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>

          <div className="p-4 sm:p-5">
            <NewClientForm
              onFormSubmit={() => {
                setIsClientModalOpen(false);
                setEditingClient(null);
                setQueryKey(prev => prev + 1);
              }}
              onCancel={() => {
                setIsClientModalOpen(false);
                setEditingClient(null);
              }}
              client={editingClient}
            />
          </div>
        </DialogContent>
      </Dialog>

      {selectedClient && (
        <ClientDetailModal
          client={clients.find(c => c.id === selectedClient.id) || selectedClient}
          isOpen={isDetailModalOpen}
          onOpenChange={(open) => {
            setIsDetailModalOpen(open);
            if (!open) setSelectedClient(null);
          }}
          onNewReservation={() => {
            setIsDetailModalOpen(false);
            setReservationInitialData({
              cliente_id: selectedClient.id,
              cliente_nombre: `${selectedClient.nombre} ${selectedClient.apellido || ''}`.trim(),
              local_id: selectedLocalId || undefined,
              fecha: new Date(),
              estado: 'Reservado',
            });
            setIsReservationModalOpen(true);
          }}
        />
      )}

      <NewReservationForm
        isOpen={isReservationModalOpen}
        onOpenChange={(open) => {
          setIsReservationModalOpen(open);
          if (!open) {
            setReservationInitialData(null);
          }
        }}
        initialData={reservationInitialData}
        onFormSubmit={() => {
          setIsReservationModalOpen(false);
          setReservationInitialData(null);
          toast({ title: "Reserva creada exitosamente" });
          handleDataUpdated();
        }}
      />

      <CombineClientsModal
        isOpen={isCombineModalOpen}
        onOpenChange={setIsCombineModalOpen}
        onClientsCombined={handleDataUpdated}
      />

      <UploadClientsModal
        isOpen={isUploadModalOpen}
        onOpenChange={setIsUploadModalOpen}
        onUploadComplete={handleDataUpdated}
      />

      {clientToDelete && (
        <Dialog open={!!clientToDelete} onOpenChange={(open) => {
          if (!open) {
            setClientToDelete(null);
            setDeleteConfirmationText('');
          }
        }}>
          <DialogContent hideCloseButton={true} className="sm:max-w-md p-0 overflow-hidden rounded-2xl shadow-2xl border border-slate-800 bg-background">
            {/* Header Oficial Vatos Alfa */}
            <div className="bg-gradient-to-r from-[#10172b] via-[#1c2847] to-[#12192d] text-white p-4 sm:p-5 border-b border-[#2d3a60]/60 flex items-center justify-between shrink-0 relative overflow-hidden">
              <div className="header-light-beam" aria-hidden="true" />
              <div className="relative z-10 flex items-center gap-3 min-w-0">
                <AlertTriangle className="h-5 w-5 text-red-400 shrink-0" />
                <div>
                  <DialogTitle className="text-base sm:text-lg font-bold text-white tracking-wide">
                    ¿Eliminar Cliente?
                  </DialogTitle>
                  <DialogDescription className="text-xs text-slate-300">
                    Esta acción no se puede deshacer
                  </DialogDescription>
                </div>
              </div>
              <Button
                variant="ghost"
                size="icon"
                onClick={() => {
                  setClientToDelete(null);
                  setDeleteConfirmationText('');
                }}
                className="h-8 w-8 rounded-lg text-slate-300 hover:text-white hover:bg-white/10 shrink-0"
              >
                <X className="h-4 w-4" />
              </Button>
            </div>

            <div className="p-5 space-y-4">
              <p className="text-xs text-muted-foreground leading-relaxed">
                Esta acción eliminará permanentemente al cliente <strong className="text-foreground">{clientToDelete.nombre} {clientToDelete.apellido}</strong> y todo su historial asociado (citas, ventas y notas).
              </p>
              <div className="space-y-1.5">
                <Label htmlFor="delete-confirm" className="text-xs font-semibold text-foreground">
                  Para confirmar, escribe <strong className="text-destructive font-mono">ELIMINAR</strong>
                </Label>
                <Input
                  id="delete-confirm"
                  value={deleteConfirmationText}
                  onChange={(e) => setDeleteConfirmationText(e.target.value)}
                  placeholder="ELIMINAR"
                  className="h-9 rounded-xl border-border/80 focus-visible:ring-destructive"
                  autoFocus
                />
              </div>
            </div>

            <div className="p-4 bg-muted/20 border-t border-border/60 flex items-center justify-end gap-2">
              <Button
                variant="outline"
                type="button"
                onClick={() => {
                  setClientToDelete(null);
                  setDeleteConfirmationText('');
                }}
                className="rounded-xl h-9 text-xs"
              >
                Cancelar
              </Button>
              <Button
                type="button"
                onClick={(e) => {
                  e.preventDefault();
                  handleDeleteClient();
                }}
                disabled={deleteConfirmationText !== 'ELIMINAR'}
                className="bg-destructive hover:bg-destructive/90 text-destructive-foreground rounded-xl h-9 px-4 text-xs font-semibold shadow-sm"
              >
                Sí, eliminar cliente
              </Button>
            </div>
          </DialogContent>
        </Dialog>
      )}

      <Dialog open={isDownloadModalOpen} onOpenChange={setIsDownloadModalOpen}>
        <DialogContent hideCloseButton={true} className="sm:max-w-md p-0 overflow-hidden rounded-2xl shadow-2xl border border-slate-800 bg-background">
          {/* Header Oficial Vatos Alfa */}
          <div className="bg-gradient-to-r from-[#10172b] via-[#1c2847] to-[#12192d] text-white p-4 sm:p-5 border-b border-[#2d3a60]/60 flex items-center justify-between shrink-0 relative overflow-hidden">
            <div className="header-light-beam" aria-hidden="true" />
            <div className="relative z-10 flex items-center justify-between w-full">
              <div className="flex items-center gap-3 min-w-0">
                <ShieldAlert className="h-5 w-5 text-slate-300 shrink-0" />
                <div>
                  <DialogTitle className="text-base sm:text-lg font-bold text-white tracking-wide">
                    Requiere Autorización
                  </DialogTitle>
                  <DialogDescription className="text-xs text-slate-300">
                    Descarga segura de listado de clientes
                  </DialogDescription>
                </div>
              </div>
              <Button
                variant="ghost"
                size="icon"
                onClick={() => {
                  setAuthCode('');
                  setIsDownloadModalOpen(false);
                }}
                className="h-8 w-8 rounded-lg text-slate-300 hover:text-white hover:bg-white/10 shrink-0"
              >
                <X className="h-4 w-4" />
              </Button>
            </div>
          </div>

          <div className="p-5 space-y-4">
            <p className="text-xs text-muted-foreground leading-relaxed">
              Para descargar este listado completo con información sensible, es necesario un código de autorización de administrador.
            </p>
            <div className="space-y-1.5">
              <Label htmlFor="auth-code" className="text-xs font-semibold text-foreground">
                Código de Autorización
              </Label>
              <Input
                id="auth-code"
                type="password"
                placeholder="Ingresa el código de autorización"
                value={authCode}
                onChange={e => setAuthCode(e.target.value)}
                onKeyDown={e => {
                  if (e.key === 'Enter') {
                    handleDownloadRequest();
                  }
                }}
                className="h-9 rounded-xl border-border/80 focus-visible:ring-blue-500"
                autoFocus
              />
            </div>
          </div>

          <div className="p-4 bg-muted/20 border-t border-border/60 flex items-center justify-end gap-2">
            <Button
              variant="outline"
              type="button"
              onClick={() => {
                setAuthCode('');
                setIsDownloadModalOpen(false);
              }}
              className="rounded-xl h-9 text-xs"
            >
              Cancelar
            </Button>
            <Button
              type="button"
              onClick={handleDownloadRequest}
              disabled={isDownloading}
              className="btn-vatos-alfa rounded-xl h-9 px-4 text-xs font-bold text-white shadow-md"
            >
              {isDownloading ? (
                <span className="flex items-center gap-1.5">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  <span>Procesando...</span>
                </span>
              ) : (
                <span className="flex items-center gap-1.5">
                  <Download className="h-3.5 w-3.5" />
                  <span>Aceptar y Descargar</span>
                </span>
              )}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
