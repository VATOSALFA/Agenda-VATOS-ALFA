import { getDb } from '@/lib/firebase-server';
import { isOpeningHourTime } from '@/lib/booking-rules';
import { MercadoPagoConfig, Preference } from 'mercadopago';

export interface AnticipoCalculation {
  requiereAnticipo: boolean;
  montoTotal: number;
  montoAnticipo: number;
  porcentajeAnticipo: number;
  saldoPendiente: number;
  motivo: string;
}

export async function calcularAnticipoParaServicios(
  services: Array<any>,
  extraProductsAmount: number = 0,
  horaInicio?: string,
  clientContext?: {
    clientId?: string;
    clientPhone?: string;
    targetDate?: string;
    excludeReservationId?: string;
  }
): Promise<AnticipoCalculation> {
  const db = getDb();
  let total = Number(extraProductsAmount || 0);
  let upfrontFromServices = 0;

  // 0. Verificar historial de cliente (exento_anticipo o penalización por inasistencias) y citas acumuladas en el mismo día
  let clientDocData: any = null;
  let resolvedClientId = String(clientContext?.clientId || '').trim();
  const cleanPhone = String(clientContext?.clientPhone || '').replace(/\D/g, '').slice(-10);

  try {
    if (resolvedClientId) {
      const cSnap = await db.collection('clientes').doc(resolvedClientId).get();
      if (cSnap.exists) clientDocData = cSnap.data();
    }
    if (!clientDocData && cleanPhone.length === 10) {
      for (const variant of [cleanPhone, `52${cleanPhone}`, `521${cleanPhone}`]) {
        const qSnap = await db.collection('clientes').where('telefono', '==', variant).limit(1).get();
        if (!qSnap.empty) {
          resolvedClientId = qSnap.docs[0].id;
          clientDocData = qSnap.docs[0].data();
          break;
        }
      }
    }
  } catch {
    // Non-fatal
  }

  for (const s of services) {
    const price = Number(s.price || s.precio || 0);
    total += price;

    const pType = s.payment_type || (s.requiere_anticipo ? 'online-deposit' : 'no-payment');
    if (pType === 'online-deposit') {
      const amountType = s.payment_amount_type || s.tipo_anticipo || '%';
      const amountValue = Number(s.payment_amount_value || s.monto_anticipo || 50);

      if (amountType === '$' && amountValue > 0) {
        upfrontFromServices += amountValue;
      } else if (amountType === '%' && amountValue > 0) {
        upfrontFromServices += price * (amountValue / 100);
      } else {
        upfrontFromServices += price * 0.5;
      }
    } else if (pType === 'full-payment') {
      upfrontFromServices += price;
    }
  }

  // Exención permanente activa (exento_anticipo === true con < 2 faltas desde su exención)
  if (
    clientDocData?.exento_anticipo === true &&
    Number(clientDocData?.faltas_desde_exencion || 0) < 2
  ) {
    return {
      requiereAnticipo: false,
      montoTotal: total,
      montoAnticipo: 0,
      porcentajeAnticipo: 0,
      saldoPendiente: total,
      motivo: 'Cliente con exención de anticipo activa',
    };
  }

  // Regla Global: Consultar configuracion/reglas_reservas y configuracion/servicios en Firestore
  let globalMinThreshold = 190;
  let globalDefaultPercent = 50;
  let globalActive = true;
  let openingHourActive = true;
  let openingHourTarget = '10:00';
  let openingHourEnd = '10:30';
  let openingHourPercent = 50;
  let penaltyActive = true;
  let maxNoShows = 2;
  let penaltyPercent = 50;

  try {
    const [reglasDoc, cfgDoc] = await Promise.all([
      db.collection('configuracion').doc('reglas_reservas').get(),
      db.collection('configuracion').doc('servicios').get(),
    ]);
    const cfg = reglasDoc.exists ? reglasDoc.data()! : (cfgDoc.exists ? cfgDoc.data()! : null);
    if (cfg) {
      if (typeof cfg.anticipo_monto_minimo_activo === 'boolean') {
        globalActive = cfg.anticipo_monto_minimo_activo;
      }
      if (Number(cfg.anticipo_monto_minimo) > 0) {
        globalMinThreshold = Number(cfg.anticipo_monto_minimo);
      }
      if (Number(cfg.anticipo_porcentaje_defecto) > 0) {
        globalDefaultPercent = Number(cfg.anticipo_porcentaje_defecto);
      }
      if (typeof cfg.anticipo_horario_apertura_activo === 'boolean') {
        openingHourActive = cfg.anticipo_horario_apertura_activo;
      }
      if (cfg.anticipo_horario_apertura_hora) {
        openingHourTarget = String(cfg.anticipo_horario_apertura_hora);
      }
      if (cfg.anticipo_horario_apertura_hora_fin) {
        openingHourEnd = String(cfg.anticipo_horario_apertura_hora_fin);
      }
      if (Number(cfg.anticipo_horario_apertura_porcentaje) > 0) {
        openingHourPercent = Number(cfg.anticipo_horario_apertura_porcentaje);
      } else {
        openingHourPercent = globalDefaultPercent;
      }
      if (typeof cfg.penalizacion_inasistencias_activa === 'boolean') {
        penaltyActive = cfg.penalizacion_inasistencias_activa;
      }
      if (Number(cfg.max_inasistencias_permitidas) > 0) {
        maxNoShows = Number(cfg.max_inasistencias_permitidas);
      }
      if (Number(cfg.penalizacion_anticipo_porcentaje) > 0) {
        penaltyPercent = Number(cfg.penalizacion_anticipo_porcentaje);
      }
    }
  } catch (err) {
    console.error('Error fetching global servicios config:', err);
  }

  let finalUpfront = upfrontFromServices;
  let motivo = '';

  if (penaltyActive && clientDocData && total > 0) {
    const noShows = Number(clientDocData.citas_no_asistidas || 0);
    const cancels = Number(clientDocData.citas_canceladas || 0);
    if (noShows >= maxNoShows || noShows + cancels >= maxNoShows) {
      const penUpfront = total * (penaltyPercent / 100);
      if (finalUpfront < penUpfront) {
        finalUpfront = penUpfront;
        motivo = `Aplica anticipo de garantía del ${penaltyPercent}% por historial previo de inasistencias/cancelaciones.`;
      }
    }
  }

  if (openingHourActive && horaInicio && isOpeningHourTime(horaInicio, openingHourTarget, openingHourEnd) && total > 0) {
    const openingUpfront = total * (openingHourPercent / 100);
    if (finalUpfront < openingUpfront) {
      finalUpfront = openingUpfront;
      motivo = `Aplica anticipo del ${openingHourPercent}% por tratarse del horario de apertura (${openingHourTarget} a ${openingHourEnd} AM).`;
    }
  }

  // Escudo anti-fragmentación de citas en la misma fecha
  if (globalActive && clientContext?.targetDate && (resolvedClientId || cleanPhone.length === 10) && total > 0) {
    try {
      const sameDaySnap = await db.collection('reservas').where('fecha', '==', clientContext.targetDate).get();
      let sameDayActiveCount = 0;
      let sameDayActiveTotal = 0;
      sameDaySnap.docs.forEach((d) => {
        if (clientContext.excludeReservationId && d.id === clientContext.excludeReservationId) return;
        const r = d.data() || {};
        const st = String(r.estado || '').toLowerCase();
        if (st.includes('cancel') || st.includes('no asiste')) return;
        const rPhone = String(r.cliente_telefono || '').replace(/\D/g, '').slice(-10);
        const matchesClient =
          (resolvedClientId && r.cliente_id === resolvedClientId) ||
          (cleanPhone.length === 10 && rPhone === cleanPhone);
        if (matchesClient) {
          sameDayActiveCount += 1;
          sameDayActiveTotal += Number(r.total || r.precio || 0);
        }
      });
      if (sameDayActiveCount >= 1 || sameDayActiveTotal + total >= globalMinThreshold) {
        if (sameDayActiveCount >= 1) {
          const fragUpfront = total * (globalDefaultPercent / 100);
          if (finalUpfront < fragUpfront) {
            finalUpfront = fragUpfront;
            motivo = `Aplica anticipo del ${globalDefaultPercent}% por contar ya con ${sameDayActiveCount} cita(s) activa(s) en la misma fecha.`;
          }
        }
      }
    } catch {
      // Non-fatal
    }
  }

  if (globalActive && total >= globalMinThreshold) {
    const thresholdUpfront = total * (globalDefaultPercent / 100);
    if (finalUpfront < thresholdUpfront) {
      finalUpfront = thresholdUpfront;
      motivo = `Aplica anticipo del ${globalDefaultPercent}% por monto total ($${total} MXN) igual o superior al umbral de $${globalMinThreshold} MXN.`;
    }
  }

  // Las preferencias de Sofía pueden exigir más anticipo, pero no eliminar
  // el mínimo obligatorio que también valida el motor compartido de reservas.
  const sofia = (await db.collection('settings').doc('sofia').get()).data();
  if (sofia?.requireDeposit === true) {
    const threshold = Number(sofia.depositMinAmount ?? globalMinThreshold);
    const percent = Number(sofia.depositPercentage ?? globalDefaultPercent);
    if (Number.isFinite(threshold) && threshold >= 0 && Number.isFinite(percent) && percent > 0 && percent <= 100 && total >= threshold) {
      finalUpfront = Math.max(finalUpfront, total * percent / 100);
    }
  }

  finalUpfront = Math.min(total, Math.max(0, Math.round(finalUpfront * 100) / 100));
  const requiereAnticipo = finalUpfront > 0;
  const saldoPendiente = Math.max(0, total - finalUpfront);
  const porcentaje = total > 0 ? Math.round((finalUpfront / total) * 100) : 0;

  return {
    requiereAnticipo,
    montoTotal: total,
    montoAnticipo: finalUpfront,
    porcentajeAnticipo: porcentaje,
    saldoPendiente,
    motivo: motivo || (requiereAnticipo ? `Anticipo requerido: $${finalUpfront} MXN (${porcentaje}%)` : 'No requiere anticipo'),
  };
}

export async function crearPreferenciaMercadoPagoChat({
  reservationId,
  title,
  amount,
  clientName,
  clientPhone,
  isFullPayment = false,
}: {
  reservationId: string;
  title: string;
  amount: number;
  clientName?: string;
  clientPhone?: string;
  isFullPayment?: boolean;
}): Promise<{ id: string; initPoint: string } | null> {
  try {
    let accessToken = '';
    try {
      const db = getDb();
      const configDoc = await db.collection('configuracion').doc('mercadopago').get();
      if (configDoc.exists) {
        const fsToken = configDoc.data()?.accessToken;
        if (fsToken && typeof fsToken === 'string' && fsToken.trim().length > 10) {
          accessToken = fsToken.trim();
        }
      }
    } catch (e) {
      console.warn('[MP Chat] Could not read configuracion/mercadopago from Firestore:', e);
    }

    if (!accessToken) {
      accessToken =
        process.env.MP_WEB_ACCESS_TOKEN ||
        process.env.MERCADO_PAGO_ACCESS_TOKEN ||
        process.env.MP_ACCESS_TOKEN ||
        '';
    }

    if (!accessToken || accessToken.length < 10) {
      console.error('[MP Chat] Access token is missing or invalid.');
      return null;
    }

    const client = new MercadoPagoConfig({ accessToken });
    const preference = new Preference(client);

    let baseUrl = process.env.NEXT_PUBLIC_BASE_URL || process.env.NEXT_PUBLIC_APP_URL || 'https://vatosalfa.com';
    if (!baseUrl || baseUrl.includes('localhost') || baseUrl.includes('127.0.0.1')) {
      baseUrl = 'https://vatosalfa.com';
    }
    if (baseUrl.endsWith('/')) baseUrl = baseUrl.slice(0, -1);
    const returnUrl = baseUrl;

    const backUrls = {
      success: `${returnUrl}/`,
      failure: `${returnUrl}/reserva/fallida`,
      pending: `${returnUrl}/`,
    };

    const nameParts = (clientName || 'Cliente').trim().split(/\s+/);
    const firstName = nameParts[0] || 'Cliente';
    const lastName = nameParts.slice(1).join(' ') || 'Alfa';
    const cleanPhone = (clientPhone || '').replace(/\D/g, '').slice(-10);

    const bodyData = {
      items: [
        {
          id: isFullPayment ? 'full_payment' : 'deposit',
          title: `${isFullPayment ? 'Pago Total Cita' : 'Anticipo'}: ${title}`.substring(0, 250),
          description: `${isFullPayment ? 'Pago total (100%)' : 'Anticipo'} para reserva en VATOS ALFA Barber Shop (${title})`.substring(0, 250),
          category_id: 'services',
          quantity: 1,
          currency_id: 'MXN',
          unit_price: Math.round(amount * 100) / 100,
        },
      ],
      payer: {
        name: firstName,
        surname: lastName,
        ...(cleanPhone.length === 10
          ? {
              phone: {
                area_code: '52',
                number: cleanPhone,
              },
            }
          : {}),
      },
      external_reference: reservationId,
      statement_descriptor: 'VATOS ALFA',
      expires: true,
      expiration_date_from: new Date().toISOString(),
      expiration_date_to: new Date(Date.now() + 30 * 60 * 1000).toISOString(),
      payment_methods: {
        installments: 1,
        excluded_payment_types: [{ id: 'ticket' }],
      },
      back_urls: backUrls,
      auto_return: 'approved' as const,
      metadata: {
        reservation_id: reservationId,
        origin: 'chatbot',
      },
      notification_url: 'https://vatosalfa.com/api/mercado-pago-webhook',
    };

    const result = await preference.create({ body: bodyData });
    const initPoint = result.init_point || result.sandbox_init_point || '';
    return {
      id: result.id || '',
      initPoint,
    };
  } catch (err) {
    console.error('Error creating Mercado Pago preference for chat:', err);
    return null;
  }
}
