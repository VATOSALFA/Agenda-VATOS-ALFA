'use client';

import React, { useState, useEffect, useMemo } from 'react';
import { useAuth } from '@/contexts/firebase-auth-context';
import { db } from '@/lib/firebase-client';
import { doc, getDoc, setDoc, onSnapshot, Timestamp } from 'firebase/firestore';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { Badge } from '@/components/ui/badge';
import { Label } from '@/components/ui/label';
import {
    Sparkles,
    Calendar,
    Sliders,
    Save,
    RefreshCw,
    CheckCircle2,
    Smartphone,
    Globe,
} from 'lucide-react';
import { useToast } from '@/hooks/use-toast';
import { logAuditAction } from '@/lib/audit-logger';
import { cn } from '@/lib/utils';
import {
    BarberPoleSvg,
    CupidHeartSvg,
    DiaMadresButterflySvg,
    DiaMadresFloralHeartSvg,
    DiaPadreGentlemanSvg,
    HalloweenSpiderDropSvg,
    HalloweenZombieSvg,
    PrimaveraCenterFlowerSvg,
    PrimaveraGrassStripSvg,
} from '@/components/shared/header-seasonal-theme';
import { PatriasFlagSvg } from '@/components/shared/patrias-header-fireworks';
import { NavidadFrostCornerSvg } from '@/components/shared/navidad-header-snow';

export type TemaTemporadaId =
    | 'ninguno'
    | 'halloween'
    | 'dia_muertos'
    | 'navidad'
    | 'ano_nuevo'
    | 'san_valentin'
    | 'primavera'
    | 'dia_madres'
    | 'dia_padre'
    | 'patrias';

export interface TemporadaAppConfig {
    activo: boolean;
    mostrarEnApp: boolean;
    mostrarEnWeb: boolean;
    mostrarEnAgenda: boolean;
    modo: 'automatico' | 'manual';
    temaForzado: TemaTemporadaId;
    intensidad: 'sutil' | 'normal';
    actualizado_el?: any;
    actualizado_por?: string;
}

export const DEFAULT_TEMPORADA_CONFIG: TemporadaAppConfig = {
    activo: true,
    mostrarEnApp: true,
    mostrarEnWeb: true,
    mostrarEnAgenda: true,
    modo: 'automatico',
    temaForzado: 'halloween',
    intensidad: 'sutil',
};

export const TEMAS_CATALOGO: {
    id: TemaTemporadaId;
    nombre: string;
    emoji: string;
    fechasAuto: string;
    descripcion: string;
}[] = [
    {
        id: 'halloween',
        nombre: 'Halloween Nocturno (Zombie & Araña)',
        emoji: '🧟',
        fechasAuto: '12 al 29 de Octubre',
        descripcion:
            'Zombie en el espacio libre de la cabecera + telarañas, bandada de murciélagos volando de izquierda a derecha en la franja azul y araña Viuda Negra descolgándose hacia abajo repetidamente.',
    },
    {
        id: 'dia_muertos',
        nombre: 'Día de Muertos (Cempasúchil & Calaverita)',
        emoji: '🌼',
        fechasAuto: '30 de Octubre al 4 de Noviembre',
        descripcion:
            'Calaverita de azúcar y papel picado en el espacio libre de la cabecera + lluvia continua de flores de Cempasúchil 3D en la franja azul.',
    },
    {
        id: 'navidad',
        nombre: 'Navidad & Invierno (Muñeco de Nieve + Escarcha & Nevada)',
        emoji: '⛄',
        fechasAuto: '25 de Noviembre al 30 de Diciembre',
        descripcion:
            'Muñeco de nieve animado en el espacio libre de la franja azul con nevada que se acumula en ciclo + esquinas congeladas realistas con escarcha de hielo.',
    },
    {
        id: 'ano_nuevo',
        nombre: 'Año Nuevo & Día de Reyes (Corona + Desfile de Carritos y Soldaditos)',
        emoji: '👑',
        fechasAuto: '31 de Diciembre al 7 de Enero',
        descripcion:
            'Corona de Reyes Magos en el espacio libre de la cabecera + desfile animado de carritos de juguete y soldaditos marchando sobre la franja azul.',
    },
    {
        id: 'san_valentin',
        nombre: 'San Valentín (Corazón Flechado & Pétalos)',
        emoji: '💘',
        fechasAuto: '1 al 16 de Febrero',
        descripcion:
            'Corazón rubí 3D atravesado por una flecha de Cupido detallada en el espacio libre de la cabecera + lluvia de corazones y pétalos en la franja azul.',
    },
    {
        id: 'primavera',
        nombre: 'Inicio de Primavera (Pasto & Flores)',
        emoji: '🌸',
        fechasAuto: '18 al 26 de Marzo',
        descripcion:
            'Pasto verde fresco en la base de la franja azul superior acompañado de flores coloridas y ramo primaveral mecido por la brisa.',
    },
    {
        id: 'dia_madres',
        nombre: 'Día de las Madres (Corazón Floral & Mariposas)',
        emoji: '💐',
        fechasAuto: '1 al 12 de Mayo',
        descripcion:
            'Corazón floral realista con rosas 3D y listón dorado satinado en el espacio libre de la cabecera + mariposas y pétalos suaves en la franja azul.',
    },
    {
        id: 'dia_padre',
        nombre: 'Día del Padre (Caballero Papá Alfa)',
        emoji: '🕶️',
        fechasAuto: '10 al 22 de Junio',
        descripcion:
            'Caballero Papá Alfa con fedora, lentes oscuros, barba perfilada y moño dorado en el espacio libre + Barber Poles girando, navajas cromadas y destellos en la franja azul.',
    },
    {
        id: 'patrias',
        nombre: 'Fiestas Patrias México (Bandera & Juegos Artificiales)',
        emoji: '🎆',
        fechasAuto: '1 al 17 de Septiembre',
        descripcion:
            'Bandera de México 3D ondeando en el espacio libre de la cabecera + fuegos artificiales realistas en 60fps con cohetes ascendentes y estelas luminosas tricolores.',
    },
];

export function detectAutoSeason(date = new Date()): TemaTemporadaId {
    const month = date.getMonth() + 1;
    const day = date.getDate();

    if (month === 1 && day >= 1 && day <= 7) return 'ano_nuevo';
    if (month === 2 && day >= 1 && day <= 16) return 'san_valentin';
    if (month === 3 && day >= 18 && day <= 26) return 'primavera';
    if (month === 5 && day >= 1 && day <= 12) return 'dia_madres';
    if (month === 6 && day >= 10 && day <= 22) return 'dia_padre';
    if (month === 9 && day >= 1 && day <= 17) return 'patrias';
    if (month === 10 && day >= 12 && day <= 29) return 'halloween';
    if ((month === 10 && day >= 30) || (month === 11 && day <= 4)) return 'dia_muertos';
    if ((month === 11 && day >= 25) || (month === 12 && day <= 30)) return 'navidad';
    if (month === 12 && day === 31) return 'ano_nuevo';

    return 'ninguno';
}

export function TemporadasAppManager() {
    const { user } = useAuth();
    const { toast } = useToast();

    const [config, setConfig] = useState<TemporadaAppConfig>(DEFAULT_TEMPORADA_CONFIG);
    const [loading, setLoading] = useState(true);
    const [saving, setSaving] = useState(false);

    useEffect(() => {
        let isMounted = true;
        setLoading(true);

        const unsub = onSnapshot(
            doc(db, 'configuracion', 'app_movil'),
            (snap) => {
                if (!isMounted) return;
                setLoading(false);
                if (snap.exists()) {
                    const data = snap.data();
                    const rawTemp = data?.temporada_config || data?.pase_alfa?.temporada_config;

                    if (rawTemp) {
                        const savedTheme =
                            rawTemp.temaForzado === 'buen_fin' || rawTemp.temaForzado === 'aniversario'
                                ? 'halloween'
                                : rawTemp.temaForzado || 'halloween';

                        setConfig({
                            activo: rawTemp.activo !== undefined ? Boolean(rawTemp.activo) : true,
                            mostrarEnApp: rawTemp.mostrarEnApp !== undefined ? Boolean(rawTemp.mostrarEnApp) : true,
                            mostrarEnWeb: rawTemp.mostrarEnWeb !== undefined ? Boolean(rawTemp.mostrarEnWeb) : true,
                            mostrarEnAgenda: rawTemp.mostrarEnAgenda !== undefined ? Boolean(rawTemp.mostrarEnAgenda) : true,
                            modo: rawTemp.modo === 'manual' ? 'manual' : 'automatico',
                            temaForzado: savedTheme,
                            intensidad: rawTemp.intensidad === 'normal' ? 'normal' : 'sutil',
                        });
                    }
                }
            },
            (err) => {
                console.warn('Error escuchando temporada_config:', err);
                if (isMounted) setLoading(false);
            }
        );

        return () => {
            isMounted = false;
            unsub();
        };
    }, []);

    const autoDetectedTheme = useMemo(() => detectAutoSeason(new Date()), []);

    const activeEffectiveTheme: TemaTemporadaId = useMemo(() => {
        if (!config.activo) return 'ninguno';
        if (config.modo === 'manual') return config.temaForzado;
        return autoDetectedTheme;
    }, [config, autoDetectedTheme]);

    const persistConfig = async (nextConfig: TemporadaAppConfig, silent = false) => {
        setConfig(nextConfig);
        setSaving(true);
        try {
            const effectiveTheme = !nextConfig.activo
                ? 'ninguno'
                : nextConfig.modo === 'manual'
                ? nextConfig.temaForzado
                : autoDetectedTheme;

            const payload: TemporadaAppConfig = {
                activo: Boolean(nextConfig.activo),
                mostrarEnApp: Boolean(nextConfig.mostrarEnApp !== false),
                mostrarEnWeb: Boolean(nextConfig.mostrarEnWeb !== false),
                mostrarEnAgenda: Boolean(nextConfig.mostrarEnAgenda !== false),
                modo: nextConfig.modo,
                temaForzado: nextConfig.temaForzado,
                intensidad: nextConfig.intensidad,
                actualizado_el: Timestamp.now(),
                actualizado_por: user?.email || 'admin',
            };

            await Promise.all([
                setDoc(
                    doc(db, 'configuracion', 'app_movil'),
                    {
                        temporada_config: payload,
                        actualizado_el: Timestamp.now(),
                    },
                    { merge: true }
                ),
                setDoc(
                    doc(db, 'configuracion', 'pase_alfa'),
                    {
                        temporada_config: payload,
                        actualizado_el: Timestamp.now(),
                    },
                    { merge: true }
                ),
                setDoc(
                    doc(db, 'settings', 'website'),
                    {
                        temporada_config: payload,
                        actualizado_el: Timestamp.now(),
                    },
                    { merge: true }
                ),
            ]);

            if (!silent) {
                const meta = TEMAS_CATALOGO.find((t) => t.id === effectiveTheme);
                toast({
                    title: nextConfig.activo
                        ? `¡Efecto Activo: ${meta ? `${meta.emoji} ${meta.nombre}` : 'Modo Calendario'}!`
                        : 'Efectos de Temporada Desactivados',
                    description: 'Sincronizado en tiempo real con la App Móvil, el Sitio Web y la Agenda.',
                });
            }
        } catch (err: any) {
            toast({
                title: 'Error al sincronizar temporada',
                description: err?.message || 'No se pudo guardar la configuración de temporada.',
                variant: 'destructive',
            });
        } finally {
            setSaving(false);
        }
    };

    const handleSave = async () => {
        await persistConfig(config, false);
        await logAuditAction({
            action: 'ACTUALIZAR_TEMPORADA_APP',
            userId: user?.uid || (user as any)?.id || 'admin',
            userName: user?.displayName || user?.email || 'Administrador',
            details: `Efectos de temporada actualizados. Activo: ${config.activo}, Modo: ${config.modo}, Tema: ${activeEffectiveTheme}`,
            severity: 'info',
        });
    };

    if (loading) {
        return (
            <div className="flex items-center justify-center py-12 text-muted-foreground text-xs gap-2">
                <RefreshCw className="h-4 w-4 animate-spin text-[#C5A880]" />
                <span>Cargando configuración de temporadas...</span>
            </div>
        );
    }

    const currentThemeMeta = TEMAS_CATALOGO.find((t) => t.id === activeEffectiveTheme);

    return (
        <div className="space-y-5">
            {/* Barra Superior con Interruptor Maestro y Guardar */}
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-4 rounded-xl border border-[#C5A880]/40 bg-gradient-to-r from-[#10172b] via-[#18223f] to-[#10172b] text-white shadow-md">
                <div className="space-y-1">
                    <div className="flex items-center gap-2">
                        <Sparkles className="h-5 w-5 text-[#C5A880]" />
                        <h3 className="text-base sm:text-lg font-extrabold tracking-tight">
                            Ambientación Realista 3D por Temporada
                        </h3>
                        <Badge
                            className={cn(
                                'text-[10px] px-2 py-0.5 font-bold',
                                config.activo
                                    ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                                    : 'bg-slate-700 text-slate-300'
                            )}
                        >
                            {config.activo ? 'Sincronizado en Vivo' : 'Desactivado'}
                        </Badge>
                    </div>
                    <p className="text-xs text-slate-300 max-w-2xl">
                        Sincronización simultánea en la App Móvil, el Sitio Web de reservas y la Agenda (para Staff y Recepción). Haz clic en cualquier festividad para activarla en vivo.
                    </p>
                </div>

                <div className="flex items-center gap-3 self-end sm:self-center">
                    <div className="flex items-center gap-2 bg-white/10 px-3 py-1.5 rounded-lg border border-white/15">
                        <span className="text-xs font-medium text-slate-200">Mostrar Efectos</span>
                        <Switch
                            checked={config.activo}
                            onCheckedChange={(val) => {
                                persistConfig({ ...config, activo: val });
                            }}
                        />
                    </div>

                    <Button
                        onClick={handleSave}
                        disabled={saving}
                        className="bg-[#C5A880] hover:bg-[#b09268] text-black font-bold text-xs shadow-md flex items-center gap-1.5 h-9 px-4 rounded-xl"
                    >
                        {saving ? (
                            <>
                                <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                                <span>Sincronizando...</span>
                            </>
                        ) : (
                            <>
                                <Save className="h-3.5 w-3.5" />
                                <span>Guardar Temporada</span>
                            </>
                        )}
                    </Button>
                </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
                {/* Columna Izquierda (2/3): Canales, Modo y Selección de Tema */}
                <div className="lg:col-span-2 space-y-5">
                    {/* 0. Canales de Visualización (¿Dónde mostrar los efectos?) */}
                    <Card className="border-border/60 shadow-xs">
                        <CardHeader className="pb-3">
                            <CardTitle className="text-sm font-bold flex items-center gap-2">
                                <Sliders className="h-4 w-4 text-[#C5A880]" />
                                Canales de Visualización (¿Dónde mostrar las ambientaciones?)
                            </CardTitle>
                            <CardDescription className="text-xs">
                                Elige con precisión en qué plataformas activar la ambientación temática festiva.
                            </CardDescription>
                        </CardHeader>
                        <CardContent className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                            {/* 1. App Móvil */}
                            <div className="p-3.5 rounded-xl border border-border/60 bg-muted/20 flex flex-col justify-between gap-3">
                                <div className="space-y-1">
                                    <div className="flex items-center justify-between">
                                        <div className="flex items-center gap-1.5">
                                            <Smartphone className="h-4 w-4 text-[#C5A880]" />
                                            <span className="text-xs font-bold text-foreground">App Móvil</span>
                                        </div>
                                        <Switch
                                            checked={config.mostrarEnApp}
                                            onCheckedChange={(val) => persistConfig({ ...config, mostrarEnApp: val })}
                                        />
                                    </div>
                                    <p className="text-[11px] text-muted-foreground leading-relaxed">
                                        Clientes en la aplicación móvil de VATOS ALFA (iOS & Android).
                                    </p>
                                </div>
                                <Badge className={cn("text-[9px] px-1.5 py-0 font-bold w-fit", config.mostrarEnApp ? "bg-emerald-500/20 text-emerald-400 border-emerald-500/40" : "bg-slate-700 text-slate-400")}>
                                    {config.mostrarEnApp ? '✓ Activo en App' : '✕ Oculto en App'}
                                </Badge>
                            </div>

                            {/* 2. Página Web */}
                            <div className="p-3.5 rounded-xl border border-border/60 bg-muted/20 flex flex-col justify-between gap-3">
                                <div className="space-y-1">
                                    <div className="flex items-center justify-between">
                                        <div className="flex items-center gap-1.5">
                                            <Globe className="h-4 w-4 text-[#C5A880]" />
                                            <span className="text-xs font-bold text-foreground">Página Web</span>
                                        </div>
                                        <Switch
                                            checked={config.mostrarEnWeb}
                                            onCheckedChange={(val) => persistConfig({ ...config, mostrarEnWeb: val })}
                                        />
                                    </div>
                                    <p className="text-[11px] text-muted-foreground leading-relaxed">
                                        Portal de agendamiento en línea para clientes desde PC y navegadores móviles.
                                    </p>
                                </div>
                                <Badge className={cn("text-[9px] px-1.5 py-0 font-bold w-fit", config.mostrarEnWeb ? "bg-emerald-500/20 text-emerald-400 border-emerald-500/40" : "bg-slate-700 text-slate-400")}>
                                    {config.mostrarEnWeb ? '✓ Activo en Web' : '✕ Oculto en Web'}
                                </Badge>
                            </div>

                            {/* 3. Agenda Staff & Recepción */}
                            <div className="p-3.5 rounded-xl border border-border/60 bg-muted/20 flex flex-col justify-between gap-3">
                                <div className="space-y-1">
                                    <div className="flex items-center justify-between">
                                        <div className="flex items-center gap-1.5">
                                            <Calendar className="h-4 w-4 text-[#C5A880]" />
                                            <span className="text-xs font-bold text-foreground">Agenda Staff</span>
                                        </div>
                                        <Switch
                                            checked={config.mostrarEnAgenda}
                                            onCheckedChange={(val) => persistConfig({ ...config, mostrarEnAgenda: val })}
                                        />
                                    </div>
                                    <p className="text-[11px] text-muted-foreground leading-relaxed">
                                        Panel diario de citas, cobros y ventas para barberos y recepción.
                                    </p>
                                </div>
                                <Badge className={cn("text-[9px] px-1.5 py-0 font-bold w-fit", config.mostrarEnAgenda ? "bg-emerald-500/20 text-emerald-400 border-emerald-500/40" : "bg-slate-700 text-slate-400")}>
                                    {config.mostrarEnAgenda ? '✓ Activo en Agenda' : '✕ Oculto en Agenda'}
                                </Badge>
                            </div>
                        </CardContent>
                    </Card>

                    {/* 1. Selector de Modo: Automático vs Manual */}
                    <Card className="border-border/60 shadow-xs">
                        <CardHeader className="pb-3">
                            <CardTitle className="text-sm font-bold flex items-center gap-2">
                                <Calendar className="h-4 w-4 text-[#C5A880]" />
                                Modo de Activación Anual
                            </CardTitle>
                            <CardDescription className="text-xs">
                                Elige si la app cambia sola según el calendario de festividades de México o si deseas fijar un tema manualmente hoy mismo.
                            </CardDescription>
                        </CardHeader>
                        <CardContent className="space-y-4">
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                {/* Automático */}
                                <div
                                    onClick={() => persistConfig({ ...config, activo: true, modo: 'automatico' })}
                                    className={cn(
                                        'cursor-pointer p-4 rounded-xl border transition-all relative flex flex-col justify-between',
                                        config.modo === 'automatico'
                                            ? 'border-[#C5A880] bg-[#C5A880]/10 ring-1 ring-[#C5A880]'
                                            : 'border-border/60 bg-muted/20 hover:bg-muted/40'
                                    )}
                                >
                                    {config.modo === 'automatico' && (
                                        <CheckCircle2 className="h-4 w-4 text-[#C5A880] absolute top-3 right-3" />
                                    )}
                                    <div>
                                        <div className="flex items-center gap-2 mb-1">
                                            <Calendar className="h-4 w-4 text-[#C5A880]" />
                                            <span className="text-xs font-bold text-foreground">Automático por Calendario</span>
                                            <Badge className="bg-[#C5A880] text-black text-[9px] px-1.5 py-0 h-3.5 font-bold">
                                                Recomendado
                                            </Badge>
                                        </div>
                                        <p className="text-[11px] text-muted-foreground leading-relaxed">
                                            Recorre automáticamente las 9 festividades del año y vuelve al modo normal cuando concluye cada fecha.
                                        </p>
                                    </div>
                                    <div className="mt-3 pt-2 border-t border-border/40 text-[11px] font-semibold text-[#C5A880]">
                                        Detectado hoy:{' '}
                                        {autoDetectedTheme === 'ninguno'
                                            ? 'Sin festividad hoy (Modo normal)'
                                            : TEMAS_CATALOGO.find((t) => t.id === autoDetectedTheme)?.nombre}
                                    </div>
                                </div>

                                {/* Manual */}
                                <div
                                    onClick={() => persistConfig({ ...config, activo: true, modo: 'manual' })}
                                    className={cn(
                                        'cursor-pointer p-4 rounded-xl border transition-all relative flex flex-col justify-between',
                                        config.modo === 'manual'
                                            ? 'border-blue-500 bg-blue-500/10 ring-1 ring-blue-500'
                                            : 'border-border/60 bg-muted/20 hover:bg-muted/40'
                                    )}
                                >
                                    {config.modo === 'manual' && (
                                        <CheckCircle2 className="h-4 w-4 text-blue-500 absolute top-3 right-3" />
                                    )}
                                    <div>
                                        <div className="flex items-center gap-2 mb-1">
                                            <Sliders className="h-4 w-4 text-blue-500" />
                                            <span className="text-xs font-bold text-foreground">Selección Manual</span>
                                        </div>
                                        <p className="text-[11px] text-muted-foreground leading-relaxed">
                                            Tú decides qué efecto mostrar en este momento sin importar la fecha del año (ideal para previsualizar o celebrar eventos).
                                        </p>
                                    </div>
                                    <div className="mt-3 pt-2 border-t border-border/40 text-[11px] font-semibold text-blue-400">
                                        Sincronización inmediata al tocar cualquier tarjeta
                                    </div>
                                </div>
                            </div>

                            {/* Selector de Intensidad */}
                            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pt-2 border-t border-border/40">
                                <div>
                                    <Label className="text-xs font-bold">Densidad de Elementos Visuales</Label>
                                    <p className="text-[11px] text-muted-foreground">
                                        Ajusta la cantidad de elementos animados en pantalla.
                                    </p>
                                </div>
                                <div className="flex items-center gap-1.5">
                                    {(['sutil', 'normal'] as const).map((nivel) => (
                                        <Button
                                            key={nivel}
                                            type="button"
                                            size="sm"
                                            variant={config.intensidad === nivel ? 'default' : 'outline'}
                                            onClick={() => persistConfig({ ...config, intensidad: nivel })}
                                            className={cn(
                                                'h-8 text-xs font-semibold capitalize px-3',
                                                config.intensidad === nivel && 'bg-[#202A49] text-white'
                                            )}
                                        >
                                            {nivel === 'sutil' ? '✨ Sutil (Elegante)' : '🎉 Normal (Festivo)'}
                                        </Button>
                                    ))}
                                </div>
                            </div>
                        </CardContent>
                    </Card>

                    {/* 2. Catálogo Anual de Festividades */}
                    <Card className="border-border/60 shadow-xs">
                        <CardHeader className="pb-3">
                            <CardTitle className="text-sm font-bold">
                                Calendario Anual de Festividades ({TEMAS_CATALOGO.length} Temas Realistas)
                            </CardTitle>
                            <CardDescription className="text-xs">
                                Haz clic en cualquier festividad para activarla y verla en tiempo real tanto en el simulador como en la App Móvil.
                            </CardDescription>
                        </CardHeader>
                        <CardContent className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                            {TEMAS_CATALOGO.map((tema) => {
                                const isCurrentActive = activeEffectiveTheme === tema.id && config.activo;
                                return (
                                    <div
                                        key={tema.id}
                                        onClick={() => {
                                            persistConfig({
                                                ...config,
                                                activo: true,
                                                modo: 'manual',
                                                temaForzado: tema.id,
                                            });
                                        }}
                                        className={cn(
                                            'cursor-pointer p-3.5 rounded-xl border transition-all flex flex-col justify-between gap-2',
                                            isCurrentActive
                                                ? 'border-[#C5A880] bg-[#C5A880]/10 ring-1 ring-[#C5A880] shadow-xs'
                                                : 'border-border/60 bg-card hover:border-border hover:bg-muted/20'
                                        )}
                                    >
                                        <div className="space-y-1.5">
                                            <div className="flex items-center justify-between gap-2">
                                                <div className="flex items-center gap-2">
                                                    <span className="text-lg">{tema.emoji}</span>
                                                    <span className="text-xs font-bold text-foreground">
                                                        {tema.nombre}
                                                    </span>
                                                </div>
                                                {isCurrentActive && (
                                                    <Badge className="bg-emerald-500 text-black text-[9px] font-black px-1.5 py-0 h-4">
                                                        ACTIVO
                                                    </Badge>
                                                )}
                                            </div>
                                            <p className="text-[11px] text-muted-foreground leading-relaxed">
                                                {tema.descripcion}
                                            </p>
                                        </div>

                                        <div className="flex items-center justify-between pt-2 border-t border-border/40 text-[10px]">
                                            <span className="text-muted-foreground font-medium">Fecha automática:</span>
                                            <span className="font-semibold text-[#C5A880]">{tema.fechasAuto}</span>
                                        </div>
                                    </div>
                                );
                            })}
                        </CardContent>
                    </Card>
                </div>

                {/* Columna Derecha (1/3): Simulador Realista en Vivo */}
                <Card className="border-border/60 shadow-xs flex flex-col justify-between overflow-hidden h-fit sticky top-4">
                    <CardHeader className="pb-3 border-b border-border/40">
                        <CardTitle className="text-sm font-bold flex items-center gap-2">
                            <Smartphone className="h-4 w-4 text-[#C5A880]" />
                            Vista Previa Realista 3D
                        </CardTitle>
                        <CardDescription className="text-xs">
                            Emblema centrado en el espacio libre + animaciones dentro de la franja azul superior.
                        </CardDescription>
                    </CardHeader>

                    <CardContent className="p-4 flex flex-col items-center justify-center">
                        {/* Marco de Teléfono */}
                        <div className="w-full max-w-[280px] min-h-[270px] rounded-[30px] border-4 border-slate-800 bg-[#F8F9FC] shadow-2xl overflow-hidden relative flex flex-col justify-between">
                            {/* Capa de Efectos Realistas sobre todo el teléfono */}
                            <div className="absolute inset-0 pointer-events-none z-20 overflow-hidden">
                                {/* 1. HALLOWEEN: Zombie + Telarañas + Murciélagos volando L->R en Franja Azul + Araña larga descolgándose */}
                                {activeEffectiveTheme === 'halloween' && (
                                    <>
                                        <div className="absolute top-0 left-0 right-0 h-16 bg-gradient-to-r from-[#10172b] via-[#1c2847] to-[#12192d] border-b border-blue-500/40 overflow-hidden flex items-end justify-between px-3 z-30">
                                            {/* Telaraña izquierda + murciélago volando */}
                                            <div className="relative h-full flex items-center gap-1.5">
                                                <svg className="w-12 h-12 self-start opacity-70 -ml-3" viewBox="0 0 72 72" fill="none">
                                                    <path d="M0 0 L68 10 M0 0 L54 34 M0 0 L34 54 M0 0 L10 68" stroke="rgba(226,232,240,0.45)" strokeWidth="1" />
                                                    <path d="M18 3 Q14 11 10 14 Q6 17 3 18 M34 5 Q28 19 21 26 Q14 33 5 36" stroke="rgba(226,232,240,0.35)" strokeWidth="0.9" />
                                                </svg>
                                                <svg width="20" height="15" viewBox="0 0 32 24" className="animate-pulse">
                                                    <path
                                                        d="M16 14 C13 7, 5 4, 1 9 C5 10, 6 13, 8 15 C11 13, 14 14, 16 18 C18 14, 21 13, 24 15 C26 13, 27 10, 31 9 C27 4, 19 7, 16 14 Z"
                                                        fill="#0F172A"
                                                        stroke="#F97316"
                                                        strokeWidth="0.9"
                                                    />
                                                </svg>
                                            </div>

                                            {/* Personaje Zombie en el espacio libre */}
                                            <div className="relative z-10 mb-[1px]">
                                                <HalloweenZombieSvg width={44} height={48} />
                                            </div>

                                            {/* Murciélago + Telaraña derecha */}
                                            <div className="relative h-full flex items-center gap-1.5">
                                                <svg width="18" height="14" viewBox="0 0 32 24" className="animate-pulse">
                                                    <path
                                                        d="M16 14 C13 7, 5 4, 1 9 C5 10, 6 13, 8 15 C11 13, 14 14, 16 18 C18 14, 21 13, 24 15 C26 13, 27 10, 31 9 C27 4, 19 7, 16 14 Z"
                                                        fill="#0F172A"
                                                        stroke="#F97316"
                                                        strokeWidth="0.9"
                                                    />
                                                </svg>
                                                <svg className="w-12 h-12 self-start opacity-70 -mr-3" viewBox="0 0 72 72" fill="none">
                                                    <path d="M72 0 L4 10 M72 0 L18 34 M72 0 L38 54 M72 0 L62 68" stroke="rgba(226,232,240,0.45)" strokeWidth="1" />
                                                    <path d="M54 3 Q58 11 62 14 Q66 17 69 18 M38 5 Q44 19 51 26 Q58 33 67 36" stroke="rgba(226,232,240,0.35)" strokeWidth="0.9" />
                                                </svg>
                                            </div>
                                        </div>

                                        {/* Araña Viuda Negra descolgándose por debajo de la franja azul */}
                                        <div
                                            className="absolute -top-6 right-5 z-40 animate-bounce"
                                            style={{ animationDuration: '3.4s' }}
                                        >
                                            <HalloweenSpiderDropSvg width={36} height={134} threadLength={96} />
                                        </div>
                                    </>
                                )}

                                {/* 2. DÍA DE MUERTOS: Calaverita en Espacio Libre + Flores Cempasúchil en Franja Azul */}
                                {activeEffectiveTheme === 'dia_muertos' && (
                                    <div className="absolute top-0 left-0 right-0 h-16 bg-gradient-to-r from-[#10172b] via-[#1c2847] to-[#12192d] border-b border-blue-500/40 overflow-hidden flex items-center justify-between px-3 z-30">
                                        <svg width="20" height="20" viewBox="0 0 40 40" className="animate-pulse">
                                            {[0, 45, 90, 135, 180, 225, 270, 315].map((deg) => (
                                                <path
                                                    key={deg}
                                                    d="M20 20 C16.5 11, 15.5 4.5, 18.2 3.5 C19.3 3, 20.7 3, 21.8 3.5 C24.5 4.5, 23.5 11, 20 20 Z"
                                                    fill="#F97316"
                                                    transform={`rotate(${deg} 20 20)`}
                                                />
                                            ))}
                                            <circle cx="20" cy="20" r="4" fill="#FACC15" />
                                        </svg>

                                        <svg className="relative z-10 w-11 h-11" viewBox="0 0 60 60">
                                            <path d="M10 0 L50 0 L50 11 L43 7 L36 11 L30 7 L24 11 L17 7 L10 11 Z" fill="#9333EA" opacity="0.85" />
                                            <path
                                                d="M17 30 C17 16, 43 16, 43 30 C43 35.5, 39 39.5, 36.5 42 L36.5 48.5 C36.5 51, 23.5 51, 23.5 48.5 L23.5 42 C21 39.5, 17 35.5, 17 30 Z"
                                                fill="#FFFBEB"
                                                stroke="#F59E0B"
                                                strokeWidth="1.2"
                                            />
                                            <circle cx="25" cy="31" r="4" fill="#1E1B4B" stroke="#F97316" strokeWidth="1" />
                                            <circle cx="35" cy="31" r="4" fill="#1E1B4B" stroke="#F97316" strokeWidth="1" />
                                            <circle cx="25" cy="31" r="1.4" fill="#FACC15" />
                                            <circle cx="35" cy="31" r="1.4" fill="#FACC15" />
                                            <path d="M30 35 L27.8 39 L32.2 39 Z" fill="#1E1B4B" />
                                            <line x1="24.5" y1="45" x2="35.5" y2="45" stroke="#1E1B4B" strokeWidth="1.1" />
                                        </svg>

                                        <svg width="20" height="20" viewBox="0 0 40 40" className="animate-pulse">
                                            {[0, 45, 90, 135, 180, 225, 270, 315].map((deg) => (
                                                <path
                                                    key={deg}
                                                    d="M20 20 C16.5 11, 15.5 4.5, 18.2 3.5 C19.3 3, 20.7 3, 21.8 3.5 C24.5 4.5, 23.5 11, 20 20 Z"
                                                    fill="#F97316"
                                                    transform={`rotate(${deg} 20 20)`}
                                                />
                                            ))}
                                            <circle cx="20" cy="20" r="4" fill="#FACC15" />
                                        </svg>
                                    </div>
                                )}

                                {/* 3. NAVIDAD: Muñeco de nieve + escarcha en esquinas + nieve acumulándose en franja azul superior */}
                                {activeEffectiveTheme === 'navidad' && (
                                    <>
                                        <div className="absolute top-0 left-0 right-0 h-16 bg-gradient-to-r from-[#10172b] via-[#1c2847] to-[#12192d] border-b border-blue-500/40 overflow-hidden flex items-end justify-center z-30">
                                            {/* Escarcha superior izquierda y derecha */}
                                            <div className="absolute top-0 left-0">
                                                <NavidadFrostCornerSvg corner="tl" width={78} height={38} />
                                            </div>
                                            <div className="absolute top-0 right-0">
                                                <NavidadFrostCornerSvg corner="tr" width={78} height={38} />
                                            </div>

                                            {/* Banco de nieve simulado en vista previa */}
                                            <svg className="absolute bottom-0 left-0 w-full h-3.5" viewBox="0 0 300 14" preserveAspectRatio="none">
                                                <path
                                                    d="M0 14 L0 8 Q35 2 75 7 Q120 12 165 5 Q215 1 255 7 Q280 10 300 6 L300 14 Z"
                                                    fill="#FFFFFF"
                                                />
                                            </svg>

                                            {/* Copos cayendo en franja */}
                                            <div className="absolute inset-0 flex justify-around items-start pt-1.5">
                                                {[0, 1, 2, 3, 4, 5].map((i) => (
                                                    <span
                                                        key={i}
                                                        className="w-1.5 h-1.5 rounded-full bg-white/85 animate-pulse"
                                                        style={{ marginTop: (i % 3) * 10 }}
                                                    />
                                                ))}
                                            </div>

                                            {/* Muñeco de nieve en espacio libre */}
                                            <svg className="relative z-10 w-10 h-11 mb-[1px]" viewBox="0 0 64 68" fill="none">
                                                <circle cx="32" cy="49" r="14" fill="#FFFFFF" stroke="#CBD5E1" strokeWidth="1" />
                                                <circle cx="32" cy="28" r="10.5" fill="#FFFFFF" stroke="#CBD5E1" strokeWidth="1" />
                                                <circle cx="28.5" cy="26.5" r="1.4" fill="#0F172A" />
                                                <circle cx="35.5" cy="26.5" r="1.4" fill="#0F172A" />
                                                <path d="M32 28.5 L40 30 L32 31 Z" fill="#F97316" />
                                                <rect x="23" y="36" width="18" height="4" rx="2" fill="#DC2626" />
                                                <rect x="21" y="16.5" width="22" height="3" rx="1.5" fill="#0F172A" />
                                                <rect x="25" y="5" width="14" height="12" rx="1.5" fill="#1E293B" />
                                                <rect x="25" y="13.5" width="14" height="2.8" fill="#DC2626" />
                                            </svg>
                                        </div>

                                        {/* Escarcha inferior en vista previa */}
                                        <div className="absolute bottom-0 left-0 z-30">
                                            <NavidadFrostCornerSvg corner="bl" width={48} height={32} />
                                        </div>
                                        <div className="absolute bottom-0 right-0 z-30">
                                            <NavidadFrostCornerSvg corner="br" width={48} height={32} />
                                        </div>
                                    </>
                                )}

                                {/* 4. AÑO NUEVO & DÍA DE REYES: Corona en espacio libre + carritos y soldaditos en franja azul */}
                                {activeEffectiveTheme === 'ano_nuevo' && (
                                    <div className="absolute top-0 left-0 right-0 h-16 bg-gradient-to-r from-[#10172b] via-[#1c2847] to-[#12192d] border-b border-blue-500/40 overflow-hidden flex items-end justify-between px-3 z-30">
                                        {/* Soldadito + Carrito Rojo */}
                                        <div className="flex items-end gap-1.5 mb-[1px]">
                                            <svg width="16" height="24" viewBox="0 0 32 46" fill="none">
                                                <path d="M10.5 7 C10.5 5.5, 21.5 5.5, 21.5 7 L20.5 14.5 L11.5 14.5 Z" fill="#0F172A" />
                                                <circle cx="16" cy="19.5" r="4.2" fill="#FDE68A" />
                                                <rect x="10.5" y="23.8" width="11" height="10.5" rx="2" fill="#DC2626" />
                                                <rect x="11.5" y="34.2" width="3.8" height="8" fill="#E2E8F0" />
                                                <rect x="16.7" y="34.2" width="3.8" height="8" fill="#E2E8F0" />
                                            </svg>
                                            <svg width="42" height="22" viewBox="0 0 76 40">
                                                <line x1="4" y1="10" x2="11" y2="10" stroke="#FBBF24" strokeWidth="2" />
                                                <circle cx="3.5" cy="6.5" r="3" stroke="#F59E0B" strokeWidth="1.6" fill="none" />
                                                <circle cx="3.5" cy="13.5" r="3" stroke="#F59E0B" strokeWidth="1.6" fill="none" />
                                                <path
                                                    d="M12 26 C12 20, 16 18, 22 18 L29 10 C33 7, 45 7, 50 11 L57 18 L66 19 C71 20, 73 23, 73 27 L72 30 C72 31.5, 70 32, 67 32 L16 32 C13 32, 12 30, 12 26 Z"
                                                    fill="#EF4444"
                                                />
                                                <path d="M31 11.5 C34 9, 44 9, 48 12 L53 18 L25 18 Z" fill="#38BDF8" />
                                                <circle cx="25" cy="31" r="6" fill="#0F172A" />
                                                <circle cx="25" cy="31" r="3" fill="#E2E8F0" />
                                                <circle cx="58" cy="31" r="6" fill="#0F172A" />
                                                <circle cx="58" cy="31" r="3" fill="#E2E8F0" />
                                            </svg>
                                        </div>

                                        {/* Corona de Reyes Magos en el centro libre */}
                                        <svg className="w-11 h-9 mb-2 shrink-0" viewBox="0 0 86 68">
                                            <path
                                                d="M14 42 L10 16 L26 28 L40 10 L54 28 L70 16 L66 42 Z"
                                                fill="#F59E0B"
                                                stroke="#78350F"
                                                strokeWidth="1.2"
                                            />
                                            <rect x="13" y="42" width="54" height="7" rx="3" fill="#F59E0B" stroke="#78350F" strokeWidth="0.8" />
                                            <circle cx="26" cy="36" r="2.8" fill="#10B981" />
                                            <circle cx="40" cy="35" r="3.4" fill="#EF4444" />
                                            <circle cx="54" cy="36" r="2.8" fill="#3B82F6" />
                                        </svg>

                                        {/* Soldadito Azul + Carrito Azul */}
                                        <div className="flex items-end gap-1.5 mb-[1px]">
                                            <svg width="16" height="24" viewBox="0 0 32 46" fill="none">
                                                <path d="M10.5 7 C10.5 5.5, 21.5 5.5, 21.5 7 L20.5 14.5 L11.5 14.5 Z" fill="#0F172A" />
                                                <circle cx="16" cy="19.5" r="4.2" fill="#FDE68A" />
                                                <rect x="10.5" y="23.8" width="11" height="10.5" rx="2" fill="#1D4ED8" />
                                                <rect x="11.5" y="34.2" width="3.8" height="8" fill="#E2E8F0" />
                                                <rect x="16.7" y="34.2" width="3.8" height="8" fill="#E2E8F0" />
                                            </svg>
                                            <svg width="40" height="21" viewBox="0 0 76 40">
                                                <path
                                                    d="M12 26 C12 20, 16 18, 22 18 L29 10 C33 7, 45 7, 50 11 L57 18 L66 19 C71 20, 73 23, 73 27 L72 30 C72 31.5, 70 32, 67 32 L16 32 C13 32, 12 30, 12 26 Z"
                                                    fill="#2563EB"
                                                />
                                                <path d="M31 11.5 C34 9, 44 9, 48 12 L53 18 L25 18 Z" fill="#BAE6FD" />
                                                <circle cx="25" cy="31" r="6" fill="#0F172A" />
                                                <circle cx="25" cy="31" r="3" fill="#E2E8F0" />
                                                <circle cx="58" cy="31" r="6" fill="#0F172A" />
                                                <circle cx="58" cy="31" r="3" fill="#E2E8F0" />
                                            </svg>
                                        </div>
                                    </div>
                                )}

                                {/* 5. SAN VALENTÍN: Corazón con Flecha Detallada en Espacio Libre + Corazones y Pétalos en Franja Azul */}
                                {activeEffectiveTheme === 'san_valentin' && (
                                    <div className="absolute top-0 left-0 right-0 h-16 bg-gradient-to-r from-[#10172b] via-[#1c2847] to-[#12192d] border-b border-blue-500/40 overflow-hidden flex items-center justify-between px-3 z-30">
                                        <div className="flex items-center gap-2 opacity-90">
                                            <svg width="16" height="16" viewBox="0 0 32 32" className="animate-pulse">
                                                <path
                                                    d="M16 27 C16 27, 4 19.5, 4 10.5 C4 6, 7.5 3, 11.5 3 C14 3, 16 5, 16 7 C16 5, 18 3, 20.5 3 C24.5 3, 28 6, 28 10.5 C28 19.5, 16 27, 16 27 Z"
                                                    fill="#E11D48"
                                                />
                                            </svg>
                                        </div>

                                        <div className="relative z-10 flex items-center justify-center">
                                            <CupidHeartSvg width={46} height={42} />
                                        </div>

                                        <div className="flex items-center gap-2 opacity-90">
                                            <svg width="16" height="16" viewBox="0 0 32 32" className="animate-pulse">
                                                <path
                                                    d="M16 27 C16 27, 4 19.5, 4 10.5 C4 6, 7.5 3, 11.5 3 C14 3, 16 5, 16 7 C16 5, 18 3, 20.5 3 C24.5 3, 28 6, 28 10.5 C28 19.5, 16 27, 16 27 Z"
                                                    fill="#FB7185"
                                                />
                                            </svg>
                                        </div>
                                    </div>
                                )}

                                {/* 6. DÍA DE LAS MADRES: Corazón Floral Realista en Espacio Libre + Mariposas y Pétalos en Franja Azul */}
                                {activeEffectiveTheme === 'dia_madres' && (
                                    <div className="absolute top-0 left-0 right-0 h-16 bg-gradient-to-r from-[#10172b] via-[#1c2847] to-[#12192d] border-b border-blue-500/40 overflow-hidden flex items-center justify-between px-3 z-30">
                                        <div className="flex items-center gap-1.5">
                                            <div className="animate-pulse">
                                                <DiaMadresButterflySvg width={22} height={18} variant={0} />
                                            </div>
                                            <svg width="14" height="14" viewBox="0 0 28 28">
                                                <path
                                                    d="M14 4 C20 5, 23 11, 20 18 C17.5 23, 12 24.5, 8 21.5 C5 18.5, 6 11.5, 10 7.5 C11.5 5.5, 12.8 4.2, 14 4 Z"
                                                    fill="#E11D48"
                                                />
                                            </svg>
                                        </div>

                                        <div className="relative z-10 flex items-center justify-center">
                                            <DiaMadresFloralHeartSvg width={48} height={45} />
                                        </div>

                                        <div className="flex items-center gap-1.5">
                                            <svg width="14" height="14" viewBox="0 0 28 28">
                                                <path
                                                    d="M14 4 C20 5, 23 11, 20 18 C17.5 23, 12 24.5, 8 21.5 C5 18.5, 6 11.5, 10 7.5 C11.5 5.5, 12.8 4.2, 14 4 Z"
                                                    fill="#FB7185"
                                                />
                                            </svg>
                                            <div className="animate-pulse">
                                                <DiaMadresButterflySvg width={20} height={16} variant={1} />
                                            </div>
                                        </div>
                                    </div>
                                )}

                                {/* 7. PRIMAVERA: Pasto en la base + Flores Coloridas en Franja Azul */}
                                {activeEffectiveTheme === 'primavera' && (
                                    <div className="absolute top-0 left-0 right-0 h-16 bg-gradient-to-r from-[#10172b] via-[#1c2847] to-[#12192d] border-b border-blue-500/40 overflow-hidden flex items-end justify-between px-3 z-30">
                                        <div className="absolute bottom-0 left-0 right-0">
                                            <PrimaveraGrassStripSvg />
                                        </div>

                                        <svg width="24" height="28" viewBox="0 0 36 36" className="relative z-10 mb-[2px]">
                                            <path d="M18 36 Q16 24 18 14" stroke="#22C55E" strokeWidth="2.4" fill="none" />
                                            {[0, 60, 120, 180, 240, 300].map((deg) => (
                                                <path
                                                    key={deg}
                                                    d="M18 14 C15 10, 16 6, 18 5 C20 6, 21 10, 18 14 Z"
                                                    fill="#FBBF24"
                                                    transform={`rotate(${deg} 18 14)`}
                                                />
                                            ))}
                                            <circle cx="18" cy="14" r="2.8" fill="#EA580C" />
                                        </svg>

                                        <div className="relative z-10 mb-[1px]">
                                            <PrimaveraCenterFlowerSvg width={48} height={46} />
                                        </div>

                                        <svg width="24" height="28" viewBox="0 0 36 36" className="relative z-10 mb-[2px]">
                                            <path d="M18 36 Q20 24 18 14" stroke="#22C55E" strokeWidth="2.4" fill="none" />
                                            {[0, 60, 120, 180, 240, 300].map((deg) => (
                                                <path
                                                    key={deg}
                                                    d="M18 14 C15 10, 16 6, 18 5 C20 6, 21 10, 18 14 Z"
                                                    fill="#38BDF8"
                                                    transform={`rotate(${deg} 18 14)`}
                                                />
                                            ))}
                                            <circle cx="18" cy="14" r="2.8" fill="#FEF08A" />
                                        </svg>
                                    </div>
                                )}

                                {/* 8. DÍA DEL PADRE: Caballero Papá Alfa + Barber Poles y Herramientas en Franja Azul */}
                                {activeEffectiveTheme === 'dia_padre' && (
                                    <div className="absolute top-0 left-0 right-0 h-16 bg-gradient-to-r from-[#10172b] via-[#1c2847] to-[#12192d] border-b border-blue-500/40 overflow-hidden flex items-end justify-between px-3 z-30">
                                        <div className="flex items-center gap-2 mb-[2px]">
                                            <BarberPoleSvg width={15} height={36} idSuffix="prevLeft" />
                                            <svg width="16" height="16" viewBox="0 0 36 36">
                                                <line x1="12" y1="24" x2="26" y2="9" stroke="#E2E8F0" strokeWidth="2.1" strokeLinecap="round" />
                                                <line x1="24" y1="24" x2="10" y2="9" stroke="#CBD5E1" strokeWidth="2.1" strokeLinecap="round" />
                                                <circle cx="10.5" cy="25.5" r="3.5" stroke="#C5A880" strokeWidth="1.5" fill="none" />
                                                <circle cx="25.5" cy="25.5" r="3.5" stroke="#C5A880" strokeWidth="1.5" fill="none" />
                                            </svg>
                                        </div>

                                        <div className="relative z-10 mb-[1px]">
                                            <DiaPadreGentlemanSvg width={46} height={48} />
                                        </div>

                                        <div className="flex items-center gap-2 mb-[2px]">
                                            <svg width="12" height="12" viewBox="0 0 24 24">
                                                <path d="M12 2 L14.4 9.6 L22 12 L14.4 14.4 L12 22 L9.6 14.4 L2 12 L9.6 9.6 Z" fill="#C5A880" />
                                            </svg>
                                            <BarberPoleSvg width={15} height={36} idSuffix="prevRight" />
                                        </div>
                                    </div>
                                )}

                                {/* 9. FIESTAS PATRIAS: Bandera Ondeando en Espacio Libre + Juegos Artificiales Realistas en Franja Azul */}
                                {activeEffectiveTheme === 'patrias' && (
                                    <div className="absolute top-0 left-0 right-0 h-16 bg-gradient-to-r from-[#10172b] via-[#1c2847] to-[#12192d] border-b border-blue-500/40 overflow-hidden flex items-center justify-between px-2.5 z-30">
                                        <svg width="42" height="42" viewBox="0 0 64 64" className="animate-pulse">
                                            {[0, 36, 72, 108, 144, 180, 216, 252, 288, 324].map((deg) => (
                                                <g key={deg} transform={`rotate(${deg} 32 32)`}>
                                                    <path d="M32 30 Q35 19 32 9" stroke="#10B981" strokeWidth="1.7" strokeLinecap="round" fill="none" />
                                                    <circle cx="32" cy="7.5" r="1.7" fill="#FBBF24" />
                                                </g>
                                            ))}
                                            <circle cx="32" cy="32" r="4.5" fill="#FFFFFF" opacity="0.9" />
                                        </svg>

                                        <div className="relative z-10">
                                            <PatriasFlagSvg width={50} height={45} />
                                        </div>

                                        <svg width="42" height="42" viewBox="0 0 64 64" className="animate-pulse">
                                            {[0, 36, 72, 108, 144, 180, 216, 252, 288, 324].map((deg) => (
                                                <g key={deg} transform={`rotate(${deg} 32 32)`}>
                                                    <path d="M32 30 Q35 19 32 9" stroke="#EF4444" strokeWidth="1.7" strokeLinecap="round" fill="none" />
                                                    <circle cx="32" cy="7.5" r="1.7" fill="#FFFFFF" />
                                                </g>
                                            ))}
                                            <circle cx="32" cy="32" r="4.5" fill="#FBBF24" opacity="0.9" />
                                        </svg>
                                    </div>
                                )}
                            </div>

                            {/* Header Simulado Vatos Alfa */}
                            <div className="bg-[#202A49] px-4 pt-5 pb-3.5 text-white relative">
                                <div className="flex items-center justify-between relative z-10">
                                    <div>
                                        <p className="text-[10px] font-black tracking-wider text-[#C5A880]">
                                            VATOS ALFA
                                        </p>
                                        <p className="text-xs font-bold text-white">Hola, Caballero</p>
                                    </div>
                                    <div className="h-7 px-2 rounded-full bg-white/10 flex items-center text-[10px] text-blue-200 font-semibold">
                                        📍 Cipreses
                                    </div>
                                </div>
                            </div>

                            {/* Cuerpo Simulado del Inicio */}
                            <div className="p-3.5 pb-6 space-y-2.5 text-slate-800 relative z-10">
                                <div className="rounded-xl bg-[#202A49] p-3 text-white shadow-sm">
                                    <div className="flex items-center justify-between mb-1">
                                        <span className="text-[9px] uppercase tracking-wider text-[#C5A880] font-bold">
                                            Pase Alfa Club
                                        </span>
                                        <span className="text-[10px] font-bold text-amber-300">
                                            {currentThemeMeta ? `${currentThemeMeta.emoji} Activo` : 'Normal'}
                                        </span>
                                    </div>
                                    <p className="text-xs font-extrabold">Tu Estilo, Tu Rango</p>
                                    <p className="text-[10px] text-slate-300 mt-0.5">
                                        Emblema en esquina + animación temática 3D.
                                    </p>
                                </div>

                                <div className="grid grid-cols-2 gap-2">
                                    <div className="h-14 rounded-lg bg-white border border-slate-200 p-2 flex flex-col justify-center">
                                        <div className="h-2 w-12 bg-slate-200 rounded mb-1.5" />
                                        <div className="h-2 w-16 bg-slate-300 rounded" />
                                    </div>
                                    <div className="h-14 rounded-lg bg-white border border-slate-200 p-2 flex flex-col justify-center">
                                        <div className="h-2 w-12 bg-slate-200 rounded mb-1.5" />
                                        <div className="h-2 w-16 bg-slate-300 rounded" />
                                    </div>
                                </div>
                            </div>
                        </div>

                        {/* Resumen del Estado Actual */}
                        <div className="mt-4 text-center space-y-1">
                            <p className="text-xs font-bold text-foreground">
                                {activeEffectiveTheme === 'ninguno'
                                    ? 'Sin efectos activos actualmente'
                                    : `${currentThemeMeta?.emoji} Mostrando: ${currentThemeMeta?.nombre}`}
                            </p>
                            <p className="text-[11px] text-muted-foreground">
                                {config.modo === 'automatico'
                                    ? 'Modo Automático según el calendario anual'
                                    : 'Modo Manual sincronizado en vivo'}
                            </p>
                        </div>
                    </CardContent>
                </Card>
            </div>
        </div>
    );
}
