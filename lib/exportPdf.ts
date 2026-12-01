import toast from 'react-hot-toast';
import { Parcel } from './store';
import { DXF_SCALE_FACTOR, DXF_OFFSET_X, DXF_OFFSET_Y } from '@/lib/servicesConfig';
import { unifyParcelsToSingleParcel } from './polygon-union';
import { buildContoursPayload, type DxfContourOptions } from './exportDxf';
import type { ParcelContourData } from '@/src/components/map/contours/contourEngine';

function cleanText(value: unknown, fallback = '') {
  return String(value ?? fallback)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\x20-\x7E]/g, '')
    .replace(/[^a-zA-Z0-9.,:/()#°'" -]/g, '')
    .trim();
}

async function downloadViaBlob(url: string, filename: string): Promise<boolean> {
  try {
    const res = await fetch(url, { credentials: 'include' });
    if (!res.ok) {
      console.error(`[PDF Download] Error HTTP ${res.status} al descargar: ${url}`);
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
    console.error(`[PDF Download] Fallo descargando ${filename}:`, err);
    return false;
  }
}

async function requestVectorPdf(
  body: Record<string, any>,
  downloadFileName: string,
  successMessage: (pages: number) => string,
): Promise<{ success: boolean; url?: string; pages?: number }> {
  try {
    const res = await fetch('/api/export/pdf', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(180000),
    });

    if (!res.ok) {
      const errorData = await res.json().catch(() => ({}));
      if (res.status === 401) {
        toast.error('Sesión requerida o expirada. Por favor inicia sesión en la app.');
      } else if (res.status === 403) {
        toast.error(errorData.error || 'La exportación PDF está bloqueada para su rol.');
      } else if (res.status === 429) {
        toast.error('Límite de solicitudes excedido. Espera un momento.');
      } else {
        const errorMsg = errorData.error || errorData.message || errorData.details || `Error del servidor (${res.status})`;
        toast.error(`Error al generar PDF: ${errorMsg}`);
      }
      return { success: false };
    }

    const data = await res.json();
    const downloadUrl = data.pdfUrl || data.fileUrl || data.file;
    if (data.status !== 'success' || !downloadUrl) {
      toast.error(data.message || data.error || 'Respuesta inválida del motor PDF CAD');
      return { success: false };
    }

    const ok = await downloadViaBlob(downloadUrl, downloadFileName);
    if (!ok) {
      toast.error('No se pudo descargar el archivo PDF generado');
      return { success: false };
    }

    const pages = Number(data.pages || 1);
    toast.success(successMessage(pages));
    return { success: true, url: downloadUrl, pages };
  } catch (err: any) {
    console.error('[PDF Vector Error]', err);
    toast.error(`Error al exportar PDF: ${err?.message || 'Verifica conexión con el servidor'}`);
    return { success: false };
  }
}

export interface PdfExportExtras {
  satelliteOverlay?: boolean;
  satelliteImageDataUrl?: string | null;
}

/**
 * Exporta una parcela individual en PDF vectorial A3 horizontal (420x297 mm)
 * generado directamente desde el mismo layout DXF de `render.py`.
 * Nunca fuerza ortofoto satelital (`includeSatellite: false`, `satelliteOverlay` opcional).
 */
export async function exportParcelToPDF(
  parcel: Parcel,
  contourData?: ParcelContourData | null,
  contourOptions?: DxfContourOptions,
  metadataOverrides?: Record<string, any>,
  pdfExtras?: PdfExportExtras,
): Promise<{ success: boolean; url?: string; pages?: number }> {
  if (
    !parcel.puntos ||
    (parcel.geometryType === 'cerrada' && parcel.puntos.length < 3) ||
    (parcel.geometryType !== 'cerrada' && parcel.puntos.length < 2)
  ) {
    toast.error('La parcela no tiene suficientes puntos para exportar PDF.');
    return { success: false };
  }

  const rawParcelName = parcel.nombre ? String(parcel.nombre).trim() : 'Parcela';
  const sanitized = cleanText(rawParcelName, 'Parcela') || rawParcelName;
  const projectName = encodeURIComponent(sanitized);
  const includeContours = Boolean(contourData && contourData.contours?.length && contourOptions?.includeContours !== false);
  const useSatelliteOverlay = Boolean(pdfExtras?.satelliteOverlay && pdfExtras?.satelliteImageDataUrl);

  const parcelName = decodeURIComponent(projectName).replace(/\s+/g, '_');
  const suffix = useSatelliteOverlay
    ? `${includeContours ? '_TOPO_SAT_A3' : '_SAT_A3'}.pdf`
    : `${includeContours ? '_TOPO_OFICIAL' : ''}.pdf`;
  const finalFileName = `${parcelName}${suffix}`;

  const pAny = parcel as any;
  const body = {
    points: parcel.puntos,
    dxfScaleFactor: DXF_SCALE_FACTOR,
    dxfOffsetX: DXF_OFFSET_X,
    dxfOffsetY: DXF_OFFSET_Y,
    geometryType: parcel.geometryType,
    includeSatellite: false,
    satelliteOverlay: useSatelliteOverlay,
    ...(useSatelliteOverlay ? { satelliteImageDataUrl: pdfExtras!.satelliteImageDataUrl } : {}),
    contoursData: includeContours && contourData ? buildContoursPayload(contourData, contourOptions) : undefined,
    metadata: {
      includeSatellite: false,
      projectName,
      areaDoc: parcel.area,
      fecha: parcel.fecha,
      estado: pAny.estado || '',
      municipio: pAny.municipio || '',
      parroquia: pAny.parroquia || '',
      propietario: pAny.propietario || '',
      rif: pAny.rif || '',
      domicilio: pAny.domicilio || '',
      profesional: pAny.profesional || '',
      civ: pAny.civ || '',
      zona: pAny.zona || '',
      seccion: pAny.seccion || '',
      cedulaCat: pAny.cedulaCat || '',
      observaciones: pAny.observaciones || '',
      ...(metadataOverrides || {}),
    },
  };

  return requestVectorPdf(
    body,
    finalFileName,
    (pages) =>
      useSatelliteOverlay
        ? `PDF Satelital A3 ${finalFileName} (${pages} pág.) descargado`
        : includeContours
          ? `PDF Topográfico A3 ${finalFileName} (${pages} pág.) descargado`
          : `PDF A3 ${finalFileName} (${pages} pág.) descargado`,
  );
}

/**
 * Exporta un plano PDF vectorial monocromático A3 integrado con múltiples parcelas seleccionadas
 * y cuadros de coordenadas individuales por parcela (idéntico al DXF Integrado).
 */
export async function exportIntegratedMultiParcelPDF(
  projectName: string,
  parcels: Parcel[],
): Promise<{ success: boolean; url?: string; pages?: number }> {
  if (!parcels || parcels.length === 0) {
    toast.error('No hay parcelas seleccionadas para exportar.');
    return { success: false };
  }

  const validParcels = parcels.filter(
    (p) => p.puntos && p.puntos.length >= (p.geometryType === 'cerrada' ? 3 : 2),
  );
  if (validParcels.length === 0) {
    toast.error('Ninguna de las parcelas seleccionadas tiene vértices suficientes para exportar.');
    return { success: false };
  }

  const sanitizedProjectName = cleanText(projectName, 'PROYECTO_INTEGRADO') || 'PROYECTO_INTEGRADO';
  const projectEncoded = encodeURIComponent(sanitizedProjectName);
  const firstParcel = validParcels[0] as any;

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

  const allPoints = payloadParcels.flatMap((p) => p.points);
  const xs = allPoints.map((pt) => pt.x);
  const ys = allPoints.map((pt) => pt.y);
  const layoutBounds = {
    minX: Math.min(...xs),
    minY: Math.min(...ys),
    maxX: Math.max(...xs),
    maxY: Math.max(...ys),
  };

  const finalFileName = `${(projectName || 'PROYECTO_INTEGRADO').replace(/\s+/g, '_')}.pdf`;

  return requestVectorPdf(
    {
      points: allPoints,
      parcels: payloadParcels,
      dxfScaleFactor: DXF_SCALE_FACTOR,
      dxfOffsetX: DXF_OFFSET_X,
      dxfOffsetY: DXF_OFFSET_Y,
      geometryType: firstParcel.geometryType || 'cerrada',
      includeSatellite: false,
      metadata: {
        includeSatellite: false,
        includeLocationLayout: true,
        layoutBounds,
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
        observaciones:
          firstParcel.observaciones ||
          `PLANO INTEGRADO CATASTRAL MULTI-PARCELA (${validParcels.length} PARCELAS SELECCIONADAS).`,
      },
    },
    finalFileName,
    (pages) => `PDF Integrado ${finalFileName} (${pages} pág.) descargado`,
  );
}

/**
 * Unifica múltiples parcelas seleccionadas conservando únicamente el perímetro exterior
 * y exporta el plano PDF vectorial monocromático A3 oficial (idéntico al DXF Unificado).
 */
export async function exportUnifiedParcelPDF(
  projectName: string,
  parcels: Parcel[],
): Promise<{ success: boolean; unifiedParcel?: Parcel; url?: string; pages?: number }> {
  if (!parcels || parcels.length < 2) {
    toast.error('Selecciona al menos 2 parcelas para unificar y exportar.');
    return { success: false };
  }

  const validParcels = parcels.filter((p) => p.puntos && p.puntos.length >= 3);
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
  const fileStem = baseName.replace(/\s+/g, '_');

  const result = await requestVectorPdf(
    {
      points: unifiedPointsPayload,
      parcels: payloadParcels,
      unifyParcels: true,
      dxfScaleFactor: DXF_SCALE_FACTOR,
      dxfOffsetX: DXF_OFFSET_X,
      dxfOffsetY: DXF_OFFSET_Y,
      geometryType: 'cerrada',
      includeSatellite: false,
      metadata: {
        includeSatellite: false,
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
    },
    `${fileStem}_UNIFICADO.pdf`,
    (pages) =>
      `PDF Unificado ${fileStem}_UNIFICADO.pdf (${unifiedPointsPayload.length} vértices externos, ${pages} pág.) descargado`,
  );

  return { ...result, unifiedParcel };
}
