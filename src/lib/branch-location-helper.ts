export interface ResolvedBranchLocation {
  id: string;
  name: string;
  address: string;
  mapsGoogle: string;
  formattedMarkdown: string;
  isAutomatedBranch: boolean;
}

/**
 * Resuelve la sucursal activa desde la colección `locales` de Firestore
 * evitando direcciones o IDs fijos cuando operan múltiples sucursales.
 */
export async function resolveActiveBranchLocation(
  db: FirebaseFirestore.Firestore,
  preferredLocalId?: string | null
): Promise<ResolvedBranchLocation> {
  try {
    let targetDoc: FirebaseFirestore.DocumentSnapshot | null = null;

    if (preferredLocalId) {
      const candidate = await db.collection('locales').doc(String(preferredLocalId)).get();
      if (candidate.exists) {
        targetDoc = candidate;
      }
    }

    if (!targetDoc) {
      const snap = await db.collection('locales').get();
      const activeDocs = snap.docs.filter((d) => d.data()?.active !== false);
      targetDoc = activeDocs[0] || snap.docs[0] || null;
    }

    if (targetDoc && targetDoc.exists) {
      const data = targetDoc.data() || {};
      const name = String(data.name || 'VATOS ALFA Barber Shop').trim();
      const address = String(data.address || 'Santiago de Querétaro, Qro.').trim();
      const mapsQuery = String(data.maps_query || `${name} ${address}`).trim();
      const mapsGoogle =
        data.maps_url ||
        `https://maps.google.com/?q=${encodeURIComponent(mapsQuery)}`;
      const isAutomatedBranch =
        data.modalidad_sucursal === 'sin_recepcionista' || data.tiene_recepcion === false;

      return {
        id: targetDoc.id,
        name,
        address,
        mapsGoogle,
        formattedMarkdown: `[${address} (${name})](${mapsGoogle})`,
        isAutomatedBranch,
      };
    }
  } catch (err) {
    console.warn('Error resolviendo ubicación de sucursal activa:', err);
  }

  const fallbackMaps =
    'https://maps.google.com/?q=VATOS+ALFA+Barber+Shop+Queretaro';
  return {
    id: preferredLocalId || 'default',
    name: 'VATOS ALFA Barber Shop',
    address: 'Querétaro, Qro.',
    mapsGoogle: fallbackMaps,
    formattedMarkdown: `[VATOS ALFA Barber Shop (Querétaro)](${fallbackMaps})`,
    isAutomatedBranch: false,
  };
}
