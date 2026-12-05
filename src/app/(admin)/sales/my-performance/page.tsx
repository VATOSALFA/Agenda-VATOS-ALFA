'use client';

import { useState, useMemo, useEffect } from "react";
import { format, startOfDay, endOfDay, subDays, startOfMonth, endOfMonth, subMonths, isSameDay } from "date-fns";
import { es } from "date-fns/locale";
import type { DateRange } from "react-day-picker";

import { useAuth } from "@/contexts/firebase-auth-context";
import { useFirestoreQuery } from "@/hooks/use-firestore";
import type { Profesional, Local } from "@/lib/types";
import { useToast } from "@/hooks/use-toast";

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Calendar } from "@/components/ui/calendar";
import { CalendarIcon, Search, Loader2, Shield, Scissors } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { cn } from "@/lib/utils";

import { useInvoicedSales } from "../invoiced/use-invoiced-sales";
import { useCommissionsData } from "../commissions/use-commissions-data";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import {
    Pie, PieChart as RechartsPieChart, ResponsiveContainer, Cell, Tooltip
} from 'recharts';

export default function MyPerformancePage() {
    const { user } = useAuth();
    const { toast } = useToast();

    const [dateRange, setDateRange] = useState<DateRange | undefined>(() => {
        const today = new Date();
        return { from: startOfDay(today), to: endOfDay(today) };
    });
    const [isPopoverOpen, setIsPopoverOpen] = useState(false);
    const [activeFilters, setActiveFilters] = useState<{
        dateRange: DateRange | undefined;
        local: string;
        paymentMethod: string;
        professional: string;
    }>({
        dateRange: undefined,
        local: 'todos',
        paymentMethod: 'todos',
        professional: 'none'
    });

    const [queryKey, setQueryKey] = useState(0);

    const { data: professionals, loading: profLoading } = useFirestoreQuery<Profesional>('profesionales');
    const isAdmin = user?.role === 'Administrador general';
    const autoProfessionalId = professionals?.find(p => p.userId === user?.uid || p.email === user?.email)?.id;
    const [selectedAdminProfId, setSelectedAdminProfId] = useState<string>('');

    const effectiveProfessionalId = autoProfessionalId || (isAdmin ? (selectedAdminProfId || professionals?.find(p => !p.deleted && p.active !== false)?.id || professionals?.[0]?.id) : undefined);
    const activeProf = professionals?.find(p => p.id === effectiveProfessionalId);

    useEffect(() => {
        if (!effectiveProfessionalId) return;

        setActiveFilters(prev => {
            const today = new Date();
            const currentRange = prev.dateRange || dateRange || { from: startOfDay(today), to: endOfDay(today) };
            return {
                dateRange: currentRange,
                local: 'todos',
                paymentMethod: 'todos',
                professional: effectiveProfessionalId
            };
        });
    }, [effectiveProfessionalId]);

    const applyRangeAndSearch = (range: DateRange) => {
        if (!range?.from) return;
        const normalizedRange: DateRange = {
            from: startOfDay(range.from),
            to: endOfDay(range.to || range.from)
        };
        setDateRange(normalizedRange);

        if (!effectiveProfessionalId) {
            toast({ variant: 'destructive', title: 'Error', description: 'No se encontró tu perfil de profesional.' });
            return;
        }

        setActiveFilters({
            dateRange: normalizedRange,
            local: 'todos',
            paymentMethod: 'todos',
            professional: effectiveProfessionalId
        });
        setQueryKey(prev => prev + 1);
    };

    const handleSearch = () => {
        if (!dateRange?.from) {
            if (!effectiveProfessionalId) {
                toast({ variant: 'destructive', title: 'Error', description: 'No se encontró tu perfil de profesional.' });
            }
            return;
        }
        applyRangeAndSearch(dateRange);
    };

    const handleDateSelect = (range: DateRange | undefined) => {
        setDateRange(range);
        if (range?.from && range?.to) {
            setIsPopoverOpen(false);
            applyRangeAndSearch(range);
        }
    };

    const quickPresets = useMemo(() => {
        const today = new Date();
        const prevMonth = subMonths(today, 1);
        return [
            { id: 'today', label: 'Hoy', range: { from: startOfDay(today), to: endOfDay(today) } },
            { id: 'last7', label: '7 días', range: { from: startOfDay(subDays(today, 6)), to: endOfDay(today) } },
            { id: 'thisMonth', label: 'Este mes', range: { from: startOfDay(startOfMonth(today)), to: endOfDay(today) } },
            { id: 'lastMonth', label: 'Mes pasado', range: { from: startOfDay(startOfMonth(prevMonth)), to: endOfDay(endOfMonth(prevMonth)) } },
        ];
    }, []);

    const periodString = dateRange?.from ? (dateRange.to ? `${format(dateRange.from, "dd/MM/yyyy", { locale: es })} - ${format(dateRange.to, "dd/MM/yyyy", { locale: es })}` : format(dateRange.from, "dd/MM/yyyy", { locale: es })) : "Periodo no definido";

    // Hooks for data
    const canSeeVentas = user?.permissions?.includes('ver_mis_ventas') || user?.role === 'Administrador general';
    const canSeeComisiones = user?.permissions?.includes('ver_mis_comisiones') || user?.role === 'Administrador general';
    const canSeePropinas = user?.permissions?.includes('ver_mis_propinas') || user?.role === 'Administrador general';

    const { sales: mySales, loading: loadingSales, salesData } = useInvoicedSales(activeFilters, queryKey);
    const {
        summaryByProfessional: myCommissionsList,
        overallSummary,
        loading: loadingCommissions
    } = useCommissionsData(activeFilters, queryKey);

    const myCommissionSummary = myCommissionsList.find(s => s.professionalId === effectiveProfessionalId);

    // Calculate tips from sales just for this professional
    const myTips = mySales.flatMap(sale => {
        if (!sale.propina || Number(sale.propina) <= 0) return [];
        const explicitDetails = Array.isArray((sale as any).propina_detalles)
            ? (sale as any).propina_detalles.filter((d: any) => d?.barbero_id)
            : [];
        let tipMonto = 0;
        if (explicitDetails.length > 0 && effectiveProfessionalId) {
            const mine = explicitDetails.filter((d: any) => d.barbero_id === effectiveProfessionalId);
            if (mine.length === 0) return [];
            const sum = mine.reduce((acc: number, d: any) => acc + Number(d.monto || 0), 0);
            tipMonto = sum > 0 ? sum : Number(sale.propina) / explicitDetails.length;
        } else {
            const validBarbers = sale.items.filter(i => professionals.some(p => p.id === i.barbero_id));
            if (validBarbers.length === 0) return [];
            tipMonto = Number(sale.propina) / validBarbers.length;
        }
        return [{
            id: sale.id,
            fecha: sale.fecha_hora_venta?.seconds ? new Date(sale.fecha_hora_venta.seconds * 1000) : new Date(sale.fecha_hora_venta),
            monto: tipMonto,
            cliente: sale.client ? `${sale.client.nombre} ${sale.client.apellido || ''}` : 'Cliente General',
            metodo: (sale as any).propina_metodo || sale.metodo_pago
        }];
    });

    const tipSummary = myCommissionSummary ? myCommissionSummary.details.filter(d => d.itemType === 'propina').reduce((acc, curr) => acc + curr.commissionAmount, 0) : 0;

    const isLoading = loadingSales || loadingCommissions || profLoading;

    if (!user) return null;

    if (!profLoading && !effectiveProfessionalId && !isAdmin) {
        return (
            <div className="flex-1 space-y-4 p-4 md:p-8 pt-6">
                <div className="flex items-center justify-between space-y-2">
                    <h2 className="text-3xl font-bold tracking-tight">Mi Rendimiento</h2>
                </div>
                <div className="flex flex-col justify-center items-center h-[50vh] text-center space-y-4 border rounded-xl bg-muted/20">
                    <h2 className="text-2xl font-bold">Perfil de Profesional no encontrado</h2>
                    <p className="text-muted-foreground max-w-md">
                        Para ver tu rendimiento necesitas tener un perfil de profesional asociado a este usuario en el sistema.
                        Pide a un Administrador que te vincule en la sección de Ajustes {">"} Profesionales.
                    </p>
                </div>
            </div>
        );
    }

    return (
        <div className="flex-1 space-y-4 p-4 md:p-8 pt-6">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="space-y-0.5">
                    <h2 className="text-2xl sm:text-3xl font-bold tracking-tight text-foreground">
                        {isAdmin && activeProf ? `Rendimiento de ${activeProf.name}` : 'Mi Rendimiento'}
                    </h2>
                    <p className="text-xs text-muted-foreground">
                        {isAdmin 
                            ? 'Vista de Administrador: Consultando métricas de comisiones, ventas y propinas del barbero' 
                            : 'Consulta tus servicios facturados, comisiones acumuladas y propinas recibidas'}
                    </p>
                </div>

                {isAdmin && professionals && professionals.length > 0 && (
                    <div className="flex items-center gap-2 bg-blue-500/10 border-2 border-blue-500 rounded-xl px-3 py-2 shadow-xs shrink-0">
                        <Shield className="h-4 w-4 text-blue-400 shrink-0" />
                        <span className="text-xs font-semibold text-foreground">Barbero:</span>
                        <Select
                            value={effectiveProfessionalId}
                            onValueChange={(val) => {
                                setSelectedAdminProfId(val);
                                setActiveFilters(prev => ({ ...prev, professional: val }));
                                setQueryKey(k => k + 1);
                            }}
                        >
                            <SelectTrigger className="h-7 w-36 sm:w-44 text-xs font-semibold bg-background border-border/80">
                                <SelectValue placeholder="Seleccionar..." />
                            </SelectTrigger>
                            <SelectContent className="border-2 border-blue-500 rounded-xl shadow-[0_10px_30px_rgba(59,130,246,0.18)]">
                                {professionals.filter(p => !p.deleted && p.active !== false).map(p => (
                                    <SelectItem key={p.id} value={p.id} className="text-xs font-medium cursor-pointer">
                                        {p.name}
                                    </SelectItem>
                                ))}
                            </SelectContent>
                        </Select>
                    </div>
                )}
            </div>

            <Card className="rounded-2xl border border-border/60 shadow-sm">
                <CardHeader className="p-4 pb-2">
                    <CardTitle className="text-base font-semibold">Filtros</CardTitle>
                    <CardDescription className="text-xs">Selecciona el periodo para visualizar tu desempeño.</CardDescription>
                </CardHeader>
                <CardContent className="p-4 pt-2 space-y-3">
                    <div className="flex flex-wrap items-center gap-1.5">
                        {quickPresets.map((preset) => {
                            const isActive = Boolean(
                                activeFilters.dateRange?.from &&
                                activeFilters.dateRange?.to &&
                                isSameDay(activeFilters.dateRange.from, preset.range.from) &&
                                isSameDay(activeFilters.dateRange.to, preset.range.to)
                            );
                            return (
                                <button
                                    key={preset.id}
                                    type="button"
                                    disabled={isLoading || !effectiveProfessionalId}
                                    onClick={() => applyRangeAndSearch(preset.range)}
                                    className={cn(
                                        "text-xs font-semibold px-3 py-1.5 rounded-xl border transition-colors cursor-pointer disabled:opacity-50",
                                        isActive
                                            ? "bg-[#202A49] text-white border-blue-500 shadow-sm"
                                            : "bg-muted/30 text-foreground border-border/60 hover:bg-blue-500/10 hover:text-blue-400 hover:border-blue-500/40"
                                    )}
                                >
                                    {preset.label}
                                </button>
                            );
                        })}
                    </div>
                    <div className="flex flex-col sm:flex-row gap-3 sm:items-end">
                        <div className="space-y-1.5 flex-grow max-w-sm">
                            <label className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">Periodo de tiempo</label>
                            <Popover open={isPopoverOpen} onOpenChange={setIsPopoverOpen}>
                                <PopoverTrigger asChild>
                                    <Button variant={"outline"} className={cn("w-full justify-start text-left font-normal rounded-xl h-10 border-border/60 text-xs sm:text-sm", !dateRange && "text-muted-foreground")}>
                                        <CalendarIcon className="mr-2 h-4 w-4 text-slate-400 shrink-0" />
                                        {dateRange?.from ? (
                                            dateRange.to ? (
                                                <>{format(dateRange.from, "dd MMM, y", { locale: es })} - {format(dateRange.to, "dd MMM, y", { locale: es })}</>
                                            ) : (
                                                format(dateRange.from, "dd MMM, y", { locale: es })
                                            )
                                        ) : (
                                            <span>Seleccionar rango</span>
                                        )}
                                    </Button>
                                </PopoverTrigger>
                                <PopoverContent className="w-auto p-0 border-2 border-blue-500 rounded-xl shadow-[0_10px_30px_rgba(59,130,246,0.18)]" align="start">
                                    <Calendar
                                        initialFocus
                                        mode="range"
                                        defaultMonth={dateRange?.from}
                                        selected={dateRange}
                                        onSelect={handleDateSelect}
                                        numberOfMonths={1}
                                        locale={es}
                                    />
                                </PopoverContent>
                            </Popover>
                        </div>
                        <Button variant="alfa" className="h-10 rounded-xl px-5 text-xs sm:text-sm font-bold text-white shadow-md shrink-0" onClick={handleSearch} disabled={isLoading || !effectiveProfessionalId}>
                            {isLoading ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Search className="mr-2 h-4 w-4" />} Buscar
                        </Button>
                    </div>
                </CardContent>
            </Card>

            <Tabs defaultValue={canSeeVentas ? "ventas" : canSeeComisiones ? "comisiones" : "propinas"} className="space-y-4">
                <TabsList>
                    {canSeeVentas && <TabsTrigger value="ventas">Mis Ventas</TabsTrigger>}
                    {canSeeComisiones && <TabsTrigger value="comisiones">Mis Comisiones</TabsTrigger>}
                    {canSeePropinas && <TabsTrigger value="propinas">Mis Propinas</TabsTrigger>}
                </TabsList>

                {canSeeVentas && (
                    <TabsContent value="ventas" className="space-y-4">
                        <Card>
                            <CardHeader>
                                <CardTitle>Tus Ventas Facturadas</CardTitle>
                                <CardDescription>Ventas donde has participado en el periodo: {periodString}</CardDescription>
                            </CardHeader>
                            <CardContent>
                                {isLoading ? (
                                    <div className="py-12 flex justify-center"><Loader2 className="h-8 w-8 animate-spin" /></div>
                                ) : (
                                    <>
                                        {mySales.length === 0 ? (
                                            <p className="text-center py-6 text-muted-foreground">No tienes ventas registradas en este periodo.</p>
                                        ) : (
                                            <div className="overflow-x-auto">
                                                <Table>
                                                    <TableHeader>
                                                        <TableRow className="h-8 bg-muted/30 hover:bg-muted/30 border-b border-border/60">
                                                            <TableHead className="py-1 px-3 text-xs font-semibold">Fecha</TableHead>
                                                            <TableHead className="py-1 px-3 text-xs font-semibold">Cliente</TableHead>
                                                            <TableHead className="py-1 px-3 text-xs font-semibold">Concepto</TableHead>
                                                            <TableHead className="py-1 px-3 text-xs font-semibold text-right">Total</TableHead>
                                                        </TableRow>
                                                    </TableHeader>
                                                    <TableBody>
                                                        {mySales.map(sale => {
                                                            const dateObj = sale.fecha_hora_venta?.seconds ? new Date(sale.fecha_hora_venta.seconds * 1000) : new Date(sale.fecha_hora_venta);
                                                            const myItems = sale.items.filter(i => i.barbero_id === effectiveProfessionalId);
                                                            const concepts = myItems.map(i => i.nombre).join(', ');
                                                            const clientDisplayName = sale.client
                                                                ? `${sale.client.nombre} ${sale.client.apellido || ''}`.trim()
                                                                : (sale.cliente_nombre || 'Cliente');
                                                            const saleTotalDisplay = (sale.monto_pagado_real !== undefined && sale.monto_pagado_real < sale.total)
                                                                ? sale.monto_pagado_real
                                                                : sale.total;

                                                            return (
                                                                <TableRow key={sale.id} className="h-9 hover:bg-muted/30 transition-colors border-b border-border/40">
                                                                    <TableCell className="py-1.5 px-3 text-xs whitespace-nowrap">{format(dateObj, 'PP p', { locale: es })}</TableCell>
                                                                    <TableCell className="py-1.5 px-3 text-xs">{clientDisplayName}</TableCell>
                                                                    <TableCell className="py-1.5 px-3 text-xs">{concepts}</TableCell>
                                                                    <TableCell className="py-1.5 px-3 text-xs text-right font-semibold text-foreground whitespace-nowrap">${Number(saleTotalDisplay || 0).toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</TableCell>
                                                                </TableRow>
                                                            );
                                                        })}
                                                    </TableBody>
                                                </Table>
                                            </div>
                                        )}
                                    </>
                                )}
                            </CardContent>
                        </Card>
                    </TabsContent>
                )}

                {canSeeComisiones && (
                    <TabsContent value="comisiones" className="space-y-4">
                        <div className="grid gap-4 md:grid-cols-2">
                            <Card>
                                <CardHeader className="pb-2">
                                    <CardTitle className="text-lg">Tus Ventas Acumuladas</CardTitle>
                                </CardHeader>
                                <CardContent>
                                    <div className="text-3xl font-bold">${(myCommissionSummary?.totalSales || 0).toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</div>
                                    <p className="text-sm text-muted-foreground mt-1">Este es el total de la venta de tus servicios/productos.</p>
                                </CardContent>
                            </Card>
                            <Card>
                                <CardHeader className="pb-2">
                                    <CardTitle className="text-lg text-primary">Tus Comisiones Generadas</CardTitle>
                                </CardHeader>
                                <CardContent>
                                    <div className="text-3xl font-bold text-primary">${(myCommissionSummary?.totalCommission || 0).toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</div>
                                    <p className="text-sm text-muted-foreground mt-1">Este es el monto que te corresponde de comisión (incluyendo propinas).</p>
                                </CardContent>
                            </Card>
                        </div>

                        <Card>
                            <CardHeader>
                                <CardTitle>Detalle de Comisiones</CardTitle>
                                <CardDescription>Desglose de los cobros en el periodo: {periodString}</CardDescription>
                            </CardHeader>
                            <CardContent>
                                {isLoading ? (
                                    <div className="py-12 flex justify-center"><Loader2 className="h-8 w-8 animate-spin" /></div>
                                ) : (
                                    <>
                                        {!myCommissionSummary || myCommissionSummary.details.length === 0 ? (
                                            <p className="text-center py-6 text-muted-foreground">No generaste comisiones en este periodo.</p>
                                        ) : (
                                            <div className="overflow-x-auto">
                                                <Table>
                                                    <TableHeader>
                                                        <TableRow className="h-8 bg-muted/30 hover:bg-muted/30 border-b border-border/60">
                                                            <TableHead className="py-1 px-3 text-xs font-semibold">Concepto</TableHead>
                                                            <TableHead className="py-1 px-3 text-xs font-semibold">Tipo</TableHead>
                                                            <TableHead className="py-1 px-3 text-xs font-semibold text-right">Monto Venta</TableHead>
                                                            <TableHead className="py-1 px-3 text-xs font-semibold text-right">Comisión</TableHead>
                                                        </TableRow>
                                                    </TableHeader>
                                                    <TableBody>
                                                        {myCommissionSummary.details.map((detail, index) => (
                                                            <TableRow key={index} className="h-9 hover:bg-muted/30 transition-colors border-b border-border/40">
                                                                <TableCell className="py-1.5 px-3 text-xs font-medium">{detail.itemName}</TableCell>
                                                                <TableCell className="py-1.5 px-3 text-xs capitalize">{detail.itemType}</TableCell>
                                                                <TableCell className="py-1.5 px-3 text-xs text-right whitespace-nowrap">${detail.saleAmount.toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</TableCell>
                                                                <TableCell className="py-1.5 px-3 text-xs text-right text-primary font-bold whitespace-nowrap">${detail.commissionAmount.toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</TableCell>
                                                            </TableRow>
                                                        ))}
                                                    </TableBody>
                                                </Table>
                                            </div>
                                        )}
                                    </>
                                )}
                            </CardContent>
                        </Card>
                    </TabsContent>
                )}

                {canSeePropinas && (
                    <TabsContent value="propinas" className="space-y-4">
                        <Card>
                            <CardHeader className="pb-2">
                                <CardTitle className="text-lg text-primary">Total Propinas</CardTitle>
                                <CardDescription>Acumulado de propinas que te dejaron tus clientes en este periodo.</CardDescription>
                            </CardHeader>
                            <CardContent>
                                <div className="text-4xl font-bold text-primary">${tipSummary.toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</div>
                            </CardContent>
                        </Card>

                        <Card>
                            <CardHeader>
                                <CardTitle>Desglose de Propinas</CardTitle>
                            </CardHeader>
                            <CardContent>
                                {isLoading ? (
                                    <div className="py-12 flex justify-center"><Loader2 className="h-8 w-8 animate-spin" /></div>
                                ) : (
                                    <>
                                        {!myCommissionSummary || myCommissionSummary.details.filter(d => d.itemType === 'propina').length === 0 ? (
                                            <p className="text-center py-6 text-muted-foreground">No recibiste propinas en este periodo.</p>
                                        ) : (
                                            <div className="overflow-x-auto">
                                                <Table>
                                                    <TableHeader>
                                                        <TableRow className="h-8 bg-muted/30 hover:bg-muted/30 border-b border-border/60">
                                                            <TableHead className="py-1 px-3 text-xs font-semibold">Cliente</TableHead>
                                                            <TableHead className="py-1 px-3 text-xs font-semibold">Concepto</TableHead>
                                                            <TableHead className="py-1 px-3 text-xs font-semibold text-right">Monto Propina</TableHead>
                                                        </TableRow>
                                                    </TableHeader>
                                                    <TableBody>
                                                        {myCommissionSummary.details.filter(d => d.itemType === 'propina').map((prop, idx) => (
                                                            <TableRow key={idx} className="h-9 hover:bg-muted/30 transition-colors border-b border-border/40">
                                                                <TableCell className="py-1.5 px-3 text-xs">{prop.clientName || 'Cliente'}</TableCell>
                                                                <TableCell className="py-1.5 px-3 text-xs">{prop.itemName}</TableCell>
                                                                <TableCell className="py-1.5 px-3 text-xs text-right font-bold text-blue-400 whitespace-nowrap">+${prop.commissionAmount.toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</TableCell>
                                                            </TableRow>
                                                        ))}
                                                    </TableBody>
                                                </Table>
                                            </div>
                                        )}
                                    </>
                                )}
                            </CardContent>
                        </Card>
                    </TabsContent>
                )}
            </Tabs>
        </div>
    );
}
