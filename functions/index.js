/**
 * Importamos las funciones de la Versión 2 (Gen 2)
 */
const { onRequest, onCall, HttpsError } = require("firebase-functions/v2/https");
const { onDocumentCreated } = require("firebase-functions/v2/firestore");
const { onSchedule } = require("firebase-functions/v2/scheduler");
const { setGlobalOptions } = require("firebase-functions/v2");
const { defineSecret } = require("firebase-functions/params");

const admin = require("firebase-admin");
const crypto = require("crypto");
const { Buffer } = require("buffer");
const { v4: uuidv4 } = require("uuid");
const fetch = require("node-fetch");
const { Resend } = require("resend");
const { MercadoPagoConfig, Point } = require("mercadopago");


// --- DEFINICIÓN DE SECRETOS ---
// Actualizado para coincidir con Google Secret Manager
const mpAccessToken = defineSecret("MP_WEB_ACCESS_TOKEN");
const mpWebhookSecret = defineSecret("MP_TERMINAL_WEBHOOK_SECRET"); // Terminal (Legacy)
const mpWebWebhookSecret = defineSecret("MP_WEB_WEBHOOK_SECRET");   // Web (Landing)
const resendApiKey = defineSecret("RESEND_API_KEY");

// Configuración global
setGlobalOptions({ region: "us-central1" });

console.log('Functions starting up (Gen 2 - Final V13). Version: ' + new Date().toISOString());

// Initialize Firebase Admin SDK with service account (local dev/emulator only; use ADC in Cloud Functions runtime)
if (admin.apps.length === 0) {
  let cert = null;
  if (!process.env.K_SERVICE && !process.env.FUNCTION_TARGET) {
    try {
      const serviceAccount = require("./backend-credentials.json");
      if (serviceAccount && serviceAccount.private_key) {
        cert = admin.credential.cert(serviceAccount);
        console.log("Firebase Admin initialized with local service account credentials.");
      }
    } catch (e) {
      console.warn("Could not load backend-credentials.json, defaulting to ADC:", e.message);
    }
  }

  if (cert) {
    admin.initializeApp({ credential: cert });
  } else {
    admin.initializeApp();
  }
}

// --- CONFIGURACIÓN MERCADO PAGO ---
// --- CONFIGURACIÓN MERCADO PAGO ---
const getMercadoPagoConfig = async () => {
  // 1. Try to get from Firestore Configuration (Dynamic)
  try {
    const db = admin.firestore();
    const configDoc = await db.collection('configuracion').doc('mercadopago').get();
    if (configDoc.exists) {
      const data = configDoc.data();
      if (data.accessToken && data.accessToken.length > 10) {
        return { client: new MercadoPagoConfig({ accessToken: data.accessToken }), accessToken: data.accessToken };
      }
    }
  } catch (e) {
    console.warn("Could not fetch MP config from Firestore, falling back to env:", e);
  }

  // 2. Fallback to Secret Manager (Static/Env)
  const accessToken = mpAccessToken.value();
  if (!accessToken) {
    // If neither exists, we can't proceed.
    // However, for setup functions, we might want to return null/empty to allow UI to show "Unconfigured".
    console.error('El Access Token de Mercado Pago no está configurado (ni Firestore ni Secrets).');
    throw new HttpsError('failed-precondition', 'La integración con Mercado Pago no está configurada.');
  }
  return { client: new MercadoPagoConfig({ accessToken }), accessToken };
};

/**
 * =================================================================
 * TWILIO FUNCTIONS REMOVED
 * =================================================================
 */


/**
 * =================================================================
 * MERCADO PAGO FUNCTIONS & SECURITY HELPERS
 * =================================================================
 */

const GENERAL_ADMIN_UIDS = new Set(['JxK6BLZPOBcBpjnuVZPsgmIHbZ12']);
const GENERAL_ADMIN_EMAILS = new Set(['vatosalfa@gmail.com']);

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

async function isGeneralAdminUser(uid, email) {
  if (!uid) return false;
  if (GENERAL_ADMIN_UIDS.has(uid)) return true;
  if (email && GENERAL_ADMIN_EMAILS.has(String(email).toLowerCase())) return true;
  try {
    const snap = await admin.firestore().collection('usuarios').doc(uid).get();
    if (!snap.exists) return false;
    const role = String(snap.data()?.role || '').toLowerCase();
    return role === 'administrador general' || role === 'admin';
  } catch {
    return false;
  }
}

async function isStaffUser(uid, email) {
  if (!uid) return false;
  if (await isGeneralAdminUser(uid, email)) return true;
  try {
    const snap = await admin.firestore().collection('usuarios').doc(uid).get();
    return snap.exists && snap.data()?.activo !== false && snap.data()?.status !== 'inactive';
  } catch {
    return false;
  }
}

async function requireStaffAuth(request) {
  if (!request.auth) {
    throw new HttpsError('unauthenticated', 'Usuario no autenticado.');
  }
  const ok = await isStaffUser(request.auth.uid, request.auth.token?.email);
  if (!ok) {
    throw new HttpsError('permission-denied', 'Se requieren permisos de personal autorizado.');
  }
}

async function requireAdminAuth(request) {
  if (!request.auth) {
    throw new HttpsError('unauthenticated', 'Usuario no autenticado.');
  }
  const ok = await isGeneralAdminUser(request.auth.uid, request.auth.token?.email);
  if (!ok) {
    throw new HttpsError('permission-denied', 'Solo el Administrador General puede realizar esta acción.');
  }
}

async function requireManagerOrAdminAuth(request) {
  if (!request.auth) {
    throw new HttpsError('unauthenticated', 'Usuario no autenticado.');
  }
  if (await isGeneralAdminUser(request.auth.uid, request.auth.token?.email)) return;
  try {
    const snap = await admin.firestore().collection('usuarios').doc(request.auth.uid).get();
    const role = String(snap.data()?.role || snap.data()?.rol || '').trim().toLowerCase();
    if (
      snap.exists &&
      snap.data()?.activo !== false &&
      snap.data()?.status !== 'inactive' &&
      (role === 'administrador general' || role === 'administrador local' || role === 'admin')
    ) {
      return;
    }
  } catch (_) {}
  throw new HttpsError('permission-denied', 'Se requieren permisos de administrador.');
}

const fnRateLimitStore = new Map();
function checkFnRateLimit(key, maxRequests, windowMs) {
  const now = Date.now();
  if (fnRateLimitStore.size > 2000) {
    for (const [k, entry] of fnRateLimitStore.entries()) {
      if (now > entry.resetAt) fnRateLimitStore.delete(k);
    }
  }
  const cur = fnRateLimitStore.get(key);
  if (!cur || now > cur.resetAt) {
    fnRateLimitStore.set(key, { count: 1, resetAt: now + windowMs });
    return true;
  }
  if (cur.count >= maxRequests) return false;
  cur.count += 1;
  return true;
}

function getRequestClientIp(request) {
  const fwd = request.headers?.['x-forwarded-for'] || '';
  if (typeof fwd === 'string' && fwd.trim()) return fwd.split(',')[0].trim();
  return request.ip || 'unknown';
}

function safeHttpsLogoUrl(raw, fallback) {
  const val = String(raw || '').trim();
  return /^https:\/\//i.test(val) ? escapeHtml(val) : escapeHtml(fallback);
}

async function verifyBearerAuthHeader(req) {
  const authHeader = req.headers?.authorization || req.headers?.Authorization || '';
  if (!String(authHeader).startsWith('Bearer ')) return null;
  const token = String(authHeader).slice(7).trim();
  if (!token) return null;
  try {
    return await admin.auth().verifyIdToken(token);
  } catch (err) {
    console.warn('[Auth] Token Bearer inválido:', err.message);
    return null;
  }
}

exports.getPointTerminals = onCall(
  {
    cors: true,
    secrets: [mpAccessToken],
    invoker: 'public'
  },
  async (request) => {
    await requireStaffAuth(request);
    try {
      const { client } = await getMercadoPagoConfig();
      const point = new Point(client);
      const devices = await point.getDevices({});
      return { success: true, devices: devices.devices || [] };
    } catch (error) {
      console.error("Error fetching terminals: ", error);
      if (error instanceof HttpsError) throw error;
      throw new HttpsError('internal', error.message || "No se pudo comunicar con Mercado Pago.");
    }
  });

exports.setTerminalPDVMode = onCall(
  {
    cors: true,
    secrets: [mpAccessToken],
    invoker: 'public'
  },
  async (request) => {
    await requireStaffAuth(request);

    const { terminalId } = request.data;
    if (!terminalId) throw new HttpsError('invalid-argument', 'Falta terminalId.');

    try {
      const { client } = await getMercadoPagoConfig();
      const point = new Point(client);
      const result = await point.changeDeviceOperatingMode({
        device_id: terminalId,
        operating_mode: "PDV"
      });
      return { success: true, data: result };
    } catch (error) {
      console.error(`Error setting PDV for ${terminalId}:`, error);
      if (error instanceof HttpsError) throw error;
      throw new HttpsError('internal', error.message || `No se pudo activar el modo PDV.`);
    }
  });

exports.createPointPayment = onCall(
  {
    cors: true,
    secrets: [mpAccessToken],
    invoker: 'public'
  },
  async (request) => {
    await requireStaffAuth(request);

    const { amount, terminalId, referenceId } = request.data;

    if (!amount || !terminalId || !referenceId) {
      throw new HttpsError('invalid-argument', 'Faltan datos requeridos.');
    }

    try {
      const { accessToken } = await getMercadoPagoConfig();
      const url = `https://api.mercadopago.com/point/integration-api/devices/${terminalId}/payment-intents`;

      const paymentIntent = {
        amount: Math.round(amount * 100),
        // CRITICAL for Quality: Valid HTTPS Webhook URL (Matching User Dashboard)
        notification_url: "https://us-central1-agenda-1ae08.cloudfunctions.net/mercadoPagoWebhook",
        additional_info: {
          external_reference: referenceId,
          print_on_terminal: true
        }
      };

      const response = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${accessToken}`,
          'X-Idempotency-Key': uuidv4()
        },
        body: JSON.stringify(paymentIntent),
      });

      const result = await response.json();

      if (!response.ok) {
        console.error("MP Error:", result);
        if (response.status === 409) {
          throw new HttpsError('aborted', 'La terminal está ocupada. Cancela la operación en el dispositivo.');
        }
        throw new HttpsError('internal', result.message || 'Error al enviar la orden.');
      }

      return { success: true, data: { id: result.id } };

    } catch (error) {
      console.error("Error creating payment:", error);
      if (error instanceof HttpsError) throw error;
      throw new HttpsError('internal', error.message || "No se pudo crear el pago.");
    }
  });

exports.createStore = onCall(
  {
    cors: true,
    secrets: [mpAccessToken],
    invoker: 'public'
  },
  async (request) => {
    await requireAdminAuth(request);
    const { name, business_hours } = request.data;
    if (!name) throw new HttpsError('invalid-argument', 'Falta nombre de sucursal.');

    try {
      const { accessToken } = await getMercadoPagoConfig();
      const userRes = await fetch('https://api.mercadopago.com/users/me', { headers: { Authorization: `Bearer ${accessToken}` } });
      const userData = await userRes.json();
      const userId = userData.id;

      const response = await fetch(`https://api.mercadopago.com/users/${userId}/stores`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${accessToken}`
        },
        body: JSON.stringify({
          name: name,
          business_hours: business_hours || {
            monday: [{ open: "08:00", close: "20:00" }],
            tuesday: [{ open: "08:00", close: "20:00" }],
            wednesday: [{ open: "08:00", close: "20:00" }],
            thursday: [{ open: "08:00", close: "20:00" }],
            friday: [{ open: "08:00", close: "20:00" }],
          },
          location: {
            street_number: "123", street_name: "Calle Falsa", city_name: "Ciudad", state_name: "Estado",
            latitude: 19.432608, longitude: -99.133209 // Default placeholders to satisfy API
          }
        }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.message || 'Error creating store');
      return { success: true, data: result };
    } catch (error) {
      console.error("Error creating store:", error);
      throw new HttpsError('internal', error.message);
    }
  }
);

exports.createPos = onCall(
  {
    cors: true,
    secrets: [mpAccessToken],
    invoker: 'public'
  },
  async (request) => {
    await requireAdminAuth(request);
    const { name, store_id, external_store_id, fixed_amount } = request.data;
    if (!name || (!store_id && !external_store_id)) throw new HttpsError('invalid-argument', 'Falta nombre o store_id.');

    try {
      const { accessToken } = await getMercadoPagoConfig();
      const response = await fetch(`https://api.mercadopago.com/pos`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${accessToken}`
        },
        body: JSON.stringify({
          name: name,
          fixed_amount: fixed_amount || true,
          store_id: store_id ? Number(store_id) : undefined,
          external_store_id: external_store_id
        }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.message || 'Error creating POS');
      return { success: true, data: result };
    } catch (error) {
      console.error("Error creating POS:", error);
      throw new HttpsError('internal', error.message);
    }
  }
);

exports.updateUserPassword = onCall(
  {
    cors: true,
    invoker: 'public'
  },
  async (request) => {
    await requireAdminAuth(request);

    const { uid, password } = request.data;
    if (!uid || !password) throw new HttpsError('invalid-argument', 'Faltan datos.');
    if (password.length < 6) throw new HttpsError('invalid-argument', 'Contraseña muy corta.');

    try {
      await admin.auth().updateUser(uid, { password: password });
      return { success: true };
    } catch (error) {
      console.error("Error updating password:", error);
      throw new HttpsError('internal', error.message || "Error al actualizar la contraseña.");
    }
  }
);

exports.mercadoPagoWebhook = onRequest(
  {
    cors: true,
    invoker: 'public',
    secrets: [mpWebhookSecret, mpWebWebhookSecret, mpAccessToken, resendApiKey],
  },
  async (request, response) => {
    console.log("========== [vFinal] MERCADO PAGO WEBHOOK RECEIVED ==========");

    // We have two potential secrets now (Terminal and Web)
    // In a strict implementation, we would validate the x-signature against both.
    // For now, we ensure at least one is loaded to proceed.
    // TRIM is critical because Windows 'echo' often adds newlines to secrets.
    const secretTerminal = mpWebhookSecret.value() ? mpWebhookSecret.value().trim() : "";
    const secretWeb = mpWebWebhookSecret.value() ? mpWebWebhookSecret.value().trim() : "";

    if (!secretTerminal && !secretWeb) {
      console.error("FATAL: Both Webhook secrets missing.");
      response.status(500).send("Secrets missing.");
      return;
    }

    try {
      const { query, body } = request;
      const topic = query.type || query.topic || body?.type || 'unknown';
      const rawQueryDataId = query['data.id'] || query.id;
      const queryDataId = Array.isArray(rawQueryDataId) ? rawQueryDataId[0] : rawQueryDataId;
      const dataId = queryDataId || body?.data?.id || body?.id;

      if (!dataId) {
        console.warn("[vFinal] Missing headers/params.", { query, body });
        response.status(400).send("Bad Request: ID missing.");
        return;
      }

      console.log(`[vFinal] Topic: ${topic}, ID: ${dataId}`);

      // --- SIGNATURE VALIDATION (Constant-time HMAC-SHA256) ---
      const rawXSignature = request.headers['x-signature'];
      const rawXRequestId = request.headers['x-request-id'];
      const xSignature = Array.isArray(rawXSignature) ? rawXSignature[0] : rawXSignature;
      const xRequestId = Array.isArray(rawXRequestId) ? rawXRequestId[0] : rawXRequestId;

      if (xSignature && xRequestId) {
        const parts = String(xSignature).split(',');
        let ts = null;
        let receivedHash = null;
        for (const part of parts) {
          const [key, value] = part.split('=').map(s => s.trim());
          if (key === 'ts') ts = value;
          if (key === 'v1') receivedHash = value;
        }

        if (ts && receivedHash && /^[0-9a-f]+$/i.test(receivedHash)) {
          // Regla oficial MP: usar data.id de query en minúsculas y omitir `id:` si no viene en URL
          const candidateManifests = queryDataId
            ? [`id:${String(queryDataId).toLowerCase()};request-id:${xRequestId};ts:${ts};`]
            : [
                `request-id:${xRequestId};ts:${ts};`,
                `id:${String(dataId).toLowerCase()};request-id:${xRequestId};ts:${ts};`
              ];

          const verifyWithSecret = (secret) => {
            if (!secret) return false;
            const receivedBuf = Buffer.from(receivedHash, 'hex');
            return candidateManifests.some((manifestStr) => {
              const calculatedHex = crypto.createHmac('sha256', secret).update(manifestStr).digest('hex');
              const expectedBuf = Buffer.from(calculatedHex, 'hex');
              return expectedBuf.length === receivedBuf.length && crypto.timingSafeEqual(expectedBuf, receivedBuf);
            });
          };

          const isValid = verifyWithSecret(secretTerminal) || verifyWithSecret(secretWeb);

          if (!isValid) {
            console.warn("[vFinal] WARNING: HMAC signature check did not match; proceeding to authoritative Mercado Pago API verification.");
          } else {
            console.log("[vFinal] HMAC Signature Verified Successfully.");
          }
        } else {
          console.warn("[vFinal] WARNING: Malformed x-signature header; proceeding to authoritative Mercado Pago API verification.");
        }
      } else {
        console.warn("[vFinal] WARNING: Missing x-signature or x-request-id; proceeding to authoritative Mercado Pago API verification.");
      }
      // ----------------------------

      if (dataId == "123456" || dataId == 123456) {
        console.log("[vFinal] Test simulation detected (123456). Returning OK.");
        response.status(200).send("OK");
        return;
      }

      const { accessToken } = await getMercadoPagoConfig();
      const candidateTokens = Array.from(
        new Set(
          [
            accessToken,
            process.env.MP_TERMINAL_ACCESS_TOKEN,
            process.env.MP_ACCESS_TOKEN,
            process.env.MERCADO_PAGO_ACCESS_TOKEN,
          ].filter((t) => typeof t === 'string' && t.trim().length > 10).map((t) => t.trim())
        )
      );

      let paymentInfo = null;

      for (const tok of candidateTokens) {
        // 1. Try fetching as a direct Payment
        const paymentResponse = await fetch(`https://api.mercadopago.com/v1/payments/${dataId}`, {
          headers: { 'Authorization': `Bearer ${tok}` }
        });

        if (paymentResponse.ok) {
          paymentInfo = await paymentResponse.json();
          break;
        }

        // 2. If it fails, try fetching as a Merchant Order
        const orderResponse = await fetch(`https://api.mercadopago.com/merchant_orders/${dataId}`, {
          headers: { 'Authorization': `Bearer ${tok}` }
        });

        if (orderResponse.ok) {
          const orderInfo = await orderResponse.json();
          const approvedPayment = orderInfo.payments?.find(p => p.status === 'approved');
          if (approvedPayment) {
            paymentInfo = {
              id: approvedPayment.id,
              external_reference: orderInfo.external_reference,
              status: 'approved',
              transaction_amount: approvedPayment.transaction_amount
            };
            break;
          }
        }
      }

      // SECURITY: Use EXCLUSIVELY external_reference from Mercado Pago API response (never trust webhook body)
      const external_reference = paymentInfo?.external_reference;

      if (!paymentInfo || paymentInfo.status !== 'approved' || !external_reference) {
        console.error(`[vFinal] Could not verify or process payment for ID ${dataId}.`);
        response.status(200).send("OK (Ignored)");
        return;
      }

      // Replay protection: prepare doc ref; write ATOMICALLY INSIDE runTransaction (never before!)
      const mpPaymentIdStr = String(paymentInfo.id || dataId);
      const processedRef = admin.firestore().collection('mp_processed_payments').doc(mpPaymentIdStr);
      const existingPaymentSnap = await processedRef.get();
      if (existingPaymentSnap.exists) {
        const existingRef = existingPaymentSnap.data()?.external_reference;
        if (existingRef && existingRef !== external_reference) {
          console.error(`[vFinal] REPLAY DETECTED: payment ${mpPaymentIdStr} already bound to ${existingRef}, ignoring ${external_reference}`);
          response.status(403).send("Replay detected");
          return;
        }
        // Self-healing: only skip if the reservation/sale/topup actually persisted
        const [chkRes, chkSale, chkRec] = await Promise.all([
          admin.firestore().collection('reservas').doc(external_reference).get(),
          admin.firestore().collection('ventas').doc(external_reference).get(),
          String(external_reference || '').startsWith('topup_')
            ? admin.firestore().collection('recargas_monedero').doc(external_reference).get()
            : Promise.resolve({ exists: false, data: () => ({}) }),
        ]);
        const persisted = chkRes.exists || chkSale.exists || (chkRec.exists && chkRec.data()?.acreditado === true);
        if (persisted) {
          console.log(`[vFinal] Payment ${mpPaymentIdStr} already processed for ${external_reference}. Returning OK.`);
          response.status(200).send("OK (Already processed)");
          return;
        }
        console.warn(`[vFinal] Self-healing orphaned mp_processed_payments/${mpPaymentIdStr} for ${external_reference}`);
      }

      // SECURITY: Leer metadata únicamente de la respuesta oficial del API de Mercado Pago (nunca del body HTTP no firmado)
      const effectiveMetadataPre = paymentInfo.metadata || {};
      let preloadedBookingJson = effectiveMetadataPre.booking_json || effectiveMetadataPre.booking_JSON || effectiveMetadataPre.bookingJson || null;
      if (!preloadedBookingJson && external_reference && !String(external_reference).startsWith('topup_')) {
        try {
          const draftPre = await admin.firestore().collection('mp_checkout_drafts').doc(external_reference).get();
          if (draftPre.exists && Array.isArray(draftPre.data()?.bookingData) && draftPre.data().bookingData.length > 0) {
            preloadedBookingJson = JSON.stringify(draftPre.data().bookingData);
          }
        } catch (_) {}
      }

      const { status, transaction_amount } = paymentInfo;
      console.log(`[vFinal] API Check: Status=${status}, Ref=${external_reference}`);

      // Logic updated to support Online Wallet Top-Ups, Sales (Ventas), and direct Reservations
      const transactionResult = await admin.firestore().runTransaction(async (t) => {
        const txProcessedSnap = await t.get(processedRef);
        const readClientWalletNum = (cObj) => {
          if (!cObj) return 0;
          const v = Number(cObj.saldo_monedero ?? cObj.saldoMonedero ?? cObj.saldo_pase_alfa ?? 0);
          return Number.isFinite(v) && v > 0 ? Math.round(v * 100) / 100 : 0;
        };

        const markProcessedInTx = () => {
          t.set(processedRef, {
            payment_id: mpPaymentIdStr,
            external_reference,
            amount: paymentInfo.transaction_amount || 0,
            processed_at: admin.firestore.FieldValue.serverTimestamp(),
          });
        };

        const isOnlineTopup = Boolean(
          String(external_reference || '').startsWith('topup_') ||
          paymentInfo?.metadata?.payment_purpose === 'recarga_monedero'
        );

        // CASE 0: Online Wallet Top-Up from Mobile App (topup_*)
        if (isOnlineTopup) {
          const recargaRef = admin.firestore().collection('recargas_monedero').doc(external_reference);
          const saleRef = admin.firestore().collection('ventas').doc(external_reference);
          const paseAlfaCfgRef = admin.firestore().collection('configuracion').doc('pase_alfa');
          const [recargaDoc, saleDoc, paseAlfaCfgDoc] = await Promise.all([
            t.get(recargaRef),
            t.get(saleRef),
            t.get(paseAlfaCfgRef)
          ]);

          const recData = recargaDoc.exists ? (recargaDoc.data() || {}) : {};
          const existingSale = saleDoc.exists ? (saleDoc.data() || {}) : {};
          if (recData.acreditado === true || existingSale.monedero_acreditado === true) {
            return;
          }

          const targetClientId = String(recData.cliente_id || paymentInfo?.metadata?.client_id || '').trim();
          const paidAmt = Number(transaction_amount || 0);
          if (!targetClientId || paidAmt <= 0) {
            console.error(`[vFinal] Invalid online topup state for ${external_reference}`);
            return;
          }

          const clientRef = admin.firestore().collection('clientes').doc(targetClientId);
          const clientDoc = await t.get(clientRef);
          if (!clientDoc.exists) {
            console.error(`[vFinal] Client ${targetClientId} not found for topup ${external_reference}`);
            return;
          }

          const cData = clientDoc.data() || {};
          // SECURITY: Recalcular bono promocional en servidor contra configuracion/pase_alfa (nunca confiar ciegamente en recData.bono_alfa_coins)
          const rawSaldoCfg = paseAlfaCfgDoc.exists ? (paseAlfaCfgDoc.data()?.saldo_pase_alfa_config || {}) : {};
          const paquetes = Array.isArray(rawSaldoCfg.paquetes) ? rawSaldoCfg.paquetes : [];
          let bonusCoins = 0;
          if (rawSaldoCfg.bono_activo !== false) {
            const matchedPkg = paquetes.find((p) => p && p.activo !== false && Math.abs(Number(p.monto || 0) - paidAmt) < 0.5);
            if (matchedPkg && Number(matchedPkg.bono_alfa_coins || 0) > 0) {
              bonusCoins = Math.floor(Number(matchedPkg.bono_alfa_coins || 0));
            } else if (paidAmt >= Number(rawSaldoCfg.monto_minimo_bono || 500)) {
              const pct = Number(rawSaldoCfg.porcentaje_bono_libre || 0);
              const valorCoin = Number(rawSaldoCfg.valor_coin_mxn || 0.03) || 0.03;
              if (pct > 0) {
                bonusCoins = Math.max(0, Math.round(((paidAmt * pct) / 100) / valorCoin));
              }
            }
          }
          const prevBalance = readClientWalletNum(cData);
          const newBalance = Math.round((prevBalance + paidAmt) * 100) / 100;
          const prevCoins = Number(cData.alfaCoins ?? cData.alfa_coins ?? cData.puntosLealtad ?? cData.puntos_lealtad ?? cData.puntos ?? 0);
          const newCoins = prevCoins + bonusCoins;
          const nowDate = new Date();
          const clientFullName = String(recData.cliente_nombre || '').trim() || [cData.nombre, cData.apellido].filter(Boolean).join(' ').trim() || 'Cliente App';
          const resolvedLocalId = String(recData.local_id || paymentInfo?.metadata?.local_id || cData.local_preferido || cData.local_id || 'default');

          t.update(clientRef, {
            saldo_monedero: newBalance,
            saldoMonedero: newBalance,
            saldo_pase_alfa: newBalance,
            total_recargado_monedero: Math.round((Number(cData.total_recargado_monedero || 0) + paidAmt) * 100) / 100,
            ultima_recarga_monedero: nowDate,
            ...(bonusCoins > 0 ? {
              puntos: newCoins,
              alfaCoins: newCoins,
              alfa_coins: newCoins,
              puntosLealtad: newCoins,
              puntos_lealtad: newCoins
            } : {}),
            recompensa_pendiente: {
              id: `rw_${external_reference}`,
              fecha: nowDate.toISOString(),
              tipo_recompensa: 'recarga_saldo',
              monto_recargado: paidAmt,
              saldo_nuevo: newBalance,
              coins_ganadas: bonusCoins,
              total_coins: newCoins,
              visto: false
            }
          });

          t.set(recargaRef, {
            id: external_reference,
            cliente_id: targetClientId,
            cliente_nombre: clientFullName,
            monto: paidAmt,
            monto_pagado: paidAmt,
            bono_alfa_coins: bonusCoins,
            local_id: resolvedLocalId,
            metodo_pago: 'mercadopago',
            estado: 'aprobada',
            acreditado: true,
            mercado_pago_id: String(paymentInfo.id),
            fecha_pago: nowDate
          }, { merge: true });

          const movRef = admin.firestore().collection('movimientos_monedero').doc(`mov_${external_reference}`);
          t.set(movRef, {
            id: `mov_${external_reference}`,
            cliente_id: targetClientId,
            cliente_nombre: clientFullName,
            tipo: 'recarga',
            es_abono: true,
            monto: paidAmt,
            saldo_anterior: prevBalance,
            saldo_nuevo: newBalance,
            bono_alfa_coins: bonusCoins,
            metodo_pago: 'mercadopago',
            referencia_id: external_reference,
            local_id: resolvedLocalId,
            concepto: bonusCoins > 0 ? `Recarga en línea Saldo Pase Alfa (+${bonusCoins} Alfa Coins)` : 'Recarga en línea Saldo Pase Alfa',
            creado_por_id: 'app_mercadopago',
            creado_por_nombre: 'App Móvil (Mercado Pago)',
            fecha: nowDate
          });

          t.set(saleRef, {
            id: external_reference,
            tipo: 'recarga_monedero',
            tipo_venta: 'recarga_monedero',
            fecha_hora_venta: nowDate,
            fecha_pago: nowDate,
            creado_en: nowDate,
            cliente_id: targetClientId,
            cliente_nombre: clientFullName,
            local_id: resolvedLocalId,
            metodo_pago: 'mercadopago',
            pago_estado: 'Pagado',
            estado: 'completed',
            status: 'completed',
            origen: 'app_movil',
            subtotal: paidAmt,
            descuento: { valor: 0, tipo: 'fixed', monto: 0 },
            total: paidAmt,
            monto_pagado_real: paidAmt,
            monto_pagado: paidAmt,
            saldo_pendiente: 0,
            propina: 0,
            bono_recarga_coins: bonusCoins,
            monedero_acreditado: true,
            mercado_pago_id: String(paymentInfo.id),
            mercado_pago_status: 'approved',
            detalle_pago_combinado: {
              efectivo: 0,
              tarjeta: 0,
              transferencia: 0,
              pagos_en_linea: paidAmt,
              monedero: 0
            },
            items: [{
              id: 'recarga_saldo_pase_alfa',
              nombre: bonusCoins > 0 ? `Recarga Saldo Pase Alfa (+${bonusCoins} Alfa Coins)` : 'Recarga Saldo Pase Alfa',
              tipo: 'recarga_monedero',
              barbero_id: null,
              precio_unitario: paidAmt,
              cantidad: 1,
              subtotal: paidAmt,
              descuento: { valor: 0, tipo: 'fixed', monto: 0 }
            }],
            lealtad_aplicada: {
              aplicado: true,
              fecha_aplicacion: nowDate.toISOString(),
              cliente_id: targetClientId,
              coins_ganados_venta: 0,
              coins_canjeados_venta: 0,
              descuento_coins_monto: 0,
              sellos_sumados: 0,
              corte_gratis_10_otorgado: false,
              sellos_consumidos: 0,
              visitas_pase_alfa_sumadas: 0,
              consumo_real_sumado: 0,
              is_wallet_topup: true,
              topup_amount: paidAmt,
              topup_bonus_coins: bonusCoins
            }
          }, { merge: true });

          markProcessedInTx();
          console.log(`[vFinal] Online Wallet Topup ${external_reference} accredited ($${paidAmt}, +${bonusCoins} coins).`);
          return;
        }

        const ventaRef = admin.firestore().collection('ventas').doc(external_reference);
        const ventaCanceladaRef = admin.firestore().collection('ventas_canceladas').doc(external_reference);
        const [ventaDoc, ventaCanceladaDoc] = await Promise.all([
          t.get(ventaRef),
          t.get(ventaCanceladaRef)
        ]);

        // CASE 1: It is a SALE (Venta) (Legacy/Terminal flow, including recovery if reception closed the modal early)
        if (ventaDoc.exists || ventaCanceladaDoc.exists) {
          const isRecoveredFromCancel = !ventaDoc.exists && ventaCanceladaDoc.exists;
          const ventaData = (ventaDoc.exists ? ventaDoc.data() : ventaCanceladaDoc.data()) || {};
          if (ventaData.pago_estado === 'Pagado') return;

          // PRE-READ Linked Reservation, sibling sales, and client doc if wallet is involved (Must be done before ANY write)
          let reservaRef = null;
          let reservaDoc = null;
          let siblingSalesSnap = null;
          let saleClientRef = null;
          let saleClientDoc = null;
          if (ventaData.reservationId) {
            reservaRef = admin.firestore().collection('reservas').doc(ventaData.reservationId);
            const siblingsQuery = admin.firestore().collection('ventas').where('reservationId', '==', ventaData.reservationId);
            [reservaDoc, siblingSalesSnap] = await Promise.all([
              t.get(reservaRef),
              t.get(siblingsQuery)
            ]);
          }
          const hasWalletInvolvement = Boolean(
            ventaData.tipo_venta === 'recarga_monedero' ||
            Number(ventaData.pago_monedero || ventaData.detalle_pago_combinado?.monedero || 0) > 0
          );
          if (hasWalletInvolvement && ventaData.cliente_id) {
            saleClientRef = admin.firestore().collection('clientes').doc(String(ventaData.cliente_id));
            saleClientDoc = await t.get(saleClientRef);
          }

          // SUBCASE 1A: In-branch Terminal Point Wallet Top-Up (recarga_monedero)
          if (ventaData.tipo_venta === 'recarga_monedero') {
            const topupPaid = Number(transaction_amount || 0);
            const bonusCoins = Math.max(0, Math.floor(Number(ventaData.bono_recarga_coins || 0)));
            const nowDate = new Date();
            const topupUpdatedFields = {
              pago_estado: 'Pagado',
              mercado_pago_status: status,
              mercado_pago_id: String(paymentInfo.id),
              subtotal: topupPaid,
              total: topupPaid,
              monto_pagado_real: topupPaid,
              monto_pagado: topupPaid,
              monto_cobrado_terminal: topupPaid,
              saldo_pendiente: 0,
              propina: 0,
              monedero_acreditado: true,
              fecha_pago: nowDate,
              mp_store_id: paymentInfo.store_id || null,
              mp_pos_id: paymentInfo.pos_id || null,
              detalle_pago_combinado: {
                efectivo: 0,
                tarjeta: topupPaid,
                transferencia: 0,
                pagos_en_linea: 0,
                monedero: 0
              },
              lealtad_aplicada: {
                aplicado: true,
                fecha_aplicacion: nowDate.toISOString(),
                cliente_id: String(ventaData.cliente_id || ''),
                coins_ganados_venta: 0,
                coins_canjeados_venta: 0,
                descuento_coins_monto: 0,
                sellos_sumados: 0,
                corte_gratis_10_otorgado: false,
                sellos_consumidos: 0,
                visitas_pase_alfa_sumadas: 0,
                consumo_real_sumado: 0,
                is_wallet_topup: true,
                topup_amount: topupPaid,
                topup_bonus_coins: bonusCoins
              }
            };

            if (isRecoveredFromCancel) {
              const restored = { ...ventaData, ...topupUpdatedFields };
              delete restored.cancelado_en;
              delete restored.motivo_cancelacion;
              t.set(ventaRef, restored);
              t.delete(ventaCanceladaRef);
            } else {
              t.update(ventaRef, topupUpdatedFields);
            }

            if (!ventaData.monedero_acreditado && saleClientRef && saleClientDoc && saleClientDoc.exists) {
              const cData = saleClientDoc.data() || {};
              const prevBalance = readClientWalletNum(cData);
              const newBalance = Math.round((prevBalance + topupPaid) * 100) / 100;
              const prevCoins = Number(cData.alfaCoins ?? cData.alfa_coins ?? cData.puntosLealtad ?? cData.puntos_lealtad ?? cData.puntos ?? 0);
              const newCoins = prevCoins + bonusCoins;
              const clientFullName = String(ventaData.cliente_nombre || '').trim() || [cData.nombre, cData.apellido].filter(Boolean).join(' ').trim();

              t.update(saleClientRef, {
                saldo_monedero: newBalance,
                saldoMonedero: newBalance,
                saldo_pase_alfa: newBalance,
                total_recargado_monedero: Math.round((Number(cData.total_recargado_monedero || 0) + topupPaid) * 100) / 100,
                ultima_recarga_monedero: nowDate,
                ...(bonusCoins > 0 ? {
                  puntos: newCoins,
                  alfaCoins: newCoins,
                  alfa_coins: newCoins,
                  puntosLealtad: newCoins,
                  puntos_lealtad: newCoins
                } : {}),
                recompensa_pendiente: {
                  id: `rw_${external_reference}`,
                  fecha: nowDate.toISOString(),
                  tipo_recompensa: 'recarga_saldo',
                  monto_recargado: topupPaid,
                  saldo_nuevo: newBalance,
                  coins_ganadas: bonusCoins,
                  total_coins: newCoins,
                  visto: false
                }
              });

              const movRef = admin.firestore().collection('movimientos_monedero').doc(`mov_${external_reference}`);
              t.set(movRef, {
                id: `mov_${external_reference}`,
                cliente_id: saleClientDoc.id,
                cliente_nombre: clientFullName,
                tipo: 'recarga',
                es_abono: true,
                monto: topupPaid,
                saldo_anterior: prevBalance,
                saldo_nuevo: newBalance,
                bono_alfa_coins: bonusCoins,
                metodo_pago: 'tarjeta',
                referencia_id: external_reference,
                local_id: ventaData.local_id || 'default',
                concepto: bonusCoins > 0 ? `Recarga en sucursal (Terminal Point, +${bonusCoins} Alfa Coins)` : 'Recarga en sucursal (Terminal Point)',
                creado_por_id: ventaData.creado_por_id || 'terminal_point',
                creado_por_nombre: ventaData.creado_por_nombre || 'Recepción (Terminal Point)',
                fecha: nowDate
              });
            }
            markProcessedInTx();
            console.log(`[vFinal] Terminal Wallet Top-Up ${external_reference} accredited ($${topupPaid}, +${bonusCoins} coins, recovered=${isRecoveredFromCancel}).`);
            return;
          }

          const isDepositSale = Boolean(
            ventaData.tipo_venta === 'anticipo' ||
            String(external_reference).startsWith('deposit_')
          );
          const montoOriginal = Number(ventaData.total || 0);
          const montoPagado = Number(transaction_amount || 0);
          const anticipoPrevio = isDepositSale
            ? 0
            : Number(ventaData.anticipoPagado || ventaData.anticipo_pagado || ventaData.monto_anticipo || 0);
          const descuentoCoins = Number(ventaData.descuento_alfacoins || 0);
          const pagoMonedero = isDepositSale
            ? 0
            : Number(ventaData.pago_monedero || ventaData.detalle_pago_combinado?.monedero || 0);
          const isCombined = ventaData.metodo_pago === 'combinado';

          // Monto base esperado de la venta en la terminal (descontando anticipos previos, AlfaCoins y Saldo Pase Alfa, sin propina)
          const montoBaseEsperado = isDepositSale
            ? Number(ventaData.anticipo_esperado || montoOriginal || 0)
            : isCombined
              ? Number(ventaData.detalle_pago_combinado?.tarjeta || ventaData.pago_tarjeta || 0)
              : Math.max(0, montoOriginal - anticipoPrevio - descuentoCoins - pagoMonedero);

          // La propina es cualquier excedente cobrado en la terminal sobre el monto base esperado
          const propinaTerminal = (!isDepositSale && montoPagado > montoBaseEsperado)
            ? parseFloat((montoPagado - montoBaseEsperado).toFixed(2))
            : 0;
          const propinaPrevia = Number(ventaData.propina) || 0;
          const propina = propinaTerminal > 0 ? propinaTerminal : propinaPrevia;

          // El ingreso real de la VENTA (estrictamente SIN propina y SIN saldo monedero ya contabilizado el día de recarga)
          const montoVentaSinPropina = isDepositSale
            ? montoPagado
            : isCombined
              ? Math.max(0, montoOriginal - anticipoPrevio - descuentoCoins - pagoMonedero)
              : Math.max(0, Math.min(montoBaseEsperado, parseFloat((montoPagado - propina).toFixed(2))));

          let propinaDetalles = ventaData.propina_detalles;
          if (propina > 0 && (!Array.isArray(propinaDetalles) || propinaDetalles.length === 0) && Array.isArray(ventaData.items)) {
            const uniqueBarberos = Array.from(new Set(ventaData.items.map(i => i.barbero_id).filter(Boolean)));
            if (uniqueBarberos.length > 0) {
              const splitAmt = parseFloat((propina / uniqueBarberos.length).toFixed(2));
              propinaDetalles = uniqueBarberos.map(bId => ({
                barbero_id: bId,
                monto: splitAmt
              }));
            }
          }

          // Calculate dynamic status for update (comparando contra montoBaseEsperado en liquidaciones)
          const targetFullPayThreshold = isDepositSale ? montoOriginal : montoBaseEsperado;
          const isFullPay = targetFullPayThreshold === 0 || montoPagado >= (targetFullPayThreshold * 0.99);
          const saldoPendiente = isFullPay
            ? 0
            : Math.max(0, (isDepositSale ? montoOriginal : montoBaseEsperado) - montoVentaSinPropina);

          let didDeductWalletNow = false;
          if (isFullPay && pagoMonedero > 0 && !ventaData.monedero_descontado && saleClientRef && saleClientDoc && saleClientDoc.exists) {
            const cData = saleClientDoc.data() || {};
            const prevWallet = readClientWalletNum(cData);
            const nextWallet = Math.max(0, Math.round((prevWallet - pagoMonedero) * 100) / 100);
            t.update(saleClientRef, {
              saldo_monedero: nextWallet,
              saldoMonedero: nextWallet,
              saldo_pase_alfa: nextWallet
            });
            const movSpendRef = admin.firestore().collection('movimientos_monedero').doc(`mov_spend_${external_reference}`);
            t.set(movSpendRef, {
              id: `mov_spend_${external_reference}`,
              cliente_id: saleClientDoc.id,
              cliente_nombre: [cData.nombre, cData.apellido].filter(Boolean).join(' ').trim() || ventaData.cliente_nombre || '',
              tipo: 'consumo_venta',
              es_abono: false,
              monto: pagoMonedero,
              saldo_anterior: prevWallet,
              saldo_nuevo: nextWallet,
              metodo_pago: 'monedero',
              referencia_id: external_reference,
              local_id: ventaData.local_id || 'default',
              concepto: 'Pago combinado con Saldo Pase Alfa + Terminal Point',
              creado_por_id: ventaData.creado_por_id || 'terminal_point',
              creado_por_nombre: ventaData.creado_por_nombre || 'Recepción',
              fecha: new Date()
            });
            didDeductWalletNow = true;
          }

          const updatedSaleFields = {
            pago_estado: isFullPay ? 'Pagado' : 'deposit_paid',
            mercado_pago_status: status,
            mercado_pago_id: String(paymentInfo.id),
            monto_pagado_real: montoVentaSinPropina,
            monto_cobrado_terminal: montoPagado,
            saldo_pendiente: saldoPendiente,
            propina: propina,
            ...(didDeductWalletNow ? { monedero_descontado: true } : {}),
            ...(propinaDetalles ? { propina_detalles: propinaDetalles } : {}),
            fecha_pago: new Date(),
            // Add terminal info for tracking
            mp_store_id: paymentInfo.store_id || null,
            mp_pos_id: paymentInfo.pos_id || null
          };

          // Verificar si recepción ya confirmó manualmente otro documento de venta para la misma cita
          // IMPORTANTE: Si esta venta es un cobro adicional en Estación (tipo_venta === 'extra_estacion'),
          // JAMÁS fusionarla ni eliminarla contra la venta original del Kiosco.
          const isExtraEstacionSale = ventaData.tipo_venta === 'extra_estacion';
          const isKioscoCheckinSale = ventaData.origen_cobro === 'kiosco' || ventaData.origen === 'kiosco';
          let existingManualPaidDoc = null;
          const stalePendingDocs = [];
          const depositSiblingDocs = [];

          if (!isExtraEstacionSale && siblingSalesSnap && !siblingSalesSnap.empty) {
            siblingSalesSnap.docs.forEach(sDoc => {
              if (sDoc.id === external_reference) return;
              const sData = sDoc.data() || {};
              if (sData.tipo_venta === 'extra_estacion') return;
              const sIsDep = Boolean(sData.tipo_venta === 'anticipo' || sDoc.id.startsWith('deposit_') || sData.pago_estado === 'deposit_paid');
              if (sIsDep) {
                depositSiblingDocs.push(sDoc);
              } else if (sData.pago_estado === 'Pagado') {
                existingManualPaidDoc = sDoc;
              } else if (sData.pago_estado === 'Pendiente' || sData.pago_estado === 'pendiente') {
                stalePendingDocs.push(sDoc);
              }
            });
          }

          // Limpiar intentos pendientes huérfanos de la misma cita para evitar duplicados
          for (const staleDoc of stalePendingDocs) {
            const staleCancelRef = admin.firestore().collection('ventas_canceladas').doc(staleDoc.id);
            t.set(staleCancelRef, {
              ...staleDoc.data(),
              cancelado_en: new Date(),
              motivo_cancelacion: `superseded_by_approved_terminal_${external_reference}`
            });
            t.delete(staleDoc.ref);
          }

          // Si es liquidación de cita con anticipo previo, marcar el documento de anticipo como absorbido/completado
          if (!isDepositSale && isFullPay && depositSiblingDocs.length > 0) {
            const targetAbsorbingId = existingManualPaidDoc ? existingManualPaidDoc.id : external_reference;
            for (const depDoc of depositSiblingDocs) {
              t.update(depDoc.ref, {
                saldo_pendiente: 0,
                status: 'completed',
                absorbed_in_sale_id: targetAbsorbingId
              });
            }
          }

          // NOW WRITE to Sale
          if (existingManualPaidDoc && !isDepositSale) {
            t.update(existingManualPaidDoc.ref, updatedSaleFields);
            if (!isRecoveredFromCancel && ventaDoc.exists) {
              t.set(ventaCanceladaRef, {
                ...ventaData,
                cancelado_en: new Date(),
                motivo_cancelacion: `merged_into_manual_sale_${existingManualPaidDoc.id}`
              });
              t.delete(ventaRef);
            } else if (ventaCanceladaDoc.exists) {
              t.update(ventaCanceladaRef, {
                motivo_cancelacion: `merged_into_manual_sale_${existingManualPaidDoc.id}`
              });
            }
          } else if (isRecoveredFromCancel) {
            const restoredData = { ...ventaData, ...updatedSaleFields };
            delete restoredData.cancelado_en;
            delete restoredData.motivo_cancelacion;
            t.set(ventaRef, restoredData);
            t.delete(ventaCanceladaRef);
          } else {
            t.update(ventaRef, updatedSaleFields);
          }

          // NOW WRITE to Linked Reservation (CÓDIGO CORREGIDO)
          if (reservaDoc && reservaDoc.exists && !isExtraEstacionSale) {
            const existingResData = reservaDoc.data() || {};
            if (isDepositSale) {
              t.update(reservaRef, {
                pago_estado: isFullPay ? 'Pagado' : 'deposit_paid',
                estado: (existingResData.estado === 'Asiste' || existingResData.estado === 'Completado') ? existingResData.estado : 'Confirmado',
                saldo_pendiente: saldoPendiente,
                anticipo_pagado: montoPagado,
                anticipoPagado: montoPagado,
                monto_anticipo: montoPagado,
                monto_pagado: montoPagado,
                monto_pagado_real: montoPagado,
                metodo_pago_anticipo: 'mercadopago',
                deposit_payment_id: String(paymentInfo.id),
                deposit_paid_at: new Date(),
                motivo_cancelacion: admin.firestore.FieldValue.delete(),
                cancelada_automaticamente: admin.firestore.FieldValue.delete(),
                cancelado_en: admin.firestore.FieldValue.delete()
              });
            } else {
              const nextEstado = isKioscoCheckinSale
                ? ((existingResData.estado === 'Asiste' || existingResData.estado === 'Completado' || existingResData.estado === 'En atención') ? existingResData.estado : 'En espera')
                : (isFullPay ? 'Asiste' : ((existingResData.estado === 'Asiste' || existingResData.estado === 'Completado') ? existingResData.estado : 'Confirmado'));
              t.update(reservaRef, {
                pago_estado: isFullPay ? 'Pagado' : 'deposit_paid',
                estado: nextEstado,
                saldo_pendiente: saldoPendiente,
                monto_pagado: isFullPay ? montoOriginal : (anticipoPrevio + montoVentaSinPropina),
                monto_pagado_real: isFullPay ? montoOriginal : (anticipoPrevio + montoVentaSinPropina),
                motivo_cancelacion: admin.firestore.FieldValue.delete(),
                cancelada_automaticamente: admin.firestore.FieldValue.delete(),
                cancelado_en: admin.firestore.FieldValue.delete()
              });
            }
          }
          markProcessedInTx();
          console.log(`[vFinal] Custom: Venta ${external_reference} updated (recovered=${isRecoveredFromCancel}, saleAmt=${montoVentaSinPropina}, tip=${propina}).`);
          return;
        }

        // CASE 2: It is a Reservation (Online Booking / Advance Payment flow)
        const reservaRef = admin.firestore().collection('reservas').doc(external_reference);
        const saleRef = admin.firestore().collection('ventas').doc(external_reference);
        const [reservaDoc, saleDoc] = await Promise.all([
          t.get(reservaRef),
          t.get(saleRef)
        ]);

        if (reservaDoc.exists) {
          // Update Reservation (con bloqueo anti-sobreventa si fue cancelada por tolerancia de 30 min)
          const reservaData = reservaDoc.data() || {};
          const pagadoAhora = Number(transaction_amount || 0);
          const isAutoExpiredCancelled =
            reservaData.estado === 'Cancelado' &&
            Boolean(reservaData.cancelada_automaticamente || /tiempo|tolerancia|expir/i.test(String(reservaData.motivo_cancelacion || '')));

          if (isAutoExpiredCancelled && reservaData.fecha) {
            const sameDayResSnap = await t.get(
              admin.firestore().collection('reservas').where('fecha', '==', reservaData.fecha)
            );
            const proId = reservaData.barbero_id || reservaData.profesionalId;
            const rStart = String(reservaData.hora_inicio || reservaData.time || '');
            const rEnd = String(reservaData.hora_fin || reservaData.endTime || '');
            const occupied = sameDayResSnap.docs.some((oDoc) => {
              if (oDoc.id === reservaDoc.id) return false;
              const o = oDoc.data() || {};
              if (/cancelad|no asiste/i.test(String(o.estado || ''))) return false;
              const sameBarber =
                o.barbero_id === proId ||
                o.profesionalId === proId ||
                (Array.isArray(o.items) && o.items.some((it) => it && it.barbero_id === proId));
              const oStart = String(o.hora_inicio || o.time || '');
              const oEnd = String(o.hora_fin || o.endTime || '');
              return sameBarber && rStart && rEnd && oStart && oEnd && rStart < oEnd && rEnd > oStart;
            });

            if (occupied) {
              let lateClientDoc = null;
              let lateClientRef = null;
              if (reservaData.cliente_id) {
                lateClientRef = admin.firestore().collection('clientes').doc(String(reservaData.cliente_id));
                lateClientDoc = await t.get(lateClientRef);
              }
              if (lateClientRef && lateClientDoc && lateClientDoc.exists && pagadoAhora > 0) {
                const lc = lateClientDoc.data() || {};
                const prevBal = readClientWalletNum(lc);
                const nextBal = Math.round((prevBal + pagadoAhora) * 100) / 100;
                t.update(lateClientRef, {
                  saldo_monedero: nextBal,
                  saldoMonedero: nextBal,
                  saldo_pase_alfa: nextBal
                });
                t.set(admin.firestore().collection('movimientos_monedero').doc(`mov_late_${external_reference}`), {
                  id: `mov_late_${external_reference}`,
                  cliente_id: lateClientDoc.id,
                  cliente_nombre: [lc.nombre, lc.apellido].filter(Boolean).join(' ').trim() || reservaData.cliente_nombre || 'Cliente',
                  tipo: 'abono_pago_tardio_conflicto',
                  es_abono: true,
                  monto: pagadoAhora,
                  saldo_anterior: prevBal,
                  saldo_nuevo: nextBal,
                  metodo_pago: 'mercadopago',
                  referencia_id: external_reference,
                  local_id: reservaData.local_id || 'default',
                  concepto: `Abono automático a Saldo Pase Alfa por pago tardío con horario ya ocupado (${reservaData.fecha} ${rStart})`,
                  creado_por_id: 'system_webhook',
                  creado_por_nombre: 'Webhook Mercado Pago',
                  fecha: new Date()
                });
              }
              t.update(reservaRef, {
                cancelada_pago_tardio_conflicto: true,
                mercado_pago_id: String(paymentInfo.id),
                pago_tardio_acreditado_a_monedero: Boolean(lateClientDoc && lateClientDoc.exists)
              });
              t.set(admin.firestore().collection('audit_logs').doc(), {
                action: 'PAGO_TARDIO_CITA_EXPIRADA_CONFLICTO',
                details: `Pago MP #${paymentInfo.id} ($${pagadoAhora} MXN) recibido para cita expirada ${external_reference}, pero el horario ya fue ocupado. Monto abonado al Saldo Pase Alfa del cliente.`,
                severity: 'warning',
                entityId: external_reference,
                timestamp: new Date()
              });
              markProcessedInTx();
              return { sendEmail: false };
            }
          }

          const gIds = Array.isArray(reservaData.grupo_reservas_ids)
            ? Array.from(new Set(reservaData.grupo_reservas_ids.map((id) => String(id || '').trim()).filter((id) => id && id !== external_reference)))
            : [];
          const groupSiblingDocs = [];
          if (gIds.length > 0) {
            for (const gid of gIds) {
              const sibRef = admin.firestore().collection('reservas').doc(gid);
              const sibSnap = await t.get(sibRef);
              if (sibSnap.exists) groupSiblingDocs.push({ ref: sibRef, doc: sibSnap });
            }
          }

          const itemsSum = Array.isArray(reservaData.items)
            ? reservaData.items.reduce((acc, it) => acc + (Number(it.precio || it.price || 0) * (Number(it.cantidad) || 1)), 0)
            : 0;
          const singleTotal = Number(reservaData.totalAmount || reservaData.precio || reservaData.total || itemsSum || 0);
          const hasGroupSiblings = groupSiblingDocs.length > 0;
          const siblingsSum = groupSiblingDocs.reduce((acc, s) => {
            const sd = s.doc.data() || {};
            const sSum = Array.isArray(sd.items)
              ? sd.items.reduce((a, it) => a + (Number(it.precio || it.price || 0) * (Number(it.cantidad) || 1)), 0)
              : 0;
            return acc + Number(sd.totalAmount || sd.precio || sd.total || sSum || 0);
          }, 0);
          const rawTotal = hasGroupSiblings ? Math.max(Number(reservaData.total_grupo || 0), singleTotal + siblingsSum) : singleTotal;
          const total = rawTotal > 0 ? rawTotal : pagadoAhora;
          const isFullPay = total > 0 && pagadoAhora >= (total * 0.99); // Tolerance
          const saldoPendiente = isFullPay ? 0 : Math.max(0, total - pagadoAhora);
          const primarySharePaid = hasGroupSiblings && total > 0
            ? (isFullPay ? singleTotal : Math.min(singleTotal, Math.round((pagadoAhora * (singleTotal / total)) * 100) / 100))
            : pagadoAhora;
          const primarySaldo = isFullPay ? 0 : Math.max(0, Math.round((singleTotal - primarySharePaid) * 100) / 100);

          t.update(reservaRef, {
            pago_estado: isFullPay ? 'Pagado' : 'deposit_paid', // Dynamic Status
            estado: (reservaData.estado === 'Asiste' || reservaData.estado === 'Completado') ? reservaData.estado : 'Confirmado',
            total: hasGroupSiblings ? singleTotal : total,
            precio: hasGroupSiblings ? singleTotal : total,

            // Record Financials
            deposit_payment_id: String(paymentInfo.id),
            deposit_paid_at: new Date(),
            anticipo_esperado: reservaData.anticipo_esperado || primarySharePaid,
            monto_anticipo: primarySharePaid,
            anticipo_pagado: primarySharePaid,
            anticipoPagado: primarySharePaid,
            monto_pagado: primarySharePaid,
            monto_pagado_real: primarySharePaid,
            saldo_pendiente: hasGroupSiblings ? primarySaldo : saldoPendiente,
            metodo_pago_anticipo: 'mercadopago'
          });

          if (hasGroupSiblings) {
            for (const sib of groupSiblingDocs) {
              const sd = sib.doc.data() || {};
              const sSum = Array.isArray(sd.items)
                ? sd.items.reduce((a, it) => a + (Number(it.precio || it.price || 0) * (Number(it.cantidad) || 1)), 0)
                : 0;
              const sTotal = Number(sd.totalAmount || sd.precio || sd.total || sSum || 0);
              const sSharePaid = isFullPay ? sTotal : (total > 0 ? Math.min(sTotal, Math.round((pagadoAhora * (sTotal / total)) * 100) / 100) : 0);
              const sSaldo = isFullPay ? 0 : Math.max(0, Math.round((sTotal - sSharePaid) * 100) / 100);
              t.update(sib.ref, {
                pago_estado: isFullPay ? 'Pagado' : 'deposit_paid',
                estado: (sd.estado === 'Asiste' || sd.estado === 'Completado') ? sd.estado : 'Confirmado',
                deposit_payment_id: String(paymentInfo.id),
                deposit_paid_at: new Date(),
                monto_anticipo: sSharePaid,
                anticipo_pagado: sSharePaid,
                anticipoPagado: sSharePaid,
                monto_pagado: sSharePaid,
                monto_pagado_real: sSharePaid,
                saldo_pendiente: sSaldo,
                metodo_pago_anticipo: 'mercadopago'
              });
            }
          }

          if (!saleDoc.exists) {
            const saleData = {
              id: external_reference,
              fecha_hora_venta: new Date(),
              fecha_pago: new Date(),
              cliente_id: reservaData.cliente_id,
              cliente_nombre: reservaData.cliente_nombre || '',
              local_id: reservaData.local_id || 'default',
              professional_id: reservaData.barbero_id || null,
              items: reservaData.items || [],
              subtotal: total,
              total: total,
              descuento: { tipo: 'fixed', valor: 0, monto: 0 },
              metodo_pago: 'mercadopago',
              pago_estado: isFullPay ? 'Pagado' : 'deposit_paid', // Dynamic Status
              tipo: 'anticipo',
              tipo_venta: 'anticipo',
              mercado_pago_id: String(paymentInfo.id),
              mercado_pago_status: 'approved',
              monto_pagado_real: pagadoAhora,
              monto_anticipo: pagadoAhora,
              anticipoPagado: pagadoAhora,
              anticipo_pagado: pagadoAhora,
              monto_pagado: pagadoAhora,
              origen: reservaData.canal_reserva || 'web_publica',
              estado: 'completed',
              status: 'completed',
              reservationId: external_reference, // Link directly
              saldo_pendiente: saldoPendiente,
              detalle_pago_combinado: {
                efectivo: 0,
                tarjeta: pagadoAhora,
                transferencia: 0,
                pagos_en_linea: 0
              }
            };
            t.set(saleRef, saleData);
            console.log(`[vFinal] Created 'ventas' doc (Case 2) for Reservation ${external_reference}`);
          }

          markProcessedInTx();
          console.log(`[vFinal] Custom: Direct Reservation ${external_reference} CONFIRMED.`);
          return { sendEmail: true, reservationId: external_reference, clientId: reservaData.cliente_id, localId: reservaData.local_id };
        }

        // CASE 3: Reservation NOT FOUND (Created via Metadata / Late Creation)
        console.log(`[vFinal] Reservation ${external_reference} not found. Checking metadata for creation...`);

        // SECURITY: Usar solo metadata autoritativa de Mercado Pago API (jamás body no firmado)
        const effectiveMetadata = paymentInfo.metadata || {};

        // Log keys to debug snakification or missing data
        console.log(`[vFinal] Metadata Keys Available: ${Object.keys(effectiveMetadata).join(', ')}`);

        // Robust Access: Try snake_case (standard), camelCase fallback, and mp_checkout_drafts preload
        const bookingJson = effectiveMetadata.booking_json || effectiveMetadata.booking_JSON || effectiveMetadata.bookingJson || preloadedBookingJson;

        if (bookingJson) {
          let bookings = [];
          try {
            bookings = JSON.parse(bookingJson);
          } catch (e) {
            console.error("[vFinal] CRITICAL: Error parsing booking_json:", e);
            console.error("[vFinal] Raw booking_json:", bookingJson);
          }

          if (Array.isArray(bookings) && bookings.length > 0) {
            if (txProcessedSnap.exists && reservaDoc.exists) {
              return;
            }
            console.log(`[vFinal] Found ${bookings.length} bookings to create from metadata.`);


            const saleItems = [];
            let saleTotal = 0;
            let clientIdForSale = null;
            let localIdForSale = 'default';
            let primaryReservationId = null;

            const clientsRef = admin.firestore().collection('clientes');
            const clientConfigRef = admin.firestore().collection('configuracion').doc('clientes');
            const clientConfigSnap = await t.get(clientConfigRef);
            const autoClientNumber = clientConfigSnap.exists ? (clientConfigSnap.data().autoClientNumber !== false) : true;
            let nextClientNumberBase = 1;
            if (autoClientNumber) {
              try {
                const maxSnap = await t.get(clientsRef.orderBy('numero_cliente', 'desc').limit(1));
                if (!maxSnap.empty) {
                  const maxVal = Number(maxSnap.docs[0].data().numero_cliente);
                  if (!isNaN(maxVal)) nextClientNumberBase = maxVal + 1;
                }
              } catch (e) {
                console.warn("[vFinal] Error auto-generating client number:", e);
              }
            }

            // FASE 1 (SOLO LECTURAS): Resolver todos los clientes antes de ejecutar escrituras t.set/t.update
            const resolvedClientsByKey = new Map();
            const clientUpdatesToApply = new Map();
            const newClientsToCreate = [];

            for (const booking of bookings) {
              const clientData = booking.client || {};
              const emailKey = String(clientData.email || '').trim().toLowerCase();
              const phoneClean = String(clientData.phone || '').replace(/\D/g, "").slice(-10);
              const lookupKey = emailKey || phoneClean || `anon_${bookings.indexOf(booking)}`;

              if (resolvedClientsByKey.has(lookupKey)) continue;

              let clientQuery = emailKey
                ? await t.get(clientsRef.where('correo', '==', emailKey).limit(1))
                : { empty: true, docs: [] };

              if (clientQuery.empty && phoneClean) {
                clientQuery = await t.get(clientsRef.where('telefono', '==', phoneClean).limit(1));
              }

              if (!clientQuery.empty) {
                const existingDoc = clientQuery.docs[0];
                const existingData = existingDoc.data() || {};
                resolvedClientsByKey.set(lookupKey, existingDoc.id);
                if (emailKey && !existingData.correo && !existingData.email) {
                  clientUpdatesToApply.set(existingDoc.id, { ref: clientsRef.doc(existingDoc.id), correo: emailKey });
                }
              } else {
                const newClientRef = clientsRef.doc();
                const assignedNum = autoClientNumber ? nextClientNumberBase++ : undefined;
                resolvedClientsByKey.set(lookupKey, newClientRef.id);
                newClientsToCreate.push({
                  ref: newClientRef,
                  data: {
                    nombre: clientData.name || 'Cliente',
                    apellido: clientData.lastName || '',
                    correo: clientData.email || '',
                    telefono: phoneClean || clientData.phone || '',
                    creado_en: admin.firestore.FieldValue.serverTimestamp(),
                    origen: 'web_publica',
                    ...(assignedNum !== undefined ? { numero_cliente: assignedNum } : {}),
                  }
                });
              }
            }

            // Precalcular totales para dividir anticipo_pagado proporcionalmente cuando hay múltiples citas ("Por Separado")
            const preparedBookings = bookings.map((booking, idx) => {
              const isBookingLocked = booking.professional_lock !== undefined ? Boolean(booking.professional_lock) : true;
              let resItems = [];
              if (booking.items && Array.isArray(booking.items) && booking.items.length > 0) {
                resItems = booking.items.map(i => ({
                  id: i.id,
                  servicio: i.tipo === 'servicio' ? i.nombre : null,
                  barbero_id: i.barbero_id || booking.professionalId,
                  professional_lock: i.professional_lock !== undefined ? Boolean(i.professional_lock) : isBookingLocked,
                  nombre: i.nombre,
                  tipo: i.tipo || 'servicio',
                  precio: Number(i.precio || 0)
                }));
              } else {
                resItems = (booking.serviceIds || []).map((sid, sIdx) => ({
                  id: sid,
                  servicio: booking.serviceNames?.[sIdx] || 'Servicio',
                  barbero_id: booking.professionalId,
                  professional_lock: isBookingLocked,
                  nombre: booking.serviceNames?.[sIdx] || 'Servicio',
                  tipo: 'servicio',
                  precio: Number(booking.servicePrices?.[sIdx] || 0)
                }));
              }
              const calculatedTotal = resItems.reduce((acc, curr) => acc + curr.precio, 0);
              const bTotalParam = Number(booking.totalAmount || 0);
              const bTotal = bTotalParam > 0 ? bTotalParam : calculatedTotal;
              return { booking, idx, isBookingLocked, resItems, bTotal };
            });

            saleTotal = preparedBookings.reduce((acc, p) => acc + p.bTotal, 0);
            const totalPaidTx = Number(transaction_amount || 0);

            // FASE 2 (SOLO ESCRITURAS): Aplicar altas/actualizaciones de clientes y crear reservas + venta
            for (const cu of clientUpdatesToApply.values()) {
              t.update(cu.ref, { correo: cu.correo });
            }
            for (const nc of newClientsToCreate) {
              t.set(nc.ref, nc.data);
            }

            for (const item of preparedBookings) {
              const { booking, idx, isBookingLocked, resItems, bTotal } = item;
              const clientData = booking.client || {};
              const emailKey = String(clientData.email || '').trim().toLowerCase();
              const phoneClean = String(clientData.phone || '').replace(/\D/g, "").slice(-10);
              const lookupKey = emailKey || phoneClean || `anon_${idx}`;
              const clientId = resolvedClientsByKey.get(lookupKey) || null;

              if (!clientIdForSale) clientIdForSale = clientId;
              saleItems.push(...resItems);
              localIdForSale = booking.locationId || 'default';

              const resId = booking.id || admin.firestore().collection('reservas').doc().id;
              if (!primaryReservationId) primaryReservationId = resId;
              const newResRef = admin.firestore().collection('reservas').doc(resId);

              const proportion = saleTotal > 0 ? bTotal / saleTotal : 1 / Math.max(1, preparedBookings.length);
              const bookingPaidShare = Math.min(bTotal, Math.round(totalPaidTx * proportion * 100) / 100);

              const paymentType = booking.paymentType;
              let finalStatus = 'deposit_paid';
              if (paymentType === 'deposit') {
                finalStatus = 'deposit_paid';
              } else if (paymentType === 'full') {
                finalStatus = 'Pagado';
              } else {
                const isPaid = bTotal > 0.01 && bookingPaidShare >= (bTotal - 0.05);
                finalStatus = isPaid ? 'Pagado' : 'deposit_paid';
              }
              const finalBookingPaid = finalStatus === 'Pagado' ? bTotal : bookingPaidShare;

              const reservaToCreate = {
                cliente_id: clientId,
                local_id: booking.locationId,
                professional_id: booking.professionalId,
                barbero_id: booking.professionalId,
                professional_lock: isBookingLocked,
                fecha: booking.date,
                hora_inicio: booking.time,
                hora_fin: booking.endTime,
                duracion: booking.duration,
                estado: finalStatus === 'Pagado' ? 'Asiste' : 'Confirmado',
                pago_estado: finalStatus,
                items: resItems,
                servicio: resItems.map(i => i.nombre).join(', '),
                total: bTotal,
                anticipo_pagado: finalBookingPaid,
                anticipoPagado: finalBookingPaid,
                monto_pagado_real: finalBookingPaid,
                saldo_pendiente: Math.max(0, Math.round((bTotal - finalBookingPaid) * 100) / 100),
                deposit_payment_id: String(paymentInfo.id),
                deposit_paid_at: new Date(),
                metodo_pago_anticipo: 'mercadopago',
                creado_en: admin.firestore.FieldValue.serverTimestamp(),
                origen: 'web_publica_pago_anticipado',
                canal_reserva: 'web_publica'
              };

              t.set(newResRef, reservaToCreate);
              console.log(`[vFinal] Created Reservation ${newResRef.id} from metadata (share=$${finalBookingPaid}).`);
            }

            // 3. Create Aggregate Sale (Venta)
            // Use 'external_reference' as Sale ID (Matches Payment ID/Ref)
            const saleRef = admin.firestore().collection('ventas').doc(external_reference);

            // Calculate Global Status based on first booking's intent (usually identical for all in cart)
            // Calculate Global Status based on first booking's intent
            const firstBooking = bookings[0];
            let globalStatus = 'deposit_paid';

            // --- CORRECCIÓN: Definimos la variable AQUÍ AFUERA para que sea global ---
            const amountPaid = Number(transaction_amount || 0);
            // -----------------------------------------------------------------------

            if (firstBooking?.paymentType === 'deposit') {
              globalStatus = 'deposit_paid';
            } else if (firstBooking?.paymentType === 'full') {
              globalStatus = 'Pagado';
            } else {
              // Usamos la variable que definimos arriba
              const isFullPayment = (saleTotal > 0.01) && (amountPaid >= (saleTotal - 0.01));
              globalStatus = isFullPayment ? 'Pagado' : 'deposit_paid';
            }

            // Calculamos el balance usando la misma variable
            const remainingBalance = saleTotal > amountPaid ? (saleTotal - amountPaid) : 0;

            const finalSale = {
              id: external_reference,
              // CRITICAL FIX: Link to the ACTUAL reservation ID we just created/used
              // accessing primaryReservationId falling back to external_reference
              reservationId: primaryReservationId || external_reference,
              fecha_hora_venta: admin.firestore.FieldValue.serverTimestamp(),
              cliente_id: clientIdForSale,
              local_id: localIdForSale,
              items: saleItems,
              subtotal: saleTotal,
              total: saleTotal,
              descuento: { valor: 0, tipo: 'fixed' },
              metodo_pago: 'mercadopago',

              // Payment Status
              pago_estado: globalStatus,
              mercado_pago_id: String(paymentInfo.id),
              detalle_pago_combinado: {
                efectivo: 0,
                tarjeta: amountPaid
              },
              monto_pagado_real: amountPaid,
              saldo_pendiente: remainingBalance,

              origen: 'web_publica',
              status: remainingBalance > 0 ? 'completed' : 'completed', // Sale created is completed step, payment status differs
              creado_por_nombre: 'Sistema Online',
              creado_por_id: 'system',
              propina: 0
            };

            t.set(saleRef, finalSale);
            markProcessedInTx();
            console.log(`[vFinal] Created Aggregate Sale (Venta) ${external_reference} for financials.`);
            return { sendEmail: true, reservationId: primaryReservationId || external_reference, clientId: clientIdForSale, localId: localIdForSale };
          }
        }

        console.warn(`[vFinal] No Venta or Reserva found for ref ${external_reference} and no valid metadata to create.`);
      });
      console.log(`[vFinal] SUCCESS: Venta ${external_reference} processed.`);

      if (transactionResult && transactionResult.sendEmail) {
        await sendReservationConfirmationEmail(transactionResult.reservationId, transactionResult.clientId, transactionResult.localId);
      }

    } catch (error) {
      console.error('[vFinal] Error processing webhook:', error);
      response.status(500).send('ERROR');
      return;
    }

    response.status(200).send('OK');
  }
);

/**
 * =================================================================
 * CRON ENGINE: AUTOMATED MESSAGES
 * =================================================================
 * Runs every 15 minutes to check for:
 * 1. Birthdays
 * 2. Appointment Reminders
 * 3. Google Reviews
 */
exports.checkAutomatedMessages = onSchedule({
  schedule: "every 15 minutes",
  secrets: [mpAccessToken, resendApiKey]
}, async (event) => {
  await runAutomatedChecks();
});

exports.triggerManualChecks = onRequest({
  cors: true,
  secrets: [mpAccessToken, resendApiKey]
}, async (req, res) => {
  try {
    const decoded = await verifyBearerAuthHeader(req);
    const isAdmin = decoded ? await isGeneralAdminUser(decoded.uid, decoded.email) : false;
    if (!isAdmin) {
      return res.status(403).send("Forbidden: General Admin authentication required.");
    }
    await runAutomatedChecks();
    res.status(200).send("Automated checks executed successfully (Reminders sent if applicable).");
  } catch (e) {
    console.error("Manual Trigger Error:", e);
    res.status(500).send(e.message);
  }
});

async function sendClientPushNotification(db, clientId, clientData, payload) {
  try {
    if (!clientId || !clientData || clientData.notificaciones_activas_app === false) return;
    const title = String(payload?.title || 'VATOS ALFA').slice(0, 120);
    const body = String(payload?.body || '').slice(0, 320);
    if (!body) return;

    const notifCol = db.collection('clientes').doc(clientId).collection('notificaciones');
    const docId = payload?.dedupeKey ? String(payload.dedupeKey).replace(/[^a-zA-Z0-9_-]/g, '_') : notifCol.doc().id;
    await notifCol.doc(docId).set({
      id: docId,
      title,
      message: body,
      type: payload?.type || 'reminder',
      action: payload?.action || 'view_appointment',
      url: payload?.url || 'vatosalfa://citas',
      reservationId: payload?.reservationId || null,
      read: false,
      created_at: admin.firestore.FieldValue.serverTimestamp(),
    }, { merge: true }).catch(() => {});

    const rawTokens = [];
    if (typeof clientData.expoPushToken === 'string') rawTokens.push(clientData.expoPushToken);
    if (Array.isArray(clientData.expoPushTokens)) rawTokens.push(...clientData.expoPushTokens);
    if (typeof clientData.fcmToken === 'string') rawTokens.push(clientData.fcmToken);
    if (Array.isArray(clientData.fcmTokens)) rawTokens.push(...clientData.fcmTokens);
    const uniqueTokens = Array.from(new Set(rawTokens.map((t) => String(t || '').trim()).filter((t) => t.length >= 16)));
    const expoTokens = uniqueTokens.filter((t) => t.startsWith('ExponentPushToken[') || t.startsWith('ExpoPushToken['));
    const fcmTokens = uniqueTokens.filter((t) => !t.startsWith('ExponentPushToken[') && !t.startsWith('ExpoPushToken['));

    if (expoTokens.length > 0 && typeof fetch === 'function') {
      await fetch('https://exp.host/--/api/v2/push/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(expoTokens.map((to) => ({
          to,
          sound: 'default',
          title,
          body,
          priority: 'high',
          data: {
            type: payload?.type || 'reminder',
            action: payload?.action || 'view_appointment',
            url: payload?.url || 'vatosalfa://citas',
            reservationId: payload?.reservationId || '',
          },
        }))),
      }).catch(() => {});
    }

    if (fcmTokens.length > 0) {
      await admin.messaging().sendEachForMulticast({
        tokens: fcmTokens,
        notification: { title, body },
        data: {
          type: String(payload?.type || 'reminder'),
          action: String(payload?.action || 'view_appointment'),
          url: String(payload?.url || 'vatosalfa://citas'),
          reservationId: String(payload?.reservationId || ''),
        },
        android: { priority: 'high' },
      }).catch(() => {});
    }
  } catch (err) {
    console.warn('[Push Reminder] Non-fatal error:', err?.message || err);
  }
}

async function runAutomatedChecks() {
  console.log("Running Automated Checks (Email Reminders)...");
  const db = admin.firestore();

  // 1. Config & Setup
  const [reminderSettingsDoc, empresaSnap, emailConfigDoc] = await Promise.all([
    db.collection('configuracion').doc('recordatorios').get(),
    db.collection('empresa').limit(1).get(),
    db.collection('configuracion').doc('emails').get()
  ]);

  const reminderSettings = reminderSettingsDoc.exists ? reminderSettingsDoc.data() : {};
  const notifications = reminderSettings.notifications || {};
  const empresaConfig = !empresaSnap.empty ? empresaSnap.docs[0].data() : {};
  const emailConfig = emailConfigDoc.exists ? emailConfigDoc.data() : {};

  const senderName = empresaConfig.name || 'VATOS ALFA';
  const senderEmail = 'contacto@vatosalfa.com';
  const logoUrl = empresaConfig.logo_url || 'https://vatosalfa.com/logo.png';

  let apiKey = process.env.RESEND_API_KEY || "";
  try { if (resendApiKey && resendApiKey.value()) apiKey = resendApiKey.value(); } catch (e) { }
  const resend = new Resend(apiKey);

  // Timezone Handling (Mexico City)
  const timeZone = 'America/Mexico_City';
  const now = new Date();
  const getMexicoDate = (date) => {
    return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).format(date);
  };
  // Format: YYYY-MM-DD, HH:mm
  const mexicoNowStr = getMexicoDate(now);
  const [mDate, mTimePart] = mexicoNowStr.split(', ');
  // Note: format output depends on node version/locale (comma usually present in en-CA for separation? Actually en-CA is mostly YYYY-MM-DD). 
  // Let's use formatToParts for safety
  const parts = new Intl.DateTimeFormat('en-US', { timeZone, hour12: false, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(now);
  const p = (type) => parts.find(x => x.type === type).value;
  const nowMexicoYear = parseInt(p('year'));
  const nowMexicoMonth = parseInt(p('month')) - 1;
  const nowMexicoDay = parseInt(p('day'));
  const nowMexicoHour = parseInt(p('hour'));
  const nowMexicoMin = parseInt(p('minute'));

  const nowMexico = new Date(nowMexicoYear, nowMexicoMonth, nowMexicoDay, nowMexicoHour, nowMexicoMin);

  // 2. Appointment Reminders
  const remindConfig = notifications.appointment_reminder;
  if (remindConfig?.enabled !== false) {
    const hoursBefore = remindConfig.timing?.hours_before || 24;

    const targetEnd = new Date(nowMexico);
    targetEnd.setHours(targetEnd.getHours() + hoursBefore);

    // Query reservations for range
    const todayStr = `${nowMexicoYear}-${String(nowMexicoMonth + 1).padStart(2, '0')}-${String(nowMexicoDay).padStart(2, '0')}`;

    // Simple query: Get Today's and Tomorrow's reservations to scan
    const tomorrow = new Date(nowMexico);
    tomorrow.setDate(tomorrow.getDate() + 1);
    const tomorrowStr = `${tomorrow.getFullYear()}-${String(tomorrow.getMonth() + 1).padStart(2, '0')}-${String(tomorrow.getDate()).padStart(2, '0')}`;

    // Fetch potential reservations
    const snapToday = await db.collection('reservas').where('fecha', '==', todayStr).get();
    const snapTomorrow = await db.collection('reservas').where('fecha', '==', tomorrowStr).get();

    const candidates = [...snapToday.docs, ...snapTomorrow.docs];

    for (const doc of candidates) {
      const res = doc.data();
      if (res.estado !== 'Confirmado' && res.estado !== 'Pendiente' && res.estado !== 'Reservado') continue;
      if (res.reminderSent) continue;

      // Construct Reservation Time (Mexico)
      if (!res.fecha || !res.hora_inicio) continue;
      const [ry, rm, rd] = res.fecha.split('-').map(Number);
      const [rh, rmin] = res.hora_inicio.split(':').map(Number);
      const resDate = new Date(ry, rm - 1, rd, rh, rmin);

      // Check if in the past
      if (resDate < nowMexico) continue;

      // Check if within window
      if (resDate <= targetEnd) {
        // SEND REMINDER
        if (!res.cliente_id) continue;
        const clientDoc = await db.collection('clientes').doc(res.cliente_id).get();
        if (!clientDoc.exists) continue;
        const clientData = clientDoc.data();
        const email = clientData.correo || clientData.email;

        if (email && email.includes('@')) {
          console.log(`[Reminders] Sending to ${email} for ${res.fecha} ${res.hora_inicio}`);

          // Fetch Extra Data (Local & Professional) for Premium Template
          let localAddress = 'Dirección Principal';
          let localPhone = '4428727279';
          let professionalName = 'VATOS ALFA';

          if (res.local_id && res.local_id !== 'default') {
            const lDoc = await db.collection('locales').doc(res.local_id).get();
            if (lDoc.exists) {
              const ld = lDoc.data();
              localAddress = ld.address || ld.direccion || localAddress;
              localPhone = ld.phone || ld.telefono || localPhone;
            }
          }

          const profId = res.barbero_id || res.profesional_id;
          if (profId) {
            const pDoc = await db.collection('profesionales').doc(profId).get();
            if (pDoc.exists) {
              const pd = pDoc.data() || {};
              professionalName = pd.publicName || pd.name || pd.nombre || professionalName;
            }
          }

          // Template Configuration
          const tpl = remindConfig.template || {};
          const subjectText = (tpl.subject || '¡Recordatorio de Cita!').replace('{nombre}', clientData.nombre || '');
          const headlineText = (tpl.headline || '¡{nombre}, recordatorio de tu cita!').replace('{nombre}', clientData.nombre || 'Hola');
          const subHeadlineText = tpl.subHeadline || 'Reserva Agendada';
          const footerNoteText = tpl.footerNote || 'Te esperamos 5 minutos antes de tu cita.';
          const whatsappLabel = tpl.whatsappText || 'Contáctanos por WhatsApp';

          // Format Date
          let dateStr = res.fecha;
          try {
            const [y, m, d] = res.fecha.split('-').map(Number);
            const dateObj = new Date(y, m - 1, d);
            dateStr = dateObj.toLocaleDateString('es-MX', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });
          } catch (e) { }

          const timeStr = res.hora_inicio || '00:00';
          const whatsappLink = `https://wa.me/${localPhone.replace(/\D/g, '')}`;

          // Premium HTML Template
          const html = `
               <div style="font-family: 'Roboto', Arial, sans-serif; color: #333; max-width: 100%; padding: 20px; background-color: #f4f4f4;">
                <link href="https://fonts.googleapis.com/css2?family=Roboto:wght@400;700&display=swap" rel="stylesheet">
                <div style="max-width: 400px; margin: 0 auto; background-color: #ffffff; border-radius: 16px; overflow: hidden; box-shadow: 0 4px 6px rgba(0,0,0,0.1);">
                   <div style="background-color: #ffffff; padding: 25px 20px 10px 20px; text-align: center;">
                       <img src="${logoUrl}" alt="${senderName}" style="width: 100%; max-width: 280px; height: auto; object-fit: contain;" />
                   </div>
                   <div style="padding: 25px;">
                        <h2 style="color: #333; text-align: center; margin-top: 5px; margin-bottom: 5px; font-family: 'Roboto', Arial, sans-serif; font-weight: 700; font-size: 24px; line-height: 1.2;">${headlineText}</h2>
                        <p style="text-align: center; color: #999; font-size: 0.9em; margin-bottom: 25px;">${subHeadlineText}</p>
                        
                        <div style="margin-bottom: 25px; text-align: center;">
                            <div style="margin-bottom: 8px; font-family: 'Roboto', Arial, sans-serif; font-size: 1.4em; font-weight: 700; color: #333;">${res.servicio || 'Servicio'}</div>
                        </div>

                        <table style="width: 100%; border-collapse: separate; border-spacing: 0 12px;">
                             <tr>
                                <td style="width: 24px; vertical-align: middle;"><img src="https://cdn-icons-png.flaticon.com/512/2693/2693507.png" width="20" style="display: block; filter: invert(21%) sepia(35%) saturate(6970%) hue-rotate(209deg) brightness(93%) contrast(101%);"></td> 
                                <td style="font-weight: 600; font-size: 1em; color: #444; vertical-align: middle; padding-left: 12px;">${dateStr}</td>
                             </tr>
                             <tr>
                                <td style="width: 24px; vertical-align: middle;"><img src="https://cdn-icons-png.flaticon.com/512/2972/2972531.png" width="20" style="display: block; filter: invert(21%) sepia(35%) saturate(6970%) hue-rotate(209deg) brightness(93%) contrast(101%);"></td>
                                <td style="font-weight: 600; font-size: 1em; color: #444; vertical-align: middle; padding-left: 12px;">${timeStr}</td>
                             </tr>
                             <tr>
                                 <td style="width: 24px; vertical-align: middle;"><img src="https://cdn-icons-png.flaticon.com/512/1077/1077114.png" width="20" style="display: block; filter: invert(21%) sepia(35%) saturate(6970%) hue-rotate(209deg) brightness(93%) contrast(101%);"></td>
                                 <td style="font-weight: 600; font-size: 1em; color: #444; vertical-align: middle; padding-left: 12px;">${professionalName}</td>
                             </tr>
                             <tr>
                                 <td style="width: 24px; vertical-align: middle;"><img src="https://cdn-icons-png.flaticon.com/512/535/535239.png" width="20" style="display: block; filter: invert(21%) sepia(35%) saturate(6970%) hue-rotate(209deg) brightness(93%) contrast(101%);"></td>
                                 <td style="font-weight: 600; font-size: 1em; color: #444; vertical-align: middle; padding-left: 12px;">${localAddress}</td>
                             </tr>
                        </table>

                        <div style="background-color: #ffffff; color: #333; padding: 15px; border-radius: 8px; font-size: 0.9em; margin-top: 25px; text-align: center; border: 1px solid #000000;">
                           ${footerNoteText}
                        </div>

                        <div style="margin-top: 25px; text-align: left;">
                            <div style="margin-bottom: 12px; padding-left: 2px;">
                                <a href="${whatsappLink}" style="text-decoration: none; color: #333; display: inline-flex; align-items: center;">
                                    <img src="https://cdn-icons-png.flaticon.com/512/3670/3670051.png" width="20" style="margin-right: 12px;" alt="WhatsApp" />
                                    <span style="font-weight: 700; font-size: 1em;">${whatsappLabel}</span>
                                </a>
                            </div>
                            <div style="display: flex; align-items: center; color: #333; padding-left: 2px;">
                                 <img src="https://cdn-icons-png.flaticon.com/512/724/724664.png" width="20" style="margin-right: 12px; filter: invert(21%) sepia(35%) saturate(6970%) hue-rotate(209deg) brightness(93%) contrast(101%);" alt="Teléfono" />
                                 <span style="font-weight: 700; font-size: 1em;">${localPhone}</span>
                            </div>
                        </div>
                   </div>
                   <div style="background-color: #ffffff; padding: 20px; text-align: center; font-size: 0.75em; color: #bbb; border-top: 1px solid #f9f9f9;">
                        ${senderName}
                   </div>
                </div>
            </div>`;

          try {
            await resend.emails.send({
              from: `${senderName} <${senderEmail}>`,
              to: email,
              subject: `${subjectText} - ${senderName}`,
              html: html
            });

            await db.collection('reservas').doc(doc.id).update({ reminderSent: true });
            console.log(`[Reminders] Sent and Marked ${doc.id}`);
          } catch (err) {
            console.error(`[Reminders] Failed to send to ${doc.id}:`, err);
          }
        } else {
          await db.collection('reservas').doc(doc.id).update({
            reminderSent: true,
            reminderSkippedNoEmail: true,
          }).catch(() => {});
        }

        await sendClientPushNotification(db, res.cliente_id, clientData, {
          title: 'Recordatorio de Cita • VATOS ALFA',
          body: `Tu cita de ${res.servicio || 'Servicio'} es el ${res.fecha} a las ${res.hora_inicio || ''} hrs. ¡Te esperamos!`,
          type: 'reminder',
          action: 'view_appointment',
          url: 'vatosalfa://citas',
          reservationId: doc.id,
          dedupeKey: `reminder_${doc.id}`,
        });
      }
    }
  }
}

exports.backfillClientNumbers = onRequest(
  {
    cors: true,
    invoker: 'public',
  },
  async (request, response) => {
    try {
      const decoded = await verifyBearerAuthHeader(request);
      const isAdmin = decoded ? await isGeneralAdminUser(decoded.uid, decoded.email) : false;
      if (!isAdmin) {
        return response.status(403).send("Forbidden: General Admin authentication required.");
      }
      const db = admin.firestore();
      const clientsRef = db.collection('clientes');

      // 1. Find Max Current Number
      let currentMax = 0;
      const maxQuery = await clientsRef.orderBy('numero_cliente', 'desc').limit(1).get();
      if (!maxQuery.empty) {
        const val = Number(maxQuery.docs[0].data().numero_cliente);
        if (!isNaN(val)) currentMax = val;
      }

      console.log(`[Backfill] Current Max Number: ${currentMax}`);

      // 2. Find Clients without number
      // Note: Firestore doesn't easily support "where field is missing".
      // We process in batches or just get all (if dataset is small < 1000). 
      // Assuming small business, get all is safe.
      const allClients = await clientsRef.get();
      let updates = 0;
      let batch = db.batch();
      let batchCount = 0;

      // Sort by creation date to assign numbers chronologically
      const clientsToUpdate = [];
      allClients.forEach(doc => {
        const data = doc.data();
        if (!data.numero_cliente || data.numero_cliente === 0 || data.numero_cliente === 'N/A') {
          clientsToUpdate.push({ id: doc.id, ...data });
        }
      });

      // Sort: Oldest first
      clientsToUpdate.sort((a, b) => {
        const tA = a.creado_en?.toMillis?.() || 0;
        const tB = b.creado_en?.toMillis?.() || 0;
        return tA - tB;
      });

      console.log(`[Backfill] Found ${clientsToUpdate.length} clients to update.`);

      for (const client of clientsToUpdate) {
        currentMax++;
        const ref = clientsRef.doc(client.id);
        batch.update(ref, { numero_cliente: currentMax });
        batchCount++;
        updates++;

        if (batchCount >= 400) {
          await batch.commit();
          batch = db.batch();
          batchCount = 0;
        }
      }

      if (batchCount > 0) {
        await batch.commit();
      }

      response.status(200).send(`Backfill Complete. Updated ${updates} clients. New Max: ${currentMax}`);

    } catch (error) {
      console.error("Backfill Error:", error);
      response.status(500).send(error.message);
    }
  }
);

/**
 * Trigger: Send Email for FREE Reservations
 * Watch for new reservations where requires_upfront_payment is false
 */
exports.onReservationCreated = onDocumentCreated(
  {
    document: "reservas/{reservaId}",
    secrets: [resendApiKey],
    region: "us-central1"
  },
  async (event) => {
    const snap = event.data;
    if (!snap) return;
    const data = snap.data();
    const reservaId = event.params.reservaId;

    // Filter: Ignore Sandbox or Simulation reservations
    if (data.isSandbox || reservaId.startsWith('SANDBOX-') || data.origen === 'simulador' || data.canal_reserva === 'chatbot_sandbox') {
      return;
    }

    // Filter: Ignore Cancelled or Pending upfront payment (deposit payments send email via Mercado Pago webhook)
    if (data.estado === 'Cancelado' || (data.requiere_pago_anticipado && data.pago_estado === 'pending_payment')) {
      return;
    }

    // Wait a moment to ensure client data / server actions have fully settled
    await new Promise(r => setTimeout(r, 2500));

    // Re-check reservation in Firestore to avoid duplicate email if already sent (e.g. by Next.js Server Action)
    const freshSnap = await admin.firestore().collection('reservas').doc(reservaId).get();
    if (!freshSnap.exists) return;
    const freshData = freshSnap.data() || {};

    if (freshData.notifications && freshData.notifications.email_confirmation_sent) {
      console.log(`[Trigger] Reservation (${reservaId}) already had confirmation email sent. Skipping.`);
      return;
    }

    console.log(`[Trigger] Reservation Created (${reservaId}, origen: ${freshData.origen || data.origen}). Sending Email...`);
    await sendReservationConfirmationEmail(reservaId, freshData.cliente_id || data.cliente_id, freshData.local_id || data.local_id);
  }
);

/**
 * Helper: Send Reservation Confirmation Email
 * Triggered after successful booking payment/creation
 */
async function sendReservationConfirmationEmail(reservationId, clientId, localId) {
  try {
    console.log(`[Email] Starting email send for Res: ${reservationId}, Client: ${clientId}`);
    const db = admin.firestore();

    // 1. Fetch Data
    const [configEmailSnap, empresaQuerySnap, localSnap, clientSnap, resSnap, websiteSettingsSnap] = await Promise.all([
      db.collection('configuracion').doc('emails').get(),
      db.collection('empresa').limit(1).get(),
      db.collection('locales').doc(localId).get(),
      db.collection('clientes').doc(clientId).get(),
      db.collection('reservas').doc(reservationId).get(),
      db.collection('settings').doc('website').get()
    ]);

    const emailConfig = configEmailSnap.exists ? configEmailSnap.data() : {};
    const empresaConfig = !empresaQuerySnap.empty ? empresaQuerySnap.docs[0].data() : {};
    const localData = localSnap.exists ? localSnap.data() : {};
    const clientData = clientSnap.exists ? clientSnap.data() : {};
    const resData = resSnap.exists ? resSnap.data() : {};
    const websiteSettings = websiteSettingsSnap.exists ? websiteSettingsSnap.data() : {};

    // 3. Fetch Professional
    let professionalName = 'Un profesional de VATOS ALFA';
    let proId = resData.barbero_id || resData.professional_id;

    // Fallback: Check items array if top-level ID is missing
    if (!proId && resData.items && resData.items.length > 0) {
      proId = resData.items[0].barbero_id || resData.items[0].professional_id;
    }

    if (proId) {
      const proSnap = await db.collection('profesionales').doc(proId).get();
      if (proSnap.exists) {
        const pd = proSnap.data() || {};
        professionalName = pd.publicName || pd.name || pd.nombre || professionalName;
      }
    }

    const confirmationConfig = websiteSettings.confirmationEmailConfig || {};
    const isClientConfirmationEnabled = confirmationConfig.enabled !== false;

    if (isClientConfirmationEnabled) {
      const showDate = confirmationConfig.showDate !== false;
      const showTime = confirmationConfig.showTime !== false;
      const showProfessional = confirmationConfig.showProfessional !== false;
      const showLocation = confirmationConfig.showLocation !== false;
      const showServices = confirmationConfig.showServices !== false;

      const senderEmail = 'contacto@vatosalfa.com';
      const senderName = empresaConfig.name || 'VATOS ALFA Barber Shop';
      const recipientEmail = clientData.email || clientData.correo || resData.cliente_email || resData.customer?.correo;

      if (recipientEmail && recipientEmail.includes('@')) {
        const logoUrl = empresaConfig.logo_url || empresaConfig.icon_url || 'https://vatosalfa.com/logo.png';
        const secondaryColor = empresaConfig.theme?.secondaryColor || '#314177';
        const cardTextColor = '#ffffff';

        const localName = localData.name || 'Nuestra Barbería';
        const localAddress = localData.address || localData.direccion || '';
        const localPhone = localData.phone || localData.telefono || '';
        const yellowNote = websiteSettings.predefinedNotes || 'Favor de llegar 5 minutos antes de la hora de tu cita.';

        // Formatting
        const options = { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' };
        let dateObj = new Date();
        if (resData.fecha) {
          if (resData.fecha.toDate) dateObj = resData.fecha.toDate();
          else if (typeof resData.fecha === 'string') dateObj = new Date(resData.fecha.replace(/-/g, '/'));
        }
        const dateStr = dateObj.toLocaleDateString('es-MX', options);
        const timeStr = resData.hora_inicio || '00:00';

        const itemsListHtml = (resData.items || []).map(i =>
          `<div style="margin-bottom: 8px; font-family: 'Roboto', Arial, sans-serif; font-size: 1.4em; font-weight: 700; color: #333;">${i.nombre || i.servicio || 'Servicio'}</div>`
        ).join('');

        const signature = emailConfig.signature
          ? emailConfig.signature.replace(/\n/g, '<br>')
          : `<p style="margin: 5px 0;">${senderName}</p><p style="margin: 5px 0;">${localAddress}</p>`;

        // WhatsApp Link
        const whatsappLink = localPhone ? `https://wa.me/${localPhone.replace(/\D/g, '')}` : '#';

        // API Key
        let apiKey = process.env.RESEND_API_KEY || "";
        try { if (resendApiKey && resendApiKey.value()) apiKey = resendApiKey.value(); } catch (e) { }
        const resend = new Resend(apiKey);

        const htmlContent = `
               <div style="font-family: 'Roboto', Arial, sans-serif; color: #333; max-width: 100%; padding: 20px; background-color: #f4f4f4;">
                <!-- Font Import -->
                <link href="https://fonts.googleapis.com/css2?family=Roboto:wght@400;700&display=swap" rel="stylesheet">
                
                <!-- Main Card Container -->
                <div style="max-width: 400px; margin: 0 auto; background-color: #ffffff; border-radius: 16px; overflow: hidden; box-shadow: 0 4px 6px rgba(0,0,0,0.1);">
                    
                   <!-- Logo Header inside Card -->
                   <div style="background-color: #ffffff; padding: 25px 20px 10px 20px; text-align: center;">
                       <img src="${logoUrl}" alt="${senderName}" style="width: 100%; max-width: 280px; height: auto; object-fit: contain;" />
                   </div>

                   <div style="padding: 25px;">
                        <h2 style="color: ${secondaryColor}; text-align: center; margin-top: 5px; margin-bottom: 5px; font-family: 'Roboto', Arial, sans-serif; font-weight: 700; font-size: 24px; line-height: 1.2;">¡${clientData.nombre || 'Hola'}, tu cita está confirmada!</h2>
                        <p style="text-align: center; color: #999; font-size: 0.9em; margin-bottom: 25px;">Reserva #${resData.id || reservationId.substring(0, 8)}</p>
                        
                        <!-- Services Section -->
                        ${showServices ? `<div style="margin-bottom: 25px; text-align: center;">${itemsListHtml}</div>` : ''}

                        <!-- Details Table -->
                        <table style="width: 100%; border-collapse: separate; border-spacing: 0 12px;">
                             ${showDate ? `<tr>
                                <td style="width: 24px; vertical-align: middle;"><img src="https://cdn-icons-png.flaticon.com/512/2693/2693507.png" width="20" style="display: block; filter: invert(21%) sepia(35%) saturate(6970%) hue-rotate(209deg) brightness(93%) contrast(101%);"></td> 
                                <td style="font-weight: 600; font-size: 1em; color: #444; vertical-align: middle; padding-left: 12px;">${dateStr}</td>
                             </tr>` : ''}
                             
                             ${showTime ? `<tr>
                                <td style="width: 24px; vertical-align: middle;"><img src="https://cdn-icons-png.flaticon.com/512/2972/2972531.png" width="20" style="display: block; filter: invert(21%) sepia(35%) saturate(6970%) hue-rotate(209deg) brightness(93%) contrast(101%);"></td>
                                <td style="font-weight: 600; font-size: 1em; color: #444; vertical-align: middle; padding-left: 12px;">${timeStr}</td>
                             </tr>` : ''}

                             ${showProfessional ? `<tr>
                                 <td style="width: 24px; vertical-align: middle;"><img src="https://cdn-icons-png.flaticon.com/512/1077/1077114.png" width="20" style="display: block; filter: invert(21%) sepia(35%) saturate(6970%) hue-rotate(209deg) brightness(93%) contrast(101%);"></td>
                                 <td style="font-weight: 600; font-size: 1em; color: #444; vertical-align: middle; padding-left: 12px;">${professionalName}</td>
                             </tr>` : ''}

                             ${showLocation ? `<tr>
                                 <td style="width: 24px; vertical-align: middle;"><img src="https://cdn-icons-png.flaticon.com/512/535/535239.png" width="20" style="display: block; filter: invert(21%) sepia(35%) saturate(6970%) hue-rotate(209deg) brightness(93%) contrast(101%);"></td>
                                 <td style="font-weight: 600; font-size: 1em; color: #444; vertical-align: middle; padding-left: 12px;">${localAddress}</td>
                             </tr>` : ''}
                        </table>

                        <!-- Note Inside Card -->
                        <div style="background-color: #ffffff; color: #333; padding: 15px; border-radius: 8px; font-size: 0.9em; margin-top: 25px; text-align: center; border: 1px solid #000000;">
                           ${yellowNote}
                        </div>

                        <!-- Contact Section -->
                        <div style="margin-top: 25px; text-align: left;">
                            <!-- WhatsApp -->
                            <div style="margin-bottom: 12px; padding-left: 2px;">
                                <a href="${whatsappLink}" style="text-decoration: none; color: #333; display: inline-flex; align-items: center;">
                                    <img src="https://cdn-icons-png.flaticon.com/512/3670/3670051.png" width="20" style="margin-right: 12px;" alt="WhatsApp" />
                                    <span style="font-weight: 700; font-size: 1em;">Contáctanos por WhatsApp</span>
                                </a>
                            </div>
                            <!-- Phone -->
                            <div style="display: flex; align-items: center; color: #333; padding-left: 2px;">
                                 <img src="https://cdn-icons-png.flaticon.com/512/724/724664.png" width="20" style="margin-right: 12px; filter: invert(21%) sepia(35%) saturate(6970%) hue-rotate(209deg) brightness(93%) contrast(101%);" alt="Teléfono" />
                                 <span style="font-weight: 700; font-size: 1em;">${localPhone}</span>
                            </div>
                        </div>
                   </div>
                   
                   <div style="background-color: #ffffff; padding: 20px; text-align: center; font-size: 0.75em; color: #bbb; border-top: 1px solid #f9f9f9;">
                        ${senderName}
                        <div style="display:none; opacity:0; font-size:1px; color:transparent;">${new Date().getTime()}</div> <!-- Anti-clipping -->
                   </div>
                </div>
            </div>
            `;

        await resend.emails.send({
          from: `${senderName} <${senderEmail}>`,
          to: [recipientEmail],
          subject: `Confirmación de Cita - ${senderName}`,
          html: htmlContent,
        });
        console.log(`[Email] Mail sent to Client ${recipientEmail}`);

        // Update reservation to record that email was successfully sent
        await db.collection('reservas').doc(reservationId).update({
          'notifications.email_confirmation_sent': true,
          'notifications.email_confirmation_sent_at': admin.firestore.FieldValue.serverTimestamp(),
        }).catch(updateErr => console.error('[Email] Failed to track email confirmation status:', updateErr));
      } else {
        console.log(`[Email] Client ${clientId} invalid email. Skipping.`);
      }
    }

    // --- SEND TO PROFESSIONAL ---
    // --- SEND TO PROFESSIONAL ---
    const profConfig = websiteSettings.professionalConfirmationEmailConfig || {};
    if (profConfig.enabled !== false) {
      let shouldSendNow = true;

      // Logic: Respect Operating Hours (Quiet Hours)
      // If booking is made OUTSIDE of operating hours, don't send immediate email.
      // The Daily Summary will cover it.
      if (localData && localData.schedule && localData.timezone) {
        try {
          const tz = localData.timezone || 'America/Mexico_City';
          const now = new Date();

          const formatter = new Intl.DateTimeFormat('es-MX', {
            timeZone: tz,
            weekday: 'long',
            hour: 'numeric',
            minute: 'numeric',
            hour12: false
          });

          const parts = formatter.formatToParts(now);
          const rawDayName = parts.find(p => p.type === 'weekday').value.toLowerCase();
          const dayName = rawDayName.normalize("NFD").replace(/[\u0300-\u036f]/g, ""); // remove accents

          const hour = parseInt(parts.find(p => p.type === 'hour').value);
          const minute = parseInt(parts.find(p => p.type === 'minute').value);
          const currentTimeVal = hour * 60 + minute;

          const scheduleDay = localData.schedule[dayName];

          if (scheduleDay && scheduleDay.enabled && scheduleDay.start && scheduleDay.end) {
            const [startH, startM] = scheduleDay.start.split(':').map(Number);
            const [endH, endM] = scheduleDay.end.split(':').map(Number);

            const startTimeVal = startH * 60 + startM;
            const endTimeVal = endH * 60 + endM;

            // If NOW is NOT between start and end (inclusive), skip immediate email
            if (currentTimeVal < startTimeVal || currentTimeVal > endTimeVal) {
              console.log(`[Email-Pro] Quiet Hours enforced. Skipped immediate email. (Time: ${hour}:${minute}, Hours: ${scheduleDay.start}-${scheduleDay.end})`);
              shouldSendNow = false;
            }
          }
        } catch (e) {
          console.error("[Email-Pro] Error checking operating hours:", e);
        }
      }

      if (shouldSendNow) {
        await sendProfessionalConfirmationEmail(reservationId, clientId, localId, resData, clientData, professionalName, empresaConfig, localData, profConfig, websiteSettings, resendApiKey);
      }
    }

  } catch (err) {
    console.error("[Email] Execution Error:", err);
  }
}

async function sendProfessionalConfirmationEmail(reservationId, clientId, localId, resData, clientData, professionalName, empresaConfig, localData, profConfig, websiteSettings, resendApiKey) {
  try {
    const db = admin.firestore();
    const proId = resData.barbero_id || resData.professional_id;
    if (!proId) return;

    const proSnap = await db.collection('profesionales').doc(proId).get();
    if (!proSnap.exists) return;

    const proData = proSnap.data();
    const recipientEmail = proData.email;
    if (!recipientEmail || !recipientEmail.includes('@')) return;

    console.log(`[Email-Pro] Sending to: ${recipientEmail}`);

    // --- CC ADMINS SELECTION ---
    const ccAdminsConfig = websiteSettings.ccAdminsConfig || {};
    const bccEmails = [];

    if (ccAdminsConfig.notifyGeneralAdmin) {
      const genAdminsSnap = await db.collection('usuarios').where('role', '==', 'Administrador general').get();
      genAdminsSnap.forEach(doc => {
        const u = doc.data();
        if (u.email && u.email.includes('@')) bccEmails.push(u.email);
      });
    }

    if (ccAdminsConfig.notifyLocalAdmin && localId) {
      const localAdminsSnap = await db.collection('usuarios')
        .where('role', '==', 'Administrador local')
        .where('local_id', '==', localId)
        .get();
      localAdminsSnap.forEach(doc => {
        const u = doc.data();
        if (u.email && u.email.includes('@')) bccEmails.push(u.email);
      });
    }

    const uniqueBcc = [...new Set(bccEmails)];
    if (uniqueBcc.length > 0) {
      console.log(`[Email-Pro] Including BCC for admins: ${uniqueBcc.join(', ')}`);
    }

    const showDate = profConfig.showDate !== false;
    const showTime = profConfig.showTime !== false;
    const showLocation = profConfig.showLocation !== false;
    const showServices = profConfig.showServices !== false;
    const showClientName = profConfig.showClientName !== false;
    const note = profConfig.note || '';

    const senderEmail = 'contacto@vatosalfa.com';
    const senderName = empresaConfig.name || 'VATOS ALFA Barber Shop';
    const logoUrl = empresaConfig.logo_url || empresaConfig.icon_url || 'https://vatosalfa.com/logo.png';
    const secondaryColor = empresaConfig.theme?.secondaryColor || '#314177';

    // Dates
    let dateObj = new Date();
    if (resData.fecha && resData.fecha.toDate) dateObj = resData.fecha.toDate();
    else if (typeof resData.fecha === 'string') dateObj = new Date(resData.fecha.replace(/-/g, '/'));

    const dateStr = dateObj.toLocaleDateString('es-MX', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });
    const timeStr = resData.hora_inicio || '00:00';

    const itemsListHtml = (resData.items || []).map(i =>
      `<div style="margin-bottom: 8px; font-family: 'Roboto', Arial, sans-serif; font-size: 1.4em; font-weight: 700; color: #333;">${i.nombre || i.servicio || 'Servicio'}</div>`
    ).join('');

    let apiKey = process.env.RESEND_API_KEY || "";
    try { if (resendApiKey && resendApiKey.value()) apiKey = resendApiKey.value(); } catch (e) { }
    const resend = new Resend(apiKey);

    const htmlContent = `
         <div style="font-family: 'Roboto', Arial, sans-serif; color: #333; max-width: 100%; padding: 20px; background-color: #f4f4f4;">
            <!-- Font Import -->
            <link href="https://fonts.googleapis.com/css2?family=Roboto:wght@400;700&display=swap" rel="stylesheet">

            <!-- Main Card Container -->
            <div style="max-width: 400px; margin: 0 auto; background-color: #ffffff; border-radius: 16px; overflow: hidden; box-shadow: 0 4px 6px rgba(0,0,0,0.1);">
                
               <!-- Logo Header inside Card -->
               <div style="background-color: #ffffff; padding: 25px 20px 10px 20px; text-align: center;">
                   <img src="${logoUrl}" alt="${senderName}" style="width: 100%; max-width: 280px; height: auto; object-fit: contain;" />
               </div>

               <div style="padding: 25px;">
                    <h2 style="color: ${secondaryColor}; text-align: center; margin-top: 5px; margin-bottom: 5px; font-family: 'Roboto', Arial, sans-serif; font-weight: 700; font-size: 24px; line-height: 1.2;">¡${professionalName}, tienes una nueva cita!</h2>
                    <p style="text-align: center; color: #999; font-size: 0.9em; margin-bottom: 25px;">Cita #${resData.id || reservationId.substring(0, 8)}</p>
                    
                    <!-- Services Section -->
                    ${showServices ? `<div style="margin-bottom: 25px; text-align: center;">${itemsListHtml}</div>` : ''}

                    <!-- Details Table -->
                    <table style="width: 100%; border-collapse: separate; border-spacing: 0 12px;">
                        ${showDate ? `<tr>
                           <td style="width: 24px; vertical-align: middle;"><img src="https://cdn-icons-png.flaticon.com/512/2693/2693507.png" width="20" style="display: block; filter: invert(21%) sepia(35%) saturate(6970%) hue-rotate(209deg) brightness(93%) contrast(101%);"></td> 
                           <td style="font-weight: 600; font-size: 1em; color: #444; vertical-align: middle; padding-left: 12px;">${dateStr}</td>
                        </tr>` : ''}
                        
                        ${showTime ? `<tr>
                           <td style="width: 24px; vertical-align: middle;"><img src="https://cdn-icons-png.flaticon.com/512/2972/2972531.png" width="20" style="display: block; filter: invert(21%) sepia(35%) saturate(6970%) hue-rotate(209deg) brightness(93%) contrast(101%);"></td>
                           <td style="font-weight: 600; font-size: 1em; color: #444; vertical-align: middle; padding-left: 12px;">${timeStr}</td>
                        </tr>` : ''}

                       ${showClientName ? `<tr>
                            <td style="width: 24px; vertical-align: middle;"><img src="https://cdn-icons-png.flaticon.com/512/1077/1077114.png" width="20" style="display: block; filter: invert(21%) sepia(35%) saturate(6970%) hue-rotate(209deg) brightness(93%) contrast(101%);"></td>
                            <td style="font-weight: 600; font-size: 1em; color: #444; vertical-align: middle; padding-left: 12px;">${clientData.nombre} ${clientData.apellido || ''}</td>
                        </tr>` : ''}

                       ${showLocation ? `<tr>
                            <td style="width: 24px; vertical-align: middle;"><img src="https://cdn-icons-png.flaticon.com/512/535/535239.png" width="20" style="display: block; filter: invert(21%) sepia(35%) saturate(6970%) hue-rotate(209deg) brightness(93%) contrast(101%);"></td>
                            <td style="font-weight: 600; font-size: 1em; color: #444; vertical-align: middle; padding-left: 12px;">${localData.name || 'Local'}</td>
                        </tr>` : ''}
                    </table>

                    <!-- Note Inside Card -->
                    ${note ? `
                    <div style="background-color: #ffffff; color: #333; padding: 15px; border-radius: 8px; font-size: 0.9em; margin-top: 25px; text-align: center; border: 1px solid #000000;">
                        ${note}
                    </div>` : ''}

                    <!-- Contact Section (Hidden for Pro but keeping signature) -->
                    <!-- Usually pros don't need to contact themselves, but we keep signature -->

               </div>
               
               <div style="background-color: #ffffff; padding: 20px; text-align: center; font-size: 0.75em; color: #bbb; border-top: 1px solid #f9f9f9;">
                    ${senderName}
                    <div style="display:none; opacity:0; font-size:1px; color:transparent;">${new Date().getTime()}</div>
               </div>
            </div>
         </div>
         `;

    await resend.emails.send({
      from: `${senderName} <${senderEmail}>`,
      to: [recipientEmail],
      bcc: uniqueBcc.length > 0 ? uniqueBcc : undefined,
      subject: `Nueva Cita - ${clientData.nombre || 'Cliente'}`,
      html: htmlContent,
      headers: {
        'X-Priority': '1',
        'Importance': 'high',
        'Priority': 'urgent',
      },
    });
    console.log(`[Email-Pro] Mail sent.`);

  } catch (err) {
    console.error("[Email-Pro] Execution Error:", err);
  }
}


/**
 * Scheduled Job: Send Daily Agenda Summary
 * Runs every day at 8:00 AM Mexico City time.
 * Sends an email to each professional with their appointments for the day.
 */
exports.sendDailyAgendaSummary = onSchedule({
  schedule: "0,30 7-11 * * *",
  timeZone: "America/Mexico_City",
  secrets: [resendApiKey]
}, async (event) => {
  console.log("[DailySummary] Cron triggered. Checking time and config...");

  const db = admin.firestore();

  // 1. Determine "Today" and Current Time in Mexico City using reliable locale (en-US)
  const now = new Date();
  const options = { timeZone: "America/Mexico_City", hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' };
  const parts = new Intl.DateTimeFormat('en-US', options).formatToParts(now);

  const findPart = (type) => parts.find(p => p.type === type)?.value;

  const day = findPart('day');
  const month = findPart('month');
  const year = findPart('year');
  const hourStr = findPart('hour');
  const minuteStr = findPart('minute');

  if (!day || !month || !year || !hourStr || !minuteStr) {
    console.error(`[DailySummary] CRITICAL: Could not parse date/time parts. Raw parts: ${JSON.stringify(parts)}`);
    return;
  }

  const todayStr = `${year}-${month}-${day}`; // YYYY-MM-DD
  const currentHour = parseInt(hourStr, 10);
  const currentMinute = parseInt(minuteStr, 10);
  const currentTimeVal = currentHour * 60 + currentMinute; // Minutes from midnight

  if (isNaN(currentTimeVal)) {
    console.error(`[DailySummary] CRITICAL: Time calculation resulted in NaN. Hour: ${hourStr}, Minute: ${minuteStr}`);
    return;
  }

  // 2. Fetch Configuration
  const settingsSnap = await db.collection('settings').doc('website').get();
  if (!settingsSnap.exists) return;
  const settings = settingsSnap.data();
  const config = settings.dailySummaryConfig || {};

  if (config.enabled === false) {
    console.log("[DailySummary] Feature disabled in settings. Skipping.");
    return;
  }

  // 3. Check Target Time
  let targetTimeStr = (config.time || "08:00").toString().trim();

  // Cleanup basic formatting issues just in case
  // If user somehow saved "9:00" instead of "09:00", split works.
  let [targetH, targetM] = targetTimeStr.split(':').map(Number);

  // Validation Check
  if (isNaN(targetH) || isNaN(targetM)) {
    console.warn(`[DailySummary] WARNING: Invalid time format in config: "${targetTimeStr}". Fallback to 08:00.`);
    targetH = 8;
    targetM = 0;
  }

  const targetTimeVal = targetH * 60 + targetM;

  console.log(`[DailySummary] Time Check: Current Mexico Time: ${currentHour}:${String(currentMinute).padStart(2, '0')} (${currentTimeVal} min). Target Config: ${targetTimeStr} (${targetTimeVal} min).`);

  if (currentTimeVal < targetTimeVal) {
    console.log(`[DailySummary] Too early. Waiting for ${targetH}:${String(targetM).padStart(2, '0')}.`);
    return;
  }

  // 4. Check if already sent today
  const cronStateRef = db.collection('system').doc('cronState');
  const cronStateSnap = await cronStateRef.get();
  let lastSentDate = null;
  if (cronStateSnap.exists) {
    const state = cronStateSnap.data();
    if (state && state.dailySummary) {
      lastSentDate = state.dailySummary.lastSentDate;
    }
  }

  if (lastSentDate === todayStr) {
    console.log(`[DailySummary] Already sent for today (${todayStr}). Skipping.`);
    return;
  }

  // 5. Execute and Update State
  console.log(`[DailySummary] Time match! Executing summary for ${todayStr}.`);
  await runDailySummary(todayStr);

  await cronStateRef.set({
    dailySummary: {
      lastSentDate: todayStr,
      sentAt: admin.firestore.FieldValue.serverTimestamp()
    }
  }, { merge: true });
});

/**
 * Callable: Trigger Daily Summary Manually
 * Useful for debugging or resending if cron fails.
 */
exports.triggerDailyAgendaSummary = onCall(
  {
    cors: true,
    secrets: [resendApiKey],
    region: "us-central1"
  },
  async (request) => {
    await requireManagerOrAdminAuth(request);

    // Optional: date in YYYY-MM-DD
    const { date } = request.data || {};

    let dateStr = date;
    if (!dateStr) {
      const today = new Date();
      const options = { timeZone: "America/Mexico_City", year: 'numeric', month: '2-digit', day: '2-digit' };
      const parts = new Intl.DateTimeFormat('en-US', options).formatToParts(today);
      const findPart = (type) => parts.find(p => p.type === type)?.value;
      const day = findPart('day');
      const month = findPart('month');
      const year = findPart('year');
      dateStr = `${year}-${month}-${day}`;
    }

    try {
      const results = await runDailySummary(dateStr);
      return { success: true, results };
    } catch (e) {
      console.error("Manual Trigger Error:", e);
      throw new HttpsError('internal', e.message);
    }
  }
);

async function runDailySummary(dateStr) {
  const db = admin.firestore();
  console.log(`[DailySummary] Processing for date: ${dateStr}`);

  const logResults = {
    date: dateStr,
    reservationsFound: 0,
    professionalsContacted: 0,
    details: []
  };

  try {
    // 0. Check Settings Enable/Disable
    let settings = {};
    const settingsDoc = await db.collection('settings').doc('website').get();
    if (settingsDoc.exists) {
      settings = settingsDoc.data();
      if (settings.dailySummaryConfig && settings.dailySummaryConfig.enabled === false) {
        console.log("[DailySummary] Feature is disabled in settings. Aborting.");
        logResults.message = "Feature disabled.";
        return logResults;
      }
    }

    // 2. Query Reservations for Today
    const resQuery = await db.collection('reservas')
      .where('fecha', '==', dateStr)
      .where('estado', '!=', 'Cancelado')
      .get();

    if (resQuery.empty) {
      console.log("[DailySummary] No reservations found for today.");
      logResults.message = "No reservations found.";
      return logResults;
    }

    logResults.reservationsFound = resQuery.size;

    // 3. Group by Professional
    const reservationsByPro = {};
    resQuery.forEach(doc => {
      const d = doc.data();
      // Only active reservations
      if (d.status === 'cancelled' || d.estado === 'Cancelado') return;

      const proIdsInRes = new Set();

      // 1. Check items array first (source of truth for multi-service or reassigned bookings)
      let foundInItems = false;
      if (Array.isArray(d.items) && d.items.length > 0) {
        d.items.forEach(item => {
          if (item.barbero_id) {
            proIdsInRes.add(item.barbero_id);
            foundInItems = true;
          }
          if (item.professional_id) {
            proIdsInRes.add(item.professional_id);
            foundInItems = true;
          }
        });
      }

      // 2. Only check root level if items didn't specify a professional (legacy reservations)
      if (!foundInItems) {
        if (d.barbero_id) proIdsInRes.add(d.barbero_id);
        if (d.professional_id) proIdsInRes.add(d.professional_id);
      }

      proIdsInRes.forEach(proId => {
        if (!reservationsByPro[proId]) reservationsByPro[proId] = [];
        reservationsByPro[proId].push(d);
      });
    });

    // 4. Send Emails
    const empresaConfigSnap = await db.collection('empresa').limit(1).get();
    const empresaConfig = !empresaConfigSnap.empty ? empresaConfigSnap.docs[0].data() : {};

    // Fetch All Locales to map phones
    const localesSnap = await db.collection('locales').get();
    const localesMap = {};
    localesSnap.forEach(doc => {
      localesMap[doc.id] = doc.data();
    });

    const senderName = empresaConfig.name || 'VATOS ALFA';
    const logoUrl = empresaConfig.logo_url || empresaConfig.icon_url || 'https://agenda-vatos-alfa.vercel.app/logo-vatos-alfa.png';
    const senderEmail = 'contacto@vatosalfa.com';

    let apiKey = process.env.RESEND_API_KEY || "";
    try { if (resendApiKey && resendApiKey.value()) apiKey = resendApiKey.value(); } catch (e) { }
    const resend = new Resend(apiKey);

    const proIds = Object.keys(reservationsByPro);
    console.log(`[DailySummary] Assigned summaries for ${proIds.length} unique professional IDs from ${resQuery.size} reservations.`);
    console.log(`[DailySummary] Professional IDs found: ${proIds.join(', ')}`);

    for (const proId of proIds) {
      console.log(`[DailySummary] Processing Pro ID: ${proId} (Reservations: ${reservationsByPro[proId].length})`);
      try {
        const proDoc = await db.collection('profesionales').doc(proId).get();
        if (!proDoc.exists) {
          console.warn(`[DailySummary] Pro ID ${proId} NOT FOUND in 'profesionales' collection.`);
          logResults.details.push({ proId, status: 'skipped', reason: 'Pro Document Not Found' });
          continue;
        }
        const proData = proDoc.data();

        // Check if explicitly disabled, otherwise assume true.
        // It's possible older records don't have 'active' field.
        const isActive = proData.active !== false;

        if (!proData.email || !isActive) {
          logResults.details.push({ proId, email: proData.email, active: isActive, status: 'skipped', reason: 'No email or inactive' });
          console.warn(`[DailySummary] Skipping pro ${proId}: No email or inactive (active=${isActive})`);
          continue;
        }

        const appointments = reservationsByPro[proId];
        appointments.sort((a, b) => (a.hora_inicio || '').localeCompare(b.hora_inicio || ''));

        // Build HTML Table Rows
        const rows = await Promise.all(appointments.map(async (res) => {
          let clientName = "Cliente";
          try {
            if (res.cliente_id) {
              const cSnap = await db.collection('clientes').doc(res.cliente_id).get();
              if (cSnap.exists) {
                const c = cSnap.data();
                clientName = `${c.nombre} ${c.apellido || ''}`;
              }
            } else if (res.customer && res.customer.nombre) {
              clientName = `${res.customer.nombre} ${res.customer.apellido || ''}`;
            }
          } catch (e) { }

          let localName = "Local";
          if (res.local_id) {
            if (localesMap[res.local_id]?.name) {
              localName = localesMap[res.local_id].name;
            } else {
              const lSnap = await db.collection('locales').doc(res.local_id).get();
              if (lSnap.exists) {
                localesMap[res.local_id] = lSnap.data();
                localName = lSnap.data().name || localName;
              }
            }
          }

          const formattedTime = res.hora_inicio || '--:--';

          // Calculate Duration
          let duration = res.duracion || 0;
          if ((!duration || duration === 0) && Array.isArray(res.items)) {
            duration = res.items.reduce((acc, item) => acc + (parseInt(item.duracion) || 0), 0);
          }
          const durationHtml = duration > 0 ? ` <span style="color:#aaa">(${duration} min)</span>` : '';

          let serviceName = res.servicio || 'Servicio';
          if (Array.isArray(res.items) && res.items.length > 0) {
            const servicesList = res.items.map(i => i.nombre).join(', ');
            if (servicesList) serviceName = servicesList;
          }

          // Status Badge Colors (Mobile Friendly)
          let bgColor = "#e3f2fd"; let fgColor = "#1565c0"; // Blue (Default/Confirmado implicit)
          if (res.estado === 'Pendiente') { bgColor = "#fff3e0"; fgColor = "#ef6c00"; }
          if (res.estado === 'Cancelado') { bgColor = "#ffebee"; fgColor = "#c62828"; }

          return `
            <div style="padding: 15px 0; border-bottom: 1px solid #eee; text-align: left;">
                <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 4px;">
                    <span style="font-weight: 700; font-size: 16px; color: #000;">${formattedTime}</span>
                    <span style="background-color: ${bgColor}; color: ${fgColor}; padding: 2px 8px; border-radius: 10px; font-size: 11px; font-weight: 600;">${res.estado}</span>
                </div>
                <div style="font-weight: 600; color: #444; margin-bottom: 2px;">${clientName}</div>
                <div style="font-size: 13px; color: #777;">${serviceName}${durationHtml}</div>
            </div>
          `;
        }));

        // Determine Phone Number for this Professional's Context
        let proLocalPhone = '81 1234 5678'; // Default Fallback

        if (appointments.length > 0) {
          const firstRes = appointments[0];
          // Check all possible field names for local ID
          const localId = firstRes.local_id || firstRes.sucursal_id || firstRes.localId;

          if (localId && localesMap[localId]) {
            const lData = localesMap[localId];
            // Check both phone fields
            const foundPhone = lData.phone || lData.telefono;

            if (foundPhone) {
              proLocalPhone = foundPhone;
              console.log(`[DailySummary] Found Local ID: ${localId} for Pro ${proId}. Using Phone: ${foundPhone}`);
            } else {
              console.log(`[DailySummary] Found Local ID: ${localId} but NO PHONE field in data:`, JSON.stringify(lData));
            }
          } else {
            console.log(`[DailySummary] Could not find local info for ID: ${localId} (or ID missing) in first appointment. Map keys: ${Object.keys(localesMap).join(', ')}`);

            // Fallback: Use first available local's phone
            const localKeys = Object.keys(localesMap);
            if (localKeys.length > 0) {
              const firstK = localKeys[0];
              const fallbackPhone = localesMap[firstK].phone || localesMap[firstK].telefono;
              if (fallbackPhone) {
                proLocalPhone = fallbackPhone;
                console.log(`[DailySummary] Using Fallback Local Phone (${firstK}): ${fallbackPhone}`);
              }
            }
          }
        } else {
          // No appointments? Fallback
          const localKeys = Object.keys(localesMap);
          if (localKeys.length > 0) {
            const firstK = localKeys[0];
            const fallbackPhone = localesMap[firstK].phone || localesMap[firstK].telefono;
            if (fallbackPhone) proLocalPhone = fallbackPhone;
          }
        }

        const cleanPhone = proLocalPhone.replace(/\D/g, '');
        const proWaLink = `https://wa.me/52${cleanPhone}`;

        // Get Config Vars
        const dsConfig = (settings && settings.dailySummaryConfig) || {};
        const subjectTpl = dsConfig.subject || "Tu Agenda del Día";
        const headlineTpl = dsConfig.headline || "Hola {nombre}, aquí está tu agenda programada para hoy.";

        // Personalize Text
        const proName = proData.publicName || proData.name || proData.nombre || 'Profesional';
        const currentHeadline = headlineTpl.replace('{nombre}', proName);
        const currentSubject = subjectTpl.replace('{nombre}', proName);

        const htmlContent = `
        <!DOCTYPE html>
        <html>
        <head>
        <meta charset="utf-8">
        <meta name="viewport" content="width=device-width, initial-scale=1">
        <link href="https://fonts.googleapis.com/css2?family=Roboto:wght@400;700&display=swap" rel="stylesheet">
        </head>
        <body style="font-family: 'Roboto', Arial, sans-serif; background-color: #f4f4f4; margin: 0; padding: 20px;">
            
            <div style="max-width: 400px; margin: 0 auto; background-color: #ffffff; border-radius: 16px; overflow: hidden; box-shadow: 0 4px 6px rgba(0,0,0,0.1);">
                
                <!-- Logo -->
                <div style="background-color: #ffffff; padding: 25px 20px 10px 20px; text-align: center;">
                        <img src="${logoUrl}" alt="${senderName}" style="width: 100%; max-width: 200px; height: auto; object-fit: contain;" />
                </div>

                <!-- Content -->
                <div style="padding: 25px;">
                    
                    <h2 style="color: #314177; text-align: center; margin-top: 5px; margin-bottom: 25px; font-family: 'Roboto', Arial, sans-serif; font-weight: 700; font-size: 20px; line-height: 1.3;">
                        ${currentHeadline}
                    </h2>

                    <div style="text-align: center; margin-bottom: 30px;">
                        <div style="display: inline-block; background-color: #314177; color: #fff; padding: 8px 16px; border-radius: 4px; font-weight: 700;">
                            📅 ${dateStr}
                        </div>
                    </div>

                    <!-- Appointments List -->
                    <div style="margin-top: 20px; border-top: 1px solid #eee;">
                        ${rows.join('')}
                    </div>

                    <!-- Footer -->
                    <div style="margin-top: 30px; padding-top: 20px; border-top: 2px solid #f0f0f0; text-align: center;">
                            <div style="font-weight: 700; margin-bottom: 10px; color: #333;">${senderName}</div>
                            
                            <a href="${proWaLink}" style="text-decoration: none; color: #25D366; display: inline-flex; align-items: center; justify-content: center;">
                            <img src="https://cdn-icons-png.flaticon.com/512/3670/3670051.png" width="24" height="24" style="margin-right: 8px;" alt="WhatsApp" />
                            <span style="font-weight: 700; font-size: 16px;">${proLocalPhone}</span>
                        </a>
                    </div>
                </div>
            </div>
            
            <div style="text-align: center; color: #999; font-size: 12px; margin-top: 20px;">
                Enviado automáticamente por el sistema de agenda Vatos Alfa.
            </div>

        </body>
        </html>
        `;

        await resend.emails.send({
          from: `${senderName} <${senderEmail}>`,
          to: [proData.email],
          subject: currentSubject,
          html: htmlContent
        });

        console.log(`[DailySummary] Email sent to ${proData.email}`);
        logResults.professionalsContacted++;
        logResults.details.push({ proId, email: proData.email, status: 'sent', count: appointments.length });

      } catch (err) {
        console.error(`[DailySummary] Error processing pro ${proId}:`, err);
        logResults.details.push({ proId, status: 'error', error: err.message });
      }
    }

    return logResults;

  } catch (error) {
    console.error("[DailySummary] Job failed:", error);
    throw error;
  }
}

/**
 * Callable: Send Sale Receipt Email
 */
exports.sendSaleReceipt = onCall(
  {
    cors: true,
    secrets: [resendApiKey],
    region: "us-central1"
  },
  async (request) => {
    await requireStaffAuth(request);

    const { saleId } = request.data || {};
    if (!saleId) {
      throw new HttpsError('invalid-argument', 'Falta el ID de la venta.');
    }

    const db = admin.firestore();
    try {
      // 1. Fetch Sale
      const saleDoc = await db.collection('ventas').doc(saleId).get();
      if (!saleDoc.exists) {
        throw new HttpsError('not-found', 'Venta no encontrada.');
      }
      const saleData = saleDoc.data();

      // 2. Fetch Client
      let clientData = {};
      if (saleData.cliente_id) {
        const clientSnap = await db.collection('clientes').doc(saleData.cliente_id).get();
        if (clientSnap.exists) clientData = clientSnap.data();
      }

      // Check Email
      const recipientEmail = clientData.email || clientData.correo;
      if (!recipientEmail || !recipientEmail.includes('@')) {
        return { success: false, message: 'El cliente no tiene un email válido.' };
      }

      // 3. Fetch Local & Company
      const [empresaSnap, localSnap] = await Promise.all([
        db.collection('empresa').limit(1).get(),
        saleData.local_id ? db.collection('locales').doc(saleData.local_id).get() : Promise.resolve(null)
      ]);

      const empresaConfig = !empresaSnap.empty ? empresaSnap.docs[0].data() : {};
      const localData = localSnap && localSnap.exists ? localSnap.data() : {};

      const senderName = empresaConfig.name || 'VATOS ALFA';
      const safeSenderName = escapeHtml(senderName);
      const senderEmail = 'contacto@vatosalfa.com';
      const logoUrl = safeHttpsLogoUrl(
        empresaConfig.logo_url || empresaConfig.icon_url,
        'https://vatosalfa.com/logo.png'
      );
      const localAddress = escapeHtml(localData.address || '');

      // 4. Build HTML
      const dateObj = saleData.fecha_hora_venta ? (saleData.fecha_hora_venta.toDate ? saleData.fecha_hora_venta.toDate() : new Date(saleData.fecha_hora_venta)) : new Date();
      const dateStr = escapeHtml(dateObj.toLocaleDateString('es-MX', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit' }));

      // Build Items HTML
      const itemsHtml = (saleData.items || []).map(item => `
        <tr style="border-bottom: 1px solid #eee;">
          <td style="padding: 10px; color: #333;">${escapeHtml(item.nombre)}</td>
          <td style="padding: 10px; text-align: right; color: #333;">$${Number(item.precio_unitario || item.precio || 0).toLocaleString('es-MX')} x ${Number(item.cantidad) || 1}</td>
          <td style="padding: 10px; text-align: right; font-weight: bold; color: #333;">$${(Number(item.precio_unitario || item.precio || 0) * (Number(item.cantidad) || 1)).toLocaleString('es-MX')}</td>
        </tr>
      `).join('');

      const subtotal = Number(saleData.subtotal || 0);
      const discount = Number(saleData.descuento?.monto || 0);
      const total = Number(saleData.total || 0);

      const htmlContent = `
        <div style="font-family: 'Roboto', Arial, sans-serif; color: #333; max-width: 600px; margin: 0 auto; padding: 20px; background-color: #f9f9f9;">
          <div style="background-color: #ffffff; padding: 30px; border-radius: 8px; box-shadow: 0 2px 4px rgba(0,0,0,0.1);">
            
            <div style="text-align: center; margin-bottom: 20px;">
              <img src="${logoUrl}" alt="${safeSenderName}" style="max-width: 150px; height: auto;" />
              <h2 style="margin-top: 10px; color: #333;">Comprobante de Pago</h2>
              <p style="color: #666; font-size: 0.9em;">ID: ${escapeHtml(saleId)}</p>
            </div>

            <div style="margin-bottom: 30px; border-top: 1px solid #eee; border-bottom: 1px solid #eee; padding: 15px 0;">
               <p style="margin: 5px 0;"><strong>Fecha:</strong> ${dateStr}</p>
               <p style="margin: 5px 0;"><strong>Cliente:</strong> ${escapeHtml(clientData.nombre || '')} ${escapeHtml(clientData.apellido || '')}</p>
               <p style="margin: 5px 0;"><strong>Local:</strong> ${escapeHtml(localData.name || 'Sucursal')}</p>
               ${localAddress ? `<p style="margin: 5px 0;"><strong>Dirección:</strong> ${localAddress}</p>` : ''}
               <p style="margin: 5px 0;"><strong>Método de Pago:</strong> ${escapeHtml(saleData.metodo_pago || '')}</p>
            </div>

            <table style="width: 100%; border-collapse: collapse; margin-bottom: 20px;">
              <thead>
                <tr style="background-color: #f4f4f4;">
                  <th style="padding: 10px; text-align: left;">Descripción</th>
                  <th style="padding: 10px; text-align: right;">Precio</th>
                  <th style="padding: 10px; text-align: right;">Total</th>
                </tr>
              </thead>
              <tbody>
                ${itemsHtml}
              </tbody>
              <tfoot>
                 <tr>
                   <td colspan="2" style="padding: 10px; text-align: right;">Subtotal:</td>
                   <td style="padding: 10px; text-align: right;">$${subtotal.toLocaleString('es-MX')}</td>
                 </tr>
                 ${discount > 0 ? `
                 <tr>
                   <td colspan="2" style="padding: 10px; text-align: right; color: #e11d48;">Descuento:</td>
                   <td style="padding: 10px; text-align: right; color: #e11d48;">-$${discount.toLocaleString('es-MX')}</td>
                 </tr>` : ''}
                 <tr>
                   <td colspan="2" style="padding: 10px; text-align: right; font-weight: bold; font-size: 1.2em;">Total:</td>
                   <td style="padding: 10px; text-align: right; font-weight: bold; font-size: 1.2em;">$${total.toLocaleString('es-MX')}</td>
                 </tr>
              </tfoot>
            </table>

            <div style="text-align: center; font-size: 0.8em; color: #999; margin-top: 30px;">
              <p>Gracias por tu preferencia.</p>
              <p>${safeSenderName}</p>
            </div>

          </div>
        </div>
      `;

      // 5. Send Email
      let apiKey = process.env.RESEND_API_KEY || ""; // Fallback
      try { if (resendApiKey && resendApiKey.value()) apiKey = resendApiKey.value(); } catch (e) { }
      const resend = new Resend(apiKey);

      await resend.emails.send({
        from: `${senderName} <${senderEmail}>`,
        to: [recipientEmail],
        subject: `Tu Comprobante de Pago - ${senderName}`,
        html: htmlContent
      });

      return { success: true };

    } catch (error) {
      console.error("Error sending receipt email:", error);
      throw new HttpsError('internal', error.message);
    }
  }
);

/**
 * Callable: Send Commission Report Email
 */
exports.sendCommissionReport = onCall(
  {
    cors: true,
    secrets: [resendApiKey],
    region: "us-central1"
  },
  async (request) => {
    await requireManagerOrAdminAuth(request);

    const { professionalId, details, dateRangeStr } = request.data || {};
    if (!professionalId || !Array.isArray(details)) {
      throw new HttpsError('invalid-argument', 'Faltan datos requeridos (professionalId, details).');
    }

    const db = admin.firestore();
    try {
      // 1. Fetch Professional to get Email
      const proDoc = await db.collection('profesionales').doc(professionalId).get();
      if (!proDoc.exists) {
        throw new HttpsError('not-found', 'Profesional no encontrado.');
      }
      const proData = proDoc.data();
      const recipientEmail = proData.email;

      if (!recipientEmail || !recipientEmail.includes('@')) {
        return { success: false, message: 'El profesional no tiene un email válido.' };
      }

      // 2. Fetch Company Info
      const empresaSnap = await db.collection('empresa').limit(1).get();
      const empresaConfig = !empresaSnap.empty ? empresaSnap.docs[0].data() : {};
      const senderName = empresaConfig.name || 'VATOS ALFA';
      const safeSenderName = escapeHtml(senderName);
      const senderEmail = 'contacto@vatosalfa.com';
      const logoUrl = safeHttpsLogoUrl(
        empresaConfig.logo_url || empresaConfig.icon_url,
        'https://vatosalfa.com/logo.png'
      );

      // 3. Build HTML List (Mobile Friendly)
      const rowsHtml = details.map(item => `
          <div style="padding: 15px 0; border-bottom: 1px solid #eee;">
            <div style="display: flex; justify-content: space-between; align-items: flex-start; margin-bottom: 4px;">
                <span style="font-weight: 700; color: #333; font-size: 15px; width: 70%;">${escapeHtml(item.itemName)}</span>
                <span style="font-weight: 700; color: #2563eb; font-size: 15px;">$${Number(item.commissionAmount || 0).toLocaleString('es-MX', { minimumFractionDigits: 2 })}</span>
            </div>
            
            <div style="display: flex; justify-content: space-between; align-items: center; font-size: 13px; color: #666; margin-bottom: 2px;">
                 <span>${escapeHtml(item.clientName)}</span>
                 <span style="background-color: #f3f4f6; padding: 2px 6px; border-radius: 4px; font-size: 11px;">${escapeHtml(item.itemType)}</span>
            </div>

            <div style="font-size: 12px; color: #999; text-align: right;">
                Venta: $${Number(item.saleAmount || 0).toLocaleString('es-MX')} (${Number(item.commissionPercentage || 0)}%)
            </div>
          </div>
      `).join('');

      const totalSales = details.reduce((acc, item) => acc + Number(item.saleAmount || 0), 0);
      const totalCommission = details.reduce((acc, item) => acc + Number(item.commissionAmount || 0), 0);

      const htmlContent = `
        <!DOCTYPE html>
        <html>
        <head>
          <meta charset="utf-8">
          <meta name="viewport" content="width=device-width, initial-scale=1">
          <link href="https://fonts.googleapis.com/css2?family=Roboto:wght@400;700&display=swap" rel="stylesheet">
        </head>
        <body style="font-family: 'Roboto', Arial, sans-serif; background-color: #f4f4f4; margin: 0; padding: 20px;">
          
          <div style="max-width: 480px; margin: 0 auto; background-color: #ffffff; border-radius: 12px; overflow: hidden; box-shadow: 0 4px 6px rgba(0,0,0,0.05);">
            
            <!-- Header -->
            <div style="background-color: #ffffff; padding: 30px 20px 20px 20px; text-align: center; border-bottom: 1px solid #f0f0f0;">
              <img src="${logoUrl}" alt="${safeSenderName}" style="max-width: 160px; height: auto; object-fit: contain;" />
              <h2 style="margin-top: 20px; color: #314177; font-size: 20px; margin-bottom: 5px;">Reporte de Comisiones</h2>
              <p style="color: #666; font-size: 14px; margin: 0;">Hola <strong>${escapeHtml(proData.name || 'Profesional')}</strong></p>
              ${dateRangeStr ? `<div style="display: inline-block; background-color: #f3f4f6; color: #555; padding: 4px 10px; border-radius: 20px; font-size: 12px; margin-top: 15px;">${escapeHtml(dateRangeStr)}</div>` : ''}
            </div>

            <!-- Content List -->
            <div style="padding: 10px 20px;">
              ${rowsHtml}
            </div>

            <!-- Totals -->
            <div style="background-color: #f8fafc; padding: 20px; border-top: 1px solid #e2e8f0;">
                <div style="display: flex; justify-content: space-between; margin-bottom: 8px; font-size: 14px; color: #64748b;">
                    <span>Ventas Totales</span>
                    <span>$${totalSales.toLocaleString('es-MX', { minimumFractionDigits: 2 })}</span>
                </div>
                <div style="display: flex; justify-content: space-between; align-items: center; font-size: 18px; font-weight: 700; color: #314177;">
                    <span>Comisión Total</span>
                    <span>$${totalCommission.toLocaleString('es-MX', { minimumFractionDigits: 2 })}</span>
                </div>
            </div>

            <!-- Footer -->
            <div style="padding: 20px; text-align: center; color: #94a3b8; font-size: 11px;">
               ${safeSenderName}
               <br/>
               Enviado automáticamente por el sistema.
            </div>

          </div>
        </body>
        </html>
      `;

      // 4. Send Email
      let apiKey = process.env.RESEND_API_KEY || ""; // Fallback
      try { if (resendApiKey && resendApiKey.value()) apiKey = resendApiKey.value(); } catch (e) { }
      const resend = new Resend(apiKey);

      await resend.emails.send({
        from: `${senderName} <${senderEmail}>`,
        to: [recipientEmail],
        subject: `Tu Reporte de Comisiones - ${senderName}`,
        html: htmlContent
      });

      return { success: true };

    } catch (error) {
      console.error("Error sending commission report:", error);
      throw new HttpsError('internal', error.message);
    }
  }
);

/**
 * Callable: Resend Reservation Confirmation Email manually
 */
exports.resendReservationConfirmation = onCall(
  {
    cors: true,
    secrets: [resendApiKey],
    region: "us-central1"
  },
  async (request) => {
    await requireStaffAuth(request);

    const { reservationId } = request.data || {};
    if (!reservationId) {
      throw new HttpsError('invalid-argument', 'Falta el ID de la reserva.');
    }

    const db = admin.firestore();
    try {
      const resDoc = await db.collection('reservas').doc(reservationId).get();
      if (!resDoc.exists) {
        throw new HttpsError('not-found', 'Reserva no encontrada.');
      }
      const resData = resDoc.data();
      const clientId = resData.cliente_id;
      const localId = resData.local_id;

      if (!clientId) {
        throw new HttpsError('failed-precondition', 'La reserva no tiene cliente asociado.');
      }

      // Check for Client Email to provide feedback
      const clientDoc = await db.collection('clientes').doc(clientId).get();
      const clientData = clientDoc.exists ? clientDoc.data() : {};
      const hasEmail = (clientData.correo && clientData.correo.includes('@')) || (clientData.email && clientData.email.includes('@'));

      // Reuse the existing helper function (sends to Pro + Client if applicable)
      await sendReservationConfirmationEmail(reservationId, clientId, localId);

      return { success: true, warning: hasEmail ? null : 'El cliente no tiene correo registrado, solo se notificó al profesional.' };
    } catch (error) {
      console.error("Error resending reservation confirmation:", error);
      throw new HttpsError('internal', error.message);
    }
  }
);

/**
 * HTTP Endpoint: Send Branded Vatos Alfa Email Verification via Resend
 * Supports both direct HTTP POST (from mobile app fetch) and Firebase callable format
 */
exports.sendVatosAlfaEmailVerification = onRequest(
  {
    cors: true,
    invoker: 'public',
    secrets: [resendApiKey],
  },
  async (request, response) => {
    if (request.method === 'OPTIONS') {
      response.status(204).send('');
      return;
    }

    try {
      const rawData = request.body || {};
      const payload = rawData.data || rawData;

      // SOPORTE PARA SUBIDA DE FOTO DE PERFIL (EVITA INCOMPATIBILIDAD CON BLOBS EN REACT NATIVE)
      if (payload.action === 'uploadProfilePhoto') {
        const decoded = await verifyBearerAuthHeader(request);
        if (!decoded) {
          return response.status(401).json({ error: { message: 'Autenticación requerida (Bearer Token inválido o ausente).' } });
        }
        const isCallerAdmin = await isGeneralAdminUser(decoded.uid, decoded.email);
        const targetUid = isCallerAdmin && payload.uid ? String(payload.uid) : decoded.uid;
        const base64Data = payload.base64;
        if (!targetUid || !base64Data) {
          return response.status(400).json({ error: { message: 'Faltan parámetros requeridos (base64).' } });
        }

        const rawBase64 = String(base64Data).includes(',') ? String(base64Data).split(',')[1] : String(base64Data);
        const buffer = Buffer.from(rawBase64, 'base64');
        const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
        if (!buffer.length || buffer.length > MAX_IMAGE_BYTES) {
          return response.status(400).json({ error: { message: 'La imagen excede el tamaño máximo permitido (5 MB).' } });
        }
        // Verificar magic bytes (JPEG, PNG o WEBP)
        const isJpeg = buffer[0] === 0xFF && buffer[1] === 0xD8 && buffer[2] === 0xFF;
        const isPng = buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4E && buffer[3] === 0x47;
        const isWebp = buffer.slice(0, 4).toString('ascii') === 'RIFF' && buffer.slice(8, 12).toString('ascii') === 'WEBP';
        if (!isJpeg && !isPng && !isWebp) {
          return response.status(400).json({ error: { message: 'Formato de imagen no válido. Solo se permiten JPEG, PNG o WEBP.' } });
        }
        const contentType = isPng ? 'image/png' : (isWebp ? 'image/webp' : 'image/jpeg');
        const ext = isPng ? 'png' : (isWebp ? 'webp' : 'jpg');

        console.log(`[uploadProfilePhoto] Subiendo foto para UID: ${targetUid}`);
        const bucket = admin.storage().bucket('agenda-1ae08.firebasestorage.app');
        const fileName = `clientes_fotos/${targetUid}_${Date.now()}.${ext}`;
        const token = uuidv4();
        const file = bucket.file(fileName);

        await file.save(buffer, {
          metadata: {
            contentType,
            metadata: {
              firebaseStorageDownloadTokens: token,
            },
          },
        });

        const downloadUrl = `https://firebasestorage.googleapis.com/v0/b/${bucket.name}/o/${encodeURIComponent(fileName)}?alt=media&token=${token}`;
        console.log(`[uploadProfilePhoto] Foto guardada con éxito: ${downloadUrl}`);

        // Actualizar Firestore clientes: resolver doc existente por ID directo o por authUid para evitar documentos duplicados fantasma
        try {
          const clientsCol = admin.firestore().collection('clientes');
          let targetClientRef = clientsCol.doc(targetUid);
          const directSnap = await targetClientRef.get();
          if (!directSnap.exists) {
            const byAuthSnap = await clientsCol.where('authUid', '==', targetUid).limit(1).get();
            if (!byAuthSnap.empty) {
              targetClientRef = byAuthSnap.docs[0].ref;
            }
          }
          await targetClientRef.set({
            fotoUrl: downloadUrl,
            avatarUrl: downloadUrl,
            updatedAt: admin.firestore.FieldValue.serverTimestamp(),
          }, { merge: true });
        } catch (dbErr) {
          console.warn(`[uploadProfilePhoto] Error actualizando doc de cliente: ${dbErr.message}`);
        }

        // Actualizar Firebase Auth photoURL si existe
        try {
          await admin.auth().updateUser(targetUid, { photoURL: downloadUrl });
        } catch (authErr) {
          console.warn(`[uploadProfilePhoto] Error actualizando auth photoURL: ${authErr.message}`);
        }

        return response.status(200).json({
          data: { success: true, photoUrl: downloadUrl },
          success: true,
          photoUrl: downloadUrl,
        });
      }

      // SOPORTE PARA ELIMINACIÓN DEFINITIVA DE CUENTA Y DATOS (Apple 5.1.1(v) & Google Play)
      if (payload.action === 'delete') {
        const decoded = await verifyBearerAuthHeader(request);
        if (!decoded) {
          return response.status(401).json({ error: { message: 'Autenticación requerida para eliminar tu cuenta.' } });
        }
        const isCallerAdmin = await isGeneralAdminUser(decoded.uid, decoded.email);
        const targetUid = isCallerAdmin && payload.uid ? String(payload.uid) : decoded.uid;
        const targetEmail = (isCallerAdmin && payload.email ? String(payload.email) : (decoded.email || '')).trim().toLowerCase() || null;
        console.log(`[deleteAccount] Solicitando eliminación autenticada para UID: ${targetUid}, Email: ${targetEmail}`);

        // Revocación obligatoria de token Sign in with Apple si viene authorizationCode y están las credenciales de Apple
        if (payload.appleAuthorizationCode && process.env.APPLE_CLIENT_ID && process.env.APPLE_CLIENT_SECRET) {
          try {
            const tokenRes = await fetch('https://appleid.apple.com/auth/token', {
              method: 'POST',
              headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
              body: new URLSearchParams({
                client_id: process.env.APPLE_CLIENT_ID,
                client_secret: process.env.APPLE_CLIENT_SECRET,
                code: String(payload.appleAuthorizationCode),
                grant_type: 'authorization_code',
              }),
            });
            const tokenData = await tokenRes.json().catch(() => ({}));
            const tokenToRevoke = tokenData.refresh_token || tokenData.access_token;
            if (tokenToRevoke) {
              await fetch('https://appleid.apple.com/auth/revoke', {
                method: 'POST',
                headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                body: new URLSearchParams({
                  client_id: process.env.APPLE_CLIENT_ID,
                  client_secret: process.env.APPLE_CLIENT_SECRET,
                  token: tokenToRevoke,
                  token_type_hint: tokenData.refresh_token ? 'refresh_token' : 'access_token',
                }),
              });
              console.log(`[deleteAccount] Token de Sign in with Apple revocado para UID ${targetUid}`);
            }
          } catch (appleRevokeErr) {
            console.warn(`[deleteAccount] No se pudo revocar token de Apple: ${appleRevokeErr.message}`);
          }
        }

        if (targetUid) {
          try {
            await admin.auth().deleteUser(targetUid);
            console.log(`[deleteAccount] Auth UID ${targetUid} eliminado con éxito.`);
          } catch (e) {
            console.warn(`[deleteAccount] Error borrando Auth UID: ${e.message}`);
          }
          try {
            await admin.firestore().collection('clientes').doc(targetUid).delete();
          } catch (_) {}
          try {
            const linkedSnap = await admin.firestore().collection('clientes').where('authUid', '==', targetUid).get();
            for (const d of linkedSnap.docs) {
              await d.ref.delete();
            }
          } catch (_) {}
        }

        if (targetEmail) {
          try {
            const snap = await admin.firestore().collection('clientes').where('email', '==', targetEmail).get();
            for (const d of snap.docs) {
              await d.ref.delete();
            }
          } catch (_) {}
          try {
            const snap2 = await admin.firestore().collection('clientes').where('correo', '==', targetEmail).get();
            for (const d of snap2.docs) {
              await d.ref.delete();
            }
          } catch (_) {}
        }

        return response.status(200).json({ data: { success: true }, success: true, message: 'Cuenta y datos eliminados correctamente' });
      }

      // SOPORTE PARA RECUPERACIÓN / RESTABLECIMIENTO DE CONTRASEÑA
      if (payload.action === 'reset_password') {
        const targetEmail = payload.email ? String(payload.email).trim().toLowerCase() : null;
        if (!targetEmail) {
          return response.status(400).json({ error: { message: 'El correo electrónico es requerido.' } });
        }

        const clientIp = getRequestClientIp(request);
        if (
          !checkFnRateLimit(`pwd_ip:${clientIp}`, 5, 10 * 60_000) ||
          !checkFnRateLimit(`pwd_email:${targetEmail}`, 5, 10 * 60_000)
        ) {
          return response.status(429).json({
            error: { message: 'Demasiadas solicitudes. Intenta nuevamente en unos minutos.' },
          });
        }

        console.log(`[reset_password] Solicitando enlace de restablecimiento para correo.`);

        // 1. Verificar si el usuario existe en Firebase Auth (sin enumeración de cuentas en la respuesta)
        let userRec = null;
        try {
          userRec = await admin.auth().getUserByEmail(targetEmail);
        } catch (e) {
          console.warn(`[reset_password] Correo no encontrado en Auth (respuesta genérica por seguridad).`);
          return response.status(200).json({
            data: { success: true },
            success: true,
            message: 'Si el correo está registrado, recibirás un enlace para restablecer tu contraseña.'
          });
        }

        // 2. Generar enlace oficial de restablecimiento de contraseña
        const resetLink = await admin.auth().generatePasswordResetLink(targetEmail);
        console.log(`[reset_password] Enlace de restablecimiento generado con éxito.`);

        // 3. Preparar el HTML con la línea de diseño oficial de Vatos Alfa
        const clientName = escapeHtml(userRec.displayName || payload.name || 'Caballero');
        const htmlContent = `<!DOCTYPE html>
<html lang="es">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Restablecer contraseña | Vatos Alfa Barber Shop</title>
</head>
<body style="margin: 0; padding: 0; background-color: #0F172A; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; color: #334155;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color: #0F172A; padding: 40px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" style="max-width: 560px; background-color: #FFFFFF; border-radius: 16px; overflow: hidden; box-shadow: 0 16px 36px rgba(0, 0, 0, 0.35); border: 1px solid #E2E8F0;" cellspacing="0" cellpadding="0" border="0">
          <tr>
            <td style="background-color: #202A49; padding: 36px 24px; text-align: center; border-bottom: 1px solid rgba(255, 255, 255, 0.1);">
              <img src="https://vatosalfa.com/logo-header-blanco.png" alt="Vatos Alfa Barber Shop" width="230" style="width: 230px; max-width: 85%; height: auto; display: block; margin: 0 auto; border: 0;" />
            </td>
          </tr>
          <tr>
            <td style="padding: 40px 32px 32px 32px; text-align: center;">
              <h2 style="font-size: 22px; font-weight: 700; color: #202A49; margin: 0 0 12px 0;">Recuperación de Contraseña</h2>
              <p style="font-size: 14px; line-height: 24px; color: #475569; margin: 0 0 28px 0;">
                Hola, <strong>${clientName}</strong>.<br>
                Recibimos una solicitud para restablecer la contraseña de tu cuenta en la aplicación oficial de <strong>Vatos Alfa Barber Shop</strong>.<br><br>
                Haz clic en el siguiente botón para crear tu nueva contraseña de forma segura:
              </p>
              <div style="margin: 32px 0 36px 0;">
                <a href="${resetLink}" target="_blank" style="display: inline-block; background-color: #202A49; color: #FFFFFF !important; font-size: 15px; font-weight: 700; letter-spacing: 0.3px; text-decoration: none; padding: 16px 36px; border-radius: 10px; box-shadow: 0 6px 16px rgba(32, 42, 73, 0.3);">
                  Restablecer mi Contraseña &rarr;
                </a>
              </div>
              <p style="font-size: 12px; color: #94A3B8; line-height: 18px; margin: 24px 0 0 0;">
                Si tú no solicitaste este cambio, puedes ignorar este correo; tu cuenta y contraseña actual permanecerán protegidas. El enlace expirará pronto por seguridad.
              </p>
            </td>
          </tr>
          <tr>
            <td style="background-color: #F8FAFC; padding: 24px 20px; text-align: center; border-top: 1px solid #E2E8F0;">
              <p style="font-size: 11px; color: #64748B; line-height: 18px; margin: 0;">
                <strong>Vatos Alfa Barber Shop</strong><br>
                Av. Cerro Sombrerete 1001, Col. Cipreses, Querétaro, Qro.<br>
                WhatsApp Oficial: <a href="https://wa.me/524428727279" style="color: #202A49; text-decoration: underline; font-weight: 600;">442 872 7279</a><br><br>
                &copy; 2026 Vatos Alfa. Todos los derechos reservados.
              </p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;

        let apiKey = process.env.RESEND_API_KEY || "";
        try { if (resendApiKey && resendApiKey.value()) apiKey = resendApiKey.value(); } catch (e) { }
        const resend = new Resend(apiKey);

        await resend.emails.send({
          from: 'Vatos Alfa <contacto@vatosalfa.com>',
          to: [targetEmail],
          subject: '🔐 Restablece tu contraseña | Vatos Alfa Barber Shop',
          html: htmlContent
        });

        console.log(`[reset_password] Correo de restablecimiento enviado exitosamente a ${targetEmail}`);
        return response.status(200).json({ data: { success: true }, success: true });
      }

      const email = payload.email ? String(payload.email).trim().toLowerCase() : null;
      const name = payload.name ? String(payload.name).trim() : 'Caballero';

      if (!email) {
        response.status(400).json({ error: { message: 'El correo electrónico es requerido.' } });
        return;
      }

      const clientIp = getRequestClientIp(request);
      if (
        !checkFnRateLimit(`verif_ip:${clientIp}`, 5, 10 * 60_000) ||
        !checkFnRateLimit(`verif_email:${email}`, 5, 10 * 60_000)
      ) {
        response.status(429).json({
          error: { message: 'Demasiadas solicitudes de verificación. Intenta nuevamente en unos minutos.' },
        });
        return;
      }

      console.log(`[sendVatosAlfaEmailVerification] Solicitando enlace de verificación.`);
      // 1. Generar enlace oficial y seguro de verificación de Firebase Auth (sin enumeración de cuentas)
      let link = '';
      try {
        link = await admin.auth().generateEmailVerificationLink(email);
      } catch (linkErr) {
        if (linkErr?.code === 'auth/user-not-found' || String(linkErr?.message || '').includes('no user record')) {
          console.warn('[sendVatosAlfaEmailVerification] Correo no registrado (respuesta genérica por seguridad).');
          response.status(200).json({
            data: { success: true },
            success: true,
            message: 'Si el correo está registrado, recibirás un enlace de verificación.',
          });
          return;
        }
        throw linkErr;
      }
      console.log(`[sendVatosAlfaEmailVerification] Enlace generado con éxito.`);

      // 2. Preparar el HTML con la línea de diseño oficial de Vatos Alfa (sin dorado, logo real, sin tarjeta de beneficios)
      const clientName = escapeHtml(name || 'Caballero');
      const htmlContent = `<!DOCTYPE html>
<html lang="es">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Verifica tu correo | Vatos Alfa Barber Shop</title>
</head>
<body style="margin: 0; padding: 0; background-color: #0F172A; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; color: #334155;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color: #0F172A; padding: 40px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" style="max-width: 560px; background-color: #FFFFFF; border-radius: 16px; overflow: hidden; box-shadow: 0 16px 36px rgba(0, 0, 0, 0.35); border: 1px solid #E2E8F0;" cellspacing="0" cellpadding="0" border="0">
          <tr>
            <td style="background-color: #202A49; padding: 36px 24px; text-align: center; border-bottom: 1px solid rgba(255, 255, 255, 0.1);">
              <img src="https://vatosalfa.com/logo-header-blanco.png" alt="Vatos Alfa Barber Shop" width="230" style="width: 230px; max-width: 85%; height: auto; display: block; margin: 0 auto; border: 0;" />
            </td>
          </tr>
          <tr>
            <td style="padding: 40px 32px 32px 32px; text-align: center;">
              <h2 style="font-size: 22px; font-weight: 700; color: #202A49; margin: 0 0 12px 0;">¡Bienvenido, ${clientName}!</h2>
              <p style="font-size: 14px; line-height: 24px; color: #475569; margin: 0 0 32px 0;">
                Gracias por registrarte en la aplicación oficial de <strong>Vatos Alfa Barber Shop</strong>.<br>
                Para proteger la seguridad de tu cuenta y activar tu acceso a reservaciones y servicios, por favor confirma tu correo electrónico:
              </p>
              <div style="margin: 32px 0 36px 0;">
                <a href="${link}" target="_blank" style="display: inline-block; background-color: #202A49; color: #FFFFFF !important; font-size: 15px; font-weight: 700; letter-spacing: 0.3px; text-decoration: none; padding: 16px 36px; border-radius: 10px; box-shadow: 0 6px 16px rgba(32, 42, 73, 0.3);">
                  Confirmar y Activar mi Cuenta &rarr;
                </a>
              </div>
              <p style="font-size: 12px; color: #94A3B8; line-height: 18px; margin: 24px 0 0 0;">
                Si no solicitaste registrarte en Vatos Alfa, puedes ignorar este correo de forma segura. El enlace es seguro y expirará en 24 horas.
              </p>
            </td>
          </tr>
          <tr>
            <td style="background-color: #F8FAFC; padding: 24px 20px; text-align: center; border-top: 1px solid #E2E8F0;">
              <p style="font-size: 11px; color: #64748B; line-height: 18px; margin: 0;">
                <strong>Vatos Alfa Barber Shop</strong><br>
                Av. Cerro Sombrerete 1001, Col. Cipreses, Querétaro, Qro.<br>
                WhatsApp Oficial: <a href="https://wa.me/524428727279" style="color: #202A49; text-decoration: underline; font-weight: 600;">442 872 7279</a><br><br>
                &copy; 2026 Vatos Alfa. Todos los derechos reservados.
              </p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;

      // 3. Enviar mediante Resend desde contacto@vatosalfa.com
      let apiKey = process.env.RESEND_API_KEY || "";
      try { if (resendApiKey && resendApiKey.value()) apiKey = resendApiKey.value(); } catch (e) { }
      const resend = new Resend(apiKey);

      await resend.emails.send({
        from: 'Vatos Alfa <contacto@vatosalfa.com>',
        to: [email],
        subject: '✂️ Confirma tu correo para activar tu cuenta Vatos Alfa',
        html: htmlContent
      });

      console.log(`[sendVatosAlfaEmailVerification] Correo enviado exitosamente a ${email}`);
      response.status(200).json({ data: { success: true }, success: true });
    } catch (error) {
      console.error("Error sending custom verification email:", error);
      response.status(500).json({ error: { message: 'Error interno al procesar la solicitud.' } });
    }
  }
);

async function runNocturnalReconciliation() {
  const db = admin.firestore();
  const timeZone = 'America/Mexico_City';
  const now = new Date();
  const dateKey = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);

  const lookbackStart = new Date(now.getTime() - 36 * 60 * 60 * 1000);
  const lookbackTs = admin.firestore.Timestamp.fromDate(lookbackStart);

  const [mpSnap, salesSnap] = await Promise.all([
    db.collection('mp_processed_payments').where('processed_at', '>=', lookbackStart).limit(200).get().catch(() => ({ docs: [] })),
    db.collection('ventas').where('fecha_hora_venta', '>=', lookbackTs).limit(400).get().catch(() => ({ docs: [] })),
  ]);

  const orphanMpPayments = [];
  for (const mpDoc of mpSnap.docs) {
    const mp = mpDoc.data() || {};
    const extRef = String(mp.external_reference || '').trim();
    if (!extRef) continue;
    const isTopup = extRef.startsWith('topup_');
    if (isTopup) {
      const recDoc = await db.collection('recargas_monedero').doc(extRef).get().catch(() => null);
      const saleDoc = await db.collection('ventas').doc(extRef).get().catch(() => null);
      if ((!recDoc || !recDoc.exists || recDoc.data()?.acreditado !== true) && (!saleDoc || !saleDoc.exists)) {
        orphanMpPayments.push({ paymentId: mpDoc.id, externalReference: extRef, amount: Number(mp.amount || 0), kind: 'topup' });
      }
    } else {
      const [resDoc, saleDoc, depDoc] = await Promise.all([
        db.collection('reservas').doc(extRef).get().catch(() => null),
        db.collection('ventas').doc(extRef).get().catch(() => null),
        db.collection('ventas').doc(`deposit_${extRef}`).get().catch(() => null),
      ]);
      const hasRes = Boolean(resDoc && resDoc.exists);
      const hasSale = Boolean((saleDoc && saleDoc.exists) || (depDoc && depDoc.exists));
      if (!hasRes && !hasSale) {
        orphanMpPayments.push({ paymentId: mpDoc.id, externalReference: extRef, amount: Number(mp.amount || 0), kind: 'booking_or_sale' });
      }
    }
  }

  const missingLoyaltySales = [];
  for (const sDoc of salesSnap.docs) {
    const s = sDoc.data() || {};
    const tipo = String(s.tipo_venta || s.tipo || '').toLowerCase();
    if (tipo === 'anticipo' || tipo === 'recarga_monedero' || tipo === 'reembolso') continue;
    if (s.pago_estado !== 'Pagado') continue;
    const cid = String(s.cliente_id || '').trim();
    if (!cid || cid === 'unknown' || cid === 'guest' || cid === 'publico_general') continue;
    if (s.absorbed_in_sale_id) continue;
    if (s.lealtad_aplicada?.aplicado !== true) {
      missingLoyaltySales.push({
        saleId: sDoc.id,
        clientId: cid,
        total: Number(s.total || 0),
        localId: s.local_id || 'default',
      });
    }
  }

  const anomaliesCount = orphanMpPayments.length + missingLoyaltySales.length;
  const report = {
    dateKey,
    executedAt: admin.firestore.FieldValue.serverTimestamp(),
    checkedMpPayments: mpSnap.docs.length,
    checkedSales: salesSnap.docs.length,
    orphanMpPayments,
    missingLoyaltySales: missingLoyaltySales.slice(0, 50),
    missingLoyaltyCount: missingLoyaltySales.length,
    anomaliesCount,
    status: anomaliesCount === 0 ? 'clean' : 'warning',
  };

  await db.collection('reconciliaciones_diarias').doc(dateKey).set(report, { merge: true });

  if (anomaliesCount > 0) {
    await Promise.all([
      db.collection('audit_logs').add({
        action: 'RECONCILIACION_NOCTURNA_ALERTA',
        details: `Reconciliación ${dateKey}: ${orphanMpPayments.length} pago(s) Mercado Pago huérfano(s) y ${missingLoyaltySales.length} venta(s) pagada(s) sin lealtad aplicada.`,
        userId: 'system_reconciliation',
        userName: 'Cron Reconciliación Nocturna',
        userRole: 'Sistema Automático',
        severity: 'warning',
        timestamp: admin.firestore.FieldValue.serverTimestamp(),
      }),
      db.collection('gerencia_recordatorios').add({
        categoria: 'operacion_general',
        prioridad: 'alta',
        titulo: `Reconciliación Nocturna (${dateKey}): ${anomaliesCount} incidencia(s)`,
        detalle: `Pagos MP sin registro vinculado: ${orphanMpPayments.length}. Ventas pagadas sin sellos/AlfaCoins acreditados: ${missingLoyaltySales.length}. Revisa el reporte reconciliaciones_diarias/${dateKey}.`,
        origen: 'Reconciliación Nocturna CEO',
        completado: false,
        creado_en: admin.firestore.FieldValue.serverTimestamp(),
      }),
    ]);
  }

  return report;
}

exports.reconcileDailyOperations = onSchedule({
  schedule: '45 23 * * *',
  timeZone: 'America/Mexico_City',
}, async () => {
  const report = await runNocturnalReconciliation();
  console.log('[ReconcileDailyOperations]', JSON.stringify({ dateKey: report.dateKey, anomaliesCount: report.anomaliesCount }));
});

exports.triggerDailyReconciliation = onRequest({
  cors: true,
}, async (req, res) => {
  try {
    const decoded = await verifyBearerAuthHeader(req);
    const isAdmin = decoded ? await isGeneralAdminUser(decoded.uid, decoded.email) : false;
    if (!isAdmin) {
      return res.status(403).send('Forbidden: General Admin authentication required.');
    }
    const report = await runNocturnalReconciliation();
    res.status(200).json({ success: true, report });
  } catch (err) {
    console.error('[TriggerDailyReconciliation] Error:', err);
    res.status(500).json({ error: err.message });
  }
});
