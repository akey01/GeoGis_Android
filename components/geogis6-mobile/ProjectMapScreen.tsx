'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import 'ol/ol.css';
import Map from 'ol/Map';
import View from 'ol/View';
import TileLayer from 'ol/layer/Tile';
import VectorLayer from 'ol/layer/Vector';
import VectorSource from 'ol/source/Vector';
import XYZ from 'ol/source/XYZ';
import Feature from 'ol/Feature';
import { Circle as OlCircle, LineString, Point, Polygon } from 'ol/geom';
import { fromLonLat, toLonLat } from 'ol/proj';
import { Fill, RegularShape, Stroke, Style, Text, Circle as CircleStyle } from 'ol/style';
import { boundingExtent, createEmpty, extend as extendExtent, isEmpty as isExtentEmpty } from 'ol/extent';
import { getDistance } from 'ol/sphere';
import { defaults as defaultInteractions } from 'ol/interaction';
import proj4 from 'proj4';
import {
  AlertTriangle,
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Check,
  Compass,
  Crosshair,
  FolderOpen,
  Layers,
  List,
  Magnet,
  Maximize2,
  Minus,
  Move,
  Navigation,
  Plus,
  RotateCcw,
  Ruler,
  Satellite,
  Search,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  Undo2,
  X,
} from 'lucide-react';
import {
  ensureVenezuelaProjections,
  formatCoord,
  geoToUtmGrs80,
  type BaseMapLayerId,
  type CrsMode,
  type FieldParcel,
  type LiveGnssFix,
  type SyncedProject,
} from './data/fieldData';
import {
  DEFAULT_OSNAP_ENABLED,
  OSNAP_SHORT_LABEL,
  alignParcelTwoPoints,
  checkParcelOverlaps,
  collectVisibleOsnapGuides,
  computePolygonCentroid,
  findBestOsnap,
  moveSingleVertex,
  translateParcelRigid,
  type OsnapCandidate,
  type OsnapEnabledMap,
  type OsnapMode,
  type OverlapCheckResult,
  type UtmPoint,
} from '@/lib/mobileCadOsnap';
import GeoGisCopyright from '@/components/ui/GeoGisCopyright';

type CadToolMode = 'off' | 'move_p2p' | 'align_2p' | 'edit_vertex';
type CadStep = 'pick_base1' | 'pick_target1' | 'pick_base2' | 'pick_target2' | 'confirm';

interface CadBasePoint {
  e: number;
  n: number;
  label: string;
  vertexIndex?: number;
  vertexId?: string;
}

interface CadPreviewState {
  vertices: UtmPoint[];
  summary: string;
  overlap: OverlapCheckResult;
  dE: number;
  dN: number;
  rotationDeg?: number;
}

interface UndoSnapshot {
  parcelId: string;
  parcelCode: string;
  vertices: Array<{ id: string; esteRegven: number; norteRegven: number; cota: number }>;
}

const OSNAP_MODES: OsnapMode[] = [
  'endpoint',
  'midpoint',
  'intersection',
  'perpendicular',
  'center',
  'nearest',
];

const OSNAP_MODE_COLOR: Record<OsnapMode, string> = {
  endpoint: '#4edea3',
  midpoint: '#4cd7f6',
  intersection: '#ffb95f',
  perpendicular: '#c084fc',
  center: '#38bdf8',
  nearest: '#fb7185',
};

function regvenEpsgFor(huso: number): string {
  const h = [18, 19, 20, 21].includes(Number(huso)) ? Number(huso) : 19;
  return `EPSG:220${h - 17}`;
}

function utmTo3857(e: number, n: number, huso: number): [number, number] {
  ensureVenezuelaProjections();
  const [lng, lat] = proj4(regvenEpsgFor(huso), 'EPSG:4326', [e, n]);
  return fromLonLat([lng, lat]) as [number, number];
}

function coord3857ToUtm(coord: number[], huso: number): UtmPoint {
  const [lng, lat] = toLonLat(coord);
  const utm = geoToUtmGrs80(lat, lng, huso);
  return { e: utm.este, n: utm.norte };
}

function buildOsnapSymbolStyle(mode: OsnapMode, label: string): Style {
  const color = OSNAP_MODE_COLOR[mode];
  const stroke = new Stroke({ color, width: 2.4 });
  const fill = new Fill({ color: 'rgba(8, 14, 29, 0.55)' });

  const image =
    mode === 'endpoint'
      ? new RegularShape({ points: 4, radius: 10, angle: Math.PI / 4, stroke, fill })
      : mode === 'midpoint'
        ? new RegularShape({ points: 3, radius: 10.5, angle: 0, stroke, fill })
        : mode === 'intersection'
          ? new RegularShape({ points: 4, radius: 11, radius2: 0, angle: Math.PI / 4, stroke })
          : mode === 'perpendicular'
            ? new RegularShape({ points: 4, radius: 9, angle: 0, stroke, fill })
            : new CircleStyle({ radius: 9, stroke, fill });

  return new Style({
    image,
    text: new Text({
      text: label,
      offsetY: -20,
      font: '700 10px "JetBrains Mono", monospace',
      fill: new Fill({ color }),
      stroke: new Stroke({ color: '#080e1d', width: 3.5 }),
    }),
  });
}

interface ProjectMapScreenProps {
  project: SyncedProject | null;
  parcels: FieldParcel[];
  activeParcel: FieldParcel | null;
  selectedVertexId?: string;
  crsMode: CrsMode;
  gnssFix: LiveGnssFix;
  fitTrigger: number;
  onToggleCrs: () => void;
  onSelectParcel: (parcelId: string) => void;
  onSelectVertex?: (vertexId: string) => void;
  onOpenParcel: () => void;
  onOpenProjects: () => void;
  onCreateStarterParcel?: () => void;
  onUpdateParcelVertices?: (
    parcelId: string,
    updatedVertices: Array<{ id: string; esteRegven: number; norteRegven: number; cota?: number }>,
    summaryMsg?: string,
  ) => void;
  onStakeVertex: (vertexId: string) => void;
  onCenterGps: () => void;
  onNotify: (msg: string) => void;
}

const BASE_LAYER_META: Record<BaseMapLayerId, { label: string; short: string }> = {
  esri_sat: { label: 'Ortofoto Satelital Esri', short: 'SAT ESRI' },
  hybrid: { label: 'Satélite Híbrido + Etiquetas', short: 'HÍBRIDO' },
  google_sat: { label: 'Google Satélite HD', short: 'GOOGLE' },
  cad_dark: { label: 'Vector CAD Oscuro (Offline)', short: 'CAD' },
};

const LAYER_ORDER: BaseMapLayerId[] = ['esri_sat', 'hybrid', 'google_sat', 'cad_dark'];

function getParcelRing3857(parcel: FieldParcel): [number, number][] {
  return parcel.vertices
    .filter((v) => Number.isFinite(v.lat) && Number.isFinite(v.lng))
    .map((v) => fromLonLat([v.lng, v.lat]) as [number, number]);
}

export default function ProjectMapScreen({
  project,
  parcels,
  activeParcel,
  selectedVertexId,
  crsMode,
  gnssFix,
  fitTrigger,
  onToggleCrs,
  onSelectParcel,
  onSelectVertex,
  onOpenParcel,
  onOpenProjects,
  onCreateStarterParcel,
  onUpdateParcelVertices,
  onStakeVertex,
  onCenterGps,
  onNotify,
}: ProjectMapScreenProps) {
  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<Map | null>(null);

  const esriSatLayerRef = useRef<TileLayer<XYZ> | null>(null);
  const hybridLabelsLayerRef = useRef<TileLayer<XYZ> | null>(null);
  const googleSatLayerRef = useRef<TileLayer<XYZ> | null>(null);

  const parcelsSourceRef = useRef<VectorSource>(new VectorSource());
  const verticesSourceRef = useRef<VectorSource>(new VectorSource());
  const gnssSourceRef = useRef<VectorSource>(new VectorSource());
  const measureSourceRef = useRef<VectorSource>(new VectorSource());
  const cadOsnapSourceRef = useRef<VectorSource>(new VectorSource());

  const [baseLayer, setBaseLayer] = useState<BaseMapLayerId>('esri_sat');
  const [showAllParcels, setShowAllParcels] = useState(true);
  const [showGpsGuide, setShowGpsGuide] = useState(false);
  const [measureMode, setMeasureMode] = useState(false);
  const [measurePts, setMeasurePts] = useState<[number, number][]>([]);
  const [showParcelDrawer, setShowParcelDrawer] = useState(false);
  const [parcelSearch, setParcelSearch] = useState('');
  const [mapZoom, setMapZoom] = useState(18);
  const [scaleInfo, setScaleInfo] = useState({ denom: 1000, meters: 25 });

  // CAD OSNAP + Parcel Align + Anti-Overlap state
  const [cadMode, setCadMode] = useState<CadToolMode>('off');
  const [osnapEnabled, setOsnapEnabled] = useState<OsnapEnabledMap>(DEFAULT_OSNAP_ENABLED);
  const [blockOverlap, setBlockOverlap] = useState(true);
  const [cadStep, setCadStep] = useState<CadStep>('pick_base1');
  const [cadBase1, setCadBase1] = useState<CadBasePoint | null>(null);
  const [cadTarget1, setCadTarget1] = useState<OsnapCandidate | null>(null);
  const [cadBase2, setCadBase2] = useState<CadBasePoint | null>(null);
  const [cadTarget2, setCadTarget2] = useState<OsnapCandidate | null>(null);
  const [hoverSnap, setHoverSnap] = useState<OsnapCandidate | null>(null);
  const [cadPreview, setCadPreview] = useState<CadPreviewState | null>(null);
  const [undoStack, setUndoStack] = useState<UndoSnapshot[]>([]);

  // Latest callbacks & state refs for OL listeners and non-resetting auto-fit
  const measureModeRef = useRef(measureMode);
  measureModeRef.current = measureMode;
  const cadModeRef = useRef(cadMode);
  cadModeRef.current = cadMode;
  const cadStepRef = useRef(cadStep);
  cadStepRef.current = cadStep;
  const cadBase1Ref = useRef(cadBase1);
  cadBase1Ref.current = cadBase1;
  const cadTarget1Ref = useRef(cadTarget1);
  cadTarget1Ref.current = cadTarget1;
  const cadBase2Ref = useRef(cadBase2);
  cadBase2Ref.current = cadBase2;
  const osnapEnabledRef = useRef(osnapEnabled);
  osnapEnabledRef.current = osnapEnabled;
  const lastHoverTsRef = useRef<number>(0);
  const onUpdateParcelVerticesRef = useRef(onUpdateParcelVertices);
  onUpdateParcelVerticesRef.current = onUpdateParcelVertices;
  const parcelsRef = useRef(parcels);
  parcelsRef.current = parcels;
  const gnssFixRef = useRef(gnssFix);
  gnssFixRef.current = gnssFix;
  const activeParcelRef = useRef(activeParcel);
  activeParcelRef.current = activeParcel;
  const onSelectParcelRef = useRef(onSelectParcel);
  onSelectParcelRef.current = onSelectParcel;
  const onSelectVertexRef = useRef(onSelectVertex);
  onSelectVertexRef.current = onSelectVertex;
  const onStakeVertexRef = useRef(onStakeVertex);
  onStakeVertexRef.current = onStakeVertex;
  const onNotifyRef = useRef(onNotify);
  onNotifyRef.current = onNotify;
  const lastAutoFitKeyRef = useRef<string | null>(null);

  // Compute total measured distance in meters
  const measuredDistanceM = useMemo(() => {
    if (measurePts.length < 2) return 0;
    let total = 0;
    for (let i = 1; i < measurePts.length; i++) {
      total += getDistance(toLonLat(measurePts[i - 1]), toLonLat(measurePts[i]));
    }
    return total;
  }, [measurePts]);

  // Fit map view to all parcels in current project (never depends on live GPS ticks)
  const fitAllParcels = useCallback((animate = true) => {
    const map = mapRef.current;
    if (!map) return;
    const currentParcels = parcelsRef.current;
    const currentFix = gnssFixRef.current;
    const extent = createEmpty();
    for (const p of currentParcels) {
      const ring = getParcelRing3857(p);
      if (ring.length > 0) {
        extendExtent(extent, boundingExtent(ring));
      }
    }
    if (!isExtentEmpty(extent)) {
      map.getView().fit(extent, {
        padding: [56, 48, 175, 56],
        maxZoom: 20,
        duration: animate ? 380 : 0,
      });
    } else if (currentFix.isLiveHardware && Number.isFinite(currentFix.lat) && Number.isFinite(currentFix.lng)) {
      map.getView().animate({
        center: fromLonLat([currentFix.lng, currentFix.lat]),
        zoom: 17,
        duration: animate ? 380 : 0,
      });
    } else {
      map.getView().animate({
        center: fromLonLat([-66.9036, 10.4806]),
        zoom: 6,
        duration: animate ? 380 : 0,
      });
    }
  }, []);

  // Fit map view to a single parcel
  const flyToParcel = useCallback((parcel: FieldParcel) => {
    const map = mapRef.current;
    if (!map) return;
    const ring = getParcelRing3857(parcel);
    if (ring.length === 0) return;
    const ext = boundingExtent(ring);
    map.getView().fit(ext, {
      padding: [68, 56, 185, 64],
      maxZoom: 21,
      duration: 380,
    });
  }, []);

  // Initialize OpenLayers Map once
  useEffect(() => {
    if (!mapContainerRef.current || mapRef.current) return;

    const esriSatLayer = new TileLayer({
      source: new XYZ({
        url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
        crossOrigin: 'anonymous',
        maxZoom: 18,
        interpolate: true,
        cacheSize: 512,
        transition: 0,
      }),
      preload: 1,
      visible: true,
    });

    const hybridLabelsLayer = new TileLayer({
      source: new XYZ({
        url: 'https://services.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}',
        crossOrigin: 'anonymous',
        maxZoom: 19,
        cacheSize: 256,
        transition: 0,
      }),
      preload: 0,
      visible: false,
    });

    const googleSatLayer = new TileLayer({
      source: new XYZ({
        urls: [
          'https://mt0.google.com/vt/lyrs=s&x={x}&y={y}&z={z}',
          'https://mt1.google.com/vt/lyrs=s&x={x}&y={y}&z={z}',
          'https://mt2.google.com/vt/lyrs=s&x={x}&y={y}&z={z}',
          'https://mt3.google.com/vt/lyrs=s&x={x}&y={y}&z={z}',
        ],
        crossOrigin: 'anonymous',
        maxZoom: 20,
        interpolate: true,
        cacheSize: 512,
        transition: 0,
      }),
      preload: 1,
      visible: false,
    });

    esriSatLayerRef.current = esriSatLayer;
    hybridLabelsLayerRef.current = hybridLabelsLayer;
    googleSatLayerRef.current = googleSatLayer;

    // Parcels vector layer with dynamic zoom-aware styling
    const parcelsLayer = new VectorLayer({
      source: parcelsSourceRef.current,
      declutter: true,
      style: (feature, resolution) => {
        const isActive = Boolean(feature.get('isActive'));
        const code = String(feature.get('code') || '');
        const areaM2 = Number(feature.get('areaM2') || 0);
        const showDetailedLabel = resolution < 2.5; // zoomed in enough to show area

        const labelText =
          showDetailedLabel && areaM2 > 0
            ? `${code}\n${areaM2.toLocaleString('en-US', { maximumFractionDigits: 1 })} m²`
            : code;

        return new Style({
          fill: new Fill({
            color: isActive ? 'rgba(6, 182, 212, 0.24)' : 'rgba(21, 27, 43, 0.44)',
          }),
          stroke: new Stroke({
            color: isActive ? '#06b6d4' : '#4edea3',
            width: isActive ? 2.8 : 1.5,
            lineDash: isActive ? undefined : [5, 4],
          }),
          text:
            resolution < 14
              ? new Text({
                  text: labelText,
                  font: isActive
                    ? '700 12px "Space Grotesk", Inter, sans-serif'
                    : '600 10.5px "JetBrains Mono", monospace',
                  fill: new Fill({ color: isActive ? '#acedff' : '#dde2f8' }),
                  stroke: new Stroke({ color: '#080e1d', width: 3 }),
                  overflow: true,
                })
              : undefined,
        });
      },
    });

    // Vertices & segment distance labels for active parcel
    const verticesLayer = new VectorLayer({
      source: verticesSourceRef.current,
      style: (feature, resolution) => {
        const kind = feature.get('kind');
        if (kind === 'seg_label') {
          if (resolution > 1.8) return undefined; // show side lengths when zoomed in
          return new Style({
            text: new Text({
              text: String(feature.get('label') || ''),
              font: '700 10px "JetBrains Mono", monospace',
              fill: new Fill({ color: '#4cd7f6' }),
              stroke: new Stroke({ color: '#080e1d', width: 3 }),
            }),
          });
        }

        const isSelected = Boolean(feature.get('isSelected'));
        if (isSelected) {
          return [
            new Style({
              image: new CircleStyle({
                radius: 13,
                fill: new Fill({ color: 'rgba(255, 185, 95, 0.22)' }),
                stroke: new Stroke({ color: '#ffb95f', width: 2 }),
              }),
            }),
            new Style({
              image: new CircleStyle({
                radius: 5.5,
                fill: new Fill({ color: '#ffb95f' }),
                stroke: new Stroke({ color: '#080e1d', width: 2 }),
              }),
              text: new Text({
                text: `★ ${String(feature.get('shortId') || '')}`,
                offsetY: -18,
                font: '700 11px "JetBrains Mono", monospace',
                fill: new Fill({ color: '#ffb95f' }),
                stroke: new Stroke({ color: '#080e1d', width: 3.5 }),
              }),
            }),
          ];
        }

        return new Style({
          image: new CircleStyle({
            radius: resolution < 1.2 ? 6.5 : 4.5,
            fill: new Fill({ color: '#06b6d4' }),
            stroke: new Stroke({ color: '#080e1d', width: 2 }),
          }),
          text:
            resolution < 2.2
              ? new Text({
                  text: String(feature.get('shortId') || ''),
                  offsetY: -13,
                  font: '700 10px "JetBrains Mono", monospace',
                  fill: new Fill({ color: '#acedff' }),
                  stroke: new Stroke({ color: '#080e1d', width: 3 }),
                })
              : undefined,
        });
      },
    });

    // Measure tool layer
    const measureLayer = new VectorLayer({
      source: measureSourceRef.current,
      style: (feature) => {
        const kind = feature.get('kind');
        if (kind === 'measure_line') {
          return new Style({
            stroke: new Stroke({ color: '#ffb95f', width: 2.5, lineDash: [6, 4] }),
          });
        }
        return new Style({
          image: new CircleStyle({
            radius: 5,
            fill: new Fill({ color: '#ffb95f' }),
            stroke: new Stroke({ color: '#080e1d', width: 1.5 }),
          }),
          text: feature.get('label')
            ? new Text({
                text: String(feature.get('label')),
                offsetY: -14,
                font: '700 10px "JetBrains Mono", monospace',
                fill: new Fill({ color: '#ffb95f' }),
                stroke: new Stroke({ color: '#080e1d', width: 3 }),
              })
            : undefined,
        });
      },
    });

    // Live GNSS Rover puck + accuracy circle + vector guía al vértice seleccionado
    const gnssLayer = new VectorLayer({
      source: gnssSourceRef.current,
      style: (feature) => {
        const kind = feature.get('kind');
        if (kind === 'stake_guide') {
          return new Style({
            stroke: new Stroke({
              color: '#4edea3',
              width: 2.2,
              lineDash: [7, 5],
            }),
          });
        }
        if (kind === 'stake_guide_label') {
          return new Style({
            text: new Text({
              text: String(feature.get('label') || ''),
              font: '700 10.5px "JetBrains Mono", monospace',
              fill: new Fill({ color: '#4edea3' }),
              stroke: new Stroke({ color: '#080e1d', width: 3.5 }),
            }),
          });
        }
        if (kind === 'accuracy_ring') {
          return new Style({
            fill: new Fill({ color: 'rgba(78, 222, 163, 0.14)' }),
            stroke: new Stroke({ color: 'rgba(78, 222, 163, 0.55)', width: 1.2 }),
          });
        }
        return new Style({
          image: new CircleStyle({
            radius: 6.5,
            fill: new Fill({ color: '#4edea3' }),
            stroke: new Stroke({ color: '#080e1d', width: 2.2 }),
          }),
        });
      },
    });

    // CAD OSNAP overlay (guides, lock reticle, base points, vectors, ghost preview, overlap crossings)
    const cadOsnapLayer = new VectorLayer({
      source: cadOsnapSourceRef.current,
      style: (feature, resolution) => {
        const kind = feature.get('kind');
        if (kind === 'osnap_guide') {
          if (resolution > 2.5) return undefined;
          const mode = String(feature.get('mode') || 'endpoint') as OsnapMode;
          const color = OSNAP_MODE_COLOR[mode] || '#4cd7f6';
          return new Style({
            image:
              mode === 'endpoint'
                ? new RegularShape({
                    points: 4,
                    radius: 5,
                    angle: Math.PI / 4,
                    stroke: new Stroke({ color, width: 1.5 }),
                    fill: new Fill({ color: 'rgba(8, 14, 29, 0.7)' }),
                  })
                : mode === 'midpoint'
                  ? new RegularShape({
                      points: 3,
                      radius: 5,
                      stroke: new Stroke({ color, width: 1.4 }),
                    })
                  : new CircleStyle({
                      radius: 4,
                      stroke: new Stroke({ color, width: 1.4 }),
                    }),
          });
        }
        if (kind === 'osnap_lock') {
          return buildOsnapSymbolStyle(
            (feature.get('mode') || 'endpoint') as OsnapMode,
            String(feature.get('label') || ''),
          );
        }
        if (kind === 'cad_base') {
          return new Style({
            image: new CircleStyle({
              radius: 9,
              fill: new Fill({ color: 'rgba(255, 185, 95, 0.25)' }),
              stroke: new Stroke({ color: '#ffb95f', width: 2.5 }),
            }),
            text: new Text({
              text: String(feature.get('label') || 'BASE'),
              offsetY: -19,
              font: '700 10px "JetBrains Mono", monospace',
              fill: new Fill({ color: '#ffb95f' }),
              stroke: new Stroke({ color: '#080e1d', width: 3.5 }),
            }),
          });
        }
        if (kind === 'cad_vector') {
          return new Style({
            stroke: new Stroke({ color: '#ffb95f', width: 2.2, lineDash: [7, 5] }),
          });
        }
        if (kind === 'cad_vector_label') {
          return new Style({
            text: new Text({
              text: String(feature.get('label') || ''),
              font: '700 10.5px "JetBrains Mono", monospace',
              fill: new Fill({ color: '#ffb95f' }),
              stroke: new Stroke({ color: '#080e1d', width: 3.5 }),
            }),
          });
        }
        if (kind === 'cad_ghost') {
          const isBad = Boolean(feature.get('isOverlap'));
          return new Style({
            fill: new Fill({
              color: isBad ? 'rgba(244, 63, 94, 0.24)' : 'rgba(78, 222, 163, 0.22)',
            }),
            stroke: new Stroke({
              color: isBad ? '#fb7185' : '#4edea3',
              width: 2.6,
              lineDash: [8, 5],
            }),
          });
        }
        if (kind === 'cad_crossing') {
          return new Style({
            image: new RegularShape({
              points: 4,
              radius: 8,
              radius2: 0,
              angle: Math.PI / 4,
              stroke: new Stroke({ color: '#fb7185', width: 2.8 }),
            }),
          });
        }
        return undefined;
      },
    });

    const initialCenter = fromLonLat([
      activeParcel?.vertices[0]?.lng ?? (gnssFix.isLiveHardware ? gnssFix.lng : -66.9036),
      activeParcel?.vertices[0]?.lat ?? (gnssFix.isLiveHardware ? gnssFix.lat : 10.4806),
    ]);

    const map = new Map({
      target: mapContainerRef.current,
      layers: [
        esriSatLayer,
        googleSatLayer,
        hybridLabelsLayer,
        parcelsLayer,
        verticesLayer,
        measureLayer,
        cadOsnapLayer,
        gnssLayer,
      ],
      view: new View({
        center: initialCenter,
        zoom: activeParcel ? 18 : 6,
        minZoom: 3,
        maxZoom: 23,
        constrainResolution: false,
      }),
      controls: [],
      interactions: defaultInteractions({
        pinchRotate: false,
        altShiftDragRotate: false,
      }),
    });

    const updateScale = () => {
      const view = map.getView();
      const res = view.getResolution() || 1;
      const zoom = view.getZoom() || 18;
      const center = view.getCenter();
      const latRad = center ? (toLonLat(center)[1] * Math.PI) / 180 : (11.94 * Math.PI) / 180;
      const metersPerPx = res * Math.cos(latRad);
      const barMeters = Math.max(1, Math.round(metersPerPx * 64));
      const denom = Math.max(50, Math.round(metersPerPx * 3780));
      setMapZoom(Math.round(zoom * 10) / 10);
      setScaleInfo({ denom, meters: barMeters });
    };

    map.getView().on('change:resolution', updateScale);
    map.on('moveend', updateScale);
    updateScale();

    const computeSnapTolM = (coord3857: number[]): number => {
      const res = map.getView().getResolution() || 1;
      const latRad = (toLonLat(coord3857)[1] * Math.PI) / 180;
      return Math.max(0.6, Math.min(25, res * 26 * Math.cos(latRad)));
    };

    const pickActiveBasePoint = (
      parcel: FieldParcel,
      tapUtm: UtmPoint,
      allowCentroid: boolean,
    ): CadBasePoint | null => {
      if (parcel.vertices.length === 0) return null;
      let bestIdx = 0;
      let bestD = Infinity;
      parcel.vertices.forEach((v, idx) => {
        const d = Math.hypot(tapUtm.e - v.esteRegven, tapUtm.n - v.norteRegven);
        if (d < bestD) {
          bestD = d;
          bestIdx = idx;
        }
      });

      if (allowCentroid && parcel.vertices.length >= 3 && parcel.geometryType !== 'abierta' && parcel.geometryType !== 'puntos') {
        const cent = computePolygonCentroid(
          parcel.vertices.map((v) => ({ e: v.esteRegven, n: v.norteRegven })),
        );
        const dCent = Math.hypot(tapUtm.e - cent.e, tapUtm.n - cent.n);
        if (dCent < bestD) {
          return { e: cent.e, n: cent.n, label: `CEN ${parcel.code}` };
        }
      }

      const v = parcel.vertices[bestIdx];
      return {
        e: v.esteRegven,
        n: v.norteRegven,
        label: `${parcel.code} ${v.shortId}`,
        vertexIndex: bestIdx,
        vertexId: v.id,
      };
    };

    // Throttled pointermove for live OSNAP lock preview when CAD mode is active
    map.on('pointermove', (evt) => {
      const mode = cadModeRef.current;
      const step = cadStepRef.current;
      const active = activeParcelRef.current;
      if (mode === 'off' || !active || (step !== 'pick_target1' && step !== 'pick_target2')) {
        return;
      }
      const now = Date.now();
      if (now - lastHoverTsRef.current < 55) return;
      lastHoverTsRef.current = now;

      const cursorUtm = coord3857ToUtm(evt.coordinate, active.huso);
      const tolM = computeSnapTolM(evt.coordinate);
      const refPt =
        step === 'pick_target1' ? cadBase1Ref.current : cadBase2Ref.current;
      const snap = findBestOsnap({
        cursor: cursorUtm,
        toleranceM: tolM,
        parcels: parcelsRef.current,
        excludeParcelId: active.id,
        referencePoint: refPt ? { e: refPt.e, n: refPt.n } : null,
        enabled: osnapEnabledRef.current,
        includeActiveParcelVertices: mode === 'edit_vertex',
        activeParcelId: active.id,
        excludeVertexId: cadBase1Ref.current?.vertexId ?? null,
      });
      setHoverSnap(snap);
    });

    // Tap interaction: CAD OSNAP OR measure OR select any parcel / vertex freely on the map
    map.on('singleclick', (evt) => {
      const mode = cadModeRef.current;
      if (mode !== 'off') {
        const active = activeParcelRef.current;
        if (!active || active.vertices.length === 0) {
          onNotifyRef.current('Selecciona primero una parcela para ajustar con OSNAP');
          return;
        }
        const tapUtm = coord3857ToUtm(evt.coordinate, active.huso);
        const tolM = computeSnapTolM(evt.coordinate);
        const step = cadStepRef.current;
        const baseVerts: UtmPoint[] = active.vertices.map((v) => ({
          e: v.esteRegven,
          n: v.norteRegven,
        }));

        if (step === 'pick_base1') {
          const picked = pickActiveBasePoint(active, tapUtm, mode === 'move_p2p');
          if (!picked) return;
          setCadBase1(picked);
          setCadTarget1(null);
          setCadBase2(null);
          setCadTarget2(null);
          setCadPreview(null);
          setCadStep('pick_target1');
          onNotifyRef.current(
            `Base 1 fijada: ${picked.label} · Ahora toca el destino OSNAP vecino`,
          );
          return;
        }

        if (step === 'pick_target1') {
          const b1 = cadBase1Ref.current;
          if (!b1) return;
          const snap =
            findBestOsnap({
              cursor: tapUtm,
              toleranceM: tolM,
              parcels: parcelsRef.current,
              excludeParcelId: active.id,
              referencePoint: { e: b1.e, n: b1.n },
              enabled: osnapEnabledRef.current,
              includeActiveParcelVertices: mode === 'edit_vertex',
              activeParcelId: active.id,
              excludeVertexId: b1.vertexId ?? null,
            }) ?? {
              mode: 'nearest' as OsnapMode,
              e: Math.round(tapUtm.e * 1000) / 1000,
              n: Math.round(tapUtm.n * 1000) / 1000,
              distM: 0,
              parcelId: '',
              parcelCode: 'LIBRE',
              label: 'LIBRE',
            };

          setCadTarget1(snap);
          setHoverSnap(snap);

          if (mode === 'align_2p') {
            setCadStep('pick_base2');
            onNotifyRef.current(
              `Destino 1 (${snap.label}) · Toca el 2do vértice de tu parcela para alinear lindero`,
            );
            return;
          }

          if (mode === 'edit_vertex' && b1.vertexIndex !== undefined) {
            const mv = moveSingleVertex(baseVerts, b1.vertexIndex, snap);
            const overlap = checkParcelOverlaps({
              candidateParcelId: active.id,
              candidateVertices: mv.vertices,
              allParcels: parcelsRef.current,
            });
            setCadPreview({
              vertices: mv.vertices,
              summary: `Vértice → ${snap.label} (Δ ${mv.distanceM.toFixed(3)} m)`,
              overlap,
              dE: mv.dE,
              dN: mv.dN,
            });
            setCadStep('confirm');
            return;
          }

          const tr = translateParcelRigid(baseVerts, b1, snap);
          const overlap = checkParcelOverlaps({
            candidateParcelId: active.id,
            candidateVertices: tr.vertices,
            allParcels: parcelsRef.current,
          });
          setCadPreview({
            vertices: tr.vertices,
            summary: `${b1.label} → ${snap.label} (ΔE ${tr.dE >= 0 ? '+' : ''}${tr.dE.toFixed(2)}m · ΔN ${tr.dN >= 0 ? '+' : ''}${tr.dN.toFixed(2)}m)`,
            overlap,
            dE: tr.dE,
            dN: tr.dN,
          });
          setCadStep('confirm');
          return;
        }

        if (step === 'pick_base2') {
          const b1 = cadBase1Ref.current;
          const picked = pickActiveBasePoint(active, tapUtm, false);
          if (!picked) return;
          if (b1 && picked.vertexId === b1.vertexId) {
            onNotifyRef.current('Elige un 2do vértice distinto al Base 1');
            return;
          }
          setCadBase2(picked);
          setCadStep('pick_target2');
          onNotifyRef.current(
            `Base 2 fijada: ${picked.label} · Toca el 2do punto del lindero vecino`,
          );
          return;
        }

        if (step === 'pick_target2') {
          const b1 = cadBase1Ref.current;
          const t1 = cadTarget1Ref.current;
          const b2 = cadBase2Ref.current;
          if (!b1 || !t1 || !b2) return;
          const snap2 =
            findBestOsnap({
              cursor: tapUtm,
              toleranceM: tolM,
              parcels: parcelsRef.current,
              excludeParcelId: active.id,
              referencePoint: { e: b2.e, n: b2.n },
              enabled: osnapEnabledRef.current,
            }) ?? {
              mode: 'nearest' as OsnapMode,
              e: Math.round(tapUtm.e * 1000) / 1000,
              n: Math.round(tapUtm.n * 1000) / 1000,
              distM: 0,
              parcelId: '',
              parcelCode: 'LIBRE',
              label: 'LIBRE',
            };
          setCadTarget2(snap2);
          setHoverSnap(snap2);

          const al = alignParcelTwoPoints(baseVerts, b1, t1, b2, snap2);
          const overlap = checkParcelOverlaps({
            candidateParcelId: active.id,
            candidateVertices: al.vertices,
            allParcels: parcelsRef.current,
          });
          setCadPreview({
            vertices: al.vertices,
            summary: `Alineado a ${t1.label} / ${snap2.label} (giro ${al.rotationDeg >= 0 ? '+' : ''}${al.rotationDeg.toFixed(2)}°)`,
            overlap,
            dE: al.dE,
            dN: al.dN,
            rotationDeg: al.rotationDeg,
          });
          setCadStep('confirm');
          return;
        }
        return;
      }

      if (measureModeRef.current) {
        const pt = evt.coordinate as [number, number];
        setMeasurePts((prev) => [...prev, pt]);
        return;
      }

      const viewRes = map.getView().getResolution() || 999;
      let hitVertexId: string | null = null;
      let hitParcelId: string | null = null;
      let hitParcelCode: string | null = null;

      map.forEachFeatureAtPixel(
        evt.pixel,
        (feat) => {
          const kind = feat.get('kind');
          if (kind === 'vertex' && !hitVertexId && viewRes < 3.0) {
            hitVertexId = String(feat.get('vertexId'));
          }
          if (kind === 'parcel' && !hitParcelId) {
            hitParcelId = String(feat.get('parcelId'));
            hitParcelCode = String(feat.get('code'));
          }
          return false;
        },
        { hitTolerance: 10 }
      );

      if (hitParcelId && hitParcelId !== activeParcelRef.current?.id) {
        onSelectParcelRef.current(hitParcelId);
        onNotifyRef.current(`Parcela ${hitParcelCode} seleccionada`);
        return;
      }

      if (hitVertexId) {
        onSelectVertexRef.current?.(hitVertexId);
        onNotifyRef.current(`Vértice ${hitVertexId} seleccionado · Pulsa "Localizar" si deseas guía GPS`);
        return;
      }

      if (hitParcelId) {
        onNotifyRef.current(`Parcela activa: ${hitParcelCode} · Pulsa "Abrir Parcela" o "Localizar"`);
      }
    });

    mapRef.current = map;

    return () => {
      map.setTarget(undefined);
      mapRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Sync base map layer visibility
  useEffect(() => {
    esriSatLayerRef.current?.setVisible(baseLayer === 'esri_sat' || baseLayer === 'hybrid');
    hybridLabelsLayerRef.current?.setVisible(baseLayer === 'hybrid');
    googleSatLayerRef.current?.setVisible(baseLayer === 'google_sat');
  }, [baseLayer]);

  // Sync ALL parcels & active parcel vertices onto OpenLayers VectorSources
  useEffect(() => {
    const pSrc = parcelsSourceRef.current;
    const vSrc = verticesSourceRef.current;
    pSrc.clear();
    vSrc.clear();

    const listToRender = showAllParcels
      ? parcels
      : activeParcel
        ? [activeParcel]
        : [];

    for (const p of listToRender) {
      const ring = getParcelRing3857(p);
      if (ring.length === 0) continue;

      const isActive = Boolean(activeParcel && p.id === activeParcel.id);
      let geom;
      if (ring.length >= 3 && p.geometryType !== 'abierta' && p.geometryType !== 'puntos') {
        geom = new Polygon([[...ring, ring[0]]]);
      } else if (ring.length >= 2 && p.geometryType !== 'puntos') {
        geom = new LineString(ring);
      } else {
        geom = new Point(ring[0]);
      }

      const feat = new Feature({
        geometry: geom,
        kind: 'parcel',
        parcelId: p.id,
        code: p.code,
        areaM2: p.areaGraficaM2,
        isActive,
      });
      pSrc.addFeature(feat);
    }

    // Active parcel vertices & side-length labels
    if (activeParcel) {
      const activeRing = getParcelRing3857(activeParcel);
      for (let i = 0; i < activeParcel.vertices.length; i++) {
        const v = activeParcel.vertices[i];
        const coord = activeRing[i];
        if (!coord) continue;

        vSrc.addFeature(
          new Feature({
            geometry: new Point(coord),
            kind: 'vertex',
            vertexId: v.id,
            shortId: v.shortId,
            isSelected: Boolean(selectedVertexId && v.id === selectedVertexId),
          })
        );

        if (activeRing.length >= 2 && (activeParcel.geometryType !== 'abierta' || i < activeRing.length - 1)) {
          const nextCoord = activeRing[(i + 1) % activeRing.length];
          if (nextCoord && v.segmentLengthToNext > 0) {
            const mid: [number, number] = [(coord[0] + nextCoord[0]) / 2, (coord[1] + nextCoord[1]) / 2];
            vSrc.addFeature(
              new Feature({
                geometry: new Point(mid),
                kind: 'seg_label',
                label: `${v.segmentLengthToNext.toFixed(2)}m`,
              })
            );
          }
        }
      }
    }
  }, [parcels, activeParcel, selectedVertexId, showAllParcels]);

  // Fit extent ONLY when project changes, parcels first load, or user presses Encuadrar
  useEffect(() => {
    const fitKey = `${project?.id || 'none'}:${fitTrigger}:${parcels.length > 0 ? 'ready' : 'empty'}`;
    if (lastAutoFitKeyRef.current === fitKey) return;
    lastAutoFitKeyRef.current = fitKey;
    const t = setTimeout(() => fitAllParcels(fitTrigger > 0), 80);
    return () => clearTimeout(t);
  }, [fitAllParcels, fitTrigger, project?.id, parcels.length]);

  // Update GNSS live marker + accuracy ring + optional vector guía al vértice seleccionado
  useEffect(() => {
    const gSrc = gnssSourceRef.current;
    gSrc.clear();
    if (!Number.isFinite(gnssFix.lat) || !Number.isFinite(gnssFix.lng)) return;

    const pos3857 = fromLonLat([gnssFix.lng, gnssFix.lat]);
    const radiusM = Math.max(2, Math.min(80, gnssFix.accuracy || 5));

    gSrc.addFeature(
      new Feature({
        geometry: new OlCircle(pos3857, radiusM),
        kind: 'accuracy_ring',
      })
    );

    if (showGpsGuide && gnssFix.isLiveHardware && activeParcel && activeParcel.vertices.length > 0) {
      const targetV =
        activeParcel.vertices.find((v) => v.id === selectedVertexId) ||
        activeParcel.vertices[0];
      if (targetV && Number.isFinite(targetV.lat) && Number.isFinite(targetV.lng)) {
        const target3857 = fromLonLat([targetV.lng, targetV.lat]);
        gSrc.addFeature(
          new Feature({
            geometry: new LineString([pos3857, target3857]),
            kind: 'stake_guide',
          })
        );
        const distM = Math.hypot(
          targetV.esteRegven - gnssFix.esteRegven,
          targetV.norteRegven - gnssFix.norteRegven,
        );
        const distLabel =
          distM < 10
            ? `${distM.toFixed(2)} m`
            : distM < 1000
              ? `${distM.toFixed(1)} m`
              : `${(distM / 1000).toFixed(2)} km`;
        gSrc.addFeature(
          new Feature({
            geometry: new Point([
              (pos3857[0] + target3857[0]) / 2,
              (pos3857[1] + target3857[1]) / 2,
            ]),
            kind: 'stake_guide_label',
            label: `${targetV.shortId} · ${distLabel}`,
          })
        );
      }
    }

    gSrc.addFeature(
      new Feature({
        geometry: new Point(pos3857),
        kind: 'gnss_puck',
      })
    );
  }, [gnssFix, activeParcel, selectedVertexId, showGpsGuide]);

  // Update interactive measure features
  useEffect(() => {
    const mSrc = measureSourceRef.current;
    mSrc.clear();
    if (measurePts.length === 0) return;

    if (measurePts.length >= 2) {
      mSrc.addFeature(
        new Feature({
          geometry: new LineString(measurePts),
          kind: 'measure_line',
        })
      );
    }

    measurePts.forEach((pt, idx) => {
      let label = idx === 0 ? 'M1' : '';
      if (idx > 0) {
        const segM = getDistance(toLonLat(measurePts[idx - 1]), toLonLat(pt));
        label = `${segM.toFixed(2)} m`;
      }
      mSrc.addFeature(
        new Feature({
          geometry: new Point(pt),
          kind: 'measure_pt',
          label,
        })
      );
    });
  }, [measurePts]);

  // Update CAD OSNAP overlay (guides, active lock, base points, vectors, ghost polygon, overlap crossings)
  useEffect(() => {
    const cSrc = cadOsnapSourceRef.current;
    cSrc.clear();
    if (cadMode === 'off' || !activeParcel) return;

    const huso = activeParcel.huso || 19;

    // 1) Neighbor OSNAP guide dots
    const guides = collectVisibleOsnapGuides(parcels, activeParcel.id, osnapEnabled);
    for (const g of guides) {
      cSrc.addFeature(
        new Feature({
          geometry: new Point(utmTo3857(g.e, g.n, huso)),
          kind: 'osnap_guide',
          mode: g.mode,
        }),
      );
    }

    // 2) Ghost preview polygon + overlap crossing marks
    if (cadPreview && cadPreview.vertices.length > 0) {
      const ghostRing = cadPreview.vertices.map((v) => utmTo3857(v.e, v.n, huso));
      const isBad =
        cadPreview.overlap.hasOverlap ||
        cadPreview.overlap.hasDuplicateVertices ||
        cadPreview.overlap.hasSelfIntersection;

      const geom =
        ghostRing.length >= 3 && activeParcel.geometryType !== 'abierta' && activeParcel.geometryType !== 'puntos'
          ? new Polygon([[...ghostRing, ghostRing[0]]])
          : ghostRing.length >= 2
            ? new LineString(ghostRing)
            : new Point(ghostRing[0]);

      cSrc.addFeature(
        new Feature({
          geometry: geom,
          kind: 'cad_ghost',
          isOverlap: isBad,
        }),
      );

      for (const ov of cadPreview.overlap.overlappingParcels) {
        for (const cp of ov.crossingPoints) {
          cSrc.addFeature(
            new Feature({
              geometry: new Point(utmTo3857(cp.e, cp.n, huso)),
              kind: 'cad_crossing',
            }),
          );
        }
      }
    }

    // 3) Base points and displacement vectors
    if (cadBase1) {
      const b1Coord = utmTo3857(cadBase1.e, cadBase1.n, huso);
      cSrc.addFeature(
        new Feature({
          geometry: new Point(b1Coord),
          kind: 'cad_base',
          label: cadMode === 'align_2p' ? 'BASE 1' : 'BASE',
        }),
      );
      if (cadTarget1) {
        const t1Coord = utmTo3857(cadTarget1.e, cadTarget1.n, huso);
        cSrc.addFeature(
          new Feature({
            geometry: new LineString([b1Coord, t1Coord]),
            kind: 'cad_vector',
          }),
        );
        const distM = Math.hypot(cadTarget1.e - cadBase1.e, cadTarget1.n - cadBase1.n);
        if (distM > 0.05) {
          cSrc.addFeature(
            new Feature({
              geometry: new Point([(b1Coord[0] + t1Coord[0]) / 2, (b1Coord[1] + t1Coord[1]) / 2]),
              kind: 'cad_vector_label',
              label: `${distM.toFixed(3)} m`,
            }),
          );
        }
      }
    }

    if (cadBase2) {
      const b2Coord = utmTo3857(cadBase2.e, cadBase2.n, huso);
      cSrc.addFeature(
        new Feature({
          geometry: new Point(b2Coord),
          kind: 'cad_base',
          label: 'BASE 2',
        }),
      );
      if (cadTarget2) {
        const t2Coord = utmTo3857(cadTarget2.e, cadTarget2.n, huso);
        cSrc.addFeature(
          new Feature({
            geometry: new LineString([b2Coord, t2Coord]),
            kind: 'cad_vector',
          }),
        );
      }
    }

    // 4) Active OSNAP lock symbol
    const activeLock = cadTarget2 || (cadStep === 'confirm' ? cadTarget1 : hoverSnap || cadTarget1);
    if (activeLock) {
      cSrc.addFeature(
        new Feature({
          geometry: new Point(utmTo3857(activeLock.e, activeLock.n, huso)),
          kind: 'osnap_lock',
          mode: activeLock.mode,
          label: activeLock.label,
        }),
      );
    }
  }, [
    activeParcel,
    cadBase1,
    cadBase2,
    cadMode,
    cadPreview,
    cadStep,
    cadTarget1,
    cadTarget2,
    hoverSnap,
    osnapEnabled,
    parcels,
  ]);

  const resetCadSelection = useCallback(() => {
    setCadBase1(null);
    setCadTarget1(null);
    setCadBase2(null);
    setCadTarget2(null);
    setHoverSnap(null);
    setCadPreview(null);
    setCadStep('pick_base1');
  }, []);

  const handleToggleCadTool = () => {
    if (!activeParcel) {
      onNotify('Selecciona primero una parcela para usar OSNAP CAD');
      return;
    }
    if (cadMode === 'off') {
      setMeasureMode(false);
      setMeasurePts([]);
      setShowAllParcels(true);
      resetCadSelection();
      setCadMode('move_p2p');
      onNotify(`OSNAP CAD activo en ${activeParcel.code} · Toca vértice o centro base`);
    } else {
      resetCadSelection();
      setCadMode('off');
      onNotify('Herramienta OSNAP CAD cerrada');
    }
  };

  const handleSwitchCadSubMode = (nextMode: Exclude<CadToolMode, 'off'>) => {
    resetCadSelection();
    setCadMode(nextMode);
    if (nextMode === 'move_p2p') {
      onNotify('Mover P→P: toca vértice/centro base de tu parcela');
    } else if (nextMode === 'align_2p') {
      onNotify('Alinear 2P: toca Base 1 de tu parcela para coincidir con lindero vecino');
    } else {
      onNotify('Editar Vértice: toca el vértice que deseas ajustar con OSNAP');
    }
  };

  const handleNudgePreview = (dE: number, dN: number) => {
    if (!activeParcel || !cadPreview) return;
    const isVertexEdit = cadMode === 'edit_vertex' && cadBase1?.vertexIndex !== undefined;
    const moved = cadPreview.vertices.map((v, idx) =>
      !isVertexEdit || idx === cadBase1!.vertexIndex
        ? {
            e: Math.round((v.e + dE) * 1000) / 1000,
            n: Math.round((v.n + dN) * 1000) / 1000,
          }
        : v,
    );
    const overlap = checkParcelOverlaps({
      candidateParcelId: activeParcel.id,
      candidateVertices: moved,
      allParcels: parcels,
    });
    const nextDE = Math.round((cadPreview.dE + dE) * 1000) / 1000;
    const nextDN = Math.round((cadPreview.dN + dN) * 1000) / 1000;
    setCadPreview({
      ...cadPreview,
      vertices: moved,
      dE: nextDE,
      dN: nextDN,
      summary: `Ajuste ΔE ${nextDE >= 0 ? '+' : ''}${nextDE.toFixed(2)}m · ΔN ${nextDN >= 0 ? '+' : ''}${nextDN.toFixed(2)}m`,
      overlap,
    });
  };

  const handleApplyCadAdjustment = () => {
    if (!activeParcel || !cadPreview || !onUpdateParcelVertices) return;
    const hasConflict =
      cadPreview.overlap.hasOverlap ||
      cadPreview.overlap.hasDuplicateVertices ||
      cadPreview.overlap.hasSelfIntersection;

    if (blockOverlap && hasConflict) {
      onNotify(
        cadPreview.overlap.hasOverlap
          ? `Superposición bloqueada (${cadPreview.overlap.totalOverlapAreaM2.toFixed(2)} m²) · Ajusta o desactiva bloqueo`
          : cadPreview.overlap.hasDuplicateVertices
            ? 'Vértices duplicados detectados en el polígono'
            : 'Auto-intersección de linderos detectada',
      );
      return;
    }

    setUndoStack((prev) => [
      ...prev.slice(-14),
      {
        parcelId: activeParcel.id,
        parcelCode: activeParcel.code,
        vertices: activeParcel.vertices.map((v) => ({
          id: v.id,
          esteRegven: v.esteRegven,
          norteRegven: v.norteRegven,
          cota: v.cota,
        })),
      },
    ]);

    onUpdateParcelVertices(
      activeParcel.id,
      activeParcel.vertices.map((v, idx) => ({
        id: v.id,
        esteRegven: cadPreview.vertices[idx]?.e ?? v.esteRegven,
        norteRegven: cadPreview.vertices[idx]?.n ?? v.norteRegven,
        cota: v.cota,
      })),
      `✓ ${activeParcel.code} ajustada (${cadPreview.summary})`,
    );

    resetCadSelection();
  };

  const handleUndoCad = () => {
    if (undoStack.length === 0 || !onUpdateParcelVertices) return;
    const last = undoStack[undoStack.length - 1];
    setUndoStack((prev) => prev.slice(0, -1));
    onUpdateParcelVertices(
      last.parcelId,
      last.vertices,
      `↩ Deshecho último ajuste en ${last.parcelCode}`,
    );
    resetCadSelection();
  };

  const handleZoomBy = (delta: number) => {
    const view = mapRef.current?.getView();
    if (!view) return;
    const z = view.getZoom() ?? 18;
    view.animate({ zoom: Math.max(3, Math.min(23, z + delta)), duration: 220 });
  };

  const handleCycleBaseLayer = () => {
    const idx = LAYER_ORDER.indexOf(baseLayer);
    const next = LAYER_ORDER[(idx + 1) % LAYER_ORDER.length];
    setBaseLayer(next);
    onNotify(`Capa base: ${BASE_LAYER_META[next].label}`);
  };

  const handleCenterOnGps = () => {
    const map = mapRef.current;
    if (map && Number.isFinite(gnssFix.lat) && Number.isFinite(gnssFix.lng)) {
      const targetCoord = gnssFix.isLiveHardware
        ? fromLonLat([gnssFix.lng, gnssFix.lat])
        : activeParcel?.vertices[0]
          ? fromLonLat([activeParcel.vertices[0].lng, activeParcel.vertices[0].lat])
          : fromLonLat([gnssFix.lng, gnssFix.lat]);
      const targetZoom = gnssFix.isLiveHardware || activeParcel ? 19 : 6;
      map.getView().animate({ center: targetCoord, zoom: targetZoom, duration: 380 });
    }
    onCenterGps();
  };

  const filteredParcels = useMemo(() => {
    const q = parcelSearch.trim().toLowerCase();
    if (!q) return parcels;
    return parcels.filter(
      (p) =>
        p.code.toLowerCase().includes(q) ||
        p.owner.toLowerCase().includes(q) ||
        p.sector.toLowerCase().includes(q)
    );
  }, [parcelSearch, parcels]);

  return (
    <div className="flex flex-col w-full h-full relative select-none bg-[#0d1322]">
      {/* Ultra-Compact Tactical Sub-Bar (40px) */}
      <div className="h-10 shrink-0 px-3 bg-[#151b2b] flex items-center justify-between gap-2 z-20 shadow-md border-b border-[#242a3a]">
        <button
          type="button"
          onClick={() => (project ? setShowParcelDrawer(true) : onOpenProjects())}
          className="flex items-center gap-1.5 min-w-0 active:opacity-80"
          title="Ver todas las parcelas del proyecto"
        >
          <FolderOpen className="w-4 h-4 text-[#4cd7f6] shrink-0" />
          <span className="font-stitch-headline text-[12.5px] text-[#dde2f8] font-bold truncate">
            {project ? project.name : 'Sin proyecto activo'}
          </span>
          <span className="font-stitch-mono text-[9.5px] bg-[#06b6d4]/20 text-[#4cd7f6] px-1.5 py-0.5 rounded font-bold shrink-0">
            {parcels.length}P
          </span>
        </button>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={onToggleCrs}
            className="flex items-center gap-1 bg-[#191f2f] hover:bg-[#242a3a] px-2 py-0.5 rounded border border-[#2f3445]"
            title="Alternar Datum REGVEN 19N / PSAD56"
          >
            <span className="font-stitch-mono text-[9.5px] text-[#4cd7f6] font-semibold">
              {crsMode === 'regven'
                ? `REGVEN ${activeParcel?.huso ?? 19}N`
                : `PSAD56 ${activeParcel?.huso ?? 19}N`}
            </span>
          </button>

          <div className="flex items-center gap-1 bg-[#00a572]/20 text-[#4edea3] px-1.5 py-0.5 rounded">
            <span className="w-1.5 h-1.5 rounded-full bg-[#4edea3] animate-pulse" />
            <span className="font-stitch-mono text-[9.5px] font-semibold tracking-tight">
              {gnssFix.isLiveHardware ? `±${gnssFix.accuracy.toFixed(1)}m` : 'GNSS'}
            </span>
          </div>

          <span className="bg-[#242a3a] text-[#4edea3] font-stitch-mono text-[9.5px] px-1.5 py-0.5 rounded font-semibold">
            {project?.source === 'local' ? 'LOCAL' : 'PRO'}
          </span>
        </div>
      </div>

      {/* Interactive OpenLayers Map Viewport */}
      <div className="relative flex-1 min-h-0 w-full overflow-hidden bg-[#080e1d]">
        <div
          ref={mapContainerRef}
          className={`absolute inset-0 w-full h-full ${baseLayer === 'cad_dark' ? 'cad-dark-grid' : ''}`}
        />

        {/* Active Measure Banner */}
        {measureMode && (
          <div className="absolute top-3 left-1/2 -translate-x-1/2 z-20 bg-[#151b2b]/95 border border-[#ffb95f]/60 rounded-xl px-3 py-1.5 flex items-center gap-2 shadow-xl backdrop-blur-md">
            <Ruler className="w-3.5 h-3.5 text-[#ffb95f] shrink-0" />
            <span className="font-stitch-mono text-[10.5px] text-[#ffb95f] font-bold whitespace-nowrap">
              {measurePts.length < 2
                ? 'Toca 2+ puntos en el mapa'
                : `Dist: ${measuredDistanceM.toFixed(2)} m (${measurePts.length} pts)`}
            </span>
            {measurePts.length > 0 && (
              <button
                type="button"
                onClick={() => setMeasurePts([])}
                className="p-1 rounded bg-[#242a3a] text-[#dde2f8]"
                title="Limpiar medición"
              >
                <Trash2 className="w-3 h-3" />
              </button>
            )}
          </div>
        )}

        {/* Top-Right Compass, Zoom & Scale */}
        <div className="absolute top-3 right-3 flex flex-col items-end gap-1.5 z-10 pointer-events-auto">
          <button
            type="button"
            onClick={() => {
              mapRef.current?.getView().animate({ rotation: 0, duration: 250 });
              onNotify('Norte Geodésico restablecido (Az 0°)');
            }}
            className="w-10 h-10 rounded-full bg-[#191f2f]/90 backdrop-blur-md flex flex-col items-center justify-center shadow-lg active:scale-95 transition-transform border border-[#2f3445]"
          >
            <span className="font-stitch-mono text-[9px] font-bold text-[#ffb4ab] leading-none">N</span>
            <Navigation className="w-4 h-4 text-[#4cd7f6]" />
          </button>

          <div className="bg-[#191f2f]/88 backdrop-blur-md px-2 py-1 rounded flex flex-col items-end shadow-md border border-[#242a3a]">
            <span className="font-stitch-mono text-[9.5px] text-[#bcc9cd]">
              1:{scaleInfo.denom.toLocaleString('en-US')} · {scaleInfo.meters}m
            </span>
            <div className="flex items-center gap-1.5 mt-0.5">
              <span className="font-stitch-mono text-[8.5px] text-[#4cd7f6] font-bold">
                Z{mapZoom.toFixed(1)} · {BASE_LAYER_META[baseLayer].short}
              </span>
              <div className="w-10 h-1 bg-[#2f3445] flex">
                <div className="w-1/2 h-full bg-[#dde2f8]" />
                <div className="w-1/2 h-full bg-[#242a3a]" />
              </div>
            </div>
          </div>

          {(() => {
            const nativeSatMaxZoom =
              baseLayer === 'esri_sat' || baseLayer === 'hybrid'
                ? 18
                : baseLayer === 'google_sat'
                  ? 20
                  : null;
            const isOverzoom = nativeSatMaxZoom !== null && mapZoom > nativeSatMaxZoom;
            if (!isOverzoom) return null;
            return (
              <div
                className="pointer-events-none px-2 py-0.5 rounded bg-[#191f2f]/90 border border-[#ffb95f]/45 text-[#ffb95f] font-stitch-mono text-[8.5px] font-semibold tracking-tight shadow-md"
                title={`Zoom actual (${mapZoom.toFixed(1)}) superior al zoom nativo Z${nativeSatMaxZoom}`}
              >
                Sobrezoom digital (Z&gt;{nativeSatMaxZoom})
              </div>
            );
          })()}
        </div>

        {/* Left Floating GIS Tool Rail */}
        <div className="absolute top-3 left-3 w-10 bg-[#151b2b]/92 backdrop-blur-xl rounded-xl flex flex-col items-center py-1 gap-1 z-10 shadow-xl border border-[#242a3a]">
          <button
            type="button"
            aria-label="Lista de Parcelas"
            onClick={() => setShowParcelDrawer(true)}
            className={`w-8 h-8 rounded flex items-center justify-center transition-colors ${
              showParcelDrawer ? 'text-[#003640] bg-[#4cd7f6]' : 'text-[#4cd7f6] hover:bg-[#242a3a]'
            }`}
            title={`Todas las parcelas (${parcels.length})`}
          >
            <List className="w-4 h-4" />
          </button>
          <button
            type="button"
            aria-label="Encuadrar Todas las Parcelas"
            onClick={() => {
              fitAllParcels(true);
              onNotify(`Encuadradas ${parcels.length} parcelas del proyecto`);
            }}
            className="w-8 h-8 rounded flex items-center justify-center text-[#dde2f8] hover:text-[#4cd7f6] active:bg-[#242a3a] transition-colors"
            title="Ver todas las parcelas (Zoom Extensión)"
          >
            <Maximize2 className="w-4 h-4" />
          </button>
          <button
            type="button"
            aria-label="Mostrar/Ocultar Colindantes"
            onClick={() => {
              setShowAllParcels((prev) => {
                const next = !prev;
                onNotify(next ? `Mostrando todas (${parcels.length} parcelas)` : 'Solo parcela activa visible');
                return next;
              });
            }}
            className={`w-8 h-8 rounded flex items-center justify-center transition-colors ${
              showAllParcels ? 'text-[#4edea3] bg-[#242a3a]/70' : 'text-[#bcc9cd] hover:text-[#dde2f8]'
            }`}
            title="Mostrar todas las parcelas o solo la activa"
          >
            <Layers className="w-4 h-4" />
          </button>
          <button
            type="button"
            aria-label="Medir Distancia"
            onClick={() => {
              if (cadMode !== 'off') {
                resetCadSelection();
                setCadMode('off');
              }
              setMeasureMode((prev) => {
                const next = !prev;
                if (!next) setMeasurePts([]);
                onNotify(next ? 'Regla activa: toca puntos sobre el mapa satelital' : 'Regla desactivada');
                return next;
              });
            }}
            className={`w-8 h-8 rounded flex items-center justify-center transition-colors ${
              measureMode ? 'text-[#ffb95f] bg-[#242a3a]' : 'text-[#bcc9cd] hover:text-[#dde2f8]'
            }`}
            title="Medir distancia libre sobre el mapa"
          >
            <Ruler className="w-4 h-4" />
          </button>
          <button
            type="button"
            aria-label="OSNAP CAD / Mover y Alinear Parcela"
            onClick={handleToggleCadTool}
            className={`w-8 h-8 rounded flex items-center justify-center transition-colors ${
              cadMode !== 'off'
                ? 'text-[#003640] bg-[#4cd7f6]'
                : 'text-[#bcc9cd] hover:text-[#4cd7f6]'
            }`}
            title="Herramienta CAD OSNAP: mover, alinear linderos y evitar superposición"
          >
            <Magnet className="w-4 h-4" />
          </button>
          <button
            type="button"
            aria-label="Centrar GPS"
            onClick={handleCenterOnGps}
            className="w-8 h-8 rounded flex items-center justify-center text-[#4edea3] hover:text-[#6ffbbe] active:bg-[#242a3a] transition-colors"
            title="Centrar en ubicación GPS"
          >
            <Crosshair className="w-4 h-4" />
          </button>
          <button
            type="button"
            aria-label="Guía GPS al vértice"
            onClick={() => {
              setShowGpsGuide((prev) => {
                const next = !prev;
                onNotify(next ? 'Guía GPS al vértice activada' : 'Guía GPS desactivada (navegación libre)');
                return next;
              });
            }}
            className={`w-8 h-8 rounded flex items-center justify-center transition-colors ${
              showGpsGuide ? 'text-[#003824] bg-[#4edea3]' : 'text-[#bcc9cd] hover:text-[#4edea3]'
            }`}
            title="Mostrar u ocultar línea guía desde GPS al vértice seleccionado"
          >
            <Compass className="w-4 h-4" />
          </button>
        </div>

        {/* Right Floating Zoom & Base Layer Controls */}
        <div className="absolute bottom-[168px] right-3 flex flex-col gap-1.5 z-10">
          <button
            type="button"
            onClick={handleCycleBaseLayer}
            className={`w-10 h-10 rounded-xl backdrop-blur-xl flex items-center justify-center shadow-lg active:scale-95 transition-transform border border-[#242a3a] ${
              baseLayer === 'cad_dark'
                ? 'bg-[#242a3a] text-[#ffb95f]'
                : 'bg-[#151b2b]/90 text-[#4cd7f6]'
            }`}
            title="Cambiar Mapa Base (Esri / Híbrido / Google / CAD)"
          >
            <Satellite className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => handleZoomBy(1.2)}
            className="w-10 h-10 rounded-xl bg-[#151b2b]/90 backdrop-blur-xl flex items-center justify-center text-[#dde2f8] hover:text-[#4cd7f6] shadow-lg active:scale-95 transition-transform border border-[#242a3a]"
            title="Acercar Zoom"
          >
            <Plus className="w-5 h-5" />
          </button>
          <button
            type="button"
            onClick={() => handleZoomBy(-1.2)}
            className="w-10 h-10 rounded-xl bg-[#151b2b]/90 backdrop-blur-xl flex items-center justify-center text-[#dde2f8] hover:text-[#4cd7f6] shadow-lg active:scale-95 transition-transform border border-[#242a3a]"
            title="Alejar Zoom"
          >
            <Minus className="w-5 h-5" />
          </button>
        </div>

        {/* Bottom CAD OSNAP Dock OR Selected Parcel Telemetry Card / Empty State */}
        <div className="absolute bottom-3 inset-x-3 z-20">
          {cadMode !== 'off' && activeParcel ? (
            <div className="bg-[#151b2b]/95 backdrop-blur-xl rounded-xl p-2.5 shadow-2xl flex flex-col gap-2 border border-[#4cd7f6]/55">
              {/* Header: Active tool modes + Undo + Close */}
              <div className="flex items-center justify-between gap-1.5">
                <div className="flex items-center gap-1 min-w-0">
                  <button
                    type="button"
                    onClick={() => handleSwitchCadSubMode('move_p2p')}
                    className={`px-2 py-1 rounded font-stitch-mono text-[9.5px] font-bold flex items-center gap-1 ${
                      cadMode === 'move_p2p'
                        ? 'bg-[#4cd7f6] text-[#003640]'
                        : 'bg-[#242a3a] text-[#bcc9cd]'
                    }`}
                  >
                    <Move className="w-3 h-3" />
                    <span>Mover P→P</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleSwitchCadSubMode('align_2p')}
                    className={`px-2 py-1 rounded font-stitch-mono text-[9.5px] font-bold ${
                      cadMode === 'align_2p'
                        ? 'bg-[#4cd7f6] text-[#003640]'
                        : 'bg-[#242a3a] text-[#bcc9cd]'
                    }`}
                  >
                    Alinear 2P
                  </button>
                  <button
                    type="button"
                    onClick={() => handleSwitchCadSubMode('edit_vertex')}
                    className={`px-2 py-1 rounded font-stitch-mono text-[9.5px] font-bold ${
                      cadMode === 'edit_vertex'
                        ? 'bg-[#4cd7f6] text-[#003640]'
                        : 'bg-[#242a3a] text-[#bcc9cd]'
                    }`}
                  >
                    Vértice
                  </button>
                </div>

                <div className="flex items-center gap-1 shrink-0">
                  {undoStack.length > 0 && (
                    <button
                      type="button"
                      onClick={handleUndoCad}
                      className="w-7 h-7 rounded bg-[#242a3a] text-[#ffb95f] flex items-center justify-center"
                      title={`Deshacer (${undoStack.length})`}
                    >
                      <Undo2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={handleToggleCadTool}
                    className="w-7 h-7 rounded bg-[#242a3a] text-[#bcc9cd] flex items-center justify-center"
                    title="Cerrar CAD OSNAP"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              {/* OSNAP toggles + Anti-overlap lock */}
              <div className="flex items-center gap-1 overflow-x-auto no-scrollbar">
                {OSNAP_MODES.map((m) => {
                  const on = osnapEnabled[m];
                  return (
                    <button
                      key={m}
                      type="button"
                      onClick={() =>
                        setOsnapEnabled((prev) => ({ ...prev, [m]: !prev[m] }))
                      }
                      className="px-1.5 py-0.5 rounded font-stitch-mono text-[9px] font-bold border shrink-0 transition-colors"
                      style={{
                        borderColor: on ? OSNAP_MODE_COLOR[m] : '#2f3445',
                        backgroundColor: on ? `${OSNAP_MODE_COLOR[m]}22` : '#0d1322',
                        color: on ? OSNAP_MODE_COLOR[m] : '#869397',
                      }}
                    >
                      {OSNAP_SHORT_LABEL[m]}
                    </button>
                  );
                })}
                <button
                  type="button"
                  onClick={() => setBlockOverlap((b) => !b)}
                  className={`ml-auto px-1.5 py-0.5 rounded font-stitch-mono text-[9px] font-bold border flex items-center gap-0.5 shrink-0 ${
                    blockOverlap
                      ? 'border-[#4edea3] bg-[#4edea3]/15 text-[#4edea3]'
                      : 'border-[#ffb95f] bg-[#ffb95f]/15 text-[#ffb95f]'
                  }`}
                  title="Bloquear superposición de linderos vecinos"
                >
                  {blockOverlap ? (
                    <ShieldCheck className="w-3 h-3" />
                  ) : (
                    <ShieldAlert className="w-3 h-3" />
                  )}
                  <span>{blockOverlap ? 'Sin solape' : 'Libre'}</span>
                </button>
              </div>

              {/* Step guidance or Confirmation QA/QC panel */}
              {cadStep !== 'confirm' ? (
                <div className="bg-[#080e1d] border border-[#242a3a] rounded-lg px-2.5 py-2 flex items-center justify-between gap-2 font-stitch-mono text-[10px]">
                  <span className="text-[#dde2f8] leading-snug">
                    {cadStep === 'pick_base1' &&
                      (cadMode === 'move_p2p'
                        ? `1/2 Toca vértice o centro base de ${activeParcel.code}`
                        : cadMode === 'align_2p'
                          ? `1/4 Toca Base 1 de ${activeParcel.code}`
                          : `1/2 Toca el vértice a mover en ${activeParcel.code}`)}
                    {cadStep === 'pick_target1' &&
                      `Toca punto OSNAP destino para ${cadBase1?.label ?? 'Base 1'}`}
                    {cadStep === 'pick_base2' &&
                      `3/4 Toca Base 2 (otro vértice de ${activeParcel.code})`}
                    {cadStep === 'pick_target2' &&
                      `4/4 Toca 2do punto del lindero vecino`}
                  </span>
                  {cadBase1 && (
                    <button
                      type="button"
                      onClick={resetCadSelection}
                      className="px-2 py-1 rounded bg-[#242a3a] text-[#ffb95f] font-bold shrink-0 flex items-center gap-1"
                    >
                      <RotateCcw className="w-3 h-3" />
                      <span>Reiniciar</span>
                    </button>
                  )}
                </div>
              ) : (
                cadPreview && (
                  <div className="space-y-1.5">
                    <div
                      className={`rounded-lg px-2.5 py-1.5 border font-stitch-mono text-[10px] flex items-center justify-between gap-2 ${
                        cadPreview.overlap.hasOverlap ||
                        cadPreview.overlap.hasDuplicateVertices ||
                        cadPreview.overlap.hasSelfIntersection
                          ? 'bg-rose-500/15 border-rose-500/60 text-rose-200'
                          : 'bg-[#00a572]/15 border-[#4edea3]/60 text-[#4edea3]'
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="font-bold truncate">{cadPreview.summary}</div>
                        <div className="text-[9.5px] opacity-95 flex items-center gap-1">
                          {cadPreview.overlap.hasOverlap ? (
                            <>
                              <AlertTriangle className="w-3 h-3 shrink-0" />
                              <span>
                                Solape: {cadPreview.overlap.totalOverlapAreaM2.toFixed(2)} m² (
                                {cadPreview.overlap.overlappingParcels
                                  .map((o) => o.code)
                                  .join(', ')}
                                )
                              </span>
                            </>
                          ) : cadPreview.overlap.hasDuplicateVertices ? (
                            <span>Vértices duplicados dentro de la parcela</span>
                          ) : cadPreview.overlap.hasSelfIntersection ? (
                            <span>Auto-intersección de linderos detectada</span>
                          ) : (
                            <span>
                              ✓ 0.00 m² solape
                              {cadPreview.overlap.sharedVertexMatches > 0
                                ? ` · ${cadPreview.overlap.sharedVertexMatches} vértice(s) coincidente(s)`
                                : ''}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>

                    {/* Micro-nudge buttons (±0.10 m) + Apply / Cancel */}
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => handleNudgePreview(-0.1, 0)}
                        className="w-8 h-9 rounded bg-[#242a3a] text-[#dde2f8] flex items-center justify-center"
                        title="Oeste -0.10m"
                      >
                        <ArrowLeft className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleNudgePreview(0, 0.1)}
                        className="w-8 h-9 rounded bg-[#242a3a] text-[#dde2f8] flex items-center justify-center"
                        title="Norte +0.10m"
                      >
                        <ArrowUp className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleNudgePreview(0, -0.1)}
                        className="w-8 h-9 rounded bg-[#242a3a] text-[#dde2f8] flex items-center justify-center"
                        title="Sur -0.10m"
                      >
                        <ArrowDown className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleNudgePreview(0.1, 0)}
                        className="w-8 h-9 rounded bg-[#242a3a] text-[#dde2f8] flex items-center justify-center"
                        title="Este +0.10m"
                      >
                        <ArrowRight className="w-3.5 h-3.5" />
                      </button>

                      <button
                        type="button"
                        onClick={resetCadSelection}
                        className="px-2.5 h-9 rounded bg-[#242a3a] text-[#bcc9cd] font-stitch-headline text-[10.5px] font-bold uppercase shrink-0"
                      >
                        Rehacer
                      </button>
                      <button
                        type="button"
                        onClick={handleApplyCadAdjustment}
                        disabled={
                          !onUpdateParcelVertices ||
                          (blockOverlap &&
                            (cadPreview.overlap.hasOverlap ||
                              cadPreview.overlap.hasDuplicateVertices ||
                              cadPreview.overlap.hasSelfIntersection))
                        }
                        className="flex-1 h-9 rounded bg-[#4edea3] hover:bg-[#6ffbbe] text-[#003824] font-stitch-headline text-[11px] font-bold uppercase flex items-center justify-center gap-1 disabled:opacity-40"
                      >
                        <Check className="w-4 h-4" />
                        <span>Aplicar</span>
                      </button>
                    </div>
                  </div>
                )
              )}
            </div>
          ) : activeParcel ? (
            <div className="bg-[#191f2f]/95 backdrop-blur-xl rounded-xl p-3 shadow-2xl flex flex-col gap-2 border border-[#2f3445]/80">
              <div className="flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => flyToParcel(activeParcel)}
                  className="flex items-center gap-1.5 min-w-0 text-left"
                  title="Hacer zoom a esta parcela"
                >
                  <span className="w-2.5 h-2.5 rounded-full bg-[#06b6d4] animate-pulse shrink-0" />
                  <span className="font-stitch-headline text-[17px] font-semibold text-[#dde2f8] truncate">
                    {activeParcel.code}
                  </span>
                  <span className="bg-[#242a3a] text-[#4cd7f6] font-stitch-mono text-[9px] px-1.5 py-0.5 rounded font-bold uppercase shrink-0">
                    {activeParcel.zoneTag}
                  </span>
                </button>
                <span className="font-stitch-mono text-[10px] text-[#bcc9cd] shrink-0">
                  {activeParcel.geoCenterText}
                </span>
              </div>

              <div className="grid grid-cols-3 gap-2 bg-[#080e1d]/85 p-2 rounded">
                <div className="flex flex-col">
                  <span className="text-[9.5px] text-[#869397] uppercase tracking-wider">Superficie</span>
                  <span className="font-stitch-mono text-[13px] text-[#dde2f8] font-semibold">
                    {activeParcel.areaGraficaM2.toLocaleString('en-US', { minimumFractionDigits: 2 })}{' '}
                    <span className="text-[10px] text-[#869397]">m²</span>
                  </span>
                </div>
                <div className="flex flex-col">
                  <span className="text-[9.5px] text-[#869397] uppercase tracking-wider">Perímetro</span>
                  <span className="font-stitch-mono text-[13px] text-[#dde2f8] font-semibold">
                    {activeParcel.perimeterM.toFixed(2)} <span className="text-[10px] text-[#869397]">m</span>
                  </span>
                </div>
                <div className="flex flex-col">
                  <span className="text-[9.5px] text-[#869397] uppercase tracking-wider">Linderos</span>
                  <span className="font-stitch-mono text-[13px] text-[#4edea3] font-semibold">
                    {activeParcel.vertices.length} Vértices
                  </span>
                </div>
              </div>

              <div className="flex items-center gap-2 pt-0.5">
                <button
                  type="button"
                  onClick={() => onStakeVertex(selectedVertexId || activeParcel.vertices[0]?.id || 'V-01')}
                  className="h-11 px-3 rounded bg-[#242a3a] text-[#4cd7f6] hover:bg-[#33394a] flex items-center justify-center gap-1.5 font-stitch-headline text-[11.5px] font-bold uppercase transition-colors shrink-0"
                  title="Abrir Localización GPS para el vértice seleccionado"
                >
                  <Crosshair className="w-4 h-4" />
                  <span>Localizar</span>
                </button>
                <button
                  type="button"
                  onClick={onOpenParcel}
                  className="flex-1 h-11 bg-[#06b6d4] hover:bg-[#4cd7f6] text-[#003640] font-stitch-headline text-[12.5px] uppercase tracking-wider rounded font-bold flex items-center justify-center gap-1.5 transition-colors shadow-md"
                >
                  <span>Abrir Parcela</span>
                  <ArrowRight className="w-4 h-4" />
                </button>
              </div>
            </div>
          ) : (
            <div className="bg-[#191f2f]/95 backdrop-blur-xl rounded-xl p-3 shadow-2xl flex flex-col gap-2 border border-[#2f3445]/80">
              <div className="flex items-center justify-between gap-2">
                <span className="font-stitch-headline text-[14.5px] font-semibold text-[#dde2f8] truncate">
                  {project ? `${project.name} · Sin parcelas` : 'Sin proyecto seleccionado'}
                </span>
                <span className="font-stitch-mono text-[9.5px] px-1.5 py-0.5 rounded bg-[#242a3a] text-[#ffb95f] font-bold">
                  {project ? 'VACÍO' : 'LOCAL'}
                </span>
              </div>
              <p className="font-stitch-mono text-[10.5px] text-[#bcc9cd] leading-snug">
                {project
                  ? 'Este proyecto está vacío. Puedes capturar el primer punto GNSS ahora o abrir tus proyectos.'
                  : 'Selecciona o crea un proyecto en la pantalla de inicio para comenzar.'}
              </p>
              <div className="flex items-center gap-2 pt-0.5">
                <button
                  type="button"
                  onClick={onOpenProjects}
                  className="flex-1 h-10 rounded bg-[#242a3a] hover:bg-[#33394a] text-[#dde2f8] font-stitch-headline text-[11.5px] font-bold uppercase"
                >
                  Ir a Proyectos
                </button>
                {project && onCreateStarterParcel && (
                  <button
                    type="button"
                    onClick={onCreateStarterParcel}
                    className="flex-1 h-10 rounded bg-[#4edea3] hover:bg-[#6ffbbe] text-[#003824] font-stitch-headline text-[11.5px] font-bold uppercase"
                  >
                    + Capturar 1er Punto GPS
                  </button>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Marca discreta de derechos de autor en visor móvil (incluido modo satelital) */}
        <GeoGisCopyright variant="map" className="absolute bottom-0.5 right-3 z-20 text-[8px] py-0" />

        {/* Multi-Parcel Project Explorer Drawer (like Desktop ParcelList) */}
        {showParcelDrawer && (
          <div className="absolute inset-0 z-30 bg-[#080e1d]/80 backdrop-blur-sm flex flex-col justify-end">
            <div className="bg-[#151b2b] border-t border-[#2f3445] rounded-t-2xl max-h-[75%] flex flex-col shadow-2xl">
              <div className="px-4 py-3 border-b border-[#242a3a] flex items-center justify-between">
                <div>
                  <h3 className="font-stitch-headline text-[15px] font-bold text-[#dde2f8]">
                    Parcelas del Proyecto ({parcels.length})
                  </h3>
                  <span className="font-stitch-mono text-[10px] text-[#869397]">
                    {project?.name || 'Sin proyecto'}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setShowParcelDrawer(false)}
                  className="w-8 h-8 rounded-lg bg-[#242a3a] text-[#bcc9cd] flex items-center justify-center"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="px-3 pt-2.5 pb-1.5">
                <div className="relative flex items-center">
                  <Search className="w-4 h-4 absolute left-3 text-[#869397]" />
                  <input
                    type="text"
                    value={parcelSearch}
                    onChange={(e) => setParcelSearch(e.target.value)}
                    placeholder="Buscar código, sector o propietario..."
                    className="w-full h-9 bg-[#080e1d] border border-[#242a3a] rounded-lg pl-9 pr-3 font-stitch-mono text-[11.5px] text-[#dde2f8] placeholder:text-[#869397] outline-none focus:border-[#4cd7f6]/60"
                  />
                </div>
              </div>

              <div className="flex-1 overflow-y-auto no-scrollbar p-3 space-y-2">
                {filteredParcels.map((p) => {
                  const isSel = Boolean(activeParcel && p.id === activeParcel.id);
                  const v0 = p.vertices[0];
                  return (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => {
                        onSelectParcel(p.id);
                        flyToParcel(p);
                        setShowParcelDrawer(false);
                        onNotify(`Enfocando Parcela ${p.code}`);
                      }}
                      className={`w-full text-left p-2.5 rounded-xl border transition-colors ${
                        isSel
                          ? 'bg-[#242a3a] border-[#4cd7f6]/60'
                          : 'bg-[#0d1322] border-[#242a3a] hover:bg-[#191f2f]'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span
                            className={`w-2 h-2 rounded-full shrink-0 ${
                              isSel ? 'bg-[#4cd7f6]' : 'bg-[#4edea3]'
                            }`}
                          />
                          <span className="font-stitch-headline text-[14px] font-bold text-[#dde2f8] truncate">
                            {p.code}
                          </span>
                          <span className="font-stitch-mono text-[9px] px-1.5 py-0.5 rounded bg-[#151b2b] text-[#4cd7f6]">
                            {p.vertices.length}V
                          </span>
                        </div>
                        <span className="font-stitch-mono text-[11px] font-bold text-[#4edea3] shrink-0">
                          {p.areaGraficaM2.toLocaleString('en-US', { minimumFractionDigits: 2 })} m²
                        </span>
                      </div>
                      <div className="flex items-center justify-between mt-1 font-stitch-mono text-[10px] text-[#869397]">
                        <span className="truncate">{p.owner}</span>
                        {v0 && (
                          <span className="shrink-0 ml-2">
                            E:{formatCoord(crsMode === 'regven' ? v0.esteRegven : v0.estePsad56)}
                          </span>
                        )}
                      </div>
                    </button>
                  );
                })}
                {filteredParcels.length === 0 && (
                  <p className="text-center font-stitch-mono text-[11px] text-[#869397] py-6">
                    No se encontraron parcelas con &quot;{parcelSearch}&quot;
                  </p>
                )}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
