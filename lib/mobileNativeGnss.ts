'use client';

import { useEffect, useState } from 'react';
import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';

export type NativeConstellation =
  | 'GPS'
  | 'GLONASS'
  | 'GALILEO'
  | 'BEIDOU'
  | 'QZSS'
  | 'SBAS'
  | 'NAVIC'
  | 'OTHER';

export interface NativeSatelliteInfo {
  prn: string;
  svid: number;
  constellation: NativeConstellation;
  elevationDeg: number;
  azimuthDeg: number;
  cn0DbHz: number;
  usedInFix: boolean;
  hasEphemeris: boolean;
  hasAlmanac: boolean;
  carrierFrequencyMhz: number | null;
}

export interface NativeGnssSnapshot {
  available: boolean;
  running: boolean;
  permissionDenied: boolean;
  satellites: NativeSatelliteInfo[];
  usedCount: number;
  visibleCount: number;
  pdop: number | null;
  hdop: number | null;
  vdop: number | null;
  fixQuality: number | null;
  geoidSeparationM: number | null;
  timestamp: number;
}

export interface NativeGnssLocation {
  available: boolean;
  lat: number;
  lng: number;
  alt: number;
  accuracy: number;
  verticalAccuracy: number | null;
  speed: number | null;
  bearing: number | null;
  provider: string;
  isMock: boolean;
  fixQuality: number | null;
  geoidSeparationM: number | null;
  timestamp: number;
}

export interface NativeCompassOrientation {
  available: boolean;
  cameraAzimuthTrueDeg: number;
  flatAzimuthTrueDeg: number;
  cameraPitchDeg: number;
  cameraRollDeg: number;
  declinationDeg: number;
  magAccuracy: number;
  camRight: [number, number, number];
  camUp: [number, number, number];
  camForward: [number, number, number];
  timestamp: number;
}

interface GeoGisGnssStatusEvent {
  satellites?: NativeSatelliteInfo[];
  usedCount?: number;
  visibleCount?: number;
  pdop?: number | null;
  hdop?: number | null;
  vdop?: number | null;
  fixQuality?: number | null;
  geoidSeparationM?: number | null;
  timestamp?: number;
}

interface GeoGisGnssLocationEvent {
  available?: boolean;
  lat?: number;
  lng?: number;
  alt?: number;
  accuracy?: number;
  verticalAccuracy?: number | null;
  speed?: number | null;
  bearing?: number | null;
  provider?: string;
  isMock?: boolean;
  fixQuality?: number | null;
  geoidSeparationM?: number | null;
  timestamp?: number;
}

interface GeoGisCompassOrientationEvent {
  available?: boolean;
  cameraAzimuthTrueDeg?: number;
  flatAzimuthTrueDeg?: number;
  cameraPitchDeg?: number;
  cameraRollDeg?: number;
  declinationDeg?: number;
  magAccuracy?: number;
  camRight?: number[];
  camUp?: number[];
  camForward?: number[];
  timestamp?: number;
}

interface GeoGisGnssPluginInterface {
  start(): Promise<{ started: boolean; permissionDenied?: boolean }>;
  stop(): Promise<void>;
  getStatus(): Promise<GeoGisGnssStatusEvent>;
  getLastLocation(): Promise<GeoGisGnssLocationEvent>;
  getOrientation(): Promise<GeoGisCompassOrientationEvent>;
  addListener(
    eventName: 'gnssStatus',
    listenerFunc: (event: GeoGisGnssStatusEvent) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'gnssLocation',
    listenerFunc: (event: GeoGisGnssLocationEvent) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'compassOrientation',
    listenerFunc: (event: GeoGisCompassOrientationEvent) => void,
  ): Promise<PluginListenerHandle>;
}

const GeoGisGnss = registerPlugin<GeoGisGnssPluginInterface>('GeoGisGnss');

// Ref-counted lifecycle so mounting/unmounting secondary screens never stops the native GNSS listeners
let activeConsumers = 0;
let startedPromise: Promise<{ started: boolean; permissionDenied?: boolean }> | null = null;

function isNativePluginReady(): boolean {
  return (
    typeof window !== 'undefined' &&
    Capacitor.isNativePlatform() &&
    Capacitor.isPluginAvailable('GeoGisGnss')
  );
}

async function acquireNativeGnss(): Promise<{ started: boolean; permissionDenied?: boolean }> {
  activeConsumers += 1;
  if (!startedPromise) {
    startedPromise = GeoGisGnss.start().catch(() => ({ started: false, permissionDenied: false }));
  }
  return startedPromise;
}

function releaseNativeGnss(): void {
  activeConsumers = Math.max(0, activeConsumers - 1);
  if (activeConsumers === 0 && startedPromise) {
    startedPromise = null;
    void GeoGisGnss.stop().catch(() => {});
  }
}

const INITIAL_SNAPSHOT: NativeGnssSnapshot = {
  available: false,
  running: false,
  permissionDenied: false,
  satellites: [],
  usedCount: 0,
  visibleCount: 0,
  pdop: null,
  hdop: null,
  vdop: null,
  fixQuality: null,
  geoidSeparationM: null,
  timestamp: 0,
};

function sanitizeConstellation(val: unknown): NativeConstellation {
  switch (val) {
    case 'GPS':
    case 'GLONASS':
    case 'GALILEO':
    case 'BEIDOU':
    case 'QZSS':
    case 'SBAS':
    case 'NAVIC':
      return val;
    default:
      return 'OTHER';
  }
}

function normalizeEventToSnapshot(
  ev: GeoGisGnssStatusEvent,
  running: boolean,
): NativeGnssSnapshot {
  const sats = Array.isArray(ev.satellites)
    ? ev.satellites.map((s) => ({
        prn: String(s.prn || `S${s.svid ?? 0}`),
        svid: Number(s.svid || 0),
        constellation: sanitizeConstellation(s.constellation),
        elevationDeg: Number(s.elevationDeg || 0),
        azimuthDeg: Number(s.azimuthDeg || 0),
        cn0DbHz: Number(s.cn0DbHz || 0),
        usedInFix: Boolean(s.usedInFix),
        hasEphemeris: Boolean(s.hasEphemeris),
        hasAlmanac: Boolean(s.hasAlmanac),
        carrierFrequencyMhz:
          typeof s.carrierFrequencyMhz === 'number' &&
          Number.isFinite(s.carrierFrequencyMhz) &&
          s.carrierFrequencyMhz > 0
            ? Math.round(s.carrierFrequencyMhz * 100) / 100
            : null,
      }))
    : [];

  return {
    available: true,
    running,
    permissionDenied: false,
    satellites: sats,
    usedCount:
      typeof ev.usedCount === 'number'
        ? ev.usedCount
        : sats.filter((s) => s.usedInFix).length,
    visibleCount:
      typeof ev.visibleCount === 'number' ? ev.visibleCount : sats.length,
    pdop: typeof ev.pdop === 'number' && Number.isFinite(ev.pdop) ? ev.pdop : null,
    hdop: typeof ev.hdop === 'number' && Number.isFinite(ev.hdop) ? ev.hdop : null,
    vdop: typeof ev.vdop === 'number' && Number.isFinite(ev.vdop) ? ev.vdop : null,
    fixQuality:
      typeof ev.fixQuality === 'number' && Number.isFinite(ev.fixQuality) ? ev.fixQuality : null,
    geoidSeparationM:
      typeof ev.geoidSeparationM === 'number' && Number.isFinite(ev.geoidSeparationM)
        ? ev.geoidSeparationM
        : null,
    timestamp: Number(ev.timestamp || Date.now()),
  };
}

function normalizeLocationEvent(ev: GeoGisGnssLocationEvent): NativeGnssLocation | null {
  if (
    !ev ||
    ev.available === false ||
    typeof ev.lat !== 'number' ||
    typeof ev.lng !== 'number' ||
    !Number.isFinite(ev.lat) ||
    !Number.isFinite(ev.lng)
  ) {
    return null;
  }

  return {
    available: true,
    lat: ev.lat,
    lng: ev.lng,
    alt: typeof ev.alt === 'number' && Number.isFinite(ev.alt) ? ev.alt : 0,
    accuracy:
      typeof ev.accuracy === 'number' && Number.isFinite(ev.accuracy) && ev.accuracy > 0
        ? ev.accuracy
        : 3.5,
    verticalAccuracy:
      typeof ev.verticalAccuracy === 'number' && Number.isFinite(ev.verticalAccuracy)
        ? ev.verticalAccuracy
        : null,
    speed: typeof ev.speed === 'number' && Number.isFinite(ev.speed) ? ev.speed : null,
    bearing: typeof ev.bearing === 'number' && Number.isFinite(ev.bearing) ? ev.bearing : null,
    provider: typeof ev.provider === 'string' ? ev.provider : 'gps',
    isMock: Boolean(ev.isMock),
    fixQuality:
      typeof ev.fixQuality === 'number' && Number.isFinite(ev.fixQuality) ? ev.fixQuality : null,
    geoidSeparationM:
      typeof ev.geoidSeparationM === 'number' && Number.isFinite(ev.geoidSeparationM)
        ? ev.geoidSeparationM
        : null,
    timestamp: Number(ev.timestamp || Date.now()),
  };
}

function toVec3(raw: unknown): [number, number, number] | null {
  if (!Array.isArray(raw) || raw.length < 3) return null;
  const x = Number(raw[0]);
  const y = Number(raw[1]);
  const z = Number(raw[2]);
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return null;
  return [x, y, z];
}

function normalizeOrientationEvent(
  ev: GeoGisCompassOrientationEvent,
): NativeCompassOrientation | null {
  if (!ev || ev.available === false) return null;
  const camRight = toVec3(ev.camRight);
  const camUp = toVec3(ev.camUp);
  const camForward = toVec3(ev.camForward);
  if (!camRight || !camUp || !camForward) return null;

  return {
    available: true,
    cameraAzimuthTrueDeg: Number(ev.cameraAzimuthTrueDeg ?? 0),
    flatAzimuthTrueDeg: Number(ev.flatAzimuthTrueDeg ?? 0),
    cameraPitchDeg: Number(ev.cameraPitchDeg ?? 0),
    cameraRollDeg: Number(ev.cameraRollDeg ?? 0),
    declinationDeg: Number(ev.declinationDeg ?? -11.8),
    magAccuracy:
      typeof ev.magAccuracy === 'number' && Number.isFinite(ev.magAccuracy) ? ev.magAccuracy : 0,
    camRight,
    camUp,
    camForward,
    timestamp: Number(ev.timestamp || Date.now()),
  };
}

export function useNativeGnssStatus(active = true): NativeGnssSnapshot {
  const [snapshot, setSnapshot] = useState<NativeGnssSnapshot>(INITIAL_SNAPSHOT);

  useEffect(() => {
    if (!active || !isNativePluginReady()) {
      return;
    }

    let cancelled = false;
    let listenerHandle: PluginListenerHandle | null = null;

    setSnapshot((prev) => ({ ...prev, available: true }));

    void (async () => {
      try {
        listenerHandle = await GeoGisGnss.addListener('gnssStatus', (ev) => {
          if (!cancelled) {
            setSnapshot(normalizeEventToSnapshot(ev, true));
          }
        });

        const startRes = await acquireNativeGnss();
        if (cancelled) return;

        if (startRes?.permissionDenied) {
          setSnapshot((prev) => ({
            ...prev,
            available: true,
            running: false,
            permissionDenied: true,
          }));
          return;
        }

        const current = await GeoGisGnss.getStatus().catch(() => null);
        if (!cancelled && current) {
          setSnapshot(normalizeEventToSnapshot(current, Boolean(startRes?.started ?? true)));
        } else if (!cancelled) {
          setSnapshot((prev) => ({
            ...prev,
            available: true,
            running: Boolean(startRes?.started ?? true),
          }));
        }
      } catch {
        if (!cancelled) {
          setSnapshot((prev) => ({ ...prev, running: false }));
        }
      }
    })();

    return () => {
      cancelled = true;
      void listenerHandle?.remove().catch(() => {});
      releaseNativeGnss();
    };
  }, [active]);

  return snapshot;
}

export function useNativeGnssLocation(active = true): NativeGnssLocation | null {
  const [location, setLocation] = useState<NativeGnssLocation | null>(null);

  useEffect(() => {
    if (!active || !isNativePluginReady()) {
      return;
    }

    let cancelled = false;
    let listenerHandle: PluginListenerHandle | null = null;

    void (async () => {
      try {
        listenerHandle = await GeoGisGnss.addListener('gnssLocation', (ev) => {
          if (cancelled) return;
          const norm = normalizeLocationEvent(ev);
          if (norm) setLocation(norm);
        });

        await acquireNativeGnss();
        if (cancelled) return;

        const last = await GeoGisGnss.getLastLocation().catch(() => null);
        if (!cancelled && last) {
          const norm = normalizeLocationEvent(last);
          if (norm) setLocation(norm);
        }
      } catch {
        // ignore if plugin unavailable
      }
    })();

    return () => {
      cancelled = true;
      void listenerHandle?.remove().catch(() => {});
      releaseNativeGnss();
    };
  }, [active]);

  return location;
}

export function useNativeCompassOrientation(active = true): NativeCompassOrientation | null {
  const [orientation, setOrientation] = useState<NativeCompassOrientation | null>(null);

  useEffect(() => {
    if (!active || !isNativePluginReady()) {
      return;
    }

    let cancelled = false;
    let listenerHandle: PluginListenerHandle | null = null;

    void (async () => {
      try {
        listenerHandle = await GeoGisGnss.addListener('compassOrientation', (ev) => {
          if (cancelled) return;
          const norm = normalizeOrientationEvent(ev);
          if (norm) setOrientation(norm);
        });

        await acquireNativeGnss();
        if (cancelled) return;

        const current = await GeoGisGnss.getOrientation().catch(() => null);
        if (!cancelled && current) {
          const norm = normalizeOrientationEvent(current);
          if (norm) setOrientation(norm);
        }
      } catch {
        // ignore if plugin unavailable
      }
    })();

    return () => {
      cancelled = true;
      void listenerHandle?.remove().catch(() => {});
      releaseNativeGnss();
    };
  }, [active]);

  return orientation;
}
