import { getDb } from '@/lib/firebase-server';
import { ai } from '@/ai/genkit';
import { z } from 'zod';
import { chatContextStorage } from './agent-context';
import { cleanSearchStr } from './agent-utils';
import { isClientWithApp } from '@/lib/client-app-helper';
import {
  buildDefaultCoinsDescripcion,
  buildDefaultCumpleanosDescripcion,
  buildDefaultCumpleanosTerminos,
  buildDefaultDecimaDescripcion,
  buildDefaultDecimaTerminos,
  buildDefaultJuntosDescripcion,
  buildDefaultJuntosTerminos,
  buildDefaultReferralDescripcion,
  buildDefaultReferralTerminos,
  DEFAULT_COINS_CONFIG,
  DEFAULT_CUMPLEANOS_CONFIG,
  DEFAULT_DECIMA_CONFIG,
  DEFAULT_JUNTOS_CONFIG,
  DEFAULT_REFERRAL_CONFIG,
  evaluateActiveCoinsMultiplier,
  evaluateClientAlfaTier,
} from '@/lib/benefit-security';
import {
  DEFAULT_SALDO_PASE_ALFA_CONFIG,
  getClientWalletBalance,
  normalizeSaldoPaseAlfaConfig,
} from '@/lib/wallet-config';

export interface ClientLoyaltySummary {
  tierId: 'member' | 'gold' | 'vip' | 'none';
  tierName: string;
  cashbackPct: number;
  coinUnitValueMxn: number;
  alfaCoinsBalance: number;
  alfaCoinsCashEquivalentMxn: number;
  saldoPaseAlfaMxn: number;
  stampsAccumulated: number;
  stampsRequired: number;
  stampsRemainingForFreeCut: number;
  freeCutReady: boolean;
  rewardName: string;
  hasAppLinked: boolean;
  resumenTexto: string;
}

const DEFAULT_TIERS = {
  member: { nombre: 'Alfa Member', cashbackPct: 3, visitasMin: 0, gastoMin: 0 },
  gold: { nombre: 'Alfa Gold', cashbackPct: 5, visitasMin: 12, gastoMin: 2400 },
  vip: { nombre: 'Alfa Black VIP', cashbackPct: 7, visitasMin: 24, gastoMin: 4800 },
};

/**
 * Calcula el resumen exacto del Pase Alfa Club, nivel, sellos, Saldo Pase Alfa y equivalencia en pesos de ALFA COINS
 * para un cliente específico, usando el mismo motor oficial `evaluateClientAlfaTier` de Caja, Estación y Kiosco.
 */
export function computeClientLoyaltySummary(
  clientData: Record<string, any> | null | undefined,
  paseAlfaCfg?: Record<string, any> | null,
  appMovilCfg?: Record<string, any> | null
): ClientLoyaltySummary {
  const rawPase = paseAlfaCfg || appMovilCfg?.pase_alfa || appMovilCfg || {};
  const nivelesCfg =
    rawPase?.niveles_config ||
    paseAlfaCfg?.niveles_config ||
    appMovilCfg?.niveles_config || {
      activo: true,
      criterio: 'ambos_opcional',
      ...DEFAULT_TIERS,
    };

  const rawSellosReq = Number(rawPase?.sellosRequeridos || 10);
  const stampsRequired = rawSellosReq === 10 ? 9 : Math.max(1, rawSellosReq);
  const rewardName = rawPase?.recompensa || '10.° Corte de Cabello Gratis';

  const hasAppLinked = isClientWithApp(clientData as any);
  const walletBalance = clientData ? getClientWalletBalance(clientData) : 0;

  if (!clientData || !hasAppLinked) {
    return {
      tierId: 'none',
      tierName: 'Sin Nivel',
      cashbackPct: 0,
      coinUnitValueMxn: 0,
      alfaCoinsBalance: 0,
      alfaCoinsCashEquivalentMxn: 0,
      saldoPaseAlfaMxn: walletBalance,
      stampsAccumulated: 0,
      stampsRequired,
      stampsRemainingForFreeCut: stampsRequired,
      freeCutReady: false,
      rewardName,
      hasAppLinked: false,
      resumenTexto:
        'El cliente aún no tiene cuenta activa vinculada en la App Móvil VATOS ALFA (Sin Nivel). Invítalo a descargar la App Oficial para activar gratis su Pase Alfa, acumular sellos para su 10.° corte gratis, ganar ALFA COINS en cada compra y usar su Saldo Pase Alfa.',
    };
  }

  const evaluated = evaluateClientAlfaTier(clientData, nivelesCfg, {
    forceEvaluateWhenPaused: true,
  });

  const tierId = (evaluated.tierId === 'none' ? 'member' : evaluated.tierId) as 'member' | 'gold' | 'vip';
  const tierName = evaluated.tierName || 'Alfa Member';
  const cashbackPct = Number(evaluated.cashbackPct ?? 3);
  const coinUnitValueMxn = cashbackPct / 100;

  const rawCoins = Number(
    clientData.alfaCoins ?? clientData.alfa_coins ?? clientData.puntosLealtad ?? clientData.puntos_lealtad ?? clientData.puntos ?? 0
  );
  const alfaCoinsBalance = Math.max(0, rawCoins);
  const alfaCoinsCashEquivalentMxn = Math.round(alfaCoinsBalance * coinUnitValueMxn * 100) / 100;

  const rawStamps = Math.max(0, Number(clientData.cortes_acumulados ?? clientData.cortesAcumulados ?? 0));
  const freeCutReady = Boolean(
    clientData.corte_gratis_disponible || clientData.corteGratisDisponible || rawStamps >= stampsRequired
  );
  const stampsAccumulated = Math.min(stampsRequired, rawStamps);
  const stampsRemainingForFreeCut = freeCutReady ? 0 : Math.max(0, stampsRequired - stampsAccumulated);

  const resumenTexto =
    `Nivel ${tierName} (${cashbackPct}% cashback, 1 ALFA COIN = $${coinUnitValueMxn.toFixed(2)} MXN) | ` +
    `Sellos Pase Alfa: ${stampsAccumulated}/${stampsRequired} (${freeCutReady ? `¡${rewardName} LISTO para canjear Lun-Vie con cita previa!` : `faltan ${stampsRemainingForFreeCut} para ${rewardName}`}) | ` +
    `ALFA COINS: ${alfaCoinsBalance.toLocaleString('es-MX')} monedas (=$${alfaCoinsCashEquivalentMxn.toFixed(2)} MXN) | ` +
    `Saldo Pase Alfa (Monedero Prepago): $${walletBalance.toFixed(2)} MXN`;

  return {
    tierId,
    tierName,
    cashbackPct,
    coinUnitValueMxn,
    alfaCoinsBalance,
    alfaCoinsCashEquivalentMxn,
    saldoPaseAlfaMxn: walletBalance,
    stampsAccumulated,
    stampsRequired,
    stampsRemainingForFreeCut,
    freeCutReady,
    rewardName,
    hasAppLinked,
    resumenTexto,
  };
}

/**
 * Herramienta oficial para que Janeth consulte en vivo todo sobre el Pase Alfa Club, ALFA COINS,
 * Saldo Pase Alfa, niveles de lealtad, sellos, cumpleaños, referidos, Juntos es Mejor y promociones vigentes.
 */
export const consultarPaseAlfaYPromocionesTool = ai.defineTool(
  {
    name: 'consultar_pase_alfa_y_promociones',
    description:
      'Consulta toda la información oficial y en tiempo real sobre el programa de lealtad Pase Alfa Club, ALFA COINS (100% activos), Saldo Pase Alfa (monedero prepago sin vencimiento), niveles (Alfa Member, Alfa Gold, Alfa Black VIP), sellos para el 10.° corte gratis (Lunes a Viernes con cita previa), Regalo de Cumpleaños (mínimo 5 visitas elegibles), Invita a un Amigo, Juntos es Mejor, promociones vigentes y el saldo/progreso actual del cliente.',
    inputSchema: z.object({
      consultaEspecifica: z
        .string()
        .optional()
        .describe('Término opcional si el cliente pregunta por una promoción específica, código, cumpleaños, saldo, sellos o AlfaCoins.'),
      telefonoCliente: z
        .string()
        .optional()
        .describe('Teléfono opcional del cliente para consultar sus sellos, nivel, Saldo Pase Alfa y ALFA COINS.'),
    }),
    outputSchema: z.object({
      paseAlfaClub: z.object({
        titulo: z.string(),
        descripcion: z.string(),
        sellosRequeridos: z.number(),
        recompensaSellos: z.string(),
        terminosSellos: z.string(),
      }),
      alfaCoinsExplicacion: z.object({
        comoSeGanan: z.string(),
        cuantoValeUnAlfaCoin: z.string(),
        nivelesClub: z.array(
          z.object({
            nivel: z.string(),
            requisito: z.string(),
            cashbackPorcentaje: z.number(),
            valorPorCadaAlfaCoinMxn: z.number(),
            ejemplo100CoinsMxn: z.number(),
            ejemplo1000CoinsMxn: z.number(),
          })
        ),
        comoSeCanjean: z.string(),
        terminosAlfaCoins: z.string(),
      }),
      beneficioCumpleanos: z.object({
        titulo: z.string(),
        descripcion: z.string(),
        recompensa: z.string(),
        terminos: z.string(),
      }),
      promocionesYPrivilegiosActivos: z.array(
        z.object({
          titulo: z.string(),
          tipo: z.string(),
          descuentoORecompensa: z.string(),
          descripcion: z.string(),
          vigencia: z.string(),
          codigo: z.string().optional(),
          terminosYCondiciones: z.string(),
        })
      ),
      estadoClienteActual: z
        .object({
          identificado: z.boolean(),
          nombre: z.string().optional(),
          nivelActual: z.string().optional(),
          valorDeSuAlfaCoinMxn: z.number().optional(),
          saldoAlfaCoins: z.number().optional(),
          equivalenteEnPesosMxn: z.number().optional(),
          saldoPaseAlfaMxn: z.number().optional(),
          sellosAcumulados: z.number().optional(),
          sellosParaCorteGratis: z.number().optional(),
          corteGratisListo: z.boolean().optional(),
          appVinculada: z.boolean().optional(),
        })
        .optional(),
      resumenParaResponder: z.string(),
    }),
  },
  async ({ telefonoCliente }) => {
    const db = getDb();
    const ctx = chatContextStorage.getStore();

    const [paseSnap, appMovilSnap, promosSnap] = await Promise.all([
      db.collection('configuracion').doc('pase_alfa').get().catch(() => null),
      db.collection('configuracion').doc('app_movil').get().catch(() => null),
      db.collection('promociones').get().catch(() => null),
    ]);

    const paseData = paseSnap?.exists ? paseSnap.data() : null;
    const appData = appMovilSnap?.exists ? appMovilSnap.data() : null;
    const rawPase = paseData || appData?.pase_alfa || appData || {};

    const nivelesCfg =
      rawPase?.niveles_config ||
      paseData?.niveles_config ||
      appData?.niveles_config || {
        activo: true,
        criterio: 'ambos_opcional',
        ...DEFAULT_TIERS,
      };

    const memberCfg = { ...DEFAULT_TIERS.member, ...(nivelesCfg.member || {}) };
    const goldCfg = { ...DEFAULT_TIERS.gold, ...(nivelesCfg.gold || {}) };
    const vipCfg = { ...DEFAULT_TIERS.vip, ...(nivelesCfg.vip || {}) };

    const decimaCfg = { ...DEFAULT_DECIMA_CONFIG, ...(rawPase?.decima_config || {}) };
    const coinsCfg = { ...DEFAULT_COINS_CONFIG, ...(rawPase?.coins_config || rawPase?.alfa_coins_config || {}) };
    const cumpleCfg = { ...DEFAULT_CUMPLEANOS_CONFIG, ...(rawPase?.cumpleanos_config || {}) };
    const referralCfg = { ...DEFAULT_REFERRAL_CONFIG, ...(rawPase?.referral_config || {}) };
    const juntosCfg = { ...DEFAULT_JUNTOS_CONFIG, ...(rawPase?.juntos_config || {}) };
    const saldoCfg = normalizeSaldoPaseAlfaConfig(rawPase?.saldo_pase_alfa_config || DEFAULT_SALDO_PASE_ALFA_CONFIG);
    const multEval = evaluateActiveCoinsMultiplier(rawPase?.multiplicador_coins_config || null);

    const rawSellosReq = Number(rawPase?.sellosRequeridos || 10);
    const sellosPagadosReq = rawSellosReq === 10 ? 9 : Math.max(1, rawSellosReq);
    const numeroVisitaGratis = sellosPagadosReq + 1;
    const recompensaSellos = rawPase?.recompensa || `${numeroVisitaGratis}.° Corte de Cabello Gratis`;
    const tituloPase = rawPase?.titulo || 'La Décima va por la Casa';
    const descPase = buildDefaultDecimaDescripcion(decimaCfg, numeroVisitaGratis);
    const terminosSellos = rawPase?.terminos || buildDefaultDecimaTerminos(decimaCfg, numeroVisitaGratis);

    const nivelesClub = [
      {
        nivel: memberCfg.nombre || 'Alfa Member',
        requisito: 'Nivel inicial automático al registrarte e iniciar sesión en la App Móvil VATOS ALFA.',
        cashbackPorcentaje: Number(memberCfg.cashbackPct ?? 3),
        valorPorCadaAlfaCoinMxn: Number(memberCfg.cashbackPct ?? 3) / 100,
        ejemplo100CoinsMxn: Number(memberCfg.cashbackPct ?? 3),
        ejemplo1000CoinsMxn: Number(memberCfg.cashbackPct ?? 3) * 10,
      },
      {
        nivel: goldCfg.nombre || 'Alfa Gold',
        requisito: `A partir de ${goldCfg.visitasMin ?? 12} visitas elegibles Pase Alfa o $${Number(goldCfg.gastoMin ?? 2400).toFixed(2)} MXN en consumo acumulado desde tu registro en la App.`,
        cashbackPorcentaje: Number(goldCfg.cashbackPct ?? 5),
        valorPorCadaAlfaCoinMxn: Number(goldCfg.cashbackPct ?? 5) / 100,
        ejemplo100CoinsMxn: Number(goldCfg.cashbackPct ?? 5),
        ejemplo1000CoinsMxn: Number(goldCfg.cashbackPct ?? 5) * 10,
      },
      {
        nivel: vipCfg.nombre || 'Alfa Black VIP',
        requisito: `A partir de ${vipCfg.visitasMin ?? 24} visitas elegibles Pase Alfa o $${Number(vipCfg.gastoMin ?? 4800).toFixed(2)} MXN en consumo acumulado desde tu registro en la App.`,
        cashbackPorcentaje: Number(vipCfg.cashbackPct ?? 7),
        valorPorCadaAlfaCoinMxn: Number(vipCfg.cashbackPct ?? 7) / 100,
        ejemplo100CoinsMxn: Number(vipCfg.cashbackPct ?? 7),
        ejemplo1000CoinsMxn: Number(vipCfg.cashbackPct ?? 7) * 10,
      },
    ];

    const cumpleDescripcion = buildDefaultCumpleanosDescripcion(cumpleCfg, nivelesCfg);
    const cumpleTerminos = buildDefaultCumpleanosTerminos(cumpleCfg, nivelesCfg);

    const promocionesYPrivilegiosActivos: Array<{
      titulo: string;
      tipo: string;
      descuentoORecompensa: string;
      descripcion: string;
      vigencia: string;
      codigo?: string;
      terminosYCondiciones: string;
    }> = [];

    if (saldoCfg.activo !== false) {
      const tiersSummary = (saldoCfg.paquetes || [])
        .filter((t) => t.activo !== false)
        .map((t) => `$${t.monto} MXN (+${t.bono_alfa_coins} Alfa Coins gratis)`)
        .join(', ');
      promocionesYPrivilegiosActivos.push({
        titulo: 'Saldo Pase Alfa (Monedero Prepago)',
        tipo: 'Beneficio Permanente • Monedero Prepago',
        descuentoORecompensa: 'Bono instantáneo de Alfa Coins al recargar + Sin fecha de vencimiento',
        descripcion: `Recarga saldo prepago desde la App con Mercado Pago o en sucursal (efectivo/tarjeta/transferencia) para pagar citas, anticipos, servicios y productos. Paquetes: ${tiersSummary || 'Recargas desde $100 MXN'}. Si cancelas una cita con anticipo con al menos 2 horas de margen, el 100% regresa íntegro a tu Saldo Pase Alfa.`,
        vigencia: 'Permanente • El saldo nunca caduca',
        terminosYCondiciones:
          'Los sellos y Alfa Coins por visita se acreditan al consumir los servicios en sucursal. No reembolsable en efectivo.',
      });
    }

    if (referralCfg.activo !== false) {
      promocionesYPrivilegiosActivos.push({
        titulo: 'Invita a un Amigo',
        tipo: 'Beneficio Permanente • Pase Alfa',
        descuentoORecompensa: `-${referralCfg.descuento_amigo_pct}% para tu amigo nuevo y +${referralCfg.recompensa_anfitrion_coins} Alfa Coins para ti`,
        descripcion: buildDefaultReferralDescripcion(referralCfg),
        vigencia: 'Permanente • Exclusivo Clientes Nuevos',
        terminosYCondiciones: buildDefaultReferralTerminos(referralCfg),
      });
    }

    if (juntosCfg.activo !== false) {
      promocionesYPrivilegiosActivos.push({
        titulo: 'Juntos es Mejor',
        tipo: 'Dinámica Grupal / Familiar • Pase Alfa',
        descuentoORecompensa: `+${juntosCfg.coins_por_persona} Alfa Coins extra por participante`,
        descripcion: buildDefaultJuntosDescripcion(juntosCfg),
        vigencia: 'Permanente en días y horarios participantes',
        terminosYCondiciones: buildDefaultJuntosTerminos(juntosCfg),
      });
    }

    const rawPrivilegios = Array.isArray(rawPase?.beneficios_detallados)
      ? rawPase.beneficios_detallados
      : Array.isArray(rawPase?.privilegios)
        ? rawPase.privilegios
        : [];

    rawPrivilegios
      .filter((p: any) => p && p.activo !== false)
      .forEach((p: any) => {
        const title = p.titulo || 'Privilegio Pase Alfa';
        if (promocionesYPrivilegiosActivos.some((x) => cleanSearchStr(x.titulo) === cleanSearchStr(title))) return;
        promocionesYPrivilegiosActivos.push({
          titulo: title,
          tipo: 'Beneficio Pase Alfa Club',
          descuentoORecompensa: p.recompensa || (p.discount ? `${p.discount}% OFF` : 'Beneficio Exclusivo Club Alfa'),
          descripcion: p.descripcion || 'Privilegio exclusivo para miembros del Club Pase Alfa.',
          vigencia: p.fechaLimite ? `Válido hasta el ${p.fechaLimite}` : 'Vigencia Permanente • Pase Alfa Club',
          terminosYCondiciones:
            p.terminos || 'Exclusivo para clientes registrados en la App Móvil de VATOS ALFA presentando su código QR oficial.',
        });
      });

    if (promosSnap && !promosSnap.empty) {
      promosSnap.docs.forEach((docSnap) => {
        const p = docSnap.data();
        if (p.active === false || p.activo === false || p.activa === false) return;
        const title = p.name || p.titulo || 'Promoción VATOS ALFA';
        if (promocionesYPrivilegiosActivos.some((x) => cleanSearchStr(x.titulo) === cleanSearchStr(title))) return;
        promocionesYPrivilegiosActivos.push({
          titulo: title,
          tipo: 'Promoción Vigente',
          descuentoORecompensa:
            p.discount || p.descuento ? `-${p.discount || p.descuento}% OFF` : p.recompensa || 'Beneficio Especial',
          descripcion: p.description || p.descripcion || '',
          vigencia: p.endDate || p.fechaFin ? `Válido hasta el ${p.endDate || p.fechaFin}` : 'Vigencia activa',
          codigo: p.code || p.codigo || undefined,
          terminosYCondiciones:
            p.termsAndConditions || p.terminos || 'Válido en sucursales oficiales de VATOS ALFA. No acumulable con otras promociones.',
        });
      });
    }

    let clientDocData: any = null;
    const targetPhone = (telefonoCliente || ctx?.clientPhone || '').replace(/\D/g, '').slice(-10);
    if (ctx?.clientId) {
      const cSnap = await db.collection('clientes').doc(ctx.clientId).get().catch(() => null);
      if (cSnap?.exists) clientDocData = { id: cSnap.id, ...cSnap.data() };
    }
    if (!clientDocData && targetPhone.length === 10) {
      for (const variant of [targetPhone, `52${targetPhone}`, `521${targetPhone}`]) {
        const q = await db.collection('clientes').where('telefono', '==', variant).limit(1).get().catch(() => null);
        if (q && !q.empty) {
          clientDocData = { id: q.docs[0].id, ...q.docs[0].data() };
          break;
        }
      }
    }

    const clientLoyalty = computeClientLoyaltySummary(clientDocData, paseData, appData);

    const estadoClienteActual = clientDocData
      ? {
          identificado: true,
          nombre: `${clientDocData.nombre || ''} ${clientDocData.apellido || ''}`.trim() || 'Cliente',
          nivelActual: clientLoyalty.tierName,
          valorDeSuAlfaCoinMxn: clientLoyalty.coinUnitValueMxn,
          saldoAlfaCoins: clientLoyalty.alfaCoinsBalance,
          equivalenteEnPesosMxn: clientLoyalty.alfaCoinsCashEquivalentMxn,
          saldoPaseAlfaMxn: clientLoyalty.saldoPaseAlfaMxn,
          sellosAcumulados: clientLoyalty.stampsAccumulated,
          sellosParaCorteGratis: clientLoyalty.stampsRemainingForFreeCut,
          corteGratisListo: clientLoyalty.freeCutReady,
          appVinculada: clientLoyalty.hasAppLinked,
        }
      : {
          identificado: false,
        };

    const multNotice = multEval.isActive
      ? ` ¡PROMOCIÓN ACTIVA HOY!: Hoy están activos los ${multEval.shortBadge} (${multEval.multiplier}x monedas por cada peso pagado).`
      : '';

    const resumenParaResponder =
      `GUÍA OFICIAL EN VIVO DEL PASE ALFA CLUB (100% ACTIVO EN TODAS LAS SUCURSALES DE VATOS ALFA BARBER SHOP):\n` +
      `1. ALFA COINS (Activos): Ganas ${coinsCfg.coins_por_peso} ALFA COIN por cada $1.00 MXN pagado en dinero real (efectivo, tarjeta o Saldo Pase Alfa) en servicios o productos.${multNotice}\n` +
      `2. Niveles y Valor de 1 ALFA COIN (solo cuentan visitas/consumo a partir del registro en la App):\n` +
      `   - ${nivelesClub[0].nivel}: ${nivelesClub[0].cashbackPorcentaje}% cashback -> 1 ALFA COIN = $${nivelesClub[0].valorPorCadaAlfaCoinMxn.toFixed(2)} MXN.\n` +
      `   - ${nivelesClub[1].nivel} (${nivelesClub[1].requisito}): ${nivelesClub[1].cashbackPorcentaje}% cashback -> 1 ALFA COIN = $${nivelesClub[1].valorPorCadaAlfaCoinMxn.toFixed(2)} MXN + 10% desc. en productos.\n` +
      `   - ${nivelesClub[2].nivel} (${nivelesClub[2].requisito}): ${nivelesClub[2].cashbackPorcentaje}% cashback -> 1 ALFA COIN = $${nivelesClub[2].valorPorCadaAlfaCoinMxn.toFixed(2)} MXN + 15% desc. en productos + 1 Barba Express gratis al mes.\n` +
      `3. Saldo Pase Alfa (Monedero Prepago): Puedes abonar saldo desde la App (Mercado Pago) o en sucursal y ganar Alfa Coins de bono inmediato. El saldo NO tiene vencimiento y sirve para pagar anticipos, citas, Kiosco, Estación y productos.\n` +
      `4. La Décima va por la Casa (${tituloPase}): Acumula ${sellosPagadosReq} visitas elegibles pagadas y tu ${numeroVisitaGratis}.° corte es gratis. El canje aplica Lunes a Viernes con cita previa agendada y exclusivamente en el servicio individual "Corte de cabello" (no paquetes), mostrando tu QR oficial de la App.\n` +
      `5. Regalo de Cumpleaños: Válido durante todo tu mes de cumpleaños (1 vez al año, mostrando QR de la App e identificación oficial), con requisito mínimo de ${cumpleCfg.visitas_minimas} visitas elegibles pagadas desde tu registro en la App.\n` +
      (estadoClienteActual.identificado
        ? estadoClienteActual.appVinculada
          ? `6. Estado actual de ${estadoClienteActual.nombre}: Nivel ${estadoClienteActual.nivelActual}, ${estadoClienteActual.saldoAlfaCoins} ALFA COINS (=$${estadoClienteActual.equivalenteEnPesosMxn?.toFixed(2)} MXN), Saldo Pase Alfa: $${estadoClienteActual.saldoPaseAlfaMxn?.toFixed(2)} MXN, y ${estadoClienteActual.sellosAcumulados}/${sellosPagadosReq} sellos (${estadoClienteActual.corteGratisListo ? '¡10.° Corte Gratis LISTO!' : `faltan ${estadoClienteActual.sellosParaCorteGratis}`}).`
          : `6. Estado actual de ${estadoClienteActual.nombre}: Aún no tiene activa la App Móvil VATOS ALFA (Sin Nivel). Invítalo a descargarla gratis.`
        : '');

    return {
      paseAlfaClub: {
        titulo: tituloPase,
        descripcion: descPase,
        sellosRequeridos: sellosPagadosReq,
        recompensaSellos,
        terminosSellos,
      },
      alfaCoinsExplicacion: {
        comoSeGanan: buildDefaultCoinsDescripcion(coinsCfg, rawPase?.multiplicador_coins_config),
        cuantoValeUnAlfaCoin: `En ${nivelesClub[0].nivel} vale $${nivelesClub[0].valorPorCadaAlfaCoinMxn.toFixed(2)} MXN (${nivelesClub[0].cashbackPorcentaje}%), en ${nivelesClub[1].nivel} vale $${nivelesClub[1].valorPorCadaAlfaCoinMxn.toFixed(2)} MXN (${nivelesClub[1].cashbackPorcentaje}%), y en ${nivelesClub[2].nivel} vale $${nivelesClub[2].valorPorCadaAlfaCoinMxn.toFixed(2)} MXN (${nivelesClub[2].cashbackPorcentaje}%).`,
        nivelesClub,
        comoSeCanjean:
          'Se canjean directamente en Caja o Estación de Barbero en cualquier sucursal de VATOS ALFA Barber Shop (presentando el QR de la App) para descontar servicios y productos.',
        terminosAlfaCoins:
          '100% activos en la App Oficial de VATOS ALFA Barber Shop y válidos en todas nuestras sucursales.',
      },
      beneficioCumpleanos: {
        titulo: 'Regalo de Cumpleaños Pase Alfa',
        descripcion: cumpleDescripcion,
        recompensa: 'Regalo exclusivo según tu nivel activo (Alfa Member, Alfa Gold o Alfa Black VIP)',
        terminos: cumpleTerminos,
      },
      promocionesYPrivilegiosActivos,
      estadoClienteActual,
      resumenParaResponder,
    };
  }
);
