// API Route for email quick actions (confirm/cancel appointments)
// GET is strictly read-only (redirects to /cita/accion confirmation page so email security scanners cannot cancel appointments)
// POST performs the actual transactional update, including Saldo Pase Alfa refund/retention policy.

import { NextRequest, NextResponse } from 'next/server';
import { Timestamp } from 'firebase-admin/firestore';
import { getDb } from '@/lib/firebase-server';
import { checkRateLimit, getRequestIp } from '@/lib/server-auth';
import { sendBookingCancellation } from '@/lib/services/booking-cancellation-email';
import { evaluateCancellationPolicy } from '@/lib/booking-rules';
import { cancelReservationWithWalletPolicyServer } from '@/lib/services/reservation-cancellation-server';

function getAppBaseUrl(): string {
  const raw =
    process.env.NEXT_PUBLIC_APP_URL ||
    process.env.NEXT_PUBLIC_BASE_URL ||
    'https://vatosalfa.com';
  return raw.replace(/\/+$/, '');
}

function getTodayMexicoIso(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Mexico_City',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const token = String(searchParams.get('token') || '').trim();
  const action = String(searchParams.get('action') || '').trim(); // 'confirm' | 'cancel'

  const baseUrl = getAppBaseUrl();

  if (!token || !['confirm', 'cancel'].includes(action)) {
    return NextResponse.redirect(`${baseUrl}/cita/accion?status=error&message=Enlace+inválido`);
  }

  const db = getDb();
  if (!db) {
    return NextResponse.redirect(`${baseUrl}/cita/accion?status=error&message=Servicio+no+disponible`);
  }

  try {
    const snapshot = await db
      .collection('reservas')
      .where('actionToken', '==', token)
      .limit(1)
      .get();

    if (snapshot.empty) {
      return NextResponse.redirect(
        `${baseUrl}/cita/accion?status=error&message=Enlace+expirado+o+inválido`
      );
    }

    const reserva = snapshot.docs[0].data() || {};
    const todayIso = getTodayMexicoIso();
    if (reserva.fecha && String(reserva.fecha) < todayIso) {
      return NextResponse.redirect(`${baseUrl}/cita/accion?status=error&message=Esta+cita+ya+pasó`);
    }

    const currentStatus = reserva.status || reserva.estado || 'Reservado';
    const completedStatuses = ['Completado', 'Venta completada', 'No asiste'];
    if (completedStatuses.includes(currentStatus)) {
      return NextResponse.redirect(
        `${baseUrl}/cita/accion?status=error&message=Esta+cita+ya+fue+procesada`
      );
    }

    if (action === 'confirm' && currentStatus === 'Confirmado') {
      return NextResponse.redirect(
        `${baseUrl}/cita/accion?status=already&action=confirm&nombre=${encodeURIComponent(reserva.cliente_nombre || '')}`
      );
    }
    if (action === 'cancel' && currentStatus === 'Cancelado') {
      return NextResponse.redirect(
        `${baseUrl}/cita/accion?status=already&action=cancel&nombre=${encodeURIComponent(reserva.cliente_nombre || '')}`
      );
    }

    const isUnpaidPending =
      reserva.pago_estado === 'pendiente_anticipo' ||
      reserva.pago_estado === 'pending_payment' ||
      reserva.pago_estado === 'pendiente' ||
      reserva.pago_estado === 'Pendiente';

    const paidDeposit = isUnpaidPending
      ? Number(reserva.pagado_con_monedero || 0)
      : Number(
          reserva.anticipo_pagado ||
            reserva.anticipoPagado ||
            reserva.monto_pagado_real ||
            reserva.monto_pagado ||
            0
        );

    let depositNotice = '';
    if (action === 'cancel' && paidDeposit > 0) {
      const rulesSnap = await db.collection('configuracion').doc('reglas_reservas').get();
      const rulesData = rulesSnap.exists ? rulesSnap.data() || {} : {};
      const evalRes = evaluateCancellationPolicy({
        appointmentDate: String(reserva.fecha || ''),
        appointmentTime: String(reserva.hora_inicio || reserva.hora || '10:00'),
        depositPaid: paidDeposit,
        rules: rulesData as any,
      });
      depositNotice = evalRes.isLate
        ? `Aviso importante: Faltan menos de ${evalRes.minHoursRequired} horas para tu cita. Si cancelas ahora, el anticipo de $${paidDeposit.toFixed(2)} MXN será retenido conforme a las políticas de reserva.`
        : `Tu anticipo de $${paidDeposit.toFixed(2)} MXN se abonará al 100% en tu Saldo Pase Alfa (sin fecha de vencimiento) para tu próxima visita.`;
    }

    const params = new URLSearchParams({
      status: 'pending',
      action,
      token,
      nombre: String(reserva.cliente_nombre || ''),
      fecha: String(reserva.fecha || ''),
      hora: String(reserva.hora_inicio || ''),
      ...(depositNotice ? { depositNotice } : {}),
    });

    return NextResponse.redirect(`${baseUrl}/cita/accion?${params.toString()}`);
  } catch (error) {
    console.error('[Cita Action GET] Error:', error);
    return NextResponse.redirect(`${baseUrl}/cita/accion?status=error&message=Error+interno`);
  }
}

export async function POST(req: NextRequest) {
  try {
    const ip = await getRequestIp();
    const rl = checkRateLimit(`cita_action:${ip}`, 15, 60_000);
    if (!rl.allowed) {
      return NextResponse.json(
        { status: 'error', message: `Demasiadas solicitudes. Intenta en ${rl.retryAfterSec}s.` },
        { status: 429 }
      );
    }

    const body = await req.json().catch(() => ({}));
    const token = String(body?.token || '').trim();
    const action = String(body?.action || '').trim();

    if (!token || !['confirm', 'cancel'].includes(action)) {
      return NextResponse.json(
        { status: 'error', message: 'Solicitud inválida.' },
        { status: 400 }
      );
    }

    const db = getDb();
    if (!db) {
      return NextResponse.json(
        { status: 'error', message: 'Servicio no disponible.' },
        { status: 503 }
      );
    }

    const snapshot = await db
      .collection('reservas')
      .where('actionToken', '==', token)
      .limit(1)
      .get();

    if (snapshot.empty) {
      return NextResponse.json(
        { status: 'error', message: 'Enlace expirado o inválido.' },
        { status: 404 }
      );
    }

    const reservaDoc = snapshot.docs[0];
    const reservaRef = reservaDoc.ref;
    const reservaId = reservaDoc.id;
    const initialReserva = reservaDoc.data() || {};
    const todayIso = getTodayMexicoIso();

    if (initialReserva.fecha && String(initialReserva.fecha) < todayIso) {
      return NextResponse.json({ status: 'error', message: 'Esta cita ya pasó.' }, { status: 400 });
    }

    const currentStatus = initialReserva.status || initialReserva.estado || 'Reservado';
    const completedStatuses = ['Completado', 'Venta completada', 'No asiste'];
    if (completedStatuses.includes(currentStatus)) {
      return NextResponse.json(
        { status: 'error', message: 'Esta cita ya fue procesada.' },
        { status: 400 }
      );
    }

    if (action === 'cancel') {
      if (currentStatus === 'Cancelado') {
        return NextResponse.json({
          status: 'already',
          action,
          nombre: initialReserva.cliente_nombre || '',
          fecha: initialReserva.fecha || '',
          hora: initialReserva.hora_inicio || '',
        });
      }

      const cancelOutcome = await cancelReservationWithWalletPolicyServer({
        db,
        reservationId: reservaId,
        reason: 'Cancelado por el cliente desde el correo',
        actorLabel: 'Cliente (vía Email)',
        clearActionToken: true,
      });

      sendBookingCancellation({
        reservationId: reservaId,
        reservation: { ...cancelOutcome.reservaData, id: reservaId, estado: 'Cancelado' },
        reason: 'Cancelado por el cliente desde el correo',
      }).catch((err) => {
        console.error('[Cita Action POST] Error enviando correo de cancelación:', err);
      });

      const refundSummary =
        cancelOutcome.refundedAmount > 0
          ? `Se abonaron +$${cancelOutcome.refundedAmount.toFixed(2)} MXN a tu Saldo Pase Alfa (nuevo saldo disponible: $${cancelOutcome.newBalance.toFixed(2)} MXN, sin fecha de vencimiento).`
          : cancelOutcome.retainedAmount > 0
            ? `Por cancelación con menos de ${cancelOutcome.minHoursRequired} horas de anticipación, el anticipo de $${cancelOutcome.retainedAmount.toFixed(2)} MXN fue retenido.`
            : '';

      return NextResponse.json({
        status: 'success',
        action: 'cancel',
        nombre: initialReserva.cliente_nombre || '',
        fecha: initialReserva.fecha || '',
        hora: initialReserva.hora_inicio || '',
        refundSummary,
      });
    }

    // Flujo de Confirmación ('confirm')
    const txOutcome = await db.runTransaction(async (tx) => {
      const freshDoc = await tx.get(reservaRef);
      if (!freshDoc.exists) {
        return { kind: 'error' as const, message: 'La cita ya no existe.' };
      }
      const reserva = freshDoc.data() || {};
      if (reserva.actionToken !== token) {
        return { kind: 'error' as const, message: 'Este enlace ya fue utilizado o expiró.' };
      }
      const freshStatus = reserva.status || reserva.estado || 'Reservado';
      if (freshStatus === 'Confirmado') {
        return {
          kind: 'already' as const,
          action,
          nombre: reserva.cliente_nombre || '',
          fecha: reserva.fecha || '',
          hora: reserva.hora_inicio || '',
        };
      }

      const historyEntry = {
        action: 'Confirmado',
        by: 'Cliente (vía Email)',
        at: Timestamp.now(),
        previousStatus: freshStatus,
      };

      tx.update(reservaRef, {
        status: 'Confirmado',
        estado: 'Confirmado',
        statusHistory: (reserva.statusHistory || []).concat(historyEntry),
      });

      return {
        kind: 'success' as const,
        action,
        nombre: reserva.cliente_nombre || '',
        fecha: reserva.fecha || '',
        hora: reserva.hora_inicio || '',
      };
    });

    if (txOutcome.kind === 'error') {
      return NextResponse.json({ status: 'error', message: txOutcome.message }, { status: 400 });
    }

    if (txOutcome.kind === 'already') {
      return NextResponse.json({
        status: 'already',
        action: txOutcome.action,
        nombre: txOutcome.nombre,
        fecha: txOutcome.fecha,
        hora: txOutcome.hora,
      });
    }

    return NextResponse.json({
      status: 'success',
      action: txOutcome.action,
      nombre: txOutcome.nombre,
      fecha: txOutcome.fecha,
      hora: txOutcome.hora,
    });
  } catch (error) {
    console.error('[Cita Action POST] Error:', error);
    return NextResponse.json(
      { status: 'error', message: 'Error interno al procesar la solicitud.' },
      { status: 500 }
    );
  }
}
