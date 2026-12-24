'use client';

import { useEffect, useRef, useState } from 'react';
import type { LiveGnssFix } from '@/components/geogis6-mobile/data/fieldData';
import { useNativeCompassOrientation } from '@/lib/mobileNativeGnss';

export type EnuVec3 = [number, number, number];

export interface CameraEnuBasis {
  right: EnuVec3;
  up: EnuVec3;
  forward: EnuVec3;
  topForward: EnuVec3;
}

export interface ComputedOrientationBasis {
  basis: CameraEnuBasis;
  cameraHeadingDeg: number;
  flatHeadingDeg: number;
  cameraPitchDeg: number;
  cameraRollDeg: number;
}

export interface ArScreenProjection {
  inFront: boolean;
  inView: boolean;
  uPct: number;
  vPct: number;
  relAzimuthDeg: number;
  relElevationDeg: number;
  slantDistanceM: number;
}

export function normalizeAngle360(deg: number): number {
  if (!Number.isFinite(deg)) return 0;
  return ((deg % 360) + 360) % 360;
}

export function computeRelativeBearing(
  targetAzimuthDeg: number,
  deviceHeadingDeg: number,
): number {
  let diff = normalizeAngle360(targetAzimuthDeg - deviceHeadingDeg);
  if (diff > 180) diff -= 360;
  return diff;
}

export function smoothHeadingDeg(
  prevDeg: number | null,
  nextDeg: number,
  alpha = 0.25,
): number {
  const cleanNext = normalizeAngle360(nextDeg);
  if (prevDeg === null || !Number.isFinite(prevDeg)) return cleanNext;
  const p = (normalizeAngle360(prevDeg) * Math.PI) / 180;
  const n = (cleanNext * Math.PI) / 180;
  const sin = (1 - alpha) * Math.sin(p) + alpha * Math.sin(n);
  const cos = (1 - alpha) * Math.cos(p) + alpha * Math.cos(n);
  return normalizeAngle360((Math.atan2(sin, cos) * 180) / Math.PI);
}

/**
 * Regional WMM2025 fit for Venezuela (anchored to Caracas 10.48N, -66.90W, -11.80 deg at 2025.0).
 * Negative means Magnetic North lies West of True North.
 */
export function estimateVenezuelaDeclinationDeg(
  lat: number,
  lng: number,
  dateMs: number = Date.now(),
): number {
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return -11.8;
  const decimalYear = 1970 + dateMs / (365.2425 * 24 * 3600 * 1000);
  const d =
    -11.8 -
    0.5 * (lng - -66.9) -
    0.16 * (lat - 10.48) -
    0.14 * (decimalYear - 2025.0);
  return Math.max(-25, Math.min(25, Math.round(d * 100) / 100));
}

/**
 * UTM grid meridian convergence (gamma = (lambda - lambda0) * sin(phi)).
 * Subtract from True North azimuth to obtain UTM Grid North azimuth.
 */
export function computeUtmMeridianConvergenceDeg(
  latDeg: number,
  lngDeg: number,
  huso = 19,
): number {
  if (!Number.isFinite(latDeg) || !Number.isFinite(lngDeg)) return 0;
  const h = [18, 19, 20, 21].includes(Number(huso)) ? Number(huso) : 19;
  const lon0 = h * 6 - 183;
  const gamma = (lngDeg - lon0) * Math.sin((latDeg * Math.PI) / 180);
  return Math.round(gamma * 1000) / 1000;
}

export function rotateEnuVecClockwise(v: EnuVec3, deg: number): EnuVec3 {
  const rad = (deg * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return [v[0] * c + v[1] * s, -v[0] * s + v[1] * c, v[2]];
}

export function rotateCameraBasisClockwise(
  basis: CameraEnuBasis,
  deg: number,
): CameraEnuBasis {
  if (!Number.isFinite(deg) || Math.abs(deg) < 1e-6) return basis;
  return {
    right: rotateEnuVecClockwise(basis.right, deg),
    up: rotateEnuVecClockwise(basis.up, deg),
    forward: rotateEnuVecClockwise(basis.forward, deg),
    topForward: rotateEnuVecClockwise(basis.topForward, deg),
  };
}

function normalizeVec3(v: EnuVec3): EnuVec3 {
  const len = Math.hypot(v[0], v[1], v[2]);
  if (len < 1e-9) return [0, 0, 0];
  return [v[0] / len, v[1] / len, v[2] / len];
}

function crossVec3(a: EnuVec3, b: EnuVec3): EnuVec3 {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function smoothCameraBasis(
  prev: CameraEnuBasis | null,
  next: CameraEnuBasis,
  alpha = 0.32,
): CameraEnuBasis {
  if (!prev) return next;
  const lerpNorm = (a: EnuVec3, b: EnuVec3): EnuVec3 =>
    normalizeVec3([
      (1 - alpha) * a[0] + alpha * b[0],
      (1 - alpha) * a[1] + alpha * b[1],
      (1 - alpha) * a[2] + alpha * b[2],
    ]);

  const fwd = lerpNorm(prev.forward, next.forward);
  const upHint = lerpNorm(prev.up, next.up);
  // Re-orthonormalize right = forward x upHint, up = right x forward
  const right = normalizeVec3(crossVec3(fwd, upHint));
  const up = normalizeVec3(crossVec3(right, fwd));
  const topForward = lerpNorm(prev.topForward, next.topForward);
  if (
    Math.hypot(right[0], right[1], right[2]) < 0.5 ||
    Math.hypot(up[0], up[1], up[2]) < 0.5
  ) {
    return next;
  }
  return { right, up, forward: fwd, topForward };
}

/**
 * Exact W3C DeviceOrientation intrinsic Z-X'-Y'' rotation matrix R = Rz(alpha) * Rx(beta) * Ry(gamma).
 * Device frame: +X right, +Y top, +Z out of screen; rear camera looks along -Z.
 * World frame:  +X East,  +Y North, +Z Up.
 */
export function computeDeviceOrientationBasis(
  alphaDeg: number,
  betaDeg: number,
  gammaDeg: number,
  screenAngleDeg = 0,
): ComputedOrientationBasis {
  const a = (alphaDeg * Math.PI) / 180;
  const b = (betaDeg * Math.PI) / 180;
  const g = (gammaDeg * Math.PI) / 180;

  const ca = Math.cos(a);
  const sa = Math.sin(a);
  const cb = Math.cos(b);
  const sb = Math.sin(b);
  const cg = Math.cos(g);
  const sg = Math.sin(g);

  // R = Rz(alpha) * Rx(beta) * Ry(gamma)
  const r00 = ca * cg - sa * sb * sg;
  const r01 = -sa * cb;
  const r02 = ca * sg + sa * sb * cg;

  const r10 = sa * cg + ca * sb * sg;
  const r11 = ca * cb;
  const r12 = sa * sg - ca * sb * cg;

  const r20 = -cb * sg;
  const r21 = sb;
  const r22 = cb * cg;

  let right: EnuVec3 = [r00, r10, r20];
  let up: EnuVec3 = [r01, r11, r21];
  const forward: EnuVec3 = [-r02, -r12, -r22];
  const topForward: EnuVec3 = [r01, r11, r21];

  // Apply screen rotation in device XY plane (Rz(-screenAngle)) when rotated to landscape
  if (Number.isFinite(screenAngleDeg) && Math.abs(screenAngleDeg) > 1e-3) {
    const sRad = (-screenAngleDeg * Math.PI) / 180;
    const cs = Math.cos(sRad);
    const ss = Math.sin(sRad);
    const origR = right;
    const origU = up;
    right = [
      origR[0] * cs + origU[0] * ss,
      origR[1] * cs + origU[1] * ss,
      origR[2] * cs + origU[2] * ss,
    ];
    up = [
      -origR[0] * ss + origU[0] * cs,
      -origR[1] * ss + origU[1] * cs,
      -origR[2] * ss + origU[2] * cs,
    ];
  }

  const cameraHeadingDeg = normalizeAngle360(
    (Math.atan2(forward[0], forward[1]) * 180) / Math.PI,
  );
  const flatHeadingDeg = normalizeAngle360(
    (Math.atan2(topForward[0], topForward[1]) * 180) / Math.PI,
  );
  const clampedFwdZ = Math.max(-1, Math.min(1, forward[2]));
  const cameraPitchDeg = (Math.asin(clampedFwdZ) * 180) / Math.PI;
  const cameraRollDeg = (Math.atan2(right[2], up[2]) * 180) / Math.PI;

  return {
    basis: { right, up, forward, topForward },
    cameraHeadingDeg,
    flatHeadingDeg,
    cameraPitchDeg,
    cameraRollDeg,
  };
}

/**
 * Isotropic pinhole camera projection of an ENU vector (dE, dN, dZ) into AR container percentage coordinates.
 */
export function projectEnuTargetToArScreen(params: {
  dE: number;
  dN: number;
  dZ: number;
  basis: CameraEnuBasis;
  hfovDeg: number;
  aspectRatio: number;
}): ArScreenProjection {
  const { dE, dN, dZ, basis, hfovDeg, aspectRatio } = params;
  const slantDistanceM = Math.hypot(dE, dN, dZ);

  const xCam = dE * basis.right[0] + dN * basis.right[1] + dZ * basis.right[2];
  const yCam = dE * basis.up[0] + dN * basis.up[1] + dZ * basis.up[2];
  const zCam = dE * basis.forward[0] + dN * basis.forward[1] + dZ * basis.forward[2];

  const relAzimuthDeg = (Math.atan2(xCam, zCam) * 180) / Math.PI;
  const relElevationDeg =
    (Math.atan2(yCam, Math.hypot(xCam, zCam)) * 180) / Math.PI;

  if (zCam <= 0.05) {
    return {
      inFront: false,
      inView: false,
      uPct: xCam >= 0 ? 100 : 0,
      vPct: 50,
      relAzimuthDeg,
      relElevationDeg,
      slantDistanceM,
    };
  }

  const safeHfov = Math.max(25, Math.min(95, Number.isFinite(hfovDeg) ? hfovDeg : 52));
  const safeAspect = Math.max(0.3, Number.isFinite(aspectRatio) ? aspectRatio : 0.75);
  const tanHalfH = Math.tan((safeHfov * Math.PI) / 360);
  const tanHalfV = tanHalfH / safeAspect;

  const uPct = 50 + 50 * (xCam / zCam / tanHalfH);
  const vPct = 50 - 50 * (yCam / zCam / tanHalfV);
  const inView = uPct >= 3 && uPct <= 97 && vPct >= 5 && vPct <= 95;

  return {
    inFront: true,
    inView,
    uPct,
    vPct,
    relAzimuthDeg,
    relElevationDeg,
    slantDistanceM,
  };
}

const CARDINALS_ES = ['N', 'NE', 'E', 'SE', 'S', 'SO', 'O', 'NO'] as const;

export function getCardinalDirection(azimuthDeg: number): string {
  const idx = Math.round(normalizeAngle360(azimuthDeg) / 45) % 8;
  return CARDINALS_ES[idx];
}

export function formatFieldDistance(meters: number): string {
  if (!Number.isFinite(meters) || meters < 0) return '--';
  if (meters < 10) return `${meters.toFixed(2)} m`;
  if (meters < 1000) return `${meters.toFixed(1)} m`;
  return `${(meters / 1000).toFixed(2)} km`;
}

const RADAR_SCALE_STEPS = [
  0.5, 1, 2, 5, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000,
];

export function selectRadarScaleMeters(distanceMeters: number): {
  outerM: number;
  midM: number;
  innerM: number;
} {
  if (!Number.isFinite(distanceMeters) || distanceMeters <= 0.35) {
    return { outerM: 0.5, midM: 0.25, innerM: 0.1 };
  }
  const targetOuter = distanceMeters * 1.15;
  const outerM =
    RADAR_SCALE_STEPS.find((step) => step >= targetOuter) ??
    RADAR_SCALE_STEPS[RADAR_SCALE_STEPS.length - 1];
  return {
    outerM,
    midM: Math.round(outerM * 0.5 * 100) / 100,
    innerM: Math.round(outerM * 0.25 * 100) / 100,
  };
}

export type DirectionTurnType =
  | 'arrived'
  | 'straight'
  | 'right'
  | 'left'
  | 'back'
  | 'azimuth_only';

export function getDirectionGuidance(
  distanceM: number,
  targetAzimuthDeg: number,
  deviceHeadingDeg: number | null,
  toleranceM = 2.0,
): {
  headline: string;
  sublabel: string;
  turnType: DirectionTurnType;
  relativeDeg: number | null;
} {
  const cardinal = getCardinalDirection(targetAzimuthDeg);
  const azRounded = Math.round(normalizeAngle360(targetAzimuthDeg));

  if (Number.isFinite(distanceM) && distanceM <= toleranceM) {
    return {
      headline: '¡En el punto!',
      sublabel: `Dentro de tolerancia (${formatFieldDistance(distanceM)})`,
      turnType: 'arrived',
      relativeDeg:
        deviceHeadingDeg !== null
          ? computeRelativeBearing(targetAzimuthDeg, deviceHeadingDeg)
          : null,
    };
  }

  if (deviceHeadingDeg === null || !Number.isFinite(deviceHeadingDeg)) {
    return {
      headline: `Rumbo ${cardinal} (${azRounded}°)`,
      sublabel: `Camina hacia el ${cardinal} · ${formatFieldDistance(distanceM)}`,
      turnType: 'azimuth_only',
      relativeDeg: null,
    };
  }

  const rel = computeRelativeBearing(targetAzimuthDeg, deviceHeadingDeg);
  const absRel = Math.abs(rel);

  if (absRel <= 15) {
    return {
      headline: 'Sigue de frente',
      sublabel: `Alineado ${cardinal} (${azRounded}°) · ${formatFieldDistance(distanceM)}`,
      turnType: 'straight',
      relativeDeg: rel,
    };
  }
  if (rel > 15 && rel <= 135) {
    return {
      headline: `Gira ${Math.round(rel)}° derecha`,
      sublabel: `Objetivo al ${cardinal} (${azRounded}°) · ${formatFieldDistance(distanceM)}`,
      turnType: 'right',
      relativeDeg: rel,
    };
  }
  if (rel < -15 && rel >= -135) {
    return {
      headline: `Gira ${Math.round(absRel)}° izquierda`,
      sublabel: `Objetivo al ${cardinal} (${azRounded}°) · ${formatFieldDistance(distanceM)}`,
      turnType: 'left',
      relativeDeg: rel,
    };
  }
  return {
    headline: 'Detrás de ti · Da la vuelta',
    sublabel: `Objetivo al ${cardinal} (${azRounded}°) · ${formatFieldDistance(distanceM)}`,
    turnType: 'back',
    relativeDeg: rel,
  };
}

export interface GnssSampleInput {
  lat: number;
  lng: number;
  alt: number;
  accuracy: number;
  esteRegven: number;
  norteRegven: number;
}

export function computeWeightedGnssAverage(samples: GnssSampleInput[]): {
  lat: number;
  lng: number;
  alt: number;
  accuracy: number;
  esteRegven: number;
  norteRegven: number;
  sampleCount: number;
} {
  if (!samples || samples.length === 0) {
    throw new Error('Se requiere al menos una muestra GNSS');
  }
  let sumW = 0;
  let latSum = 0;
  let lngSum = 0;
  let altSum = 0;
  let estSum = 0;
  let norSum = 0;
  let bestAcc = Infinity;

  for (const s of samples) {
    const acc = Math.max(0.5, Number.isFinite(s.accuracy) ? s.accuracy : 5);
    if (acc < bestAcc) bestAcc = acc;
    const w = 1 / (acc * acc);
    sumW += w;
    latSum += s.lat * w;
    lngSum += s.lng * w;
    altSum += s.alt * w;
    estSum += s.esteRegven * w;
    norSum += s.norteRegven * w;
  }

  return {
    lat: latSum / sumW,
    lng: lngSum / sumW,
    alt: Math.round((altSum / sumW) * 100) / 100,
    accuracy: Math.round((bestAcc / Math.sqrt(samples.length)) * 100) / 100,
    esteRegven: Math.round((estSum / sumW) * 1000) / 1000,
    norteRegven: Math.round((norSum / sumW) * 1000) / 1000,
    sampleCount: samples.length,
  };
}

export type CompassSource =
  | 'native_rotation_vector'
  | 'magnetometer'
  | 'gps_course'
  | 'none';

export interface DeviceCompassOptions {
  mode?: 'radar' | 'ar';
  huso?: number;
  userTrimDeg?: number;
}

export interface DeviceCompassState {
  headingDeg: number | null;
  trueHeadingDeg: number | null;
  cameraPitchDeg: number | null;
  cameraRollDeg: number | null;
  declinationDeg: number;
  convergenceDeg: number;
  magAccuracy: number | null;
  camBasisGrid: CameraEnuBasis | null;
  isAbsolute: boolean;
  source: CompassSource;
}

export function useDeviceCompass(
  gnssFix: LiveGnssFix,
  options?: DeviceCompassOptions,
): DeviceCompassState {
  const mode = options?.mode ?? 'radar';
  const huso = options?.huso ?? 19;
  const userTrimDeg = options?.userTrimDeg ?? 0;

  const nativeOrient = useNativeCompassOrientation(true);
  const estDeclination = estimateVenezuelaDeclinationDeg(gnssFix.lat, gnssFix.lng);
  const convergenceDeg = computeUtmMeridianConvergenceDeg(gnssFix.lat, gnssFix.lng, huso);

  const [state, setState] = useState<DeviceCompassState>({
    headingDeg: null,
    trueHeadingDeg: null,
    cameraPitchDeg: null,
    cameraRollDeg: null,
    declinationDeg: estDeclination,
    convergenceDeg,
    magAccuracy: null,
    camBasisGrid: null,
    isAbsolute: false,
    source: 'none',
  });

  const smoothHeadingRef = useRef<number | null>(null);
  const smoothBasisRef = useRef<CameraEnuBasis | null>(null);
  const lastNativeTsRef = useRef<number>(0);
  const lastMagTsRef = useRef<number>(0);
  const hasAbsoluteRef = useRef<boolean>(false);

  const optionsRef = useRef({ mode, huso, userTrimDeg, estDeclination, convergenceDeg });
  optionsRef.current = { mode, huso, userTrimDeg, estDeclination, convergenceDeg };

  // 1) Primary source: Native Android hardware-fused TYPE_ROTATION_VECTOR (already True North ENU)
  useEffect(() => {
    if (!nativeOrient || !nativeOrient.available) return;
    lastNativeTsRef.current = Date.now();
    lastMagTsRef.current = Date.now();

    const { mode: curMode, userTrimDeg: curTrim, convergenceDeg: curConv } = optionsRef.current;
    // Native plugin already rotated Magnetic -> True North using GeomagneticField.
    // Convert True North -> UTM Grid North: subtract meridian convergence, add user trim.
    const gridAdjustDeg = -curConv + curTrim;

    const rawTrueBasis: CameraEnuBasis = {
      right: nativeOrient.camRight,
      up: nativeOrient.camUp,
      forward: nativeOrient.camForward,
      topForward: nativeOrient.camUp,
    };
    const gridBasisRaw = rotateCameraBasisClockwise(rawTrueBasis, gridAdjustDeg);
    const smoothedBasis = smoothCameraBasis(smoothBasisRef.current, gridBasisRaw, 0.32);
    smoothBasisRef.current = smoothedBasis;

    const useCameraHeading = curMode === 'ar' || Math.abs(nativeOrient.cameraPitchDeg) < 45;
    const rawTrueHdg = useCameraHeading
      ? nativeOrient.cameraAzimuthTrueDeg
      : nativeOrient.flatAzimuthTrueDeg;
    const rawGridHdg = normalizeAngle360(rawTrueHdg + gridAdjustDeg);
    const smoothedGridHdg = smoothHeadingDeg(smoothHeadingRef.current, rawGridHdg, 0.3);
    smoothHeadingRef.current = smoothedGridHdg;

    setState({
      headingDeg: smoothedGridHdg,
      trueHeadingDeg: normalizeAngle360(rawTrueHdg),
      cameraPitchDeg: nativeOrient.cameraPitchDeg,
      cameraRollDeg: nativeOrient.cameraRollDeg,
      declinationDeg: nativeOrient.declinationDeg,
      convergenceDeg: curConv,
      magAccuracy: nativeOrient.magAccuracy,
      camBasisGrid: smoothedBasis,
      isAbsolute: true,
      source: 'native_rotation_vector',
    });
  }, [nativeOrient]);

  // 2) Fallback source: WebView 3D DeviceOrientation (strictly isolating absolute vs relative)
  useEffect(() => {
    if (typeof window === 'undefined') return;

    const getScreenAngle = (): number => {
      const anyScreen = window.screen as Screen & { orientation?: { angle?: number } };
      if (typeof anyScreen?.orientation?.angle === 'number') {
        return anyScreen.orientation.angle;
      }
      const winOrient = (window as Window & { orientation?: number }).orientation;
      return typeof winOrient === 'number' ? winOrient : 0;
    };

    const handleOrientation = (ev: DeviceOrientationEvent) => {
      // Skip WebView listener while native rotation vector is actively updating
      if (Date.now() - lastNativeTsRef.current < 3000) return;

      const anyEv = ev as DeviceOrientationEvent & {
        webkitCompassHeading?: number;
        absolute?: boolean;
      };
      const isAbsoluteEvent =
        ev.type === 'deviceorientationabsolute' ||
        anyEv.absolute === true ||
        typeof anyEv.webkitCompassHeading === 'number';

      if (isAbsoluteEvent) {
        hasAbsoluteRef.current = true;
      } else if (hasAbsoluteRef.current) {
        // Ignore relative deviceorientation events once absolute events are available
        return;
      }

      const {
        mode: curMode,
        userTrimDeg: curTrim,
        estDeclination: curDecl,
        convergenceDeg: curConv,
      } = optionsRef.current;

      const hasFullEuler =
        typeof ev.alpha === 'number' &&
        typeof ev.beta === 'number' &&
        typeof ev.gamma === 'number' &&
        Number.isFinite(ev.alpha) &&
        Number.isFinite(ev.beta) &&
        Number.isFinite(ev.gamma);

      let rawTrueHeading: number | null = null;
      let gridBasis: CameraEnuBasis | null = null;
      let cameraPitchDeg: number | null = null;
      let cameraRollDeg: number | null = null;

      if (typeof anyEv.webkitCompassHeading === 'number' && Number.isFinite(anyEv.webkitCompassHeading)) {
        // iOS webkitCompassHeading is already True North; do NOT add declination again
        rawTrueHeading = normalizeAngle360(anyEv.webkitCompassHeading);
        if (hasFullEuler) {
          const computed = computeDeviceOrientationBasis(
            ev.alpha!,
            ev.beta!,
            ev.gamma!,
            getScreenAngle(),
          );
          const alignDelta = rawTrueHeading - (curMode === 'ar' ? computed.cameraHeadingDeg : computed.flatHeadingDeg);
          const gridRotDeg = alignDelta - curConv + curTrim;
          gridBasis = smoothCameraBasis(
            smoothBasisRef.current,
            rotateCameraBasisClockwise(computed.basis, gridRotDeg),
            0.32,
          );
          smoothBasisRef.current = gridBasis;
          cameraPitchDeg = Math.round(computed.cameraPitchDeg * 10) / 10;
          cameraRollDeg = Math.round(computed.cameraRollDeg * 10) / 10;
        }
      } else if (hasFullEuler) {
        const computed = computeDeviceOrientationBasis(
          ev.alpha!,
          ev.beta!,
          ev.gamma!,
          getScreenAngle(),
        );
        // Android deviceorientationabsolute is Magnetic North -> rotate by declination to True North
        const magToTrueDeg = isAbsoluteEvent ? curDecl : 0;
        const magToGridDeg = magToTrueDeg - curConv + curTrim;

        const useCameraHdg = curMode === 'ar' || Math.abs(ev.beta!) > 45;
        const rawMagHeading = useCameraHdg
          ? computed.cameraHeadingDeg
          : computed.flatHeadingDeg;
        rawTrueHeading = normalizeAngle360(rawMagHeading + magToTrueDeg);

        gridBasis = smoothCameraBasis(
          smoothBasisRef.current,
          rotateCameraBasisClockwise(computed.basis, magToGridDeg),
          0.32,
        );
        smoothBasisRef.current = gridBasis;
        cameraPitchDeg = Math.round(computed.cameraPitchDeg * 10) / 10;
        cameraRollDeg = Math.round(computed.cameraRollDeg * 10) / 10;
      } else if (typeof ev.alpha === 'number' && Number.isFinite(ev.alpha)) {
        const magToTrueDeg = isAbsoluteEvent ? curDecl : 0;
        rawTrueHeading = normalizeAngle360(360 - ev.alpha + magToTrueDeg);
      }

      if (rawTrueHeading === null) return;
      lastMagTsRef.current = Date.now();
      const rawGridHdg = normalizeAngle360(rawTrueHeading - curConv + curTrim);
      const smoothedGridHdg = smoothHeadingDeg(smoothHeadingRef.current, rawGridHdg, 0.3);
      smoothHeadingRef.current = smoothedGridHdg;

      setState({
        headingDeg: smoothedGridHdg,
        trueHeadingDeg: rawTrueHeading,
        cameraPitchDeg,
        cameraRollDeg,
        declinationDeg: curDecl,
        convergenceDeg: curConv,
        magAccuracy: null,
        camBasisGrid: gridBasis,
        isAbsolute: isAbsoluteEvent,
        source: 'magnetometer',
      });
    };

    window.addEventListener(
      'deviceorientationabsolute',
      handleOrientation as EventListener,
      true,
    );
    window.addEventListener('deviceorientation', handleOrientation, true);

    return () => {
      window.removeEventListener(
        'deviceorientationabsolute',
        handleOrientation as EventListener,
        true,
      );
      window.removeEventListener('deviceorientation', handleOrientation, true);
    };
  }, []);

  // 3) Last-resort fallback: GPS course over ground when moving and no magnetometer is fresh
  useEffect(() => {
    const magRecent = Date.now() - lastMagTsRef.current < 4000;
    if (magRecent) return;

    if (
      gnssFix.isLiveHardware &&
      typeof gnssFix.heading === 'number' &&
      Number.isFinite(gnssFix.heading) &&
      (gnssFix.speed ?? 0) >= 0.4
    ) {
      const gridHdg = normalizeAngle360(gnssFix.heading - convergenceDeg + userTrimDeg);
      const smoothed = smoothHeadingDeg(smoothHeadingRef.current, gridHdg, 0.35);
      smoothHeadingRef.current = smoothed;
      setState({
        headingDeg: smoothed,
        trueHeadingDeg: normalizeAngle360(gnssFix.heading),
        cameraPitchDeg: null,
        cameraRollDeg: null,
        declinationDeg: estDeclination,
        convergenceDeg,
        magAccuracy: null,
        camBasisGrid: null,
        isAbsolute: true,
        source: 'gps_course',
      });
    }
  }, [
    convergenceDeg,
    estDeclination,
    gnssFix.heading,
    gnssFix.isLiveHardware,
    gnssFix.speed,
    gnssFix.timestamp,
    userTrimDeg,
  ]);

  return state;
}
