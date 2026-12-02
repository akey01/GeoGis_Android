import { ADICORA_DEFAULT_CORRECTION, type AdicoraCorrection, type Parcel, type TransformationResult } from '@/lib/store';
import { GeoEngine, GRS80, HAYFORD } from '@/lib/geo-engine';
import type {
  AclaratoriaCatastralData,
  AclaratoriaVertex,
  BalanceCabida,
  CardinalOrientation,
  DocumentaryOriginMethod,
  LinderoTramo,
  ToleranceLevel,
} from '@/types/aclaratoria';

export function round3(v: number): number {
  return Math.round(v * 1000) / 1000;
}

export function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

export function epsgForRegvenHuso(huso: number): string {
  switch (Number(huso)) {
    case 18:
      return 'EPSG:2201';
    case 19:
      return 'EPSG:2202';
    case 20:
      return 'EPSG:2203';
    case 21:
      return 'EPSG:2204';
    default:
      return 'EPSG:2202';
  }
}

export function formatDMS(degInput: number): string {
  const norm = ((degInput % 360) + 360) % 360;
  let d = Math.floor(norm);
  const minFloat = (norm - d) * 60;
  let m = Math.floor(minFloat);
  let s = Math.round((minFloat - m) * 60);
  if (s >= 60) {
    s -= 60;
    m += 1;
  }
  if (m >= 60) {
    m -= 60;
    d = (d + 1) % 360;
  }
  return `${String(d).padStart(2, '0')}°${String(m).padStart(2, '0')}'${String(s).padStart(2, '0')}"`;
}

export function formatBearingRumbo(dx: number, dy: number): string {
  const angleDeg = (Math.atan2(Math.abs(dx), Math.abs(dy)) * 180) / Math.PI;
  const ns = dy >= 0 ? 'N' : 'S';
  const ew = dx >= 0 ? 'E' : 'W';
  return `${ns} ${formatDMS(angleDeg)} ${ew}`;
}

/**
 * Calcula área con signo (Shoelace):
 * > 0 => sentido antihorario (CCW)
 * < 0 => sentido horario (CW)
 */
export function computeSignedShoelaceArea(vertices: AclaratoriaVertex[]): number {
  const n = vertices.length;
  if (n < 3) return 0;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const p1 = vertices[i];
    const p2 = vertices[(i + 1) % n];
    sum += p1.este * p2.norte - p2.este * p1.norte;
  }
  return sum / 2;
}

/**
 * Garantiza recorrido horario (CW) conservando el primer vértice como origen V01.
 */
export function ensureClockwise(vertices: AclaratoriaVertex[]): AclaratoriaVertex[] {
  if (vertices.length < 3) return vertices.map((v) => ({ ...v }));
  const signed = computeSignedShoelaceArea(vertices);
  if (signed <= 0) {
    return vertices.map((v) => ({ ...v }));
  }
  const [first, ...rest] = vertices;
  return [first, ...rest.reverse()].map((v) => ({ ...v }));
}

export function computeShoelaceAreaAndPerimeter(vertices: AclaratoriaVertex[]): {
  areaM2: number;
  areaHa: number;
  perimetroM: number;
} {
  const n = vertices.length;
  if (n < 2) {
    return { areaM2: 0, areaHa: 0, perimetroM: 0 };
  }
  let perimetroM = 0;
  for (let i = 0; i < n; i++) {
    const p1 = vertices[i];
    const p2 = vertices[(i + 1) % n];
    perimetroM += Math.hypot(p2.este - p1.este, p2.norte - p1.norte);
  }
  const areaM2 = n >= 3 ? Math.abs(computeSignedShoelaceArea(vertices)) : 0;
  return {
    areaM2: round2(areaM2),
    areaHa: areaM2 / 10000,
    perimetroM: round2(perimetroM),
  };
}

export function computeSegmentMetrics(
  a: AclaratoriaVertex,
  b: AclaratoriaVertex,
): {
  distanciaM: number;
  azimutDeg: number;
  azimutDMS: string;
  rumbo: string;
  orientacion: CardinalOrientation;
} {
  const dx = b.este - a.este;
  const dy = b.norte - a.norte;
  const distanciaM = round2(Math.hypot(dx, dy));
  const azRad = Math.atan2(dx, dy);
  const azimutDeg = ((azRad * 180) / Math.PI + 360) % 360;
  const azimutDMS = formatDMS(azimutDeg);
  const rumbo = formatBearingRumbo(dx, dy);

  // En recorrido horario (CW), la normal exterior apunta hacia (-dy, dx)
  const nx = -dy;
  const ny = dx;
  let orientacion: CardinalOrientation;
  if (Math.abs(ny) >= Math.abs(nx)) {
    orientacion = ny >= 0 ? 'NORTE' : 'SUR';
  } else {
    orientacion = nx >= 0 ? 'ESTE' : 'OESTE';
  }

  return { distanciaM, azimutDeg, azimutDMS, rumbo, orientacion };
}

function pointToSegmentDistance(
  px: number,
  py: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-12) return Math.hypot(px - x1, py - y1);
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / lenSq));
  const projX = x1 + t * dx;
  const projY = y1 + t * dy;
  return Math.hypot(px - projX, py - projY);
}

function extractRawRegvenRing(parcel: Parcel): AclaratoriaVertex[] {
  const pts: TransformationResult[] = Array.isArray(parcel.puntos) ? parcel.puntos : [];
  const out: AclaratoriaVertex[] = [];
  for (let i = 0; i < pts.length; i++) {
    const pt = pts[i];
    const r = pt?.result || {};
    const inp = pt?.input || {};
    const e = Number(r.esteREGVEN ?? r.este ?? r.x ?? inp.este ?? (inp as any).x);
    const n = Number(r.norteREGVEN ?? r.norte ?? r.y ?? inp.norte ?? (inp as any).y);
    if (!Number.isFinite(e) || !Number.isFinite(n) || (e === 0 && n === 0)) continue;
    out.push({
      id: String(pt.id || inp.id || `V${String(i + 1).padStart(2, '0')}`),
      este: round3(e),
      norte: round3(n),
    });
  }
  // Remover vértice repetido de cierre si coincide con el primero
  if (
    out.length > 3 &&
    Math.hypot(out[0].este - out[out.length - 1].este, out[0].norte - out[out.length - 1].norte) < 0.01
  ) {
    out.pop();
  }
  return out;
}

export function detectNeighborForSegment(
  a: AclaratoriaVertex,
  b: AclaratoriaVertex,
  otherParcels: Parcel[],
  thresholdMeters = 2.5,
): { label: string; detected: boolean } {
  const samples: Array<[number, number]> = [
    [a.este + (b.este - a.este) * 0.25, a.norte + (b.norte - a.norte) * 0.25],
    [a.este + (b.este - a.este) * 0.5, a.norte + (b.norte - a.norte) * 0.5],
    [a.este + (b.este - a.este) * 0.75, a.norte + (b.norte - a.norte) * 0.75],
  ];

  const matchedNames: string[] = [];

  for (const neighbor of otherParcels) {
    const ring = extractRawRegvenRing(neighbor);
    if (ring.length < 2) continue;
    let touchingCount = 0;
    for (const [sx, sy] of samples) {
      let minDist = Infinity;
      for (let i = 0; i < ring.length; i++) {
        const n1 = ring[i];
        const n2 = ring[(i + 1) % ring.length];
        const d = pointToSegmentDistance(sx, sy, n1.este, n1.norte, n2.este, n2.norte);
        if (d < minDist) minDist = d;
      }
      if (minDist <= thresholdMeters) touchingCount += 1;
    }
    if (touchingCount >= 2) {
      const ownerSuffix = neighbor.propietario ? ` (${neighbor.propietario})` : '';
      matchedNames.push(`Parcela ${neighbor.nombre || neighbor.id}${ownerSuffix}`);
    }
  }

  if (matchedNames.length > 0) {
    return { label: matchedNames.join(' / '), detected: true };
  }
  return { label: 'Colindante por definir / Terrenos municipales o terceros', detected: false };
}

export function computeLinderos(
  verticesRegven: AclaratoriaVertex[],
  otherParcels: Parcel[] = [],
  previousLinderos?: LinderoTramo[],
): LinderoTramo[] {
  const cw = ensureClockwise(verticesRegven);
  const n = cw.length;
  if (n < 2) return [];

  const tramos: LinderoTramo[] = [];
  for (let i = 0; i < n; i++) {
    const a = cw[i];
    const b = cw[(i + 1) % n];
    const metrics = computeSegmentMetrics(a, b);
    const prev = previousLinderos?.[i];
    const neighbor = detectNeighborForSegment(a, b, otherParcels);
    const colindante =
      prev && prev.colindante && prev.fromId === a.id && prev.toId === b.id
        ? prev.colindante
        : neighbor.label;

    tramos.push({
      index: i + 1,
      fromId: a.id,
      toId: b.id,
      label: `${a.id} → ${b.id}`,
      orientacion: metrics.orientacion,
      distanciaM: metrics.distanciaM,
      azimutDeg: round3(metrics.azimutDeg),
      azimutDMS: metrics.azimutDMS,
      rumbo: metrics.rumbo,
      colindante,
      autoDetectedColindante: neighbor.detected && colindante === neighbor.label,
    });
  }
  return tramos;
}

export function classifyTolerance(absPct: number): {
  tolerancia: ToleranceLevel;
  toleranciaLabel: string;
} {
  if (absPct <= 1) {
    return { tolerancia: 'normal', toleranciaLabel: 'Normal (≤ 1.00%)' };
  }
  if (absPct <= 5) {
    return { tolerancia: 'aceptable', toleranciaLabel: 'Aceptable (1.01% – 5.00%)' };
  }
  if (absPct <= 10) {
    return { tolerancia: 'nota', toleranciaLabel: 'Nota aclaratoria (5.01% – 10.00%)' };
  }
  return { tolerancia: 'critica', toleranciaLabel: 'Crítica (> 10.00%)' };
}

export function computeBalanceCabida(
  areaDocumentalM2: number,
  verticesRegven: AclaratoriaVertex[],
): BalanceCabida {
  const docM2 = Number.isFinite(areaDocumentalM2) && areaDocumentalM2 > 0 ? round2(areaDocumentalM2) : 0;
  const { areaM2: grafM2, areaHa: grafHa, perimetroM } = computeShoelaceAreaAndPerimeter(verticesRegven);
  const baseDoc = docM2 > 0 ? docM2 : grafM2;
  const diffM2 = round2(grafM2 - baseDoc);
  const diffPct = baseDoc > 0 ? round2((diffM2 / baseDoc) * 100) : 0;
  const { tolerancia, toleranciaLabel } = classifyTolerance(Math.abs(diffPct));

  return {
    areaDocumentalM2: baseDoc,
    areaDocumentalHa: baseDoc / 10000,
    areaGraficaM2: grafM2,
    areaGraficaHa: grafHa,
    perimetroM,
    diferenciaM2: diffM2,
    diferenciaPct: diffPct,
    tolerancia,
    toleranciaLabel,
  };
}

export function computeInverseRigida02(
  regvenVertices: AclaratoriaVertex[],
  adicoraCorrection: AdicoraCorrection = ADICORA_DEFAULT_CORRECTION,
): AclaratoriaVertex[] {
  const de = Number.isFinite(adicoraCorrection?.de) ? adicoraCorrection.de : GeoEngine.RIGIDA02_DELTA_ESTE;
  const dn = Number.isFinite(adicoraCorrection?.dn) ? adicoraCorrection.dn : GeoEngine.RIGIDA02_DELTA_NORTE;
  return regvenVertices.map((v) => ({
    id: v.id,
    este: round3(v.este - de),
    norte: round3(v.norte - dn),
  }));
}

export function computeInversePatven98(
  regvenVertices: AclaratoriaVertex[],
  huso: number,
): AclaratoriaVertex[] {
  return regvenVertices.map((v) => {
    const geoReg = GeoEngine.utmToGeo(v.este, v.norte, huso, false, GRS80);
    const cartReg = GeoEngine.geoToCart(geoReg.lat, geoReg.lng, 0, GRS80);
    const cartPsad = GeoEngine.badekas(cartReg.X, cartReg.Y, cartReg.Z, true);
    const geoPsad = GeoEngine.cartToGeo(cartPsad.X, cartPsad.Y, cartPsad.Z, HAYFORD);
    const utmPsad = GeoEngine.geoToUTM(geoPsad.lat, geoPsad.lng, huso, HAYFORD);
    return {
      id: v.id,
      este: round3(utmPsad.este),
      norte: round3(utmPsad.norte),
    };
  });
}

export function parseDocumentaryCoordsText(rawText: string): AclaratoriaVertex[] {
  const lines = rawText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const parsed: AclaratoriaVertex[] = [];
  for (const line of lines) {
    const parts = line
      .split(/[,\t;]+|\s+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (parts.length < 2) continue;

    let id = '';
    let c1 = NaN;
    let c2 = NaN;

    if (parts.length >= 3 && Number.isFinite(Number(parts[1])) && Number.isFinite(Number(parts[2]))) {
      id = parts[0];
      c1 = Number(parts[1]);
      c2 = Number(parts[2]);
    } else if (Number.isFinite(Number(parts[0])) && Number.isFinite(Number(parts[1]))) {
      id = `V${String(parsed.length + 1).padStart(2, '0')}`;
      c1 = Number(parts[0]);
      c2 = Number(parts[1]);
    } else {
      continue;
    }

    // Detectar si viene Norte primero y Este después (magnitudes Venezuela)
    let este = c1;
    let norte = c2;
    if (este > 1_000_000 && norte >= 150_000 && norte <= 850_000) {
      este = c2;
      norte = c1;
    }

    parsed.push({
      id: id || `V${String(parsed.length + 1).padStart(2, '0')}`,
      este: round3(este),
      norte: round3(norte),
    });
  }
  return parsed;
}

export function extractParcelAclaratoriaVertices(
  parcel: Parcel,
  defaultHuso: number,
  adicoraCorrection: AdicoraCorrection = ADICORA_DEFAULT_CORRECTION,
): {
  huso: number;
  verticesRegven: AclaratoriaVertex[];
  verticesOriginales: AclaratoriaVertex[];
  metodoOrigen: DocumentaryOriginMethod;
} {
  const pts: TransformationResult[] = Array.isArray(parcel.puntos) ? parcel.puntos : [];
  const detectedHuso = Number(pts[0]?.result?.huso ?? pts[0]?.input?.huso ?? defaultHuso) || 19;
  const huso = [18, 19, 20, 21].includes(detectedHuso) ? detectedHuso : 19;

  const rawRegven: AclaratoriaVertex[] = [];
  const rawInputsByIdx: Array<AclaratoriaVertex | null> = [];

  for (let i = 0; i < pts.length; i++) {
    const pt = pts[i];
    const r = pt?.result || {};
    const inp = pt?.input || {};
    const eReg = Number(r.esteREGVEN ?? r.este ?? r.x ?? inp.este ?? (inp as any).x);
    const nReg = Number(r.norteREGVEN ?? r.norte ?? r.y ?? inp.norte ?? (inp as any).y);
    if (!Number.isFinite(eReg) || !Number.isFinite(nReg) || (eReg === 0 && nReg === 0)) continue;

    const vid = String(pt.id || inp.id || `V${String(rawRegven.length + 1).padStart(2, '0')}`);
    rawRegven.push({ id: vid, este: round3(eReg), norte: round3(nReg) });

    const eIn = Number(r.estePSAD56_Real ?? r.estePSAD56 ?? inp.este ?? (inp as any).x);
    const nIn = Number(r.nortePSAD56_Real ?? r.nortePSAD56 ?? inp.norte ?? (inp as any).y);
    if (
      Number.isFinite(eIn) &&
      Number.isFinite(nIn) &&
      (Math.abs(eIn - eReg) > 0.5 || Math.abs(nIn - nReg) > 0.5)
    ) {
      rawInputsByIdx.push({ id: vid, este: round3(eIn), norte: round3(nIn) });
    } else {
      rawInputsByIdx.push(null);
    }
  }

  // Remover cierre duplicado
  if (
    rawRegven.length > 3 &&
    Math.hypot(
      rawRegven[0].este - rawRegven[rawRegven.length - 1].este,
      rawRegven[0].norte - rawRegven[rawRegven.length - 1].norte,
    ) < 0.01
  ) {
    rawRegven.pop();
    rawInputsByIdx.pop();
  }

  // Aplicar sentido horario consistente en ambas tablas (por ID de vértice)
  const signed = computeSignedShoelaceArea(rawRegven);
  const verticesRegven = ensureClockwise(rawRegven);
  const reorderIdx =
    signed > 0 && rawRegven.length >= 3
      ? [0, ...Array.from({ length: rawRegven.length - 1 }, (_, k) => rawRegven.length - 1 - k)]
      : rawRegven.map((_, idx) => idx);

  const hasSavedDocumentary = reorderIdx.length > 0 && reorderIdx.every((idx) => rawInputsByIdx[idx] !== null);
  if (hasSavedDocumentary) {
    return {
      huso,
      verticesRegven,
      verticesOriginales: reorderIdx.map((idx) => ({ ...rawInputsByIdx[idx]! })),
      metodoOrigen: 'documental',
    };
  }

  const effectiveAdicora: AdicoraCorrection = parcel.adicoraCorrection
    ? {
        de: parcel.adicoraCorrection.de,
        dn: parcel.adicoraCorrection.dn,
        cotaGeoidal: parcel.adicoraCorrection.cotaGeoidal ?? ADICORA_DEFAULT_CORRECTION.cotaGeoidal,
      }
    : adicoraCorrection;

  if (parcel.method === 'rigida02') {
    return {
      huso,
      verticesRegven,
      verticesOriginales: computeInverseRigida02(verticesRegven, effectiveAdicora),
      metodoOrigen: 'rigida02_inversa',
    };
  }

  return {
    huso,
    verticesRegven,
    verticesOriginales: computeInversePatven98(verticesRegven, huso),
    metodoOrigen: 'patven98_inversa',
  };
}

const MONTHS_ES = [
  'enero',
  'febrero',
  'marzo',
  'abril',
  'mayo',
  'junio',
  'julio',
  'agosto',
  'septiembre',
  'octubre',
  'noviembre',
  'diciembre',
];

export function formatFormalDateVE(isoDate: string): string {
  const m = String(isoDate || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return isoDate || '';
  const year = m[1];
  const monthIdx = Number(m[2]) - 1;
  const day = Number(m[3]);
  const monthName = MONTHS_ES[monthIdx] || m[2];
  return `${String(day).padStart(2, '0')} de ${monthName} de ${year}`;
}

export const DEFAULT_CLAUSULA_SUBSANACION =
  'FUNDAMENTO LEGAL Y CLÁUSULA DE SUBSANACIÓN TÉCNICA: El presente Informe Técnico Municipal de Aclaratoria de Linderos, Medidas y Coordenadas se emite de conformidad con lo establecido en los artículos 1, 2, 4, 29, 30 y 46 de la Ley de Geografía, Cartografía y Catastro Nacional (G.O. N° 37.002), la Ley Orgánica del Poder Público Municipal y las Normas Técnicas del Instituto Geográfico de Venezuela Simón Bolívar (IGVSB) para la vinculación geodésica oficial al Sistema de Referencia Geocéntrico para las Américas (SIRGAS-REGVEN / Elipsoide GRS80). Las presentes rectificaciones geodésicas subsanan exclusivamente errores materiales de transcripción cartográfica y transformación de datum histórico (PSAD56 / La Canoa a SIRGAS-REGVEN), sin que ello implique alteración física de los linderos reales, variación de la posesión legítima ni menoscabo o perjuicio a derechos de terceros colindantes. Se expide el presente documento a los fines de su protocolización y consecuente asiento de Nota Marginal ante el Servicio Autónomo de Registros y Notarías (SAREN).';

export function buildInitialAclaratoriaData(
  parcel: Parcel,
  allParcels: Parcel[],
  context: {
    huso: number;
    adicoraCorrection?: AdicoraCorrection;
    projectName?: string;
    reviewerName?: string;
  },
): AclaratoriaCatastralData {
  const { huso, verticesRegven, verticesOriginales, metodoOrigen } = extractParcelAclaratoriaVertices(
    parcel,
    context.huso,
    context.adicoraCorrection,
  );
  const otherParcels = allParcels.filter((p) => p.id !== parcel.id);
  const linderos = computeLinderos(verticesRegven, otherParcels);
  const { areaM2: grafM2 } = computeShoelaceAreaAndPerimeter(verticesRegven);
  const docArea = Number(parcel.area) > 0 ? round2(Number(parcel.area)) : grafM2;
  const balance = computeBalanceCabida(docArea, verticesRegven);
  const todayIso = new Date().toISOString().slice(0, 10);

  return {
    parcelId: parcel.id,
    encabezado: {
      alcaldia: 'ALCALDÍA DEL MUNICIPIO FALCÓN',
      direccion: 'DIRECCIÓN DE CATASTRO MUNICIPAL',
      sede: 'Pueblo Nuevo, Municipio Falcón, Estado Falcón',
      numeroOficio: `DC-001-${todayIso.slice(0, 4)}`,
      fecha: todayIso,
      directorNombre: '',
      directorCargo: 'Director(a) de Catastro Municipal',
      revisorNombre: parcel.profesional || context.reviewerName || '',
      revisorCargo: 'Revisor Técnico Catastral',
      revisorCiv: parcel.civ || '',
    },
    inmueble: {
      denominacion: parcel.nombre || 'PARCELA',
      codigoCatastral: parcel.cedulaCat || '',
      propietario: parcel.propietario || '',
      cedulaRif: parcel.rif || '',
      sector: parcel.ubicacionSector || context.projectName || '',
      parroquia: parcel.parroquia || '',
      municipio: parcel.municipio || 'Falcón',
      estado: parcel.estado || 'Falcón',
      oficinaRegistro: 'Oficina de Registro Público del Municipio Falcón, Estado Falcón',
      fechaRegistro: '',
      numeroRegistro: '',
      folio: '',
      protocolo: '',
      tomo: '',
      matricula: '',
      cabidaDocumentalM2: docArea,
    },
    geodesia: {
      huso,
      epsgRegven: epsgForRegvenHuso(huso),
      metodoOrigen,
      verticesOriginales,
      verticesRegven,
      linderos,
      balance,
    },
    observacionesTecnicas:
      parcel.observaciones ||
      `Levantamiento geodésico verificado en proyección UTM Huso ${huso}N bajo marco oficial SIRGAS-REGVEN (${epsgForRegvenHuso(huso)}).`,
    clausulaSubsanacion: DEFAULT_CLAUSULA_SUBSANACION,
  };
}
