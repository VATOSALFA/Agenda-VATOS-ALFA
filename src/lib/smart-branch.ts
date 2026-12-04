import {
  addDoc,
  arrayUnion,
  collection,
  deleteDoc,
  deleteField,
  doc,
  DocumentReference,
  FieldValue,
  Firestore,
  getDoc,
  getDocs,
  increment,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
} from 'firebase/firestore';
import { format } from 'date-fns';
import type {
  Client,
  Local,
  Product,
  Profesional,
  Reservation,
  Service,
  TimeBlock,
} from '@/lib/types';
import { formatMoney } from '@/lib/utils';
import { isClientWithApp } from '@/lib/client-app-helper';
import { verifyBenefitSignatureServer } from '@/lib/actions/benefit-verification';
import { getAuth } from 'firebase/auth';
import {
  DEFAULT_COINS_CONFIG,
  DEFAULT_CUMPLEANOS_CONFIG,
  DEFAULT_DECIMA_CONFIG,
  DEFAULT_JUNTOS_CONFIG,
  DEFAULT_REFERRAL_CONFIG,
  evaluateActiveCoinsMultiplier,
  evaluateClientAlfaTier,
  evaluatePaseAlfaStampsForSale,
  evaluateReferralPurchaseEligibility,
  getCurrentHaircutPrice,
  JUNTOS_REWARD_COINS_PER_PERSON,
  REFERRAL_DISCOUNT_PERCENT,
  REFERRAL_HOST_REWARD_COINS,
  resolveClientBirthdayGifts,
  type SaleLoyaltySnapshot,
} from '@/lib/benefit-security';
import { getEffectiveBarberDaySchedule } from '@/lib/scheduling/schedule-engine';
import { logAuditAction } from '@/lib/audit-logger';
import { getClientWalletBalance } from '@/lib/wallet-config';

// ============================================================================
// 1. UTILIDADES GENERALES Y LIMPIEZA FIRESTORE
// ============================================================================

function isFirestoreAtomicValue(val: any): boolean {
  if (!val || typeof val !== 'object') return false;
  return (
    val instanceof Date ||
    val instanceof Timestamp ||
    val instanceof FieldValue ||
    val instanceof DocumentReference ||
    typeof val.toDate === 'function' ||
    typeof val._methodName === 'string'
  );
}

export function cleanFirestoreObject(obj: any): any {
  if (obj === null || obj === undefined) return null;
  if (typeof obj !== 'object') return obj;
  if (isFirestoreAtomicValue(obj)) return obj;
  if (Array.isArray(obj)) return obj.map(cleanFirestoreObject);
  const cleaned: any = {};
  for (const [key, value] of Object.entries(obj)) {
    if (value !== undefined) {
      cleaned[key] =
        typeof value === 'object' && value !== null && !isFirestoreAtomicValue(value)
          ? cleanFirestoreObject(value)
          : value;
    }
  }
  return cleaned;
}

export function isAutomatedBranch(local: Local | null | undefined): boolean {
  return Boolean(local && local.modoOperacion === 'sin_recepcionista');
}

export function parseTimeToMinutes(timeStr?: string | null): number {
  if (!timeStr) return 0;
  const [h, m] = String(timeStr).split(':').map(Number);
  if (isNaN(h) || isNaN(m)) return 0;
  return h * 60 + m;
}

export function formatMinutesToTime(totalMins: number): string {
  const clamped = Math.max(0, Math.min(23 * 60 + 59, Math.round(totalMins)));
  const h = Math.floor(clamped / 60);
  const m = clamped % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

export function getQrImageUrl(dataUrl: string, size = 220): string {
  return `https://api.qrserver.com/v1/create-qr-code/?size=${size}x${size}&margin=8&data=${encodeURIComponent(dataUrl)}`;
}

// Sonidos Web Audio nativos para Kiosco y Mini-Tablet de Estación (0 dependencias externas)
export function playSmartChime(kind: 'checkin' | 'payment_ok' | 'alert' | 'tap' = 'checkin') {
  if (typeof window === 'undefined') return;
  try {
    const AudioContextClass = window.AudioContext || (window as any).webkitAudioContext;
    if (!AudioContextClass) return;
    const ctx = new AudioContextClass();

    const playNote = (freq: number, startOffset: number, duration: number, type: OscillatorType = 'sine', vol = 0.22) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, ctx.currentTime + startOffset);
      gain.gain.setValueAtTime(vol, ctx.currentTime + startOffset);
      gain.gain.exponentialRampToValueAtTime(0.005, ctx.currentTime + startOffset + duration);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(ctx.currentTime + startOffset);
      osc.stop(ctx.currentTime + startOffset + duration);
    };

    if (kind === 'checkin') {
      playNote(587.33, 0, 0.16, 'sine', 0.25); // D5
      playNote(880.0, 0.14, 0.28, 'sine', 0.28); // A5
      playNote(1174.66, 0.3, 0.35, 'sine', 0.24); // D6
    } else if (kind === 'payment_ok') {
      playNote(659.25, 0, 0.12, 'sine', 0.22); // E5
      playNote(880.0, 0.11, 0.14, 'sine', 0.24); // A5
      playNote(1318.51, 0.23, 0.32, 'sine', 0.26); // E6
    } else if (kind === 'alert') {
      playNote(320, 0, 0.18, 'triangle', 0.25);
      playNote(260, 0.19, 0.24, 'triangle', 0.25);
    } else {
      playNote(740, 0, 0.06, 'sine', 0.12);
    }
  } catch {
    // Ignore browser autoplay blocks
  }
}

// ============================================================================
// 2. ECOSISTEMA APP-FIRST: COMUNICACIÓN DIRECTA EN EL CHAT DE JANETH (APP MÓVIL)
// ============================================================================

export function resolveClientConversationId(client: Pick<Client, 'id' | 'telefono'>): string {
  const cleanDigits = String(client.telefono || '').replace(/\D/g, '').slice(-10);
  if (cleanDigits.length === 10) return cleanDigits;
  return String(client.id || '').replace(/[^a-zA-Z0-9_-]/g, '');
}

export async function sendJanethAppNotification(params: {
  db: Firestore;
  client: Client;
  message: string;
  actionType?: string;
  reservationId?: string;
  saleId?: string;
  requireHumanAttention?: boolean;
  tags?: string[];
}) {
  const {
    db,
    client,
    message,
    actionType = 'smart_branch_notification',
    reservationId,
    saleId,
    requireHumanAttention = false,
    tags = [],
  } = params;

  try {
    const convId = resolveClientConversationId(client);
    if (!convId) return;

    const convRef = doc(db, 'conversaciones', convId);
    const existingSnap = await getDoc(convRef).catch(() => null);
    const existingData = existingSnap?.exists() ? existingSnap.data() : null;

    const fullName = `${client.nombre || ''} ${client.apellido || ''}`.trim() || 'Cliente VATOS ALFA';
    const cleanPhone = String(client.telefono || '').replace(/\D/g, '').slice(-10);

    const nextMode = requireHumanAttention
      ? 'requiere_atencion'
      : existingData?.modo_atencion || 'bot_activo';

    const convPayload: Record<string, any> = {
      cliente_id: client.id,
      cliente_nombre: fullName,
      cliente_telefono: cleanPhone || client.telefono || '',
      canal: 'app',
      ultimo_mensaje: message.slice(0, 220),
      fecha_ultimo_mensaje: serverTimestamp(),
      updated_at: serverTimestamp(),
      modo_atencion: nextMode,
      ...(requireHumanAttention
        ? {
            requiere_atencion_humana: true,
            mensajes_no_leidos: increment(1),
          }
        : {}),
      ...(tags.length > 0 ? { etiquetas: arrayUnion(...tags) } : {}),
    };

    if (!existingSnap?.exists()) {
      convPayload.created_at = serverTimestamp();
      convPayload.mensajes_no_leidos = requireHumanAttention ? 1 : 0;
    }

    await setDoc(convRef, cleanFirestoreObject(convPayload), { merge: true });

    const msgRef = doc(collection(db, 'conversaciones', convId, 'mensajes'));
    await setDoc(
      msgRef,
      cleanFirestoreObject({
        id: msgRef.id,
        conversation_id: convId,
        de: 'bot',
        texto: message,
        timestamp: serverTimestamp(),
        tipo: 'texto',
        estado: 'enviado',
        metadata: {
          botName: 'Janeth',
          automatedBranchNotification: true,
          action_type: actionType,
          reservation_id: reservationId || null,
          sale_id: saleId || null,
        },
      })
    );

    // Notificación push real en segundo plano (sin bloquear UI de Kiosco/Estación)
    if (typeof window !== 'undefined' && client?.id && (client as any).notificaciones_activas_app !== false) {
      const pushTitle =
        actionType === 'chair_called'
          ? 'Tu turno está listo en VATOS ALFA'
          : actionType === 'kiosco_checkin'
            ? 'Check-in registrado en VATOS ALFA'
            : 'Aviso de VATOS ALFA';
      const pushType = actionType === 'chair_called' ? 'turn_ready' : 'appointment';
      const pushUrl = reservationId ? 'vatosalfa://citas' : 'vatosalfa://chat';

      Promise.resolve()
        .then(async () => {
          const authUser = getAuth(db.app).currentUser;
          const token = authUser ? await authUser.getIdToken().catch(() => null) : null;
          if (!token) return;
          await fetch('/api/push/send', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${token}`,
            },
            body: JSON.stringify({
              clientId: client.id,
              phone: cleanPhone || client.telefono || undefined,
              title: pushTitle,
              body: message.slice(0, 240),
              type: pushType,
              action: actionType === 'chair_called' ? 'view_appointment' : 'open_chat',
              url: pushUrl,
              reservationId: reservationId || undefined,
              saleId: saleId || undefined,
              dedupeKey: `smart_${actionType}_${msgRef.id}`,
            }),
          }).catch(() => {});
        })
        .catch(() => {});
    }
  } catch (err) {
    console.warn('No se pudo enviar mensaje automático al chat de Janeth en la App:', err);
  }
}

export async function notifyClientCheckInInApp(params: {
  db: Firestore;
  client: Client;
  localName: string;
  barberName: string;
  stationNumber?: string;
  paidAtKiosk: boolean;
  totalAmount: number;
  reservationId?: string;
}) {
  const { db, client, localName, barberName, stationNumber, paidAtKiosk, totalAmount, reservationId } = params;
  const stationLabel = stationNumber ? ` (Estación ${stationNumber})` : '';
  const paymentNote = paidAtKiosk
    ? `Tu pago por $${formatMoney(totalAmount)} MXN ya quedó registrado.`
    : `El total estimado de tu servicio es $${formatMoney(totalAmount)} MXN.`;

  const text = `¡Bienvenido a ${localName}, ${client.nombre}! Ya registramos tu llegada y avisamos a ${barberName}${stationLabel}. ${paymentNote} Toma asiento un momento, enseguida te llamamos por tu nombre.`;

  await sendJanethAppNotification({
    db,
    client,
    message: text,
    actionType: 'kiosco_checkin',
    reservationId,
  });
}

export async function notifyClientDigitalReceiptInApp(params: {
  db: Firestore;
  client: Client;
  localName: string;
  barberName: string;
  items: { nombre: string; cantidad: number; subtotal: number }[];
  totalPaid: number;
  tipAmount: number;
  paymentMethodLabel: string;
  stampsAdded?: number;
  currentStamps?: number;
  targetStamps?: number;
  coinsEarned?: number;
  saleId: string;
  reservationId?: string;
}) {
  const {
    db,
    client,
    localName,
    barberName,
    items,
    totalPaid,
    tipAmount,
    paymentMethodLabel,
    stampsAdded = 0,
    currentStamps = 0,
    targetStamps = 9,
    coinsEarned = 0,
    saleId,
    reservationId,
  } = params;

  const hasApp = isClientWithApp(client);
  const itemsSummary = items
    .map((i) => `• ${i.cantidad}x ${i.nombre} ($${formatMoney(i.subtotal)})`)
    .join('\n');

  const tipLine = tipAmount > 0 ? `\nPropina para ${barberName}: $${formatMoney(tipAmount)} MXN` : '';
  const loyaltyLine = hasApp
    ? `\n\nPase Alfa: ${stampsAdded > 0 ? `+${stampsAdded} sello acreditado (${currentStamps}/${targetStamps})` : `Sellos actuales: ${currentStamps}/${targetStamps}`}${coinsEarned > 0 ? ` • +${coinsEarned} AlfaCoins abonados` : ''}.`
    : `\n\nDescarga la App Móvil VATOS ALFA e inicia sesión con tu número para activar tu Pase Alfa, acumular sellos para cortes gratis y recibir AlfaCoins.`;

  const text =
    `Comprobante Digital VATOS ALFA — ${localName}\n` +
    `Folio: #${saleId.slice(0, 8).toUpperCase()}\n` +
    `Atendido por: ${barberName}\n\n` +
    `${itemsSummary}\n` +
    `Total servicio/productos: $${formatMoney(totalPaid)} MXN` +
    `${tipLine}\n` +
    `Método: ${paymentMethodLabel}` +
    `${loyaltyLine}\n\n` +
    `¿Algo por mejorar en tu corte? Cuentas con garantía directa escribiéndome por este chat.`;

  await sendJanethAppNotification({
    db,
    client,
    message: text,
    actionType: 'digital_receipt',
    saleId,
    reservationId,
  });
}

export async function notifyClientNoShowAntiFraudInApp(params: {
  db: Firestore;
  client: Client;
  localName: string;
  barberName: string;
  horaInicio: string;
  reasonLabel: 'No asistió' | 'Cancelada';
  reservationId: string;
}) {
  const { db, client, localName, barberName, horaInicio, reasonLabel, reservationId } = params;
  const text =
    `Hola ${client.nombre}, se acaba de registrar tu cita de las ${horaInicio} hrs con ${barberName} en ${localName} como "${reasonLabel}".\n\n` +
    `Por control de calidad: si en realidad SÍ asististe y recibiste tu servicio en sucursal, respóndeme "SÍ ASISTÍ" aquí mismo en el chat de la App y te regalaremos tu próximo corte de cortesía.`;

  await sendJanethAppNotification({
    db,
    client,
    message: text,
    actionType: 'antifraud_noshow_verification',
    reservationId,
    tags: ['auditoria_inasistencia'],
  });
}

export async function escalateKioskHelpToCentral(params: {
  db: Firestore;
  localName: string;
  localId: string;
  visitorName: string;
  visitorPhone: string;
  topic: string;
}) {
  const { db, localName, localId, visitorName, visitorPhone, topic } = params;
  const cleanPhone = String(visitorPhone || '').replace(/\D/g, '').slice(-10);
  const convId = cleanPhone.length === 10 ? cleanPhone : `kiosco_${localId}_${Date.now().toString().slice(-6)}`;

  const convRef = doc(db, 'conversaciones', convId);
  const alertText = `[Solicitud desde Kiosco ${localName}] ${visitorName || 'Cliente en sucursal'} (${cleanPhone || 'Sin teléfono'}): ${topic}`;

  await setDoc(
    convRef,
    cleanFirestoreObject({
      cliente_nombre: visitorName || `Visitante Kiosco (${localName})`,
      cliente_telefono: cleanPhone || '',
      canal: 'app',
      ultimo_mensaje: alertText.slice(0, 220),
      fecha_ultimo_mensaje: serverTimestamp(),
      updated_at: serverTimestamp(),
      modo_atencion: 'requiere_atencion',
      requiere_atencion_humana: true,
      mensajes_no_leidos: increment(1),
      etiquetas: arrayUnion('ayuda_kiosco'),
    }),
    { merge: true }
  );

  const msgRef = doc(collection(db, 'conversaciones', convId, 'mensajes'));
  await setDoc(msgRef, {
    id: msgRef.id,
    conversation_id: convId,
    de: 'sistema',
    texto: alertText,
    timestamp: serverTimestamp(),
    tipo: 'sistema',
    estado: 'enviado',
    metadata: {
      action_type: 'kiosco_help_request',
      local_id: localId,
      local_name: localName,
    },
  });

  await logAuditAction({
    action: 'SOLICITUD_AYUDA_KIOSCO',
    details: alertText,
    userId: 'kiosco',
    userName: visitorName || 'Cliente en Kiosco',
    userRole: 'Kiosco',
    severity: 'info',
    localId,
  });
}

// ============================================================================
// 3. IDENTIFICACIÓN DE CLIENTES POR QR DE LA APP O TELÉFONO
// ============================================================================

export async function resolveClientFromQrOrInput(params: {
  db: Firestore;
  rawInput: string;
  clientsCache?: Client[];
}): Promise<{
  client: Client | null;
  parsedPhone?: string;
  isAppQrVerified?: boolean;
  detectedBenefit?: {
    folio: string;
    benefitId: string;
    benefitTitle: string;
    signature?: string;
  } | null;
  error?: string;
}> {
  const { db, rawInput, clientsCache = [] } = params;
  const raw = String(rawInput || '').trim();
  if (!raw) return { client: null, error: 'Ingresa tu número o escanea tu código QR.' };

  let clientIdToSearch = '';
  let phoneToSearch = '';
  let clientNumberToSearch = '';
  let isAppQrVerified = false;
  let detectedFolio = '';
  let detectedBenefit: {
    folio: string;
    benefitId: string;
    benefitTitle: string;
    signature?: string;
  } | null = null;

  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') {
      clientIdToSearch = String(parsed.clientId || parsed.id || '').trim();
      phoneToSearch = String(parsed.phone || parsed.clientPhone || parsed.telefono || '').trim();
      if (parsed.type === 'VATOS_ALFA_CLIENT_PASS' || parsed.type === 'VATOS_ALFA_BENEFIT') {
        isAppQrVerified = true;
      }
      if (parsed.folio) {
        detectedFolio = String(parsed.folio).trim().toUpperCase();
      }
    }
  } catch {
    const clean = raw.trim();
    const cleanUpper = clean.toUpperCase();

    if (cleanUpper.startsWith('VA:P:')) {
      isAppQrVerified = true;
      const rest = clean.slice(5).trim();
      const parts = rest.split(':');
      clientIdToSearch = (parts[0] || '').trim();
      if (parts[1] && /^\d{10}$/.test(parts[1].replace(/\D/g, '').slice(-10))) {
        phoneToSearch = parts[1].replace(/\D/g, '').slice(-10);
      }
    } else if (cleanUpper.startsWith('VA:T:')) {
      phoneToSearch = clean.slice(5).replace(/\D/g, '').slice(-10);
    } else if (clean.startsWith('VA:B:')) {
      const parts = clean.split(':');
      const bId = parts[2] || 'beneficio_alfa';
      clientIdToSearch = (parts[3] || '').trim();
      detectedFolio = (parts[4] || '').trim().toUpperCase();
      const bSig = (parts[5] || '').trim();
      if (bSig && clientIdToSearch && detectedFolio) {
        const yearNow = new Date().getFullYear();
        const sigValid = await verifyBenefitSignatureServer(
          clientIdToSearch,
          detectedFolio,
          bId,
          yearNow,
          bSig,
          'beneficio_alfa'
        ).catch(() => false);
        if (!sigValid) {
          return {
            client: null,
            error: 'La firma criptográfica del código QR no es válida. Pide al cliente refrescar su App.',
          };
        }
        isAppQrVerified = true;
      }
      if (bId && bId !== 'saldo_pase_alfa' && bId !== 'pase_alfa') {
        detectedBenefit = {
          folio: detectedFolio || `VA-BNF-${Date.now().toString().slice(-6)}`,
          benefitId: bId,
          benefitTitle:
            bId === 'decimo_corte'
              ? '10.° Corte Gratis'
              : bId === 'regalo_cumpleanos'
                ? 'Regalo de Cumpleaños'
                : 'Beneficio Pase Alfa',
          signature: bSig,
        };
      }
    } else if (cleanUpper.startsWith('VA:F:')) {
      detectedFolio = cleanUpper.slice(5).trim();
    } else if (
      cleanUpper.startsWith('VA-PASE-') ||
      cleanUpper.startsWith('VA-CORTE-') ||
      cleanUpper.startsWith('VA-CUMPLE-') ||
      cleanUpper.startsWith('VA-JUNTOS-') ||
      cleanUpper.startsWith('VA-REF-') ||
      cleanUpper.startsWith('VA-BNF-')
    ) {
      detectedFolio = cleanUpper;
    } else {
      const digitsOnly = clean.replace(/\D/g, '');
      if (digitsOnly.length >= 10) {
        phoneToSearch = digitsOnly.slice(-10);
      } else if (/^\d{1,5}$/.test(clean)) {
        clientNumberToSearch = clean;
      } else if (clean.length >= 15 && !clean.includes(' ')) {
        clientIdToSearch = clean;
      }
    }
  }

  // Hidratar y verificar folios oficiales desde `canjes_beneficios`
  if (detectedFolio) {
    try {
      const canjeSnap = await getDoc(doc(db, 'canjes_beneficios', detectedFolio));
      if (canjeSnap.exists()) {
        const cData = canjeSnap.data();
        if (cData.estado === 'canjeado') {
          return {
            client: null,
            error: `El folio ${detectedFolio} ya fue utilizado anteriormente.`,
          };
        }
        if (cData.estado === 'cancelado_por_cita_cancelada') {
          return {
            client: null,
            error: `El folio ${detectedFolio} fue invalidado al cancelarse su cita asociada.`,
          };
        }
        if (cData.expiraEn) {
          const expDate = cData.expiraEn?.toDate
            ? cData.expiraEn.toDate()
            : new Date(cData.expiraEn);
          if (!isNaN(expDate.getTime()) && expDate < new Date()) {
            return {
              client: null,
              error: `El código temporal ${detectedFolio} expiró. Abre nuevamente tu App para generar uno vigente.`,
            };
          }
        }
        if (cData.clienteId && cData.signature) {
          const folioYear = cData.creadoEn?.toDate
            ? cData.creadoEn.toDate().getFullYear()
            : new Date().getFullYear();
          const expectedBenefitId = String(
            cData.benefitId ||
              (detectedFolio.startsWith('VA-PASE-')
                ? 'pase_alfa'
                : detectedFolio.startsWith('VA-CORTE-')
                  ? 'decimo_corte'
                  : detectedFolio.startsWith('VA-CUMPLE-')
                    ? 'regalo_cumpleanos'
                    : 'beneficio_alfa')
          );
          const isSigValid = await verifyBenefitSignatureServer(
            String(cData.clienteId),
            detectedFolio,
            expectedBenefitId,
            folioYear,
            String(cData.signature),
            detectedFolio.startsWith('VA-PASE-') ? 'pase_alfa' : 'beneficio_alfa'
          ).catch(() => false);

          if (!isSigValid) {
            return {
              client: null,
              error: `La firma del folio ${detectedFolio} no es válida. Solicita un nuevo código desde la App.`,
            };
          }

          isAppQrVerified = true;
          clientIdToSearch = clientIdToSearch || String(cData.clienteId);
          const bId = String(cData.benefitId || '');
          if (
            !detectedFolio.startsWith('VA-PASE-') &&
            bId !== 'pase_alfa' &&
            bId !== 'saldo_pase_alfa'
          ) {
            detectedBenefit = {
              folio: detectedFolio,
              benefitId:
                bId ||
                (detectedFolio.startsWith('VA-CORTE-')
                  ? 'decimo_corte'
                  : detectedFolio.startsWith('VA-CUMPLE-')
                    ? 'regalo_cumpleanos'
                    : 'beneficio_alfa'),
              benefitTitle:
                String(cData.benefitTitle || '') ||
                (detectedFolio.startsWith('VA-CORTE-') ? '10.° Corte Gratis' : 'Beneficio Pase Alfa'),
              signature: String(cData.signature || ''),
            };
          }
        }
      } else if (
        detectedFolio.startsWith('VA-PASE-') ||
        detectedFolio.startsWith('VA-CORTE-') ||
        detectedFolio.startsWith('VA-CUMPLE-')
      ) {
        return {
          client: null,
          error: `No se encontró el código ${detectedFolio} activo. Abre tu QR en la App VATOS ALFA e intenta de nuevo.`,
        };
      }
    } catch (err) {
      console.warn('Error verificando folio en Kiosco:', err);
    }
  }

  // 1. Buscar rápido en caché en memoria si está disponible
  if (clientsCache.length > 0) {
    if (clientIdToSearch) {
      const foundById = clientsCache.find((c) => c.id === clientIdToSearch);
      if (foundById) {
        return {
          client: foundById,
          parsedPhone: foundById.telefono,
          isAppQrVerified,
          detectedBenefit,
        };
      }
    }
    if (phoneToSearch) {
      const cleanTarget = phoneToSearch.replace(/\D/g, '').slice(-10);
      const foundByPhone = clientsCache.find(
        (c) => String(c.telefono || '').replace(/\D/g, '').slice(-10) === cleanTarget
      );
      if (foundByPhone) {
        return {
          client: foundByPhone,
          parsedPhone: cleanTarget,
          isAppQrVerified,
          detectedBenefit,
        };
      }
    }
    if (clientNumberToSearch) {
      const foundByNum = clientsCache.find(
        (c) => String(c.numero_cliente || '') === clientNumberToSearch
      );
      if (foundByNum) {
        return {
          client: foundByNum,
          parsedPhone: foundByNum.telefono,
          isAppQrVerified,
          detectedBenefit,
        };
      }
    }
  }

  // 2. Respaldo directo en Firestore
  if (clientIdToSearch) {
    const snap = await getDoc(doc(db, 'clientes', clientIdToSearch));
    if (snap.exists()) {
      const cl = { id: snap.id, ...snap.data() } as Client;
      return {
        client: cl,
        parsedPhone: cl.telefono,
        isAppQrVerified,
        detectedBenefit,
      };
    }
  }

  if (phoneToSearch) {
    const cleanPhone = phoneToSearch.replace(/\D/g, '').slice(-10);
    const q1 = query(collection(db, 'clientes'), where('telefono', '==', cleanPhone));
    const snap1 = await getDocs(q1);
    if (!snap1.empty) {
      const cl = { id: snap1.docs[0].id, ...snap1.docs[0].data() } as Client;
      return { client: cl, parsedPhone: cleanPhone, isAppQrVerified, detectedBenefit };
    }
    const q2 = query(collection(db, 'clientes'), where('telefono', '==', `+52${cleanPhone}`));
    const snap2 = await getDocs(q2);
    if (!snap2.empty) {
      const cl = { id: snap2.docs[0].id, ...snap2.docs[0].data() } as Client;
      return { client: cl, parsedPhone: cleanPhone, isAppQrVerified, detectedBenefit };
    }
    return { client: null, parsedPhone: cleanPhone, isAppQrVerified: false };
  }

  return { client: null, error: 'No encontramos un perfil vinculado a ese dato.' };
}

// ============================================================================
// 4. DISPONIBILIDAD EN TIEMPO REAL Y ASIGNACIÓN DE WALK-INS ("SIN CITA")
// ============================================================================

export interface BarberRealtimeAvailability {
  barber: Profesional;
  worksToday: boolean;
  canPerformAllSelected: boolean;
  isCurrentlyInChair: boolean;
  waitingQueueCount: number;
  completedTodayCount: number;
  canFitBeforeClosing: boolean;
  waitMinutes: number;
  earliestStartStr: string;
  estimatedEndStr: string;
  statusLabel: string;
}

export function calculateRealTimeBarberAvailability(params: {
  barbers: Profesional[];
  local: Local | null | undefined;
  selectedServices: Service[];
  todayReservations: Reservation[];
  todayTimeBlocks: TimeBlock[];
  specialJourneys?: any[];
  now?: Date;
}): {
  availabilities: BarberRealtimeAvailability[];
  firstAvailable: BarberRealtimeAvailability | null;
} {
  const {
    barbers,
    local,
    selectedServices,
    todayReservations,
    todayTimeBlocks,
    specialJourneys = [],
    now = new Date(),
  } = params;

  const totalBaseDuration = Math.max(
    15,
    selectedServices.reduce((acc, s) => acc + (Number(s.duration) || 30), 0)
  );
  const nowMins = now.getHours() * 60 + now.getMinutes();
  // Redondear inicio inmediato al próximo múltiplo de 5 min para horarios limpios en agenda
  const roundedNowMins = Math.ceil(nowMins / 5) * 5;

  const availabilities: BarberRealtimeAvailability[] = barbers
    .filter((b) => b.active && !b.deleted)
    .sort((a, b) => (a.order ?? 99) - (b.order ?? 99))
    .map((barber) => {
      // Duración personalizada por profesional si existe
      const durationForBarber =
        selectedServices.length > 0
          ? selectedServices.reduce((acc, s) => {
              const customDur = s.durationPorProfesional?.[barber.id];
              return acc + (Number(customDur ?? s.duration) || 30);
            }, 0)
          : totalBaseDuration;

      const canPerformAllSelected =
        selectedServices.length === 0 ||
        selectedServices.every((s) => {
          const profServices = Array.isArray(barber.services) ? barber.services : [];
          if (profServices.length === 0 && (!s.professionals || s.professionals.length === 0)) {
            return true;
          }
          return (
            profServices.includes(s.id) ||
            (Array.isArray(s.professionals) && s.professionals.includes(barber.id))
          );
        });

      const effSchedule = getEffectiveBarberDaySchedule({
        barber,
        date: now,
        localSchedule: local?.schedule,
        specialJourneys,
      });

      const worksToday = Boolean(effSchedule && effSchedule.enabled);
      if (!worksToday || !canPerformAllSelected) {
        return {
          barber,
          worksToday,
          canPerformAllSelected,
          isCurrentlyInChair: false,
          waitingQueueCount: 0,
          completedTodayCount: 0,
          canFitBeforeClosing: false,
          waitMinutes: 9999,
          earliestStartStr: '--:--',
          estimatedEndStr: '--:--',
          statusLabel: !canPerformAllSelected ? 'No realiza este servicio' : 'Fuera de turno hoy',
        };
      }

      const shiftStartMins = parseTimeToMinutes(effSchedule.start || '10:00');
      const shiftEndMins = parseTimeToMinutes(effSchedule.end || '21:00');

      const barberRes = todayReservations.filter((r) => r.barbero_id === barber.id);
      const completedTodayCount = barberRes.filter((r) => r.estado === 'Asiste').length;
      const isCurrentlyInChair = barberRes.some((r) => r.estado === 'En atención');
      const waitingQueueCount = barberRes.filter((r) => r.estado === 'En espera').length;

      // Construir intervalos ocupados reales (excluyendo canceladas, inasistencias y cortes ya terminados 'Asiste')
      const busyIntervals: { start: number; end: number }[] = [];

      // Descansos (breaks) del horario del barbero
      if (Array.isArray(effSchedule.breaks)) {
        effSchedule.breaks.forEach((brk: any) => {
          const bs = parseTimeToMinutes(brk.start);
          const be = parseTimeToMinutes(brk.end);
          if (bs < be) busyIntervals.push({ start: bs, end: be });
        });
      }

      // Bloqueos de horario activos en agenda
      todayTimeBlocks
        .filter((tb) => tb.barbero_id === barber.id && tb.type !== 'available')
        .forEach((tb) => {
          const bs = parseTimeToMinutes(tb.hora_inicio);
          const be = parseTimeToMinutes(tb.hora_fin);
          if (bs < be) busyIntervals.push({ start: bs, end: be });
        });

      // Reservas activas de hoy
      barberRes.forEach((r) => {
        const st = String(r.estado || '').toLowerCase();
        if (
          st === 'cancelado' ||
          st === 'cancelada' ||
          st === 'no asiste' ||
          st === 'asiste'
        ) {
          return;
        }
        let rs = parseTimeToMinutes(r.hora_inicio);
        let re = parseTimeToMinutes(r.hora_fin);
        if (re <= rs) re = rs + 30;

        // Si está actualmente en sillón y ya se pasó un poco de su hora_fin estimada, dar margen mínimo de 8 min desde ahora
        if (r.estado === 'En atención' && re <= nowMins) {
          re = nowMins + 8;
        }
        // Si un cliente está 'En espera' de un turno que empezaba hace unos minutos y aún no pasa, empujar su ventana desde ahora
        if (r.estado === 'En espera' && re <= nowMins) {
          const dur = Math.max(20, re - rs);
          rs = nowMins;
          re = nowMins + dur;
        }

        if (re > nowMins) {
          busyIntervals.push({ start: rs, end: re });
        }
      });

      busyIntervals.sort((a, b) => a.start - b.start);

      // Buscar el primer hueco continuo de `durationForBarber` minutos a partir de max(roundedNowMins, shiftStartMins)
      let candidateStart = Math.max(roundedNowMins, shiftStartMins);

      let foundSlot = false;
      while (candidateStart + durationForBarber <= shiftEndMins) {
        const candidateEnd = candidateStart + durationForBarber;
        const overlapping = busyIntervals.find(
          (iv) => candidateStart < iv.end && candidateEnd > iv.start
        );
        if (!overlapping) {
          foundSlot = true;
          break;
        }
        // Saltar al final del bloqueo/cita con redondeo a 5 min
        candidateStart = Math.ceil(overlapping.end / 5) * 5;
      }

      if (!foundSlot) {
        return {
          barber,
          worksToday: true,
          canPerformAllSelected: true,
          isCurrentlyInChair,
          waitingQueueCount,
          completedTodayCount,
          canFitBeforeClosing: false,
          waitMinutes: 9999,
          earliestStartStr: '--:--',
          estimatedEndStr: '--:--',
          statusLabel: 'Agenda llena hoy',
        };
      }

      const waitMinutes = Math.max(0, candidateStart - nowMins);
      const earliestStartStr = formatMinutesToTime(candidateStart);
      const estimatedEndStr = formatMinutesToTime(candidateStart + durationForBarber);

      const statusLabel =
        waitMinutes <= 5
          ? 'Disponible ahora mismo'
          : `Disponible ~${waitMinutes} min (${earliestStartStr})`;

      return {
        barber,
        worksToday: true,
        canPerformAllSelected: true,
        isCurrentlyInChair,
        waitingQueueCount,
        completedTodayCount,
        canFitBeforeClosing: true,
        waitMinutes,
        earliestStartStr,
        estimatedEndStr,
        statusLabel,
      };
    });

  const eligible = availabilities
    .filter((a) => a.worksToday && a.canPerformAllSelected && a.canFitBeforeClosing)
    .sort((a, b) => {
      if (a.waitMinutes !== b.waitMinutes) return a.waitMinutes - b.waitMinutes;
      if (a.waitingQueueCount !== b.waitingQueueCount) return a.waitingQueueCount - b.waitingQueueCount;
      return a.completedTodayCount - b.completedTodayCount;
    });

  return {
    availabilities,
    firstAvailable: eligible[0] || null,
  };
}

// ============================================================================
// 5. MOTOR TRANSACCIONAL DE COBRO INTELIGENTE (KIOSCO Y ESTACIÓN) + LEALTAD
// ============================================================================

export interface SmartCartItem {
  id: string;
  nombre: string;
  precio: number;
  cantidad: number;
  tipo: 'servicio' | 'producto';
  barbero_id: string;
  duracion?: number;
  presentation_id?: string;
  pagado_en_kiosco?: boolean;
  bloqueado_kiosco?: boolean;
  discountValue?: number;
  discountType?: 'fixed' | 'percentage';
  descuento?: {
    valor: number;
    tipo: 'fixed' | 'monto' | 'percentage' | 'porcentaje';
    monto?: number;
  };
  promoDiscountApplied?: boolean;
  tierDiscountApplied?: boolean;
  tierProductDiscountApplied?: boolean;
  freeCutDiscountApplied?: boolean;
  birthdayDiscountApplied?: boolean;
  addedByBirthdayBenefit?: boolean;
  vipMonthlyCourtesyItem?: boolean;
  referralDiscountApplied?: boolean;
}

export function getSmartCartItemPricing(item: SmartCartItem): {
  gross: number;
  discountValor: number;
  discountTipo: 'fixed' | 'percentage';
  discountMonto: number;
  discountAmount: number;
  discountObj: { tipo: 'fixed' | 'percentage'; valor: number; monto: number } | null;
  net: number;
} {
  const unitPrice = Math.max(0, Number(item.precio) || 0);
  const qty = Math.max(1, Number(item.cantidad) || 1);
  const gross = Math.round(unitPrice * qty * 100) / 100;
  const fallbackVal = Number(item.descuento?.valor) || 0;
  const rawVal = Math.max(0, Number(item.discountValue ?? fallbackVal) || 0);
  const isPct =
    item.discountType === 'percentage' ||
    item.descuento?.tipo === 'percentage' ||
    item.descuento?.tipo === 'porcentaje';
  const tipo: 'fixed' | 'percentage' = isPct ? 'percentage' : 'fixed';
  const rawMonto =
    rawVal <= 0
      ? 0
      : tipo === 'percentage'
        ? (gross * Math.min(100, rawVal)) / 100
        : rawVal;
  const discountMonto = Math.min(gross, Math.round(rawMonto * 100) / 100);
  const net = Math.max(0, Math.round((gross - discountMonto) * 100) / 100);
  return {
    gross,
    discountValor: rawVal,
    discountTipo: tipo,
    discountMonto,
    discountAmount: discountMonto,
    discountObj:
      discountMonto > 0 ? { tipo, valor: rawVal, monto: discountMonto } : null,
    net,
  };
}

export function getSmartCartTotals(items: SmartCartItem[]): {
  grossSubtotal: number;
  totalItemDiscount: number;
  itemDiscountsTotal: number;
  netSubtotal: number;
  netTotal: number;
} {
  let grossSubtotal = 0;
  let totalItemDiscount = 0;
  for (const it of items || []) {
    const p = getSmartCartItemPricing(it);
    grossSubtotal += p.gross;
    totalItemDiscount += p.discountMonto;
  }
  grossSubtotal = Math.round(grossSubtotal * 100) / 100;
  totalItemDiscount = Math.round(totalItemDiscount * 100) / 100;
  const netSubtotal = Math.max(0, Math.round((grossSubtotal - totalItemDiscount) * 100) / 100);
  return {
    grossSubtotal,
    totalItemDiscount,
    itemDiscountsTotal: totalItemDiscount,
    netSubtotal,
    netTotal: netSubtotal,
  };
}

/**
 * Hidrata los ítems de una reserva preservando promociones (-X% o -$), códigos de referido
 * agendados en la App, y descuentos automáticos en productos por Nivel Pase Alfa (Gold 10% / VIP 15%).
 */
export function hydrateSmartCartItemsFromReservation(params: {
  reservation: Reservation | any;
  fallbackBarberId?: string;
  allServices?: Service[];
  tierProductDiscountPct?: number;
}): { items: SmartCartItem[]; initialAppliedBenefit: any | null } {
  const { reservation: res, fallbackBarberId = '', allServices = [], tierProductDiscountPct = 0 } = params;
  if (!res) return { items: [], initialAppliedBenefit: null };

  const resPromoPct = Number(res.descuento_porcentaje || res.descuento_referido_pct || 0);
  const isResReferral = Boolean(res.es_referido_app || res.codigo_referido_aplicado);
  let initialAppliedBenefit: any | null = null;

  if (isResReferral && res.codigo_referido_aplicado) {
    initialAppliedBenefit = {
      folio: res.folio_referido_app || `VA-REF-${String(res.codigo_referido_aplicado).slice(-4)}-${Date.now().toString().slice(-4)}`,
      benefitTitle: 'Invita a un Amigo',
      benefitId: 'invita_amigo',
      isReferralBenefit: true,
      referralCode: res.codigo_referido_aplicado,
      referrerId: res.referido_por_id || undefined,
      referrerName: res.referido_por_nombre || 'Miembro Pase Alfa',
      discount: Number(res.descuento_referido_pct || resPromoPct || 20),
      rewardCoins: Number(res.recompensa_anfitrion_coins || REFERRAL_HOST_REWARD_COINS),
      isReferralBlocked: false,
    };
  } else if (res.promocion_id || res.codigo_promocion || resPromoPct > 0) {
    initialAppliedBenefit = {
      folio: res.codigo_promocion || `PROMO-APP-${String(res.promocion_id || 'ACTIVA').slice(0, 8)}`,
      benefitTitle: res.promocion_titulo || 'Promoción App',
      benefitId: res.promocion_id || 'promo_app',
      isPromoCoupon: true,
      discount: resPromoPct,
    };
  }

  const rawItems = Array.isArray(res.items) ? res.items : [];
  if (rawItems.length === 0) {
    const matchedSvc = allServices.find(
      (s) => s.name?.toLowerCase() === String(res.servicio || '').toLowerCase()
    );
    const grossPrice = Number(res.precio_original || matchedSvc?.price || res.precio || res.total || 0);
    const singleItem: SmartCartItem = {
      id: matchedSvc?.id || 'servicio_cita',
      nombre: res.servicio || 'Servicio de Cita',
      precio: grossPrice,
      cantidad: 1,
      tipo: 'servicio',
      barbero_id: res.barbero_id || fallbackBarberId,
      duracion: Number(res.duracion || matchedSvc?.duration || 30),
      pagado_en_kiosco: res.pago_estado === 'Pagado',
      bloqueado_kiosco: res.pago_estado === 'Pagado',
      ...(resPromoPct > 0
        ? {
            discountValue: resPromoPct,
            discountType: 'percentage' as const,
            ...(isResReferral ? { referralDiscountApplied: true } : { promoDiscountApplied: true }),
          }
        : {}),
    };
    return { items: [singleItem], initialAppliedBenefit };
  }

  const mapped: SmartCartItem[] = rawItems.map((it: any) => {
    const tipo: 'servicio' | 'producto' = it.tipo === 'producto' ? 'producto' : 'servicio';
    const origPrice = Number(it.precio_original || it.precio || 0);
    const explicitPct = Number(
      it.discountType === 'percentage'
        ? it.discountValue
        : (it.descuento_porcentaje || (it.descuento?.tipo === 'percentage' ? it.descuento?.valor : 0) || 0)
    );
    const explicitFixed = Number(
      it.discountType === 'fixed'
        ? it.discountValue
        : (it.descuento?.tipo === 'fixed' ? it.descuento?.monto || it.descuento?.valor : it.descuento_promocion || 0)
    );

    let discountValue = 0;
    let discountType: 'fixed' | 'percentage' = 'fixed';
    let promoDiscountApplied = false;
    let tierDiscountApplied = false;
    let referralDiscountApplied = false;

    if (tipo === 'servicio') {
      if (explicitPct > 0) {
        discountValue = explicitPct;
        discountType = 'percentage';
        if (isResReferral) referralDiscountApplied = true;
        else promoDiscountApplied = true;
      } else if (explicitFixed > 0) {
        discountValue = explicitFixed;
        discountType = 'fixed';
        promoDiscountApplied = true;
      } else if (resPromoPct > 0) {
        discountValue = resPromoPct;
        discountType = 'percentage';
        if (isResReferral) referralDiscountApplied = true;
        else promoDiscountApplied = true;
      }
    } else if (tipo === 'producto') {
      if (explicitPct > 0) {
        discountValue = explicitPct;
        discountType = 'percentage';
        tierDiscountApplied = Boolean(it.tierDiscountApplied);
      } else if (explicitFixed > 0) {
        discountValue = explicitFixed;
        discountType = 'fixed';
      } else if (tierProductDiscountPct > 0) {
        discountValue = tierProductDiscountPct;
        discountType = 'percentage';
        tierDiscountApplied = true;
      }
    }

    return {
      id: it.id || 'item_cita',
      nombre: it.nombre || it.servicio || 'Servicio',
      precio: origPrice,
      cantidad: Math.max(1, Number(it.cantidad) || 1),
      tipo,
      barbero_id: it.barbero_id || res.barbero_id || fallbackBarberId,
      duracion: Number(it.duracion) || 30,
      presentation_id: it.presentation_id,
      pagado_en_kiosco: Boolean(it.pagado_en_kiosco),
      bloqueado_kiosco: Boolean(it.bloqueado_kiosco),
      ...(discountValue > 0 ? { discountValue, discountType } : {}),
      ...(promoDiscountApplied ? { promoDiscountApplied: true } : {}),
      ...(tierDiscountApplied ? { tierDiscountApplied: true } : {}),
      ...(referralDiscountApplied ? { referralDiscountApplied: true } : {}),
    };
  });

  return { items: mapped, initialAppliedBenefit };
}

export async function finalizeSmartSaleLoyalty(params: {
  db: Firestore;
  client: Client;
  cartItems: SmartCartItem[];
  saleTotal: number;
  anticipoPagado?: number;
  walletAmountUsed?: number;
  alfaCoinsUsed?: number;
  alfaCoinsToUse?: number;
  pointsDiscount?: number;
  appliedBenefit?: any | null;
  selectedBirthdayOptionId?: string;
  juntosMinorsCount?: number;
  vipMonthlyCourtesyApplied?: boolean;
  localName?: string;
  saleId: string;
  allServices?: Service[];
}): Promise<{
  stampsAdded: number;
  currentStamps: number;
  targetStamps: number;
  coinsEarned: number;
}> {
  const {
    db,
    client,
    cartItems,
    saleTotal,
    anticipoPagado = 0,
    walletAmountUsed = 0,
    saleId,
    allServices = [],
    localName = 'VATOS ALFA',
  } = params;

  const now = new Date();
  const todayStr = format(now, 'yyyy-MM-dd');
  const currentYearMonth = format(now, 'yyyy-MM');
  const currentYear = now.getFullYear();

  // Idempotency guard: si la venta ya procesó lealtad (ej. doble listener en terminal), no volver a acreditar ni descontar
  let existingSaleData: any = null;
  try {
    const existingSaleSnap = await getDoc(doc(db, 'ventas', saleId));
    if (existingSaleSnap.exists()) {
      existingSaleData = existingSaleSnap.data() || {};
      if (existingSaleData.lealtad_aplicada?.aplicado === true) {
        return {
          stampsAdded: Number(existingSaleData.lealtad_aplicada.sellos_ganados || 0),
          currentStamps: Number(client.cortes_acumulados ?? client.cortesAcumulados ?? 0),
          targetStamps: 9,
          coinsEarned: Number(existingSaleData.lealtad_aplicada.alfa_coins_ganados || 0),
        };
      }
    }
  } catch {
    // Non-fatal
  }

  const effectiveAlfaCoinsUsed = Math.max(
    0,
    Math.round(Number(params.alfaCoinsUsed ?? params.alfaCoinsToUse ?? existingSaleData?.alfacoins_canjeados ?? 0))
  );
  const effectiveAppliedBenefit = params.appliedBenefit ?? existingSaleData?.beneficio_aplicado_meta ?? null;
  const effectiveVipCourtesyApplied = Boolean(
    params.vipMonthlyCourtesyApplied ?? existingSaleData?.cortesia_vip_mensual_aplicada ?? false
  );
  const effectiveBirthdayOptionId =
    params.selectedBirthdayOptionId ||
    effectiveAppliedBenefit?.birthdayOptionId ||
    existingSaleData?.birthday_option_id ||
    '';
  const effectiveJuntosMinorsCount = Math.max(
    0,
    Number(params.juntosMinorsCount ?? effectiveAppliedBenefit?.minorsCount ?? 0)
  );

  let targetStampsConfig = 9;
  let nivelesConfig: any = null;
  let coinsMult = 1;
  let coinsConfig = { ...DEFAULT_COINS_CONFIG };
  let decimaConfig = { ...DEFAULT_DECIMA_CONFIG };
  let referralConfig = { ...DEFAULT_REFERRAL_CONFIG };
  let cumpleanosConfig = { ...DEFAULT_CUMPLEANOS_CONFIG };
  let juntosConfig = { ...DEFAULT_JUNTOS_CONFIG };

  try {
    const paseSnap = await getDoc(doc(db, 'configuracion', 'pase_alfa'));
    if (paseSnap.exists()) {
      const pData = paseSnap.data();
      const sReq = Number(pData.sellosRequeridos || 10);
      targetStampsConfig = sReq === 10 ? 9 : Math.max(1, sReq);
      nivelesConfig = pData.niveles_config || null;
      const rawCoinsCfg = pData.coins_config || pData.alfa_coins_config;
      if (rawCoinsCfg) {
        coinsConfig = { ...DEFAULT_COINS_CONFIG, ...rawCoinsCfg };
      }
      if (pData.decima_config) {
        decimaConfig = { ...DEFAULT_DECIMA_CONFIG, ...pData.decima_config };
      }
      if (pData.referral_config) {
        referralConfig = { ...DEFAULT_REFERRAL_CONFIG, ...pData.referral_config };
      }
      if (pData.cumpleanos_config) {
        cumpleanosConfig = { ...DEFAULT_CUMPLEANOS_CONFIG, ...pData.cumpleanos_config };
      }
      if (pData.juntos_config) {
        juntosConfig = { ...DEFAULT_JUNTOS_CONFIG, ...pData.juntos_config };
      }
      if (pData.multiplicador_coins_config) {
        const multEval = evaluateActiveCoinsMultiplier(pData.multiplicador_coins_config, now);
        coinsMult = multEval.multiplier || 1;
      }
    }
  } catch {
    // Default values
  }

  const currentHaircutPrice = getCurrentHaircutPrice(allServices) || 140;
  const realMoneySpent = Math.max(
    0,
    Math.round((saleTotal + Number(anticipoPagado || 0) + Number(walletAmountUsed || 0)) * 100) / 100
  );
  const hasServiceInCart = cartItems.some((it) => it.tipo === 'servicio');

  const freshClientSnap = await getDoc(doc(db, 'clientes', client.id)).catch(() => null);
  const freshClient = freshClientSnap?.exists()
    ? ({ id: freshClientSnap.id, ...freshClientSnap.data() } as Client)
    : client;
  const hasApp = Boolean(isClientWithApp(freshClient) || isClientWithApp(client));

  const isFreeCutRedemption = Boolean(
    effectiveAppliedBenefit?.benefitId === 'decimo_corte' ||
      effectiveAppliedBenefit?.benefitId === 'corte_gratis' ||
      String(effectiveAppliedBenefit?.folio || '').startsWith('VA-CORTE')
  );
  const freeCutCountsAsVisit = decimaConfig.contar_como_visita_nivel === true;
  const alreadyCountedToday = (freshClient as any).ultima_visita_fecha === todayStr;
  const visitDelta =
    (!isFreeCutRedemption || freeCutCountsAsVisit) &&
    (realMoneySpent > 0 || isFreeCutRedemption) &&
    hasServiceInCart &&
    !alreadyCountedToday
      ? 1
      : 0;

  const prevEvaluated = evaluateClientAlfaTier(freshClient, nivelesConfig, {
    forceEvaluateWhenPaused: true,
  });
  const nextEvaluated = evaluateClientAlfaTier(freshClient, nivelesConfig, {
    overrideVisits: prevEvaluated.visitasHistoricas + visitDelta,
    overrideSpend: Math.round((prevEvaluated.consumoHistorico + realMoneySpent) * 100) / 100,
    forceEvaluateWhenPaused: true,
  });

  const currStamps = Number(freshClient.cortes_acumulados ?? freshClient.cortesAcumulados ?? 0);
  let nextStamps = currStamps;
  let stampsAdded = 0;
  let pointsEarned = 0;

  const loyaltySnapshot: SaleLoyaltySnapshot = {
    aplicado: true,
    cliente_id: freshClient.id,
    fecha_dia: todayStr,
    consumo_real_sumado: realMoneySpent,
    visita_asistida_sumada: visitDelta,
    prev_ultima_visita_fecha: String((freshClient as any).ultima_visita_fecha || ''),
    visita_elegible_sumada: 0,
    alfa_coins_ganados: 0,
    alfa_coins_canjeados: effectiveAlfaCoinsUsed,
    multiplicador_aplicado: coinsMult,
    sellos_ganados: 0,
    corte_gratis_canjeado: isFreeCutRedemption,
    prev_cortes_acumulados: currStamps,
    prev_corte_gratis_disponible: Boolean((freshClient as any).corte_gratis_disponible),
    prev_ultimo_sello_fecha: String((freshClient as any).ultimo_sello_fecha ?? ''),
    prev_nivel: prevEvaluated.tierName,
    new_nivel: nextEvaluated.tierName,
    beneficio_folio: effectiveAppliedBenefit?.folio || undefined,
    beneficio_id: effectiveAppliedBenefit?.benefitId || effectiveAppliedBenefit?.id || undefined,
    ...(Number(walletAmountUsed || 0) > 0 ? { monedero_usado: Number(walletAmountUsed) } : {}),
  };

  const clientUpdatePayload: Record<string, any> = {};

  if (hasApp && nextEvaluated.tierName && nextEvaluated.tierName !== 'Sin Nivel') {
    clientUpdatePayload.nivel = nextEvaluated.tierName;
  }

  if (realMoneySpent > 0) {
    clientUpdatePayload.consumo_total = increment(realMoneySpent);
    clientUpdatePayload.gasto_total = increment(realMoneySpent);
    clientUpdatePayload.consumoTotal = increment(realMoneySpent);
    clientUpdatePayload.ultima_visita = Timestamp.now();
    clientUpdatePayload.ultima_visita_fecha = todayStr;
    if (hasApp) {
      clientUpdatePayload.consumo_pase_alfa = increment(realMoneySpent);
    }
  }

  if (visitDelta > 0) {
    clientUpdatePayload.citas_asistidas = increment(1);
    clientUpdatePayload.citasAsistidas = increment(1);
    clientUpdatePayload.visitas_totales = increment(1);
    clientUpdatePayload.ultima_visita = Timestamp.now();
    clientUpdatePayload.ultima_visita_fecha = todayStr;
    if (hasApp) {
      clientUpdatePayload.visitas_pase_alfa = increment(1);
    }
  }

  if (hasApp) {
    const coinsPerPeso =
      coinsConfig.activo !== false ? Math.max(0, Number(coinsConfig.coins_por_peso ?? 1)) : 0;
    pointsEarned =
      realMoneySpent > 0 && coinsPerPeso > 0
        ? Math.floor(realMoneySpent * coinsPerPeso) * coinsMult
        : 0;
    const deltaCoins = pointsEarned - effectiveAlfaCoinsUsed;
    loyaltySnapshot.alfa_coins_ganados = pointsEarned;
    loyaltySnapshot.alfa_coins_canjeados = effectiveAlfaCoinsUsed;

    if (pointsEarned > 0 || effectiveAlfaCoinsUsed > 0) {
      clientUpdatePayload.puntos = increment(deltaCoins);
      clientUpdatePayload.alfaCoins = increment(deltaCoins);
      clientUpdatePayload.alfa_coins = increment(deltaCoins);
      clientUpdatePayload.puntosLealtad = increment(deltaCoins);
      clientUpdatePayload.puntos_lealtad = increment(deltaCoins);
    }

    const effectiveStampMinPrice =
      decimaConfig.consumo_sello_tipo === 'monto_fijo' && Number(decimaConfig.consumo_sello_monto || 0) > 0
        ? Number(decimaConfig.consumo_sello_monto)
        : currentHaircutPrice;

    const stampEval = evaluatePaseAlfaStampsForSale({
      client: freshClient,
      hasAppDownloaded: true,
      cart: cartItems,
      realMoneySpent,
      currentHaircutPrice: effectiveStampMinPrice,
      targetStamps: targetStampsConfig,
      todayStr,
      appliedBenefit: effectiveAppliedBenefit,
    });

    stampsAdded = isFreeCutRedemption ? 0 : stampEval.stampsToAward;
    loyaltySnapshot.sellos_ganados = stampsAdded;

    if (isFreeCutRedemption) {
      // Si el cliente canjeó su 10.° corte gratis y además pagó otro corte (ej. de su hijo) en el mismo ticket:
      const extraStampsAfterFreeCut = Math.max(0, (stampEval.qualifyingServiceUnits || 0) - 1);
      const canAwardExtraSameTicket =
        extraStampsAfterFreeCut > 0 &&
        !stampEval.alreadyStampedToday &&
        realMoneySpent + 0.01 >= effectiveStampMinPrice * extraStampsAfterFreeCut;
      nextStamps = canAwardExtraSameTicket ? Math.min(targetStampsConfig, extraStampsAfterFreeCut) : 0;
      stampsAdded = nextStamps;
      loyaltySnapshot.sellos_ganados = nextStamps;
      clientUpdatePayload.cortes_acumulados = nextStamps;
      clientUpdatePayload.cortesAcumulados = nextStamps;
      clientUpdatePayload.corte_gratis_disponible = nextStamps >= targetStampsConfig;
      clientUpdatePayload.corteGratisDisponible = nextStamps >= targetStampsConfig;
      clientUpdatePayload.ultimo_sello_fecha = nextStamps > 0 ? todayStr : ((freshClient as any).ultimo_sello_fecha ?? '');
    } else if (stampsAdded > 0) {
      nextStamps = Math.min(targetStampsConfig, currStamps + stampsAdded);
      clientUpdatePayload.cortes_acumulados = nextStamps;
      clientUpdatePayload.cortesAcumulados = nextStamps;
      clientUpdatePayload.corte_gratis_disponible = nextStamps >= targetStampsConfig;
      clientUpdatePayload.corteGratisDisponible = nextStamps >= targetStampsConfig;
      clientUpdatePayload.ultimo_sello_fecha = todayStr;
      clientUpdatePayload.visitas_elegibles_historicas = increment(1);
      loyaltySnapshot.visita_elegible_sumada = 1;
    } else {
      if (
        stampEval.qualifyingServiceUnits > 0 &&
        !stampEval.alreadyStampedToday &&
        realMoneySpent + 0.01 >= stampEval.minServicePrice
      ) {
        clientUpdatePayload.visitas_elegibles_historicas = increment(1);
        loyaltySnapshot.visita_elegible_sumada = 1;
      }
      clientUpdatePayload.ultimo_sello_fecha = (freshClient as any).ultimo_sello_fecha ?? '';
    }

    const didLevelUp = Boolean(
      nivelesConfig?.activo !== false &&
        nextEvaluated.tierId !== prevEvaluated.tierId &&
        (nextEvaluated.tierId === 'gold' || nextEvaluated.tierId === 'vip')
    );

    if (stampsAdded > 0 || pointsEarned > 0 || didLevelUp) {
      const prevCoins = Number(
        freshClient.alfaCoins ??
          freshClient.alfa_coins ??
          freshClient.puntos_lealtad ??
          freshClient.puntosLealtad ??
          freshClient.puntos ??
          0
      );
      const newCoinsTotal = Math.max(0, prevCoins + pointsEarned - effectiveAlfaCoinsUsed);
      const rewardId = `reward_${Date.now()}`;
      loyaltySnapshot.recompensa_pendiente_id = rewardId;
      clientUpdatePayload.recompensa_pendiente = {
        id: rewardId,
        sello_agregado: stampsAdded > 0,
        sellos_ganados: stampsAdded,
        sellos_anteriores: isFreeCutRedemption ? 0 : currStamps,
        sellos_actuales: nextStamps,
        meta_sellos: targetStampsConfig,
        corte_gratis_desbloqueado: nextStamps >= targetStampsConfig,
        coins_ganadas: pointsEarned,
        multiplicador_aplicado: coinsMult,
        coins_anteriores: Math.max(0, prevCoins - effectiveAlfaCoinsUsed),
        coins_actuales: newCoinsTotal,
        nivel_ascendido: didLevelUp,
        nivel_anterior: prevEvaluated.tierName,
        nivel_nuevo: nextEvaluated.tierName,
        nivel_nuevo_id: nextEvaluated.tierId,
        fecha: new Date().toISOString(),
      };
    }
  }

  // 1. Actualizar perfil del cliente de forma atómica si canjea AlfaCoins o 10.° Corte Gratis
  if (Object.keys(clientUpdatePayload).length > 0) {
    const clientRef = doc(db, 'clientes', freshClient.id);
    if (effectiveAlfaCoinsUsed > 0 || isFreeCutRedemption) {
      await runTransaction(db, async (tx) => {
        const snap = await tx.get(clientRef);
        if (!snap.exists()) return;
        const cData = snap.data() || {};
        if (effectiveAlfaCoinsUsed > 0) {
          const liveCoins = Number(
            cData.alfaCoins ??
              cData.alfa_coins ??
              cData.puntosLealtad ??
              cData.puntos_lealtad ??
              cData.puntos ??
              0
          );
          if (liveCoins < effectiveAlfaCoinsUsed) {
            throw new Error(
              `Saldo insuficiente de Alfa Coins (${liveCoins} disponibles vs ${effectiveAlfaCoinsUsed} solicitados).`
            );
          }
        }
        tx.update(clientRef, clientUpdatePayload);
      }).catch((err) => {
        console.warn('Error atómico actualizando lealtad en Smart Branch:', err);
      });
    } else {
      await updateDoc(clientRef, clientUpdatePayload).catch((err) => {
        console.warn('Error actualizando lealtad en Smart Branch:', err);
      });
    }
  }

  // 2. Cortesía Mensual Alfa Black VIP (1 Barba Express gratis por mes calendario)
  if (
    effectiveVipCourtesyApplied &&
    cartItems.some((it) => it.vipMonthlyCourtesyItem) &&
    prevEvaluated.tierId === 'vip' &&
    freshClient.id
  ) {
    try {
      const vipFolio = `VA-VIP-MES-${currentYearMonth}-${freshClient.id}`;
      const vipDocRef = doc(db, 'canjes_beneficios', vipFolio);
      const clientVipRef = doc(db, 'clientes', freshClient.id);
      const prevVipMonth = String((freshClient as any)?.ultimo_canje_cortesia_vip_mes || '');

      await runTransaction(db, async (tx) => {
        const [cSnap, vSnap] = await Promise.all([tx.get(clientVipRef), tx.get(vipDocRef)]);
        const cData = cSnap.exists() ? cSnap.data() || {} : {};
        const vData = vSnap.exists() ? vSnap.data() || {} : null;
        if (
          String(cData.ultimo_canje_cortesia_vip_mes || '') === currentYearMonth ||
          (vData && String(vData.estado || '') !== 'cancelado')
        ) {
          return;
        }
        tx.set(
          vipDocRef,
          {
            folio: vipFolio,
            benefitId: 'cortesia_vip_mensual',
            benefitTitle: 'Cortesía Mensual Alfa Black VIP (1 Barba Express Gratis)',
            estado: 'canjeado',
            utilizado_en_venta: true,
            pagado: true,
            clienteId: freshClient.id,
            cliente_id: freshClient.id,
            clienteNombre: `${freshClient.nombre || ''} ${freshClient.apellido || ''}`.trim(),
            mes: currentYearMonth,
            ventaId: saleId,
            fecha_aplicacion: Timestamp.now(),
          },
          { merge: true }
        );
        tx.update(clientVipRef, {
          ultimo_canje_cortesia_vip_mes: currentYearMonth,
          ultimo_canje_cortesia_vip_folio: vipFolio,
          fecha_ultimo_canje_cortesia_vip: Timestamp.now(),
        });
      });

      loyaltySnapshot.is_vip_monthly_courtesy_applied = true;
      loyaltySnapshot.vip_monthly_courtesy_month = currentYearMonth;
      loyaltySnapshot.vip_monthly_courtesy_folio = vipFolio;
      loyaltySnapshot.prev_ultimo_canje_cortesia_vip_mes = prevVipMonth;
    } catch (vipErr) {
      console.warn('Error registrando cortesía VIP mensual en Smart Branch:', vipErr);
    }
  }

  // 3. Juntos es Mejor (+400 Alfa Coins por participante)
  if (effectiveAppliedBenefit?.isJuntosBenefit && freshClient.id) {
    try {
      const effPrice =
        juntosConfig.consumo_minimo_tipo === 'monto_fijo'
          ? Number(juntosConfig.consumo_minimo_monto) || currentHaircutPrice
          : currentHaircutPrice;
      const juntosCoins = Number(juntosConfig.coins_por_persona) || JUNTOS_REWARD_COINS_PER_PERSON;
      const mode = effectiveAppliedBenefit.juntosMode || 'minors';
      const companionsList = Array.isArray(effectiveAppliedBenefit.companions)
        ? effectiveAppliedBenefit.companions
        : [];
      const servicesCountInCart = cartItems.reduce(
        (acc, it) => acc + (it.tipo === 'servicio' ? Number(it.cantidad || 1) : 0),
        0
      );
      const countMinors = mode === 'minors' ? Math.max(1, effectiveJuntosMinorsCount || 1) : 0;
      const participantsInTicket =
        mode === 'minors'
          ? 1 + countMinors
          : mode === 'companions_single_ticket'
            ? 1 + Math.max(1, companionsList.length)
            : 1;
      const reqMin = Math.round(effPrice * participantsInTicket * 100) / 100;
      const isMet = realMoneySpent >= reqMin && servicesCountInCart >= participantsInTicket;

      loyaltySnapshot.is_juntos_applied = true;
      loyaltySnapshot.juntos_mode = mode;
      loyaltySnapshot.prev_ultimo_canje_juntos_fecha = String(
        (freshClient as any).ultimo_canje_juntos_fecha || ''
      );

      const creditJuntosBonus = async (memberId: string, bonusAmount: number, mergeCurrent: boolean) => {
        const cRef = doc(db, 'clientes', memberId);
        const cSnap = await getDoc(cRef);
        const cData: any = cSnap.exists() ? cSnap.data() || {} : {};
        const prevCoins = Number(
          cData.alfaCoins ?? cData.alfa_coins ?? cData.puntos_lealtad ?? cData.puntosLealtad ?? cData.puntos ?? 0
        );
        const memberStamps = Number(cData.cortes_acumulados ?? cData.cortesAcumulados ?? 0);
        const nowIso = new Date().toISOString();
        const nextReward =
          mergeCurrent &&
          cData.recompensa_pendiente &&
          cData.recompensa_pendiente.id === loyaltySnapshot.recompensa_pendiente_id
            ? {
                ...cData.recompensa_pendiente,
                coins_ganadas: Number(cData.recompensa_pendiente.coins_ganadas || 0) + bonusAmount,
                coins_actuales: Number(cData.recompensa_pendiente.coins_actuales || prevCoins) + bonusAmount,
                juntos_bonus_coins: bonusAmount,
                fecha: nowIso,
              }
            : {
                id: `reward_juntos_${Date.now()}_${memberId.slice(-4)}`,
                tipo_recompensa: 'juntos_es_mejor',
                sello_agregado: false,
                sellos_ganados: 0,
                sellos_anteriores: memberStamps,
                sellos_actuales: memberStamps,
                meta_sellos: targetStampsConfig,
                corte_gratis_desbloqueado: Boolean(cData.corte_gratis_disponible),
                coins_ganadas: bonusAmount,
                coins_anteriores: prevCoins,
                coins_actuales: prevCoins + bonusAmount,
                fecha: nowIso,
              };
        await updateDoc(cRef, {
          puntos: increment(bonusAmount),
          alfaCoins: increment(bonusAmount),
          alfa_coins: increment(bonusAmount),
          puntosLealtad: increment(bonusAmount),
          puntos_lealtad: increment(bonusAmount),
          ultimo_canje_juntos_fecha: todayStr,
          recompensa_pendiente: nextReward,
        });
      };

      const companionsAwardedForSnapshot: { id: string; coins: number; folio?: string }[] = [];
      let totalBonusCredited = 0;

      if (isMet) {
        if (mode === 'companions_single_ticket' && companionsList.length > 0) {
          await creditJuntosBonus(freshClient.id, juntosCoins, true);
          totalBonusCredited += juntosCoins;
          loyaltySnapshot.juntos_titular_coins_awarded = juntosCoins;
          for (const comp of companionsList) {
            if (comp?.id && comp.id !== freshClient.id) {
              await creditJuntosBonus(comp.id, juntosCoins, false);
              totalBonusCredited += juntosCoins;
              companionsAwardedForSnapshot.push({
                id: comp.id,
                coins: juntosCoins,
                folio: comp.folio || undefined,
              });
              if (comp.folio) {
                await setDoc(
                  doc(db, 'canjes_beneficios', comp.folio),
                  {
                    folio: comp.folio,
                    benefitId: 'juntos_es_mejor',
                    benefitTitle: 'JUNTOS ES MEJOR',
                    estado: 'canjeado',
                    utilizado_en_venta: true,
                    pagado: true,
                    fecha_aplicacion: Timestamp.now(),
                    canjeadoEn: Timestamp.now(),
                    fechaCanje: Timestamp.now(),
                    fecha_canje_dia: todayStr,
                    fechaStr: todayStr,
                    anio: currentYear,
                    clienteId: comp.id,
                    clienteNombre: comp.name || '',
                    isJuntosBenefit: true,
                    juntosMode: 'companions_single_ticket',
                    sucursal: localName,
                    ventaId: saleId,
                    rewardCoins: juntosCoins,
                    recompensaAcreditada: true,
                  },
                  { merge: true }
                );
              }
            }
          }
          if (companionsAwardedForSnapshot.length > 0) {
            loyaltySnapshot.juntos_companions_awarded = companionsAwardedForSnapshot;
          }
        } else {
          const bonusCoins = mode === 'minors' ? juntosCoins * (1 + countMinors) : juntosCoins;
          await creditJuntosBonus(freshClient.id, bonusCoins, true);
          totalBonusCredited = bonusCoins;
          loyaltySnapshot.juntos_titular_coins_awarded = bonusCoins;
        }
      }

      const folio = effectiveAppliedBenefit.folio || `VA-JUNTOS-${Date.now().toString().slice(-6)}`;
      loyaltySnapshot.beneficio_folio = folio;
      await setDoc(
        doc(db, 'canjes_beneficios', folio),
        {
          folio,
          benefitId: 'juntos_es_mejor',
          benefitTitle: 'JUNTOS ES MEJOR',
          estado: 'canjeado',
          utilizado_en_venta: true,
          pagado: isMet,
          fecha_aplicacion: Timestamp.now(),
          canjeadoEn: Timestamp.now(),
          fechaCanje: Timestamp.now(),
          fecha_canje_dia: todayStr,
          fechaStr: todayStr,
          anio: currentYear,
          sucursal: localName,
          ventaId: saleId,
          clienteId: freshClient.id,
          clienteNombre: `${freshClient.nombre || ''} ${freshClient.apellido || ''}`.trim(),
          totalVenta: saleTotal,
          isJuntosBenefit: true,
          juntosMode: mode,
          minorsCount: countMinors,
          companionsCount: companionsList.length,
          rewardCoins: loyaltySnapshot.juntos_titular_coins_awarded ?? totalBonusCredited,
          recompensaAcreditada: isMet,
        },
        { merge: true }
      );
    } catch (jErr) {
      console.warn('Error procesando Juntos es Mejor en Smart Branch:', jErr);
    }
  }

  // 4. Cumpleaños, 10.° Corte Gratis e Invita a un Amigo (canjes_beneficios + +500 AlfaCoins al anfitrión)
  if (
    effectiveAppliedBenefit?.folio &&
    !effectiveAppliedBenefit?.isReferralBlocked &&
    !effectiveAppliedBenefit?.isJuntosBenefit &&
    !effectiveAppliedBenefit?.isBlocked &&
    !effectiveAppliedBenefit?.isPromoCoupon
  ) {
    try {
      const isBirthdayApplied = Boolean(
        effectiveAppliedBenefit.isBirthdayBenefit ||
          effectiveAppliedBenefit.benefitId === 'regalo_cumpleanos' ||
          String(effectiveAppliedBenefit.folio || '').includes('CUMPLE') ||
          String(effectiveAppliedBenefit.benefitTitle || '').toLowerCase().includes('cumple')
      );
      const clientFullName = `${freshClient.nombre || ''} ${freshClient.apellido || ''}`.trim();
      const grossSubtotal = getSmartCartTotals(cartItems).grossSubtotal;
      const dynamicRefDiscountPct = Math.max(
        1,
        Math.min(100, Number(referralConfig.descuento_amigo_pct ?? REFERRAL_DISCOUNT_PERCENT))
      );
      const dynamicRefHostCoins = Math.max(
        0,
        Number(referralConfig.recompensa_anfitrion_coins ?? REFERRAL_HOST_REWARD_COINS)
      );
      const refMinBase =
        referralConfig.consumo_minimo_tipo === 'monto_fijo'
          ? Math.max(1, Number(referralConfig.consumo_minimo_monto) || currentHaircutPrice)
          : currentHaircutPrice;

      const referralEval = evaluateReferralPurchaseEligibility({
        subtotal: grossSubtotal,
        realMoneyPaid: realMoneySpent,
        currentHaircutPrice: refMinBase,
        cart: cartItems,
        discountPercent: dynamicRefDiscountPct,
      });

      const isEligibleReferralReward =
        Boolean(effectiveAppliedBenefit.isReferralBenefit) &&
        Boolean(effectiveAppliedBenefit.referrerId) &&
        effectiveAppliedBenefit.referrerId !== freshClient.id &&
        referralEval.isEligible;

      const bdayTierId = ((prevEvaluated.tierId || 'member') as 'member' | 'gold' | 'vip');
      const bdayOpts = isBirthdayApplied ? resolveClientBirthdayGifts(bdayTierId, cumpleanosConfig) : [];
      const selectedBirthdayOpt = isBirthdayApplied
        ? bdayOpts.find((o) => o.id === effectiveBirthdayOptionId) || bdayOpts[0] || null
        : null;

      loyaltySnapshot.beneficio_folio = effectiveAppliedBenefit.folio;
      loyaltySnapshot.is_birthday_applied = isBirthdayApplied;
      if (isBirthdayApplied) {
        loyaltySnapshot.cumpleanos_anio_marcado = currentYear;
        if (selectedBirthdayOpt) {
          loyaltySnapshot.birthday_option_id = selectedBirthdayOpt.id;
          loyaltySnapshot.birthday_option_title = selectedBirthdayOpt.titulo;
        }
      }
      if (effectiveAppliedBenefit.isReferralBenefit) {
        loyaltySnapshot.is_referral_applied = true;
        loyaltySnapshot.referrer_id = effectiveAppliedBenefit.referrerId || undefined;
        loyaltySnapshot.referrer_coins_awarded = isEligibleReferralReward ? dynamicRefHostCoins : 0;
      }

      const benefitFolioRef = doc(db, 'canjes_beneficios', effectiveAppliedBenefit.folio);
      const birthdayClientRef = isBirthdayApplied ? doc(db, 'clientes', freshClient.id) : null;

      const awardedBdayCoins = await runTransaction(db, async (tx) => {
        const [folioSnap, bdayClientSnap] = await Promise.all([
          tx.get(benefitFolioRef),
          birthdayClientRef ? tx.get(birthdayClientRef) : Promise.resolve(null),
        ]);
        if (
          folioSnap.exists() &&
          folioSnap.data()?.estado === 'canjeado' &&
          folioSnap.data()?.utilizado_en_venta === true
        ) {
          return 0;
        }
        const prevCredited = Number(folioSnap.exists() ? folioSnap.data()?.coins_acreditadas || 0 : 0);
        const bdayCoinsToAward =
          isBirthdayApplied &&
          hasApp &&
          selectedBirthdayOpt?.tipo === 'alfa_coins' &&
          prevCredited <= 0
            ? Math.max(0, Math.round(Number(selectedBirthdayOpt.coinsCantidad || 0)))
            : 0;

        tx.set(
          benefitFolioRef,
          {
            folio: effectiveAppliedBenefit.folio,
            benefitId: isBirthdayApplied
              ? 'regalo_cumpleanos'
              : effectiveAppliedBenefit.benefitId || 'beneficio_alfa',
            benefitTitle: effectiveAppliedBenefit.benefitTitle || 'Beneficio Pase Alfa',
            estado: 'canjeado',
            anio: currentYear,
            utilizado_en_venta: true,
            pagado: true,
            ventaId: saleId,
            canjeadoEn: Timestamp.now(),
            fechaCanje: Timestamp.now(),
            fecha_aplicacion: Timestamp.now(),
            clienteId: freshClient.id,
            clienteNombre: clientFullName || null,
            totalVenta: saleTotal,
            sucursal: localName,
            ...(isBirthdayApplied
              ? {
                  isBirthdayBenefit: true,
                  tierId: bdayTierId,
                  ...(selectedBirthdayOpt
                    ? {
                        benefitOptionId: selectedBirthdayOpt.id,
                        benefitOptionTitle: selectedBirthdayOpt.titulo,
                        benefitOptionType: selectedBirthdayOpt.tipo,
                      }
                    : {}),
                  coins_acreditadas: bdayCoinsToAward > 0 ? bdayCoinsToAward : prevCredited,
                }
              : {}),
            ...(effectiveAppliedBenefit.isReferralBenefit
              ? {
                  isReferralBenefit: true,
                  referralCode: effectiveAppliedBenefit.referralCode || null,
                  referrerId: effectiveAppliedBenefit.referrerId || null,
                  referrerName: effectiveAppliedBenefit.referrerName || null,
                  discountPercentApplied: dynamicRefDiscountPct,
                  haircutPriceApplied: referralEval.requiredGrossService,
                  requiredMinNetPaid: referralEval.requiredNetPaid,
                  rewardCoins: isEligibleReferralReward ? dynamicRefHostCoins : 0,
                  recompensaAcreditada: isEligibleReferralReward,
                }
              : {}),
          },
          { merge: true }
        );

        if (isBirthdayApplied && birthdayClientRef) {
          const bdayUpdate: Record<string, any> = {
            ultimo_canje_cumpleanos_anio: currentYear,
            ultimo_canje_cumpleanos_folio: effectiveAppliedBenefit.folio,
            fecha_ultimo_canje_cumpleanos: Timestamp.now(),
            actualizado_en: Timestamp.now(),
          };
          if (bdayCoinsToAward > 0 && bdayClientSnap?.exists()) {
            const cData: any = bdayClientSnap.data() || {};
            const prevCoins = Number(
              cData.alfaCoins ?? cData.alfa_coins ?? cData.puntos_lealtad ?? cData.puntosLealtad ?? cData.puntos ?? 0
            );
            const existingPending = cData.recompensa_pendiente;
            const mergeSame = Boolean(
              existingPending &&
                loyaltySnapshot.recompensa_pendiente_id &&
                existingPending.id === loyaltySnapshot.recompensa_pendiente_id
            );
            bdayUpdate.puntos = increment(bdayCoinsToAward);
            bdayUpdate.alfaCoins = increment(bdayCoinsToAward);
            bdayUpdate.alfa_coins = increment(bdayCoinsToAward);
            bdayUpdate.puntosLealtad = increment(bdayCoinsToAward);
            bdayUpdate.puntos_lealtad = increment(bdayCoinsToAward);
            bdayUpdate.recompensa_pendiente = mergeSame
              ? {
                  ...existingPending,
                  coins_ganadas: Number(existingPending.coins_ganadas || 0) + bdayCoinsToAward,
                  coins_actuales: Number(existingPending.coins_actuales || prevCoins) + bdayCoinsToAward,
                  cumpleanos_coins: bdayCoinsToAward,
                  fecha: new Date().toISOString(),
                }
              : {
                  id: `reward_bday_${Date.now()}`,
                  tipo_recompensa: 'cumpleanos',
                  sello_agregado: false,
                  sellos_ganados: 0,
                  sellos_anteriores: nextStamps,
                  sellos_actuales: nextStamps,
                  meta_sellos: targetStampsConfig,
                  corte_gratis_desbloqueado: nextStamps >= targetStampsConfig,
                  coins_ganadas: bdayCoinsToAward,
                  coins_anteriores: prevCoins,
                  coins_actuales: prevCoins + bdayCoinsToAward,
                  fecha: new Date().toISOString(),
                };
          }
          tx.update(birthdayClientRef, bdayUpdate);
        }

        return bdayCoinsToAward;
      });

      if (awardedBdayCoins > 0) {
        loyaltySnapshot.birthday_coins_awarded = awardedBdayCoins;
        pointsEarned += awardedBdayCoins;
      }

      if (effectiveAppliedBenefit.isReferralBenefit && freshClient.id) {
        await updateDoc(doc(db, 'clientes', freshClient.id), {
          beneficio_referido_usado: true,
          referido_por_id: effectiveAppliedBenefit.referrerId || null,
          referido_por_nombre: effectiveAppliedBenefit.referrerName || null,
          codigo_referido_usado: effectiveAppliedBenefit.referralCode || effectiveAppliedBenefit.folio || null,
          fecha_canje_referido: Timestamp.now(),
        }).catch(() => {});
      }

      if (isEligibleReferralReward && effectiveAppliedBenefit.referrerId) {
        const referrerRef = doc(db, 'clientes', effectiveAppliedBenefit.referrerId);
        const referrerSnap = await getDoc(referrerRef);
        const hostData: any = referrerSnap.exists() ? referrerSnap.data() || {} : {};
        const prevHostCoins = Number(
          hostData.alfaCoins ??
            hostData.alfa_coins ??
            hostData.puntos_lealtad ??
            hostData.puntosLealtad ??
            hostData.puntos ??
            0
        );
        const hostCurrStamps = Number(hostData.cortes_acumulados ?? hostData.cortesAcumulados ?? 0);
        const refRewardId = `reward_ref_${Date.now()}`;
        loyaltySnapshot.referrer_recompensa_pendiente_id = refRewardId;
        const existingHostPending = hostData.recompensa_pendiente;
        const mergedFriendNames =
          existingHostPending?.amigo_referido_nombre && clientFullName
            ? `${existingHostPending.amigo_referido_nombre}, ${clientFullName}`
            : clientFullName || existingHostPending?.amigo_referido_nombre || '';

        await updateDoc(referrerRef, {
          puntos: increment(dynamicRefHostCoins),
          alfaCoins: increment(dynamicRefHostCoins),
          alfa_coins: increment(dynamicRefHostCoins),
          puntosLealtad: increment(dynamicRefHostCoins),
          puntos_lealtad: increment(dynamicRefHostCoins),
          amigos_referidos: increment(1),
          recompensa_pendiente: existingHostPending
            ? {
                ...existingHostPending,
                id: refRewardId,
                tipo_recompensa: existingHostPending.tipo_recompensa || 'referido',
                ...(mergedFriendNames ? { amigo_referido_nombre: mergedFriendNames } : {}),
                coins_ganadas: Number(existingHostPending.coins_ganadas || 0) + dynamicRefHostCoins,
                coins_anteriores: Number(existingHostPending.coins_anteriores ?? prevHostCoins),
                coins_actuales: prevHostCoins + dynamicRefHostCoins,
                fecha: new Date().toISOString(),
              }
            : {
                id: refRewardId,
                tipo_recompensa: 'referido',
                ...(clientFullName ? { amigo_referido_nombre: clientFullName } : {}),
                sello_agregado: false,
                sellos_ganados: 0,
                sellos_anteriores: hostCurrStamps,
                sellos_actuales: hostCurrStamps,
                meta_sellos: targetStampsConfig,
                corte_gratis_desbloqueado: Boolean(hostData.corte_gratis_disponible),
                coins_ganadas: dynamicRefHostCoins,
                coins_anteriores: prevHostCoins,
                coins_actuales: prevHostCoins + dynamicRefHostCoins,
                fecha: new Date().toISOString(),
              },
        }).catch(() => {});
      }
    } catch (bErr) {
      console.warn('Error registrando canje de beneficio en Smart Branch:', bErr);
    }
  }

  await updateDoc(doc(db, 'ventas', saleId), {
    lealtad_aplicada: cleanFirestoreObject(loyaltySnapshot),
    ...(effectiveAppliedBenefit
      ? {
          beneficio_aplicado: {
            id: effectiveAppliedBenefit.benefitId || effectiveAppliedBenefit.id || 'beneficio_alfa',
            titulo: effectiveAppliedBenefit.benefitTitle || 'Beneficio Pase Alfa',
            folio: effectiveAppliedBenefit.folio || null,
          },
          beneficio_folio: effectiveAppliedBenefit.folio || null,
        }
      : {}),
  }).catch(() => {});

  return {
    stampsAdded,
    currentStamps: nextStamps,
    targetStamps: targetStampsConfig,
    coinsEarned: pointsEarned,
  };
}

export async function createSmartSaleRecord(params: {
  db: Firestore;
  local: Local;
  client: Client;
  cartItems: SmartCartItem[];
  fullReservationItems?: SmartCartItem[];
  paymentMethod: 'efectivo' | 'tarjeta' | 'mercadopago' | 'transferencia' | 'monedero' | 'alfacoins' | 'cortesia';
  pagoEstadoInitial: 'Pagado' | 'Pendiente';
  origin: 'kiosco' | 'estacion';
  tipAmount: number;
  tipMethod?: 'efectivo' | 'tarjeta' | 'mercadopago' | 'transferencia' | 'monedero';
  anticipoPagado?: number;
  walletAmountUsed?: number;
  alfaCoinsToUse?: number;
  pointsDiscount?: number;
  appliedBenefit?: any | null;
  vipMonthlyCourtesyApplied?: boolean;
  selectedBirthdayOptionId?: string;
  reservationId?: string;
  collectedByBarber?: Profesional | null;
  staffUserId?: string;
  staffUserName?: string;
  isComplementaryExtraSale?: boolean;
  allServices?: Service[];
}): Promise<{ saleId: string; netAmountCharged: number; cashRetainedByBarber: number }> {
  const {
    db,
    local,
    client,
    cartItems,
    fullReservationItems,
    paymentMethod,
    pagoEstadoInitial,
    origin,
    tipAmount = 0,
    tipMethod,
    anticipoPagado = 0,
    walletAmountUsed = 0,
    alfaCoinsToUse = 0,
    pointsDiscount = 0,
    appliedBenefit = null,
    vipMonthlyCourtesyApplied = false,
    selectedBirthdayOptionId = '',
    reservationId,
    collectedByBarber = null,
    staffUserId = 'smart_branch',
    staffUserName = 'Sucursal Automatizada',
    isComplementaryExtraSale = false,
    allServices = [],
  } = params;

  const { grossSubtotal: subtotal, totalItemDiscount, netSubtotal } = getSmartCartTotals(cartItems);
  const cleanPointsDiscount = Math.max(0, Math.round(Number(pointsDiscount || 0) * 100) / 100);
  const cleanCoinsRedeemed = Math.max(0, Math.round(Number(alfaCoinsToUse || 0)));
  const cleanWalletUsed = Math.max(0, Math.round(Number(walletAmountUsed || 0) * 100) / 100);
  const netAmountCharged = Math.max(
    0,
    Math.round((netSubtotal - Number(anticipoPagado || 0) - cleanPointsDiscount - cleanWalletUsed) * 100) / 100
  );
  const cleanTip = Math.max(0, Math.round(Number(tipAmount || 0) * 100) / 100);
  const effectiveTipMethod =
    tipMethod || (paymentMethod === 'alfacoins' || paymentMethod === 'cortesia' ? 'efectivo' : paymentMethod);

  // Regla de Caja Individual por Barbero:
  // Si un barbero cobra EFECTIVO en su estación, ese importe real en efectivo queda retenido en su caja individual
  // para descontarse automáticamente en su liquidación semanal de comisiones.
  const isBarberCashCollection =
    origin === 'estacion' && paymentMethod === 'efectivo' && Boolean(collectedByBarber?.id) && netAmountCharged > 0;
  const cashRetainedByBarber = isBarberCashCollection ? netAmountCharged : 0;
  const isCashTipKeptDirectlyByBarber =
    origin === 'estacion' && effectiveTipMethod === 'efectivo' && cleanTip > 0;

  const currentHaircutPrice = getCurrentHaircutPrice(allServices) || 140;

  // Buscar anticipo previo no absorbido si aplica
  let unabsorbedDepositSaleId: string | null = null;
  if (reservationId && !isComplementaryExtraSale && Number(anticipoPagado) > 0) {
    try {
      const qDep = query(collection(db, 'ventas'), where('reservationId', '==', reservationId));
      const depSnap = await getDocs(qDep);
      for (const sDoc of depSnap.docs) {
        const d = sDoc.data();
        if (
          (d.tipo_venta === 'anticipo' || sDoc.id.startsWith('deposit_') || d.pago_estado === 'deposit_paid') &&
          !d.absorbed_in_sale_id &&
          d.pago_estado !== 'Pendiente'
        ) {
          unabsorbedDepositSaleId = sDoc.id;
          break;
        }
      }
    } catch {
      // Non-fatal
    }
  }

  const saleDocRef = doc(collection(db, 'ventas'));
  const saleId = saleDocRef.id;

  await runTransaction(db, async (transaction) => {
    // 1. Validar stock de productos (All Reads Before Writes)
    const productQuantities = new Map<string, number>();
    const productRefsMap = new Map<string, DocumentReference>();
    const productItemMap = new Map<string, SmartCartItem>();

    for (const item of cartItems) {
      if (item.tipo === 'producto') {
        productQuantities.set(item.id, (productQuantities.get(item.id) || 0) + item.cantidad);
        if (!productRefsMap.has(item.id)) {
          productRefsMap.set(item.id, doc(db, 'productos', item.id));
          productItemMap.set(item.id, item);
        }
      }
    }

    const uniqueProductIds = Array.from(productQuantities.keys());
    const productDocs = await Promise.all(
      uniqueProductIds.map((id) => transaction.get(productRefsMap.get(id)!))
    );

    let depositDocSnap: any = null;
    const depositDocRef = unabsorbedDepositSaleId ? doc(db, 'ventas', unabsorbedDepositSaleId) : null;
    if (depositDocRef) {
      depositDocSnap = await transaction.get(depositDocRef);
    }

    const needsClientRead = (cleanWalletUsed > 0 || cleanCoinsRedeemed > 0) && Boolean(client?.id);
    const clientRef = needsClientRead ? doc(db, 'clientes', client.id) : null;
    const clientSnap = clientRef ? await transaction.get(clientRef) : null;
    let prevWalletBalance = 0;

    if (cleanWalletUsed > 0) {
      if (!clientSnap || !clientSnap.exists()) {
        throw new Error('No se encontró el perfil del cliente para usar Saldo Pase Alfa.');
      }
      prevWalletBalance = getClientWalletBalance(clientSnap.data());
      if (prevWalletBalance + 0.01 < cleanWalletUsed) {
        throw new Error(
          `Saldo Pase Alfa insuficiente (Disponible: $${prevWalletBalance.toFixed(2)} MXN, requerido: $${cleanWalletUsed.toFixed(2)} MXN).`
        );
      }
    }

    if (cleanCoinsRedeemed > 0) {
      if (!clientSnap || !clientSnap.exists()) {
        throw new Error('No se encontró el perfil del cliente para canjear Alfa Coins.');
      }
      const cData = clientSnap.data() || {};
      const liveCoins = Number(
        cData.alfaCoins ?? cData.alfa_coins ?? cData.puntosLealtad ?? cData.puntos_lealtad ?? cData.puntos ?? 0
      );
      if (liveCoins < cleanCoinsRedeemed) {
        throw new Error(
          `Saldo insuficiente de Alfa Coins (Disponibles: ${liveCoins}, solicitados: ${cleanCoinsRedeemed}).`
        );
      }
    }

    // 2. Descontar stock y registrar movimientos
    const clientFullName = `${client.nombre || ''} ${client.apellido || ''}`.trim() || 'Cliente';
    for (let i = 0; i < productDocs.length; i++) {
      const pDoc = productDocs[i];
      const pId = uniqueProductIds[i];
      const qtyNeeded = productQuantities.get(pId)!;
      const itemInfo = productItemMap.get(pId)!;
      const pRef = productRefsMap.get(pId)!;

      if (!pDoc.exists()) {
        throw new Error(`El producto "${itemInfo.nombre}" no existe en inventario.`);
      }
      const pData = pDoc.data() as Product;
      const currentStock = Number(pData.stock || 0);
      const newStock = currentStock - qtyNeeded;
      if (newStock < 0) {
        throw new Error(`Stock insuficiente para "${itemInfo.nombre}" (Disponible: ${currentStock}).`);
      }

      transaction.update(pRef, { stock: newStock });

      const movRef = doc(collection(db, 'movimientos_inventario'));
      transaction.set(movRef, {
        date: Timestamp.now(),
        local_id: local.id,
        product_id: pId,
        presentation_id: pData.presentation_id || 'default',
        from: currentStock,
        to: newStock,
        cause: 'Venta',
        staff_id: collectedByBarber?.id || staffUserId,
        comment: `Venta (${origin === 'kiosco' ? 'Kiosco' : 'Estación'}) a ${clientFullName}`,
        product_name: pData.nombre,
        staff_name: collectedByBarber?.name || staffUserName,
        local_name: local.name,
        concepto: `Registrar venta: ${clientFullName}`,
      });
    }

    // 3. Construir items de venta preservando descuentos y banderas de cortesías del Club
    const itemsToSave = cartItems.map((item) => {
      const pricing = getSmartCartItemPricing(item);
      return {
        id: item.id,
        nombre: item.nombre,
        tipo: item.tipo,
        barbero_id: item.barbero_id,
        precio: Number(item.precio) || 0,
        precio_unitario: Number(item.precio) || 0,
        cantidad: Math.max(1, Number(item.cantidad) || 1),
        subtotal: pricing.gross,
        descuento: {
          valor: pricing.discountValor,
          tipo: pricing.discountTipo,
          monto: pricing.discountMonto,
        },
        ...(item.freeCutDiscountApplied ? { freeCutDiscountApplied: true } : {}),
        ...(item.birthdayDiscountApplied ? { birthdayDiscountApplied: true } : {}),
        ...(item.vipMonthlyCourtesyItem ? { vipMonthlyCourtesyItem: true } : {}),
        ...(item.tierDiscountApplied ? { tierDiscountApplied: true } : {}),
        ...(item.promoDiscountApplied ? { promoDiscountApplied: true } : {}),
        ...(item.referralDiscountApplied ? { referralDiscountApplied: true } : {}),
        commissionPaid: false,
      };
    });

    const uniqueBarbers = Array.from(new Set(itemsToSave.map((i) => i.barbero_id).filter(Boolean)));
    const propinaDetalles =
      cleanTip > 0 && uniqueBarbers.length > 0
        ? uniqueBarbers.map((bId) => ({
            barbero_id: bId,
            monto: Math.round((cleanTip / uniqueBarbers.length) * 100) / 100,
          }))
        : [];

    const shouldDeductWalletNow = cleanWalletUsed > 0 && pagoEstadoInitial === 'Pagado' && Boolean(clientRef);
    if (shouldDeductWalletNow && clientRef) {
      const nextWallet = Math.max(0, Math.round((prevWalletBalance - cleanWalletUsed) * 100) / 100);
      transaction.update(clientRef, {
        saldo_monedero: nextWallet,
        saldoMonedero: nextWallet,
        saldo_pase_alfa: nextWallet,
      });
      const movSpendRef = doc(db, 'movimientos_monedero', `mov_spend_${saleId}`);
      transaction.set(movSpendRef, {
        id: `mov_spend_${saleId}`,
        cliente_id: client.id,
        cliente_nombre: clientFullName,
        tipo: origin === 'kiosco' ? 'pago_kiosco' : 'pago_estacion',
        es_abono: false,
        monto: cleanWalletUsed,
        saldo_anterior: prevWalletBalance,
        saldo_nuevo: nextWallet,
        metodo_pago: 'monedero',
        referencia_id: saleId,
        local_id: local.id,
        concepto:
          origin === 'kiosco'
            ? `Pago en Kiosco con Saldo Pase Alfa (${local.name})`
            : `Pago en Estación con Saldo Pase Alfa (${collectedByBarber?.name || local.name})`,
        creado_por_id: collectedByBarber?.userId || staffUserId,
        creado_por_nombre:
          origin === 'kiosco'
            ? `Kiosco (${local.name})`
            : `Estación — ${collectedByBarber?.name || staffUserName}`,
        fecha: Timestamp.now(),
      });
    }

    const effectiveMetodoPago =
      cleanWalletUsed > 0 && netAmountCharged > 0
        ? 'combinado'
        : cleanWalletUsed > 0 && netAmountCharged === 0
          ? 'monedero'
          : netAmountCharged === 0 && cleanPointsDiscount > 0
            ? 'alfacoins'
            : netAmountCharged === 0 && totalItemDiscount > 0
              ? 'cortesia'
              : paymentMethod;

    const salePayload: Record<string, any> = {
      cliente_id: client.id,
      cliente_nombre: clientFullName,
      local_id: local.id,
      metodo_pago: effectiveMetodoPago,
      items: itemsToSave,
      subtotal,
      descuento: { valor: totalItemDiscount, tipo: 'fixed', monto: totalItemDiscount },
      descuento_alfacoins: cleanPointsDiscount,
      alfacoins_canjeados: cleanCoinsRedeemed,
      ...(appliedBenefit
        ? {
            beneficio_aplicado: {
              id: appliedBenefit.benefitId || appliedBenefit.id || 'beneficio_alfa',
              titulo: appliedBenefit.benefitTitle || 'Beneficio Pase Alfa',
              folio: appliedBenefit.folio || null,
            },
            beneficio_folio: appliedBenefit.folio || null,
            beneficio_aplicado_meta: appliedBenefit,
            ...(appliedBenefit.isPromoCoupon && appliedBenefit.folio
              ? { codigo_promocion: appliedBenefit.folio, descuento_promocion: totalItemDiscount }
              : {}),
          }
        : {}),
      ...(vipMonthlyCourtesyApplied ? { cortesia_vip_mensual_aplicada: true } : {}),
      ...(selectedBirthdayOptionId ? { birthday_option_id: selectedBirthdayOptionId } : {}),
      ...(cleanWalletUsed > 0
        ? {
            pago_monedero: cleanWalletUsed,
            monedero_descontado: shouldDeductWalletNow,
            detalle_pago_combinado: {
              efectivo: paymentMethod === 'efectivo' ? netAmountCharged : 0,
              tarjeta: paymentMethod === 'mercadopago' || paymentMethod === 'tarjeta' ? netAmountCharged : 0,
              transferencia: paymentMethod === 'transferencia' ? netAmountCharged : 0,
              pagos_en_linea: 0,
              monedero: cleanWalletUsed,
            },
          }
        : {}),
      tarifa_corte_aplicada: currentHaircutPrice,
      // Ecuación invariante unificada con POS (new-sale-sheet.tsx) y webhooks:
      // total = netSubtotal (subtotal - descuentos por ítem, SIN restar descuento_alfacoins aquí para evitar doble resta en webhooks/stats)
      total: Math.max(0, Math.round(netSubtotal * 100) / 100),
      monto_pagado_real: netAmountCharged,
      anticipoPagado: isComplementaryExtraSale ? 0 : Number(anticipoPagado || 0),
      saldo_pendiente: 0,
      propina: cleanTip,
      propina_metodo: effectiveTipMethod,
      ...(propinaDetalles.length > 0 ? { propina_detalles: propinaDetalles } : {}),
      ...(isCashTipKeptDirectlyByBarber
        ? {
            tipPaid: true,
            tipsPaidTo: uniqueBarbers,
          }
        : {}),
      pago_estado: pagoEstadoInitial,
      tipo_venta: isComplementaryExtraSale ? 'extra_estacion' : 'directa',
      fecha_hora_venta: serverTimestamp(),
      creado_en: Timestamp.now(),
      creado_por_id: collectedByBarber?.userId || staffUserId,
      creado_por_nombre:
        origin === 'kiosco'
          ? `Kiosco (${local.name})`
          : `Estación — ${collectedByBarber?.name || staffUserName}`,
      modalidad_sucursal: 'sin_recepcionista',
      origen_cobro: origin,
      ...(collectedByBarber
        ? {
            cobrado_por_barbero_id: collectedByBarber.id,
            cobrado_por_barbero_nombre: collectedByBarber.name,
          }
        : {}),
      efectivo_retenido_barbero: pagoEstadoInitial === 'Pagado' ? cashRetainedByBarber : 0,
      efectivo_descontado_en_comision: false,
      ...(reservationId ? { reservationId } : {}),
      ...(depositDocSnap?.exists() ? { deposit_sale_id: depositDocRef!.id } : {}),
    };

    transaction.set(saleDocRef, cleanFirestoreObject(salePayload));

    // Absorber anticipo previo si ya quedó pagada la liquidación
    if (depositDocSnap?.exists() && pagoEstadoInitial === 'Pagado') {
      transaction.update(depositDocRef!, {
        absorbed_in_sale_id: saleId,
        final_sale_id: saleId,
      });
    }

    // 4. Si ya nace Pagado (ej. Efectivo / Transferencia / Monedero / Cortesía), actualizar la reserva en la misma transacción
    if (reservationId && pagoEstadoInitial === 'Pagado') {
      const resRef = doc(db, 'reservas', reservationId);
      const effectiveResItems = (fullReservationItems || cartItems).map((it) => {
        const pricing = getSmartCartItemPricing(it);
        return {
          id: it.id,
          nombre: it.nombre,
          servicio: it.nombre,
          tipo: it.tipo,
          barbero_id: it.barbero_id,
          precio: Number(it.precio) || 0,
          precio_original: Number(it.precio) || 0,
          subtotal: pricing.net,
          ...(pricing.discountValor > 0
            ? {
                discountValue: pricing.discountValor,
                discountType: pricing.discountTipo,
                descuento_promocion: pricing.discountMonto,
              }
            : {}),
          duracion: Number(it.duracion) || 0,
          cantidad: Math.max(1, Number(it.cantidad) || 1),
          pagado_en_kiosco: origin === 'kiosco' ? true : Boolean(it.pagado_en_kiosco),
          bloqueado_kiosco: true,
        };
      });
      const fullResTotal = Math.round(
        effectiveResItems.reduce((acc, i) => acc + Number(i.subtotal || 0), 0) * 100
      ) / 100;

      if (origin === 'kiosco') {
        transaction.update(
          resRef,
          cleanFirestoreObject({
            estado: 'En espera',
            checkin_en: serverTimestamp(),
            pago_estado: 'Pagado',
            monto_pagado: fullResTotal,
            monto_pagado_real: fullResTotal,
            saldo_pendiente: 0,
            kiosco_venta_id: saleId,
            items: effectiveResItems,
            precio: fullResTotal,
            total: fullResTotal,
            servicio: effectiveResItems.map((i) => i.nombre).join(', '),
            servicios_bloqueados_kiosco: effectiveResItems
              .filter((i) => i.tipo === 'servicio')
              .map((i) => ({
                id: i.id,
                nombre: i.nombre,
                precio: i.subtotal,
                cantidad: i.cantidad,
              })),
          })
        );
      } else {
        transaction.update(
          resRef,
          cleanFirestoreObject({
            estado: 'Asiste',
            hora_fin_atencion: serverTimestamp(),
            pago_estado: 'Pagado',
            monto_pagado: fullResTotal,
            monto_pagado_real: fullResTotal,
            saldo_pendiente: 0,
            items: effectiveResItems,
            precio: fullResTotal,
            total: fullResTotal,
            servicio: effectiveResItems.map((i) => i.nombre).join(', '),
            motivo_cancelacion: deleteField(),
            cancelada_automaticamente: deleteField(),
            cancelado_en: deleteField(),
          })
        );
      }
    }
  });

  return { saleId, netAmountCharged, cashRetainedByBarber };
}

export async function revertPendingSmartTerminalSale(db: Firestore, pendingSaleId: string) {
  if (!pendingSaleId) return;
  try {
    await runTransaction(db, async (transaction) => {
      const saleRef = doc(db, 'ventas', pendingSaleId);
      const saleSnap = await transaction.get(saleRef);
      if (!saleSnap.exists()) return;
      const sData = saleSnap.data();
      if (sData.pago_estado === 'Pagado' || sData.mercado_pago_status === 'approved') {
        return; // Ya se pagó, jamás revertir
      }

      const items = Array.isArray(sData.items) ? sData.items : [];
      const prodIds = Array.from(
        new Set(items.filter((i: any) => i.tipo === 'producto').map((i: any) => String(i.id)))
      );
      const prodDocs = await Promise.all(prodIds.map((id) => transaction.get(doc(db, 'productos', id))));

      prodDocs.forEach((pDoc, idx) => {
        if (!pDoc.exists()) return;
        const pId = prodIds[idx];
        const qtyToRestore = items
          .filter((i: any) => i.tipo === 'producto' && i.id === pId)
          .reduce((acc: number, i: any) => acc + (Number(i.cantidad) || 1), 0);
        const curr = Number(pDoc.data().stock || 0);
        transaction.update(doc(db, 'productos', pId), { stock: curr + qtyToRestore });
      });

      transaction.delete(saleRef);
    });
  } catch (e) {
    console.warn('Error revirtiendo intento pendiente de terminal:', e);
    await deleteDoc(doc(db, 'ventas', pendingSaleId)).catch(() => {});
  }
}
