import { NextRequest, NextResponse } from 'next/server';
import { MercadoPagoConfig, Preference } from 'mercadopago';
import { getDb } from '@/lib/firebase-server';
import { escapeHtml } from '@/lib/server-auth';

let cachedMpToken: { token: string; expiresAt: number } | null = null;

async function getMercadoPagoToken(db: FirebaseFirestore.Firestore): Promise<string> {
  if (cachedMpToken && Date.now() < cachedMpToken.expiresAt) {
    return cachedMpToken.token;
  }
  let accessToken = '';
  try {
    const configDoc = await db.collection('configuracion').doc('mercadopago').get();
    if (configDoc.exists) {
      const fsToken = configDoc.data()?.accessToken;
      if (fsToken && typeof fsToken === 'string' && fsToken.trim().length > 10) {
        accessToken = fsToken.trim();
      }
    }
  } catch (_) {}

  if (!accessToken) {
    accessToken =
      process.env.MP_WEB_ACCESS_TOKEN ||
      process.env.MERCADO_PAGO_ACCESS_TOKEN ||
      process.env.MP_ACCESS_TOKEN ||
      '';
  }

  if (accessToken && accessToken.length >= 10) {
    cachedMpToken = { token: accessToken, expiresAt: Date.now() + 5 * 60 * 1000 };
  }
  return accessToken;
}

function renderStatusHtml(title: string, message: string, ctaText: string, ctaUrl: string) {
  const safeTitle = escapeHtml(title);
  const safeMessage = escapeHtml(message);
  const safeCtaText = escapeHtml(ctaText);
  const safeCtaUrl = /^https?:\/\//i.test(String(ctaUrl || '').trim())
    ? escapeHtml(String(ctaUrl).trim())
    : 'https://vatosalfa.com';

  return `<!DOCTYPE html>
<html lang="es">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${safeTitle} • VATOS ALFA Barber Shop</title>
  <meta property="og:title" content="${safeTitle} • VATOS ALFA Barber Shop" />
  <meta property="og:description" content="${safeMessage}" />
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      min-height: 100vh;
      display: flex;
      align-items: center;
      justify-content: center;
      background: radial-gradient(circle at top, #111D38 0%, #0A1224 55%, #070D1B 100%);
      color: #FFFFFF;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      padding: 24px;
    }
    .card {
      max-width: 420px;
      width: 100%;
      background: rgba(15, 23, 42, 0.9);
      border: 1.5px solid rgba(56, 189, 248, 0.45);
      border-radius: 22px;
      padding: 32px 24px;
      text-align: center;
      box-shadow: 0 20px 50px rgba(0, 0, 0, 0.65), 0 0 25px rgba(37, 99, 235, 0.25);
    }
    .badge {
      display: inline-block;
      padding: 5px 12px;
      border-radius: 999px;
      background: rgba(37, 99, 235, 0.22);
      border: 1px solid rgba(56, 189, 248, 0.5);
      color: #38BDF8;
      font-size: 11px;
      font-weight: 800;
      letter-spacing: 0.8px;
      text-transform: uppercase;
      margin-bottom: 16px;
    }
    h1 {
      font-size: 21px;
      font-weight: 900;
      margin-bottom: 12px;
      line-height: 1.3;
    }
    p {
      font-size: 14px;
      color: #CBD5E1;
      line-height: 1.6;
      margin-bottom: 24px;
    }
    a.btn {
      display: inline-block;
      width: 100%;
      padding: 14px 20px;
      border-radius: 14px;
      background: linear-gradient(135deg, #2563EB 0%, #1D4ED8 100%);
      border: 1px solid rgba(96, 165, 250, 0.55);
      color: #FFFFFF;
      font-weight: 800;
      font-size: 14px;
      text-decoration: none;
    }
  </style>
</head>
<body>
  <div class="card">
    <div class="badge">VATOS ALFA BARBER SHOP</div>
    <h1>${safeTitle}</h1>
    <p>${safeMessage}</p>
    <a class="btn" href="${safeCtaUrl}">${safeCtaText}</a>
  </div>
</body>
</html>`;
}

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const resolvedParams = await Promise.resolve(context.params);
    const reservationId = String(resolvedParams.id || '').trim();
    const mode = req.nextUrl.searchParams.get('m') === 'full' ? 'full' : 'deposit';
    const wantsJson = req.nextUrl.searchParams.get('format') === 'json';

    if (!reservationId || !/^[a-zA-Z0-9_-]{4,64}$/.test(reservationId)) {
      return new NextResponse(
        renderStatusHtml(
          'Enlace no válido',
          'La referencia de la cita solicitada no es válida.',
          'Ir a VATOS ALFA',
          'https://vatosalfa.com'
        ),
        { status: 400, headers: { 'Content-Type': 'text/html; charset=utf-8' } }
      );
    }

    const db = getDb();

    // Si es el bot de vista previa de WhatsApp / redes sociales, devolver metadatos dinámicos actuales SIN crear preferencia nueva
    const ua = (req.headers.get('user-agent') || '').toLowerCase();
    const isPreviewBot =
      ua.includes('whatsapp') ||
      ua.includes('facebookexternalhit') ||
      ua.includes('telegrambot') ||
      ua.includes('twitterbot');

    if (isPreviewBot) {
      let previewTitle = 'Pago Seguro de Anticipo';
      let previewDesc = 'Confirma tu cita en VATOS ALFA Barber Shop con SPEI o tarjeta.';
      if (!reservationId.startsWith('topup_')) {
        try {
          let previewDoc = await db.collection('reservas').doc(reservationId).get();
          if (!previewDoc.exists) {
            const qPreview = await db
              .collection('reservas')
              .where('folio', '==', reservationId)
              .limit(1)
              .get();
            if (!qPreview.empty) previewDoc = qPreview.docs[0];
          }
          if (previewDoc.exists) {
            const pData = previewDoc.data() || {};
            const pItemsSum = Array.isArray(pData.items)
              ? pData.items.reduce(
                  (acc: number, it: any) =>
                    acc + Number(it.precio || it.price || 0) * Number(it.cantidad || 1),
                  0
                )
              : 0;
            const pTotal = Number(pData.precio || pItemsSum || pData.total || 0);
            const pAlreadyPaid = Math.max(0, Number(pData.anticipo_pagado || pData.anticipoPagado || 0));
            const pDeposit =
              Number(pData.anticipo_esperado || pData.monto_anticipo || 0) ||
              Math.round(pTotal * 0.5) ||
              100;
            const pBaseTarget = mode === 'full' && pTotal > 0 ? pTotal : pDeposit;
            const pTarget = Math.max(1, Math.round((pBaseTarget - pAlreadyPaid) * 100) / 100);
            const pServices =
              Array.isArray(pData.items) && pData.items.length > 0
                ? pData.items.map((i: any) => i.nombre || i.servicio).filter(Boolean).join(', ')
                : pData.servicio || 'Servicio de Barbería';
            const pAmountStr = Number(pTarget).toLocaleString('es-MX', {
              minimumFractionDigits: 2,
              maximumFractionDigits: 2,
            });
            previewTitle = `${mode === 'full' ? 'Pago Total Cita' : 'Anticipo Cita'} - ${pServices} ($${pAmountStr} MXN)`;
            previewDesc = `Realiza tu ${mode === 'full' ? 'pago total' : 'anticipo'} de $${pAmountStr} MXN (SPEI o tarjeta) para confirmar tu cita en VATOS ALFA Barber Shop.`;
          }
        } catch (_) {}
      }
      return new NextResponse(
        renderStatusHtml(
          previewTitle,
          previewDesc,
          'Continuar al pago',
          `https://vatosalfa.com/p/${encodeURIComponent(reservationId)}${mode === 'full' ? '?m=full' : ''}`
        ),
        {
          status: 200,
          headers: {
            'Content-Type': 'text/html; charset=utf-8',
            'Cache-Control': 'no-store, no-cache, must-revalidate',
          },
        }
      );
    }

    // Manejo dedicado de recargas en línea de Saldo Pase Alfa (topup_*)
    if (reservationId.startsWith('topup_')) {
      const recargaDoc = await db.collection('recargas_monedero').doc(reservationId).get();
      if (!recargaDoc.exists) {
        if (wantsJson) {
          return NextResponse.json({ error: 'Solicitud de recarga no encontrada' }, { status: 404 });
        }
        return new NextResponse(
          renderStatusHtml(
            'Recarga no encontrada',
            'El enlace de recarga solicitado no existe o expiró.',
            'Ir a VATOS ALFA',
            'https://vatosalfa.com'
          ),
          { status: 404, headers: { 'Content-Type': 'text/html; charset=utf-8' } }
        );
      }

      let recData = recargaDoc.data() || {};
      const statusParam = String(req.nextUrl.searchParams.get('status') || '').toLowerCase();
      const shouldLiveVerify = wantsJson && req.nextUrl.searchParams.get('verify') === '1';

      if (shouldLiveVerify && !recData.acreditado) {
        try {
          const accessToken = await getMercadoPagoToken(db);
          if (accessToken) {
            const mpRes = await fetch(
              `https://api.mercadopago.com/v1/payments/search?external_reference=${encodeURIComponent(
                reservationId
              )}&sort=date_created&criteria=desc`,
              {
                headers: { Authorization: `Bearer ${accessToken}` },
                cache: 'no-store',
              }
            );
            if (mpRes.ok) {
              const mpJson = await mpRes.json().catch(() => ({}));
              const results = Array.isArray(mpJson?.results) ? mpJson.results : [];
              const approvedPayment = results.find((p: any) => p?.status === 'approved' && p?.id);
              if (approvedPayment?.id) {
                await fetch(`${req.nextUrl.origin}/api/mercado-pago-webhook`, {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({
                    type: 'payment',
                    data: { id: String(approvedPayment.id) },
                  }),
                }).catch(() => {});
                const refreshedDoc = await db.collection('recargas_monedero').doc(reservationId).get();
                if (refreshedDoc.exists) {
                  recData = refreshedDoc.data() || recData;
                }
              }
            }
          }
        } catch {
          // Proceed with Firestore snapshot if live verification fails
        }
      }

      const montoStr = `$${Number(recData.monto || 0).toLocaleString('es-MX', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      })} MXN`;
      const bonoCoins = Number(recData.bono_alfa_coins || 0);
      const bonoStr = bonoCoins > 0 ? ` y +${bonoCoins} Alfa Coins promocionales` : '';

      if (recData.acreditado === true || recData.estado === 'aprobada' || (!wantsJson && statusParam === 'approved')) {
        if (wantsJson) {
          return NextResponse.json({
            id: reservationId,
            status: recData.acreditado === true ? 'approved' : String(recData.estado || 'pending'),
            acreditado: Boolean(recData.acreditado),
            monto: Number(recData.monto || 0),
            bonoCoins,
          });
        }
        return new NextResponse(
          renderStatusHtml(
            '¡Recarga de Saldo Confirmada!',
            `Tu abono de ${montoStr}${bonoStr} se acreditó en tu Saldo Pase Alfa. Ya puedes cerrar esta ventana y volver a la App Móvil VATOS ALFA.`,
            'Ir a VATOS ALFA',
            'https://vatosalfa.com'
          ),
          { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } }
        );
      }

      if (statusParam === 'pending') {
        return new NextResponse(
          renderStatusHtml(
            'Recarga en Proceso de Validación',
            `Tu transferencia o pago por ${montoStr} está siendo confirmado por Mercado Pago. Tu Saldo Pase Alfa se actualizará automáticamente en la App Móvil en cuanto se acredite.`,
            'Ir a VATOS ALFA',
            'https://vatosalfa.com'
          ),
          { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } }
        );
      }

      if (statusParam === 'failure') {
        return new NextResponse(
          renderStatusHtml(
            'Pago no completado',
            'No se realizó ningún cargo. Puedes cerrar esta ventana e intentarlo nuevamente desde tu App Móvil VATOS ALFA.',
            'Ir a VATOS ALFA',
            'https://vatosalfa.com'
          ),
          { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } }
        );
      }

      if (recData.init_point) {
        if (wantsJson) {
          return NextResponse.json({
            id: recData.mercado_pago_preference_id || reservationId,
            initPoint: recData.init_point,
          });
        }
        return NextResponse.redirect(recData.init_point, 302);
      }
    }

    let resDoc = await db.collection('reservas').doc(reservationId).get();

    // Si se pasó el folio (ej. VA-312104) en vez del ID de documento de Firestore, buscar por folio
    if (!resDoc.exists) {
      const qFolio = await db
        .collection('reservas')
        .where('folio', '==', reservationId)
        .limit(1)
        .get();
      if (!qFolio.empty) {
        resDoc = qFolio.docs[0];
      }
    }

    if (!resDoc.exists) {
      // Respaldo para reservas en línea pendientes de pago (mp_checkout_drafts):
      // Permite que el enlace corto /p/{id} funcione igual de limpio que el de recepción (redirección HTTP 302 directa)
      const draftDoc = await db.collection('mp_checkout_drafts').doc(reservationId).get();
      if (draftDoc.exists) {
        const draftData = draftDoc.data() || {};
        const createdMs =
          draftData.createdAt?.toMillis?.() ||
          (draftData.createdAt ? new Date(draftData.createdAt).getTime() : 0);
        const isExpired = createdMs > 0 && Date.now() - createdMs > 2 * 60 * 60 * 1000;

        const draftMpToken = await getMercadoPagoToken(db);
        if (draftMpToken) {
          try {
            const mpCheckRes = await fetch(
              `https://api.mercadopago.com/v1/payments/search?external_reference=${encodeURIComponent(reservationId)}&status=approved&limit=1`,
              { headers: { Authorization: `Bearer ${draftMpToken}` } }
            );
            if (mpCheckRes.ok) {
              const mpCheckData = await mpCheckRes.json();
              if (Array.isArray(mpCheckData.results) && mpCheckData.results.length > 0) {
                return new NextResponse(
                  renderStatusHtml(
                    '¡Anticipo ya confirmado!',
                    'Detectamos que tu pago ya fue aprobado en Mercado Pago. No es necesario volver a pagar.',
                    'Ver confirmación',
                    `https://vatosalfa.com/reserva/confirmada?external_reference=${encodeURIComponent(reservationId)}`
                  ),
                  { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } }
                );
              }
            }
          } catch (_) {}
        }

        if (!isExpired && draftData.init_point) {
          if (wantsJson) {
            return NextResponse.json({
              id: draftData.preferenceId || reservationId,
              initPoint: draftData.init_point,
            });
          }
          const draftRedirect = NextResponse.redirect(draftData.init_point, 302);
          draftRedirect.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate');
          return draftRedirect;
        }
      }

      if (wantsJson) {
        return NextResponse.json(
          { error: 'Reserva no encontrada', reservationId },
          { status: 404 }
        );
      }
      return new NextResponse(
        renderStatusHtml(
          'Cita no disponible',
          'Esta cita ya no se encuentra activa en el sistema o el tiempo de tolerancia para el anticipo venció.',
          'Agendar nueva cita',
          'https://vatosalfa.com/reservar'
        ),
        { status: 404, headers: { 'Content-Type': 'text/html; charset=utf-8' } }
      );
    }

    const resolvedDocId = resDoc.id;
    const resData = resDoc.data() || {};
    const estado = String(resData.estado || '').trim();
    const pagoEstado = String(resData.pago_estado || '').trim();

    if (estado === 'Cancelado' || estado === 'Cancelada' || estado === 'No_asiste') {
      if (wantsJson) {
        return NextResponse.json(
          { error: 'Cita cancelada o caducada', reservationId: resolvedDocId },
          { status: 410 }
        );
      }
      return new NextResponse(
        renderStatusHtml(
          'Enlace Caducado',
          'El tiempo de tolerancia de 30 minutos para realizar el anticipo venció y el horario fue liberado automáticamente.',
          'Agendar nuevo horario',
          'https://vatosalfa.com/reservar'
        ),
        { status: 410, headers: { 'Content-Type': 'text/html; charset=utf-8' } }
      );
    }

    if (
      mode === 'deposit' &&
      (pagoEstado === 'Pagado' || pagoEstado === 'deposit_paid' || pagoEstado === 'anticipo_pagado')
    ) {
      return new NextResponse(
        renderStatusHtml(
          '¡Anticipo ya confirmado!',
          'El anticipo de tu cita ya fue registrado exitosamente. ¡Te esperamos en VATOS ALFA!',
          'Ver detalles',
          `https://vatosalfa.com/reserva/confirmada?reservation_id=${resolvedDocId}`
        ),
        { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } }
      );
    }

    // Verificación en vivo con Mercado Pago antes de cobrar: evita cobros dobles si el cliente ya pagó pero el webhook aún está en tránsito
    const liveMpToken = await getMercadoPagoToken(db);
    if (liveMpToken && mode === 'deposit') {
      try {
        const mpCheckRes = await fetch(
          `https://api.mercadopago.com/v1/payments/search?external_reference=${encodeURIComponent(resolvedDocId)}&status=approved&limit=1`,
          { headers: { Authorization: `Bearer ${liveMpToken}` } }
        );
        if (mpCheckRes.ok) {
          const mpCheckData = await mpCheckRes.json();
          if (Array.isArray(mpCheckData.results) && mpCheckData.results.length > 0) {
            return new NextResponse(
              renderStatusHtml(
                '¡Anticipo ya confirmado!',
                'Detectamos que tu pago ya fue aprobado en Mercado Pago. No es necesario volver a pagar.',
                'Ver confirmación',
                `https://vatosalfa.com/reserva/confirmada?external_reference=${resolvedDocId}`
              ),
              { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } }
            );
          }
        }
      } catch (_) {}
    }

    let itemsSum = Array.isArray(resData.items)
      ? resData.items.reduce(
          (acc: number, it: any) =>
            acc + Number(it.precio || it.price || 0) * Number(it.cantidad || 1),
          0
        )
      : 0;
    let totalAmount = Number(resData.total_grupo || resData.precio || itemsSum || resData.total || 0);
    let alreadyPaid = Math.max(0, Number(resData.anticipo_pagado || resData.anticipoPagado || 0));

    // Soporte multi-barbero ("Por Separado"): sumar totales y anticipos de todo el grupo vinculado
    const groupIds: string[] = Array.isArray(resData.grupo_reservas_ids)
      ? Array.from(new Set(resData.grupo_reservas_ids.map((id: any) => String(id || '').trim()).filter(Boolean)))
      : [];
    let groupServicesNames: string[] = [];
    if (groupIds.length > 1) {
      const groupSnaps = await Promise.all(
        groupIds.map((gid) => db.collection('reservas').doc(gid).get())
      );
      let grpTotal = 0;
      let grpPaid = 0;
      for (const gDoc of groupSnaps) {
        if (!gDoc.exists) continue;
        const g = gDoc.data() || {};
        const gItemsSum = Array.isArray(g.items)
          ? g.items.reduce((a: number, it: any) => a + Number(it.precio || it.price || 0) * Number(it.cantidad || 1), 0)
          : 0;
        grpTotal += Number(g.total || g.precio || gItemsSum || 0);
        grpPaid += Math.max(0, Number(g.anticipo_pagado || g.anticipoPagado || 0));
        if (g.servicio) groupServicesNames.push(String(g.servicio));
      }
      if (grpTotal > 0) totalAmount = Math.max(totalAmount, grpTotal);
      alreadyPaid = Math.max(alreadyPaid, grpPaid);
    }

    const depositAmount =
      Number(resData.monto_anticipo_grupo || 0) ||
      Number(resData.anticipo_esperado || resData.monto_anticipo || 0) ||
      Math.round(totalAmount * 0.5) ||
      100;
    const baseTargetAmount = mode === 'full' && totalAmount > 0 ? totalAmount : depositAmount;
    const targetAmount = Math.max(1, Math.round((baseTargetAmount - (groupIds.length > 1 ? 0 : alreadyPaid)) * 100) / 100);

    const servicesText =
      groupServicesNames.length > 1
        ? groupServicesNames.join(' + ')
        : Array.isArray(resData.items) && resData.items.length > 0
          ? resData.items.map((i: any) => i.nombre || i.servicio).filter(Boolean).join(', ')
          : resData.servicio || 'Servicio de Barbería';

    // Si ya existe un link generado hace menos de 25 minutos Y coincide exactamente en monto y servicios actuales, reutilizarlo de inmediato
    const existingLink =
      mode === 'full'
        ? resData.mercado_pago_link_total
        : resData.mercado_pago_link || resData.link_pago_anticipo;
    const linkCreatedAtMs = Number(
      mode === 'full' ? resData.mercado_pago_link_total_ts : resData.mercado_pago_link_ts
    ) || 0;
    const cachedLinkAmount = Number(
      mode === 'full' ? resData.mercado_pago_link_total_amount : resData.mercado_pago_link_amount
    ) || 0;
    const cachedLinkServices = String(
      mode === 'full' ? resData.mercado_pago_link_total_services : resData.mercado_pago_link_services
    ).trim();
    const sameAmount = cachedLinkAmount > 0 && Math.abs(cachedLinkAmount - targetAmount) < 0.01;
    const sameServices = Boolean(cachedLinkServices) && cachedLinkServices === servicesText.trim();

    if (existingLink && sameAmount && sameServices && linkCreatedAtMs > 0 && Date.now() - linkCreatedAtMs < 25 * 60 * 1000) {
      if (wantsJson) {
        return NextResponse.json({
          id: mode === 'full' ? resData.mercado_pago_preference_id_total || resolvedDocId : resData.mercado_pago_preference_id || resolvedDocId,
          initPoint: existingLink,
        });
      }
      const resRedirect = NextResponse.redirect(existingLink, 302);
      resRedirect.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate');
      return resRedirect;
    }

    // Generar una preferencia fresca de Mercado Pago al vuelo
    const accessToken = await getMercadoPagoToken(db);
    if (!accessToken) {
      if (existingLink && sameAmount) {
        const resRedirect = NextResponse.redirect(existingLink, 302);
        resRedirect.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate');
        return resRedirect;
      }
      return new NextResponse(
        renderStatusHtml(
          'Error temporal de conexión',
          'No se pudo conectar con la pasarela de pago en este momento. Intenta de nuevo en unos segundos.',
          'Reintentar',
          `https://vatosalfa.com/p/${resolvedDocId}`
        ),
        { status: 500, headers: { 'Content-Type': 'text/html; charset=utf-8' } }
      );
    }

    const clientName = resData.customer?.nombre || resData.cliente_nombre || 'Cliente';
    const clientLastName = resData.customer?.apellido || '';
    const clientEmail = resData.customer?.correo || resData.cliente_email || '';
    const clientPhone = String(resData.customer?.telefono || resData.cliente_telefono || '').replace(
      /\D/g,
      ''
    );

    const client = new MercadoPagoConfig({ accessToken });
    const preference = new Preference(client);
    const returnUrl = 'https://vatosalfa.com';

    const prefResult = await preference.create({
      body: {
        items: [
          {
            id: mode === 'full' ? 'full_payment' : 'deposit',
            title: `${mode === 'full' ? 'Pago Total Cita' : 'Anticipo Cita'} - ${servicesText}`,
            quantity: 1,
            unit_price: Number(targetAmount),
            category_id: 'services',
            description: servicesText,
          },
        ],
        payer: {
          ...(clientEmail && clientEmail.includes('@') ? { email: clientEmail } : {}),
          ...(clientName && clientName.length > 2 ? { name: clientName } : {}),
          ...(clientLastName && clientLastName.length > 2 ? { surname: clientLastName } : {}),
          ...(clientPhone.length === 10
            ? { phone: { area_code: '52', number: clientPhone } }
            : {}),
        },
        external_reference: resolvedDocId,
        statement_descriptor: 'VATOS ALFA',
        expires: true,
        expiration_date_from: new Date().toISOString(),
        expiration_date_to: new Date(Date.now() + 30 * 60 * 1000).toISOString(),
        payment_methods: {
          installments: 1,
          excluded_payment_types: [{ id: 'ticket' }],
        },
        back_urls: {
          success: `${returnUrl}/reserva/confirmada`,
          failure: `${returnUrl}/reserva/fallida`,
          pending: `${returnUrl}/reserva/pendiente`,
        },
        auto_return: 'approved',
        metadata: {
          reservation_id: resolvedDocId,
          ...(groupIds.length > 1 ? { grupo_reservas_ids: JSON.stringify(groupIds) } : {}),
        },
        notification_url: 'https://vatosalfa.com/api/mercado-pago-webhook',
      },
    });

    if (prefResult.init_point) {
      await db
        .collection('reservas')
        .doc(resolvedDocId)
        .update({
          ...(mode === 'full'
            ? {
                mercado_pago_link_total: prefResult.init_point,
                mercado_pago_preference_id_total: prefResult.id,
                mercado_pago_link_total_ts: Date.now(),
                mercado_pago_link_total_amount: targetAmount,
                mercado_pago_link_total_services: servicesText.trim(),
              }
            : {
                mercado_pago_link: prefResult.init_point,
                link_pago: prefResult.init_point,
                mercado_pago_preference_id: prefResult.id,
                mercado_pago_link_ts: Date.now(),
                mercado_pago_link_amount: targetAmount,
                mercado_pago_link_services: servicesText.trim(),
              }),
          anticipo_esperado: depositAmount,
          requiere_anticipo: true,
        })
        .catch(() => {});

      if (wantsJson) {
        return NextResponse.json({
          id: prefResult.id || resolvedDocId,
          initPoint: prefResult.init_point,
          sandboxInitPoint: prefResult.sandbox_init_point,
        });
      }

      const resRedirect = NextResponse.redirect(prefResult.init_point, 302);
      resRedirect.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate');
      return resRedirect;
    }

      return new NextResponse(
        renderStatusHtml(
          'Error al abrir pasarela',
          'No fue posible inicializar el enlace de pago. Por favor intenta nuevamente.',
          'Reintentar',
          `https://vatosalfa.com/p/${encodeURIComponent(reservationId)}`
        ),
        { status: 500, headers: { 'Content-Type': 'text/html; charset=utf-8' } }
      );
  } catch (err: any) {
    console.error('[ShortPayRedirect] Error:', err);
    return new NextResponse(
      renderStatusHtml(
        'Error inesperado',
        'Ocurrió un inconveniente al abrir el enlace de pago.',
        'Ir a VATOS ALFA',
        'https://vatosalfa.com'
      ),
      { status: 500, headers: { 'Content-Type': 'text/html; charset=utf-8' } }
    );
  }
}
