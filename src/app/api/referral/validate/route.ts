import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/firebase-server';
import { checkRateLimit, getRequestIp } from '@/lib/server-auth';
import {
  DEFAULT_REFERRAL_CONFIG,
  findMatchingReferrerClient,
  parseAndValidateReferralCode,
  validateInvitedClientEligibility,
} from '@/lib/benefit-security';

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
};

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: CORS_HEADERS });
}

function getCurrentYearMonthMexico(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Mexico_City',
    year: 'numeric',
    month: '2-digit',
  })
    .format(new Date())
    .slice(0, 7);
}

/**
 * Endpoint Zero-Trust para validar códigos de invitación "Invita a un Amigo" (ALFA-NOMBRE-XXXX)
 * o cupones comerciales desde la App Móvil, Kiosco o Estación sin exponer la colección `clientes`.
 */
export async function POST(req: NextRequest) {
  try {
    const ip = await getRequestIp();
    const rl = checkRateLimit(`referral_validate:${ip}`, 20, 60_000);
    if (!rl.allowed) {
      return NextResponse.json(
        { ok: false, error: `Demasiados intentos. Espera ${rl.retryAfterSec}s e intenta de nuevo.` },
        { status: 429, headers: CORS_HEADERS }
      );
    }

    const body = await req.json().catch(() => ({}));
    const rawCode = String(body?.code || '').trim().toUpperCase();
    const invitedClientId = String(body?.clientId || '').trim();
    const invitedPhone = String(body?.clientPhone || '').replace(/\D/g, '').slice(-10);

    if (!rawCode || rawCode.length < 3 || rawCode.length > 36) {
      return NextResponse.json(
        { ok: false, error: 'Ingresa un código válido.' },
        { status: 400, headers: CORS_HEADERS }
      );
    }

    const db = getDb();
    if (!db) {
      return NextResponse.json(
        { ok: false, error: 'Servicio temporalmente no disponible.' },
        { status: 503, headers: CORS_HEADERS }
      );
    }

    // Caso 1: Código de Invitación "Invita a un Amigo" (ALFA-NOMBRE-XXXX)
    if (rawCode.startsWith('ALFA-')) {
      const parsed = parseAndValidateReferralCode(rawCode);
      if (!parsed.isValidFormat) {
        return NextResponse.json(
          { ok: false, error: parsed.rejectionReason || 'Formato de código inválido (ALFA-NOMBRE-XXXX).' },
          { status: 400, headers: CORS_HEADERS }
        );
      }

      const [paseSnap, clientsSnap] = await Promise.all([
        db.collection('configuracion').doc('pase_alfa').get(),
        db.collection('clientes').get(),
      ]);

      const referralCfg = {
        ...DEFAULT_REFERRAL_CONFIG,
        ...(paseSnap.exists ? paseSnap.data()?.referral_config || {} : {}),
      };

      if (referralCfg.activo === false) {
        return NextResponse.json(
          { ok: false, error: 'El programa "Invita a un Amigo" se encuentra temporalmente en pausa.' },
          { status: 400, headers: CORS_HEADERS }
        );
      }

      const allClients = clientsSnap.docs.map((d) => ({ id: d.id, ...d.data() } as any));
      const match = findMatchingReferrerClient(allClients, rawCode);
      if (!match.hostClient || match.error) {
        return NextResponse.json(
          { ok: false, error: match.error || `El código "${rawCode}" no pertenece a ningún miembro activo.` },
          { status: 404, headers: CORS_HEADERS }
        );
      }

      const hostClient = match.hostClient;

      // Validar límite mensual del anfitrión si aplica
      const monthlyLimit = Math.max(0, Number(referralCfg.limite_mensual_invitaciones || 0));
      if (monthlyLimit > 0) {
        const curMonth = getCurrentYearMonthMexico();
        const hostCanjesSnap = await db
          .collection('canjes_beneficios')
          .where('referrerId', '==', hostClient.id)
          .get();
        const usedThisMonth = hostCanjesSnap.docs.filter((docSnap) => {
          const cd = docSnap.data() || {};
          if (cd.benefitId !== 'invita_amigo' || cd.estado !== 'canjeado') return false;
          const dt = cd.fecha?.toDate
            ? cd.fecha.toDate()
            : cd.canjeadoEn?.toDate
              ? cd.canjeadoEn.toDate()
              : cd.creado_en?.toDate
                ? cd.creado_en.toDate()
                : null;
          if (!dt) return false;
          const ym = new Intl.DateTimeFormat('en-CA', {
            timeZone: 'America/Mexico_City',
            year: 'numeric',
            month: '2-digit',
          })
            .format(dt)
            .slice(0, 7);
          return ym === curMonth;
        }).length;

        if (usedThisMonth >= monthlyLimit) {
          return NextResponse.json(
            {
              ok: false,
              error: `El anfitrión ya alcanzó su límite de ${monthlyLimit} invitaciones canjeadas este mes.`,
            },
            { status: 400, headers: CORS_HEADERS }
          );
        }
      }

      // Buscar perfil del invitado para validar anti-autoinvitación e historial cero
      let invitedClientDoc: any = null;
      if (invitedClientId && invitedClientId !== 'guest' && invitedClientId !== 'guest_explorer' && invitedClientId !== 'sin_registro') {
        invitedClientDoc = allClients.find((c) => c.id === invitedClientId) || null;
      }
      if (!invitedClientDoc && invitedPhone.length === 10) {
        invitedClientDoc =
          allClients.find((c) => String(c.telefono || '').replace(/\D/g, '').slice(-10) === invitedPhone) || null;
      }

      if (invitedPhone.length === 10) {
        const hostPhone = String(hostClient.telefono || '').replace(/\D/g, '').slice(-10);
        if (hostPhone && hostPhone === invitedPhone) {
          return NextResponse.json(
            { ok: false, error: '⛔ AUTO-INVITACIÓN DETECTADA: No puedes canjear tu propio código de referido.' },
            { status: 400, headers: CORS_HEADERS }
          );
        }
      }

      if (invitedClientDoc) {
        let previousSalesCount = 0;
        let alreadyRedeemedReferral = false;
        const [salesSnap, canjesSnap] = await Promise.all([
          db.collection('ventas').where('cliente_id', '==', invitedClientDoc.id).get(),
          db.collection('canjes_beneficios').where('clienteId', '==', invitedClientDoc.id).get(),
        ]);

        previousSalesCount = salesSnap.docs.filter((d) => {
          const sd = d.data() || {};
          const st = String(sd.pago_estado || '').toLowerCase();
          if (
            sd.tipo_venta === 'anticipo' ||
            sd.tipo_venta === 'recarga_monedero' ||
            d.id.startsWith('deposit_') ||
            d.id.startsWith('topup_') ||
            sd.absorbed_in_sale_id
          ) {
            return false;
          }
          return sd.estado !== 'cancelada' && st !== 'cancelado' && st !== 'pendiente';
        }).length;

        alreadyRedeemedReferral = canjesSnap.docs.some((d) => {
          const cd = d.data() || {};
          return cd.benefitId === 'invita_amigo' && cd.estado === 'canjeado';
        });

        if (alreadyRedeemedReferral) {
          return NextResponse.json(
            { ok: false, error: 'Ya utilizaste un código de invitación anteriormente (válido solo 1 vez por cliente nuevo).' },
            { status: 400, headers: CORS_HEADERS }
          );
        }

        const enforceNew = referralCfg.solo_clientes_nuevos !== false;
        const elig = validateInvitedClientEligibility(
          invitedClientDoc,
          hostClient,
          enforceNew ? previousSalesCount : 0
        );
        if (!elig.isEligible) {
          return NextResponse.json(
            { ok: false, error: elig.rejectionReason || 'Este beneficio es exclusivo para clientes nuevos.' },
            { status: 400, headers: CORS_HEADERS }
          );
        }
      }

      const discountPct = Math.max(1, Math.min(100, Number(referralCfg.descuento_amigo_pct || 20)));
      const rewardCoins = Math.max(0, Number(referralCfg.recompensa_anfitrion_coins || 500));
      const minBaseServiceAmount = Math.max(0, Number(referralCfg.consumo_minimo_mxn || 0));
      const hostFirstName = String(hostClient.nombre || 'Miembro Alfa').trim().split(/\s+/)[0];
      const hostFullName = `${hostClient.nombre || ''} ${hostClient.apellido || ''}`.trim();
      const referralMsg = `¡Código validado! Invitación de ${hostFirstName}: tienes -${discountPct}% de descuento en los servicios de tu primera visita.`;

      return NextResponse.json(
        {
          ok: true,
          valid: true,
          kind: 'referral',
          code: parsed.fullCode,
          discountPercent: discountPct,
          discountFixed: 0,
          discountAmountFixed: 0,
          minBaseServiceAmount,
          rewardCoins,
          rewardHostCoins: rewardCoins,
          referrerId: hostClient.id,
          referrerName: hostFullName,
          referrerFirstName: hostFirstName,
          title: `Invitación de ${hostFirstName}`,
          promoTitle: `Invitación de ${hostFirstName}`,
          promoDescription: referralMsg,
          message: referralMsg,
        },
        { headers: CORS_HEADERS }
      );
    }

    // Caso 2: Cupón Comercial Activo en `promociones`
    const promosSnap = await db.collection('promociones').where('activa', '==', true).get();
    const todayIso = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Mexico_City',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());

    const matchedPromoDoc = promosSnap.docs.find((d) => {
      const pd = d.data() || {};
      const pCode = String(pd.codigo || pd.code || '').trim().toUpperCase();
      if (!pCode || pCode !== rawCode) return false;
      if (pd.fechaInicio && String(pd.fechaInicio) > todayIso) return false;
      if (pd.fechaFin && String(pd.fechaFin) < todayIso) return false;
      return true;
    });

    if (!matchedPromoDoc) {
      return NextResponse.json(
        { ok: false, error: `El código "${rawCode}" no existe o ya no se encuentra vigente.` },
        { status: 404, headers: CORS_HEADERS }
      );
    }

    const promoData = matchedPromoDoc.data() || {};
    const pctMatch = `${promoData.titulo || ''} ${promoData.descripcion || ''}`.match(/(\d+(?:\.\d+)?)\s*%/);
    const fixedMatch = `${promoData.titulo || ''} ${promoData.descripcion || ''}`.match(/-\s*\$\s*(\d+(?:\.\d+)?)/);
    const discountPercent = Number(promoData.descuento_porcentaje || promoData.descuento || (pctMatch ? pctMatch[1] : 0) || 0);
    const discountFixed = Number(promoData.descuento_fijo || (fixedMatch ? fixedMatch[1] : 0) || 0);

    const promoTitle = String(promoData.titulo || promoData.nombre || 'Promoción Aplicada');
    const promoDescription = String(promoData.descripcion || '');
    const promoMsg =
      discountPercent > 0
        ? `¡Cupón "${rawCode}" aplicado! Tienes -${discountPercent}% de descuento.`
        : discountFixed > 0
          ? `¡Cupón "${rawCode}" aplicado! Tienes -$${discountFixed.toFixed(2)} MXN de descuento.`
          : `¡Cupón "${rawCode}" aplicado!`;

    return NextResponse.json(
      {
        ok: true,
        valid: true,
        kind: 'promo',
        promoId: matchedPromoDoc.id,
        code: rawCode,
        title: promoTitle,
        promoTitle,
        promoDescription,
        discountPercent,
        discountFixed,
        discountAmountFixed: discountFixed,
        minBaseServiceAmount: Number(promoData.consumo_minimo || promoData.min_amount || 0),
        message: promoMsg,
      },
      { headers: CORS_HEADERS }
    );
  } catch (err) {
    console.error('[ReferralValidate API] Error:', err);
    return NextResponse.json(
      { ok: false, error: 'No se pudo validar el código en este momento.' },
      { status: 500, headers: CORS_HEADERS }
    );
  }
}
