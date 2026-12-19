import Drawing from 'dxf-writer';
import JSZip from 'jszip';
import toast from 'react-hot-toast';
import { Parcel, useAppStore } from './store';
import { DXF_SCALE_FACTOR, DXF_OFFSET_X, DXF_OFFSET_Y } from '@/lib/servicesConfig';
import { unifyParcelsToSingleParcel } from './polygon-union';
import type { ParcelContourData } from '@/src/components/map/contours/contourEngine';
import { exportParcelContoursDXF } from '@/src/components/map/contours/contourEngine';

type Point2D = {
  x: number;
  y: number;
  id: string;
};

function cleanText(value: unknown, fallback = '') {
  return String(value ?? fallback)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\x20-\x7E]/g, '')
    .replace(/[^a-zA-Z0-9.,:/()#°'" -]/g, '')
    .trim();
}

function calculateGeometry(points: Point2D[]) {
  let area = 0;
  let perim = 0;
  for (let i = 0; i < points.length; i++) {
    const p1 = points[i];
    const p2 = points[(i + 1) % points.length];
    area += p1.x * p2.y - p2.x * p1.y;
    perim += Math.hypot(p2.x - p1.x, p2.y - p1.y);
  }
  return { area: area / 2, perim, signedArea: area / 2 };
}

function drawCenteredText(d: Drawing, x: number, y: number, height: number, text: string, rotation = 0) {
  d.drawText(x, y, height, rotation, text, 'center');
}

function toFiniteCoord(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

export interface NormalizedDxfPoint {
  x: number;
  y: number;
  z?: number;
  id: string;
}

export interface NormalizedDxfParcel {
  nombre: string;
  geometryType: 'cerrada' | 'abierta' | 'puntos';
  area?: number;
  points: NormalizedDxfPoint[];
}

export function extractDxfParcelPoint(pt: any, idx: number): NormalizedDxfPoint | null {
  if (!pt || typeof pt !== 'object') return null;
  const x =
    toFiniteCoord(pt.result?.este) ??
    toFiniteCoord(pt.result?.x) ??
    toFiniteCoord(pt.result?.e) ??
    toFiniteCoord(pt.este) ??
    toFiniteCoord(pt.x) ??
    toFiniteCoord(pt.e) ??
    toFiniteCoord(pt.input?.este) ??
    toFiniteCoord(pt.input?.x);
  const y =
    toFiniteCoord(pt.result?.norte) ??
    toFiniteCoord(pt.result?.y) ??
    toFiniteCoord(pt.result?.n) ??
    toFiniteCoord(pt.norte) ??
    toFiniteCoord(pt.y) ??
    toFiniteCoord(pt.n) ??
    toFiniteCoord(pt.input?.norte) ??
    toFiniteCoord(pt.input?.y);

  if (x === null || y === null) return null;

  const z =
    toFiniteCoord(pt.cota_regven) ??
    toFiniteCoord(pt.z) ??
    toFiniteCoord(pt.h) ??
    toFiniteCoord(pt.alt) ??
    toFiniteCoord(pt.result?.cota_regven) ??
    toFiniteCoord(pt.result?.cota) ??
    toFiniteCoord(pt.result?.h) ??
    toFiniteCoord(pt.result?.alt) ??
    toFiniteCoord(pt.result?.z) ??
    toFiniteCoord(pt.input?.alt) ??
    toFiniteCoord(pt.input?.cota);

  const id = cleanText(pt.id, String(idx + 1)) || String(idx + 1);
  return z !== null ? { x, y, z, id } : { x, y, id };
}

export function buildNormalizedDxfParcels(parcels: Parcel[]): NormalizedDxfParcel[] {
  const normalized: NormalizedDxfParcel[] = [];
  for (let pIdx = 0; pIdx < (parcels || []).length; pIdx++) {
    const p = parcels[pIdx];
    if (!p) continue;
    const geomType: 'cerrada' | 'abierta' | 'puntos' = p.geometryType || 'cerrada';
    const minReq = geomType === 'cerrada' ? 3 : geomType === 'abierta' ? 2 : 1;
    let pts = (p.puntos || [])
      .map((pt, idx) => extractDxfParcelPoint(pt, idx))
      .filter((pt): pt is NormalizedDxfPoint => pt !== null);

    if (geomType === 'cerrada' && pts.length >= 4) {
      const first = pts[0];
      const last = pts[pts.length - 1];
      if (Math.hypot(last.x - first.x, last.y - first.y) < 1e-4) {
        pts = pts.slice(0, -1);
      }
    }

    if (pts.length < minReq) continue;

    normalized.push({
      nombre: cleanText(p.nombre, `PARCELA_${pIdx + 1}`) || `PARCELA_${pIdx + 1}`,
      geometryType: geomType,
      area: p.area,
      points: pts,
    });
  }
  return normalized;
}

function buildOfflinePurePolygonsDxf(normalizedParcels: NormalizedDxfParcel[]): string {
  const d = new Drawing();
  d.setUnits('Meters');
  d.addLayer('POLIGONOS', Drawing.ACI.RED, 'CONTINUOUS');
  d.addLayer('TEXTOS', Drawing.ACI.WHITE, 'CONTINUOUS');
  d.addLayer('COTAS', Drawing.ACI.YELLOW, 'CONTINUOUS');
  d.addLayer('PUNTOS', Drawing.ACI.GREEN, 'CONTINUOUS');

  for (const parcel of normalizedParcels) {
    const pts = parcel.points;
    if (parcel.geometryType !== 'puntos' && pts.length >= 2) {
      d.setActiveLayer('POLIGONOS');
      const vertices = pts.map((p) => [p.x, p.y] as [number, number]);
      d.drawPolyline(vertices, parcel.geometryType === 'cerrada', 0, 0);
    }

    const xs = pts.map((p) => p.x);
    const ys = pts.map((p) => p.y);
    const span = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys), 1);
    const geometry = pts.length >= 3 ? calculateGeometry(pts) : { area: 0, perim: 0, signedArea: 0 };
    const avgEdge = parcel.geometryType !== 'puntos' && geometry.perim > 0
      ? geometry.perim / Math.max(pts.length, 1)
      : span;
    const ptH = Math.max(0.35, Math.min(avgEdge * 0.06, span * 0.035, 3.0));

    pts.forEach((p) => {
      d.setActiveLayer('PUNTOS');
      d.drawPoint(p.x, p.y);
      d.setActiveLayer('TEXTOS');
      d.drawText(p.x + ptH * 0.4, p.y + ptH * 0.4, ptH, 0, p.id);
      if (p.z !== undefined && Math.abs(p.z) > 1e-4) {
        d.setActiveLayer('COTAS');
        d.drawText(p.x + ptH * 0.4, p.y - ptH * 0.9, ptH * 0.8, 0, `Z: ${p.z.toFixed(2)}`);
      }
    });

    if (parcel.geometryType === 'cerrada' && pts.length >= 3) {
      const areaS = geometry.signedArea;
      let cx = 0;
      let cy = 0;
      if (Math.abs(areaS) < 1e-5) {
        pts.forEach((p) => { cx += p.x; cy += p.y; });
        cx /= pts.length;
        cy /= pts.length;
      } else {
        const s6 = 6 * areaS;
        for (let i = 0; i < pts.length; i++) {
          const p1 = pts[i];
          const p2 = pts[(i + 1) % pts.length];
          const f = p1.x * p2.y - p2.x * p1.y;
          cx += (p1.x + p2.x) * f;
          cy += (p1.y + p2.y) * f;
        }
        cx /= s6;
        cy /= s6;
      }
      const lblH = Math.max(0.45, Math.min(span * 0.04, 4.5));
      const areaM2 = Math.abs(areaS);
      const areaHa = areaM2 / 10000;
      d.setActiveLayer('TEXTOS');
      drawCenteredText(d, cx, cy + lblH * 1.3, lblH, parcel.nombre);
      drawCenteredText(
        d,
        cx,
        cy,
        lblH * 0.85,
        areaM2 >= 10000 ? `SUP: ${areaHa.toFixed(4)} ha (${areaM2.toFixed(2)} m2)` : `SUP: ${areaM2.toFixed(2)} m2`,
      );
      drawCenteredText(d, cx, cy - lblH * 1.3, lblH * 0.8, `PER: ${geometry.perim.toFixed(2)} m`);
    }
  }

  return d.toDxfString();
}

async function downloadViaBlob(url: string, filename: string): Promise<boolean> {
  try {
    const res = await fetch(url, { credentials: 'include' });
    if (!res.ok) {
      console.error(`[DXF Download] Error HTTP ${res.status} al descargar: ${url}`);
      return false;
    }
    const blob = await res.blob();
    const objectUrl = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = objectUrl;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(objectUrl), 60000);
    return true;
  } catch (err) {
    console.error(`[DXF Download] Fallo descargando ${filename}:`, err);
    return false;
  }
}

export interface DxfContourOptions {
  includeContours?: boolean;
  showDemGrid?: boolean;
  showIntermediateLabels?: boolean;
}

/**
 * Serializa datos de curvas de nivel, malla IGVSB y estadísticas altimétricas en JSON compacto
 * para renderizarlas dentro de la lámina oficial A3 de render.py.
 */
export function buildContoursPayload(
  contourData: ParcelContourData,
  options?: { showDemGrid?: boolean; showIntermediateLabels?: boolean }
) {
  const showDemGrid = options?.showDemGrid ?? true;
  const showIntermediateLabels = options?.showIntermediateLabels ?? true;
  const nodes = contourData.interiorGridNodes ?? [];
  const stride = nodes.length > 1200 ? 2 : 1;

  return {
    interval: contourData.interval,
    masterInterval: contourData.masterInterval,
    gridSpacingMeters: contourData.gridSpacingMeters ?? contourData.gridSpacingE ?? 10,
    minZ: contourData.minZ,
    maxZ: contourData.maxZ,
    meanZ: contourData.meanZ,
    deltaH: contourData.deltaH,
    meanSlopePct: contourData.meanSlopePct,
    reliefClass: contourData.reliefClass,
    demSource: contourData.demSource,
    uncertaintyWarning: contourData.uncertaintyWarning,
    minPointUTM: contourData.minPointUTM,
    maxPointUTM: contourData.maxPointUTM,
    showDemGrid,
    showIntermediateLabels,
    verticesZ: (contourData.vertices ?? []).map((v) => ({
      id: v.id,
      z: Number((v.z ?? 0).toFixed(2)),
    })),
    contours: (contourData.contours ?? []).map((c) => ({
      elevation: c.elevation,
      isMaster: c.isMaster,
      coordsUTM: c.coordsUTM.map(([e, n]) => [Number(e.toFixed(2)), Number(n.toFixed(2))]),
      labels: (c.labels ?? []).map((l) => ({
        pointUTM: [Number(l.pointUTM[0].toFixed(2)), Number(l.pointUTM[1].toFixed(2))],
        angleDeg: Number(l.angleDeg.toFixed(1)),
        formattedText: l.formattedText,
      })),
    })),
    clippedGridLinesUTM: showDemGrid
      ? (contourData.clippedGridLinesUTM ?? []).map((gl) => ({
        axis: gl.axis,
        coord: gl.coord,
        coordsUTM: gl.coordsUTM.map(([e, n]) => [Number(e.toFixed(2)), Number(n.toFixed(2))]),
      }))
      : [],
    interiorGridNodes: showDemGrid
      ? nodes
        .filter((gn) => stride === 1 || (gn.col % stride === 0 && gn.row % stride === 0))
        .map((gn) => ({
          este: Number(gn.este.toFixed(2)),
          norte: Number(gn.norte.toFixed(2)),
          z: Number(gn.z.toFixed(2)),
          col: gn.col,
          row: gn.row,
        }))
      : [],
  };
}

export async function exportParcelToDXF(
  parcel: Parcel,
  contourData?: ParcelContourData | null,
  contourOptions?: DxfContourOptions
): Promise<{ success: boolean; url?: string }> {
  if (!parcel.puntos || (parcel.geometryType === 'cerrada' && parcel.puntos.length < 3) || (parcel.geometryType !== 'cerrada' && parcel.puntos.length < 2)) {
    const msg = 'La parcela no tiene suficientes puntos para la geometría seleccionada.';
    console.error('[DXF]', msg);
    return { success: false };
  }

  const rawParcelName = parcel.nombre ? String(parcel.nombre).trim() : 'Parcela';
  const sanitized = cleanText(rawParcelName, 'Parcela') || rawParcelName;
  const projectName = encodeURIComponent(sanitized);
  const includeContours = Boolean(contourData && contourData.contours?.length && contourOptions?.includeContours !== false);

  try {
    const res = await fetch('/api/cad-layout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({
        points: parcel.puntos,
        dxfScaleFactor: DXF_SCALE_FACTOR,
        dxfOffsetX: DXF_OFFSET_X,
        dxfOffsetY: DXF_OFFSET_Y,
        geometryType: parcel.geometryType,
        contoursData: includeContours && contourData ? buildContoursPayload(contourData, contourOptions) : undefined,
        metadata: {
          projectName,
          areaDoc: parcel.area,
          fecha: parcel.fecha,
          estado: (parcel as any).estado || '',
          municipio: (parcel as any).municipio || '',
          parroquia: (parcel as any).parroquia || '',
          propietario: (parcel as any).propietario || '',
          rif: (parcel as any).rif || '',
          domicilio: (parcel as any).domicilio || '',
          profesional: (parcel as any).profesional || '',
          civ: (parcel as any).civ || '',
          zona: (parcel as any).zona || '',
          seccion: (parcel as any).seccion || '',
          cedulaCat: (parcel as any).cedulaCat || '',
          observaciones: (parcel as any).observaciones || ''
        }
      }),
      signal: AbortSignal.timeout(180000)
    });

    if (!res.ok) {
      const errorData = await res.json().catch(() => ({}));
      if (res.status === 401) {
        toast.error('Sesión requerida o expirada. Por favor inicia sesión en la app.');
      } else if (res.status === 429) {
        toast.error('Límite de solicitudes excedido. Espera un momento.');
      } else {
        const errorMsg = errorData.error || errorData.message || errorData.details || `Error del servidor (${res.status})`;
        toast.error(`Error al generar DXF: ${errorMsg}`);
      }
      return { success: false };
    }

    const data = await res.json();
    const downloadUrl = data.dxfUrl || data.download_url || data.file || data.fileUrl;
    if (data.status !== 'success' || !downloadUrl) {
      toast.error(data.message || data.error || 'Respuesta inválida del motor CAD');
      return { success: false };
    }

    const parcelName = decodeURIComponent(projectName).replace(/\s+/g, '_');
    const finalFileName = `${parcelName}${includeContours ? '_TOPO_OFICIAL' : ''}.dxf`;

    // 1. Descargar el archivo DXF directo vía Blob seguro en memoria
    const dxfOk = await downloadViaBlob(downloadUrl, finalFileName);
    if (!dxfOk) {
      toast.error('No se pudo transferir el archivo DXF al navegador');
      return { success: false };
    }

    toast.success(
      includeContours
        ? `Plano Oficial Topográfico ${finalFileName} descargado exitosamente`
        : `Plano ${finalFileName} descargado exitosamente`
    );

    return { success: true, url: downloadUrl };
  } catch (err: any) {
    console.error('[DXF Error]', err);
    if (includeContours && contourData) {
      toast('Servidor CAD sin respuesta: exportando respaldo DXF local de curvas.', { icon: '⚠️' });
      exportParcelContoursDXF(contourData);
      return { success: true };
    }
    toast.error(`Error de conexión local: ${err.message || 'Verifica que el servidor esté activo'}`);
    return { success: false };
  }
}



export async function exportResultsToDXF(
  results: any[],
  projectName = 'PROYECTO_GEO',
  geometryType: 'cerrada' | 'abierta' | 'puntos' = 'cerrada',
): Promise<{ success: boolean; url?: string }> {
  const minPoints = geometryType === 'cerrada' ? 3 : geometryType === 'abierta' ? 2 : 1;
  if (!results || results.length < minPoints) {
    console.error(`[DXF] Se requieren al menos ${minPoints} puntos para geometría ${geometryType}.`);
    return { success: false };
  }

  const validResults = results.filter(r => r.ok && r.result?.este != null && r.result?.norte != null);
  if (validResults.length < minPoints) {
    console.error(`[DXF] Solo ${validResults.length} puntos válidos de ${results.length}.`);
    return { success: false };
  }

  const pts = validResults
    .map((result, index) => ({
      x: Number(result.result?.este),
      y: Number(result.result?.norte),
      id: cleanText(result.id, String(index + 1)) || String(index + 1),
    }))
    .filter((point) => Number.isFinite(point.x) && Number.isFinite(point.y));

  const geometry = pts.length >= 3 ? calculateGeometry(pts) : { area: 0, perim: 0, signedArea: 0 };

  return exportParcelToDXF({
    id: 'current-results',
    nombre: projectName,
    fecha: new Date().toLocaleDateString('es-VE'),
    area: geometry.area,
    perim: geometry.perim,
    ha: geometry.area / 10000,
    puntos: validResults.map((result, index) => ({
      ...result,
      id: cleanText(result.id, String(index + 1)) || String(index + 1),
    })),
    geometryType,
  });
}

/**
 * Export multiple parcels to a single DXF with individual viewport cards and data tables.
 * Each polygon is drawn in its own "ubicacion" viewport section with a separate metadata table.
 */
export async function exportMultiParcelDXF(
  projectName: string,
  parcels: Parcel[]
) {
  if (!parcels || parcels.length === 0) {
    alert('No hay parcelas seleccionadas para exportar.');
    return;
  }

  const total = parcels.length;
  const doneMsgs: string[] = [];

  for (let i = 0; i < total; i++) {
    const parcel = parcels[i];
    if (!parcel.puntos || parcel.puntos.length < (parcel.geometryType === 'cerrada' ? 3 : 2)) {
      doneMsgs.push(`${parcel.nombre || 'Parcela'}: puntos insuficientes`);
      continue;
    }

    const rawName = parcel.nombre ? String(parcel.nombre).trim() : 'Parcela';
    const sanitized = cleanText(rawName, 'Parcela') || rawName;
    const projectEncoded = encodeURIComponent(sanitized);

    try {
      const res = await fetch('/api/cad-layout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          points: parcel.puntos,
          dxfScaleFactor: DXF_SCALE_FACTOR,
          dxfOffsetX: DXF_OFFSET_X,
          dxfOffsetY: DXF_OFFSET_Y,
          geometryType: parcel.geometryType,
          metadata: {
            projectName: projectEncoded,
            areaDoc: parcel.area,
            fecha: parcel.fecha,
            estado: (parcel as any).estado || '',
            municipio: (parcel as any).municipio || '',
            parroquia: (parcel as any).parroquia || '',
            propietario: (parcel as any).propietario || '',
            rif: (parcel as any).rif || '',
            domicilio: (parcel as any).domicilio || '',
            profesional: (parcel as any).profesional || '',
            civ: (parcel as any).civ || '',
            zona: (parcel as any).zona || '',
            seccion: (parcel as any).seccion || '',
            cedulaCat: (parcel as any).cedulaCat || '',
            observaciones: (parcel as any).observaciones || '',
          },
        }),
        signal: AbortSignal.timeout(180000),
      });

      if (!res.ok) {
        doneMsgs.push(`${sanitized}: error ${res.status}`);
        continue;
      }

      const data = await res.json();
      const downloadUrl = data.dxfUrl || data.download_url || data.file || data.fileUrl;
      if (data.status !== 'success' || !downloadUrl) {
        doneMsgs.push(`${sanitized}: respuesta inválida`);
        continue;
      }

      // 1. Descargar el archivo DXF directo vía Blob seguro
      await downloadViaBlob(downloadUrl, `${(projectName || 'PROYECTO_MULTIPLE').replace(/\s+/g, '_')}.dxf`);

      doneMsgs.push(`${sanitized}: OK`);
    } catch (err: any) {
      doneMsgs.push(`${sanitized}: ${err.message || 'error'}`);
    }
  }

  const okCount = doneMsgs.filter(m => m.endsWith(': OK')).length;
  const failCount = doneMsgs.filter(m => !m.endsWith(': OK')).length;
  if (failCount > 0 && okCount > 0) {
    alert(`${okCount} de ${total} planos generados. ${failCount} fallaron.`);
  } else if (failCount > 0) {
    alert(`Error al generar los ${total} planos.`);
  }
}

export async function exportProjectPolygonsToDXF(
  projectName = 'PROYECTO_POLIGONOS',
  parcels: Parcel[]
): Promise<{ success: boolean; url?: string; count?: number }> {
  if (!parcels || parcels.length === 0) {
    toast.error('No hay polígonos o parcelas para exportar.');
    return { success: false };
  }

  const payloadParcels = buildNormalizedDxfParcels(parcels);
  if (payloadParcels.length === 0) {
    toast.error('Ninguna parcela seleccionada tiene coordenadas válidas suficientes para graficar.');
    return { success: false };
  }

  const sanitizedProjectName = cleanText(projectName, 'PROYECTO_POLIGONOS') || 'PROYECTO_POLIGONOS';
  const fileStem = sanitizedProjectName.replace(/\s+/g, '_');
  const allPoints = payloadParcels.flatMap((p) => p.points);

  try {
    const res = await fetch('/api/cad-layout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({
        points: allPoints,
        parcels: payloadParcels,
        dxfScaleFactor: DXF_SCALE_FACTOR,
        dxfOffsetX: DXF_OFFSET_X,
        dxfOffsetY: DXF_OFFSET_Y,
        geometryType: payloadParcels[0].geometryType,
        renderMode: 'pure',
        metadata: {
          includeLocationLayout: false,
          projectName: encodeURIComponent(sanitizedProjectName),
        },
      }),
      signal: AbortSignal.timeout(180000),
    });

    if (res.status === 401 || res.status === 403 || res.status === 400 || res.status === 429) {
      const errData = await res.json().catch(() => ({}));
      toast.error(errData?.error || errData?.message || `No se pudo exportar el DXF puro (${res.status}).`);
      return { success: false };
    }

    if (res.ok) {
      const data = await res.json();
      const downloadUrl = data.dxfUrl || data.download_url || data.file || data.fileUrl;
      if (data.status === 'success' && downloadUrl) {
        const downloaded = await downloadViaBlob(downloadUrl, `${fileStem}_poligonos.dxf`);
        if (!downloaded) {
          toast.error('No se pudo descargar el archivo DXF puro desde el servidor.');
          return { success: false };
        }
        toast.success(`DXF puro generado (${payloadParcels.length} entidad(es) en modelo 1:1).`);
        return { success: true, url: downloadUrl, count: payloadParcels.length };
      }
    }

    if (res.status >= 500) {
      const errData = await res.json().catch(() => ({}));
      toast.error(errData?.error || errData?.message || `Error interno al generar DXF puro (${res.status}).`);
      return { success: false };
    }
  } catch (err: any) {
    console.warn('[DXF Puro] Servidor CAD no disponible, evaluando respaldo local:', err?.message || err);
  }

  // Respaldo local sin conexión únicamente cuando no existe API local (ej. APK Capacitor offline) y el usuario no está restringido
  const currentRole = useAppStore.getState().user?.rol;
  if (currentRole === 'demo' || currentRole === 'viewer') {
    toast.error('Tu perfil requiere conexión activa al servidor para generar DXF.');
    return { success: false };
  }

  const dxfString = buildOfflinePurePolygonsDxf(payloadParcels);
  const blob = new Blob([dxfString], { type: 'application/dxf' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `${fileStem}_poligonos.dxf`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 60000);

  toast.success(`DXF puro exportado localmente (${payloadParcels.length} entidad(es)).`);
  return { success: true, count: payloadParcels.length };
}

export interface Dxf2Template {
  id: string;
  name: string;
  description: string;
  metadata_fields: string[];
  preview: string | null;
}

export interface Dxf2Result {
  success: boolean;
  url?: string;
  scales?: { vp1: number; vp2: number };
}

export async function fetchDxf2Templates(): Promise<Dxf2Template[]> {
  try {
    const res = await fetch('/api/dxf2');
    if (!res.ok) return [];
    const data = await res.json();
    return data.templates || [];
  } catch {
    return [];
  }
}

export async function exportParcelToDXF2(
  parcel: Parcel,
  templateId: string,
): Promise<Dxf2Result> {
  if (!parcel.puntos || parcel.puntos.length < 3) {
    return { success: false };
  }

  try {
    const res = await fetch('/api/dxf2', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({
        templateId,
        points: parcel.puntos,
        geometryType: parcel.geometryType,
        metadata: {
          includeSatellite: true,
          projectName: parcel.nombre,
          estado: (parcel as any).estado || '',
          municipio: (parcel as any).municipio || '',
          parroquia: (parcel as any).parroquia || '',
          propietario: (parcel as any).propietario || '',
          rif: (parcel as any).rif || '',
          profesional: (parcel as any).profesional || '',
          civ: (parcel as any).civ || '',
          zona: (parcel as any).zona || '',
          seccion: (parcel as any).seccion || '',
        },
      }),
      signal: AbortSignal.timeout(180000),
    });

    if (!res.ok) return { success: false };

    const data = await res.json();
    const downloadUrl = data.file || data.fileUrl;
    if (data.status !== 'success' || !downloadUrl) {
      return { success: false };
    }

    const parcelName = (parcel.nombre || 'PARCELA').replace(/\s+/g, '_');

    // 1. Descargar DXF como blob
    try {
      const fileRes = await fetch(downloadUrl, { credentials: 'include' });
      if (fileRes.ok) {
        const blob = await fileRes.blob();
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = `${parcelName}_DXF2.dxf`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(a.href);
      }
    } catch (dxfErr) {
      console.error('Error descargando DXF2:', dxfErr);
    }

    // 2. Descargar imagen PNG satelital con el nombre exacto esperado por DXF
    if (data.satImage) {
      try {
        await new Promise((resolve) => setTimeout(resolve, 800));
        const satRes = await fetch(data.satImage, { credentials: 'include' });
        if (satRes.ok) {
          const satBlob = await satRes.blob();
          const satFilename = data.satImage.includes('file=')
            ? decodeURIComponent(data.satImage.split('file=')[1])
            : `${parcelName}_satelital.png`;
          const a2 = document.createElement('a');
          a2.href = URL.createObjectURL(satBlob);
          a2.download = satFilename;
          document.body.appendChild(a2);
          a2.click();
          document.body.removeChild(a2);
          URL.revokeObjectURL(a2.href);
        }
      } catch (satErr) {
        console.warn('Error descargando PNG satelital DXF2:', satErr);
      }
    }

    return {
      success: true,
      url: downloadUrl,
      scales: data.scales,
    };
  } catch {
    return { success: false };
  }
}

// ── DXF3 / Hybrid ──────────────────────────────────────────────────────────

export interface DxfTemplateConfig {
  paperWidthMm: number;
  paperHeightMm: number;
  padding: number;
  marginRatio: number;
  mapRatio: number;
  middleRatio: number;
  sideRatio: number;
  showBalance: boolean;
  showPuntoApoyo: boolean;
  showRumbos: boolean;
  showCoordenadas: boolean;
  showCroquis: boolean;
  showTitleBlock: boolean;
  showProjectInfo: boolean;
  gridEnabled: boolean;
}

export interface Dxf3Result {
  success: boolean;
  url?: string;
}

export async function exportParcelToDXF3(
  parcel: Parcel,
  templateId: string,
  config: DxfTemplateConfig,
): Promise<Dxf3Result> {
  if (!parcel.puntos || parcel.puntos.length < 3) {
    return { success: false };
  }

  try {
    const res = await fetch('/api/dxf3', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({
        templateId,
        config,
        points: parcel.puntos,
        geometryType: parcel.geometryType,
        metadata: {
          projectName: parcel.nombre,
          estado: (parcel as any).estado || '',
          municipio: (parcel as any).municipio || '',
          parroquia: (parcel as any).parroquia || '',
          propietario: (parcel as any).propietario || '',
          rif: (parcel as any).rif || '',
          profesional: (parcel as any).profesional || '',
          civ: (parcel as any).civ || '',
          zona: (parcel as any).zona || '',
          seccion: (parcel as any).seccion || '',
        },
      }),
      signal: AbortSignal.timeout(180000),
    });

    if (!res.ok) return { success: false };

    const data = await res.json();
    const downloadUrl = data.file || data.fileUrl;
    if (data.status !== 'success' || !downloadUrl) {
      return { success: false };
    }

    const a = document.createElement('a');
    a.href = downloadUrl;
    a.download = `${(parcel.nombre || 'PARCELA').replace(/\s+/g, '_')}_DXF3.dxf`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);

    return { success: true, url: downloadUrl };
  } catch {
    return { success: false };
  }
}

export async function exportParcelToDXFHybrid(
  parcel: Parcel,
  templateId: string,
  config: DxfTemplateConfig,
): Promise<Dxf3Result> {
  if (!parcel.puntos || parcel.puntos.length < 3) {
    return { success: false };
  }

  try {
    const res = await fetch('/api/dxf3', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({
        templateId,
        config,
        hybrid: true,
        points: parcel.puntos,
        geometryType: parcel.geometryType,
        metadata: {
          projectName: parcel.nombre,
          estado: (parcel as any).estado || '',
          municipio: (parcel as any).municipio || '',
          parroquia: (parcel as any).parroquia || '',
          propietario: (parcel as any).propietario || '',
          rif: (parcel as any).rif || '',
          profesional: (parcel as any).profesional || '',
          civ: (parcel as any).civ || '',
          zona: (parcel as any).zona || '',
          seccion: (parcel as any).seccion || '',
        },
      }),
      signal: AbortSignal.timeout(180000),
    });

    if (!res.ok) return { success: false };

    const data = await res.json();
    const downloadUrl = data.file || data.fileUrl;
    if (data.status !== 'success' || !downloadUrl) {
      return { success: false };
    }

    const a = document.createElement('a');
    a.href = downloadUrl;
    a.download = `${(parcel.nombre || 'PARCELA').replace(/\s+/g, '_')}_DXF_HYBRID.dxf`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);

    return { success: true, url: downloadUrl };
  } catch {
    return { success: false };
  }
}

/**
 * Exporta un plano DXF único e integrado que contiene todas las parcelas seleccionadas
 * en el espacio de modelo y cuadros de coordenadas/rumbos separados por parcela en la plantilla layout CAD.
 */
export async function exportIntegratedMultiParcelDXF(
  projectName: string,
  parcels: Parcel[]
) {
  if (!parcels || parcels.length === 0) {
    alert('No hay parcelas seleccionadas para exportar.');
    return;
  }

  const payloadParcels = buildNormalizedDxfParcels(parcels);

  if (payloadParcels.length === 0) {
    toast.error('Ninguna de las parcelas seleccionadas tiene vértices válidos suficientes para exportar.');
    return;
  }

  const sanitizedProjectName = cleanText(projectName, 'PROYECTO_INTEGRADO') || 'PROYECTO_INTEGRADO';
  const projectEncoded = encodeURIComponent(sanitizedProjectName);
  const firstParcel = (parcels.find((p) => (p.puntos?.length || 0) > 0) || parcels[0]) as any;

  try {
    const allPoints = payloadParcels.flatMap((p) => p.points);
    // Calcular límites del rectángulo de ubicación
    const xs = allPoints.map(pt => pt.x);
    const ys = allPoints.map(pt => pt.y);
    const minX = Math.min(...xs);
    const maxX = Math.max(...xs);
    const minY = Math.min(...ys);
    const maxY = Math.max(...ys);
    const layoutBounds = { minX, minY, maxX, maxY };

    const res = await fetch('/api/cad-layout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({
        points: allPoints,
        parcels: payloadParcels,
        dxfScaleFactor: DXF_SCALE_FACTOR,
        dxfOffsetX: DXF_OFFSET_X,
        dxfOffsetY: DXF_OFFSET_Y,
        geometryType: firstParcel.geometryType || 'cerrada',
        metadata: {
          includeLocationLayout: true,
          layoutBounds: layoutBounds,
          projectName: projectEncoded,
          areaDoc: firstParcel.area,
          estado: firstParcel.estado || '',
          municipio: firstParcel.municipio || '',
          parroquia: firstParcel.parroquia || '',
          propietario: firstParcel.propietario || '',
          rif: firstParcel.rif || '',
          domicilio: firstParcel.domicilio || '',
          profesional: firstParcel.profesional || '',
          civ: firstParcel.civ || '',
          zona: firstParcel.zona || '',
          seccion: firstParcel.seccion || '',
          cedulaCat: firstParcel.cedulaCat || '',
          observaciones: firstParcel.observaciones || `PLANO INTEGRADO CATASTRAL MULTI-PARCELA (${payloadParcels.length} PARCELAS SELECCIONADAS).`,
        },
      }),
      signal: AbortSignal.timeout(180000),
    });

    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      toast.error(errData?.error || errData?.message || `Error al generar el plano DXF integrado (Status: ${res.status}).`);
      return;
    }

    const data = await res.json();
    const downloadUrl = data.dxfUrl || data.download_url || data.file || data.fileUrl;
    if (data.status !== 'success' || !downloadUrl) {
      toast.error(data?.error || data?.message || 'Error en la respuesta del servidor al generar el DXF integrado.');
      return;
    }

    // 1. Descargar DXF directo vía Blob seguro
    await downloadViaBlob(downloadUrl, `${(projectName || 'PROYECTO_INTEGRADO').replace(/\s+/g, '_')}.dxf`);
  } catch (err: any) {
    console.error('Error al exportar DXF integrado:', err);
    toast.error(`Error inesperado al procesar el DXF integrado: ${err?.message || 'conexión fallida'}`);
  }
}

/**
 * Unifica múltiples parcelas seleccionadas conservando únicamente el perímetro exterior
 * (sin linderos internos compartidos) y exporta un plano DXF oficial del polígono unificado.
 */
export async function exportUnifiedParcelDXF(
  projectName: string,
  parcels: Parcel[]
): Promise<{ success: boolean; unifiedParcel?: Parcel }> {
  if (!parcels || parcels.length < 2) {
    toast.error('Selecciona al menos 2 parcelas para unificar y exportar.');
    return { success: false };
  }

  const validParcels = parcels.filter(
    (p) => p.puntos && p.puntos.length >= 3
  );
  if (validParcels.length < 2) {
    toast.error('Se requieren al menos 2 polígonos cerrados con 3 o más vértices.');
    return { success: false };
  }

  const baseName = cleanText(projectName, 'PARCELA_UNIFICADA') || 'PARCELA_UNIFICADA';
  const unifiedParcel = unifyParcelsToSingleParcel(validParcels, `${baseName}_UNIFICADA`);

  const unifiedPointsPayload = (unifiedParcel.puntos || []).map((pt: any, idx: number) => ({
    x: Number(pt.result?.este ?? pt.input?.este ?? 0),
    y: Number(pt.result?.norte ?? pt.input?.norte ?? 0),
    id: cleanText(pt.id, String(idx + 1)) || String(idx + 1),
    ...pt,
  }));

  const payloadParcels = validParcels.map((p, pIdx) => ({
    nombre: cleanText(p.nombre, `PARCELA_${pIdx + 1}`),
    geometryType: p.geometryType || 'cerrada',
    area: p.area,
    points: (p.puntos || []).map((pt: any, idx: number) => ({
      x: Number(pt.x ?? pt.result?.este ?? pt.result?.x ?? pt.input?.x ?? 0),
      y: Number(pt.y ?? pt.result?.norte ?? pt.result?.y ?? pt.input?.y ?? 0),
      id: cleanText(pt.id, String(idx + 1)) || String(idx + 1),
      ...pt,
    })),
  }));

  const totalAreaDoc = validParcels.reduce((acc, p) => acc + Math.abs(p.area ?? 0), 0);
  const firstParcel = unifiedParcel as any;
  const projectEncoded = encodeURIComponent(cleanText(unifiedParcel.nombre, 'PARCELA_UNIFICADA') || 'PARCELA_UNIFICADA');

  try {
    const res = await fetch('/api/cad-layout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({
        points: unifiedPointsPayload,
        parcels: payloadParcels,
        unifyParcels: true,
        dxfScaleFactor: DXF_SCALE_FACTOR,
        dxfOffsetX: DXF_OFFSET_X,
        dxfOffsetY: DXF_OFFSET_Y,
        geometryType: 'cerrada',
        metadata: {
          unifyParcels: true,
          projectName: projectEncoded,
          areaDoc: totalAreaDoc > 0 ? totalAreaDoc : unifiedParcel.area,
          fecha: unifiedParcel.fecha,
          estado: firstParcel.estado || '',
          municipio: firstParcel.municipio || '',
          parroquia: firstParcel.parroquia || '',
          propietario: firstParcel.propietario || '',
          rif: firstParcel.rif || '',
          domicilio: firstParcel.domicilio || '',
          profesional: firstParcel.profesional || '',
          civ: firstParcel.civ || '',
          zona: firstParcel.zona || '',
          seccion: firstParcel.seccion || '',
          cedulaCat: firstParcel.cedulaCat || '',
          observaciones: firstParcel.observaciones || '',
        },
      }),
      signal: AbortSignal.timeout(180000),
    });

    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      toast.error(errData.error || `Error al generar DXF unificado (${res.status})`);
      return { success: false };
    }

    const data = await res.json();
    const downloadUrl = data.dxfUrl || data.download_url || data.file || data.fileUrl;
    if (data.status !== 'success' || !downloadUrl) {
      toast.error(data.message || data.error || 'Respuesta inválida del motor CAD');
      return { success: false };
    }

    const fileStem = baseName.replace(/\s+/g, '_');
    const ok = await downloadViaBlob(downloadUrl, `${fileStem}_UNIFICADO.dxf`);
    if (!ok) {
      toast.error('No se pudo descargar el archivo DXF unificado');
      return { success: false };
    }

    toast.success(`Plano unificado ${fileStem}_UNIFICADO.dxf (${unifiedPointsPayload.length} vértices externos) descargado`);
    return { success: true, unifiedParcel };
  } catch (err: any) {
    console.error('[DXF Unificado Error]', err);
    toast.error(`Error al exportar DXF unificado: ${err?.message || 'error inesperado'}`);
    return { success: false };
  }
}

