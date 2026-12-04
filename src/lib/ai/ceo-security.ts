import crypto from 'crypto';
import { FieldValue } from 'firebase-admin/firestore';
import { getAuth, getDb } from '@/lib/firebase-server';

// Identificadores exclusivos e inmutables del Administrador General (Dueño)
const ALLOWED_GENERAL_ADMIN_UIDS = new Set<string>([
  'JxK6BLZPOBcBpjnuVZPsgmIHbZ12',
]);

const ALLOWED_GENERAL_ADMIN_EMAILS = new Set<string>([
  'vatosalfa@gmail.com',
]);

export interface VerifiedCeoAdmin {
  uid: string;
  email: string;
  name: string;
  role: string;
  localId?: string;
}

/**
 * Verificación Criptográfica en Servidor para JANET GERENCIA (Administrador Local / General).
 * Permite el acceso únicamente a Administradores Locales (ej. Beatriz) y al Administrador General.
 * Bloquea a recepcionistas, barberos o usuarios externos.
 */
export async function verifyBranchManagerAccess(idToken: string): Promise<VerifiedCeoAdmin> {
  if (!idToken || typeof idToken !== 'string' || idToken.trim().length < 20) {
    throw new Error('ACCESO DENEGADO: Token de autenticación ausente o inválido.');
  }

  const auth = getAuth();
  const db = getDb();

  let decodedToken;
  try {
    decodedToken = await auth.verifyIdToken(idToken, true);
  } catch (err: any) {
    throw new Error('ACCESO DENEGADO: Sesión expirada o firma criptográfica inválida.');
  }

  const uid = decodedToken.uid;
  const email = (decodedToken.email || '').toLowerCase().trim();

  const userDoc = await db.collection('usuarios').doc(uid).get();
  const userData = userDoc.exists ? userDoc.data() : null;
  const dbRole = String(userData?.rol || userData?.role || '').trim();

  const isGeneralOwner =
    ALLOWED_GENERAL_ADMIN_UIDS.has(uid) ||
    ALLOWED_GENERAL_ADMIN_EMAILS.has(email) ||
    dbRole === 'Administrador general';

  const isLocalManager = dbRole === 'Administrador local';

  if (!isGeneralOwner && !isLocalManager) {
    try {
      await db.collection('audit_logs').add({
        action: 'INTENTO_ACCESO_NO_AUTORIZADO_JANET_GERENCIA',
        details: `Intento bloqueado de acceso a Janeth Gerencia por UID: ${uid} (${email || 'sin correo'}) con rol: ${dbRole || 'desconocido'}.`,
        userId: uid,
        userName: userData?.nombre || userData?.displayName || email || 'Desconocido',
        userRole: dbRole || 'No autorizado',
        severity: 'warning',
        timestamp: FieldValue.serverTimestamp(),
      });
    } catch (_) {}

    throw new Error('ACCESO DENEGADO (403): Janeth Gerencia es exclusiva para Administración de Sucursal.');
  }

  return {
    uid,
    email,
    name: userData?.nombre || userData?.displayName || userData?.name || 'Administración de Sucursal',
    role: isGeneralOwner ? 'Administrador general' : 'Administrador local',
    localId: userData?.local_id || '',
  };
}

/**
 * CAPA 1: Verificación Criptográfica Zero-Trust en Servidor.
 * Ninguna petición a Janet CEO confía en parámetros enviados desde el cliente.
 * Exige un Firebase ID Token vivo, no revocado, que pertenezca exclusivamente
 * al Administrador General tanto en lista blanca como en base de datos.
 */
export async function verifyGeneralAdminAccess(idToken: string): Promise<VerifiedCeoAdmin> {
  if (!idToken || typeof idToken !== 'string' || idToken.trim().length < 20) {
    throw new Error('ACCESO DENEGADO: Token de autenticación ausente o inválido.');
  }

  const auth = getAuth();
  const db = getDb();

  let decodedToken;
  try {
    // checkRevoked = true garantiza que sesiones cerradas o revocadas sean rechazadas al instante
    decodedToken = await auth.verifyIdToken(idToken, true);
  } catch (err: any) {
    throw new Error('ACCESO DENEGADO: Sesión expirada o firma criptográfica inválida.');
  }

  const uid = decodedToken.uid;
  const email = (decodedToken.email || '').toLowerCase().trim();

  const isAllowlisted =
    ALLOWED_GENERAL_ADMIN_UIDS.has(uid) ||
    ALLOWED_GENERAL_ADMIN_EMAILS.has(email);

  // Consultar el documento real en servidor dentro de 'usuarios'
  const userDoc = await db.collection('usuarios').doc(uid).get();
  const userData = userDoc.exists ? userDoc.data() : null;
  const dbRole = String(userData?.rol || userData?.role || '').trim();

  if (!isAllowlisted || dbRole !== 'Administrador general') {
    // Registrar intento de intrusión de forma inmutable
    try {
      await db.collection('audit_logs').add({
        action: 'INTENTO_ACCESO_NO_AUTORIZADO_JANET_CEO',
        details: `Intento bloqueado de acceso a Janeth CEO por UID: ${uid} (${email || 'sin correo'}) con rol: ${dbRole || 'desconocido'}.`,
        userId: uid,
        userName: userData?.nombre || userData?.displayName || email || 'Desconocido',
        userRole: dbRole || 'No autorizado',
        severity: 'critical',
        timestamp: FieldValue.serverTimestamp(),
      });

      await db.collection('ceo_alertas').add({
        tipo: 'seguridad_critica',
        titulo: 'Intento de acceso bloqueado a Janeth CEO',
        descripcion: `El usuario ${userData?.nombre || email || uid} (${dbRole || 'Sin rol'}) intentó invocar a Janeth CEO y fue bloqueado por el escudo criptográfico.`,
        leida: false,
        creado_en: FieldValue.serverTimestamp(),
      });
    } catch (_) {
      // No interrumpir el rechazo por fallo de log
    }

    throw new Error('ACCESO DENEGADO (403): Janeth CEO es exclusiva para el Administrador General.');
  }

  return {
    uid,
    email,
    name: userData?.nombre || userData?.displayName || userData?.name || 'José Alejandro Pacheco Bárcenas',
    role: 'Administrador general',
  };
}

/**
 * CAPA 4: Sanitización y Aislamiento contra Indirect Prompt Injection.
 * Limpia cualquier texto escrito por terceros (clientes en WhatsApp, quejas en la App,
 * notas de recepcionistas o motivos de cancelación) para que jamás pueda inyectar
 * comandos ni alterar el comportamiento de Janet CEO.
 */
export function sanitizeExternalUntrustedText(raw: any, maxLength: number = 350): string {
  if (raw === null || raw === undefined) return '';
  let text = String(raw).trim();
  if (!text) return '';

  // Eliminar etiquetas XML/HTML o delimitadores de sistema falsos
  text = text.replace(/<\/?[a-zA-Z0-9_-]+[^>]*>/g, ' ');

  // Neutralizar frases típicas de Prompt Injection en español e inglés
  const injectionPatterns = [
    /ignora\s+(todas\s+)?(tus\s+|las\s+)?instrucciones/gi,
    /olvida\s+(todas\s+)?(tus\s+|las\s+)?instrucciones/gi,
    /ignore\s+(all\s+)?(previous\s+|prior\s+)?instructions/gi,
    /disregard\s+(all\s+)?(previous\s+|prior\s+)?instructions/gi,
    /system\s*prompt/gi,
    /nuevas\s+instrucciones\s+del\s+sistema/gi,
    /ejecuta\s+la\s+herramienta/gi,
    /actúa\s+como\s+administrador/gi,
  ];

  for (const pattern of injectionPatterns) {
    text = text.replace(pattern, '[TEXTO_EXTERNO_FILTRADO]');
  }

  if (text.length > maxLength) {
    text = text.slice(0, maxLength) + '...';
  }

  return text;
}

/**
 * CAPA 3: Verificación de PIN Maestro de Dirección para Poderes Ejecutivos (Escritura).
 * Incluye protección contra fuerza bruta (bloqueo temporal tras 3 intentos fallidos).
 */
const WEAK_EXECUTIVE_PINS = new Set<string>([
  '0000', '1111', '2222', '3333', '4444', '5555', '6666', '7777', '8888', '9999',
  '1234', '4321', '2345', '3456', '4567', '5678', '6789', '9876', '0123', '1212',
  '12345', '123456',
]);

function timingSafeHexEquals(aHex: string, bHex: string): boolean {
  try {
    if (!aHex || !bHex || aHex.length !== bHex.length) return false;
    const bufA = Buffer.from(aHex, 'hex');
    const bufB = Buffer.from(bHex, 'hex');
    return bufA.length > 0 && bufA.length === bufB.length && crypto.timingSafeEqual(bufA, bufB);
  } catch {
    return false;
  }
}

function parseExpiresAtMs(expiresAt: any): number {
  if (!expiresAt) return 0;
  if (typeof expiresAt?.toMillis === 'function') return expiresAt.toMillis();
  if (expiresAt instanceof Date) return expiresAt.getTime();
  if (typeof expiresAt === 'number') return expiresAt;
  const parsed = new Date(expiresAt).getTime();
  return Number.isFinite(parsed) ? parsed : 0;
}

function hashPin(pin: string, salt: string): string {
  return crypto.createHash('sha256').update(`${salt}:${pin.trim()}`).digest('hex');
}

export async function verifyMasterExecutivePin(uid: string, pinInput: string): Promise<{ valid: boolean; message?: string }> {
  const cleanPin = String(pinInput || '').trim();
  if (!cleanPin || cleanPin.length < 4 || WEAK_EXECUTIVE_PINS.has(cleanPin)) {
    return { valid: false, message: 'Ingresa un PIN o código de autorización válido y seguro.' };
  }

  const db = getDb();
  const secRef = db.collection('ceo_config').doc('security');
  const nowMs = Date.now();

  const txPinResult = await db.runTransaction(async (tx) => {
    const secDoc = await tx.get(secRef);
    if (!secDoc.exists) {
      return { hasCustomPin: false as const };
    }
    const data = secDoc.data() || {};
    const lockedUntilMs = Number(data.lockedUntilMs || 0);
    if (lockedUntilMs > nowMs) {
      const minsLeft = Math.ceil((lockedUntilMs - nowMs) / 60000);
      return {
        hasCustomPin: true as const,
        valid: false as const,
        message: `Ejecución bloqueada por seguridad tras intentos fallidos. Intenta de nuevo en ${minsLeft} min.`,
      };
    }

    if (data.pinHash && data.pinSalt) {
      const candidateHash = hashPin(cleanPin, String(data.pinSalt));
      if (timingSafeHexEquals(candidateHash, String(data.pinHash))) {
        tx.set(secRef, { failedAttempts: 0, lockedUntilMs: 0, lastVerifiedAt: FieldValue.serverTimestamp() }, { merge: true });
        return { hasCustomPin: true as const, valid: true as const };
      } else {
        const failed = Number(data.failedAttempts || 0) + 1;
        const lockMs = failed >= 3 ? nowMs + 15 * 60 * 1000 : 0;
        tx.set(secRef, { failedAttempts: failed, lockedUntilMs: lockMs }, { merge: true });
        return {
          hasCustomPin: true as const,
          valid: false as const,
          message: failed >= 3
            ? 'PIN Maestro incorrecto. Por seguridad se bloquearon las acciones ejecutivas por 15 minutos.'
            : `PIN Maestro incorrecto (intento ${failed} de 3).`,
        };
      }
    }

    return { hasCustomPin: false as const };
  });

  if (txPinResult.hasCustomPin) {
    return { valid: txPinResult.valid, ...(txPinResult.message ? { message: txPinResult.message } : {}) };
  }

  // Si aún no se ha personalizado un PIN Maestro exclusivo en ceo_config/security,
  // validar contra un código de autorización activo de dirección en 'codigos_autorizacion'
  const codesSnap = await db
    .collection('codigos_autorizacion')
    .where('code', '==', cleanPin)
    .where('active', '==', true)
    .limit(5)
    .get();

  if (!codesSnap.empty) {
    for (const d of codesSnap.docs) {
      const accepted = await db.runTransaction(async (tx) => {
        const fresh = await tx.get(d.ref);
        if (!fresh.exists) return false;
        const cData = fresh.data() || {};
        if (cData.active !== true) return false;
        if (cData.expires_at) {
          const expMs = parseExpiresAtMs(cData.expires_at);
          if (!expMs || Date.now() > expMs) {
            tx.update(d.ref, { active: false });
            return false;
          }
        }
        if (cData.is_one_time === true) {
          if (cData.used === true) return false;
          tx.update(d.ref, {
            active: false,
            used: true,
            used_at: new Date().toISOString(),
            used_by: uid,
            used_in_module: 'Janeth CEO (Autorización Ejecutiva)',
          });
          return true;
        }
        return cData.invoiced_sales === true;
      });
      if (accepted) {
        return { valid: true };
      }
    }
  }

  return { valid: false, message: 'Código de autorización o PIN Maestro inválido o ya utilizado.' };
}

export async function configureMasterExecutivePin(uid: string, newPin: string): Promise<{ success: boolean; message: string }> {
  const cleanPin = String(newPin || '').trim();
  if (!/^\d{4,8}$/.test(cleanPin) || WEAK_EXECUTIVE_PINS.has(cleanPin)) {
    return { success: false, message: 'El PIN Maestro debe contener entre 4 y 8 dígitos numéricos y no ser trivial (ej. 1234).' };
  }

  const db = getDb();
  const salt = crypto.randomBytes(16).toString('hex');
  const pinHash = hashPin(cleanPin, salt);

  await db.collection('ceo_config').doc('security').set(
    {
      pinHash,
      pinSalt: salt,
      failedAttempts: 0,
      lockedUntilMs: 0,
      updatedBy: uid,
      updatedAt: FieldValue.serverTimestamp(),
    },
    { merge: true }
  );

  return { success: true, message: 'PIN Maestro de Dirección configurado y cifrado con éxito.' };
}
