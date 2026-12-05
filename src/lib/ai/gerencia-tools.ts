import { z } from 'zod';
import crypto from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { FieldValue, Timestamp } from 'firebase-admin/firestore';
import { format, startOfDay, endOfDay, startOfWeek, endOfWeek, parseISO } from 'date-fns';
import { es } from 'date-fns/locale';
import { ai } from '@/ai/genkit';
import { getDb } from '@/lib/firebase-server';
import { sanitizeExternalUntrustedText } from '@/lib/ai/ceo-security';
import { getMexicoDateInfo } from '@/lib/ai/agent-utils';
import { DEFAULT_BOOKING_RULES, isOpeningHourTime, type ReglasReservasConfig } from '@/lib/booking-rules';
import { resolveActiveBranchLocation } from '@/lib/branch-location-helper';
import { parseClientCustomDuration } from '@/lib/client-notes-helper';
import {
  findBarber,
  matchesBarber,
  getBarberScheduleForDay,
  getDayOfWeekKey,
  timeToMinutes,
  minutesToTime,
  parseTimeToHHmm,
  calculateBarberFreeSlots,
  normalizeName,
  stringSimilarity,
  BarberDayScheduleInfo,
} from '@/lib/ai/barber-schedule-helper';

export interface JanetCallerContext {
  operatorName: string;
  operatorRole: string;
  operatorId: string;
  assistantName: string;
}

export const janetCallerStorage = new AsyncLocalStorage<JanetCallerContext>();

export function getCallerInfo(quienSolicita?: string) {
  const store = janetCallerStorage.getStore();
  let rawName = quienSolicita?.trim() || store?.operatorName || 'Beatriz Elizarraga Casas';
  rawName = rawName.replace(/\s+/g, ' ').trim();
  const lower = rawName.toLowerCase();
  const operatorName =
    lower.includes('alejandro') || lower.includes('alex') || lower.includes('dueño')
      ? 'Alejandro Pacheco'
      : lower.includes('beatriz') || lower.includes('bety')
      ? 'Beatriz Elizarraga Casas'
      : rawName;

  const assistantName =
    store?.assistantName ||
    (store?.operatorRole === 'Administrador general' || operatorName.includes('Alejandro')
      ? 'Janeth CEO'
      : 'Janeth Gerencia');
  const creatorDisplay = `${assistantName} (${operatorName})`;
  const auditUserId =
    store?.operatorId ||
    (operatorName.includes('Alejandro')
      ? 'JxK6BLZPOBcBpjnuVZPsgmIHbZ12'
      : 'hNeyJQv56jfJgXnGbzqeDo9L4u73');
  const auditUserRole =
    store?.operatorRole ||
    (operatorName.includes('Alejandro') ? 'Administrador general' : 'Administrador local');

  return {
    operatorName,
    assistantName,
    creatorDisplay,
    auditUserId,
    auditUserRole,
  };
}

function toDateSafe(val: any): Date | null {
  if (!val) return null;
  if (val instanceof Date) return isNaN(val.getTime()) ? null : val;
  if (typeof val?.toDate === 'function') {
    const d = val.toDate();
    return d instanceof Date && !isNaN(d.getTime()) ? d : null;
  }
  if (typeof val?.seconds === 'number') {
    return new Date(val.seconds * 1000);
  }
  if (typeof val?._seconds === 'number') {
    return new Date(val._seconds * 1000);
  }
  if (typeof val === 'string' || typeof val === 'number') {
    const d = new Date(val);
    return isNaN(d.getTime()) ? null : d;
  }
  return null;
}

function formatTimeMx(val: any): string {
  const d = toDateSafe(val);
  if (!d) return 'Sin hora';
  return d.toLocaleTimeString('es-MX', {
    timeZone: 'America/Mexico_City',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

function round2(n: number): number {
  return Math.round((Number(n) || 0) * 100) / 100;
}

// ============================================================================
// 1. CONSULTAR OPERACIÓN DEL DÍA (CITAS, VENTAS, HORARIOS Y MOVIMIENTOS)
// ============================================================================
export const consultarOperacionDiaSucursalTool = ai.defineTool(
  {
    name: 'consultar_operacion_dia_sucursal',
    description:
      'Consulta las citas/reservas, las ventas facturadas, los horarios, descansos y bloqueos de los barberos, y los movimientos operativos de una fecha específica (por defecto hoy). Úsala SIEMPRE que pregunten si un barbero está bloqueado, si su horario está cerrado, si tiene citas, o cómo va la operación del día.',
    inputSchema: z.object({
      fecha: z
        .string()
        .optional()
        .describe('Fecha a consultar en formato YYYY-MM-DD. Si se omite, consulta el día de hoy en Querétaro.'),
      filtroClienteOBarbero: z
        .string()
        .optional()
        .describe('Opcional: nombre o apodo del barbero (ej. "Lalo", "Bety", "Lupita", "Alfredo") o nombre del cliente.'),
    }),
  },
  async ({ fecha, filtroClienteOBarbero }) => {
    const db = getDb();
    const { todayIso } = getMexicoDateInfo();
    const targetDate = (fecha && /^\d{4}-\d{2}-\d{2}$/.test(fecha.trim())) ? fecha.trim() : todayIso;
    const filterNorm = (filtroClienteOBarbero || '').toLowerCase().trim();

    const startDay = new Date(`${targetDate}T00:00:00.000-06:00`);
    const endDay = new Date(`${targetDate}T23:59:59.999-06:00`);

    const [profSnap, resSnap, blocksSnap, salesSnap, journeySnap, localesSnap] = await Promise.all([
      db.collection('profesionales').get(),
      db.collection('reservas').where('fecha', '==', targetDate).get(),
      db.collection('bloqueos_horario').where('fecha', '==', targetDate).get(),
      db
        .collection('ventas')
        .where('fecha_hora_venta', '>=', Timestamp.fromDate(startDay))
        .where('fecha_hora_venta', '<=', Timestamp.fromDate(endDay))
        .get(),
      db.collection('jornadas_especiales').where('fecha', '==', targetDate).get(),
      db.collection('locales').limit(5).get(),
    ]);

    const activeProfessionals: any[] = [];
    const profMap = new Map<string, { id: string; nombre: string; publicName: string; localId: string; raw: any }>();

    profSnap.forEach((d) => {
      const p = d.data();
      if (!p.deleted) {
        const item = {
          id: d.id,
          name: p.name || '',
          publicName: p.publicName || p.name || 'Barbero',
          displayName: p.publicName || p.name || 'Barbero',
          localId: p.local_id || '',
          raw: { id: d.id, ...p },
        };
        profMap.set(d.id, {
          id: d.id,
          nombre: item.displayName,
          publicName: item.publicName,
          localId: item.localId,
          raw: item.raw,
        });
        if (p.active !== false) {
          activeProfessionals.push(item.raw);
        }
      }
    });

    // Check if query targets a specific barber
    const targetedBarber = filterNorm ? findBarber(filterNorm, activeProfessionals) : null;

    // Build comprehensive schedule status for barbers
    const barbersToAnalyze = targetedBarber
      ? [targetedBarber]
      : activeProfessionals.filter((p) => !filterNorm || matchesBarber(p, filterNorm));

    const defaultLocalId = activeProfessionals[0]?.local_id || localesSnap.docs[0]?.id || '';

    const horariosYDisponibilidadBarberos: any[] = [];
    for (const b of barbersToAnalyze) {
      const s = await getBarberScheduleForDay({
        db,
        barber: b,
        dateStr: targetDate,
        localId: b.local_id || defaultLocalId,
      });

      horariosYDisponibilidadBarberos.push({
        barbero: s.displayName,
        barberoId: s.barberId,
        nombreReal: s.name,
        diaSemana: s.diaSemana,
        laboraHoy: s.isWorkingDay,
        jornadaLaboral: s.workingHours ? `${s.workingHours.start} - ${s.workingHours.end}` : 'Día libre (no labora)',
        horariosNoDisponibles: [
          s.nonWorkBefore ? `Antes de ${s.nonWorkBefore.end}` : null,
          s.nonWorkAfter ? `Después de ${s.nonWorkAfter.start}` : null,
        ].filter(Boolean),
        descansosProgramados: s.scheduleBreaks.map((br) => `${br.start} - ${br.end}`),
        bloqueosRegistradosEnAgenda: s.existingBlocks.map((blk) => ({
          id: blk.id,
          horario: `${blk.hora_inicio} - ${blk.hora_fin}`,
          motivo: blk.motivo,
          creado_por: blk.creado_por || 'Registro de administración interna',
          solicitado_por: blk.solicitado_por || 'Administración de sucursal',
        })),
        horariosEspecialesHabilitados: s.specialAvailableHours.map((sp) => `${sp.hora_inicio} - ${sp.hora_fin}`),
        citasActivasDelBarbero: s.activeReservations.map((r) => ({
          reservaId: r.id,
          cliente: r.cliente,
          horario: `${r.hora_inicio} - ${r.hora_fin}`,
          servicio: r.servicio,
          estado: r.estado,
        })),
        estaTotalmenteBloqueadoOCerrado: s.isEntireDayCovered,
        resumenEstadoAgenda: s.statusDescription,
      });
    }

    const reservasDelDia: any[] = [];
    resSnap.forEach((doc) => {
      const r = doc.data();
      const profInfo = profMap.get(r.barbero_id);
      const barberoNombre = profInfo?.nombre || r.professionalNames || 'Barbero';
      const clienteNombre = sanitizeExternalUntrustedText(
        r.customer?.nombre || r.cliente_nombre || 'Cliente',
        70
      );

      const matchesFilter =
        !filterNorm ||
        clienteNombre.toLowerCase().includes(filterNorm) ||
        barberoNombre.toLowerCase().includes(filterNorm) ||
        (profInfo?.raw && matchesBarber(profInfo.raw, filterNorm));

      if (!matchesFilter) return;

      reservasDelDia.push({
        reservaId: doc.id,
        cliente: clienteNombre,
        telefono: r.customer?.telefono || '',
        barbero: barberoNombre,
        barberoId: r.barbero_id,
        horario: `${r.hora_inicio || ''} - ${r.hora_fin || ''}`,
        servicio: r.servicio || (Array.isArray(r.items) ? r.items.map((i: any) => i.nombre).join(', ') : 'Servicio'),
        estado: r.estado || 'Reservado',
        pagoEstado: r.pago_estado || 'pendiente',
        anticipoPagado: round2(Number(r.anticipo_pagado || r.monto_anticipo || 0)),
        saldoPendiente: round2(Number(r.saldo_pendiente ?? r.total ?? 0)),
        total: round2(Number(r.total || r.precio || 0)),
      });
    });

    reservasDelDia.sort((a, b) => a.horario.localeCompare(b.horario));

    const bloqueosYExcepciones: any[] = [];

    // Jornadas especiales (públicas en web y app)
    journeySnap.forEach((doc) => {
      const j = doc.data();
      const profInfo = profMap.get(j.profesionalId);
      const barberoNombre = profInfo?.nombre || j.profesionalName || 'Barbero';

      const matchesFilter =
        !filterNorm ||
        barberoNombre.toLowerCase().includes(filterNorm) ||
        (profInfo?.raw && matchesBarber(profInfo.raw, filterNorm));

      if (!matchesFilter) return;

      bloqueosYExcepciones.push({
        bloqueoId: doc.id,
        barbero: barberoNombre,
        barberoId: j.profesionalId,
        horario: `${j.hora_inicio} - ${j.hora_fin}`,
        tipo: 'Jornada Especial (PÚBLICA en Web y App Móvil)',
        motivo: sanitizeExternalUntrustedText(j.motivo || 'Jornada especial habilitada para reservas en línea y agenda', 80),
      });
    });

    // Bloqueos y horarios especiales internos
    blocksSnap.forEach((doc) => {
      const b = doc.data();
      const profInfo = profMap.get(b.barbero_id);
      const barberoNombre = profInfo?.nombre || 'Barbero';

      const matchesFilter =
        !filterNorm ||
        barberoNombre.toLowerCase().includes(filterNorm) ||
        (profInfo?.raw && matchesBarber(profInfo.raw, filterNorm));

      if (!matchesFilter) return;

      bloqueosYExcepciones.push({
        bloqueoId: doc.id,
        barbero: barberoNombre,
        barberoId: b.barbero_id,
        horario: `${b.hora_inicio} - ${b.hora_fin}`,
        tipo: b.type === 'available' ? 'Horario Especial Interno (Agenda Recepción, NO visible en Web/App)' : 'Horario Bloqueado',
        motivo: sanitizeExternalUntrustedText(b.motivo || 'Sin motivo', 80),
      });
    });

    const ventasDelDia: any[] = [];
    let totalEfectivoDia = 0;
    let totalTarjetaDia = 0;
    let totalTransferenciaDia = 0;

    salesSnap.forEach((doc) => {
      const v = doc.data();
      if (v.estado_venta === 'cancelada') return;
      const clienteNombre = sanitizeExternalUntrustedText(
        v.cliente_nombre || v.client?.nombre || 'Cliente',
        70
      );
      const items = Array.isArray(v.items) ? v.items : [];
      const primaryBarberId = items[0]?.barbero_id || v.barbero_id;
      const profInfo = profMap.get(primaryBarberId);
      const barberoPrincipal = profInfo?.nombre || v.professionalNames || 'General';

      const matchesFilter =
        !filterNorm ||
        clienteNombre.toLowerCase().includes(filterNorm) ||
        barberoPrincipal.toLowerCase().includes(filterNorm) ||
        (profInfo?.raw && matchesBarber(profInfo.raw, filterNorm));

      if (!matchesFilter) return;

      const monto = round2(Number(v.monto_pagado_real ?? v.total ?? 0));
      const metodo = String(v.metodo_pago || 'efectivo').toLowerCase();
      if (metodo.includes('efectivo')) totalEfectivoDia += monto;
      else if (metodo.includes('tarjeta') || metodo.includes('terminal') || metodo.includes('mercado'))
        totalTarjetaDia += monto;
      else if (metodo.includes('transferencia')) totalTransferenciaDia += monto;

      ventasDelDia.push({
        ventaId: doc.id,
        hora: formatTimeMx(v.fecha_hora_venta),
        cliente: clienteNombre,
        profesional: barberoPrincipal,
        concepto: items.map((i: any) => i.nombre || 'Item').join(', ') || v.tipo_venta || 'Venta',
        metodoPago: v.metodo_pago || 'efectivo',
        totalCobrado: monto,
        reservaAsociadaId: v.reservationId || null,
      });
    });

    return {
      fechaConsultada: targetDate,
      resumenCitas: {
        totalCitas: reservasDelDia.length,
        activasOPendientes: reservasDelDia.filter(
          (r) => r.estado !== 'Cancelado' && r.estado !== 'No asiste' && r.estado !== 'Pagado'
        ).length,
        pagadas: reservasDelDia.filter((r) => r.estado === 'Pagado').length,
        canceladas: reservasDelDia.filter((r) => r.estado === 'Cancelado').length,
      },
      resumenCajaSucursal: {
        numeroTransacciones: ventasDelDia.length,
        cobradoEfectivo: round2(totalEfectivoDia),
        cobradoTarjetaYTerminal: round2(totalTarjetaDia),
        cobradoTransferencia: round2(totalTransferenciaDia),
        totalCobradoDia: round2(totalEfectivoDia + totalTarjetaDia + totalTransferenciaDia),
      },
      horariosYDisponibilidadBarberos,
      bloqueosYHorariosEspeciales: bloqueosYExcepciones,
      citas: reservasDelDia.slice(0, 40),
      ventasFacturadas: ventasDelDia.slice(0, 40),
    };
  }
);

// ============================================================================
// HELPERS PARA AGENDAR Y CLIENTES EN GERENCIA
// ============================================================================
async function resolveServiceForGerencia(
  db: any,
  query?: string,
  barberId?: string,
  clientNotes?: string,
  barberName?: string
): Promise<{
  id: string;
  name: string;
  price: number;
  duration: number;
  serviceIds: string[];
  items: Array<{
    id: string;
    nombre: string;
    servicio: string;
    tipo: string;
    barbero_id: string;
    precio: number;
    duracion: number;
    cantidad: number;
    professional_lock: boolean;
  }>;
  rawService?: any;
}> {
  const servSnap = await db.collection('servicios').where('active', '==', true).get();
  const allServices: any[] = [];
  servSnap.forEach((d: any) => allServices.push({ id: d.id, ...d.data() }));

  const q = normalizeName(query || 'corte');
  const qClean = q.replace(/\b(paquete|numero|num|no|el|la|los|las|de|un|una|por|favor|servicio)\b/g, ' ').replace(/\s+/g, ' ').trim();

  // 1. Coincidencia exacta de nombre
  let matched = allServices.find((s) => normalizeName(s.name) === q || normalizeName(s.name) === qClean);

  // 2. Coincidencia por número de paquete (1 al 5) o nombre de paquete
  if (!matched) {
    const numMatch = q.match(/\b([1-5])\b/);
    const wordToNum: Record<string, string> = {
      uno: '1', primero: '1', primer: '1',
      dos: '2', segundo: '2',
      tres: '3', tercero: '3', tercer: '3',
      cuatro: '4', cuarto: '4',
      cinco: '5', quinto: '5',
    };
    let pkgNumber = numMatch ? numMatch[1] : '';
    if (!pkgNumber) {
      for (const [word, digit] of Object.entries(wordToNum)) {
        if (new RegExp(`\\b${word}\\b`).test(q)) {
          pkgNumber = digit;
          break;
        }
      }
    }

    if (pkgNumber) {
      matched = allServices.find((s) => normalizeName(s.name).startsWith(`${pkgNumber} `) || normalizeName(s.name).includes(`${pkgNumber} `));
    }

    if (!matched) {
      if (q.includes('alfa superior') || q.includes('superior')) {
        matched = allServices.find((s) => normalizeName(s.name).includes('alfa superior') || normalizeName(s.name).startsWith('4 '));
      } else if (q.includes('renovacion')) {
        matched = allServices.find((s) => normalizeName(s.name).includes('renovacion') || normalizeName(s.name).startsWith('2 '));
      } else if (q.includes('heroe') || q.includes('descanso')) {
        matched = allServices.find((s) => normalizeName(s.name).includes('heroe') || normalizeName(s.name).startsWith('3 '));
      } else if (q.includes('campeon') || q.includes('todo para el')) {
        matched = allServices.find((s) => normalizeName(s.name).includes('campeon') || normalizeName(s.name).startsWith('5 '));
      } else if (q.includes('caballero alfa')) {
        matched = allServices.find((s) => normalizeName(s.name).includes('caballero alfa') || normalizeName(s.name).startsWith('1 '));
      } else if (q.includes('tinte')) {
        matched = allServices.find((s) => normalizeName(s.name).includes('tinte'));
      } else if (q.includes('bigote')) {
        matched = allServices.find((s) => normalizeName(s.name).includes('bigote'));
      } else if (q.includes('lavado')) {
        matched = allServices.find((s) => normalizeName(s.name).includes('lavado'));
      } else if (q.includes('nasal') || q.includes('nariz')) {
        matched = allServices.find((s) => normalizeName(s.name).includes('nasal'));
      } else if (q.includes('dama') || q.includes('mujer')) {
        matched = allServices.find((s) => normalizeName(s.name).includes('dama'));
      } else if (q.includes('diseno de barba') || q.includes('diseno barba')) {
        matched = allServices.find((s) => normalizeName(s.name).includes('diseno de barba'));
      } else if (q.includes('toalla caliente') || q.includes('afeitado clasico')) {
        matched = allServices.find((s) => normalizeName(s.name).includes('toalla caliente') || normalizeName(s.name).includes('afeitado clasico'));
      } else if (q.includes('cera caliente') || (q.includes('depilacion') && q.includes('ceja'))) {
        matched = allServices.find((s) => normalizeName(s.name).includes('depilacion de ceja'));
      } else if (q.includes('depilacion facial')) {
        matched = allServices.find((s) => normalizeName(s.name).includes('depilacion facial'));
      }
    }
  }

  // 3. Coincidencia general por palabras clave o subcadena
  if (!matched) {
    if (q.includes('corte') && (q.includes('barba') || q.includes('combo') || q.includes('completo'))) {
      matched =
        allServices.find((s) => s.name?.includes('Caballero alfa') || s.name?.includes('1 El Caballero alfa')) ||
        allServices.find((s) => s.name === 'Corte de cabello');
    } else if (q.includes('barba') || q.includes('afeitado')) {
      matched =
        allServices.find((s) => s.name?.includes('Arreglo de barba expres')) ||
        allServices.find((s) => s.name?.toLowerCase().includes('barba'));
    } else if (q.includes('corte')) {
      matched =
        allServices.find((s) => s.name === 'Corte de cabello') ||
        allServices.find((s) => s.name?.toLowerCase().includes('corte'));
    } else if (q.includes('greca')) {
      matched = allServices.find((s) => s.name?.toLowerCase().includes('greca'));
    } else if (q.includes('ceja')) {
      matched = allServices.find((s) => s.name?.toLowerCase().includes('ceja'));
    } else if (q.includes('facial')) {
      matched = allServices.find((s) => s.name?.toLowerCase().includes('facial'));
    } else if (q.includes('decolor')) {
      matched = allServices.find((s) => s.name?.toLowerCase().includes('decolor'));
    } else if (q.includes('rizado')) {
      matched = allServices.find((s) => s.name?.toLowerCase().includes('rizado'));
    } else if (qClean.length >= 3) {
      matched = allServices.find((s) => {
        const sNorm = normalizeName(s.name);
        return sNorm.includes(qClean) || qClean.includes(sNorm);
      });
    }
  }

  if (!matched) {
    matched = allServices.find((s) => s.name === 'Corte de cabello') || allServices[0];
  }

  const baseDuration = Number(matched?.duration ?? 40);
  let finalDuration = baseDuration;

  // 1. Ajuste prioritario por barbero según durationPorProfesional configurado en el servicio
  if (
    barberId &&
    matched?.durationPorProfesional &&
    typeof matched.durationPorProfesional === 'object' &&
    matched.durationPorProfesional[barberId] !== undefined &&
    matched.durationPorProfesional[barberId] !== null &&
    matched.durationPorProfesional[barberId] !== ''
  ) {
    const custom = Number(matched.durationPorProfesional[barberId]);
    if (!isNaN(custom) && custom > 0) {
      finalDuration = custom;
    }
  }

  // 2. Ajuste complementario por expediente / notas del cliente si especifica duración especial (ej. "Cliente de 45 min", "Lupita realiza en 45 min")
  if (clientNotes) {
    const clientCustomDur = parseClientCustomDuration(clientNotes, barberName);
    if (clientCustomDur && clientCustomDur > 0) {
      finalDuration = clientCustomDur;
    }
  }

  const sId = matched?.id || 's56EgUXPyLpZbjCf2Ung';
  const sName = matched?.name || 'Corte de cabello';
  const sPrice = Number(matched?.price ?? 140);

  return {
    id: sId,
    name: sName,
    price: sPrice,
    duration: finalDuration,
    serviceIds: [sId],
    items: [
      {
        id: sId,
        nombre: sName,
        servicio: sName,
        tipo: 'servicio',
        barbero_id: barberId || '',
        precio: sPrice,
        duracion: finalDuration,
        cantidad: 1,
        professional_lock: true,
      },
    ],
    rawService: matched,
  };
}

function formatPersonTitleCase(raw: string): { firstName: string; lastName: string; fullName: string } {
  const lowercaseConnectors = new Set(['de', 'del', 'la', 'las', 'los', 'y']);
  const words = String(raw || '')
    .trim()
    .replace(/\s+/g, ' ')
    .split(' ')
    .filter(Boolean)
    .map((w, idx) => {
      const lower = w.toLowerCase();
      if (idx > 0 && lowercaseConnectors.has(lower)) return lower;
      return lower.charAt(0).toUpperCase() + lower.slice(1);
    });
  const firstName = words[0] || 'Cliente';
  const lastName = words.slice(1).join(' ');
  return {
    firstName,
    lastName,
    fullName: `${firstName} ${lastName}`.trim(),
  };
}

async function generateNextSequentialClientNumber(db: any): Promise<number> {
  let maxVal = 0;
  try {
    const clientsCol = db.collection('clientes');
    const [snapString, snapNumber] = await Promise.all([
      clientsCol.orderBy('numero_cliente', 'desc').limit(1).get().catch(() => null),
      clientsCol.where('numero_cliente', '>=', 0).orderBy('numero_cliente', 'desc').limit(1).get().catch(() => null),
    ]);
    if (snapString && !snapString.empty) {
      const v = Number(snapString.docs[0].data()?.numero_cliente);
      if (!isNaN(v)) maxVal = Math.max(maxVal, v);
    }
    if (snapNumber && !snapNumber.empty) {
      const v = Number(snapNumber.docs[0].data()?.numero_cliente);
      if (!isNaN(v)) maxVal = Math.max(maxVal, v);
    }
  } catch (err) {
    console.warn('[Janet] Fallback generating sequential client number:', err);
  }
  return maxVal > 0 ? maxVal + 1 : Math.floor(10000 + Math.random() * 9000);
}

interface ResolvedGerenciaClient {
  id: string;
  nombre: string;
  telefono: string;
  correo: string;
  numeroCliente: string;
  notas: string;
  exentoAnticipo: boolean;
  citasNoAsistidas: number;
  citasAsistidas: number;
}

function mapDocToGerenciaClient(id: string, cd: any): ResolvedGerenciaClient {
  const fullName = `${cd.nombre || ''} ${cd.apellido || ''}`.trim() || 'Cliente';
  return {
    id,
    nombre: fullName,
    telefono: String(cd.telefono || '').trim(),
    correo: String(cd.correo || cd.email || '').trim(),
    numeroCliente: String(cd.numero_cliente ?? cd.numeroCliente ?? '').trim(),
    notas: String(cd.notas || cd.nota || ''),
    exentoAnticipo: Boolean(cd.exento_anticipo === true && (Number(cd.faltas_desde_exencion) || 0) < 2),
    citasNoAsistidas: Number(cd.citas_no_asistidas) || 0,
    citasAsistidas: Number(cd.citas_asistidas) || 0,
  };
}

async function findClientByExactPhone10(db: any, rawPhone?: string): Promise<ResolvedGerenciaClient | null> {
  const digits = String(rawPhone || '').replace(/\D/g, '');
  if (digits.length < 10) return null;
  const last10 = digits.slice(-10);

  const variants = Array.from(new Set([last10, digits, `52${last10}`, `+52${last10}`, `521${last10}`]));
  for (const v of variants) {
    const snap = await db.collection('clientes').where('telefono', '==', v).limit(3).get();
    const activeDoc = snap.docs.find((d: any) => d.data()?.activo !== false);
    if (activeDoc) {
      return mapDocToGerenciaClient(activeDoc.id, activeDoc.data());
    }
  }

  const allSnap = await db.collection('clientes').get();
  for (const d of allSnap.docs) {
    const cd = d.data();
    if (cd.activo === false) continue;
    const cDigits = String(cd.telefono || '').replace(/\D/g, '');
    if (cDigits.length >= 10 && cDigits.slice(-10) === last10) {
      return mapDocToGerenciaClient(d.id, cd);
    }
  }
  return null;
}

function areClientNamesCompatible(providedName?: string, storedFullName?: string): boolean {
  const qNorm = normalizeName(providedName || '');
  if (!qNorm) return true;
  const cNorm = normalizeName(storedFullName || '');
  if (!cNorm) return true;
  if (cNorm === qNorm || cNorm.includes(qNorm) || qNorm.includes(cNorm)) return true;
  if (stringSimilarity(qNorm, cNorm) >= 0.72) return true;

  const qTokens = qNorm.split(/\s+/).filter((t) => t.length >= 3);
  const cTokens = cNorm.split(/\s+/).filter((t) => t.length >= 3);
  if (qTokens.length === 0 || cTokens.length === 0) return true;

  return qTokens.some((qt) =>
    cTokens.some((ct) => qt === ct || stringSimilarity(qt, ct) >= 0.78)
  );
}

async function searchClientCandidatesByName(db: any, rawName: string): Promise<Array<ResolvedGerenciaClient & { score: number }>> {
  const qNorm = normalizeName(rawName || '');
  if (!qNorm) return [];

  const snap = await db.collection('clientes').get();
  const candidates: Array<ResolvedGerenciaClient & { score: number }> = [];

  snap.forEach((d: any) => {
    const cd = d.data();
    if (cd.activo === false) return;
    const cFullName = `${cd.nombre || ''} ${cd.apellido || ''}`.trim();
    const cFullNameNorm = normalizeName(cFullName);
    if (!cFullNameNorm) return;

    let score = 0;
    if (cFullNameNorm === qNorm) {
      score = 100;
    } else if (cFullNameNorm.includes(qNorm)) {
      score = 84;
    } else {
      const tokens = qNorm.split(/\s+/).filter((t: string) => t.length > 1);
      const cTokens = cFullNameNorm.split(/\s+/).filter((t: string) => t.length > 1);
      if (tokens.length > 0 && tokens.every((t: string) => cFullNameNorm.includes(t))) {
        score = 80;
      } else {
        const sim = stringSimilarity(qNorm, cFullNameNorm);
        if (sim >= 0.84) {
          score = Math.round(sim * 85);
        } else if (tokens.length >= 2 && cTokens.length >= 2) {
          const matchedTokens = tokens.filter((t: string) =>
            cTokens.some((ct: string) => t === ct || stringSimilarity(t, ct) >= 0.8)
          );
          if (matchedTokens.length === tokens.length) {
            score = 78;
          }
        }
      }
    }

    if (score >= 75) {
      candidates.push({
        ...mapDocToGerenciaClient(d.id, cd),
        score,
      });
    }
  });

  candidates.sort((a, b) => b.score - a.score);
  return candidates;
}

async function createNewClientOfficialForGerencia(
  db: any,
  params: {
    nombreCompleto: string;
    telefono: string;
    correo?: string;
    notas?: string;
    caller: ReturnType<typeof getCallerInfo>;
  }
): Promise<{ alreadyExisted: boolean; client: ResolvedGerenciaClient }> {
  const cleanDigits = String(params.telefono || '').replace(/\D/g, '');
  const last10 = cleanDigits.slice(-10);

  if (last10.length === 10) {
    const existing = await findClientByExactPhone10(db, last10);
    if (existing) {
      return { alreadyExisted: true, client: existing };
    }
  }

  const parsedName = formatPersonTitleCase(params.nombreCompleto);
  const nextNum = await generateNextSequentialClientNumber(db);
  const cleanEmail = String(params.correo || '').trim().toLowerCase();
  const cleanNotes = String(params.notas || '').trim();

  const newDocRef = await db.collection('clientes').add({
    nombre: parsedName.firstName,
    apellido: parsedName.lastName,
    telefono: last10 || cleanDigits,
    correo: cleanEmail,
    notas: cleanNotes,
    fecha_nacimiento: null,
    cumpleanos: null,
    creado_en: Timestamp.now(),
    activo: true,
    numero_cliente: nextNum,
    origen: 'janet_gerencia',
  });

  await db.collection('audit_logs').add({
    action: `Alta de Cliente Nuevo (${params.caller.assistantName})`,
    details: `Cliente nuevo registrado: ${parsedName.fullName} (#${nextNum}, Cel: ${last10 || 'S/N'}) por instrucción de ${params.caller.operatorName}.`,
    userId: params.caller.auditUserId,
    userName: `${params.caller.creatorDisplay} (${params.caller.auditUserRole})`,
    userRole: params.caller.auditUserRole,
    severity: 'info',
    entityId: newDocRef.id,
    localId: (await resolveActiveBranchLocation(db)).id,
    timestamp: FieldValue.serverTimestamp(),
  });

  return {
    alreadyExisted: false,
    client: {
      id: newDocRef.id,
      nombre: parsedName.fullName,
      telefono: last10 || cleanDigits,
      correo: cleanEmail,
      numeroCliente: String(nextNum),
      notas: cleanNotes,
      exentoAnticipo: false,
      citasNoAsistidas: 0,
      citasAsistidas: 0,
    },
  };
}

async function resolveExistingClientStrictForGerencia(
  db: any,
  nombreCliente?: string,
  telefonoCliente?: string,
  numeroCliente?: string
): Promise<{
  ok: boolean;
  client?: ResolvedGerenciaClient;
  errorMensaje?: string;
}> {
  const cleanPhone = String(telefonoCliente || '').replace(/\D/g, '');
  const rawName = String(nombreCliente || '').trim();
  const rawNum = String(numeroCliente || '').replace(/^cliente\s*#?|^#/i, '').trim();

  if (cleanPhone.length >= 10) {
    const byPhone = await findClientByExactPhone10(db, cleanPhone);
    if (!byPhone) {
      return {
        ok: false,
        errorMensaje: `No existe ningún cliente registrado con el número de celular **${cleanPhone.slice(-10)}**.`,
      };
    }
    if (rawName && !areClientNamesCompatible(rawName, byPhone.nombre)) {
      return {
        ok: false,
        errorMensaje: `El celular **${cleanPhone.slice(-10)}** pertenece a **${byPhone.nombre}** (Cliente #${byPhone.numeroCliente || 'S/N'}), no a "${rawName}". Verifica el número antes de continuar.`,
      };
    }
    return { ok: true, client: byPhone };
  }

  if (rawNum && /^\d+$/.test(rawNum)) {
    const [sSnap, nSnap] = await Promise.all([
      db.collection('clientes').where('numero_cliente', '==', rawNum).limit(1).get(),
      db.collection('clientes').where('numero_cliente', '==', Number(rawNum)).limit(1).get(),
    ]);
    const docMatch = !sSnap.empty ? sSnap.docs[0] : (!nSnap.empty ? nSnap.docs[0] : null);
    if (docMatch) {
      return { ok: true, client: mapDocToGerenciaClient(docMatch.id, docMatch.data()) };
    }
  }

  if (rawName) {
    const candidates = await searchClientCandidatesByName(db, rawName);
    if (candidates.length === 0) {
      return {
        ok: false,
        errorMensaje: `No encontré ningún cliente llamado **${rawName}** en la base de datos.`,
      };
    }
    if (candidates.length > 1) {
      const listTxt = candidates
        .slice(0, 5)
        .map((c) => `• **${c.nombre}** (#${c.numeroCliente || 'S/N'}) — Cel: ${c.telefono || 'Sin registrar'}`)
        .join('\n');
      return {
        ok: false,
        errorMensaje: `Encontré **${candidates.length} clientes** con ese nombre:\n${listTxt}\nPor favor indícame su **número de celular** o **# de cliente** para no equivocarme de persona.`,
      };
    }
    return { ok: true, client: candidates[0] };
  }

  return {
    ok: false,
    errorMensaje: 'Por favor proporciona el nombre y celular (10 dígitos) o el # de cliente.',
  };
}

// ============================================================================
// 2.0 REGISTRAR CLIENTE NUEVO EN LA BASE DE DATOS OFICIAL
// ============================================================================
export const registrarClienteSucursalTool = ai.defineTool(
  {
    name: 'registrar_cliente_sucursal',
    description:
      'Registra formalmente a un CLIENTE NUEVO en la base de datos oficial de VATOS ALFA (colección clientes) con su nombre, apellido, celular a 10 dígitos y número de cliente consecutivo oficial. Verifica primero que el celular no pertenezca ya a otro cliente para impedir duplicados. Opcionalmente puede vincular ese cliente recién creado a una cita existente si se requiere corregir el titular de una reserva.',
    inputSchema: z.object({
      nombreCompleto: z
        .string()
        .describe('Nombre y apellido del cliente nuevo (ej. "Marcos Alvarez").'),
      telefonoCliente: z
        .string()
        .describe('Número de celular del cliente nuevo a 10 dígitos (ej. "2292545850"). Obligatorio para no confundir homónimos.'),
      correoCliente: z
        .string()
        .optional()
        .describe('Correo electrónico opcional del cliente.'),
      notas: z
        .string()
        .optional()
        .describe('Notas opcionales de preferencias o referencia del cliente.'),
      vincularAReservaId: z
        .string()
        .optional()
        .describe('Opcional: ID de una reserva existente si la administración pidió reasignar esa cita a este cliente nuevo recién creado.'),
      quienSolicita: z
        .string()
        .optional()
        .describe('Nombre de quien solicita dar de alta al cliente.'),
    }),
  },
  async ({ nombreCompleto, telefonoCliente, correoCliente, notas, vincularAReservaId, quienSolicita }) => {
    const caller = getCallerInfo(quienSolicita);
    const db = getDb();

    const cleanName = String(nombreCompleto || '').trim();
    const digits = String(telefonoCliente || '').replace(/\D/g, '');
    const last10 = digits.slice(-10);

    if (cleanName.length < 2) {
      return {
        ok: false,
        mensaje: 'Necesito el **nombre y apellido** del cliente para poder agregarlo a la base de datos.',
      };
    }

    if (last10.length !== 10) {
      return {
        ok: false,
        mensaje: `Para dar de alta a **${cleanName}** como cliente nuevo necesito su **número de celular válido a 10 dígitos** (recibí "${telefonoCliente || ''}").`,
      };
    }

    const existingByPhone = await findClientByExactPhone10(db, last10);
    if (existingByPhone) {
      return {
        ok: false,
        yaExistePorCelular: true,
        clienteExistente: existingByPhone,
        mensaje: `El celular **${last10}** ya está registrado en la base de datos a nombre de **${existingByPhone.nombre}** (Cliente #${existingByPhone.numeroCliente || 'S/N'}). Por regla del sistema no se duplican teléfonos; ¿deseas usar ese registro existente o verificar el número?`,
      };
    }

    const created = await createNewClientOfficialForGerencia(db, {
      nombreCompleto: cleanName,
      telefono: last10,
      correo: correoCliente,
      notas,
      caller,
    });

    let reservaVinculadaMsg = '';
    if (vincularAReservaId && vincularAReservaId.trim()) {
      const resRef = db.collection('reservas').doc(vincularAReservaId.trim());
      const resSnap = await resRef.get();
      if (resSnap.exists) {
        await resRef.update({
          cliente_id: created.client.id,
          cliente_nombre: created.client.nombre,
          cliente_telefono: created.client.telefono,
          cliente_email: created.client.correo || '',
          customer: {
            id: created.client.id,
            nombre: created.client.nombre,
            telefono: created.client.telefono,
            correo: created.client.correo || '',
          },
        });
        reservaVinculadaMsg = ` Además, actualicé la cita para que quede vinculada directamente a este nuevo perfil.`;
      }
    }

    return {
      ok: true,
      clienteId: created.client.id,
      nombre: created.client.nombre,
      telefono: created.client.telefono,
      numeroCliente: created.client.numeroCliente,
      mensaje: `¡Listo! Ya agregué a **${created.client.nombre}** como cliente nuevo en la base de datos (**Cliente #${created.client.numeroCliente}**, Celular: **${created.client.telefono}**).${reservaVinculadaMsg}`,
    };
  }
);

// ============================================================================
// 2. BUSCAR CLIENTES EN LA BASE DE DATOS (POR CELULAR, NOMBRE, # CLIENTE, EMAIL)
// ============================================================================
export const buscarClienteSucursalTool = ai.defineTool(
  {
    name: 'buscar_cliente_sucursal',
    description:
      'Busca clientes en la base de datos oficial de VATOS ALFA por cualquier criterio: número de celular o teléfono (10 dígitos o parcial), nombre o apellido (búsqueda difusa/aproximada sin acentos), número de cliente (ej. 311, #45), correo electrónico o ID. Devuelve el perfil completo del cliente (nombre, teléfono, correo, número de cliente, nivel Pase Alfa Club, AlfaCoins, cortes acumulados, citas asistidas y notas) para agendar citas, verificar información o resolver dudas de la administración.',
    inputSchema: z.object({
      termino: z
        .string()
        .describe(
          'Término de búsqueda: puede ser número de teléfono/celular (ej. "4428259334"), nombre o apellido del cliente (ej. "Rigoberto", "Leon", "Carlos"), número de cliente (ej. "311", "#45"), o correo electrónico.'
        ),
      limite: z
        .number()
        .optional()
        .describe('Cantidad máxima de resultados a devolver (por defecto 10).'),
    }),
  },
  async ({ termino, limite = 10 }) => {
    const db = getDb();
    const query = termino.trim();
    if (!query) {
      return {
        encontrados: 0,
        mensaje: 'Por favor proporciona un nombre, número de celular o número de cliente para buscar.',
        clientes: [],
      };
    }

    const qNorm = normalizeName(query);
    const qDigits = query.replace(/\D/g, '');
    const qNumClean = qNorm.replace(/^cliente\s*#?|^#/, '').trim();

    const snap = await db.collection('clientes').get();
    const results: any[] = [];

    snap.forEach((d) => {
      const c = d.data();
      if (c.activo === false) return;

      const fullName = `${c.nombre || ''} ${c.apellido || ''}`.trim();
      const fullNameNorm = normalizeName(fullName);
      const clientDigits = String(c.telefono || '').replace(/\D/g, '');
      const clientNum = String(c.numero_cliente ?? c.numeroCliente ?? '').trim();
      const emailNorm = normalizeName(c.correo || c.email || '');

      let match = false;
      let score = 0;

      // 1. Coincidencia por teléfono / celular
      if (qDigits.length >= 4 && clientDigits.length >= 4) {
        if (clientDigits === qDigits || (qDigits.length >= 10 && clientDigits.slice(-10) === qDigits.slice(-10))) {
          match = true;
          score += 100;
        } else if (clientDigits.endsWith(qDigits) || qDigits.endsWith(clientDigits)) {
          match = true;
          score += 90;
        } else if (clientDigits.includes(qDigits) || qDigits.includes(clientDigits)) {
          match = true;
          score += 70;
        }
      }

      // 2. Coincidencia por número de cliente
      if (clientNum) {
        if (clientNum === qNumClean || (qDigits && clientNum === qDigits)) {
          match = true;
          score += 95;
        }
      }

      // 3. Coincidencia por correo
      if (emailNorm && (emailNorm === qNorm || emailNorm.includes(qNorm))) {
        match = true;
        score += 85;
      }

      // 4. Coincidencia por nombre completo o palabras individuales / difusas
      if (fullNameNorm) {
        if (fullNameNorm === qNorm) {
          match = true;
          score += 100;
        } else if (fullNameNorm.includes(qNorm)) {
          match = true;
          score += 80;
        } else {
          const tokens = qNorm.split(/\s+/).filter((t) => t.length > 1);
          if (tokens.length > 0 && tokens.every((t) => fullNameNorm.includes(t))) {
            match = true;
            score += 75;
          } else {
            const sim = stringSimilarity(qNorm, fullNameNorm);
            if (sim >= 0.85) {
              match = true;
              score += Math.round(sim * 85);
            } else if (tokens.length >= 2) {
              const cTokens = fullNameNorm.split(/\s+/).filter((t) => t.length > 1);
              const matchesAnyExact = tokens.some((t) => cTokens.includes(t));
              if (matchesAnyExact) {
                const maxTokenSim = Math.max(
                  ...tokens.map((t) => Math.max(...cTokens.map((ct) => stringSimilarity(t, ct))))
                );
                if (maxTokenSim >= 0.75 || sim >= 0.75) {
                  match = true;
                  score += 72;
                }
              }
            }
          }
        }
      }

      // 5. Coincidencia por ID de documento
      if (d.id === query) {
        match = true;
        score += 100;
      }

      if (match) {
        const stamps = Number(c.cortes_acumulados ?? c.cortesAcumulados ?? 0);
        const nivel =
          c.nivel ||
          (stamps >= 8 ? 'Alfa Black VIP' : stamps >= 4 ? 'Alfa Gold' : 'Alfa Member');
        results.push({
          id: d.id,
          nombre: c.nombre || '',
          apellido: c.apellido || '',
          nombreCompleto: fullName || 'Cliente',
          telefono: c.telefono || 'Sin registrar',
          correo: c.correo || c.email || 'Sin registrar',
          numeroCliente: clientNum || 'N/A',
          nivel,
          alfaCoins: Number(c.alfaCoins ?? c.alfa_coins ?? 0),
          cortesAcumulados: stamps,
          citasAsistidas: Number(c.citas_asistidas ?? stamps),
          notas: c.notas || '',
          score,
        });
      }
    });

    results.sort((a, b) => b.score - a.score);
    const topResults = results.slice(0, Math.min(limite, 20));

    if (topResults.length === 0) {
      return {
        encontrados: 0,
        mensaje: `No se encontró ningún cliente registrado con el término "${query}".`,
        clientes: [],
      };
    }

    return {
      encontrados: topResults.length,
      mensaje:
        topResults.length === 1
          ? `Se encontró al cliente: **${topResults[0].nombreCompleto}** (Cliente #${topResults[0].numeroCliente}, Celular: ${topResults[0].telefono}). Nivel: ${topResults[0].nivel}, Cortes: ${topResults[0].cortesAcumulados}.`
          : `Se encontraron ${topResults.length} clientes coincidentes. El más relevante es **${topResults[0].nombreCompleto}** (Cliente #${topResults[0].numeroCliente}, Celular: ${topResults[0].telefono}).`,
      clientes: topResults,
    };
  }
);

// ============================================================================
// 3. AGENDAR CITA EN LA AGENDA (FACULTAD COMPLETA DE ADMINISTRADORA LOCAL)
// ============================================================================
export const agendarCitaSucursalTool = ai.defineTool(
  {
    name: 'agendar_cita_sucursal',
    description:
      'Agenda o crea una cita directamente en la cuadrícula de la agenda de VATOS ALFA a solicitud de la Administración (Beatriz o Administrador General). Verifica estrictamente el número de celular (10 dígitos) para NUNCA confundir clientes que se llamen igual (homónimos). Si el cliente es nuevo y aún no existe en la base de datos, detiene el registro, avisa que no existe y solicita confirmación antes de agregarlo y agendarle (con confirmarRegistroClienteNuevo: true).',
    inputSchema: z.object({
      nombreCliente: z
        .string()
        .optional()
        .describe(
          'Nombre y apellido del cliente si se conoce. Si se omite, el sistema lo buscará por telefonoCliente o numeroCliente.'
        ),
      telefonoCliente: z
        .string()
        .optional()
        .describe(
          'Teléfono o celular del cliente a 10 dígitos (ej. "2292545850"). SIEMPRE pásalo cuando la administración lo dicte para verificar identidad exacta y nunca cruzar clientes que se llamen igual.'
        ),
      numeroCliente: z
        .string()
        .optional()
        .describe('Número consecutivo de cliente en la base de datos si se indicó explícitamente (ej. "617").'),
      clienteIdConfirmado: z
        .string()
        .optional()
        .describe(
          'Opcional: ID exacto del documento en clientes únicamente cuando la administración YA confirmó en el turno anterior cuál de los clientes existentes registrados es.'
        ),
      confirmarRegistroClienteNuevo: z
        .boolean()
        .optional()
        .describe(
          'IMPORTANTE: Ponlo en true ÚNICAMENTE después de haberle avisado a la administración que el cliente no existe en la base de datos y que ella te haya confirmado que sí desea agregarlo y agendarle. En la primera solicitud déjalo en false o sin definir.'
        ),
      confirmarClienteConOtroNombre: z
        .boolean()
        .optional()
        .describe(
          'Ponlo en true únicamente si el celular ya pertenecía a otro nombre en la base y la administración confirmó expresamente agendar a ese titular.'
        ),
      correoCliente: z
        .string()
        .optional()
        .describe('Correo electrónico opcional si el cliente es nuevo y se proporcionó.'),
      quienSolicita: z
        .string()
        .optional()
        .describe(
          'Nombre de quien solicita agendar la cita (ej. "Alejandro Pacheco", "Beatriz"). Si se omite, se usa el operador autenticado en la sesión.'
        ),
      barberoNombre: z
        .string()
        .describe('Nombre o apodo del barbero (ej. "Lalo", "Eduardo", "Alfredo", "Fredy", "Ivon", "Lupita", "Beatriz").'),
      fecha: z
        .string()
        .optional()
        .describe('Fecha de la cita en formato YYYY-MM-DD. Si se omite, se usa el día de hoy en Querétaro.'),
      hora: z
        .string()
        .describe('Hora de inicio de la cita (ej. "13:00", "1:00 PM", "16:00", "4:00 PM", "11:30").'),
      servicioNombre: z
        .string()
        .optional()
        .describe('Nombre del servicio, paquete o lista de servicios separados por coma (ej. "Corte de cabello", "Paquete 4", "4 El alfa superior", "Corte de cabello, Arreglo de barba expres", "1 El Caballero alfa", etc.). Por defecto "Corte de cabello" ($140.00 MXN, 40 min).'),
      notas: z
        .string()
        .optional()
        .describe('Notas adicionales de la cita (ej. "Puntual", "Cliente de Bety", etc.).'),
      forzarSobrecupo: z
        .boolean()
        .optional()
        .describe('Si es true, permite agendar sobrecupo o fuera de turno si la administración lo autoriza explícitamente.'),
      exentarAnticipoPorEstaOcasion: z
        .boolean()
        .optional()
        .describe('Si es true, aplica un código de exención de anticipo de 4 dígitos por esta ocasión para confirmar la cita al 100% sin pedir anticipo (únicamente cuando Beatriz o el Administrador General lo pidan de forma expresa).'),
    }),
  },
  async ({
    nombreCliente,
    telefonoCliente,
    numeroCliente,
    clienteIdConfirmado,
    confirmarRegistroClienteNuevo,
    confirmarClienteConOtroNombre,
    correoCliente,
    quienSolicita,
    barberoNombre,
    fecha,
    hora,
    servicioNombre,
    notas,
    forzarSobrecupo,
    exentarAnticipoPorEstaOcasion,
  }) => {
    const caller = getCallerInfo(quienSolicita);
    const db = getDb();
    const { todayIso } = getMexicoDateInfo();
    const targetDate = (fecha && /^\d{4}-\d{2}-\d{2}$/.test(fecha.trim())) ? fecha.trim() : todayIso;

    const parsedHour = parseTimeToHHmm(hora);
    if (!parsedHour) {
      return {
        ok: false,
        mensaje: `La hora "${hora}" no tiene un formato reconocido. Por favor indícame la hora como "16:00" o "4:00 PM".`,
      };
    }
    const horaInicio = parsedHour;

    // 1. Resolver barbero
    const profSnap = await db.collection('profesionales').get();
    const activeProfessionals: any[] = [];
    profSnap.forEach((doc) => {
      const p = doc.data();
      if (!p.deleted && p.active !== false) {
        activeProfessionals.push({ id: doc.id, ...p });
      }
    });

    const prof = findBarber(barberoNombre, activeProfessionals);
    if (!prof) {
      return {
        ok: false,
        mensaje: `No encontré un barbero activo que coincida con "${barberoNombre}". Los barberos de la sucursal son: ${activeProfessionals.map((p) => p.publicName || p.name).join(', ')}.`,
      };
    }
    const barberDisplayName = prof.publicName || prof.name || 'Barbero';
    const defaultLocalId = prof.local_id || prof.localId || (await resolveActiveBranchLocation(db)).id;

    // Helper local para calcular servicio y validar disponibilidad del barbero antes de crear clientes o citas
    const buildServiceAndValidateSlot = async (clientNotes?: string) => {
      const rawServStr = (servicioNombre && servicioNombre.trim()) ? servicioNombre.trim() : 'Corte de cabello';
      const serviceParts = rawServStr
        .split(/,|(?:\s+\+\s+)/)
        .map((s) => s.trim())
        .filter(Boolean);

      const startMinsLocal = timeToMinutes(horaInicio);
      let cursorMinsLocal = startMinsLocal;
      let totalDurationLocal = 0;
      let totalPriceLocal = 0;
      const serviceNamesArrLocal: string[] = [];
      const serviceIdsArrLocal: string[] = [];
      const combinedItemsLocal: any[] = [];

      for (const part of serviceParts) {
        const resolved = await resolveServiceForGerencia(
          db,
          part,
          prof.id,
          clientNotes,
          barberDisplayName
        );
        const itemStart = minutesToTime(cursorMinsLocal);
        const itemEnd = minutesToTime(cursorMinsLocal + resolved.duration);
        cursorMinsLocal += resolved.duration;

        totalDurationLocal += resolved.duration;
        totalPriceLocal += resolved.price;
        serviceNamesArrLocal.push(resolved.name);
        serviceIdsArrLocal.push(resolved.id);

        combinedItemsLocal.push({
          id: resolved.id,
          nombre: resolved.name,
          servicio: resolved.name,
          tipo: 'servicio',
          barbero_id: prof.id,
          precio: resolved.price,
          duracion: resolved.duration,
          cantidad: 1,
          professional_lock: true,
          hora_inicio: itemStart,
          hora_fin: itemEnd,
        });
      }

      const builtService = {
        name: serviceNamesArrLocal.join(', '),
        duration: totalDurationLocal || 40,
        price: totalPriceLocal || 140,
        serviceIds: serviceIdsArrLocal,
        items: combinedItemsLocal,
      };
      const endMinsLocal = startMinsLocal + builtService.duration;
      const horaFinLocal = minutesToTime(endMinsLocal);

      const barberSchedule = await getBarberScheduleForDay({
        db,
        barber: prof,
        dateStr: targetDate,
        localId: defaultLocalId,
      });

      if (!forzarSobrecupo) {
        if (!barberSchedule.isWorkingDay) {
          return {
            slotOk: false as const,
            errorPayload: {
              ok: false,
              diaNoLaboral: true,
              mensaje: `**${barberDisplayName}** no labora los ${barberSchedule.diaSemana}s (figura como "Día libre" en la agenda). ¿Deseas agendarlo con otro barbero disponible hoy o que le habilite un horario especial?`,
            },
          };
        }

        const shiftStartM = timeToMinutes(barberSchedule.workingHours?.start || '10:00');
        const shiftEndM = timeToMinutes(barberSchedule.workingHours?.end || '21:00');

        const hasSpecialOpening = barberSchedule.specialAvailableHours.some(
          (sp) => timeToMinutes(sp.hora_inicio) <= startMinsLocal && timeToMinutes(sp.hora_fin) >= endMinsLocal
        );

        if (!hasSpecialOpening && (startMinsLocal < shiftStartM || endMinsLocal > shiftEndM)) {
          return {
            slotOk: false as const,
            errorPayload: {
              ok: false,
              fueraDeTurno: true,
              mensaje: `El horario solicitado (${horaInicio} a ${horaFinLocal}) queda fuera del turno laboral de **${barberDisplayName}** (su horario hoy es de ${barberSchedule.workingHours?.start} a ${barberSchedule.workingHours?.end}). Si deseas agendarlo fuera de turno, pídemelo explícitamente indicando forzar cita o habilitar horario especial.`,
            },
          };
        }

        const bloqConflict = barberSchedule.existingBlocks.find(
          (blk) => blk.type !== 'available' && horaInicio < blk.hora_fin && horaFinLocal > blk.hora_inicio
        );
        if (bloqConflict) {
          return {
            slotOk: false as const,
            errorPayload: {
              ok: false,
              conflictoBloqueo: true,
              mensaje: `No se puede agendar a las ${horaInicio} porque **${barberDisplayName}** tiene un bloqueo registrado en la agenda de **${bloqConflict.hora_inicio} a ${bloqConflict.hora_fin}** (motivo: "${bloqConflict.motivo}").`,
            },
          };
        }

        const resConflict = barberSchedule.activeReservations.find(
          (r) => horaInicio < r.hora_fin && horaFinLocal > r.hora_inicio
        );
        if (resConflict) {
          return {
            slotOk: false as const,
            errorPayload: {
              ok: false,
              conflictoCita: true,
              mensaje: `A esa hora (${horaInicio} a ${horaFinLocal}) **${barberDisplayName}** ya tiene una cita agendada con **${resConflict.cliente}** de **${resConflict.hora_inicio} a ${resConflict.hora_fin}** (${resConflict.servicio}). ¿Deseas buscar el horario libre más cercano o agendar con otro barbero?`,
            },
          };
        }
      }

      return {
        slotOk: true as const,
        service: builtService,
        startMins: startMinsLocal,
        horaFin: horaFinLocal,
      };
    };

    // 2. RESOLUCIÓN ESTRICTA DE CLIENTE CON COMPARACIÓN OBLIGATORIA DE CELULAR (ANTI-HOMÓNIMOS)
    const rawName = String(nombreCliente || '').trim();
    const rawPhoneDigits = String(telefonoCliente || '').replace(/\D/g, '');
    const has10DigitPhone = rawPhoneDigits.length >= 10;
    const phoneLast10 = has10DigitPhone ? rawPhoneDigits.slice(-10) : '';
    const cleanNumCliente = String(numeroCliente || '').replace(/^cliente\s*#?|^#/i, '').trim();

    let verifiedClient: ResolvedGerenciaClient | null = null;
    let clientWasNewlyRegistered = false;

    // 2A. Si la administración ya confirmó un cliente específico por ID
    if (clienteIdConfirmado && clienteIdConfirmado.trim()) {
      const cDoc = await db.collection('clientes').doc(clienteIdConfirmado.trim()).get();
      if (cDoc.exists) {
        const mapped = mapDocToGerenciaClient(cDoc.id, cDoc.data());
        const storedDigits = mapped.telefono.replace(/\D/g, '');
        if (
          has10DigitPhone &&
          storedDigits.length >= 10 &&
          storedDigits.slice(-10) !== phoneLast10 &&
          !confirmarClienteConOtroNombre
        ) {
          return {
            ok: false,
            conflictoTelefonoHomomino: true,
            mensaje: `El cliente **${mapped.nombre}** (#${mapped.numeroCliente || 'S/N'}) tiene registrado el celular **${mapped.telefono}**, que es distinto al número **${phoneLast10}** que me indicaste. ¿Se trata de un **cliente nuevo** con el número **${phoneLast10}** para agregarlo por separado?`,
          };
        }
        verifiedClient = mapped;
      }
    }

    // 2B. Si se indicó explícitamente # de cliente (ej. #617)
    if (!verifiedClient && cleanNumCliente && /^\d+$/.test(cleanNumCliente)) {
      const [sSnap, nSnap] = await Promise.all([
        db.collection('clientes').where('numero_cliente', '==', cleanNumCliente).limit(1).get(),
        db.collection('clientes').where('numero_cliente', '==', Number(cleanNumCliente)).limit(1).get(),
      ]);
      const numDoc = !sSnap.empty ? sSnap.docs[0] : (!nSnap.empty ? nSnap.docs[0] : null);
      if (numDoc) {
        const mapped = mapDocToGerenciaClient(numDoc.id, numDoc.data());
        const storedDigits = mapped.telefono.replace(/\D/g, '');
        if (
          has10DigitPhone &&
          storedDigits.length >= 10 &&
          storedDigits.slice(-10) !== phoneLast10 &&
          !confirmarClienteConOtroNombre
        ) {
          return {
            ok: false,
            conflictoTelefonoHomomino: true,
            mensaje: `El **Cliente #${cleanNumCliente} (${mapped.nombre})** tiene registrado el celular **${mapped.telefono}**, distinto a **${phoneLast10}**. ¿Es un cliente nuevo independiente que deseas agregar con el celular **${phoneLast10}**?`,
          };
        }
        verifiedClient = mapped;
      }
    }

    // 2C. Si se proporcionó número de celular (10 dígitos): EL CELULAR MANDA
    if (!verifiedClient && has10DigitPhone) {
      const existingByPhone = await findClientByExactPhone10(db, phoneLast10);

      if (existingByPhone) {
        // El celular SÍ existe: verificar que el nombre dictado (si lo hubo) no sea de otra persona distinta
        if (rawName && !areClientNamesCompatible(rawName, existingByPhone.nombre) && !confirmarClienteConOtroNombre) {
          return {
            ok: false,
            conflictoTelefonoOtroTitular: true,
            clienteRegistradoEnEseNumero: existingByPhone,
            mensaje: `El número de celular **${phoneLast10}** ya está registrado en la base de datos a nombre de **${existingByPhone.nombre}** (Cliente #${existingByPhone.numeroCliente || 'S/N'}), no de "${rawName}". ¿Deseas agendar la cita a nombre de **${existingByPhone.nombre}**, o prefieres verificar el número de celular?`,
          };
        }
        verifiedClient = existingByPhone;
      } else {
        // EL CELULAR NO EXISTE EN LA BASE DE DATOS -> ES UN CLIENTE NUEVO
        // NUNCA asignar a otro cliente que se llame igual con distinto celular.
        const preCheck = await buildServiceAndValidateSlot(undefined);
        if (!preCheck.slotOk) {
          return preCheck.errorPayload;
        }

        if (!rawName || rawName.length < 2) {
          return {
            ok: false,
            clienteNoExisteFaltaNombre: true,
            telefonoConsultado: phoneLast10,
            horarioVerificadoDisponible: true,
            mensaje: `No existe ningún cliente registrado con el celular **${phoneLast10}** en la base de datos. El horario de **${horaInicio} a ${preCheck.horaFin}** con **${barberDisplayName}** sí está libre. ¿Quieres agregarlo como **cliente nuevo**? Indícame su **nombre y apellido** para darlo de alta y agendarle la cita.`,
          };
        }

        // Revisar informativamente si existen homónimos con otro teléfono para dejar claro que NO los cruzamos
        const homonyms = await searchClientCandidatesByName(db, rawName);
        const homonymNote =
          homonyms.length > 0
            ? ` *(Nota: en la base existe otro cliente llamado **${homonyms[0].nombre}** #${homonyms[0].numeroCliente || 'S/N'} con el celular **${homonyms[0].telefono || 'S/N'}**; como el número no coincide, no los mezclé).*`
            : '';

        const formattedNewName = formatPersonTitleCase(rawName).fullName;

        if (!confirmarRegistroClienteNuevo) {
          return {
            ok: false,
            requiereConfirmarAltaClienteNuevo: true,
            clienteNuevoPropuesto: {
              nombre: formattedNewName,
              telefono: phoneLast10,
            },
            citaListaParaAgendar: {
              barbero: barberDisplayName,
              fecha: targetDate,
              horario: `${horaInicio} a ${preCheck.horaFin}`,
              servicio: preCheck.service.name,
              precio: preCheck.service.price,
            },
            mensaje: `El cliente **${formattedNewName}** con celular **${phoneLast10}** aún no existe en la base de datos.${homonymNote}\n\nEl horario del **${targetDate}** de **${horaInicio} a ${preCheck.horaFin}** con **${barberDisplayName}** (${preCheck.service.name}, $${preCheck.service.price.toFixed(2)} MXN) **sí está disponible**.\n\n¿Quieres que agregue a **${formattedNewName} (${phoneLast10})** como cliente nuevo y le agende la cita?`,
          };
        }

        // La administración YA confirmó agregar al cliente nuevo -> crear en clientes con # consecutivo oficial
        const created = await createNewClientOfficialForGerencia(db, {
          nombreCompleto: formattedNewName,
          telefono: phoneLast10,
          correo: correoCliente,
          caller,
        });
        verifiedClient = created.client;
        clientWasNewlyRegistered = !created.alreadyExisted;
      }
    }

    // 2D. Si NO se dio celular de 10 dígitos ni # de cliente ni ID confirmado (solo se dio nombre o celular incompleto)
    if (!verifiedClient) {
      if (rawPhoneDigits.length > 0 && rawPhoneDigits.length < 10) {
        return {
          ok: false,
          telefonoIncompleto: true,
          mensaje: `El número de celular proporcionado (**${telefonoCliente}**) tiene ${rawPhoneDigits.length} dígitos. Por favor confírmame los **10 dígitos completos** para verificar al cliente o darlo de alta sin errores.`,
        };
      }

      if (!rawName) {
        return {
          ok: false,
          faltanDatosCliente: true,
          mensaje: 'Por favor indícame el **nombre y número de celular a 10 dígitos** del cliente para verificarlo en la base de datos antes de agendar.',
        };
      }

      const preCheck = await buildServiceAndValidateSlot(undefined);
      if (!preCheck.slotOk) {
        return preCheck.errorPayload;
      }

      const candidates = await searchClientCandidatesByName(db, rawName);

      if (candidates.length === 0) {
        const formattedNewName = formatPersonTitleCase(rawName).fullName;
        return {
          ok: false,
          clienteNoExisteFaltaTelefono: true,
          nombreConsultado: formattedNewName,
          horarioVerificadoDisponible: true,
          mensaje: `El cliente **${formattedNewName}** no existe en la base de datos. El espacio de **${horaInicio} a ${preCheck.horaFin}** con **${barberDisplayName}** sí está disponible. ¿Quieres agregarlo como **cliente nuevo**? Compárteme su **número de celular a 10 dígitos** para registrarlo y agendarle la cita.`,
        };
      }

      // Hay 1 o varios clientes con ese nombre, pero NO se dio celular para corroborar que no sea un homónimo
      const topList = candidates
        .slice(0, 5)
        .map((c) => `• **${c.nombre}** (Cliente #${c.numeroCliente || 'S/N'}) — Celular: **${c.telefono || 'Sin registrar'}**`)
        .join('\n');

      return {
        ok: false,
        requiereConfirmarTelefonoHomomino: true,
        coincidenciasEncontradas: candidates.slice(0, 5).map((c) => ({
          clienteId: c.id,
          nombre: c.nombre,
          numeroCliente: c.numeroCliente,
          telefono: c.telefono,
        })),
        mensaje:
          candidates.length === 1
            ? `En la base de datos encontré a:\n${topList}\n\nPara nunca agendarle por error a otra persona que se llame igual, ¿me confirmas si es este mismo cliente (Cel. **${candidates[0].telefono || 'S/N'}**), o si es un **cliente nuevo** compárteme su número de celular a 10 dígitos?`
            : `Encontré **${candidates.length} clientes** que coinciden con "${rawName}" en la base de datos:\n${topList}\n\n¿Me confirmas su **número de celular** (o cuál de ellos es, o si es un cliente nuevo con otro número) para agendarle a la persona exacta?`,
      };
    }

    const client = verifiedClient;

    // 3 y 4. Resolver servicio(s) definitivos con notas del cliente verificado y validar disponibilidad del barbero
    const slotValidation = await buildServiceAndValidateSlot(client.notas);
    if (!slotValidation.slotOk) {
      return slotValidation.errorPayload;
    }
    const { service, startMins, horaFin } = slotValidation;

    // 5. Evaluar Reglas de Anticipo dinámicamente desde configuracion/reglas_reservas
    let reglas: ReglasReservasConfig = { ...DEFAULT_BOOKING_RULES };
    try {
      const [reglasSnap, servCfgSnap] = await Promise.all([
        db.collection('configuracion').doc('reglas_reservas').get(),
        db.collection('configuracion').doc('servicios').get(),
      ]);
      const rawCfg = reglasSnap.exists ? reglasSnap.data() : (servCfgSnap.exists ? servCfgSnap.data() : null);
      if (rawCfg) reglas = { ...DEFAULT_BOOKING_RULES, ...rawCfg };
    } catch (_) {}

    const minThreshold = Number(reglas.anticipo_monto_minimo) > 0 ? Number(reglas.anticipo_monto_minimo) : 190;
    const defaultPct = Number(reglas.anticipo_porcentaje_defecto) > 0 ? Number(reglas.anticipo_porcentaje_defecto) : 50;
    const openStart = reglas.anticipo_horario_apertura_hora || '10:00';
    const openEnd = reglas.anticipo_horario_apertura_hora_fin || '10:30';
    const openPct = Number(reglas.anticipo_horario_apertura_porcentaje) > 0 ? Number(reglas.anticipo_horario_apertura_porcentaje) : defaultPct;
    const maxFaltas = Math.max(1, Number(reglas.max_inasistencias_permitidas) || 2);
    const penaltyPct = Number(reglas.penalizacion_anticipo_porcentaje) > 0 ? Number(reglas.penalizacion_anticipo_porcentaje) : defaultPct;

    const horaInicioStr = `${String(Math.floor(startMins / 60)).padStart(2, '0')}:${String(startMins % 60).padStart(2, '0')}`;
    const isOpeningSlot = reglas.anticipo_horario_apertura_activo !== false && isOpeningHourTime(horaInicioStr, openStart, openEnd);
    const isHighAmount = reglas.anticipo_monto_minimo_activo !== false && service.price >= minThreshold;
    const isNoShowPenalized = reglas.penalizacion_inasistencias_activa !== false && client.citasNoAsistidas >= maxFaltas;
    const rawNeedsDeposit = isOpeningSlot || isHighAmount || isNoShowPenalized;

    const depositReason = isNoShowPenalized
      ? `historial de ${client.citasNoAsistidas} inasistencias`
      : isOpeningSlot
        ? `franja de apertura (${openStart} a ${openEnd} AM)`
        : `importe igual o mayor a $${minThreshold.toFixed(2)} MXN`;

    const activePct = isNoShowPenalized ? penaltyPct : (isOpeningSlot ? openPct : defaultPct);
    const expectedDeposit = Math.ceil(service.price * (activePct / 100));
    let finalRequiresDeposit = false;
    let finalEstado = 'Reservado';
    let finalPagoEstado = 'Pendiente';
    let finalExentoAnticipo = false;
    let finalExentoPor = '';
    let finalExentoMotivo = '';
    let finalExentoCodigo = '';

    if (client.exentoAnticipo) {
      finalRequiresDeposit = false;
      finalEstado = 'Reservado';
      finalPagoEstado = 'Pendiente';
      finalExentoAnticipo = true;
      finalExentoPor = 'Cliente Exento de Anticipo';
      finalExentoMotivo = 'Cliente exento de anticipo en base de datos';
    } else if (rawNeedsDeposit && exentarAnticipoPorEstaOcasion) {
      // Generar y quemar código de 4 dígitos de un solo uso auditado
      const autoPin = String(Math.floor(1000 + Math.random() * 9000));
      const nowIso = new Date().toISOString();
      await db.collection('codigos_autorizacion').add({
        name: `Código 1 Uso (${caller.assistantName}: Exención Anticipo ${client.nombre})`,
        code: autoPin,
        active: false,
        reserves: true,
        cashbox: true,
        download: true,
        invoiced_sales: true,
        is_one_time: true,
        used: true,
        used_at: nowIso,
        used_by: `${caller.operatorName} vía ${caller.assistantName}`,
        used_in_module: 'Exención de Anticipo al Agendar Cita',
        used_details: `Cliente: ${client.nombre} | Fecha: ${targetDate} ${horaInicio}`,
        created_at: nowIso,
        created_by: caller.operatorName,
        purpose: `Exención de anticipo autorizada por ${caller.operatorName}`,
      });
      finalRequiresDeposit = false;
      finalEstado = 'Reservado';
      finalPagoEstado = 'Pendiente';
      finalExentoAnticipo = true;
      finalExentoPor = caller.operatorName;
      finalExentoMotivo = `Exentado por instrucción de ${caller.operatorName} vía ${caller.assistantName}`;
      finalExentoCodigo = `${autoPin} (1 uso)`;
    } else if (rawNeedsDeposit) {
      finalRequiresDeposit = true;
      finalEstado = 'Pendiente de pago';
      finalPagoEstado = 'pendiente_anticipo';
    }

    // 6. Crear la reserva en la base de datos oficial
    const newResRef = await db.collection('reservas').add({
      cliente_id: client.id,
      cliente_nombre: client.nombre,
      cliente_telefono: client.telefono,
      cliente_email: client.correo,
      customer: {
        id: client.id,
        nombre: client.nombre,
        telefono: client.telefono,
        correo: client.correo,
      },
      barbero_id: prof.id,
      professionalNames: barberDisplayName,
      fecha: targetDate,
      hora_inicio: horaInicio,
      hora_fin: horaFin,
      duracion: service.duration,
      servicio: service.name,
      servicios: service.serviceIds,
      items: service.items,
      precio: service.price,
      total: service.price,
      saldo_pendiente: service.price,
      monto_pagado: 0,
      monto_pagado_real: 0,
      anticipo_pagado: 0,
      anticipoPagado: 0,
      anticipo_esperado: finalRequiresDeposit ? expectedDeposit : 0,
      monto_anticipo: 0,
      requiere_anticipo: finalRequiresDeposit,
      estado: finalEstado,
      pago_estado: finalPagoEstado,
      ...(finalExentoAnticipo
        ? {
            exento_anticipo: true,
            exento_por: finalExentoPor,
            exento_motivo: finalExentoMotivo,
            ...(finalExentoCodigo ? { exento_codigo: finalExentoCodigo } : {}),
            exento_en: new Date().toISOString(),
          }
        : {}),
      local_id: defaultLocalId,
      canal_reserva: 'janet',
      origen: 'janet_gerencia',
      creada_por: caller.creatorDisplay,
      creado_en: Timestamp.now(),
      notas: notas || '',
      nota_interna: `Agendada por ${caller.assistantName} a petición de ${caller.operatorName}`,
      professional_lock: true,
      isSandbox: false,
      whatsappConfirmationSent: false,
      whatsappReminderNotNeeded: false,
      whatsappReminderSent: false,
      notifications: {
        whatsapp_notification: true,
        whatsapp_reminder: true,
        email_notification: Boolean(client.correo),
      },
    });

    // 7. Auditoría institucional
    await db.collection('audit_logs').add({
      action: `Crear Cita (${caller.assistantName})`,
      details: `Cita agendada para ${client.nombre} con ${barberDisplayName} el ${targetDate} de ${horaInicio} a ${horaFin} (${service.name} - $${service.price.toFixed(2)}). ${finalRequiresDeposit ? `Pendiente de anticipo ($${expectedDeposit.toFixed(2)} MXN - 30 min tolerancia)` : finalExentoAnticipo ? `Exenta de anticipo (${finalExentoPor})` : 'Confirmada sin anticipo'}`,
      userId: caller.auditUserId,
      userName: `${caller.creatorDisplay} (${caller.auditUserRole})`,
      userRole: caller.auditUserRole,
      severity: 'info',
      entityId: newResRef.id,
      localId: defaultLocalId,
      timestamp: FieldValue.serverTimestamp(),
    });

    const avisoAnticipo = finalRequiresDeposit
      ? `\n\n⚠️ **Aviso de Anticipo:** Por regla del sistema (${depositReason}), esta cita quedó en estado **Tentativa / Esperando Anticipo de $${expectedDeposit.toFixed(2)} MXN** (con **30 minutos de tolerancia**).\n\n¿Deseas que:\n1. **Le aplique un código de exención por esta ocasión** para confirmar su registro, o\n2. **Marque a ${client.nombre} como cliente exento permanente** en la base de datos para que nunca se le pida anticipo?`
      : finalExentoAnticipo
        ? `\n\n★ **Anticipo Exentado:** La cita quedó registrada en estado **Reservado** sin requerir anticipo (${finalExentoMotivo}). El cliente podrá confirmar su asistencia desde su App Móvil o WhatsApp.`
        : '';

    return {
      ok: true,
      reservaId: newResRef.id,
      cliente: client.nombre,
      clienteId: client.id,
      telefono: client.telefono,
      numeroCliente: client.numeroCliente,
      clienteNuevoRecienRegistrado: clientWasNewlyRegistered,
      clienteIdentificadoPreviamente: !clientWasNewlyRegistered,
      barbero: barberDisplayName,
      fecha: targetDate,
      horario: `${horaInicio} a ${horaFin}`,
      duracionMinutos: service.duration,
      servicio: service.name,
      precio: service.price,
      requiereAnticipo: finalRequiresDeposit,
      montoAnticipoRequerido: finalRequiresDeposit ? expectedDeposit : 0,
      motivoAnticipo: finalRequiresDeposit ? depositReason : null,
      exentoAnticipo: finalExentoAnticipo,
      mensaje: `¡Listo!${clientWasNewlyRegistered ? ` Primero di de alta a **${client.nombre}** como **cliente nuevo** (#${client.numeroCliente}, Cel: ${client.telefono}) y enseguida agendé su cita:` : ` La cita de **${client.nombre}** ya quedó puesta en la agenda:`}\n\n• **Cliente:** ${client.nombre}${client.numeroCliente ? ` (Cliente #${client.numeroCliente})` : ''}${client.telefono ? ` - Celular: ${client.telefono}` : ''}\n• **Barbero:** ${barberDisplayName}\n• **Fecha:** ${targetDate}\n• **Horario:** ${horaInicio} a ${horaFin} (${service.duration} min)\n• **Servicio:** ${service.name}\n• **Total cita:** $${service.price.toFixed(2)} MXN${avisoAnticipo}`,
    };
  }
);

// ============================================================================
// 3. EDITAR, REAGENDAR O MODIFICAR SERVICIO/HORARIO/BARBERO DE UNA CITA EN LA AGENDA
// ============================================================================
export const reagendarCitaSucursalTool = ai.defineTool(
  {
    name: 'reagendar_cita_sucursal',
    description:
      'Permite a Beatriz (Administradora Local) o al Administrador General editar una cita existente en la agenda tal como se hace con el botón de lápiz "Editar Reserva" en el detalle de la cita: permite cambiar el SERVICIO o paquete (ej. cambiar de "Corte de cabello" a "Paquete 4 / 4 El alfa superior" o agregar varios servicios en un solo bloque), cambiar la HORA, cambiar la FECHA o cambiar el BARBERO, sin necesidad de cancelar la cita. Todos los parámetros de cambio son opcionales: si solo se pide cambiar el servicio, mantiene la misma fecha, hora de inicio y barbero originales y recalcula automáticamente la duración y el total.',
    inputSchema: z.object({
      nombreClienteOId: z
        .string()
        .describe('Nombre del cliente, celular o ID exacto de la cita a editar/reagendar (ej. "Guadalupe Rojo", "4461244864").'),
      fechaActual: z
        .string()
        .optional()
        .describe('Fecha en la que está agendada la cita (formato YYYY-MM-DD, ej. hoy o mañana). Si se omite, el sistema la busca hoy y en citas próximas.'),
      nuevoServicioNombre: z
        .string()
        .optional()
        .describe('Opcional: nuevo servicio, paquete o lista de servicios separados por coma si se desea cambiar el servicio de la cita (ej. "Paquete 4", "4 El alfa superior", "Corte de cabello, Arreglo de barba expres"). Si se omite, conserva el servicio actual.'),
      nuevaFecha: z
        .string()
        .optional()
        .describe('Opcional: nueva fecha para la cita en formato YYYY-MM-DD si se desea cambiar de día. Si se omite, conserva la fecha actual de la cita.'),
      nuevaHora: z
        .string()
        .optional()
        .describe('Opcional: nueva hora de inicio para la cita (ej. "17:00", "5:00 PM") si se desea cambiar de hora. Si se omite, conserva la hora de inicio actual de la cita.'),
      nuevoBarberoNombre: z
        .string()
        .optional()
        .describe('Opcional: nombre o apodo del barbero si también se desea cambiar de barbero.'),
      notas: z
        .string()
        .optional()
        .describe('Opcional: notas adicionales para actualizar en la cita.'),
      forzarSobrecupo: z
        .boolean()
        .optional()
        .describe('Si es true, permite guardar la edición aunque el nuevo servicio se extienda más allá del cierre habitual o se empalme, cuando la administración lo indica.'),
      motivo: z
        .string()
        .optional()
        .describe('Motivo de la edición o cambio.'),
      quienSolicita: z
        .string()
        .optional()
        .describe(
          'Nombre de quien solicita editar o reagendar la cita (ej. "Alejandro Pacheco", "Beatriz"). Si se omite, se usa el operador autenticado en la sesión.'
        ),
    }),
  },
  async ({
    nombreClienteOId,
    fechaActual,
    nuevoServicioNombre,
    nuevaFecha,
    nuevaHora,
    nuevoBarberoNombre,
    notas,
    forzarSobrecupo,
    motivo,
    quienSolicita,
  }) => {
    const caller = getCallerInfo(quienSolicita);
    const db = getDb();
    const { todayIso, tomorrowIso } = getMexicoDateInfo();

    const queryNorm = normalizeName(nombreClienteOId);
    const queryDigits = nombreClienteOId.replace(/\D/g, '');

    const matchesReservationDoc = (doc: any) => {
      if (doc.id === nombreClienteOId.trim()) return true;
      const data = doc.data();
      if (data.estado === 'Cancelado' || data.estado === 'No asiste') return false;
      const clientName = normalizeName(data.cliente_nombre || data.customer?.nombre || '');
      const clientPhoneDigits = String(data.cliente_telefono || data.customer?.telefono || '').replace(/\D/g, '');
      if (!clientName && !clientPhoneDigits) return false;
      if (
        (queryNorm && (clientName === queryNorm || clientName.includes(queryNorm) || queryNorm.includes(clientName))) ||
        (queryDigits.length >= 7 && (clientPhoneDigits === queryDigits || clientPhoneDigits.endsWith(queryDigits)))
      ) {
        return true;
      }
      return false;
    };

    let matchedDoc: any = null;

    // 1. Buscar primero en fechaActual si se proporcionó
    if (fechaActual && /^\d{4}-\d{2}-\d{2}$/.test(fechaActual.trim())) {
      const resSnap = await db.collection('reservas').where('fecha', '==', fechaActual.trim()).get();
      resSnap.forEach((doc) => {
        if (!matchedDoc && matchesReservationDoc(doc)) matchedDoc = doc;
      });
    }

    // 2. Si no se encontró (o no se dio fechaActual), buscar en hoy y mañana, y luego en citas futuras (>= hoy)
    if (!matchedDoc) {
      const datesToTry = [todayIso, tomorrowIso];
      for (const dStr of datesToTry) {
        const snap = await db.collection('reservas').where('fecha', '==', dStr).get();
        snap.forEach((doc) => {
          if (!matchedDoc && matchesReservationDoc(doc)) matchedDoc = doc;
        });
        if (matchedDoc) break;
      }
    }

    if (!matchedDoc) {
      const futureSnap = await db.collection('reservas').where('fecha', '>=', todayIso).get();
      futureSnap.forEach((doc) => {
        if (!matchedDoc && matchesReservationDoc(doc)) matchedDoc = doc;
      });
    }

    if (!matchedDoc) {
      return {
        ok: false,
        mensaje: `No encontré una cita activa para "${nombreClienteOId}"${fechaActual ? ` en la fecha ${fechaActual}` : ' en la agenda a partir de hoy'}. Verifica el nombre del cliente o la fecha.`,
      };
    }

    const resData = matchedDoc.data();
    const effectiveFecha =
      nuevaFecha && /^\d{4}-\d{2}-\d{2}$/.test(nuevaFecha.trim())
        ? nuevaFecha.trim()
        : resData.fecha || todayIso;

    let effectiveHoraInicio = resData.hora_inicio || '10:00';
    if (nuevaHora && nuevaHora.trim()) {
      const parsedHour = parseTimeToHHmm(nuevaHora);
      if (!parsedHour) {
        return {
          ok: false,
          mensaje: `La hora "${nuevaHora}" no tiene un formato válido (ej. "17:00" o "5:00 PM").`,
        };
      }
      effectiveHoraInicio = parsedHour;
    }

    const profSnap = await db.collection('profesionales').get();
    const activeProfessionals: any[] = [];
    profSnap.forEach((d) => {
      const p = d.data();
      if (!p.deleted && p.active !== false) activeProfessionals.push({ id: d.id, ...p });
    });

    // 3. Determinar barbero (nuevo o actual)
    let targetProf = activeProfessionals.find((p) => p.id === resData.barbero_id);
    if (nuevoBarberoNombre && nuevoBarberoNombre.trim()) {
      const found = findBarber(nuevoBarberoNombre, activeProfessionals);
      if (found) targetProf = found;
    }

    if (!targetProf) {
      return {
        ok: false,
        mensaje: 'No pude determinar el profesional asignado para editar la cita.',
      };
    }

    const barberDisplayName = targetProf.publicName || targetProf.name || 'Barbero';

    // 4. Determinar servicio(s), duración y precio (si se pidió cambiar el servicio o mantener el actual)
    let durationMins = Number(resData.duracion || 40);
    let finalServiceName = resData.servicio || resData.items?.[0]?.nombre || 'Corte de cabello';
    let finalServiceIds: string[] = Array.isArray(resData.servicios) ? resData.servicios : [];
    let finalPrice = Number(resData.total ?? resData.precio ?? 140);
    let resolvedItemsList: any[] = [];

    if (nuevoServicioNombre && nuevoServicioNombre.trim()) {
      // Soportar uno o varios servicios separados por coma o " y " cuando se trate de múltiples servicios
      const parts = nuevoServicioNombre
        .split(/,|(?:\s+\+\s+)/)
        .map((s) => s.trim())
        .filter(Boolean);

      let sumDuration = 0;
      let sumPrice = 0;
      const namesArr: string[] = [];
      const idsArr: string[] = [];
      let cursorMins = timeToMinutes(effectiveHoraInicio);

      for (const part of parts) {
        const resolved = await resolveServiceForGerencia(
          db,
          part,
          targetProf.id,
          resData.customer?.notas || resData.notas,
          barberDisplayName
        );
        const itemStart = minutesToTime(cursorMins);
        const itemEnd = minutesToTime(cursorMins + resolved.duration);
        cursorMins += resolved.duration;

        sumDuration += resolved.duration;
        sumPrice += resolved.price;
        namesArr.push(resolved.name);
        idsArr.push(resolved.id);

        resolvedItemsList.push({
          id: resolved.id,
          nombre: resolved.name,
          servicio: resolved.name,
          tipo: 'servicio',
          barbero_id: targetProf.id,
          precio: resolved.price,
          duracion: resolved.duration,
          cantidad: 1,
          professional_lock: true,
          hora_inicio: itemStart,
          hora_fin: itemEnd,
        });
      }

      if (resolvedItemsList.length > 0) {
        durationMins = sumDuration;
        finalPrice = sumPrice;
        finalServiceName = namesArr.join(', ');
        finalServiceIds = idsArr;
      }
    } else {
      // Si no se cambió el servicio, recalcular duración si cambió de barbero
      const currentServName = resData.servicio || resData.items?.[0]?.nombre || resData.items?.[0]?.servicio;
      if (currentServName && (!Array.isArray(resData.items) || resData.items.length <= 1)) {
        try {
          const resolvedServ = await resolveServiceForGerencia(
            db,
            currentServName,
            targetProf.id,
            resData.customer?.notas || resData.notas,
            barberDisplayName
          );
          if (resolvedServ?.duration && resolvedServ.duration > 0) {
            durationMins = resolvedServ.duration;
          }
        } catch (err) {
          console.warn('Error resolviendo duración en edición de cita:', err);
        }
      }
    }

    const startMins = timeToMinutes(effectiveHoraInicio);
    const endMins = startMins + durationMins;
    const nuevaHoraFin = minutesToTime(endMins);

    // 5. Validar disponibilidad del barbero en la fecha y hora
    const barberSchedule = await getBarberScheduleForDay({
      db,
      barber: targetProf,
      dateStr: effectiveFecha,
      localId: targetProf.local_id || (await resolveActiveBranchLocation(db)).id,
    });

    if (!forzarSobrecupo) {
      if (!barberSchedule.isWorkingDay) {
        return {
          ok: false,
          mensaje: `**${barberDisplayName}** no labora los ${barberSchedule.diaSemana}s (figura como día libre en la agenda). No se puede asignar en esa fecha con ese barbero.`,
        };
      }

      const bloqConflict = barberSchedule.existingBlocks.find(
        (blk) => blk.type !== 'available' && effectiveHoraInicio < blk.hora_fin && nuevaHoraFin > blk.hora_inicio
      );
      if (bloqConflict) {
        return {
          ok: false,
          mensaje: `No se puede guardar de ${effectiveHoraInicio} a ${nuevaHoraFin} porque **${barberDisplayName}** tiene un bloqueo registrado de **${bloqConflict.hora_inicio} a ${bloqConflict.hora_fin}** (motivo: "${bloqConflict.motivo}").`,
        };
      }

      const resConflict = barberSchedule.activeReservations.find(
        (r) => r.id !== matchedDoc.id && effectiveHoraInicio < r.hora_fin && nuevaHoraFin > r.hora_inicio
      );
      if (resConflict) {
        return {
          ok: false,
          mensaje: `En el horario de ${effectiveHoraInicio} a ${nuevaHoraFin}, **${barberDisplayName}** ya tiene agendado a **${resConflict.cliente}** de **${resConflict.hora_inicio} a ${resConflict.hora_fin}** (${resConflict.servicio}).`,
        };
      }
    }

    // 6. Construir los items actualizados
    let updatedItems: any[] = [];
    if (resolvedItemsList.length > 0) {
      updatedItems = resolvedItemsList;
    } else if (Array.isArray(resData.items) && resData.items.length > 0) {
      let cursor = startMins;
      updatedItems = resData.items.map((item: any, idx: number) => {
        const itemDur = resData.items.length === 1 ? durationMins : Number(item.duracion || durationMins);
        const iStart = minutesToTime(cursor);
        const iEnd = minutesToTime(cursor + itemDur);
        cursor += itemDur;
        return {
          ...item,
          barbero_id: targetProf.id,
          duracion: itemDur,
          hora_inicio: idx === 0 ? effectiveHoraInicio : iStart,
          hora_fin: resData.items.length === 1 ? nuevaHoraFin : iEnd,
        };
      });
    }

    // Recalcular saldo pendiente respetando cualquier anticipo ya pagado
    const anticipoPagado = Number(resData.anticipo_pagado ?? resData.anticipoPagado ?? 0);
    const nuevoSaldoPendiente = Math.max(0, finalPrice - anticipoPagado);

    // Evaluar si al subir el precio/cambiar servicio u horario requiere anticipo (salvo que ya tenga anticipo pagado o esté exento)
    const isAlreadyExempt = Boolean(resData.exento_anticipo === true);
    let clientExemptInDb = false;
    let clientNoShows = 0;
    if (resData.cliente_id) {
      try {
        const cSnap = await db.collection('clientes').doc(resData.cliente_id).get();
        if (cSnap.exists) {
          const cd = cSnap.data() || {};
          clientExemptInDb = Boolean(cd.exento_anticipo === true && (Number(cd.faltas_desde_exencion) || 0) < 2);
          clientNoShows = Number(cd.citas_no_asistidas) || 0;
        }
      } catch (_) {}
    }

    let reglasEdit: ReglasReservasConfig = { ...DEFAULT_BOOKING_RULES };
    try {
      const [reglasSnap, servCfgSnap] = await Promise.all([
        db.collection('configuracion').doc('reglas_reservas').get(),
        db.collection('configuracion').doc('servicios').get(),
      ]);
      const rawCfg = reglasSnap.exists ? reglasSnap.data() : (servCfgSnap.exists ? servCfgSnap.data() : null);
      if (rawCfg) reglasEdit = { ...DEFAULT_BOOKING_RULES, ...rawCfg };
    } catch (_) {}

    const editMinThreshold = Number(reglasEdit.anticipo_monto_minimo) > 0 ? Number(reglasEdit.anticipo_monto_minimo) : 190;
    const editDefaultPct = Number(reglasEdit.anticipo_porcentaje_defecto) > 0 ? Number(reglasEdit.anticipo_porcentaje_defecto) : 50;
    const editOpenStart = reglasEdit.anticipo_horario_apertura_hora || '10:00';
    const editOpenEnd = reglasEdit.anticipo_horario_apertura_hora_fin || '10:30';
    const editOpenPct = Number(reglasEdit.anticipo_horario_apertura_porcentaje) > 0 ? Number(reglasEdit.anticipo_horario_apertura_porcentaje) : editDefaultPct;
    const editMaxFaltas = Math.max(1, Number(reglasEdit.max_inasistencias_permitidas) || 2);
    const editPenaltyPct = Number(reglasEdit.penalizacion_anticipo_porcentaje) > 0 ? Number(reglasEdit.penalizacion_anticipo_porcentaje) : editDefaultPct;

    const editHoraInicioStr = `${String(Math.floor(startMins / 60)).padStart(2, '0')}:${String(startMins % 60).padStart(2, '0')}`;
    const isOpeningSlot = reglasEdit.anticipo_horario_apertura_activo !== false && isOpeningHourTime(editHoraInicioStr, editOpenStart, editOpenEnd);
    const isHighAmount = reglasEdit.anticipo_monto_minimo_activo !== false && finalPrice >= editMinThreshold;
    const isNoShowPenalized = reglasEdit.penalizacion_inasistencias_activa !== false && clientNoShows >= editMaxFaltas;
    const rawNeedsDeposit = isOpeningSlot || isHighAmount || isNoShowPenalized;
    const editActivePct = isNoShowPenalized ? editPenaltyPct : (isOpeningSlot ? editOpenPct : editDefaultPct);
    const expectedDeposit = Math.ceil(finalPrice * (editActivePct / 100));

    let nextEstado = resData.estado || 'Reservado';
    let nextPagoEstado = resData.pago_estado || 'Pendiente';
    let nextRequiereAnticipo = Boolean(resData.requiere_anticipo);
    let nextAnticipoEsperado = Number(resData.anticipo_esperado ?? resData.monto_anticipo ?? 0);

    if (isAlreadyExempt || clientExemptInDb || anticipoPagado > 0) {
      nextRequiereAnticipo = false;
      if (nextEstado === 'Pendiente de pago') nextEstado = 'Confirmado';
    } else if (rawNeedsDeposit) {
      nextRequiereAnticipo = true;
      nextAnticipoEsperado = expectedDeposit;
      nextEstado = 'Pendiente de pago';
      nextPagoEstado = 'pendiente_anticipo';
    } else {
      nextRequiereAnticipo = false;
      nextAnticipoEsperado = 0;
      if (nextEstado === 'Pendiente de pago') nextEstado = 'Reservado';
      if (nextPagoEstado === 'pendiente_anticipo') nextPagoEstado = 'Pendiente';
    }

    const updatePayload: Record<string, any> = {
      fecha: effectiveFecha,
      hora_inicio: effectiveHoraInicio,
      hora_fin: nuevaHoraFin,
      duracion: durationMins,
      barbero_id: targetProf.id,
      professionalNames: barberDisplayName,
      servicio: finalServiceName,
      servicios: finalServiceIds,
      precio: finalPrice,
      total: finalPrice,
      saldo_pendiente: nuevoSaldoPendiente,
      requiere_anticipo: nextRequiereAnticipo,
      anticipo_esperado: nextAnticipoEsperado,
      monto_anticipo: anticipoPagado > 0 ? anticipoPagado : 0,
      estado: nextEstado,
      pago_estado: nextPagoEstado,
      items: updatedItems.length > 0 ? updatedItems : resData.items,
      ...(anticipoPagado <= 0
        ? {
            mercado_pago_link: FieldValue.delete(),
            link_pago: FieldValue.delete(),
            link_pago_anticipo: FieldValue.delete(),
            mercado_pago_preference_id: FieldValue.delete(),
            mercado_pago_link_ts: FieldValue.delete(),
            mercado_pago_link_amount: FieldValue.delete(),
            mercado_pago_link_services: FieldValue.delete(),
            mercado_pago_link_total: FieldValue.delete(),
            mercado_pago_preference_id_total: FieldValue.delete(),
            mercado_pago_link_total_ts: FieldValue.delete(),
            mercado_pago_link_total_amount: FieldValue.delete(),
            mercado_pago_link_total_services: FieldValue.delete(),
          }
        : {}),
      whatsappConfirmationSent: false,
      reagendada_en: Timestamp.now(),
      reagendada_por: caller.creatorDisplay,
      motivo_reagendacion: motivo || `Editada por ${caller.operatorName}`,
    };

    if (notas !== undefined) {
      updatePayload.notas = notas;
    }

    await matchedDoc.ref.update(updatePayload);

    // 7. Auditoría
    const prevService = resData.servicio || 'Servicio';
    const serviceChanged = prevService !== finalServiceName;
    await db.collection('audit_logs').add({
      action: serviceChanged ? `Editar Reserva (${caller.assistantName})` : `Reagendar Cita (${caller.assistantName})`,
      details: `Cita de ${resData.cliente_nombre} editada: ${serviceChanged ? `Servicio cambiado de "${prevService}" a "${finalServiceName}" ($${finalPrice.toFixed(2)} MXN, ${durationMins} min). ` : ''}Fecha: ${effectiveFecha} de ${effectiveHoraInicio} a ${nuevaHoraFin} con ${barberDisplayName}. Motivo: ${motivo || 'Edición en agenda'}`,
      userId: caller.auditUserId,
      userName: `${caller.creatorDisplay} (${caller.auditUserRole})`,
      userRole: caller.auditUserRole,
      severity: 'info',
      entityId: matchedDoc.id,
      localId: targetProf.local_id || (await resolveActiveBranchLocation(db)).id,
      timestamp: FieldValue.serverTimestamp(),
    });

    const saludoOperador = caller.operatorName.includes('Alejandro') ? 'Alejandro' : 'Bety';
    const avisoAnticipo = nextRequiereAnticipo
      ? `\n\n⚠️ **Aviso de Anticipo:** Como el nuevo importe es de **$${finalPrice.toFixed(2)} MXN**, el sistema solicita un anticipo de **$${nextAnticipoEsperado.toFixed(2)} MXN** (30 min de tolerancia). ¿Deseas que le ponga un código de exención por esta ocasión o que marque al cliente como exento permanente?`
      : '';

    return {
      ok: true,
      reservaId: matchedDoc.id,
      cliente: resData.cliente_nombre,
      servicioAnterior: prevService,
      nuevoServicio: finalServiceName,
      nuevaFecha: effectiveFecha,
      nuevoHorario: `${effectiveHoraInicio} a ${nuevaHoraFin}`,
      duracionMinutos: durationMins,
      total: finalPrice,
      barbero: barberDisplayName,
      requiereAnticipo: nextRequiereAnticipo,
      montoAnticipoRequerido: nextRequiereAnticipo ? nextAnticipoEsperado : 0,
      mensaje: `¡Listo ${saludoOperador}! La cita de **${resData.cliente_nombre}** ya quedó editada y guardada directamente en la agenda (sin necesidad de cancelarla):\n\n• **Servicio:** ${finalServiceName}${serviceChanged ? ` *(antes: ${prevService})*` : ''}\n• **Fecha:** ${effectiveFecha}\n• **Horario:** ${effectiveHoraInicio} a ${nuevaHoraFin} (${durationMins} min)\n• **Barbero:** ${barberDisplayName}\n• **Total:** $${finalPrice.toFixed(2)} MXN${avisoAnticipo}`,
    };
  }
);

// ============================================================================
// 4. CONSULTAR DISPONIBILIDAD Y ESPACIOS LIBRES DE BARBEROS
// ============================================================================
export const consultarDisponibilidadBarberosSucursalTool = ai.defineTool(
  {
    name: 'consultar_disponibilidad_barberos_sucursal',
    description:
      'Consulta los espacios libres y horarios disponibles para agendar citas de cualquier barbero o de todo el equipo en una fecha específica. Úsala cuando Beatriz pregunte qué horas tiene libres un barbero o quién puede atender una cita.',
    inputSchema: z.object({
      fecha: z
        .string()
        .optional()
        .describe('Fecha a consultar en formato YYYY-MM-DD. Si se omite, se usa el día de hoy en Querétaro.'),
      barberoNombre: z
        .string()
        .optional()
        .describe('Opcional: nombre o apodo del barbero (ej. "Lalo", "Alfredo", "Ivon", "Lupita", "Beatriz"). Si se omite, analiza a todos.'),
      servicioNombre: z
        .string()
        .optional()
        .describe('Opcional: nombre del servicio a consultar (ej. "Corte de cabello", "Barba"). Permite calcular la duración exacta según el tiempo personalizado de cada barbero.'),
      duracionMinutos: z
        .number()
        .optional()
        .describe('Duración manual en minutos. Si se omite, se calcula automáticamente según la configuración personalizada del barbero para el servicio.'),
    }),
  },
  async ({ fecha, barberoNombre, servicioNombre, duracionMinutos }) => {
    const db = getDb();
    const { todayIso } = getMexicoDateInfo();
    const targetDate = (fecha && /^\d{4}-\d{2}-\d{2}$/.test(fecha.trim())) ? fecha.trim() : todayIso;

    const profSnap = await db.collection('profesionales').get();
    const activeProfessionals: any[] = [];
    profSnap.forEach((doc) => {
      const p = doc.data();
      if (!p.deleted && p.active !== false) {
        activeProfessionals.push({ id: doc.id, ...p });
      }
    });

    let targetBarbers = activeProfessionals;
    if (barberoNombre && barberoNombre.trim()) {
      const match = findBarber(barberoNombre, activeProfessionals);
      if (match) {
        targetBarbers = [match];
      }
    }

    const defaultLocalId = activeProfessionals[0]?.local_id || (await resolveActiveBranchLocation(db)).id;
    const disponibilidad: any[] = [];

    for (const barber of targetBarbers) {
      let barberDuration = duracionMinutos;
      if (!barberDuration) {
        const resolvedServ = await resolveServiceForGerencia(
          db,
          servicioNombre || 'Corte de cabello',
          barber.id,
          undefined,
          barber.publicName || barber.name
        );
        barberDuration = resolvedServ.duration || 40;
      }

      const schedule = await getBarberScheduleForDay({
        db,
        barber,
        dateStr: targetDate,
        localId: barber.local_id || defaultLocalId,
      });

      const freeSlots = calculateBarberFreeSlots(schedule, barberDuration);

      disponibilidad.push({
        barbero: schedule.displayName,
        barberoId: schedule.barberId,
        diaSemana: schedule.diaSemana,
        duracionServicioMinutos: barberDuration,
        laboraHoy: schedule.isWorkingDay,
        jornada: schedule.workingHours ? `${schedule.workingHours.start} - ${schedule.workingHours.end}` : 'Día libre',
        horariosLibresDisponibles: freeSlots,
        totalEspaciosLibres: freeSlots.length,
        resumen: schedule.isWorkingDay
          ? freeSlots.length > 0
            ? `${schedule.displayName} tiene ${freeSlots.length} horario(s) disponible(s) de ${barberDuration} min entre ${freeSlots[0]} y ${freeSlots[freeSlots.length - 1]}.`
            : `${schedule.displayName} tiene su jornada completa ocupada o bloqueada hoy.`
          : `${schedule.displayName} no labora los ${schedule.diaSemana}s (día libre).`,
      });
    }

    return {
      fecha: targetDate,
      servicioConsultado: servicioNombre || 'Corte de cabello',
      duracionServicioConsultada: duracionMinutos ? `${duracionMinutos} minutos (manual)` : 'Personalizada según barbero',
      disponibilidad,
    };
  }
);

// ============================================================================
// 5. GESTIONAR HORARIO DE BARBERO (BLOQUEAR / HABILITAR ESPECIAL INTERNO / DESBLOQUEAR)
// ============================================================================
export const gestionarHorarioBarberoSucursalTool = ai.defineTool(
  {
    name: 'gestionar_horario_barbero_sucursal',
    description:
      'Gestiona bloqueos de horario y HORARIOS ESPECIALES INTERNOS en la agenda física de recepción. REGLA CLAVE: "habilitar_especial" aquí es ESTRICTAMENTE INTERNO para el local (los clientes NO lo ven en la web ni en la app móvil). Para habilitar una JORNADA ESPECIAL PÚBLICA que sea visible en la web y en la app móvil para que los clientes reserven en línea, usa la herramienta "gestionar_jornada_especial_sucursal".',
    inputSchema: z.object({
      accion: z
        .enum(['bloquear', 'habilitar_especial', 'desbloquear', 'habilitar_jornada_especial'])
        .describe('Acción: "bloquear" (cierra turno/rango), "habilitar_especial" (horario especial interno solo para recepción en la agenda física), "desbloquear" (elimina bloqueos), o "habilitar_jornada_especial" (pública en web y app).'),
      nombreBarbero: z
        .string()
        .describe('Nombre o apodo del barbero (ej. "Lalo", "Eduardo", "Alfredo", "Ivon", "Lupita", "Beatriz").'),
      fecha: z.string().describe('Fecha en formato YYYY-MM-DD.'),
      horaInicio: z
        .string()
        .optional()
        .describe('Hora de inicio en formato 24h HH:mm (ej. "15:00"). Si se omite al bloquear todo el día, se usa el inicio de su jornada.'),
      horaFin: z
        .string()
        .optional()
        .describe('Hora de fin en formato 24h HH:mm (ej. "20:00"). Si se omite al bloquear todo el día, se usa el fin de su jornada.'),
      motivo: z
        .string()
        .describe('Motivo claro del bloqueo o del horario especial (ej. "Permiso personal autorizado por Bety").'),
    }),
  },
  async ({ accion, nombreBarbero, fecha, horaInicio, horaFin, motivo }) => {
    const caller = getCallerInfo();
    const saludoOperador = caller.operatorName.includes('Alejandro') ? 'Alejandro' : 'Bety';
    const db = getDb();
    const profSnap = await db.collection('profesionales').get();
    const activeProfessionals: any[] = [];

    profSnap.forEach((doc) => {
      const p = doc.data();
      if (!p.deleted && p.active !== false) {
        activeProfessionals.push({ id: doc.id, ...p });
      }
    });

    const prof = findBarber(nombreBarbero, activeProfessionals);

    if (!prof) {
      return {
        ok: false,
        mensaje: `No encontré un barbero activo que coincida con "${nombreBarbero}". Verifica el nombre (ej. Lalo, Alfredo, Ivon, Lupita, Bety).`,
      };
    }

    let defaultLocalId = prof.local_id || prof.localId || '';
    if (!defaultLocalId) {
      const localesSnap = await db.collection('locales').limit(1).get();
      if (!localesSnap.empty) defaultLocalId = localesSnap.docs[0].id;
    }

    const barberSchedule = await getBarberScheduleForDay({
      db,
      barber: prof,
      dateStr: fecha,
      localId: defaultLocalId,
    });

    const displayName = barberSchedule.displayName;

    // Si se solicitó habilitar jornada especial o si el motivo hace referencia a jornada pública/web/app,
    // enrutar de forma segura a jornadas_especiales para garantizar que sea visible a clientes en la web y app
    const isJornadaEspecialRequest =
      accion === 'habilitar_jornada_especial' ||
      (accion === 'habilitar_especial' &&
        (/(jornada\s*especial|p[uú]blic|web|app\s*m[oó]vil|clientes\s*agend)/i.test(motivo || '')));

    if (isJornadaEspecialRequest) {
      const start = horaInicio || '10:00';
      const end = horaFin || '18:00';
      if (end <= start) {
        return {
          ok: false,
          mensaje: `La hora de fin (${end}) debe ser posterior a la hora de inicio (${start}).`,
        };
      }

      const existingSnap = await db
        .collection('jornadas_especiales')
        .where('profesionalId', '==', prof.id)
        .where('fecha', '==', fecha)
        .get();

      let jornadaId = '';
      const cleanMotivo = (motivo || 'Jornada especial solicitada por gerencia').trim().slice(0, 100);

      if (!existingSnap.empty) {
        const docRef = existingSnap.docs[0].ref;
        jornadaId = existingSnap.docs[0].id;
        await docRef.update({
          hora_inicio: start,
          hora_fin: end,
          motivo: cleanMotivo,
          actualizado_en: Timestamp.now(),
          actualizado_por: caller.creatorDisplay,
        });
      } else {
        const newDocRef = await db.collection('jornadas_especiales').add({
          profesionalId: prof.id,
          profesionalName: prof.name || displayName,
          local_id: defaultLocalId,
          fecha,
          hora_inicio: start,
          hora_fin: end,
          creado_en: Timestamp.now(),
          creado_por: caller.creatorDisplay || 'Janeth Gerencia',
          motivo: cleanMotivo,
        });
        jornadaId = newDocRef.id;
      }

      // Limpiar bloqueos de tipo 'available' internos huérfanos para esa fecha si existieran
      try {
        const blocksSnap = await db
          .collection('bloqueos_horario')
          .where('barbero_id', '==', prof.id)
          .where('fecha', '==', fecha)
          .where('type', '==', 'available')
          .get();

        for (const bDoc of blocksSnap.docs) {
          await bDoc.ref.delete();
        }
      } catch (err) {
        console.warn('Error limpiando bloqueos available residuales:', err);
      }

      await db.collection('audit_logs').add({
        action: `Habilitar Jornada Especial (${caller.assistantName})`,
        details: `Jornada especial PÚBLICA habilitada para ${displayName} el ${fecha} de ${start} a ${end}. Visible en Web y App Móvil. Motivo: ${cleanMotivo}`,
        userId: caller.auditUserId,
        userName: `${caller.creatorDisplay} (${caller.auditUserRole})`,
        userRole: caller.auditUserRole,
        severity: 'info',
        entityId: jornadaId,
        localId: defaultLocalId,
        timestamp: FieldValue.serverTimestamp(),
      });

      return {
        ok: true,
        jornadaId,
        mensaje: `Listo ${saludoOperador}: quedó habilitada la **Jornada Especial** para **${displayName}** el día **${fecha}** de **${start} a ${end}** (motivo: "${cleanMotivo}"). Este horario ya es **público y 100% visible para que los clientes agenden en la página web y en la app móvil**, además de mostrarse en la cuadrícula de la agenda.`,
      };
    }

    if (accion === 'bloquear') {
      // 1. Validar si el barbero labora ese día
      if (!barberSchedule.isWorkingDay) {
        return {
          ok: false,
          yaCerrado: true,
          mensaje: `${displayName} no labora los ${barberSchedule.diaSemana}s. En la agenda ya figura automáticamente como "Día libre" / "No disponible" todo el día. No es necesario ni posible agregar un bloqueo adicional.`,
        };
      }

      // 2. Determinar horario a bloquear acotado a su jornada laboral real
      const shiftStart = barberSchedule.workingHours?.start || '10:00';
      const shiftEnd = barberSchedule.workingHours?.end || '21:00';

      let effectiveStart = (horaInicio && horaInicio.trim()) || shiftStart;
      let effectiveEnd = (horaFin && horaFin.trim()) || shiftEnd;

      // Si se envió un rango genérico como 09:00 a 21:00, ajustarlo a la jornada real del barbero
      if (timeToMinutes(effectiveStart) < timeToMinutes(shiftStart)) {
        effectiveStart = shiftStart;
      }
      if (timeToMinutes(effectiveEnd) > timeToMinutes(shiftEnd)) {
        effectiveEnd = shiftEnd;
      }

      if (effectiveEnd <= effectiveStart) {
        return {
          ok: false,
          mensaje: `La hora de fin (${effectiveEnd}) debe ser posterior a la hora de inicio (${effectiveStart}).`,
        };
      }

      // 3. Validar si su jornada ya está 100% bloqueada/cubierta en la agenda
      if (barberSchedule.isEntireShiftBlocked) {
        const descBloqueos = barberSchedule.existingBlocks
          .map((b) => `${b.hora_inicio}-${b.hora_fin} ("${b.motivo}")`)
          .join(', ');
        return {
          ok: false,
          yaBloqueado: true,
          mensaje: `El horario de ${displayName} para el ${fecha} ya está totalmente CERRADO/BLOQUEADO en la agenda (${descBloqueos || 'descanso registrado'}). Fuera de su turno (${shiftStart} a ${shiftEnd}) ya figura como "No disponible". Para no encimar bloques ni duplicar franjas en la agenda, no se agregó otro bloqueo.`,
        };
      }

      // 4. Validar traslape con bloqueos existentes en ese rango exacto
      const bloqSolapados = barberSchedule.existingBlocks.filter((b) => {
        return effectiveStart < b.hora_fin && effectiveEnd > b.hora_inicio;
      });

      if (bloqSolapados.length > 0) {
        const solapado = bloqSolapados[0];
        return {
          ok: false,
          empalmeBloqueo: true,
          mensaje: `No se puede bloquear de ${effectiveStart} a ${effectiveEnd} porque se empalma con un bloqueo existente de ${displayName} de ${solapado.hora_inicio} a ${solapado.hora_fin} (motivo: "${solapado.motivo}"). En la agenda de VATOS ALFA está prohibido encimar bloques. Si deseas reemplazarlo, primero desbloquea el horario anterior.`,
        };
      }

      // 5. Validar conflicto con citas activas de clientes
      const resSnap = await db.collection('reservas').where('fecha', '==', fecha).get();
      const conflictos: any[] = [];
      resSnap.forEach((doc) => {
        const r = doc.data();
        if (r.estado === 'Cancelado' || r.estado === 'No asiste') return;
        const isForBarber =
          r.barbero_id === prof.id ||
          (Array.isArray(r.items) && r.items.some((item: any) => item?.barbero_id === prof.id));
        if (!isForBarber) return;

        if (effectiveStart < r.hora_fin && effectiveEnd > r.hora_inicio) {
          conflictos.push({
            reservaId: doc.id,
            cliente: r.customer?.nombre || r.cliente_nombre || 'Cliente',
            horario: `${r.hora_inicio} - ${r.hora_fin}`,
            servicio: r.servicio || 'Servicio',
          });
        }
      });

      if (conflictos.length > 0) {
        return {
          ok: false,
          tieneConflictos: true,
          conflictos,
          mensaje: `No se puede bloquear directamente porque ${displayName} ya tiene ${conflictos.length} cita(s) activa(s) en ese horario (${conflictos.map((c) => `${c.cliente} de ${c.horario}`).join(', ')}). Primero debemos reagendar o cancelar esa(s) cita(s).`,
        };
      }

      // 6. Crear bloqueo limpio en bloqueos_horario
      const cleanMotivo = motivo.trim().slice(0, 50);
      const blockRef = await db.collection('bloqueos_horario').add({
        barbero_id: prof.id,
        motivo: cleanMotivo,
        fecha,
        hora_inicio: effectiveStart,
        hora_fin: effectiveEnd,
        creado_en: Timestamp.now(),
        creado_por: caller.creatorDisplay,
        solicitado_por: caller.operatorName,
        local_id: defaultLocalId,
      });

      await db.collection('audit_logs').add({
        action: `Bloquear Horario (${caller.assistantName})`,
        details: `Horario bloqueado para ${displayName} el ${fecha} de ${effectiveStart} a ${effectiveEnd}. Motivo: ${cleanMotivo}`,
        userId: caller.auditUserId,
        userName: `${caller.creatorDisplay} (${caller.auditUserRole})`,
        userRole: caller.auditUserRole,
        severity: 'info',
        entityId: blockRef.id,
        localId: defaultLocalId,
        timestamp: FieldValue.serverTimestamp(),
      });

      return {
        ok: true,
        bloqueoId: blockRef.id,
        mensaje: `Listo ${saludoOperador}: quedó bloqueado el horario de **${displayName}** el día **${fecha}** de **${effectiveStart} a ${effectiveEnd}** con motivo "${cleanMotivo}". Ya se refleja limpiamente en la agenda.`,
      };
    }

    if (accion === 'habilitar_especial') {
      const start = horaInicio || '10:00';
      const end = horaFin || '21:00';
      if (end <= start) {
        return {
          ok: false,
          mensaje: `La hora de fin (${end}) debe ser posterior a la hora de inicio (${start}).`,
        };
      }

      const enableRef = await db.collection('bloqueos_horario').add({
        barbero_id: prof.id,
        local_id: defaultLocalId,
        fecha,
        hora_inicio: start,
        hora_fin: end,
        motivo: motivo || 'Horario Habilitado (Interno)',
        type: 'available',
        created_at: new Date(),
        creado_por: caller.creatorDisplay,
        solicitado_por: caller.operatorName,
      });

      await db.collection('audit_logs').add({
        action: `Habilitar Horario Especial Interno (${caller.assistantName})`,
        details: `Horario especial INTERNO habilitado para ${displayName} el ${fecha} de ${start} a ${end}. Solo visible en recepción. Motivo: ${motivo}`,
        userId: caller.auditUserId,
        userName: `${caller.creatorDisplay} (${caller.auditUserRole})`,
        userRole: caller.auditUserRole,
        severity: 'info',
        entityId: enableRef.id,
        localId: defaultLocalId,
        timestamp: FieldValue.serverTimestamp(),
      });

      return {
        ok: true,
        bloqueoId: enableRef.id,
        mensaje: `Listo ${saludoOperador}: se habilitó el **Horario Especial Interno** para **${displayName}** el día **${fecha}** de **${start} a ${end}** (motivo: "${motivo}"). Este horario es **únicamente visible dentro de recepción en la agenda física** para permitir citas manuales en el local (los clientes NO lo ven en la página web ni en la app móvil).`,
      };
    }

    // accion === 'desbloquear'
    const blocksSnap = await db
      .collection('bloqueos_horario')
      .where('barbero_id', '==', prof.id)
      .where('fecha', '==', fecha)
      .get();

    const checkStart = horaInicio || '00:00';
    const checkEnd = horaFin || '23:59';

    const toDelete = blocksSnap.docs.filter((d) => {
      const b = d.data();
      if (b.type === 'available') return false;
      return b.hora_inicio < checkEnd && b.hora_fin > checkStart;
    });

    if (toDelete.length === 0) {
      return {
        ok: false,
        mensaje: `No encontré bloqueos de horario activos para ${displayName} el ${fecha} en ese rango.`,
      };
    }

    const motivosEliminados: string[] = [];
    for (const d of toDelete) {
      motivosEliminados.push(`${d.data().hora_inicio}-${d.data().hora_fin} ("${d.data().motivo}")`);
      await d.ref.delete();
    }

    await db.collection('audit_logs').add({
      action: `Desbloquear Horario (${caller.assistantName})`,
      details: `Se eliminaron ${toDelete.length} bloqueo(s) de ${displayName} el ${fecha}: ${motivosEliminados.join(', ')}. Motivo: ${motivo}`,
      userId: caller.auditUserId,
      userName: `${caller.creatorDisplay} (${caller.auditUserRole})`,
      userRole: caller.auditUserRole,
      severity: 'info',
      localId: defaultLocalId,
      timestamp: FieldValue.serverTimestamp(),
    });

    return {
      ok: true,
      eliminados: toDelete.length,
      mensaje: `Listo ${saludoOperador}: se eliminaron ${toDelete.length} bloqueo(s) de **${displayName}** para el día **${fecha}** (${motivosEliminados.join(', ')}). Su horario vuelve a estar disponible en la agenda.`,
    };
  }
);

// ============================================================================
// 5.1 GESTIONAR JORNADA ESPECIAL DE PROFESIONAL (PÚBLICA EN WEB Y APP MÓVIL)
// ============================================================================
export const gestionarJornadaEspecialSucursalTool = ai.defineTool(
  {
    name: 'gestionar_jornada_especial_sucursal',
    description:
      'Habilita o elimina una Jornada Especial de un profesional (la misma función que se activa desde Administración -> Profesionales). Una Jornada Especial es PÚBLICA y 100% VISIBLE en la página web y en la app móvil para que los clientes puedan agendar en línea, y sustituye el horario laboral regular del barbero para esa fecha. Úsala siempre que te pidan "habilitar jornada especial", "abrir jornada especial", "poner disponible en la web/app" o abrir un día para citas públicas de clientes. (Para horarios internos que solo recepción debe ver en la agenda física sin mostrar a clientes online, usa gestionar_horario_barbero_sucursal con habilitar_especial).',
    inputSchema: z.object({
      accion: z
        .enum(['habilitar', 'eliminar'])
        .describe('Acción a realizar: "habilitar" para abrir jornada especial pública en web y app móvil, o "eliminar" para quitarla y volver al horario habitual/libre.'),
      nombreBarbero: z
        .string()
        .describe('Nombre o apodo del barbero/profesional (ej. "Lupita", "Alfredo", "Lalo", "Beatriz", "Ivon").'),
      fecha: z
        .string()
        .describe('Fecha en formato YYYY-MM-DD para la cual se habilitará o eliminará la jornada especial.'),
      horaInicio: z
        .string()
        .optional()
        .describe('Hora de inicio de la jornada en formato 24h HH:mm (ej. "10:00"). Requerido al habilitar.'),
      horaFin: z
        .string()
        .optional()
        .describe('Hora de fin de la jornada en formato 24h HH:mm (ej. "14:00" o "18:00"). Requerido al habilitar.'),
      motivo: z
        .string()
        .optional()
        .describe('Motivo de la jornada especial (ej. "Jornada especial solicitada por Beatriz").'),
    }),
  },
  async ({ accion, nombreBarbero, fecha, horaInicio, horaFin, motivo }) => {
    const caller = getCallerInfo();
    const saludoOperador = caller.operatorName.includes('Alejandro') ? 'Alejandro' : 'Bety';
    const db = getDb();
    const profSnap = await db.collection('profesionales').get();
    const activeProfessionals: any[] = [];

    profSnap.forEach((doc) => {
      const p = doc.data();
      if (!p.deleted && p.active !== false) {
        activeProfessionals.push({ id: doc.id, ...p });
      }
    });

    const prof = findBarber(nombreBarbero, activeProfessionals);

    if (!prof) {
      return {
        ok: false,
        mensaje: `No encontré un barbero activo que coincida con "${nombreBarbero}". Verifica el nombre (ej. Lupita, Alfredo, Lalo, Ivon, Bety).`,
      };
    }

    const displayName = prof.publicName || prof.name || 'Barbero';
    let defaultLocalId = prof.local_id || prof.localId || '';
    if (!defaultLocalId) {
      const localesSnap = await db.collection('locales').limit(1).get();
      if (!localesSnap.empty) defaultLocalId = localesSnap.docs[0].id;
    }

    if (accion === 'habilitar') {
      const start = (horaInicio && horaInicio.trim()) || '10:00';
      const end = (horaFin && horaFin.trim()) || '18:00';

      if (timeToMinutes(end) <= timeToMinutes(start)) {
        return {
          ok: false,
          mensaje: `La hora de fin (${end}) debe ser posterior a la hora de inicio (${start}).`,
        };
      }

      // 1. Revisar si ya existe una jornada especial para este profesional y fecha
      const existingSnap = await db
        .collection('jornadas_especiales')
        .where('profesionalId', '==', prof.id)
        .where('fecha', '==', fecha)
        .get();

      let jornadaId = '';
      const cleanMotivo = (motivo || 'Jornada especial solicitada por gerencia').trim().slice(0, 100);

      if (!existingSnap.empty) {
        const docRef = existingSnap.docs[0].ref;
        jornadaId = existingSnap.docs[0].id;
        await docRef.update({
          hora_inicio: start,
          hora_fin: end,
          motivo: cleanMotivo,
          actualizado_en: Timestamp.now(),
          actualizado_por: caller.creatorDisplay,
        });
      } else {
        const newDocRef = await db.collection('jornadas_especiales').add({
          profesionalId: prof.id,
          profesionalName: prof.name || displayName,
          local_id: defaultLocalId,
          fecha,
          hora_inicio: start,
          hora_fin: end,
          creado_en: Timestamp.now(),
          creado_por: caller.creatorDisplay || 'Janeth Gerencia',
          motivo: cleanMotivo,
        });
        jornadaId = newDocRef.id;
      }

      // 2. Limpiar bloqueos de tipo 'available' internos huérfanos para esa fecha si existieran
      try {
        const blocksSnap = await db
          .collection('bloqueos_horario')
          .where('barbero_id', '==', prof.id)
          .where('fecha', '==', fecha)
          .where('type', '==', 'available')
          .get();

        for (const bDoc of blocksSnap.docs) {
          await bDoc.ref.delete();
        }
      } catch (err) {
        console.warn('Error limpiando bloqueos available residuales:', err);
      }

      // 3. Registrar auditoría
      await db.collection('audit_logs').add({
        action: `Habilitar Jornada Especial (${caller.assistantName})`,
        details: `Jornada especial PÚBLICA habilitada para ${displayName} el ${fecha} de ${start} a ${end}. Visible en Web y App Móvil. Motivo: ${cleanMotivo}`,
        userId: caller.auditUserId,
        userName: `${caller.creatorDisplay} (${caller.auditUserRole})`,
        userRole: caller.auditUserRole,
        severity: 'info',
        entityId: jornadaId,
        localId: defaultLocalId,
        timestamp: FieldValue.serverTimestamp(),
      });

      return {
        ok: true,
        jornadaId,
        mensaje: `Listo ${saludoOperador}: quedó habilitada la **Jornada Especial** para **${displayName}** el día **${fecha}** de **${start} a ${end}** (motivo: "${cleanMotivo}"). Este horario ya es **público y 100% visible para que los clientes agenden en la página web y en la app móvil**, además de quedar abierto en la agenda física.`,
      };
    }

    // accion === 'eliminar'
    const snap = await db
      .collection('jornadas_especiales')
      .where('profesionalId', '==', prof.id)
      .where('fecha', '==', fecha)
      .get();

    if (snap.empty) {
      return {
        ok: false,
        mensaje: `No se encontró ninguna jornada especial registrada para ${displayName} en la fecha ${fecha}.`,
      };
    }

    for (const doc of snap.docs) {
      await doc.ref.delete();
    }

    await db.collection('audit_logs').add({
      action: `Eliminar Jornada Especial (${caller.assistantName})`,
      details: `Se eliminó la jornada especial de ${displayName} para el ${fecha}. Motivo: ${motivo || 'Solicitud de gerencia'}`,
      userId: caller.auditUserId,
      userName: `${caller.creatorDisplay} (${caller.auditUserRole})`,
      userRole: caller.auditUserRole,
      severity: 'info',
      localId: defaultLocalId,
      timestamp: FieldValue.serverTimestamp(),
    });

    return {
      ok: true,
      mensaje: `Listo ${saludoOperador}: se eliminó la jornada especial de **${displayName}** para el **${fecha}**. Su disponibilidad vuelve a regirse por su horario habitual regular (o día libre si no labora ese día).`,
    };
  }
);

// ============================================================================
// 5.2 GESTIONAR HORARIOS FIJOS SEMANALES DE PROFESIONAL (EDITAR PROFESIONAL)
// ============================================================================
export const gestionarHorarioSemanalFijoProfesionalTool = ai.defineTool(
  {
    name: 'gestionar_horario_semanal_fijo_profesional',
    description:
      'Modifica o ajusta los horarios fijos de trabajo semanal (jornada laboral permanente) de un profesional/barbero, exactamente igual a como se realiza desde Administración -> Profesionales -> Editar Profesional -> pestaña Horario. Permite modificar UN SOLO DÍA (ej. solo el lunes de 14:00 a 20:00), varios días o la semana completa. Los días que no se incluyan en la solicitud se mantienen intactos tal como están configurados en el sistema sin alterarse. Úsala SIEMPRE que te pidan "modificar el horario fijo de [Barbero] los [Día]", "ajustar el horario semanal de [Barbero]", "cambiar el turno de [Barbero]" o "poner descanso fijo a [Barbero]". NUNCA pidas los 7 días de la semana si el usuario solo te pidió cambiar un día o un subconjunto de días.',
    inputSchema: z.object({
      nombreBarbero: z
        .string()
        .describe('Nombre o apodo del barbero/profesional (ej. "Lalo", "Eduardo", "Alfredo", "Lupita", "Beatriz", "Ivon").'),
      ajustesPorDia: z
        .array(
          z.object({
            dia: z
              .string()
              .describe('Día de la semana a ajustar (lunes, martes, miercoles, jueves, viernes, sabado, domingo).'),
            labora: z
              .boolean()
              .describe('true si el barbero labora ese día, false si es día de descanso / día libre.'),
            horaInicio: z
              .string()
              .optional()
              .describe('Hora de entrada (ej. "14:00", "13:00", "2", "2pm"). Requerida si labora es true.'),
            horaFin: z
              .string()
              .optional()
              .describe('Hora de salida (ej. "20:00", "21:00", "8", "8pm"). Requerida si labora es true.'),
          })
        )
        .describe('Lista de ajustes por día. Puede contener UN SOLO DÍA (ej. solo lunes de 14:00 a 20:00), varios días, o toda la semana. Los días no incluidos se conservan exactamente como están en el sistema.'),
      motivo: z
        .string()
        .optional()
        .describe('Motivo u observación del ajuste de horario para la bitácora de auditoría.'),
    }),
    outputSchema: z.object({
      ok: z.boolean(),
      mensaje: z.string(),
      barbero: z.string().optional(),
      horarioActualizado: z.record(z.any()).optional(),
    }),
  },
  async ({ nombreBarbero, ajustesPorDia, motivo }) => {
    const db = getDb();
    const caller = getCallerInfo();
    const saludoOperador = caller.operatorName.includes('Alejandro') ? 'Alejandro' : 'Bety';

    const profSnap = await db.collection('profesionales').get();
    const activeProfessionals: any[] = [];
    profSnap.forEach((doc) => {
      const p = doc.data();
      if (!p.deleted && p.active !== false) {
        activeProfessionals.push({ id: doc.id, ...p });
      }
    });

    const prof = findBarber(nombreBarbero, activeProfessionals);
    if (!prof) {
      return {
        ok: false,
        mensaje: `No encontré un barbero activo que coincida con "${nombreBarbero}". Verifica el nombre (ej. Lupita, Alfredo, Lalo, Ivon, Bety).`,
      };
    }

    const displayName = prof.publicName || prof.name || 'Barbero';
    const profRef = db.collection('profesionales').doc(prof.id);
    const existingDoc = await profRef.get();
    if (!existingDoc.exists) {
      return {
        ok: false,
        mensaje: `El registro de **${displayName}** no fue encontrado en la base de datos.`,
      };
    }

    const currentSchedule = existingDoc.data()?.schedule || {};
    const updatedSchedule = { ...currentSchedule };

    const cleanDayKey = (d: string): string => {
      return d
        .toLowerCase()
        .trim()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '');
    };

    const normalizeTime = (t?: string, isEnd = false): string => {
      if (!t) return isEnd ? '20:00' : '10:00';
      const clean = t.trim().toLowerCase().replace(/\s+/g, '');
      const ampmMatch = clean.match(/^(\d{1,2})(?::(\d{2}))?(am|pm)$/);
      if (ampmMatch) {
        let h = parseInt(ampmMatch[1], 10);
        const m = ampmMatch[2] ? parseInt(ampmMatch[2], 10) : 0;
        const suffix = ampmMatch[3];
        if (suffix === 'pm' && h < 12) h += 12;
        if (suffix === 'am' && h === 12) h = 0;
        return `${String(Math.min(23, Math.max(0, h))).padStart(2, '0')}:${String(Math.min(59, Math.max(0, m))).padStart(2, '0')}`;
      }
      if (/^\d{1,2}$/.test(clean)) {
        let n = parseInt(clean, 10);
        if (n >= 1 && n <= 7) n += 12;
        if (n === 8) n = 20;
        return `${String(n).padStart(2, '0')}:00`;
      }
      if (/^\d{1,2}:\d{2}$/.test(clean)) {
        const [h, m] = clean.split(':').map((x) => parseInt(x, 10));
        let realH = h;
        if (realH >= 1 && realH <= 7) realH += 12;
        if (realH === 8) realH = 20;
        return `${String(realH).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
      }
      return clean;
    };

    const daysLabels: Record<string, string> = {
      lunes: 'Lunes',
      martes: 'Martes',
      miercoles: 'Miércoles',
      jueves: 'Jueves',
      viernes: 'Viernes',
      sabado: 'Sábado',
      domingo: 'Domingo',
    };

    const cambiosRealizados: string[] = [];

    for (const ajuste of ajustesPorDia) {
      const dKey = cleanDayKey(ajuste.dia);
      if (!daysLabels[dKey]) continue;

      if (!ajuste.labora) {
        updatedSchedule[dKey] = {
          ...(updatedSchedule[dKey] || {}),
          enabled: false,
        };
        cambiosRealizados.push(`• **${daysLabels[dKey]}**: Descanso (Día libre)`);
      } else {
        const startNorm = normalizeTime(ajuste.horaInicio, false);
        const endNorm = normalizeTime(ajuste.horaFin, true);
        updatedSchedule[dKey] = {
          ...(updatedSchedule[dKey] || {}),
          enabled: true,
          start: startNorm,
          end: endNorm,
        };
        cambiosRealizados.push(`• **${daysLabels[dKey]}**: ${startNorm} a ${endNorm}`);
      }
    }

    await profRef.update({
      schedule: updatedSchedule,
      actualizado_en: FieldValue.serverTimestamp(),
      actualizado_por: caller.creatorDisplay,
    });

    // Limpiar bloqueos de tipo 'available' huérfanos en bloqueos_horario que pudieran interferir con los días modificados
    try {
      const { todayIso } = getMexicoDateInfo();
      const blocksSnap = await db
        .collection('bloqueos_horario')
        .where('barbero_id', '==', prof.id)
        .where('fecha', '>=', todayIso)
        .get();

      for (const bDoc of blocksSnap.docs) {
        const bData = bDoc.data();
        if (bData.type === 'available' && bData.fecha) {
          const dateObj = parseISO(bData.fecha);
          const dayName = format(dateObj, 'eeee', { locale: es }).toLowerCase();
          const cleanDay = cleanDayKey(dayName);
          const wasModified = ajustesPorDia.some((a) => cleanDayKey(a.dia) === cleanDay);
          if (wasModified) {
            await bDoc.ref.delete();
          }
        }
      }
    } catch (errClean) {
      console.warn('Aviso limpiando bloqueos available residuales al actualizar horario fijo:', errClean);
    }

    const cleanMotivo = (motivo || 'Ajuste de horarios fijos solicitado por gerencia').trim().slice(0, 150);

    await db.collection('audit_logs').add({
      action: `Editar Horarios Fijos (${caller.assistantName})`,
      details: `Se actualizaron los horarios fijos de ${displayName} en Editar Profesional: ${cambiosRealizados.join(' | ')}. Motivo: ${cleanMotivo}`,
      userId: caller.auditUserId,
      userName: `${caller.creatorDisplay} (${caller.auditUserRole})`,
      userRole: caller.auditUserRole,
      severity: 'info',
      localId: prof.local_id || prof.localId || '',
      timestamp: FieldValue.serverTimestamp(),
    });

    const diasOrden = ['lunes', 'martes', 'miercoles', 'jueves', 'viernes', 'sabado', 'domingo'];
    const resumenSemanal = diasOrden
      .map((dKey) => {
        const dData = updatedSchedule[dKey];
        const label = daysLabels[dKey];
        if (dData && dData.enabled) {
          return `  - **${label}**: ${dData.start} a ${dData.end}`;
        }
        return `  - **${label}**: Descanso`;
      })
      .join('\n');

    return {
      ok: true,
      barbero: displayName,
      horarioActualizado: updatedSchedule,
      mensaje:
        `¡Listo ${saludoOperador}! He modificado los horarios fijos de **${displayName}** directamente en **Editar Profesional**:\n\n` +
        cambiosRealizados.join('\n') +
        `\n\n**Jornada semanal completa resultante de ${displayName}:**\n` +
        resumenSemanal +
        `\n\nEste ajuste permanente ya quedó guardado en el sistema y se refleja automáticamente en la agenda interna, en la página web y en la app móvil.`,
    };
  }
);

// ============================================================================
// 3. PROPONER CANCELACIÓN DE CITA O ELIMINACIÓN DE VENTA (CON TARJETA DE CONFIRMACIÓN)
// ============================================================================
export const proponerCancelacionOEliminacionSucursalTool = ai.defineTool(
  {
    name: 'proponer_cancelacion_o_eliminacion_sucursal',
    description:
      'Prepara una Tarjeta de Confirmación Operativa para cancelar una cita/reserva o eliminar una venta facturada cuando recepción o un barbero se lo solicita a Beatriz. Exige siempre un motivo claro para el registro de auditoría.',
    inputSchema: z.object({
      tipoOperacion: z
        .enum(['cancelar_cita', 'eliminar_venta'])
        .describe('Si se desea cancelar una cita de la agenda o eliminar una venta facturada.'),
      idExacto: z
        .string()
        .optional()
        .describe('ID exacto de la reserva o venta (si ya se consultó previamente).'),
      nombreCliente: z
        .string()
        .describe('Nombre del cliente asociado a la cita o venta.'),
      fecha: z
        .string()
        .optional()
        .describe('Fecha de la cita o venta en formato YYYY-MM-DD (por defecto hoy).'),
      motivoObligatorio: z
        .string()
        .describe('Motivo detallado por el cual Beatriz autoriza cancelar la cita o eliminar la venta.'),
    }),
  },
  async ({ tipoOperacion, idExacto, nombreCliente, fecha, motivoObligatorio }) => {
    const db = getDb();
    const { todayIso } = getMexicoDateInfo();
    const targetDate = (fecha && /^\d{4}-\d{2}-\d{2}$/.test(fecha.trim())) ? fecha.trim() : todayIso;
    const clientNorm = nombreCliente.toLowerCase().trim();

    if (!motivoObligatorio || motivoObligatorio.trim().length < 4) {
      return {
        ok: false,
        mensaje: 'Es obligatorio indicar el motivo claro de la cancelación o eliminación para el registro de auditoría.',
      };
    }

    if (tipoOperacion === 'cancelar_cita') {
      let targetDoc: FirebaseFirestore.DocumentSnapshot | null = null;
      if (idExacto) {
        const snap = await db.collection('reservas').doc(idExacto).get();
        if (snap.exists) targetDoc = snap;
      }

      if (!targetDoc) {
        const resSnap = await db.collection('reservas').where('fecha', '==', targetDate).get();
        const matches = resSnap.docs.filter((d) => {
          const r = d.data();
          if (r.estado === 'Cancelado') return false;
          const cName = String(r.customer?.nombre || r.cliente_nombre || '').toLowerCase();
          return cName.includes(clientNorm);
        });

        if (matches.length === 0) {
          return {
            ok: false,
            mensaje: `No encontré ninguna cita activa para "${nombreCliente}" en la fecha ${targetDate}.`,
          };
        }
        if (matches.length > 1) {
          return {
            ok: false,
            coincidencias: matches.map((m) => ({
              reservaId: m.id,
              cliente: m.data().customer?.nombre || m.data().cliente_nombre,
              horario: `${m.data().hora_inicio} - ${m.data().hora_fin}`,
              servicio: m.data().servicio,
            })),
            mensaje: `Encontré ${matches.length} citas para "${nombreCliente}" el ${targetDate}. Indica cuál horario deseas cancelar.`,
          };
        }
        targetDoc = matches[0];
      }

      const rData = targetDoc.data() || {};
      const cName = rData.customer?.nombre || rData.cliente_nombre || nombreCliente;
      const horario = `${rData.hora_inicio || ''} - ${rData.hora_fin || ''}`;
      const servicio = rData.servicio || 'Servicio';

      const propRef = await db.collection('gerencia_propuestas').add({
        tipoAccion: 'cancelar_cita',
        tituloPropuesta: `Cancelar cita de ${cName} (${rData.fecha || targetDate} ${horario})`,
        justificacionOperativa: `Motivo registrado: ${motivoObligatorio.trim()}`,
        resumenAntes: `Estado actual: ${rData.estado || 'Reservado'} · ${servicio}`,
        resumenDespues: `Estado nuevo: Cancelado (con registro en Auditoría)`,
        parametrosEjecucion: {
          reservaId: targetDoc.id,
          clienteId: rData.cliente_id || '',
          clienteNombre: cName,
          fecha: rData.fecha || targetDate,
          horaInicio: rData.hora_inicio || '',
          motivo: motivoObligatorio.trim(),
          localId: rData.local_id || 'unknown',
        },
        estado: 'pendiente_aprobacion',
        creado_en: FieldValue.serverTimestamp(),
      });

      return {
        ok: true,
        propuestaId: propRef.id,
        tipoAccion: 'cancelar_cita',
        tituloPropuesta: `Cancelar cita de ${cName} (${rData.fecha || targetDate} ${horario})`,
        justificacionOperativa: `Motivo registrado: ${motivoObligatorio.trim()}`,
        resumenAntes: `Estado actual: ${rData.estado || 'Reservado'} · ${servicio}`,
        resumenDespues: `Estado nuevo: Cancelado`,
        estado: 'pendiente_aprobacion',
        mensaje: 'Se generó la tarjeta de confirmación en pantalla para autorizar la cancelación con 1 clic.',
      };
    }

    // tipoOperacion === 'eliminar_venta'
    let saleDoc: FirebaseFirestore.DocumentSnapshot | null = null;
    if (idExacto) {
      const snap = await db.collection('ventas').doc(idExacto).get();
      if (snap.exists) saleDoc = snap;
    }

    if (!saleDoc) {
      const startDay = new Date(`${targetDate}T00:00:00.000-06:00`);
      const endDay = new Date(`${targetDate}T23:59:59.999-06:00`);
      const salesSnap = await db
        .collection('ventas')
        .where('fecha_hora_venta', '>=', Timestamp.fromDate(startDay))
        .where('fecha_hora_venta', '<=', Timestamp.fromDate(endDay))
        .get();

      const matches = salesSnap.docs.filter((d) => {
        const v = d.data();
        const cName = String(v.cliente_nombre || v.client?.nombre || '').toLowerCase();
        return cName.includes(clientNorm);
      });

      if (matches.length === 0) {
        return {
          ok: false,
          mensaje: `No encontré ninguna venta facturada activa para "${nombreCliente}" en la fecha ${targetDate}.`,
        };
      }
      if (matches.length > 1) {
        return {
          ok: false,
          coincidencias: matches.map((m) => ({
            ventaId: m.id,
            cliente: m.data().cliente_nombre || m.data().client?.nombre,
            total: m.data().total,
            metodoPago: m.data().metodo_pago,
            hora: formatTimeMx(m.data().fecha_hora_venta),
          })),
          mensaje: `Encontré ${matches.length} ventas para "${nombreCliente}" el ${targetDate}. Indica el ID o monto exacto de la venta que deseas eliminar.`,
        };
      }
      saleDoc = matches[0];
    }

    const vData = saleDoc.data() || {};
    const cName = vData.cliente_nombre || vData.client?.nombre || nombreCliente;
    const monto = round2(Number(vData.total ?? vData.monto_pagado_real ?? 0));
    const metodo = vData.metodo_pago || 'efectivo';

    const propRef = await db.collection('gerencia_propuestas').add({
      tipoAccion: 'eliminar_venta',
      tituloPropuesta: `Eliminar Venta Facturada de ${cName} ($${monto.toFixed(2)})`,
      justificacionOperativa: `Motivo obligatorio registrado: ${motivoObligatorio.trim()}`,
      resumenAntes: `Venta activa #${saleDoc.id.slice(0, 8)} · $${monto.toFixed(2)} (${metodo})`,
      resumenDespues: `Eliminada de caja, stock revertido y motivo auditado`,
      parametrosEjecucion: {
        ventaId: saleDoc.id,
        clienteNombre: cName,
        total: monto,
        metodoPago: metodo,
        motivo: motivoObligatorio.trim(),
        localId: vData.local_id || 'unknown',
      },
      estado: 'pendiente_aprobacion',
      creado_en: FieldValue.serverTimestamp(),
    });

    return {
      ok: true,
      propuestaId: propRef.id,
      tipoAccion: 'eliminar_venta',
      tituloPropuesta: `Eliminar Venta Facturada de ${cName} ($${monto.toFixed(2)})`,
      justificacionOperativa: `Motivo obligatorio registrado: ${motivoObligatorio.trim()}`,
      resumenAntes: `Venta activa #${saleDoc.id.slice(0, 8)} · $${monto.toFixed(2)} (${metodo})`,
      resumenDespues: `Eliminada de caja y registrada con motivo en Auditoría`,
      estado: 'pendiente_aprobacion',
      mensaje:
        'Se generó la tarjeta de confirmación en pantalla para autorizar la eliminación de la venta dejando el motivo registrado.',
    };
  }
);

// ============================================================================
// 4. INVENTARIO DE PRODUCTOS, INSUMOS Y RECORDATORIOS DE GERENCIA
// ============================================================================

function normalizeSearchText(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();
}

function findMatchingCatalogProduct(
  searchTerm: string,
  products: Array<{ id: string; nombre: string; stock?: number; [key: string]: any }>
) {
  const normSearch = normalizeSearchText(searchTerm);
  if (!normSearch) return null;

  // 1. Coincidencia exacta directa
  const exact = products.find((p) => normalizeSearchText(p.nombre) === normSearch);
  if (exact) return exact;

  // 2. Singularización básica en español (ej. "ceras" -> "cera", "pomadas" -> "pomada", "botes" -> "bote", "shampoos" -> "shampoo")
  const singularSearch = normSearch.replace(/s$/, '');

  // 3. Coincidencia de subcadena o palabras clave
  const matches = products.filter((p) => {
    const normName = normalizeSearchText(p.nombre);
    return (
      normName.includes(normSearch) ||
      (singularSearch.length >= 3 && normName.includes(singularSearch)) ||
      normSearch.split(/\s+/).some((w) => w.length >= 3 && normName.includes(w))
    );
  });

  if (matches.length === 1) return matches[0];

  if (matches.length > 1) {
    // Priorizar el producto cuyo nombre empiece con la búsqueda o contenga la raíz singular completa
    const best =
      matches.find((p) => {
        const normName = normalizeSearchText(p.nombre);
        return normName.startsWith(normSearch) || (singularSearch.length >= 3 && normName.startsWith(singularSearch));
      }) ||
      matches.find((p) => {
        const normName = normalizeSearchText(p.nombre);
        return normName.includes(normSearch) || (singularSearch.length >= 3 && normName.includes(singularSearch));
      });
    return best || matches[0];
  }

  return null;
}

export async function ejecutarIngresoStockInventario({
  nombreProducto,
  cantidad,
  motivo,
  productoIdExacto,
  caller,
  db,
}: {
  nombreProducto: string;
  cantidad: number;
  motivo?: string;
  productoIdExacto?: string;
  caller: ReturnType<typeof getCallerInfo>;
  db: FirebaseFirestore.Firestore;
}) {
  const prodSnap = await db.collection('productos').get();
  const productos: any[] = [];
  prodSnap.forEach((doc) => {
    const data = doc.data();
    if (data.active !== false) {
      productos.push({ id: doc.id, ...data });
    }
  });

  let targetProduct = productoIdExacto
    ? productos.find((p) => p.id === productoIdExacto)
    : null;

  if (!targetProduct) {
    targetProduct = findMatchingCatalogProduct(nombreProducto, productos);
  }

  if (!targetProduct) {
    return {
      ok: false,
      error: `No encontré ningún producto en el catálogo que coincida con "${nombreProducto}".`,
      productosDisponibles: productos.map((p) => ({
        id: p.id,
        nombre: p.nombre,
        stockActual: Number(p.stock ?? 0),
      })),
    };
  }

  const unitsToAdd = Math.max(1, Math.round(Number(cantidad) || 1));
  const auditMotivo = motivo?.trim() || 'Ingreso de mercancía por Gerencia';
  const invBranchLoc = await resolveActiveBranchLocation(db);

  const { currentStock, newStock } = await db.runTransaction(async (tx) => {
    const prodRef = db.collection('productos').doc(targetProduct.id);
    const freshSnap = await tx.get(prodRef);
    const cur = freshSnap.exists ? Number(freshSnap.data()?.stock ?? 0) : Number(targetProduct.stock ?? 0);
    const updated = cur + unitsToAdd;

    tx.update(prodRef, {
      stock: updated,
      updated_at: FieldValue.serverTimestamp(),
    });

    const movRef = db.collection('movimientos_inventario').doc();
    tx.set(movRef, {
      date: Timestamp.now(),
      local_id: invBranchLoc.id,
      product_id: targetProduct.id,
      presentation_id: targetProduct.presentation_id || 'default',
      from: cur,
      to: updated,
      cause: auditMotivo,
      staff_id: caller.auditUserId,
      staff_name: caller.operatorName,
      local_name: invBranchLoc.name,
      concepto: `Ingreso de mercancía por ${caller.assistantName}`,
      comment: `${unitsToAdd} unidad(es) ingresada(s) al inventario a solicitud de ${caller.operatorName}`,
      product_name: targetProduct.nombre,
    });

    return { currentStock: cur, newStock: updated };
  });

  // Si había recordatorios pendientes sobre ingresar este producto, completarlos automáticamente
  try {
    const recSnap = await db
      .collection('gerencia_recordatorios')
      .where('completado', '==', false)
      .limit(30)
      .get();

    const normTarget = normalizeSearchText(targetProduct.nombre);
    for (const recDoc of recSnap.docs) {
      const recData = recDoc.data();
      const normTitle = normalizeSearchText(recData.titulo || '');
      if (
        (normTarget.includes('cera') && normTitle.includes('cera')) ||
        normTitle.includes(normTarget)
      ) {
        await recDoc.ref.set(
          {
            completado: true,
            completado_en: FieldValue.serverTimestamp(),
            completado_por: caller.creatorDisplay,
          },
          { merge: true }
        );
      }
    }
  } catch (errRec: any) {
    console.warn('Aviso completando recordatorio de inventario:', errRec?.message);
  }

  return {
    ok: true,
    mensaje: `Se ingresaron exitosamente ${unitsToAdd} unidades de "${targetProduct.nombre}" al inventario oficial. El stock anterior era de ${currentStock} unidades y ahora el nuevo stock total es de ${newStock} unidades.`,
    producto: {
      id: targetProduct.id,
      nombre: targetProduct.nombre,
      stockAnterior: currentStock,
      unidadesIngresadas: unitsToAdd,
      nuevoStockTotal: newStock,
    },
  };
}

export const ingresarStockInventarioTool = ai.defineTool(
  {
    name: 'ingresar_stock_inventario',
    description:
      'Ingresa, suma o ajusta unidades de productos o insumos directamente al inventario oficial en el sistema (ej. "ingresar 14 ceras", "llegaron 10 pomadas", "agrega 5 ceras al stock"). Actualiza el stock real en Firestore y registra el movimiento de inventario para auditoría.',
    inputSchema: z.object({
      nombreProducto: z
        .string()
        .describe('Nombre o término de búsqueda del producto (ej. "cera", "cera para peinar", "shampoo", "after shave").'),
      cantidad: z
        .number()
        .int()
        .positive()
        .describe('Cantidad positiva de unidades a ingresar o sumar al inventario (ej. 14).'),
      motivo: z
        .string()
        .optional()
        .describe('Motivo u observación del ingreso (ej. "Ingreso de mercancía por Bety", "Resurtido de proveedor").'),
      productoIdExacto: z
        .string()
        .optional()
        .describe('ID exacto del documento de producto en Firestore si ya se conoce.'),
    }),
  },
  async ({ nombreProducto, cantidad, motivo, productoIdExacto }) => {
    const caller = getCallerInfo();
    const db = getDb();
    return await ejecutarIngresoStockInventario({
      nombreProducto,
      cantidad,
      motivo,
      productoIdExacto,
      caller,
      db,
    });
  }
);

export const consultarYGestionarInventarioInsumosTool = ai.defineTool(
  {
    name: 'consultar_y_gestionar_inventario_insumos',
    description:
      'Revisa el stock actual de productos para detectar faltantes, ingresa productos al stock del sistema cuando llegan unidades (ej. 14 ceras), muestra los recordatorios pendientes y permite crear o completar recordatorios.',
    inputSchema: z.object({
      accion: z
        .enum(['consultar', 'ingresar_stock', 'crear_recordatorio', 'completar_recordatorio'])
        .describe('Acción a realizar sobre el inventario y recordatorios de sucursal.'),
      nombreProducto: z
        .string()
        .optional()
        .describe('Nombre del producto o insumo al ingresar stock (ej. "cera", "cera para peinar").'),
      cantidadStock: z
        .number()
        .int()
        .positive()
        .optional()
        .describe('Cantidad de unidades a ingresar al stock (ej. 14).'),
      motivoIngreso: z
        .string()
        .optional()
        .describe('Motivo u observación del ingreso al inventario.'),
      categoriaRecordatorio: z
        .enum(['inventario', 'insumos', 'equipo', 'operacion_general'])
        .optional()
        .describe('Categoría cuando se crea un nuevo recordatorio.'),
      tituloRecordatorio: z
        .string()
        .optional()
        .describe('Título del recordatorio o insumo por comprar (ej. "Comprar cajas de navajas y papel cuello").'),
      detalleRecordatorio: z
        .string()
        .optional()
        .describe('Detalle o fecha sugerida para el recordatorio.'),
      recordatorioIdACompletar: z
        .string()
        .optional()
        .describe('ID del recordatorio si se desea marcar como completado.'),
    }),
  },
  async ({
    accion,
    nombreProducto,
    cantidadStock,
    motivoIngreso,
    categoriaRecordatorio,
    tituloRecordatorio,
    detalleRecordatorio,
    recordatorioIdACompletar,
  }) => {
    const caller = getCallerInfo();
    const db = getDb();

    if (accion === 'ingresar_stock' && nombreProducto) {
      return await ejecutarIngresoStockInventario({
        nombreProducto,
        cantidad: cantidadStock || 1,
        motivo: motivoIngreso,
        caller,
        db,
      });
    }

    if (accion === 'crear_recordatorio' && tituloRecordatorio) {
      const ref = await db.collection('gerencia_recordatorios').add({
        categoria: categoriaRecordatorio || 'insumos',
        prioridad: 'normal',
        titulo: tituloRecordatorio.trim(),
        detalle: (detalleRecordatorio || 'Recordatorio operativo de sucursal').trim(),
        origen: caller.creatorDisplay,
        completado: false,
        creado_en: FieldValue.serverTimestamp(),
      });

      return {
        ok: true,
        recordatorioId: ref.id,
        mensaje: `Recordatorio guardado: "${tituloRecordatorio}". Te lo mantendré visible en tu lista de pendientes de sucursal.`,
      };
    }

    if (accion === 'completar_recordatorio' && recordatorioIdACompletar) {
      await db.collection('gerencia_recordatorios').doc(recordatorioIdACompletar).set(
        {
          completado: true,
          completado_en: FieldValue.serverTimestamp(),
        },
        { merge: true }
      );

      return {
        ok: true,
        mensaje: 'Recordatorio marcado como completado.',
      };
    }

    const [prodSnap, recSnap] = await Promise.all([
      db.collection('productos').get(),
      db.collection('gerencia_recordatorios').limit(30).get(),
    ]);

    const productosAgotados: any[] = [];
    const productosStockBajo: any[] = [];
    const catalogoActivo: any[] = [];

    prodSnap.forEach((doc) => {
      const p = doc.data();
      if (p.active === false) return;
      const stock = Number(p.stock ?? 0);
      const min = Number(p.stock_alarm_threshold ?? 3);
      const item = {
        id: doc.id,
        nombre: p.nombre || 'Producto',
        stockActual: stock,
        minimoAlerta: min,
        precioPublico: round2(Number(p.public_price || 0)),
      };
      catalogoActivo.push(item);
      if (stock <= 0) productosAgotados.push(item);
      else if (stock <= min) productosStockBajo.push(item);
    });

    const recordatoriosPendientes = recSnap.docs
      .map((d) => ({ id: d.id, ...(d.data() as any) }))
      .filter((r) => !r.completado)
      .map((r) => ({
        id: r.id,
        categoria: r.categoria || 'operacion_general',
        prioridad: r.prioridad || 'normal',
        titulo: r.titulo || '',
        detalle: r.detalle || '',
        origen: r.origen || 'Sucursal',
      }));

    return {
      resumenInventario: {
        totalProductosActivos: catalogoActivo.length,
        productosAgotadosCount: productosAgotados.length,
        productosStockBajoCount: productosStockBajo.length,
      },
      productosAgotados,
      productosStockBajo,
      catalogoCompletoParaConteo: catalogoActivo,
      recordatoriosPendientesSucursal: recordatoriosPendientes,
    };
  }
);

// ============================================================================
// 7. CONSULTAR ARQUEO Y DINERO EN CAJA EN VIVO (SOLO LECTURA SEGURA)
// ============================================================================
export const consultarArqueoCajaSucursalTool = ai.defineTool(
  {
    name: 'consultar_arqueo_caja_sucursal',
    description:
      'Consulta el estado del dinero en caja en vivo de la sucursal (cálculo de arqueo exacto entre fondo inicial, cobros en efectivo e ingresos/egresos menores de caja chica). Esta herramienta es ESTRICTAMENTE DE LECTURA y CÁLCULO INFORMATIVO: NO altera, NO modifica y NO agrega transacciones de dinero. Úsala cuando pregunten cuánto efectivo debe haber en el cajón en este momento, cuánto se ha cobrado en tarjeta/transferencia en el turno, o para verificar el arqueo de caja.',
    inputSchema: z.object({
      localId: z
        .string()
        .optional()
        .describe('ID opcional del local. Por defecto consulta la sucursal activa principal.'),
    }),
  },
  async ({ localId }) => {
    const db = getDb();
    const resolvedBranch = await resolveActiveBranchLocation(db, localId);
    const targetLocalId = localId || resolvedBranch.id;

    // 1. Obtener último corte de caja
    const cutsSnap = await db
      .collection('cortes_caja')
      .where('local_id', '==', targetLocalId)
      .orderBy('fecha_corte', 'desc')
      .limit(1)
      .get();

    let liveStartDate: Date;
    let baseCash = 0;
    let fechaUltimoCorteStr = 'Inicio del día (sin corte previo registrado hoy)';

    if (!cutsSnap.empty) {
      const lastCut = cutsSnap.docs[0].data();
      liveStartDate = lastCut.fecha_corte?.toDate ? lastCut.fecha_corte.toDate() : new Date();
      fechaUltimoCorteStr = liveStartDate.toLocaleString('es-MX', { timeZone: 'America/Mexico_City' });
      if (lastCut.total_sistema !== undefined) {
        baseCash = Number(lastCut.total_sistema);
      } else if (lastCut.total_calculado !== undefined && Number(lastCut.monto_entregado) < 0) {
        baseCash = Number(lastCut.total_calculado);
      } else {
        baseCash = Number(lastCut.fondo_base || 0);
      }
    } else {
      const { todayIso } = getMexicoDateInfo();
      liveStartDate = new Date(`${todayIso}T00:00:00.000-06:00`);
    }

    // 2. Traer transacciones desde el inicio del día del corte
    const dayStart = new Date(liveStartDate);
    dayStart.setHours(0, 0, 0, 0);

    const [salesSnap, ingresosSnap, egresosSnap] = await Promise.all([
      db
        .collection('ventas')
        .where('local_id', '==', targetLocalId)
        .where('fecha_hora_venta', '>=', Timestamp.fromDate(dayStart))
        .get(),
      db
        .collection('ingresos_manuales')
        .where('local_id', '==', targetLocalId)
        .where('fecha', '>=', Timestamp.fromDate(dayStart))
        .get(),
      db
        .collection('egresos')
        .where('local_id', '==', targetLocalId)
        .where('fecha', '>=', Timestamp.fromDate(dayStart))
        .get(),
    ]);

    const isAfterCut = (dateVal: any) => {
      if (!dateVal) return false;
      const d = dateVal.toDate ? dateVal.toDate() : new Date(dateVal);
      return d > liveStartDate;
    };

    let salesCash = 0;
    let salesCashEstacionesBarberos = 0;
    let salesTarjeta = 0;
    let salesTransferencia = 0;
    let salesAlfaCoins = 0;
    let propinasTotal = 0;
    let totalVentasCount = 0;

    salesSnap.forEach((doc) => {
      const s = doc.data();
      if (s.estado_venta === 'cancelada' || s.pago_estado === 'Pendiente' || s.pago_estado === 'pendiente') return;
      if (!isAfterCut(s.fecha_hora_venta)) return;

      totalVentasCount++;
      const metodo = (s.metodo_pago || '').toLowerCase();
      const totalVenta = Number(s.total || 0);
      const isBarberStationCash = s.modalidad_sucursal === 'sin_recepcionista' || Number(s.efectivo_retenido_barbero || 0) > 0;

      const priorDeposit =
        s.deposit_paid_at && !isAfterCut(s.deposit_paid_at)
          ? Number(s.anticipoPagado || s.monto_anticipo || 0)
          : 0;

      if (metodo === 'efectivo') {
        const amount =
          s.monto_pagado_real !== undefined && s.monto_pagado_real < totalVenta
            ? Number(s.monto_pagado_real)
            : Math.max(0, totalVenta - priorDeposit);
        if (isBarberStationCash) {
          salesCashEstacionesBarberos += Number(s.efectivo_retenido_barbero || amount);
        } else {
          salesCash += amount;
        }
      } else if (metodo === 'combinado') {
        const combCash = Number(s.detalle_pago_combinado?.efectivo || 0);
        if (isBarberStationCash) {
          salesCashEstacionesBarberos += Math.max(0, combCash - priorDeposit);
        } else {
          salesCash += Math.max(0, combCash - priorDeposit);
        }
        salesTarjeta += Number(s.detalle_pago_combinado?.tarjeta || s.detalle_pago_combinado?.terminal || 0);
        salesTransferencia += Number(s.detalle_pago_combinado?.transferencia || 0);
      } else if (
        metodo.includes('tarjeta') ||
        metodo.includes('terminal') ||
        metodo.includes('mercadopago') ||
        metodo.includes('point')
      ) {
        salesTarjeta += totalVenta;
      } else if (metodo.includes('transferencia')) {
        salesTransferencia += totalVenta;
      } else if (metodo.includes('alfa') || metodo.includes('coin')) {
        salesAlfaCoins += totalVenta;
      }

      if (s.propina) {
        propinasTotal += Number(s.propina || 0);
      }
    });

    let ingresosCash = 0;
    ingresosSnap.forEach((doc) => {
      const i = doc.data();
      if (isAfterCut(i.fecha)) {
        ingresosCash += Number(i.monto || 0);
      }
    });

    let egresosCash = 0;
    const egresosDetalle: Array<{ concepto: string; monto: number }> = [];
    const financeConcepts = ['pago de renta', 'insumos', 'publicidad', 'internet', 'costos fijos', 'nómina', 'nomina'];

    egresosSnap.forEach((doc) => {
      const e = doc.data();
      if (!isAfterCut(e.fecha)) return;
      if (e.source === 'finanzas') return;
      const conceptoLower = (e.concepto || '').toLowerCase();
      if (financeConcepts.some((fc) => conceptoLower.includes(fc))) return;

      const m = Number(e.monto || 0);
      egresosCash += m;
      egresosDetalle.push({
        concepto: e.concepto || 'Egreso de caja chica',
        monto: m,
      });
    });

    const efectivoTeoricoEnCaja = round2(baseCash + salesCash + ingresosCash - egresosCash);

    return {
      ok: true,
      informativoSoloLectura: true,
      seguridadDatosDinero: 'Esta herramienta no modifica ni crea movimientos financieros.',
      fechaUltimoCorte: fechaUltimoCorteStr,
      arqueoEnVivo: {
        fondoBaseInicial: round2(baseCash),
        ventasEfectivoCobrado: round2(salesCash),
        ...(salesCashEstacionesBarberos > 0
          ? { efectivoEnEstacionesIndividualesBarberos: round2(salesCashEstacionesBarberos) }
          : {}),
        ingresosManualesCaja: round2(ingresosCash),
        egresosCajaChica: round2(egresosCash),
        efectivoTeoricoEnCajon: efectivoTeoricoEnCaja,
      },
      otrosMetodosCobro: {
        ventasTarjetaTerminal: round2(salesTarjeta),
        ventasTransferencia: round2(salesTransferencia),
        ventasAlfaCoins: round2(salesAlfaCoins),
      },
      propinasRegistradas: round2(propinasTotal),
      totalVentasRealizadas: totalVentasCount,
      egresosDetallados: egresosDetalle,
      mensaje: `Arqueo en vivo de caja: El efectivo que debe haber físicamente en el cajón es de **$${efectivoTeoricoEnCaja.toFixed(
        2
      )} MXN** (Fondo inicial: $${baseCash.toFixed(2)} + Efectivo cobrado: $${salesCash.toFixed(
        2
      )} + Ingresos manuales: $${ingresosCash.toFixed(2)} - Gastos menores: $${egresosCash.toFixed(
        2
      )}). Además se cobraron $${salesTarjeta.toFixed(2)} en tarjeta/terminal y $${salesTransferencia.toFixed(
        2
      )} en transferencias.`,
    };
  }
);

// ============================================================================
// 8. REGISTRAR SALIDA DE INSUMOS POR USO INTERNO EN CABINA O MERMA
// ============================================================================
export const registrarSalidaInsumoCabinaTool = ai.defineTool(
  {
    name: 'registrar_salida_insumo_cabina',
    description:
      'Registra la salida física de productos o insumos del inventario para uso diario en cabina de los barberos (ej. ceras, geles, talcos, navajas entregadas a una estación) o por merma/producto dañado. Descuenta el stock y registra el movimiento oficial en la bitácora de inventario.',
    inputSchema: z.object({
      nombreProducto: z
        .string()
        .describe('Nombre del producto o insumo (ej. "Cera para peinar", "Talco", "Aftershave").'),
      cantidad: z.number().int().positive().describe('Cantidad de unidades a descontar (ej. 1, 2).'),
      tipoSalida: z
        .enum(['uso_interno_cabina', 'merma_o_danado'])
        .describe('Tipo de salida: "uso_interno_cabina" o "merma_o_danado".'),
      destinatarioOArea: z
        .string()
        .optional()
        .describe('Barbero o área a la que se destina el insumo (ej. "Alfredo", "Lalo", "Cabina 1", "Recepción").'),
      motivo: z
        .string()
        .optional()
        .describe('Detalle opcional (ej. "Para uso en estación de Alfredo", "Bote quebrado al desempacar").'),
    }),
  },
  async ({ nombreProducto, cantidad, tipoSalida, destinatarioOArea, motivo }) => {
    const caller = getCallerInfo();
    const saludoOperador = caller.operatorName.includes('Alejandro') ? 'Alejandro' : 'Bety';
    const db = getDb();

    const prodSnap = await db.collection('productos').get();
    const productos: any[] = [];
    prodSnap.forEach((doc) => {
      const data = doc.data();
      if (data.active !== false) {
        productos.push({ id: doc.id, ...data });
      }
    });

    const targetProduct = findMatchingCatalogProduct(nombreProducto, productos);

    if (!targetProduct) {
      return {
        ok: false,
        mensaje: `No encontré en el catálogo ningún producto que coincida con "${nombreProducto}".`,
        productosDisponibles: productos.map((p) => p.nombre),
      };
    }

    const currentStock = Number(targetProduct.stock ?? 0);
    const unitsToSub = Math.max(1, Math.round(Number(cantidad) || 1));

    if (currentStock < unitsToSub) {
      return {
        ok: false,
        stockInsuficiente: true,
        mensaje: `No hay suficiente stock para descontar ${unitsToSub} unidad(es) de "${targetProduct.nombre}". Actualmente solo hay ${currentStock} unidad(es) en existencia.`,
      };
    }

    const newStock = currentStock - unitsToSub;

    // Actualizar stock oficial en el producto
    await db.collection('productos').doc(targetProduct.id).update({
      stock: newStock,
      updated_at: FieldValue.serverTimestamp(),
    });

    const conceptoTexto =
      tipoSalida === 'uso_interno_cabina' ? 'Uso interno en cabina' : 'Merma de producto';
    const causaTexto =
      motivo?.trim() ||
      (tipoSalida === 'uso_interno_cabina'
        ? `Uso interno para ${destinatarioOArea || 'cabina de barbería'}`
        : 'Producto dañado o merma');

    const outBranchLoc = await resolveActiveBranchLocation(db);

    // Registrar en movimientos_inventario para trazabilidad oficial
    const movRef = await db.collection('movimientos_inventario').add({
      date: Timestamp.now(),
      local_id: outBranchLoc.id,
      product_id: targetProduct.id,
      presentation_id: targetProduct.presentation_id || 'default',
      from: currentStock,
      to: newStock,
      cause: causaTexto,
      staff_id: caller.auditUserId,
      staff_name: caller.operatorName,
      local_name: outBranchLoc.name,
      concepto: conceptoTexto,
      comment: `${unitsToSub} unidad(es) descontada(s) por ${conceptoTexto.toLowerCase()}${
        destinatarioOArea ? ` para ${destinatarioOArea}` : ''
      } a solicitud de ${caller.operatorName}`,
      product_name: targetProduct.nombre,
    });

    // Auditoría
    await db.collection('audit_logs').add({
      action: `Salida Insumo (${caller.assistantName})`,
      details: `${unitsToSub} unidad(es) de "${targetProduct.nombre}" descontadas del stock (${currentStock} -> ${newStock}) por ${conceptoTexto}. Motivo: ${causaTexto}`,
      userId: caller.auditUserId,
      userName: `${caller.creatorDisplay} (${caller.auditUserRole})`,
      userRole: caller.auditUserRole,
      severity: 'info',
      entityId: movRef.id,
      localId: outBranchLoc.id,
      timestamp: FieldValue.serverTimestamp(),
    });

    return {
      ok: true,
      producto: targetProduct.nombre,
      unidadesDescontadas: unitsToSub,
      stockAnterior: currentStock,
      nuevoStock: newStock,
      tipoSalida: conceptoTexto,
      mensaje: `Listo ${saludoOperador}: se registraron **${unitsToSub} unidad(es)** de **${targetProduct.nombre}** como salida por **${conceptoTexto}**${
        destinatarioOArea ? ` para **${destinatarioOArea}**` : ''
      }. El stock disponible pasó de ${currentStock} a **${newStock} unidad(es)** y quedó registrado en el historial oficial de movimientos de stock.`,
    };
  }
);

// ============================================================================
// 9. CONSULTAR RENDIMIENTO, COMISIONES Y PROPINAS DE BARBEROS (SOLO LECTURA)
// ============================================================================
export const consultarRendimientoBarberoSucursalTool = ai.defineTool(
  {
    name: 'consultar_rendimiento_barbero_sucursal',
    description:
      'Consulta informativa del rendimiento, servicios realizados, comisiones ganadas y propinas de los barberos en un día, semana o período. Esta herramienta es ESTRICTAMENTE DE LECTURA y CÁLCULO INFORMATIVO: NO modifica comisiones, NO genera pagos y NO altera finanzas. Úsala cuando pregunten cuántos cortes lleva un barbero, cuánto lleva de comisión o cuánto le toca de propinas.',
    inputSchema: z.object({
      nombreBarbero: z
        .string()
        .optional()
        .describe('Nombre o apodo del barbero (ej. "Lalo", "Alfredo", "Lupita", "Ivon", "Beatriz", o "todos").'),
      periodo: z
        .enum(['hoy', 'semana_actual', 'mes_actual', 'fecha_especifica'])
        .optional()
        .describe('Período a consultar. Por defecto "hoy".'),
      fecha: z
        .string()
        .optional()
        .describe('Fecha en formato YYYY-MM-DD si el período es "fecha_especifica" o "hoy".'),
    }),
  },
  async ({ nombreBarbero, periodo = 'hoy', fecha }) => {
    const db = getDb();
    const { todayIso } = getMexicoDateInfo();
    const targetDateStr = (fecha && /^\d{4}-\d{2}-\d{2}$/.test(fecha.trim())) ? fecha.trim() : todayIso;

    let startDate: Date;
    let endDate: Date;
    const baseDate = parseISO(targetDateStr);

    if (periodo === 'semana_actual') {
      startDate = startOfWeek(baseDate, { weekStartsOn: 1 });
      endDate = endOfWeek(baseDate, { weekStartsOn: 1 });
    } else if (periodo === 'mes_actual') {
      startDate = new Date(baseDate.getFullYear(), baseDate.getMonth(), 1);
      endDate = new Date(baseDate.getFullYear(), baseDate.getMonth() + 1, 0, 23, 59, 59, 999);
    } else {
      // hoy o fecha_especifica
      startDate = startOfDay(baseDate);
      endDate = endOfDay(baseDate);
    }

    // 1. Cargar barberos activos
    const [profSnap, servSnap, prodSnap, salesSnap] = await Promise.all([
      db.collection('profesionales').get(),
      db.collection('servicios').get(),
      db.collection('productos').get(),
      db
        .collection('ventas')
        .where('fecha_hora_venta', '>=', Timestamp.fromDate(startDate))
        .where('fecha_hora_venta', '<=', Timestamp.fromDate(endDate))
        .get(),
    ]);

    const activeProfessionals: any[] = [];
    const profMap = new Map<string, any>();
    profSnap.forEach((doc) => {
      const p = doc.data();
      if (!p.deleted) {
        const item = { id: doc.id, ...p, displayName: p.publicName || p.name || 'Barbero' };
        profMap.set(doc.id, item);
        if (p.active !== false) activeProfessionals.push(item);
      }
    });

    const servMap = new Map<string, any>();
    servSnap.forEach((doc) => servMap.set(doc.id, { id: doc.id, ...doc.data() }));

    const prodMap = new Map<string, any>();
    prodSnap.forEach((doc) => prodMap.set(doc.id, { id: doc.id, ...doc.data() }));

    // Determinar profesional objetivo o todos
    const isAll = !nombreBarbero || nombreBarbero.toLowerCase() === 'todos';
    let targetProfId: string | null = null;
    let targetProfName = 'Todos los barberos';

    if (!isAll) {
      const found = findBarber(nombreBarbero, activeProfessionals);
      if (found) {
        targetProfId = found.id;
        targetProfName = found.displayName || found.name;
      }
    }

    // Agrupación por barbero
    const statsByBarber = new Map<
      string,
      {
        id: string;
        nombre: string;
        serviciosRealizados: number;
        productosVendidos: number;
        ventasServiciosTotal: number;
        ventasProductosTotal: number;
        comisionServicios: number;
        comisionProductos: number;
        propinasTotal: number;
        propinasEfectivo: number;
        propinasTarjeta: number;
      }
    >();

    const getOrInitStats = (profId: string) => {
      if (!statsByBarber.has(profId)) {
        const pInfo = profMap.get(profId);
        statsByBarber.set(profId, {
          id: profId,
          nombre: pInfo?.displayName || pInfo?.name || 'Barbero',
          serviciosRealizados: 0,
          productosVendidos: 0,
          ventasServiciosTotal: 0,
          ventasProductosTotal: 0,
          comisionServicios: 0,
          comisionProductos: 0,
          propinasTotal: 0,
          propinasEfectivo: 0,
          propinasTarjeta: 0,
        });
      }
      return statsByBarber.get(profId)!;
    };

    salesSnap.forEach((doc) => {
      const s = doc.data();
      if (s.estado_venta === 'cancelada') return;

      const items = Array.isArray(s.items) ? s.items : [];
      const primaryBarberId = s.barbero_id || items[0]?.barbero_id;

      items.forEach((item: any) => {
        const itemBarberId = item.barbero_id || primaryBarberId;
        if (!itemBarberId) return;
        if (targetProfId && itemBarberId !== targetProfId) return;

        const profObj = profMap.get(itemBarberId);
        if (!profObj) return;

        const stats = getOrInitStats(itemBarberId);
        const itemPrice = Number(item.subtotal || item.precio || 0);
        const itemDiscount = Number(item.descuento?.monto || 0);
        const realAmount = Math.max(0, itemPrice - itemDiscount);

        if (item.tipo === 'producto') {
          stats.productosVendidos += Number(item.cantidad || 1);
          stats.ventasProductosTotal += realAmount;
          const productCfg = prodMap.get(item.id);
          const commCfg =
            profObj.comisionesPorProducto?.[item.id] ||
            productCfg?.commission ||
            profObj.defaultCommission || { type: '%', value: 10 };
          const commVal =
            commCfg.type === '%' ? realAmount * (Number(commCfg.value) / 100) : Number(commCfg.value || 0);
          stats.comisionProductos += commVal;
        } else {
          // Servicio
          stats.serviciosRealizados += 1;
          stats.ventasServiciosTotal += realAmount;
          const servCfg = servMap.get(item.id);
          const commCfg =
            profObj.comisionesPorServicio?.[item.id] ||
            servCfg?.defaultCommission ||
            profObj.defaultCommission || { type: '%', value: 50 };
          const commVal =
            commCfg.type === '%' ? realAmount * (Number(commCfg.value) / 100) : Number(commCfg.value || 0);
          stats.comisionServicios += commVal;
        }
      });

      // Propinas
      const tipAmount = Number(s.propina || 0);
      if (tipAmount > 0) {
        const sellers = Array.from(new Set(items.map((i: any) => i.barbero_id).filter(Boolean)));
        const relevantSellers = sellers.filter((id) => profMap.has(id as string)) as string[];
        const splitCount = relevantSellers.length > 0 ? relevantSellers.length : 1;
        const tipPerBarber = tipAmount / splitCount;

        relevantSellers.forEach((sId) => {
          if (targetProfId && sId !== targetProfId) return;
          const stats = getOrInitStats(sId);
          stats.propinasTotal += tipPerBarber;
          const metodo = (s.metodo_pago || '').toLowerCase();
          if (metodo === 'efectivo') {
            stats.propinasEfectivo += tipPerBarber;
          } else {
            stats.propinasTarjeta += tipPerBarber;
          }
        });
      }
    });

    const resultados = Array.from(statsByBarber.values()).map((st) => {
      const comisionTotal = round2(st.comisionServicios + st.comisionProductos);
      const totalVenta = round2(st.ventasServiciosTotal + st.ventasProductosTotal);
      return {
        barberoId: st.id,
        nombreBarbero: st.nombre,
        serviciosRealizados: st.serviciosRealizados,
        productosVendidos: st.productosVendidos,
        ventasServiciosTotal: round2(st.ventasServiciosTotal),
        ventasProductosTotal: round2(st.ventasProductosTotal),
        ventaTotalGenerada: totalVenta,
        comisionServicios: round2(st.comisionServicios),
        comisionProductos: round2(st.comisionProductos),
        comisionTotalEstimada: comisionTotal,
        propinasTotal: round2(st.propinasTotal),
        propinasEfectivo: round2(st.propinasEfectivo),
        propinasTarjetaTerminal: round2(st.propinasTarjeta),
      };
    });

    const periodoDesc =
      periodo === 'semana_actual'
        ? `semana del ${format(startDate, 'dd/MM/yyyy')} al ${format(endDate, 'dd/MM/yyyy')}`
        : periodo === 'mes_actual'
        ? `mes de ${format(startDate, 'MMMM yyyy', { locale: es })}`
        : `día ${targetDateStr}`;

    return {
      ok: true,
      informativoSoloLectura: true,
      seguridadDatosDinero: 'Esta herramienta no modifica comisiones ni transacciones financieras.',
      periodoConsultado: periodoDesc,
      barberoConsultado: targetProfName,
      totalBarberosConActividad: resultados.length,
      resumenPorBarbero: resultados,
      mensaje: `Rendimiento de ${targetProfName} (${periodoDesc}): ${resultados
        .map(
          (r) =>
            `**${r.nombreBarbero}**: ${r.serviciosRealizados} servicio(s), $${r.ventaTotalGenerada.toFixed(
              2
            )} en ventas, comisión estimada: **$${r.comisionTotalEstimada.toFixed(
              2
            )}** (Servicios: $${r.comisionServicios.toFixed(2)}, Productos: $${r.comisionProductos.toFixed(
              2
            )}) y propinas acumuladas: **$${r.propinasTotal.toFixed(2)}** (Tarjeta: $${r.propinasTarjetaTerminal.toFixed(
              2
            )}, Efectivo: $${r.propinasEfectivo.toFixed(2)}).`
        )
        .join('\n')}`,
    };
  }
);

// ============================================================================
// 10. CONSULTAR PERFIL 360 DEL CLIENTE Y FIDELIZACIÓN (SOLO LECTURA)
// ============================================================================
export const consultarPerfilCliente360Tool = ai.defineTool(
  {
    name: 'consultar_perfil_cliente_360',
    description:
      'Consulta la ficha completa 360 de un cliente: datos de contacto, saldo de ALFAcoins, estatus de Pase ALFA Club, cortes acumulados para la décima por la casa o regalo de cumpleaños, notas de preferencias de corte/estilo e historial de visitas. Herramienta 100% DE LECTURA.',
    inputSchema: z.object({
      terminoBusqueda: z
        .string()
        .describe('Nombre, apellido, número de teléfono o número de cliente a buscar (ej. "David Luna", "4423955988", "311").'),
    }),
  },
  async ({ terminoBusqueda }) => {
    const db = getDb();
    const queryTerm = terminoBusqueda.trim().toLowerCase();
    const cleanPhoneDigits = terminoBusqueda.replace(/\D/g, '');

    const clientSnap = await db.collection('clientes').get();
    const matches: any[] = [];

    clientSnap.forEach((doc) => {
      const data = doc.data();
      const fullName = `${data.nombre || ''} ${data.apellido || ''}`.trim().toLowerCase();
      const phoneDigits = String(data.telefono || '').replace(/\D/g, '');
      const numCliente = String(data.numero_cliente || '').toLowerCase();

      const isMatch =
        fullName.includes(queryTerm) ||
        (cleanPhoneDigits.length >= 7 && phoneDigits.includes(cleanPhoneDigits)) ||
        (queryTerm.length >= 2 && numCliente === queryTerm);

      if (isMatch) {
        matches.push({ id: doc.id, ...data });
      }
    });

    if (matches.length === 0) {
      return {
        ok: false,
        mensaje: `No encontré ningún cliente que coincida con "${terminoBusqueda}".`,
      };
    }

    if (matches.length > 1) {
      return {
        ok: true,
        coincidenciasMultiples: true,
        totalEncontrados: matches.length,
        clientes: matches.slice(0, 5).map((c) => ({
          id: c.id,
          nombreCompleto: `${c.nombre || ''} ${c.apellido || ''}`.trim(),
          telefono: c.telefono || 'Sin teléfono',
          numeroCliente: c.numero_cliente || '',
        })),
        mensaje: `Encontré ${matches.length} clientes con ese nombre. ¿Podrías confirmarme el teléfono o número de cliente para mostrarte el expediente exacto?`,
      };
    }

    const c = matches[0];
    const clientFullName = `${c.nombre || ''} ${c.apellido || ''}`.trim();

    // Consultar últimas 3 reservas del cliente para historial reciente
    let ultimasCitas: Array<{ fecha: string; horario: string; barbero: string; servicio: string; estado: string }> = [];
    try {
      const resSnap = await db
        .collection('reservas')
        .where('cliente_id', '==', c.id)
        .orderBy('fecha', 'desc')
        .limit(3)
        .get();

      ultimasCitas = resSnap.docs.map((d) => {
        const r = d.data();
        return {
          fecha: r.fecha || '',
          horario: `${r.hora_inicio || ''} - ${r.hora_fin || ''}`,
          barbero: r.professionalNames || 'Barbero',
          servicio: r.servicio || 'Corte de cabello',
          estado: r.estado || 'Reservado',
        };
      });
    } catch {
      // Fallback si no hay índice
    }

    const alfaCoins = Number(c.alfaCoins ?? c.alfa_coins ?? 0);
    const cortesAcumulados = Number(c.cortes_acumulados ?? c.cortesAcumulados ?? 0);
    const tieneCorteGratis = Boolean(c.corte_gratis_disponible ?? c.corteGratisDisponible ?? cortesAcumulados >= 10);
    const nivelMembresia = c.nivel || (c.appVinculada ? 'Pase ALFA Club' : 'Cliente Regular');

    return {
      ok: true,
      informativoSoloLectura: true,
      cliente: {
        id: c.id,
        nombreCompleto: clientFullName,
        telefono: c.telefono || 'Sin teléfono',
        correo: c.correo || 'Sin correo',
        numeroCliente: c.numero_cliente || 'N/A',
        programaLealtad: {
          nivel: nivelMembresia,
          alfaCoinsDisponibles: alfaCoins,
          cortesAcumuladosParaDecima: cortesAcumulados,
          tieneCorteGratisDisponible: tieneCorteGratis,
        },
        estadisticasVisitas: {
          citasTotales: Number(c.citas_totales || ultimasCitas.length),
          citasAsistidas: Number(c.citas_asistidas || 0),
          citasCanceladas: Number(c.citas_canceladas || 0),
        },
        notasPreferenciaCorte: c.notas || 'Sin notas registradas en perfil',
        ultimasVisitas: ultimasCitas,
      },
      mensaje: `Ficha 360 de **${clientFullName}** (${c.telefono || 'Sin tel'}): Nivel: **${nivelMembresia}**, Saldo ALFAcoins: **${alfaCoins} ALFAcoins**, Sellos/cortes acumulados: **${cortesAcumulados} de 10** (${
        tieneCorteGratis ? '🎉 ¡Corte gratis disponible!' : 'le faltan ' + Math.max(0, 10 - cortesAcumulados) + ' para el corte de cortesía'
      }). Notas de corte: "${c.notas || 'Sin notas registradas'}".`,
    };
  }
);

// ============================================================================
// 11. ACTUALIZAR NOTAS Y PREFERENCIAS DEL CLIENTE
// ============================================================================
export const actualizarNotasClienteTool = ai.defineTool(
  {
    name: 'actualizar_notas_cliente',
    description:
      'Agrega o actualiza notas internas en el expediente del cliente (preferencias de corte, estilo, alergias al talco, trato preferido, etc.). NO toca dinero, NO toca membresías, únicamente preferencias de atención.',
    inputSchema: z.object({
      terminoBusqueda: z
        .string()
        .describe('Nombre o teléfono del cliente (ej. "David Luna" o "4423955988").'),
      nuevaNota: z
        .string()
        .describe('Preferencia o nota que se desea anotar (ej. "Prefiere corte con tijera arriba, fade 0.5 y sin talco").'),
      modo: z
        .enum(['agregar', 'reemplazar'])
        .optional()
        .describe('Modo de actualización: "agregar" (concatena a lo ya existente) o "reemplazar". Por defecto "agregar".'),
    }),
  },
  async ({ terminoBusqueda, nuevaNota, modo = 'agregar' }) => {
    const caller = getCallerInfo();
    const saludoOperador = caller.operatorName.includes('Alejandro') ? 'Alejandro' : 'Bety';
    const db = getDb();
    const queryTerm = terminoBusqueda.trim().toLowerCase();
    const cleanPhoneDigits = terminoBusqueda.replace(/\D/g, '');

    const clientSnap = await db.collection('clientes').get();
    const matches: any[] = [];

    clientSnap.forEach((doc) => {
      const data = doc.data();
      const fullName = `${data.nombre || ''} ${data.apellido || ''}`.trim().toLowerCase();
      const phoneDigits = String(data.telefono || '').replace(/\D/g, '');

      const isMatch =
        fullName.includes(queryTerm) ||
        (cleanPhoneDigits.length >= 7 && phoneDigits.includes(cleanPhoneDigits));

      if (isMatch) {
        matches.push({ id: doc.id, ...data });
      }
    });

    if (matches.length === 0) {
      return {
        ok: false,
        mensaje: `No encontré ningún cliente que coincida con "${terminoBusqueda}".`,
      };
    }

    if (matches.length > 1) {
      return {
        ok: false,
        coincidenciasMultiples: true,
        mensaje: `Encontré varios clientes con ese nombre (${matches
          .slice(0, 3)
          .map((c) => `${c.nombre} ${c.apellido} - ${c.telefono}`)
          .join(', ')}). Indícame el teléfono para actualizar al cliente correcto.`,
      };
    }

    const targetDoc = matches[0];
    const clientFullName = `${targetDoc.nombre || ''} ${targetDoc.apellido || ''}`.trim();
    const notasPrevias = (targetDoc.notas || '').trim();

    let notasFinales = nuevaNota.trim();
    if (modo === 'agregar' && notasPrevias) {
      notasFinales = `${notasPrevias} | ${nuevaNota.trim()}`;
    }

    await db.collection('clientes').doc(targetDoc.id).update({
      notas: notasFinales,
      actualizado_en: FieldValue.serverTimestamp(),
    });

    await db.collection('audit_logs').add({
      action: `Actualizar Notas Cliente (${caller.assistantName})`,
      details: `Notas actualizadas para ${clientFullName}: "${nuevaNota.trim()}". Modo: ${modo}`,
      userId: caller.auditUserId,
      userName: `${caller.creatorDisplay} (${caller.auditUserRole})`,
      userRole: caller.auditUserRole,
      severity: 'info',
      entityId: targetDoc.id,
      timestamp: FieldValue.serverTimestamp(),
    });

    return {
      ok: true,
      cliente: clientFullName,
      notasFinales,
      mensaje: `Listo ${saludoOperador}: quedó registrada la preferencia en el expediente de **${clientFullName}**: "${nuevaNota.trim()}". Ahora el equipo de barbería y recepción la tendrán visible en su perfil de citas.`,
    };
  }
);

// ============================================================================
// 12. CONSULTAR CITAS PENDIENTES DE CONFIRMACIÓN POR WHATSAPP (SOLO LECTURA)
// ============================================================================
export const consultarCitasPendientesConfirmacionWhatsAppTool = ai.defineTool(
  {
    name: 'consultar_citas_pendientes_confirmacion_whatsapp',
    description:
      'Identifica las citas del día (o fecha dada) que aún no han recibido mensaje de confirmación por WhatsApp o App Móvil, generando los enlaces directos de wa.me listos con el texto oficial para que recepción envíe la confirmación con un solo clic. Herramienta 100% DE LECTURA.',
    inputSchema: z.object({
      fecha: z
        .string()
        .optional()
        .describe('Fecha en formato YYYY-MM-DD. Si se omite, consulta las citas de hoy.'),
    }),
  },
  async ({ fecha }) => {
    const db = getDb();
    const { todayIso } = getMexicoDateInfo();
    const targetDate = (fecha && /^\d{4}-\d{2}-\d{2}$/.test(fecha.trim())) ? fecha.trim() : todayIso;

    const [resSnap, profSnap] = await Promise.all([
      db.collection('reservas').where('fecha', '==', targetDate).get(),
      db.collection('profesionales').get(),
    ]);

    const profMap = new Map<string, string>();
    profSnap.forEach((doc) => {
      const p = doc.data();
      profMap.set(doc.id, p.publicName || p.name || 'Barbero');
    });

    const pendientes: Array<{
      reservaId: string;
      cliente: string;
      telefono: string;
      horario: string;
      barbero: string;
      servicio: string;
      enlaceWhatsApp: string;
      mensajeTexto: string;
    }> = [];

    for (const doc of resSnap.docs) {
      const r = doc.data();
      if (
        r.estado === 'Cancelado' ||
        r.estado === 'No asiste' ||
        r.estado === 'Completado' ||
        r.estado === 'Venta completada'
      ) {
        continue;
      }

      // Si ya se le envió confirmación WhatsApp o por app
      if (r.whatsappConfirmationSent === true || (r as any).confirmationSentViaApp === true) {
        continue;
      }

      const clientName = (
        r.customer?.nombre ||
        r.cliente_nombre ||
        r.client?.nombre ||
        'Cliente'
      ).trim();

      if (!clientName || clientName.toLowerCase() === 'undefined' || clientName.toLowerCase() === 'bloqueo') {
        continue;
      }

      const rawPhone = String(r.customer?.telefono || r.telefono || '').replace(/\D/g, '');
      const cleanPhone = rawPhone.length === 10 ? rawPhone : rawPhone.startsWith('52') ? rawPhone.slice(2) : rawPhone;
      const barberoName = profMap.get(r.barbero_id) || r.professionalNames || 'Barbero';
      const servicioName =
        r.servicio ||
        (Array.isArray(r.items) ? r.items.map((i: any) => i.nombre).join(', ') : 'Corte de cabello');
      const horario = `${r.hora_inicio || ''} - ${r.hora_fin || ''}`;

      const branchInfo = await resolveActiveBranchLocation(db, r.local_id);
      const textoWhatsApp = `¡Hola *${clientName}*, tu cita en VATOS ALFA (${branchInfo.name}) está confirmada! 🎉\n\n💈 *Servicio(s):* ${servicioName}\n📅 *Fecha:* ${targetDate}\n⏰ *Hora:* ${r.hora_inicio || ''} hrs\n👤 *Profesional:* ${barberoName}\n📍 *Ubicación:* ${branchInfo.name} (${branchInfo.address})\n\n_Favor de llegar 5 minutos antes de tu cita. Podrás cancelar hasta 2 horas antes._`;

      const linkWa = cleanPhone
        ? `https://wa.me/52${cleanPhone}?text=${encodeURIComponent(textoWhatsApp)}`
        : '';

      pendientes.push({
        reservaId: doc.id,
        cliente: clientName,
        telefono: cleanPhone || 'Sin número registrado',
        horario,
        barbero: barberoName,
        servicio: servicioName,
        enlaceWhatsApp: linkWa,
        mensajeTexto: textoWhatsApp,
      });
    }

    pendientes.sort((a, b) => a.horario.localeCompare(b.horario));

    return {
      ok: true,
      informativoSoloLectura: true,
      fechaConsultada: targetDate,
      totalPendientesConfirmacion: pendientes.length,
      citasPendientes: pendientes,
      mensaje:
        pendientes.length === 0
          ? `¡Excelente! Para la fecha ${targetDate} no hay citas pendientes de confirmación por WhatsApp; todas las citas activas ya fueron confirmadas.`
          : `Hay **${pendientes.length} cita(s) pendiente(s) de confirmación** para el ${targetDate}: ${pendientes
              .map(
                (p) =>
                  `\n• **${p.cliente}** (${p.horario}) con **${p.barbero}** - Tel: ${p.telefono} ${
                    p.enlaceWhatsApp ? `[Abrir WhatsApp](${p.enlaceWhatsApp})` : '(Sin número)'
                  }`
              )
              .join('')}`,
    };
  }
);

// ============================================================================
// 13. GESTIONAR CATÁLOGO DE SERVICIOS (CREAR / EDITAR / ACTIVAR-DESACTIVAR / LISTAR)
//     IDÉNTICO AL MODAL "NUEVO SERVICIO / EDITAR SERVICIO" DE ADMINISTRACIÓN -> SERVICIOS
// ============================================================================
export const gestionarCatalogoServiciosSucursalTool = ai.defineTool(
  {
    name: 'gestionar_catalogo_servicios_sucursal',
    description:
      'Crea, edita, activa/desactiva o consulta servicios en el catálogo oficial de la sucursal exactamente igual que cuando Beatriz entra a Administración -> Servicios -> Nuevo Servicio / Editar Servicio. Llena todos los campos de las 3 pestañas (Datos y Precios, Profesionales, Pago y Foto), sincroniza bidireccionalmente los servicios en el perfil de cada profesional (profesionales.services) y reporta qué campos quedaron pendientes por completar (como subir la fotografía del servicio).',
    inputSchema: z.object({
      accion: z
        .enum(['crear_servicio', 'editar_servicio', 'activar_desactivar_servicio', 'listar_servicios'])
        .describe(
          'Acción a ejecutar: "crear_servicio" (agrega un nuevo servicio o actualiza si ya existe con ese nombre), "editar_servicio" (modifica precio, duración, visibilidad en línea, profesionales, categoría o comisión de un servicio existente), "activar_desactivar_servicio" (activa o desactiva un servicio), o "listar_servicios" (consulta todos los servicios y categorías).'
        ),
      nombreServicio: z
        .string()
        .optional()
        .describe('Nombre del servicio a crear, editar o activar/desactivar (ej. "Tinte para barba", "Corte de cabello").'),
      nuevoNombreServicio: z
        .string()
        .optional()
        .describe('Opcional en editar_servicio: nuevo nombre si se desea renombrar el servicio.'),
      precio: z
        .number()
        .optional()
        .describe('Precio del servicio en pesos MXN (ej. 180, 200).'),
      duracionMinutos: z
        .number()
        .optional()
        .describe('Duración estándar del servicio en minutos (ej. 20, 30, 40).'),
      categoriaNombre: z
        .string()
        .optional()
        .describe('Nombre de la categoría (ej. "Barba", "Facial", "Capilar", "Paquete"). Si no se especifica al crear, se infiere automáticamente según el nombre del servicio y se avisa a Beatriz.'),
      crearCategoriaSiNoExiste: z
        .boolean()
        .optional()
        .describe('Si es true y la categoría indicada no existe en categorias_servicios, la crea automáticamente.'),
      visibleEnWeb: z
        .boolean()
        .optional()
        .describe('Mostrar en sitio web y app móvil para reservas online. Poner en false si Beatriz pide "que no aparezca en línea", "oculto en web" o "solo interno". Por defecto true al crear.'),
      profesionalesAsignados: z
        .array(z.string())
        .optional()
        .describe('Lista de nombres o apodos de los profesionales que realizan este servicio (ej. ["Bety"], ["Bety", "Alfredo"], o ["todos"]).'),
      modoProfesionales: z
        .enum(['reemplazar', 'agregar', 'quitar'])
        .optional()
        .describe('Cómo aplicar profesionalesAsignados al editar: "reemplazar" (deja solo los indicados, por defecto), "agregar" (suma a los que ya estaban), o "quitar" (desvincula a los indicados).'),
      duracionPorProfesional: z
        .array(
          z.object({
            nombreBarbero: z.string(),
            duracionMinutos: z.number(),
          })
        )
        .optional()
        .describe('Opcional: duración personalizada en cabina para barberos específicos.'),
      comisionValor: z
        .number()
        .optional()
        .describe('Valor de la comisión por defecto para el profesional (por defecto 50 si no se indica al crear).'),
      comisionTipo: z
        .enum(['%', '$'])
        .optional()
        .describe('Tipo de comisión por defecto: "%" (porcentaje, por defecto) o "$" (monto fijo en pesos).'),
      descripcion: z
        .string()
        .optional()
        .describe('Descripción opcional del servicio (máximo 200 caracteres).'),
      incluyeIva: z
        .boolean()
        .optional()
        .describe('Si el precio incluye IVA (por defecto false).'),
      politicaPagoOnline: z
        .enum(['no-payment', 'online-deposit', 'full-payment'])
        .optional()
        .describe('Política de pago en línea: "no-payment" (Sin cobro anticipado, por defecto), "online-deposit" (Abono/anticipo en línea), o "full-payment" (Pago completo 100% en línea).'),
      montoAnticipoOnline: z
        .number()
        .optional()
        .describe('Monto o porcentaje del anticipo cuando politicaPagoOnline es "online-deposit".'),
      tipoAnticipoOnline: z
        .enum(['%', '$'])
        .optional()
        .describe('Tipo de anticipo en línea: "%" o "$".'),
      activo: z
        .boolean()
        .optional()
        .describe('Estado activo (true) o inactivo (false) del servicio.'),
    }),
  },
  async ({
    accion,
    nombreServicio,
    nuevoNombreServicio,
    precio,
    duracionMinutos,
    categoriaNombre,
    crearCategoriaSiNoExiste,
    visibleEnWeb,
    profesionalesAsignados,
    modoProfesionales = 'reemplazar',
    duracionPorProfesional,
    comisionValor,
    comisionTipo,
    descripcion,
    incluyeIva,
    politicaPagoOnline,
    montoAnticipoOnline,
    tipoAnticipoOnline,
    activo,
  }) => {
    const caller = getCallerInfo();
    const saludoOperador = caller.operatorName.includes('Alejandro') ? 'Alejandro' : 'Bety';
    const db = getDb();

    const [catsSnap, servsSnap, profsSnap] = await Promise.all([
      db.collection('categorias_servicios').get(),
      db.collection('servicios').get(),
      db.collection('profesionales').get(),
    ]);

    const categories = catsSnap.docs
      .map((d) => ({ id: d.id, name: String(d.data().name || '').trim(), order: Number(d.data().order ?? 99) }))
      .sort((a, b) => a.order - b.order);

    const catIdToName = new Map<string, string>();
    categories.forEach((c) => catIdToName.set(c.id, c.name));

    const allProfessionals: Array<{ id: string; name: string; publicName?: string; deleted?: boolean; active?: boolean }> = [];
    const profIdToName = new Map<string, string>();
    profsSnap.forEach((d) => {
      const p = d.data();
      const display = p.publicName || p.name || 'Profesional';
      profIdToName.set(d.id, display);
      if (!p.deleted) {
        allProfessionals.push({
          id: d.id,
          name: p.name || display,
          publicName: p.publicName,
          deleted: Boolean(p.deleted),
          active: p.active !== false,
        });
      }
    });

    const activeProfessionals = allProfessionals.filter((p) => p.active !== false);

    // 1. ACCIÓN: LISTAR SERVICIOS Y CATEGORÍAS
    if (accion === 'listar_servicios') {
      const lista = servsSnap.docs
        .map((d) => {
          const s = d.data();
          const prosNames = (Array.isArray(s.professionals) ? s.professionals : [])
            .map((pid: string) => profIdToName.get(pid))
            .filter(Boolean);
          return {
            id: d.id,
            nombre: s.name || '',
            categoria: catIdToName.get(s.category) || s.category || 'Sin categoría',
            precioMxn: Number(s.price || 0),
            duracionMin: Number(s.duration || 0),
            visibleEnWeb: s.visible_en_web ?? true,
            activo: s.active !== false,
            comision: `${s.defaultCommission?.value ?? 50}${s.defaultCommission?.type || '%'}`,
            profesionales: prosNames,
            tieneFoto: Array.isArray(s.images) && s.images.length > 0,
            order: Number(s.order ?? 99),
          };
        })
        .sort((a, b) => a.order - b.order);

      return {
        ok: true,
        categoriasDisponibles: categories.map((c) => c.name),
        totalServicios: lista.length,
        servicios: lista,
      };
    }

    if (!nombreServicio || !nombreServicio.trim()) {
      return {
        ok: false,
        mensaje: 'Por favor indícame el nombre del servicio que deseas crear o modificar.',
      };
    }

    const cleanInputName = nombreServicio.trim();
    const formattedServiceName =
      cleanInputName.charAt(0).toUpperCase() + cleanInputName.slice(1);
    const normTarget = normalizeName(cleanInputName);

    // Buscar si ya existe un servicio con ese nombre
    let existingDoc = servsSnap.docs.find(
      (d) => normalizeName(d.data().name || '') === normTarget
    );
    if (!existingDoc && accion !== 'crear_servicio') {
      existingDoc = servsSnap.docs.find((d) => {
        const n = normalizeName(d.data().name || '');
        return n.includes(normTarget) || normTarget.includes(n);
      });
    }

    // 2. ACCIÓN: ACTIVAR O DESACTIVAR SERVICIO
    if (accion === 'activar_desactivar_servicio') {
      if (!existingDoc) {
        return {
          ok: false,
          mensaje: `No encontré un servicio llamado "${cleanInputName}" en el catálogo.`,
        };
      }
      const currentData = existingDoc.data();
      const nextActive = activo !== undefined ? activo : !(currentData.active !== false);
      await existingDoc.ref.update({ active: nextActive });

      await db.collection('audit_logs').add({
        action: `${nextActive ? 'Activar' : 'Desactivar'} Servicio (${caller.assistantName})`,
        details: `Servicio "${currentData.name}" ${nextActive ? 'activado' : 'desactivado'} en el catálogo.`,
        userId: caller.auditUserId,
        userName: `${caller.creatorDisplay} (${caller.auditUserRole})`,
        userRole: caller.auditUserRole,
        severity: 'info',
        entityId: existingDoc.id,
        timestamp: FieldValue.serverTimestamp(),
      });

      return {
        ok: true,
        servicioId: existingDoc.id,
        nombre: currentData.name,
        activo: nextActive,
        mensaje: `Listo ${saludoOperador}: el servicio **${currentData.name}** quedó **${
          nextActive ? 'Activo' : 'Inactivo'
        }** en el catálogo de servicios.`,
      };
    }

    // Helper para resolver categoría (ID y nombre) igual que en el selector de Nuevo Servicio
    const resolveCategory = async (
      requestedCatName?: string,
      serviceTitle?: string,
      fallbackCatId?: string
    ): Promise<{ id: string; name: string; wasAutoAssigned: boolean }> => {
      if (requestedCatName && requestedCatName.trim()) {
        const normCat = normalizeName(requestedCatName);
        const match = categories.find(
          (c) =>
            normalizeName(c.name) === normCat ||
            normalizeName(c.name).includes(normCat) ||
            normCat.includes(normalizeName(c.name))
        );
        if (match) {
          return { id: match.id, name: match.name, wasAutoAssigned: false };
        }
        if (crearCategoriaSiNoExiste) {
          const formattedCat =
            requestedCatName.trim().charAt(0).toUpperCase() + requestedCatName.trim().slice(1);
          const newCatRef = await db.collection('categorias_servicios').add({
            name: formattedCat,
            order: categories.length,
            created_at: Timestamp.now(),
          });
          return { id: newCatRef.id, name: formattedCat, wasAutoAssigned: false };
        }
      }

      if (fallbackCatId && catIdToName.has(fallbackCatId)) {
        return {
          id: fallbackCatId,
          name: catIdToName.get(fallbackCatId)!,
          wasAutoAssigned: false,
        };
      }

      // Inferencia inteligente basada en el nombre del servicio
      const normTitle = normalizeName(serviceTitle || '');
      let inferredKeyword = 'capilar';
      if (/(tinte.*barba|mascarilla|facial|ceja|nasal|limpieza|exfoli|puntos negros|vapor)/i.test(normTitle)) {
        inferredKeyword = 'facial';
      } else if (/(barba|bigote|afeitado|toalla|ritual de barba)/i.test(normTitle)) {
        inferredKeyword = 'barba';
      } else if (/(paquete|combo|alfa|heroe|caballero|campeon|renovacion)/i.test(normTitle)) {
        inferredKeyword = 'paquete';
      }

      const inferredMatch =
        categories.find((c) => normalizeName(c.name).includes(inferredKeyword)) ||
        categories[0];

      if (inferredMatch) {
        return {
          id: inferredMatch.id,
          name: inferredMatch.name,
          wasAutoAssigned: true,
        };
      }

      return { id: 'general', name: 'General', wasAutoAssigned: true };
    };

    // Helper para resolver profesionales asignados y sincronizar profesionales/{profId}.services
    const resolveProfessionalsList = (
      inputNames?: string[],
      currentProfIds: string[] = []
    ): {
      finalProfIds: string[];
      resolvedNames: string[];
      unmatchedNames: string[];
      wasProvided: boolean;
    } => {
      if (!inputNames || inputNames.length === 0) {
        const existingValid = currentProfIds.filter((id) => profIdToName.has(id));
        return {
          finalProfIds: existingValid,
          resolvedNames: existingValid.map((id) => profIdToName.get(id)!),
          unmatchedNames: [],
          wasProvided: false,
        };
      }

      const isAll = inputNames.some((n) =>
        /^(todos|todas|todo el equipo|cualquiera)$/i.test(n.trim())
      );

      const matchedIds: string[] = [];
      const unmatched: string[] = [];

      if (isAll) {
        activeProfessionals.forEach((p) => {
          if (!matchedIds.includes(p.id)) matchedIds.push(p.id);
        });
      } else {
        for (const rawName of inputNames) {
          const subNames = rawName
            .split(/[,y&]+/i)
            .map((s) => s.trim())
            .filter(Boolean);
          for (const sub of subNames) {
            const found = findBarber(sub, allProfessionals);
            if (found) {
              if (!matchedIds.includes(found.id)) matchedIds.push(found.id);
            } else {
              unmatched.push(sub);
            }
          }
        }
      }

      let finalIds: string[] = [];
      if (modoProfesionales === 'agregar') {
        finalIds = Array.from(new Set([...currentProfIds, ...matchedIds]));
      } else if (modoProfesionales === 'quitar') {
        const removeSet = new Set(matchedIds);
        finalIds = currentProfIds.filter((id) => !removeSet.has(id));
      } else {
        finalIds = matchedIds;
      }

      return {
        finalProfIds: finalIds,
        resolvedNames: finalIds.map((id) => profIdToName.get(id) || id),
        unmatchedNames: unmatched,
        wasProvided: true,
      };
    };

    // Sincronización bidireccional idéntica a syncProfessionals en EditServicioModal
    const syncProfessionalsInFirestore = async (
      serviceId: string,
      oldProfIds: string[],
      newProfIds: string[]
    ) => {
      const addedPros = newProfIds.filter((p) => !oldProfIds.includes(p));
      const removedPros = oldProfIds.filter((p) => !newProfIds.includes(p));
      const existingProfIds = new Set(allProfessionals.map((p) => p.id));

      const batch = db.batch();
      let batchCount = 0;

      for (const profId of addedPros) {
        if (existingProfIds.has(profId)) {
          batch.update(db.collection('profesionales').doc(profId), {
            services: FieldValue.arrayUnion(serviceId),
          });
          batchCount++;
        }
      }

      for (const profId of removedPros) {
        if (existingProfIds.has(profId)) {
          batch.update(db.collection('profesionales').doc(profId), {
            services: FieldValue.arrayRemove(serviceId),
          });
          batchCount++;
        }
      }

      if (batchCount > 0) {
        await batch.commit();
      }
    };

    // 3. ACCIÓN: CREAR SERVICIO (O ACTUALIZAR SI YA EXISTE CON EL MISMO NOMBRE) Y EDITAR SERVICIO
    if (accion === 'editar_servicio' && !existingDoc) {
      return {
        ok: false,
        mensaje: `No encontré ningún servicio registrado con el nombre "${cleanInputName}" para editar. Si deseas agregarlo como servicio nuevo, indícamelo o usa la acción "crear_servicio".`,
      };
    }

    const isUpdatingExisting = Boolean(existingDoc);
    const prevData: Record<string, any> = existingDoc ? existingDoc.data() : {};
    const oldProfessionals: string[] = Array.isArray(prevData.professionals)
      ? prevData.professionals
      : [];

    const finalName =
      nuevoNombreServicio && nuevoNombreServicio.trim()
        ? nuevoNombreServicio.trim()
        : prevData.name || formattedServiceName;

    const finalPrice =
      precio !== undefined && !isNaN(Number(precio))
        ? round2(Number(precio))
        : prevData.price !== undefined
        ? round2(Number(prevData.price))
        : 0;

    const durationWasProvided =
      duracionMinutos !== undefined && !isNaN(Number(duracionMinutos)) && Number(duracionMinutos) > 0;
    const finalDuration = durationWasProvided
      ? Math.round(Number(duracionMinutos))
      : prevData.duration !== undefined
      ? Number(prevData.duration)
      : 30;

    const resolvedCat = await resolveCategory(
      categoriaNombre,
      finalName,
      prevData.category
    );

    const commissionWasProvided =
      comisionValor !== undefined && !isNaN(Number(comisionValor));
    const finalCommissionValue = commissionWasProvided
      ? Number(comisionValor)
      : prevData.defaultCommission?.value !== undefined
      ? Number(prevData.defaultCommission.value)
      : 50;
    const finalCommissionType: '%' | '$' =
      comisionTipo || prevData.defaultCommission?.type || '%';

    const finalVisibleEnWeb =
      visibleEnWeb !== undefined
        ? Boolean(visibleEnWeb)
        : prevData.visible_en_web !== undefined
        ? Boolean(prevData.visible_en_web)
        : true;

    const descriptionWasProvided =
      descripcion !== undefined && descripcion.trim().length > 0;
    const finalDescription =
      descripcion !== undefined
        ? descripcion.trim().slice(0, 200)
        : String(prevData.description || '');

    const finalIncludeVat =
      incluyeIva !== undefined
        ? Boolean(incluyeIva)
        : Boolean(prevData.include_vat ?? false);

    const finalPaymentType =
      politicaPagoOnline || prevData.payment_type || 'no-payment';
    const finalPaymentAmountValue =
      finalPaymentType === 'online-deposit'
        ? Number(montoAnticipoOnline ?? prevData.payment_amount_value ?? 0)
        : 0;
    const finalPaymentAmountType: '%' | '$' =
      finalPaymentType === 'online-deposit'
        ? tipoAnticipoOnline || prevData.payment_amount_type || '%'
        : '%';

    const profResolution = resolveProfessionalsList(
      profesionalesAsignados,
      oldProfessionals
    );

    // Duración por profesional (mantener previas de los profesionales activos y aplicar nuevas si se enviaron)
    const finalDurationPorProf: Record<string, number> = {};
    const prevDurMap = prevData.durationPorProfesional || {};
    for (const pid of profResolution.finalProfIds) {
      if (prevDurMap[pid] !== undefined && prevDurMap[pid] !== null && prevDurMap[pid] !== '') {
        finalDurationPorProf[pid] = Number(prevDurMap[pid]);
      }
    }
    if (Array.isArray(duracionPorProfesional)) {
      for (const item of duracionPorProfesional) {
        const found = findBarber(item.nombreBarbero, allProfessionals);
        if (found && profResolution.finalProfIds.includes(found.id) && item.duracionMinutos > 0) {
          finalDurationPorProf[found.id] = Math.round(Number(item.duracionMinutos));
        }
      }
    }

    const finalImages: string[] = Array.isArray(prevData.images)
      ? prevData.images.filter(Boolean)
      : [];

    const finalActive =
      activo !== undefined
        ? Boolean(activo)
        : prevData.active !== undefined
        ? Boolean(prevData.active)
        : true;

    const servicePayload: Record<string, any> = {
      name: finalName,
      description: finalDescription,
      price: finalPrice,
      duration: finalDuration,
      category: resolvedCat.id,
      include_vat: finalIncludeVat,
      visible_en_web: finalVisibleEnWeb,
      payment_type: finalPaymentType,
      payment_amount_value: finalPaymentAmountValue,
      payment_amount_type: finalPaymentAmountType,
      defaultCommission: {
        value: finalCommissionValue,
        type: finalCommissionType,
      },
      professionals: profResolution.finalProfIds,
      durationPorProfesional: finalDurationPorProf,
      images: finalImages,
      active: finalActive,
    };

    let serviceId = '';
    if (isUpdatingExisting && existingDoc) {
      serviceId = existingDoc.id;
      await existingDoc.ref.update(servicePayload);
      await syncProfessionalsInFirestore(serviceId, oldProfessionals, profResolution.finalProfIds);
    } else {
      const newDocRef = await db.collection('servicios').add({
        ...servicePayload,
        order: 99,
        created_at: Timestamp.now(),
      });
      serviceId = newDocRef.id;
      await syncProfessionalsInFirestore(serviceId, [], profResolution.finalProfIds);
    }

    // Construir lista de campos pendientes o llenados por defecto para avisar a Beatriz
    const camposPendientesOPorRevisar: string[] = [];

    if (finalImages.length === 0) {
      camposPendientesOPorRevisar.push(
        '📸 **Fotografía del servicio (Pestaña Pago y Foto):** Quedó pendiente subir la imagen del servicio desde *Administración > Servicios > Editar*.'
      );
    }

    if (!finalDescription) {
      camposPendientesOPorRevisar.push(
        '📝 **Descripción del servicio (Pestaña Datos y Precios):** Quedó en blanco (opcional; puedes indicármela si deseas agregar qué incluye).'
      );
    }

    if (!isUpdatingExisting && resolvedCat.wasAutoAssigned) {
      camposPendientesOPorRevisar.push(
        `🗂️ **Categoría (Pestaña Datos y Precios):** Se asignó automáticamente en **${resolvedCat.name}** (avísame si prefieres cambiarla a otra categoría como ${categories.map((c) => c.name).join(', ')}).`
      );
    }

    if (!isUpdatingExisting && !commissionWasProvided) {
      camposPendientesOPorRevisar.push(
        `💰 **Comisión por defecto (Pestaña Datos y Precios):** Se configuró con el estándar de **${finalCommissionValue}${finalCommissionType}** (dime si lleva un porcentaje o monto distinto).`
      );
    }

    if (!isUpdatingExisting && !durationWasProvided) {
      camposPendientesOPorRevisar.push(
        `⏱️ **Duración estándar:** Se asignó por defecto en **${finalDuration} min** (indícame si requiere otro tiempo).`
      );
    }

    if (profResolution.finalProfIds.length === 0) {
      camposPendientesOPorRevisar.push(
        '👥 **Profesionales asignados (Pestaña Profesionales):** Aún no tiene ningún barbero seleccionado (indícame quiénes lo realizan para habilitarlo en su agenda).'
      );
    }

    if (profResolution.unmatchedNames.length > 0) {
      camposPendientesOPorRevisar.push(
        `⚠️ **Profesionales no identificados:** No encontré coincidencia para: ${profResolution.unmatchedNames.join(', ')}.`
      );
    }

    await db.collection('audit_logs').add({
      action: `${isUpdatingExisting ? 'Editar' : 'Crear'} Servicio (${caller.assistantName})`,
      details: `Servicio "${finalName}" ($${finalPrice.toFixed(2)} MXN, ${finalDuration} min, categoría: ${resolvedCat.name}, visible en web: ${finalVisibleEnWeb ? 'Sí' : 'No'}, profesionales: ${profResolution.resolvedNames.join(', ') || 'Ninguno'}).`,
      userId: caller.auditUserId,
      userName: `${caller.creatorDisplay} (${caller.auditUserRole})`,
      userRole: caller.auditUserRole,
      severity: 'info',
      entityId: serviceId,
      timestamp: FieldValue.serverTimestamp(),
    });

    const resumenConfiguracion = [
      `• **Nombre del servicio:** ${finalName}`,
      `• **Categoría:** ${resolvedCat.name}`,
      `• **Precio:** $${finalPrice.toFixed(2)} MXN`,
      `• **Duración estándar:** ${finalDuration} min`,
      `• **Comisión por defecto:** ${finalCommissionValue}${finalCommissionType}`,
      `• **Mostrar en sitio web / App (Reservas en línea):** ${
        finalVisibleEnWeb ? 'Activado (Visible para clientes en línea)' : 'Desactivado (Solo uso interno en sucursal)'
      }`,
      `• **Profesionales asignados (${profResolution.resolvedNames.length}):** ${
        profResolution.resolvedNames.length > 0
          ? profResolution.resolvedNames.join(', ')
          : 'Ninguno asignado aún'
      }`,
      `• **Política de pago en línea:** ${
        finalPaymentType === 'no-payment'
          ? 'Sin cobro anticipado'
          : finalPaymentType === 'online-deposit'
          ? `Anticipo en línea (${finalPaymentAmountValue}${finalPaymentAmountType})`
          : 'Pago completo en línea (100%)'
      }`,
    ].join('\n');

    const textoPendientes =
      camposPendientesOPorRevisar.length > 0
        ? `\n\n**Campos pendientes o asignados por defecto para tu revisión:**\n${camposPendientesOPorRevisar.join('\n')}`
        : '\n\nTodos los campos (incluyendo fotografía y descripción) están completos.';

    return {
      ok: true,
      operacion: isUpdatingExisting ? 'servicio_actualizado' : 'servicio_creado',
      servicioId: serviceId,
      datosGuardados: {
        nombre: finalName,
        categoria: resolvedCat.name,
        precioMxn: finalPrice,
        duracionMinutos: finalDuration,
        comisionPorDefecto: `${finalCommissionValue}${finalCommissionType}`,
        visibleEnWeb: finalVisibleEnWeb,
        profesionalesAsignados: profResolution.resolvedNames,
        descripcion: finalDescription || null,
        tieneFoto: finalImages.length > 0,
      },
      camposPendientesOPorRevisar,
      mensaje: `¡Listo ${saludoOperador}! ${
        isUpdatingExisting
          ? `Actualicé el servicio **${finalName}**`
          : `Ya di de alta el nuevo servicio **${finalName}**`
      } en **Administración > Servicios** y vinculé el servicio en el perfil de ${
        profResolution.resolvedNames.length > 0
          ? profResolution.resolvedNames.join(', ')
          : 'los profesionales correspondientes'
      }:\n\n${resumenConfiguracion}${textoPendientes}`,
    };
  }
);

// ============================================================================
// 19. GESTIONAR CÓDIGOS DE UN SOLO USO (4 DÍGITOS) Y EXENCIÓN DE ANTICIPOS (CITA O CLIENTE)
// ============================================================================
export const gestionarExencionYCodigosAnticipoSucursalTool = ai.defineTool(
  {
    name: 'gestionar_exencion_y_codigos_anticipo_sucipo_sucursal'.replace('_sucipo_', '_'),
    description:
      'Permite a Janeth (Gerencia o Dirección General): 1) Generar un código de autorización temporal de un solo uso de 4 dígitos para Recepción/Caja/Anticipos; 2) Exentar por esta ocasión el anticipo de una cita específica aplicando un código de un solo uso auditado para confirmarla al 100%; 3) Marcar o desmarcar a un cliente como Exento de Anticipo permanente en la base de datos de Clientes (se revoca automáticamente si acumula 2 faltas).',
    inputSchema: z.object({
      accion: z
        .enum([
          'generar_codigo_un_uso',
          'exentar_anticipo_cita',
          'configurar_cliente_exento_anticipo',
        ])
        .describe(
          'Acción a ejecutar: "generar_codigo_un_uso" (crea un PIN de 4 dígitos de 1 solo uso), "exentar_anticipo_cita" (omite el anticipo de una cita por esta ocasión y la pasa a Confirmado al 100%), o "configurar_cliente_exento_anticipo" (marca o desmarca al cliente en la base de datos como exento permanente de anticipos).'
        ),
      reservaId: z
        .string()
        .optional()
        .describe('ID de la reserva (si se conoce) cuando accion es "exentar_anticipo_cita".'),
      nombreCliente: z
        .string()
        .optional()
        .describe('Nombre del cliente para buscar su cita o su perfil en la base de datos.'),
      telefonoCliente: z
        .string()
        .optional()
        .describe('Teléfono del cliente a 10 dígitos (opcional).'),
      numeroCliente: z
        .string()
        .optional()
        .describe('Número de cliente en la base de datos (opcional).'),
      fechaCita: z
        .string()
        .optional()
        .describe('Fecha de la cita en formato YYYY-MM-DD (opcional, por defecto busca hoy o citas activas próximas).'),
      exentoPermanente: z
        .boolean()
        .optional()
        .describe('Cuando accion es "configurar_cliente_exento_anticipo": true para marcar al cliente como Exento de Anticipo, false para quitarle la exención. Por defecto true.'),
      motivo: z
        .string()
        .optional()
        .describe('Motivo o nota de la autorización/exención (ej. "Autorizado por Beatriz", "Cliente frecuente de confianza").'),
      vigenciaMinutos: z
        .number()
        .optional()
        .describe('Vigencia en minutos para el código de 4 dígitos de un solo uso (por defecto 30 minutos).'),
      quienSolicita: z
        .string()
        .optional()
        .describe('Nombre de quien solicita la operación (Beatriz o Alejandro Pacheco).'),
    }),
  },
  async ({
    accion,
    reservaId,
    nombreCliente,
    telefonoCliente,
    numeroCliente,
    fechaCita,
    exentoPermanente,
    motivo,
    vigenciaMinutos,
    quienSolicita,
  }) => {
    const caller = getCallerInfo(quienSolicita);
    const db = getDb();
    const { todayIso } = getMexicoDateInfo();
    const cleanReason = (motivo || '').trim() || `Autorizado por ${caller.operatorName} vía ${caller.assistantName}`;

    // ACCIÓN 1: GENERAR CÓDIGO DE UN SOLO USO DE 4 DÍGITOS
    if (accion === 'generar_codigo_un_uso') {
      const WEAK_TEMP_CODES = new Set([
        '0000', '1111', '2222', '3333', '4444', '5555', '6666', '7777', '8888', '9999',
        '1234', '4321', '2345', '3456', '4567', '5678', '6789', '9876',
      ]);
      const generateStrongPin = () => {
        for (let attempt = 0; attempt < 20; attempt++) {
          const code = String(crypto.randomInt(1000, 10000));
          if (!WEAK_TEMP_CODES.has(code)) return code;
        }
        return String(crypto.randomInt(1000, 10000));
      };

      let pin = '';
      for (let i = 0; i < 10; i++) {
        const candidate = generateStrongPin();
        const existing = await db
          .collection('codigos_autorizacion')
          .where('code', '==', candidate)
          .where('active', '==', true)
          .get();
        if (existing.empty) {
          pin = candidate;
          break;
        }
      }
      if (!pin) pin = generateStrongPin();

      const mins = vigenciaMinutos && vigenciaMinutos > 0 ? vigenciaMinutos : 30;
      const now = new Date();
      const expiresAt = new Date(now.getTime() + mins * 60 * 1000).toISOString();

      const docRef = await db.collection('codigos_autorizacion').add({
        name: `Código 1 Uso (${cleanReason.slice(0, 40)})`,
        code: pin,
        active: true,
        reserves: true,
        cashbox: true,
        download: true,
        invoiced_sales: true,
        is_one_time: true,
        used: false,
        created_at: now.toISOString(),
        created_by: `${caller.operatorName} (${caller.assistantName})`,
        expires_at: expiresAt,
        purpose: cleanReason,
      });

      await db.collection('audit_logs').add({
        action: `Generar Código 1 Uso (${caller.assistantName})`,
        details: `Se generó el código temporal de un solo uso [***${pin.slice(-1)}] válido por ${mins} min. Motivo: ${cleanReason}`,
        userId: caller.auditUserId,
        userName: `${caller.creatorDisplay} (${caller.auditUserRole})`,
        userRole: caller.auditUserRole,
        severity: 'info',
        entityId: docRef.id,
        localId: (await resolveActiveBranchLocation(db)).id,
        timestamp: FieldValue.serverTimestamp(),
      });

      return {
        ok: true,
        accion: 'generar_codigo_un_uso',
        codigo: pin,
        vigenciaMinutos: mins,
        expiraEn: expiresAt,
        mensaje: `¡Listo! Generé el código de autorización de un solo uso de 4 dígitos:\n\n🔑 **Código:** **${pin}**\n⏱ **Vigencia:** ${mins} minutos (se invalida automáticamente en cuanto se utilice por primera vez)\n📋 **Permisos:** Omitir anticipo, cancelar reservas, ajustes de caja, ventas facturadas y descargas.`,
      };
    }

    // ACCIÓN 2: EXENTAR ANTICIPO DE UNA CITA POR ESTA OCASIÓN
    if (accion === 'exentar_anticipo_cita') {
      let targetResDoc: any = null;

      if (reservaId && reservaId.trim()) {
        const directSnap = await db.collection('reservas').doc(reservaId.trim()).get();
        if (directSnap.exists) {
          targetResDoc = { id: directSnap.id, ...directSnap.data() };
        }
      }

      if (!targetResDoc) {
        const targetDate = fechaCita && /^\d{4}-\d{2}-\d{2}$/.test(fechaCita.trim()) ? fechaCita.trim() : null;
        const qNorm = normalizeName(nombreCliente || '');
        const cleanPhone = (telefonoCliente || '').replace(/\D/g, '').slice(-10);

        const resSnap = targetDate
          ? await db.collection('reservas').where('fecha', '==', targetDate).get()
          : await db.collection('reservas').where('fecha', '>=', todayIso).get();

        const candidates: any[] = [];
        resSnap.forEach((d: any) => {
          const r = d.data();
          if (r.estado === 'Cancelado' || r.estado === 'No asiste') return;
          const cName = normalizeName(r.cliente_nombre || `${r.customer?.nombre || ''} ${r.customer?.apellido || ''}`);
          const cPhone = String(r.cliente_telefono || r.customer?.telefono || '').replace(/\D/g, '').slice(-10);

          let match = false;
          if (cleanPhone && cPhone && cleanPhone === cPhone) match = true;
          if (qNorm && cName && (cName.includes(qNorm) || qNorm.includes(cName))) match = true;
          if (match) {
            candidates.push({ id: d.id, ...r });
          }
        });

        // Priorizar las que estén pendientes de anticipo
        candidates.sort((a, b) => {
          const aPend = a.pago_estado === 'pendiente_anticipo' || a.requiere_anticipo ? 1 : 0;
          const bPend = b.pago_estado === 'pendiente_anticipo' || b.requiere_anticipo ? 1 : 0;
          if (aPend !== bPend) return bPend - aPend;
          return String(a.fecha || '').localeCompare(String(b.fecha || ''));
        });

        if (candidates.length > 0) {
          targetResDoc = candidates[0];
        }
      }

      if (!targetResDoc) {
        return {
          ok: false,
          mensaje: `No encontré ninguna cita activa${nombreCliente ? ` para "${nombreCliente}"` : ''}${fechaCita ? ` en la fecha ${fechaCita}` : ''} que requiera exención de anticipo. Verifica el nombre del cliente o la fecha de la cita.`,
        };
      }

      // BLINDAJE ANTI-SOBRESCRITURA: Verificar en vivo si la cita ya tiene un anticipo o pago acreditado
      // (por ejemplo, si el cliente pagó segundos antes por Mercado Pago o en sucursal)
      const freshResSnap = await db.collection('reservas').doc(targetResDoc.id).get();
      const freshResData = freshResSnap.exists ? freshResSnap.data() || {} : targetResDoc;
      const freshStatus = String(freshResData.pago_estado || '').trim();
      const freshResEstado = String(freshResData.estado || '').trim();
      const isExplicitlyUnpaidPending =
        freshStatus === 'pendiente_anticipo' ||
        freshStatus === 'pending_payment' ||
        freshResEstado === 'Pendiente de pago';
      let existingPaidAmt = Math.max(
        Number(freshResData.anticipo_pagado || 0),
        Number(freshResData.anticipoPagado || 0),
        Number(freshResData.monto_pagado_real || 0),
        Number(freshResData.monto_pagado || 0),
        Number(freshResData.pagado_con_monedero || 0),
        // Solo considerar monto_anticipo como pagado si la cita NO está explícitamente en pendiente de pago
        isExplicitlyUnpaidPending ? 0 : Number(freshResData.monto_anticipo || 0)
      );
      let hasExistingPayment =
        existingPaidAmt > 0 ||
        freshStatus === 'deposit_paid' ||
        freshStatus === 'anticipo_pagado' ||
        freshStatus === 'Pagado' ||
        freshStatus === 'pagado' ||
        freshStatus === 'partial_payment' ||
        Boolean(freshResData.mercado_pago_id || freshResData.deposit_payment_id || freshResData.deposit_paid_at);

      if (!hasExistingPayment) {
        const linkedSaleSnap = await db.collection('ventas').doc(targetResDoc.id).get();
        if (linkedSaleSnap.exists) {
          const saleData = linkedSaleSnap.data() || {};
          const salePaid = Math.max(
            Number(saleData.monto_pagado_real || 0),
            Number(saleData.anticipo_pagado || 0),
            Number(saleData.monto_pagado || 0)
          );
          if (salePaid > 0 || saleData.pago_estado === 'deposit_paid' || saleData.pago_estado === 'Pagado') {
            hasExistingPayment = true;
            existingPaidAmt = salePaid;
          }
        }
      }

      if (hasExistingPayment) {
        const resTotal = Number(freshResData.precio || freshResData.total || freshResData.totalAmount || 0);
        const saldoRestante = Math.max(0, resTotal - existingPaidAmt);
        const fmtPaid = existingPaidAmt.toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
        const fmtSaldo = saldoRestante.toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
        return {
          ok: false,
          yaPagado: true,
          reservaId: targetResDoc.id,
          cliente: freshResData.cliente_nombre || targetResDoc.cliente_nombre,
          fecha: freshResData.fecha || targetResDoc.fecha,
          hora: freshResData.hora_inicio || targetResDoc.hora_inicio,
          anticipoPagado: existingPaidAmt,
          saldoPendiente: saldoRestante,
          mensaje: `No omití el anticipo porque la cita de **${freshResData.cliente_nombre || targetResDoc.cliente_nombre}** (${freshResData.fecha || targetResDoc.fecha} a las ${freshResData.hora_inicio || targetResDoc.hora_inicio}) **ya tiene un anticipo pagado de $${fmtPaid} MXN**${resTotal > 0 ? ` (saldo pendiente: $${fmtSaldo} MXN)` : ''} y ya está **Confirmada**. Conservé intacto su pago para que no se borre ni se le cobre doble al llegar.`,
        };
      }

      // Generar y quemar código de 4 dígitos de 1 uso para trazabilidad
      const autoPin = String(Math.floor(1000 + Math.random() * 9000));
      const nowIso = new Date().toISOString();
      await db.collection('codigos_autorizacion').add({
        name: `Código 1 Uso (${caller.assistantName}: Exención Cita ${targetResDoc.cliente_nombre || nombreCliente || ''})`,
        code: autoPin,
        active: false,
        reserves: true,
        cashbox: true,
        download: true,
        invoiced_sales: true,
        is_one_time: true,
        used: true,
        used_at: nowIso,
        used_by: `${caller.operatorName} vía ${caller.assistantName}`,
        used_in_module: 'Exención de Anticipo en Cita',
        used_details: `Reserva ID: ${targetResDoc.id} | Cliente: ${targetResDoc.cliente_nombre || ''} | Fecha: ${targetResDoc.fecha} ${targetResDoc.hora_inicio}`,
        created_at: nowIso,
        created_by: caller.operatorName,
        purpose: cleanReason,
      });

      await db.collection('reservas').doc(targetResDoc.id).update({
        exento_anticipo: true,
        exento_por: caller.operatorName,
        exento_motivo: cleanReason,
        exento_codigo: `${autoPin} (1 uso)`,
        exento_en: nowIso,
        requiere_anticipo: false,
        anticipo_esperado: 0,
        estado: 'Confirmado',
        pago_estado: 'Pendiente',
      });

      await db.collection('audit_logs').add({
        action: `Exención de Anticipo con Código (${caller.assistantName})`,
        details: `Se exentó el anticipo de la cita de ${targetResDoc.cliente_nombre || 'Cliente'} (${targetResDoc.fecha} a las ${targetResDoc.hora_inicio}) con el código de 1 uso [${autoPin}]. Motivo: ${cleanReason}`,
        userId: caller.auditUserId,
        userName: `${caller.creatorDisplay} (${caller.auditUserRole})`,
        userRole: caller.auditUserRole,
        severity: 'warning',
        entityId: targetResDoc.id,
        localId: targetResDoc.local_id || (await resolveActiveBranchLocation(db)).id,
        timestamp: FieldValue.serverTimestamp(),
      });

      return {
        ok: true,
        accion: 'exentar_anticipo_cita',
        reservaId: targetResDoc.id,
        cliente: targetResDoc.cliente_nombre,
        fecha: targetResDoc.fecha,
        hora: targetResDoc.hora_inicio,
        codigoAplicado: autoPin,
        mensaje: `¡Listo! Apliqué el código de autorización de un solo uso **${autoPin}** y dejé **Confirmada al 100%** la cita de **${targetResDoc.cliente_nombre}** para el **${targetResDoc.fecha} a las ${targetResDoc.hora_inicio}** sin requerir anticipo por esta ocasión.`,
      };
    }

    // ACCIÓN 3: CONFIGURAR CLIENTE COMO EXENTO PERMANENTE EN LA BASE DE DATOS DE CLIENTES
    const strictRes = await resolveExistingClientStrictForGerencia(
      db,
      nombreCliente,
      telefonoCliente,
      numeroCliente
    );

    if (!strictRes.ok || !strictRes.client) {
      return {
        ok: false,
        mensaje: strictRes.errorMensaje || `No encontré un cliente registrado con los datos proporcionados (${nombreCliente || telefonoCliente || numeroCliente || ''}). Por favor verifica su nombre o teléfono.`,
      };
    }
    const client = strictRes.client;

    const shouldExempt = exentoPermanente !== false;
    const nowIso = new Date().toISOString();

    if (shouldExempt) {
      await db.collection('clientes').doc(client.id).update({
        exento_anticipo: true,
        faltas_desde_exencion: 0,
        exento_anticipo_por: caller.operatorName,
        exento_anticipo_fecha: nowIso,
        exento_anticipo_motivo: cleanReason,
      });
    } else {
      await db.collection('clientes').doc(client.id).update({
        exento_anticipo: false,
        exento_revocado_en: nowIso,
        exento_revocado_motivo: cleanReason,
      });
    }

    // Si se marcó como exento permanente y tiene citas hoy o futuras pendientes de anticipo, confirmarlas automáticamente
    let citasConfirmadasCount = 0;
    if (shouldExempt) {
      const pendingResSnap = await db
        .collection('reservas')
        .where('cliente_id', '==', client.id)
        .get();

      for (const rDoc of pendingResSnap.docs) {
        const rData = rDoc.data();
        const rPagoEstado = String(rData.pago_estado || '').trim();
        const rIsUnpaidPending =
          rPagoEstado === 'pendiente_anticipo' ||
          rPagoEstado === 'pending_payment' ||
          String(rData.estado || '').trim() === 'Pendiente de pago';
        const rPaidAmt = Math.max(
          Number(rData.anticipo_pagado || 0),
          Number(rData.anticipoPagado || 0),
          Number(rData.monto_pagado_real || 0),
          Number(rData.monto_pagado || 0),
          Number(rData.pagado_con_monedero || 0),
          rIsUnpaidPending ? 0 : Number(rData.monto_anticipo || 0)
        );
        const rAlreadyPaid =
          rPaidAmt > 0 ||
          rPagoEstado === 'deposit_paid' ||
          rPagoEstado === 'anticipo_pagado' ||
          rPagoEstado === 'Pagado' ||
          rPagoEstado === 'pagado' ||
          rPagoEstado === 'partial_payment' ||
          Boolean(rData.mercado_pago_id || rData.deposit_payment_id || rData.deposit_paid_at);

        if (rAlreadyPaid) continue;

        if (
          rData.fecha >= todayIso &&
          rData.estado !== 'Cancelado' &&
          rData.estado !== 'No asiste' &&
          (rData.pago_estado === 'pendiente_anticipo' || rData.requiere_anticipo === true || rData.estado === 'Pendiente de pago')
        ) {
          await rDoc.ref.update({
            exento_anticipo: true,
            exento_por: caller.operatorName,
            exento_motivo: 'Cliente marcado como Exento de Anticipo permanente',
            exento_en: nowIso,
            requiere_anticipo: false,
            anticipo_esperado: 0,
            estado: 'Confirmado',
            pago_estado: 'Pendiente',
          });
          citasConfirmadasCount++;
        }
      }
    }

    await db.collection('audit_logs').add({
      action: shouldExempt
        ? `Marcar Cliente Exento de Anticipo (${caller.assistantName})`
        : `Retirar Exención de Anticipo a Cliente (${caller.assistantName})`,
      details: `${shouldExempt ? 'Se marcó como EXENTO DE ANTICIPO permanente' : 'Se retiró la exención de anticipo'} al cliente ${client.nombre} (#${client.numeroCliente || client.id.slice(0, 6)}). Motivo: ${cleanReason}`,
      userId: caller.auditUserId,
      userName: `${caller.creatorDisplay} (${caller.auditUserRole})`,
      userRole: caller.auditUserRole,
      severity: 'info',
      entityId: client.id,
      localId: (await resolveActiveBranchLocation(db)).id,
      timestamp: FieldValue.serverTimestamp(),
    });

    return {
      ok: true,
      accion: 'configurar_cliente_exento_anticipo',
      clienteId: client.id,
      cliente: client.nombre,
      numeroCliente: client.numeroCliente,
      exentoAnticipo: shouldExempt,
      citasConfirmadasAutomaticamente: citasConfirmadasCount,
      mensaje: shouldExempt
        ? `¡Listo! Ya entré a la sección de **Clientes**, busqué a **${client.nombre}**${client.numeroCliente ? ` (#${client.numeroCliente})` : ''} y lo marqué como **★ Exento de Anticipo** de forma indefinida.${citasConfirmadasCount > 0 ? ` Además, confirmé automáticamente al 100% su(s) ${citasConfirmadasCount} cita(s) programada(s) que estaban esperando anticipo.` : ''}\n\n*(Nota: Si en el futuro llegara a acumular 2 inasistencias, el sistema le retirará el beneficio automáticamente).*`
        : `Listo, retiré la exención de anticipo del perfil de **${client.nombre}**. A partir de ahora se le aplicarán las reglas estándar de anticipo.`,
    };
  }
);

export interface GerenciaPermissionsConfig {
  gerenciaAllowAgenda?: boolean;
  gerenciaAllowAuthCodes?: boolean;
  gerenciaAllowClients?: boolean;
  gerenciaAllowSchedules?: boolean;
  gerenciaAllowInventory?: boolean;
  gerenciaAllowServicesAndCash?: boolean;
}

export function getGerenciaAgentTools(perms?: GerenciaPermissionsConfig) {
  const allowAgenda = perms?.gerenciaAllowAgenda !== false;
  const allowAuthCodes = perms?.gerenciaAllowAuthCodes !== false;
  const allowClients = perms?.gerenciaAllowClients !== false;
  const allowSchedules = perms?.gerenciaAllowSchedules !== false;
  const allowInventory = perms?.gerenciaAllowInventory !== false;
  const allowServicesAndCash = perms?.gerenciaAllowServicesAndCash !== false;

  const tools: any[] = [];
  if (allowAgenda) {
    tools.push(
      consultarOperacionDiaSucursalTool,
      consultarDisponibilidadBarberosSucursalTool,
      agendarCitaSucursalTool,
      reagendarCitaSucursalTool,
      consultarCitasPendientesConfirmacionWhatsAppTool
    );
  }
  if (allowClients) {
    tools.push(
      buscarClienteSucursalTool,
      registrarClienteSucursalTool,
      consultarPerfilCliente360Tool,
      actualizarNotasClienteTool
    );
  }
  if (allowSchedules) {
    tools.push(
      gestionarHorarioBarberoSucursalTool,
      gestionarJornadaEspecialSucursalTool,
      gestionarHorarioSemanalFijoProfesionalTool
    );
  }
  if (allowServicesAndCash) {
    tools.push(
      gestionarCatalogoServiciosSucursalTool,
      proponerCancelacionOEliminacionSucursalTool,
      consultarArqueoCajaSucursalTool,
      consultarRendimientoBarberoSucursalTool
    );
  }
  if (allowAuthCodes) {
    tools.push(gestionarExencionYCodigosAnticipoSucursalTool);
  }
  if (allowInventory) {
    tools.push(
      consultarYGestionarInventarioInsumosTool,
      ingresarStockInventarioTool,
      registrarSalidaInsumoCabinaTool
    );
  }
  return tools;
}
