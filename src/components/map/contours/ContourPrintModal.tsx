/**
 * ContourPrintModal.tsx — Plano Único Oficial Venezolano (ISO A3 Horizontal · 3 Cuerpos IGVSB/LGCCN)
 * GeoGIS6
 *
 * Unifica en un solo formato reglamentario tanto para DXF como para PDF/Impresión:
 *  - Cuerpo Izquierdo (49%): Área Gráfica UTM (Blanco CAD o Ortofoto Satelital), Grilla UTM en bordes
 *    superior/izquierdo, Poligonal oficial con cotas, Curvas de Nivel maestras/intermedias (opcionales),
 *    Malla Altimétrica IGVSB, Cuadro de Datos Generales y Escala Gráfica.
 *  - Cuerpo Central (31%): Cuadro de Construcción Catastral Adaptativo en 3 Niveles (Balance de Superficie,
 *    Punto de Apoyo REGVEN, Rumbos, Distancias, Coordenadas UTM y Cota Z) + Resumen Altimétrico y Leyenda.
 *    Para polígonos >38 vértices genera automáticamente una Hoja 2 (Anexo de Cuadro de Construcción) en PDF.
 *  - Cuerpo Derecho (20%): Membrete Reglamentario Venezolano (Título, Ubicación, Registro Documental,
 *    Antecedentes, Croquis de Ubicación Local 1:5.000, Zonificación, Rosa Náutica, Propietario, Profesional C.I.V.
 *    y bloques de revisión/registro catastral).
 */

'use client';

import React, { useEffect, useMemo, useState, useCallback } from 'react';
import { createPortal } from 'react-dom';
import {
  X,
  Printer,
  Download,
  Satellite,
  FileSpreadsheet,
  Mountain,
  Tag,
  Loader2,
  Grid3x3,
  AlertTriangle,
  FileDown,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { toast } from 'react-hot-toast';
import { useAppStore, type Parcel } from '@/lib/store';
import { buildContoursPayload, exportParcelToDXF } from '@/lib/exportDxf';
import { exportParcelToPDF } from '@/lib/exportPdf';
import { DXF_SCALE_FACTOR, DXF_OFFSET_X, DXF_OFFSET_Y } from '@/lib/servicesConfig';
import { hasPermission, isDemoRole } from '@/src/types/auth';
import { useContourStore } from './useContourStore';
import {
  calculatePolygonSurface,
  extractParcelVertices,
  formatContourElevation,
  isCanoaOutputDirection,
  normalizeHuso,
  SATELLITE_DEM_WARNING,
  utmToWebMercator,
  type ParcelContourData,
  type UTMVertex,
} from './contourEngine';

type SheetTheme = 'cad' | 'satellite';
type GridStepChoice = 'auto' | 10 | 20 | 25 | 50 | 100 | 200 | 500;
const GRID_STEP_OPTIONS: readonly (10 | 20 | 25 | 50 | 100 | 200 | 500)[] = [
  10, 20, 25, 50, 100, 200, 500,
];
const DEM_GRID_OPTIONS = [
  { value: 0, label: 'Auto' },
  { value: 5, label: '5×5m' },
  { value: 10, label: '10×10m' },
  { value: 15, label: '15×15m' },
  { value: 20, label: '20×20m' },
  { value: 25, label: '25×25m' },
  { value: 50, label: '50×50m' },
] as const;
type SatProvider = 'esri' | 'google';
const INTERVAL_CHOICES = [0.1, 0.2, 0.25, 0.5, 1, 2, 5, 10] as const;

interface CadViewportBox {
  x: number;
  y: number;
  w: number;
  h: number;
  fracX: number;
  fracY: number;
  fracW: number;
  fracH: number;
}

interface CadMapViewport {
  minE: number;
  maxE: number;
  minN: number;
  maxN: number;
  fracX: number;
  fracY: number;
  fracW: number;
  fracH: number;
  infoBox?: CadViewportBox | null;
  scaleBarBox?: CadViewportBox | null;
}

// Lienzo SVG del Cuerpo Izquierdo (49% del ancho útil de la lámina A3 420×297mm)
const SVG_W = 680;
const SVG_H = 880;
const FRAME_PAD_L = 8;
const FRAME_PAD_R = 8;
const FRAME_PAD_T = 8;
const FRAME_PAD_B = 8;
const DRAW_W = SVG_W - FRAME_PAD_L - FRAME_PAD_R;
const DRAW_H = SVG_H - FRAME_PAD_T - FRAME_PAD_B;

const MERCATOR_HALF_WORLD = 20037508.342789244;

function pickNiceStep(span: number, targetTicks: number): number {
  const rough = span / Math.max(1, targetTicks);
  const mag = Math.pow(10, Math.floor(Math.log10(Math.max(0.01, rough))));
  const norm = rough / mag;
  if (norm <= 1.2) return 1 * mag;
  if (norm <= 2.2) return 2 * mag;
  if (norm <= 5.5) return 5 * mag;
  return 10 * mag;
}

function snapOfficialScale(dataW: number, dataH: number): number {
  const padding = 1.35;
  const scaleW = (dataW * padding) / (0.42 * 0.51);
  const scaleH = (dataH * padding) / (0.297 * 0.9);
  const rawScale = Math.max(scaleW, scaleH, 250);
  const power = Math.pow(10, Math.floor(Math.log10(rawScale)));
  const norm = rawScale / power;
  const snap = norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 2.5 ? 2.5 : norm <= 5 ? 5 : 10;
  return Math.round(snap * power);
}

function formatBearingDMS(dx: number, dy: number): string {
  const angleDeg = (Math.atan2(Math.abs(dx), Math.abs(dy)) * 180) / Math.PI;
  const d = Math.floor(angleDeg);
  const mFloat = (angleDeg - d) * 60;
  const m = Math.floor(mFloat);
  const s = (mFloat - m) * 60;
  const ns = dy >= 0 ? 'N' : 'S';
  const ew = dx >= 0 ? 'E' : 'W';
  return `${ns} ${String(d).padStart(2, '0')}°${String(m).padStart(2, '0')}'${s.toFixed(1)}" ${ew}`;
}

function loadTileImage(url: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    const timer = setTimeout(() => resolve(null), 6500);
    img.onload = () => {
      clearTimeout(timer);
      resolve(img);
    };
    img.onerror = () => {
      clearTimeout(timer);
      resolve(null);
    };
    img.src = url;
  });
}

function getTileUrl(provider: SatProvider, z: number, tx: number, ty: number): string {
  if (provider === 'esri') {
    return `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${z}/${ty}/${tx}`;
  }
  const host = (tx + ty) & 3;
  return `https://mt${host}.google.com/vt/lyrs=s&hl=es&x=${tx}&y=${ty}&z=${z}`;
}

async function renderSatelliteMosaicDataUrl(
  viewMinE: number,
  viewMaxE: number,
  viewMinN: number,
  viewMaxN: number,
  huso: number,
  direction: string,
  satOffset: { dE: number; dN: number },
  provider: SatProvider,
  canvasW = 1400,
  canvasH = 1800,
): Promise<string | null> {
  const offE = satOffset.dE || 0;
  const offN = satOffset.dN || 0;

  // MapViewer aplica satOffset (dE, dN) directamente en EPSG:3857 (metros Web Mercator)
  const rawTL = utmToWebMercator(viewMinE, viewMaxN, huso, direction);
  const rawTR = utmToWebMercator(viewMaxE, viewMaxN, huso, direction);
  const rawBL = utmToWebMercator(viewMinE, viewMinN, huso, direction);
  const rawBR = utmToWebMercator(viewMaxE, viewMinN, huso, direction);

  const mTL: [number, number] = [rawTL[0] - offE, rawTL[1] - offN];
  const mTR: [number, number] = [rawTR[0] - offE, rawTR[1] - offN];
  const mBL: [number, number] = [rawBL[0] - offE, rawBL[1] - offN];
  const mBR: [number, number] = [rawBR[0] - offE, rawBR[1] - offN];

  const minMX = Math.min(mTL[0], mTR[0], mBL[0], mBR[0]);
  const maxMX = Math.max(mTL[0], mTR[0], mBL[0], mBR[0]);
  const minMY = Math.min(mTL[1], mTR[1], mBL[1], mBR[1]);
  const maxMY = Math.max(mTL[1], mTR[1], mBL[1], mBR[1]);

  const spanMX = Math.max(10, maxMX - minMX);
  const rawZoom = Math.log2((2 * MERCATOR_HALF_WORLD * (canvasW / 256)) / spanMX);
  const maxProviderZoom = provider === 'esri' ? 18 : 19;
  let z = Math.max(11, Math.min(maxProviderZoom, Math.ceil(rawZoom)));

  let nTiles = Math.pow(2, z);
  let tileWorldSpan = (2 * MERCATOR_HALF_WORLD) / nTiles;
  let txMin = Math.max(0, Math.floor((minMX + MERCATOR_HALF_WORLD) / tileWorldSpan));
  let txMax = Math.min(nTiles - 1, Math.floor((maxMX + MERCATOR_HALF_WORLD) / tileWorldSpan));
  let tyMin = Math.max(0, Math.floor((MERCATOR_HALF_WORLD - maxMY) / tileWorldSpan));
  let tyMax = Math.min(nTiles - 1, Math.floor((MERCATOR_HALF_WORLD - minMY) / tileWorldSpan));

  while ((txMax - txMin + 1) * (tyMax - tyMin + 1) > 64 && z > 10) {
    z -= 1;
    nTiles = Math.pow(2, z);
    tileWorldSpan = (2 * MERCATOR_HALF_WORLD) / nTiles;
    txMin = Math.max(0, Math.floor((minMX + MERCATOR_HALF_WORLD) / tileWorldSpan));
    txMax = Math.min(nTiles - 1, Math.floor((maxMX + MERCATOR_HALF_WORLD) / tileWorldSpan));
    tyMin = Math.max(0, Math.floor((MERCATOR_HALF_WORLD - maxMY) / tileWorldSpan));
    tyMax = Math.min(nTiles - 1, Math.floor((MERCATOR_HALF_WORLD - minMY) / tileWorldSpan));
  }

  if ((txMax - txMin + 1) * (tyMax - tyMin + 1) > 64) return null;

  const tileTasks: Array<{ tx: number; ty: number; url: string }> = [];
  for (let ty = tyMin; ty <= tyMax; ty++) {
    for (let tx = txMin; tx <= txMax; tx++) {
      tileTasks.push({ tx, ty, url: getTileUrl(provider, z, tx, ty) });
    }
  }

  const imgs = await Promise.all(tileTasks.map((t) => loadTileImage(t.url)));
  if (imgs.every((i) => !i)) return null;

  const canvas = document.createElement('canvas');
  canvas.width = canvasW;
  canvas.height = canvasH;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.fillStyle = '#0f172a';
  ctx.fillRect(0, 0, canvasW, canvasH);

  const dx1 = mTR[0] - mTL[0];
  const dy1 = mTR[1] - mTL[1];
  const dx2 = mBL[0] - mTL[0];
  const dy2 = mBL[1] - mTL[1];
  const det = dx1 * dy2 - dx2 * dy1;
  if (Math.abs(det) < 1e-6) return null;

  const inv00 = (dy2 / det) * canvasW;
  const inv01 = (-dx2 / det) * canvasW;
  const inv10 = (-dy1 / det) * canvasH;
  const inv11 = (dx1 / det) * canvasH;
  const txOff = -(inv00 * mTL[0] + inv01 * mTL[1]);
  const tyOff = -(inv10 * mTL[0] + inv11 * mTL[1]);

  ctx.save();
  ctx.setTransform(inv00, inv10, inv01, inv11, txOff, tyOff);

  tileTasks.forEach((task, idx) => {
    const img = imgs[idx];
    if (!img) return;
    const tileMinMX = -MERCATOR_HALF_WORLD + task.tx * tileWorldSpan;
    const tileMaxMY = MERCATOR_HALF_WORLD - task.ty * tileWorldSpan;
    // Invertir localmente el eje Y positivo para no pasar altura negativa a drawImage
    ctx.save();
    ctx.translate(tileMinMX, tileMaxMY);
    ctx.scale(1, -1);
    ctx.drawImage(img, 0, 0, 256, 256, 0, 0, tileWorldSpan, tileWorldSpan);
    ctx.restore();
  });

  ctx.restore();

  // Velo sutil de contraste para legibilidad de cotas blancas/amarillas sobre ortofoto
  ctx.fillStyle = 'rgba(15, 23, 42, 0.14)';
  ctx.fillRect(0, 0, canvasW, canvasH);

  try {
    return canvas.toDataURL('image/jpeg', 0.88);
  } catch {
    return null;
  }
}

interface ConstructionRow {
  lado: string;
  est: string;
  pv: string;
  rumbo: string;
  dist: string;
  vert: string;
  norte: string;
  este: string;
  z: string;
}

export default function ContourPrintModal() {
  const printModalParcelId = useContourStore((s) => s.printModalParcelId);
  const contoursByParcelId = useContourStore((s) => s.contoursByParcelId);
  const loadingParcelIds = useContourStore((s) => s.loadingParcelIds);
  const setParcelInterval = useContourStore((s) => s.setParcelInterval);
  const setGridSpacing = useContourStore((s) => s.setGridSpacing);
  const recalculateParcelContours = useContourStore((s) => s.recalculateParcelContours);
  const showIntermediateLabels = useContourStore((s) => s.showIntermediateLabels);
  const toggleIntermediateLabels = useContourStore((s) => s.toggleIntermediateLabels);
  const closePrintModal = useContourStore((s) => s.closePrintModal);
  const satOffset = useContourStore((s) => s.satOffset);

  const savedParcels = useAppStore((s) => s.savedParcels);
  const projectMeta = useAppStore((s) => s.projectMeta);
  const defaultHuso = useAppStore((s) => s.huso);
  const defaultDirection = useAppStore((s) => s.direction);
  const routine = useAppStore((s) => s.routine);
  const method = useAppStore((s) => s.method);
  const user = useAppStore((s) => s.user);

  const effectiveDirection =
    routine === 'ploteo' || method === 'rigida02' ? 'canoa_regven' : defaultDirection;

  const isDemo = Boolean(user?.rol) && isDemoRole(user?.rol);
  const canPrint = user ? hasPermission(user.rol, 'print_view', user?.roleConfig?.capabilities) : true;
  const canExportPdf = user ? hasPermission(user.rol, 'export_pdf', user?.roleConfig?.capabilities) : true;
  const canExportDxf = user ? hasPermission(user.rol, 'export_dxf', user?.roleConfig?.capabilities) : true;

  const [mounted, setMounted] = useState(false);
  const [theme, setTheme] = useState<SheetTheme>('cad');
  const [satProvider, setSatProvider] = useState<SatProvider>('google');
  const [includeContours, setIncludeContours] = useState(true);
  const [showVertexZ, setShowVertexZ] = useState(true);
  const [showDemGrid, setShowDemGrid] = useState(true);
  const [gridStepOverride, setGridStepOverride] = useState<GridStepChoice>('auto');
  const [satDataUrl, setSatDataUrl] = useState<string | null>(null);
  const [loadingSat, setLoadingSat] = useState(false);
  const [exportingPdf, setExportingPdf] = useState(false);
  const [exportingDxf, setExportingDxf] = useState(false);
  const [cadSvgPages, setCadSvgPages] = useState<string[]>([]);
  const [cadMapViewport, setCadMapViewport] = useState<CadMapViewport | null>(null);
  const [loadingCadPreview, setLoadingCadPreview] = useState(false);
  const [cadPreviewError, setCadPreviewError] = useState<string | null>(null);
  const [cadReloadNonce, setCadReloadNonce] = useState(0);

  useEffect(() => {
    setMounted(true);
  }, []);

  const parcelMeta: Parcel | undefined = useMemo(
    () => (printModalParcelId ? savedParcels.find((p) => p.id === printModalParcelId) : undefined),
    [printModalParcelId, savedParcels]
  );

  const cachedContourData: ParcelContourData | null = printModalParcelId
    ? contoursByParcelId[printModalParcelId] ?? null
    : null;

  const isComputingContours = Boolean(printModalParcelId && loadingParcelIds.includes(printModalParcelId));

  // Al abrir el modal para una parcela nueva: activar curvas si ya están calculadas o dejar en modo mensura si no
  useEffect(() => {
    if (!printModalParcelId) return;
    setIncludeContours(Boolean(contoursByParcelId[printModalParcelId]?.contours?.length));
  }, [printModalParcelId]);

  // Geometría base normalizada (funciona tanto con contourData como con parcelMeta sin curvas)
  const basePlan = useMemo(() => {
    if (!printModalParcelId) return null;

    if (cachedContourData) {
      const [pMinE, pMinN, pMaxE, pMaxN] = cachedContourData.bboxUTM;
      const w = Math.max(10, pMaxE - pMinE);
      const h = Math.max(10, pMaxN - pMinN);
      return {
        parcelId: cachedContourData.parcelId,
        parcelName: cachedContourData.parcelName,
        huso: cachedContourData.huso,
        direction: cachedContourData.direction,
        vertices: cachedContourData.vertices,
        polygonUTM: cachedContourData.polygonUTM,
        bboxUTM: cachedContourData.bboxUTM,
        areaM2: cachedContourData.areaM2,
        areaHa: cachedContourData.areaHa,
        perimeterM: cachedContourData.perimeterM,
        printScale: snapOfficialScale(w, h),
      };
    }

    if (!parcelMeta || !parcelMeta.puntos || parcelMeta.puntos.length < 3) return null;
    const { vertices, huso, direction } = extractParcelVertices(
      parcelMeta,
      defaultHuso,
      effectiveDirection
    );
    if (vertices.length < 3) return null;
    const polygonUTM: [number, number][] = vertices.map((v) => [v.este, v.norte]);
    const surf = calculatePolygonSurface(polygonUTM);
    const es = vertices.map((v) => v.este);
    const ns = vertices.map((v) => v.norte);
    const pMinE = Math.min(...es);
    const pMaxE = Math.max(...es);
    const pMinN = Math.min(...ns);
    const pMaxN = Math.max(...ns);
    const w = Math.max(10, pMaxE - pMinE);
    const h = Math.max(10, pMaxN - pMinN);

    return {
      parcelId: parcelMeta.id,
      parcelName: parcelMeta.nombre || 'PARCELA',
      huso: normalizeHuso(huso, 19),
      direction,
      vertices,
      polygonUTM,
      bboxUTM: [pMinE, pMinN, pMaxE, pMaxN] as [number, number, number, number],
      areaM2: surf.areaM2 > 0 ? surf.areaM2 : Number(parcelMeta.area) || 0,
      areaHa: (surf.areaM2 > 0 ? surf.areaM2 : Number(parcelMeta.area) || 0) / 10000,
      perimeterM: surf.perimeterM > 0 ? surf.perimeterM : Number(parcelMeta.perim) || 0,
      printScale: snapOfficialScale(w, h),
    };
  }, [printModalParcelId, cachedContourData, parcelMeta, defaultHuso, effectiveDirection]);

  const data = includeContours ? cachedContourData : null;
  const hasContours = Boolean(data && data.contours.length > 0);

  // Ventana UTM isométrica exacta dentro del SVG izquierdo (49% de lámina A3)
  const viewport = useMemo(() => {
    if (!basePlan) return null;
    const [pMinE, pMinN, pMaxE, pMaxN] = basePlan.bboxUTM;
    const rawW = Math.max(10, pMaxE - pMinE);
    const rawH = Math.max(10, pMaxN - pMinN);

    const padFactor = 1.28;
    const targetW = rawW * padFactor;
    const targetH = rawH * padFactor;

    const scale = Math.min(DRAW_W / targetW, DRAW_H / targetH);
    const viewSpanE = DRAW_W / scale;
    const viewSpanN = DRAW_H / scale;

    const cE = (pMinE + pMaxE) * 0.5;
    const cN = (pMinN + pMaxN) * 0.5;
    // Desplazar ligeramente hacia arriba el centro para dejar libre la zona inferior izquierda (Cuadro de Datos + Escala)
    const offsetCenterN = cN - viewSpanN * 0.04;

    const viewMinE = cE - viewSpanE * 0.5;
    const viewMaxE = cE + viewSpanE * 0.5;
    const viewMinN = offsetCenterN - viewSpanN * 0.5;
    const viewMaxN = offsetCenterN + viewSpanN * 0.5;

    const toSvg = (e: number, n: number): [number, number] => [
      FRAME_PAD_L + (e - viewMinE) * scale,
      FRAME_PAD_T + (viewMaxN - n) * scale,
    ];

    const desiredBarMeters = 135 / scale;
    const barMeters = pickNiceStep(desiredBarMeters, 1);
    const barPx = barMeters * scale;

    return {
      viewMinE,
      viewMaxE,
      viewMinN,
      viewMaxN,
      viewSpanE,
      viewSpanN,
      scale,
      toSvg,
      barMeters,
      barPx,
    };
  }, [basePlan]);

  // Grilla UTM independiente (coordenadas solo arriba e izquierda, sin interferir con el cuadro inferior izquierdo)
  const utmGrid = useMemo(() => {
    if (!viewport) return null;
    const autoStep = pickNiceStep(Math.max(viewport.viewSpanE, viewport.viewSpanN), 4);
    const gridStep = gridStepOverride === 'auto' ? autoStep : gridStepOverride;

    const firstE = Math.ceil(viewport.viewMinE / gridStep) * gridStep;
    const gridEs: number[] = [];
    for (let e = firstE; e <= viewport.viewMaxE && gridEs.length < 48; e += gridStep) {
      gridEs.push(e);
    }

    const firstN = Math.ceil(viewport.viewMinN / gridStep) * gridStep;
    const gridNs: number[] = [];
    for (let n = firstN; n <= viewport.viewMaxN && gridNs.length < 48; n += gridStep) {
      gridNs.push(n);
    }

    return { gridStep, autoStep, gridEs, gridNs };
  }, [viewport, gridStepOverride]);

  // Descargar mosaico satelital únicamente cuando theme === 'satellite' usando límites UTM exactos de render.py
  useEffect(() => {
    if (!printModalParcelId || !basePlan || theme !== 'satellite' || !cadMapViewport) {
      setSatDataUrl(null);
      setLoadingSat(false);
      return;
    }

    const spanE = Math.max(1, cadMapViewport.maxE - cadMapViewport.minE);
    const spanN = Math.max(1, cadMapViewport.maxN - cadMapViewport.minN);
    const canvasW = 1400;
    const canvasH = Math.max(600, Math.min(2200, Math.round(canvasW * (spanN / spanE))));

    let cancelled = false;
    setLoadingSat(true);

    (async () => {
      let url = await renderSatelliteMosaicDataUrl(
        cadMapViewport.minE,
        cadMapViewport.maxE,
        cadMapViewport.minN,
        cadMapViewport.maxN,
        basePlan.huso,
        basePlan.direction,
        satOffset,
        satProvider,
        canvasW,
        canvasH,
      );

      if (!url && !cancelled) {
        const fallbackProvider: SatProvider = satProvider === 'google' ? 'esri' : 'google';
        url = await renderSatelliteMosaicDataUrl(
          cadMapViewport.minE,
          cadMapViewport.maxE,
          cadMapViewport.minN,
          cadMapViewport.maxN,
          basePlan.huso,
          basePlan.direction,
          satOffset,
          fallbackProvider,
          canvasW,
          canvasH,
        );
      }

      if (!cancelled) {
        setSatDataUrl(url);
        setLoadingSat(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [printModalParcelId, basePlan, theme, cadMapViewport, satProvider, satOffset]);

  // Filas completas del Cuadro de Construcción Catastral (EST-PV, Rumbo, Distancia, Vert, N, E, Z)
  const constructionRows: ConstructionRow[] = useMemo(() => {
    if (!basePlan) return [];
    const verts = basePlan.vertices;
    const n = verts.length;
    return verts.map((p1, idx) => {
      const p2 = verts[(idx + 1) % n];
      const dx = p2.este - p1.este;
      const dy = p2.norte - p1.norte;
      const dist = Math.hypot(dx, dy);
      return {
        lado: `${p1.id}-${p2.id}`,
        est: p1.id,
        pv: p2.id,
        rumbo: formatBearingDMS(dx, dy),
        dist: dist.toFixed(2),
        vert: p1.id,
        norte: p1.norte.toFixed(3),
        este: p1.este.toFixed(3),
        z: Number.isFinite(p1.z) ? p1.z.toFixed(2) : '-',
      };
    });
  }, [basePlan]);

  // Cotas de distancia sobre los segmentos exteriores de la poligonal
  const edgeCotas = useMemo(() => {
    if (!basePlan || !viewport) return [];
    const verts = basePlan.vertices;
    const n = verts.length;
    let signedA = 0;
    for (let i = 0; i < n; i++) {
      const p1 = verts[i];
      const p2 = verts[(i + 1) % n];
      signedA += p1.este * p2.norte - p2.este * p1.norte;
    }
    const isCcw = signedA > 0;
    return verts.map((p1, idx) => {
      const p2 = verts[(idx + 1) % n];
      const [x1, y1] = viewport.toSvg(p1.este, p1.norte);
      const [x2, y2] = viewport.toSvg(p2.este, p2.norte);
      const dx = x2 - x1;
      const dy = y2 - y1;
      const lenPx = Math.hypot(dx, dy);
      const distM = Math.hypot(p2.este - p1.este, p2.norte - p1.norte);
      // Normal exterior en coordenadas SVG (Y invertido)
      const ux = dx / Math.max(lenPx, 1);
      const uy = dy / Math.max(lenPx, 1);
      // En pantalla Y baja; si UTM es CCW, interior está a la izq en UTM = en pantalla (uy, -ux) está afuera
      const nx = isCcw ? -uy : uy;
      const ny = isCcw ? ux : -ux;
      let deg = (Math.atan2(dy, dx) * 180) / Math.PI;
      if (deg > 90) deg -= 180;
      if (deg < -90) deg += 180;
      return {
        idx,
        mx: (x1 + x2) * 0.5 + nx * 10,
        my: (y1 + y2) * 0.5 + ny * 10,
        deg,
        lenPx,
        text: distM.toFixed(2),
      };
    });
  }, [basePlan, viewport]);

  // Croquis vectorial 1:5000 (Cuerpo Derecho — Plano de Ubicación Local)
  const croquisPoints = useMemo(() => {
    if (!basePlan) return '';
    const verts = basePlan.vertices;
    const es = verts.map((v) => v.este);
    const ns = verts.map((v) => v.norte);
    const minE = Math.min(...es);
    const maxE = Math.max(...es);
    const minN = Math.min(...ns);
    const maxN = Math.max(...ns);
    const span = Math.max(10, maxE - minE, maxN - minN);
    const cE = (minE + maxE) * 0.5;
    const cN = (minN + maxN) * 0.5;
    const boxSize = 84;
    const scale = (boxSize * 0.68) / span;
    return verts
      .map((v) => {
        const x = 50 + (v.este - cE) * scale;
        const y = 50 - (v.norte - cN) * scale;
        return `${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(' ');
  }, [basePlan]);

  const handleToggleContours = useCallback(async () => {
    if (!basePlan) return;
    if (!includeContours) {
      setIncludeContours(true);
      if (!cachedContourData && parcelMeta && !isComputingContours) {
        await recalculateParcelContours(parcelMeta, defaultHuso, effectiveDirection);
      }
    } else {
      setIncludeContours(false);
    }
  }, [basePlan, includeContours, cachedContourData, parcelMeta, isComputingContours, recalculateParcelContours, defaultHuso, effectiveDirection]);

  const handlePrint = useCallback(() => {
    if (isDemo || !canPrint) {
      toast.error('Impresión deshabilitada en Modo DEMO.');
      return;
    }
    if (loadingCadPreview || cadSvgPages.length === 0) {
      toast.error('Espera a que cargue la vista previa CAD oficial antes de imprimir.');
      return;
    }
    if (theme === 'satellite' && loadingSat) {
      toast.error('Espera a que termine de cargar la ortofoto satelital.');
      return;
    }
    window.print();
  }, [isDemo, canPrint, loadingCadPreview, cadSvgPages.length, theme, loadingSat]);

  const buildCadParcelObject = useCallback((): Parcel | null => {
    if (!basePlan) return null;
    return (
      parcelMeta ?? {
        id: basePlan.parcelId,
        nombre: basePlan.parcelName,
        fecha: new Date().toLocaleDateString('es-VE'),
        area: basePlan.areaM2,
        perim: basePlan.perimeterM,
        ha: basePlan.areaHa,
        geometryType: 'cerrada',
        puntos: basePlan.vertices.map((v) => ({
          id: v.id,
          ok: true,
          direction: basePlan.direction as any,
          input: { id: v.id, este: v.este, norte: v.norte, alt: v.z },
          result: { este: v.este, norte: v.norte, lat: v.lat, lng: v.lng, cota_regven: v.z, huso: basePlan.huso },
        })),
      }
    );
  }, [basePlan, parcelMeta]);

  // Cargar vista previa SVG oficial directamente desde el motor CAD (render.py + dxf_to_pdf.py)
  // tanto en Modo Plano CAD como en Modo Ortofoto Satelital
  useEffect(() => {
    if (!mounted || !printModalParcelId || !basePlan) {
      return;
    }
    const parcelObj = buildCadParcelObject();
    if (!parcelObj || !parcelObj.puntos || parcelObj.puntos.length < 2) {
      return;
    }

    const controller = new AbortController();
    let active = true;

    async function loadCadSvgPreview() {
      setLoadingCadPreview(true);
      setCadPreviewError(null);
      try {
        const rawParcelName = parcelObj!.nombre ? String(parcelObj!.nombre).trim() : 'Parcela';
        const sanitized = rawParcelName
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '')
          .replace(/[^\x20-\x7E]/g, '')
          .replace(/[^a-zA-Z0-9.,:/()#°'" -]/g, '')
          .trim() || rawParcelName;
        const pAny = parcelObj as any;

        const res = await fetch('/api/cad-layout', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          signal: controller.signal,
          body: JSON.stringify({
            points: parcelObj!.puntos,
            dxfScaleFactor: DXF_SCALE_FACTOR,
            dxfOffsetX: DXF_OFFSET_X,
            dxfOffsetY: DXF_OFFSET_Y,
            geometryType: parcelObj!.geometryType || 'cerrada',
            includeSatellite: false,
            satelliteOverlay: theme === 'satellite',
            includeSvg: true,
            contoursData:
              hasContours && data
                ? buildContoursPayload(data, { showDemGrid, showIntermediateLabels })
                : undefined,
            metadata: {
              includeSatellite: false,
              projectName: encodeURIComponent(sanitized),
              areaDoc: parcelObj!.area,
              fecha: parcelObj!.fecha,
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
            },
          }),
        });

        if (!res.ok) {
          const errData = await res.json().catch(() => ({}));
          throw new Error(errData.error || errData.message || `Error HTTP ${res.status}`);
        }

        const payload = await res.json();
        const urls: string[] =
          Array.isArray(payload.svgUrls) && payload.svgUrls.length > 0
            ? payload.svgUrls
            : payload.svgUrl
              ? [payload.svgUrl]
              : [];

        if (payload.status !== 'success' || urls.length === 0) {
          throw new Error('El motor CAD no devolvió las páginas SVG oficiales.');
        }

        const svgs = await Promise.all(
          urls.map(async (u) => {
            const sep = u.includes('?') ? '&' : '?';
            const r = await fetch(`${u}${sep}t=${Date.now()}`, {
              credentials: 'include',
              cache: 'no-store',
              signal: controller.signal,
            });
            if (!r.ok) {
              throw new Error(`No se pudo descargar vista previa SVG (${r.status})`);
            }
            const rawSvg = await r.text();
            return rawSvg.replace(/<script[\s\S]*?<\/script>/gi, '');
          }),
        );

        if (active) {
          setCadMapViewport(payload.mapViewport || null);
          setCadSvgPages(svgs);
        }
      } catch (err: any) {
        if (err?.name === 'AbortError' || !active) return;
        console.error('[CAD Preview Error]', err);
        setCadSvgPages([]);
        setCadPreviewError(err?.message || 'Error al generar vista previa CAD oficial.');
      } finally {
        if (active) {
          setLoadingCadPreview(false);
        }
      }
    }

    loadCadSvgPreview();
    return () => {
      active = false;
      controller.abort();
    };
  }, [
    mounted,
    printModalParcelId,
    basePlan,
    theme,
    buildCadParcelObject,
    hasContours,
    data,
    showDemGrid,
    showIntermediateLabels,
    cadReloadNonce,
  ]);

  // En Modo Ortofoto Satelital, inyectar el mosaico georreferenciado + fondos blancos para cuadro/escala bajo el SVG de Hoja 1
  const displaySvgPages = useMemo(() => {
    if (theme !== 'satellite' || cadSvgPages.length === 0 || !cadMapViewport || !satDataUrl) {
      return cadSvgPages;
    }
    const page1Svg = cadSvgPages[0];
    const vbMatch = page1Svg.match(/viewBox="0\s+0\s+(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)"/i);
    const vbW = vbMatch ? Number(vbMatch[1]) : 1000000;
    const vbH = vbMatch ? Number(vbMatch[2]) : 707143;

    const rx = (cadMapViewport.fracX * vbW).toFixed(2);
    const ry = (cadMapViewport.fracY * vbH).toFixed(2);
    const rw = (cadMapViewport.fracW * vbW).toFixed(2);
    const rh = (cadMapViewport.fracH * vbH).toFixed(2);

    const rectMarkup = (box?: CadViewportBox | null) =>
      box
        ? `<rect x="${(box.fracX * vbW).toFixed(2)}" y="${(box.fracY * vbH).toFixed(2)}" width="${(box.fracW * vbW).toFixed(2)}" height="${(box.fracH * vbH).toFixed(2)}" fill="#ffffff" />`
        : '';

    const underlay =
      `<rect x="0" y="0" width="${vbW}" height="${vbH}" fill="#ffffff" />` +
      `<image href="${satDataUrl}" x="${rx}" y="${ry}" width="${rw}" height="${rh}" preserveAspectRatio="none" />` +
      rectMarkup(cadMapViewport.infoBox) +
      rectMarkup(cadMapViewport.scaleBarBox);

    const injectedPage1 = page1Svg.includes('</defs>')
      ? page1Svg.replace('</defs>', `</defs>${underlay}`)
      : page1Svg.replace(/<svg([^>]*)>/i, `<svg$1>${underlay}`);

    return [injectedPage1, ...cadSvgPages.slice(1)];
  }, [theme, cadSvgPages, cadMapViewport, satDataUrl]);

  const handleDownloadPdf = useCallback(async () => {
    if (!basePlan) return;
    if (isDemo || !canExportPdf) {
      toast.error('La exportación PDF está bloqueada para su rol.');
      return;
    }
    if (theme === 'satellite' && loadingSat) {
      toast.error('Espera a que termine de cargar la ortofoto satelital.');
      return;
    }

    const parcelObj = buildCadParcelObject();
    if (!parcelObj) return;

    setExportingPdf(true);
    try {
      await exportParcelToPDF(
        parcelObj,
        hasContours ? data : null,
        {
          includeContours: hasContours,
          showDemGrid,
          showIntermediateLabels,
        },
        undefined,
        theme === 'satellite' && satDataUrl
          ? { satelliteOverlay: true, satelliteImageDataUrl: satDataUrl }
          : undefined,
      );
    } finally {
      setExportingPdf(false);
    }
  }, [
    basePlan,
    isDemo,
    canExportPdf,
    theme,
    loadingSat,
    satDataUrl,
    buildCadParcelObject,
    data,
    hasContours,
    showDemGrid,
    showIntermediateLabels,
  ]);

  const handleDownloadDxf = useCallback(async () => {
    if (!basePlan) return;
    if (isDemo || !canExportDxf) {
      toast.error('Exportación DXF oficial deshabilitada para su rol.');
      return;
    }
    const parcelObj = buildCadParcelObject();
    if (!parcelObj) return;

    setExportingDxf(true);
    try {
      await exportParcelToDXF(parcelObj, hasContours ? data : null, {
        includeContours: hasContours,
        showDemGrid,
        showIntermediateLabels,
      });
    } finally {
      setExportingDxf(false);
    }
  }, [basePlan, buildCadParcelObject, data, hasContours, showDemGrid, showIntermediateLabels, isDemo, canExportDxf]);

  if (!mounted || !printModalParcelId || !basePlan || !viewport) return null;

  const isSat = theme === 'satellite';
  const datumLabel = isCanoaOutputDirection(basePlan.direction)
    ? `PSAD-56 / LA CANOA (EPSG:248${basePlan.huso})`
    : `REGVEN SIRGAS GRS80 (EPSG:220${basePlan.huso - 17})`;
  const datumShort = isCanoaOutputDirection(basePlan.direction)
    ? `LA CANOA PSAD56 / UTM ${basePlan.huso}N`
    : `REGVEN (SIRGAS) / UTM ${basePlan.huso}N`;

  const polyPointsAttr = basePlan.polygonUTM
    .map(([e, n]) => {
      const [sx, sy] = viewport.toSvg(e, n);
      return `${sx.toFixed(1)},${sy.toFixed(1)}`;
    })
    .join(' ');

  const areaM2 = basePlan.areaM2;
  const areaHa = basePlan.areaHa;
  const perimM = basePlan.perimeterM;
  const areaDocM2 = Number(parcelMeta?.area) > 0 ? Number(parcelMeta?.area) : areaM2;
  const puntoApoyo: UTMVertex = basePlan.vertices[0];

  // Reglas de 3 niveles para el Cuadro de Construcción (paridad exacta con cad_geometry.py)
  const totalVerts = constructionRows.length;
  const level = totalVerts <= 15 ? 1 : totalVerts <= 38 ? 2 : 3;
  const maxMainRows = hasContours ? 30 : 35;
  const mainRows = level === 3 ? constructionRows.slice(0, maxMainRows) : constructionRows;
  const annexRows = level === 3 ? constructionRows.slice(maxMainRows) : [];
  const annexChunks: ConstructionRow[][] = [];
  for (let i = 0; i < annexRows.length; i += 45) {
    annexChunks.push(annexRows.slice(i, i + 45));
  }

  const activeGridStep =
    utmGrid?.gridStep ?? pickNiceStep(Math.max(viewport.viewSpanE, viewport.viewSpanN), 4);
  const activeGridEs = utmGrid?.gridEs ?? [];
  const activeGridNs = utmGrid?.gridNs ?? [];
  const clippedGridLines = data?.clippedGridLinesUTM ?? [];
  const interiorNodes = data?.interiorGridNodes ?? [];
  const demGridStepMeters = data?.gridSpacingMeters ?? data?.gridSpacingE ?? 10;
  const minCellSvgPx = data
    ? Math.min((data.gridSpacingE ?? 10) * viewport.scale, (data.gridSpacingN ?? 10) * viewport.scale)
    : 30;
  const nodeLabelStride =
    interiorNodes.length > 130 || minCellSvgPx < 24
      ? Math.max(2, Math.ceil(Math.sqrt(Math.max(1, interiorNodes.length) / 95)))
      : 1;

  const pMetaAny = parcelMeta as any;
  const estado = (pMetaAny?.estado || '').toUpperCase();
  const municipio = (pMetaAny?.municipio || '').toUpperCase();
  const parroquia = (pMetaAny?.parroquia || '').toUpperCase();
  const propietario = (pMetaAny?.propietario || '').toUpperCase();
  const rif = (pMetaAny?.rif || '').toUpperCase();
  const domicilio = (pMetaAny?.domicilio || '').toUpperCase();
  const profesional = (pMetaAny?.profesional || '').toUpperCase();
  const civ = (pMetaAny?.civ || '').toUpperCase();
  const zona = (pMetaAny?.zona || '').toUpperCase();
  const seccion = (pMetaAny?.seccion || '').toUpperCase();
  const cedulaCat = (pMetaAny?.cedulaCat || '').toUpperCase();
  const observacionesRaw = (pMetaAny?.observaciones || '').toUpperCase();
  const observacionesText =
    observacionesRaw ||
    (hasContours
      ? 'LEVANTAMIENTO PLANIALTIMETRICO REGVEN-SIRGAS UTM. DATUM VERTICAL: MAREOGRAFO DE LA GUAIRA. LEY DE GEOGRAFIA, CARTOGRAFIA Y CATASTRO NACIONAL (G.O. 37.002).'
      : 'LEVANTAMIENTO PLANIMETRICO REGVEN-SIRGAS UTM SEGUN LEY DE GEOGRAFIA, CARTOGRAFIA Y CATASTRO NACIONAL (G.O. 37.002).');

  const regText =
    estado && municipio
      ? `OFICINA SUBALTERNA DE REGISTRO DEL MUNICIPIO ${municipio} DEL ESTADO ${estado}, BAJO EL NRO. ____, FOLIOS ____ AL ___, PROTOCOLO: ________, TRIMESTRE ______, ANO: ______`
      : 'OFICINA SUBALTERNA DE REGISTRO DEL MUNICIPIO ________ DEL ESTADO ________, BAJO EL NRO. ____, FOLIOS ____ AL ___, PROTOCOLO: ________, TRIMESTRE ______, ANO: ______';

  const modalContent = (
    <div
      id="contour-print-overlay"
      className="fixed inset-0 z-[200] bg-slate-950/90 backdrop-blur-md flex flex-col overflow-hidden print:static print:bg-white print:p-0 print:overflow-visible"
    >
      <style
        dangerouslySetInnerHTML={{
          __html: `
            .cad-svg-preview svg {
              width: 100% !important;
              height: 100% !important;
              display: block !important;
              background: #ffffff !important;
            }
            @media print {
              @page {
                size: A3 landscape;
                margin: 0;
              }
              html, body {
                background: #ffffff !important;
                margin: 0 !important;
                padding: 0 !important;
                overflow: visible !important;
                height: auto !important;
                -webkit-print-color-adjust: exact !important;
                print-color-adjust: exact !important;
              }
              body > *:not(#contour-print-overlay) {
                display: none !important;
              }
              #contour-print-overlay {
                position: static !important;
                inset: auto !important;
                background: #ffffff !important;
                display: block !important;
                width: 100% !important;
                height: auto !important;
                overflow: visible !important;
              }
              #contour-print-sheet,
              #contour-print-annex,
              .cad-print-page {
                width: 100% !important;
                max-width: none !important;
                min-width: 0 !important;
                height: auto !important;
                border: none !important;
                padding: 0 !important;
                box-shadow: none !important;
                margin: 0 !important;
                page-break-after: always;
                break-after: page;
              }
              #contour-print-annex:last-child,
              #contour-print-sheet:last-child,
              .cad-print-page:last-child {
                page-break-after: auto;
                break-after: auto;
              }
            }
          `,
        }}
      />

      {/* ── Barra Superior de Controles Unificados ─────────────────────────────── */}
      <div className="shrink-0 bg-slate-900 border-b border-slate-800 px-3 py-2 flex flex-wrap items-center justify-between gap-2 print:hidden">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-8 h-8 rounded-xl bg-amber-500/15 border border-amber-500/30 flex items-center justify-center text-amber-400 shrink-0">
            <Mountain className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <h2 className="text-xs sm:text-sm font-bold text-white uppercase tracking-wider truncate">
              Plano Único Oficial (IGVSB A3) · {basePlan.parcelName}
            </h2>
            <p className="text-[10px] text-slate-400 font-mono truncate">
              {datumLabel} · Escala 1:{basePlan.printScale} · {totalVerts} vértices
              {hasContours ? ` · Curvas ΔZ ${data!.interval}m` : ' · Solo Mensura'}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {/* Fondo */}
          <div className="flex bg-slate-950 p-0.5 rounded-lg border border-slate-800">
            <button
              onClick={() => setTheme('cad')}
              className={cn(
                'flex items-center gap-1 px-2 py-1 rounded-md text-[10px] font-bold uppercase transition-colors',
                theme === 'cad' ? 'bg-slate-200 text-slate-950' : 'text-slate-400 hover:text-white'
              )}
            >
              <FileSpreadsheet className="w-3 h-3" />
              Blanco CAD
            </button>
            <button
              onClick={() => setTheme('satellite')}
              className={cn(
                'flex items-center gap-1 px-2 py-1 rounded-md text-[10px] font-bold uppercase transition-colors',
                theme === 'satellite' ? 'bg-emerald-500 text-slate-950' : 'text-slate-400 hover:text-white'
              )}
            >
              <Satellite className="w-3 h-3" />
              Satélite
            </button>
          </div>

          {theme === 'satellite' && (
            <div className="flex bg-slate-950 p-0.5 rounded-lg border border-slate-800">
              <button
                onClick={() => setSatProvider('google')}
                className={cn(
                  'px-2 py-1 rounded-md text-[10px] font-bold transition-colors',
                  satProvider === 'google' ? 'bg-cyan-500 text-slate-950' : 'text-slate-400 hover:text-white'
                )}
              >
                Google
              </button>
              <button
                onClick={() => setSatProvider('esri')}
                className={cn(
                  'px-2 py-1 rounded-md text-[10px] font-bold transition-colors',
                  satProvider === 'esri' ? 'bg-amber-500 text-slate-950' : 'text-slate-400 hover:text-white'
                )}
              >
                Esri
              </button>
            </div>
          )}

          {/* Activar/Desactivar Curvas de Nivel sobre el Plano Único */}
          <button
            onClick={handleToggleContours}
            disabled={isComputingContours}
            className={cn(
              'flex items-center gap-1 px-2.5 py-1 rounded-lg text-[10px] font-bold uppercase border transition-colors',
              includeContours
                ? 'bg-amber-500/20 border-amber-400 text-amber-300'
                : 'bg-slate-800 border-slate-700 text-slate-400 hover:text-white'
            )}
            title="Incluir o excluir curvas de nivel y altimetría en este plano (PDF y DXF)"
          >
            {isComputingContours ? (
              <Loader2 className="w-3 h-3 animate-spin" />
            ) : (
              <Mountain className="w-3 h-3" />
            )}
            {isComputingContours ? 'Calculando DEM...' : includeContours ? 'Con Curvas' : 'Sin Curvas'}
          </button>

          {/* Controles de Curvas cuando están activas */}
          {hasContours && data && (
            <>
              <div className="flex items-center gap-0.5 bg-slate-950 px-1.5 py-1 rounded-lg border border-slate-800">
                <span className="text-[9px] font-bold text-slate-400 uppercase mr-0.5">ΔZ:</span>
                {INTERVAL_CHOICES.map((iv) => (
                  <button
                    key={iv}
                    onClick={() => setParcelInterval(data.parcelId, iv)}
                    className={cn(
                      'px-1.5 py-0.5 rounded text-[10px] font-mono font-bold transition-colors',
                      data.interval === iv
                        ? 'bg-amber-500 text-slate-950'
                        : 'text-slate-400 hover:text-white hover:bg-slate-800'
                    )}
                  >
                    {iv}m
                  </button>
                ))}
              </div>

              <div className="flex items-center gap-1 bg-slate-950 px-2 py-1 rounded-lg border border-slate-800">
                <span className="text-[9px] font-bold text-slate-400 uppercase">Malla IGVSB:</span>
                <select
                  value={String(data.requestedGridSpacing ?? 0)}
                  onChange={(e) => setGridSpacing(Number(e.target.value), data.parcelId)}
                  className="bg-transparent text-[10px] font-mono font-bold text-emerald-300 outline-none cursor-pointer"
                >
                  {DEM_GRID_OPTIONS.map((opt) => (
                    <option key={opt.value} value={String(opt.value)} className="bg-slate-900 text-slate-200">
                      {opt.value === 0 ? `Auto (${demGridStepMeters}m)` : opt.label}
                    </option>
                  ))}
                </select>
              </div>

              <button
                onClick={toggleIntermediateLabels}
                className={cn(
                  'flex items-center gap-1 px-2 py-1 rounded-lg text-[10px] font-bold border transition-colors',
                  showIntermediateLabels
                    ? 'bg-cyan-500/20 border-cyan-400 text-cyan-300'
                    : 'bg-slate-800 border-slate-700 text-slate-400 hover:text-white'
                )}
              >
                <Tag className="w-3 h-3" />
                Cotas Int.
              </button>

              <button
                onClick={() => setShowDemGrid((v) => !v)}
                className={cn(
                  'flex items-center gap-1 px-2 py-1 rounded-lg text-[10px] font-bold border transition-colors',
                  showDemGrid
                    ? 'bg-emerald-500/20 border-emerald-400 text-emerald-300'
                    : 'bg-slate-800 border-slate-700 text-slate-400 hover:text-white'
                )}
              >
                <Grid3x3 className="w-3 h-3" />
                Malla
              </button>
            </>
          )}

          {/* Vértices & Grilla UTM */}
          <button
            onClick={() => setShowVertexZ((v) => !v)}
            className={cn(
              'px-2 py-1 rounded-lg text-[10px] font-bold border transition-colors',
              showVertexZ
                ? 'bg-emerald-500/20 border-emerald-400 text-emerald-300'
                : 'bg-slate-800 border-slate-700 text-slate-400 hover:text-white'
            )}
          >
            Vértices
          </button>

          <div className="flex items-center gap-1 bg-slate-950 px-2 py-1 rounded-lg border border-slate-800">
            <span className="text-[9px] font-bold text-slate-400 uppercase">Grilla UTM:</span>
            <select
              value={String(gridStepOverride)}
              onChange={(e) => {
                const val = e.target.value;
                setGridStepOverride(val === 'auto' ? 'auto' : (Number(val) as GridStepChoice));
              }}
              className="bg-transparent text-[10px] font-mono font-bold text-cyan-300 outline-none cursor-pointer"
            >
              <option value="auto" className="bg-slate-900 text-slate-200">
                Auto ({utmGrid?.autoStep ?? activeGridStep}m)
              </option>
              {GRID_STEP_OPTIONS.map((step) => (
                <option key={step} value={String(step)} className="bg-slate-900 text-slate-200">
                  c/{step}m
                </option>
              ))}
            </select>
          </div>

          {/* Botones de Exportación Unificados: DXF Oficial + PDF (A3) + Imprimir */}
          <button
            onClick={handleDownloadDxf}
            disabled={exportingDxf}
            className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-cyan-500/15 hover:bg-cyan-500/25 text-cyan-300 border border-cyan-500/30 text-[10px] font-extrabold uppercase tracking-wider transition-colors disabled:opacity-50"
            title="Descargar Plano Único Oficial en AutoCAD (.dxf)"
          >
            {exportingDxf ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Download className="w-3.5 h-3.5" />}
            DXF Oficial
          </button>

          <button
            onClick={handleDownloadPdf}
            disabled={exportingPdf}
            className="flex items-center gap-1 px-3 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-[10px] font-extrabold uppercase tracking-wider transition-colors shadow-lg shadow-emerald-500/20 disabled:opacity-50"
            title={
              theme === 'satellite'
                ? 'Descargar PDF A3 con fondo satelital'
                : 'Descargar PDF vectorial monocromático A3 idéntico al DXF oficial'
            }
          >
            {exportingPdf ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <FileDown className="w-3.5 h-3.5" />}
            PDF (A3)
          </button>

          <button
            onClick={handlePrint}
            className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 text-[10px] font-extrabold uppercase tracking-wider transition-colors"
          >
            <Printer className="w-3.5 h-3.5" />
            Imprimir
          </button>

          <button
            onClick={closePrintModal}
            className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white transition-colors"
            title="Cerrar vista previa"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* ── Lienzo Scrollable con Lámina A3 Oficial (y Anexo si >38 vértices) ── */}
      <div className="flex-1 overflow-auto p-3 md:p-5 flex flex-col items-center gap-6 print:p-0 print:overflow-visible print:block">
        {loadingCadPreview ? (
          <div className="w-[1380px] min-w-[1380px] h-[976px] bg-white text-slate-800 border-2 border-slate-900 shadow-2xl shrink-0 flex flex-col items-center justify-center gap-3">
            <Loader2 className="w-10 h-10 animate-spin text-emerald-600" />
            <p className="text-sm font-extrabold uppercase tracking-widest">
              {isSat
                ? 'Generando plano oficial CAD con ortofoto satelital...'
                : 'Generando plano oficial CAD monocromático (idéntico al DXF)...'}
            </p>
          </div>
        ) : cadPreviewError || displaySvgPages.length === 0 ? (
          <div className="w-[1380px] min-w-[1380px] h-[976px] bg-white text-slate-900 border-2 border-slate-900 shadow-2xl shrink-0 flex flex-col items-center justify-center gap-4 p-8 text-center">
            <AlertTriangle className="w-10 h-10 text-amber-600" />
            <div className="space-y-1 max-w-lg">
              <p className="text-sm font-black uppercase tracking-wider">
                No se pudo cargar la vista previa CAD oficial
              </p>
              <p className="text-xs font-mono text-slate-600">
                {cadPreviewError || 'Sin páginas SVG disponibles.'}
              </p>
            </div>
            <button
              onClick={() => setCadReloadNonce((n) => n + 1)}
              className="px-4 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold uppercase tracking-wider transition-colors"
            >
              Reintentar vista previa CAD
            </button>
          </div>
        ) : (
          <>
            {displaySvgPages.map((svgMarkup, idx) => (
              <div
                key={idx}
                id={idx === 0 ? 'contour-print-sheet' : 'contour-print-annex'}
                className="relative cad-print-page cad-svg-preview w-[1380px] min-w-[1380px] h-[976px] bg-white shadow-2xl shrink-0 overflow-hidden"
              >
                {idx === 0 && isSat && loadingSat && (
                  <div className="absolute top-3 right-3 z-20 flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-slate-900/85 text-amber-300 text-[10px] font-bold shadow print:hidden">
                    <Loader2 className="w-3 h-3 animate-spin" />
                    Cargando ortofoto satelital...
                  </div>
                )}
                <div
                  className="w-full h-full"
                  dangerouslySetInnerHTML={{ __html: svgMarkup }}
                />
              </div>
            ))}
          </>
        )}
      </div>
    </div>
  );

  return createPortal(modalContent, document.body);
}
