/**
 * Pure planar UTM geometry engine for CAD-style OSNAP, rigid parcel moves,
 * 2-point boundary alignment, single-vertex editing, and exact overlap QA/QC.
 * Zero React/OpenLayers dependencies so it executes directly in Node tests.
 */

export type OsnapMode =
  | 'endpoint'
  | 'midpoint'
  | 'intersection'
  | 'perpendicular'
  | 'nearest'
  | 'center';

export type OsnapEnabledMap = Record<OsnapMode, boolean>;

export const DEFAULT_OSNAP_ENABLED: OsnapEnabledMap = {
  endpoint: true,
  midpoint: true,
  intersection: true,
  perpendicular: true,
  nearest: true,
  center: true,
};

export const OSNAP_SHORT_LABEL: Record<OsnapMode, string> = {
  endpoint: 'END',
  midpoint: 'MID',
  intersection: 'INT',
  perpendicular: 'PER',
  nearest: 'NEA',
  center: 'CEN',
};

const OSNAP_PRIORITY: Record<OsnapMode, number> = {
  endpoint: 1,
  intersection: 2,
  midpoint: 3,
  perpendicular: 4,
  center: 5,
  nearest: 6,
};

export interface UtmPoint {
  e: number;
  n: number;
}

export interface SnapParcelVertex {
  id: string;
  shortId: string;
  esteRegven: number;
  norteRegven: number;
}

export interface SnapParcelInput {
  id: string;
  code: string;
  geometryType?: 'cerrada' | 'abierta' | 'puntos';
  vertices: SnapParcelVertex[];
}

export interface OsnapCandidate {
  mode: OsnapMode;
  e: number;
  n: number;
  distM: number;
  parcelId: string;
  parcelCode: string;
  label: string;
  vertexId?: string;
}

export interface OsnapGuidePoint {
  mode: 'endpoint' | 'midpoint' | 'center';
  e: number;
  n: number;
  parcelId: string;
  label: string;
}

export interface RigidMoveResult {
  vertices: UtmPoint[];
  dE: number;
  dN: number;
  distanceM: number;
  azimuthDeg: number;
}

export interface AlignTwoPointsResult {
  vertices: UtmPoint[];
  dE: number;
  dN: number;
  rotationDeg: number;
  distanceM: number;
}

export interface MoveVertexResult {
  vertices: UtmPoint[];
  dE: number;
  dN: number;
  distanceM: number;
}

export interface ParcelOverlapInfo {
  parcelId: string;
  code: string;
  overlapAreaM2: number;
  crossingPoints: UtmPoint[];
}

export interface OverlapCheckResult {
  hasOverlap: boolean;
  totalOverlapAreaM2: number;
  overlappingParcels: ParcelOverlapInfo[];
  sharedVertexMatches: number;
  hasDuplicateVertices: boolean;
  hasSelfIntersection: boolean;
}

interface Segment2D {
  ax: number;
  ay: number;
  bx: number;
  by: number;
  parcelId: string;
  parcelCode: string;
  labelA: string;
  labelB: string;
}

function round3(val: number): number {
  return Math.round(val * 1000) / 1000;
}

function round2(val: number): number {
  return Math.round(val * 100) / 100;
}

function normalizeAzimuth360(deg: number): number {
  if (!Number.isFinite(deg)) return 0;
  return ((deg % 360) + 360) % 360;
}

function dist(a: UtmPoint, b: UtmPoint): number {
  return Math.hypot(b.e - a.e, b.n - a.n);
}

function cross(ax: number, ay: number, bx: number, by: number): number {
  return ax * by - ay * bx;
}

function signedArea(ring: UtmPoint[]): number {
  const n = ring.length;
  if (n < 3) return 0;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % n];
    sum += a.e * b.n - b.e * a.n;
  }
  return sum / 2;
}

export function computePolygonAreaM2(ring: UtmPoint[]): number {
  return Math.abs(signedArea(ring));
}

export function computePolygonCentroid(ring: UtmPoint[]): UtmPoint {
  const n = ring.length;
  if (n === 0) return { e: 0, n: 0 };
  if (n < 3) {
    let se = 0;
    let sn = 0;
    for (const pt of ring) {
      se += pt.e;
      sn += pt.n;
    }
    return { e: round3(se / n), n: round3(sn / n) };
  }

  let aSum = 0;
  let ce = 0;
  let cn = 0;
  for (let i = 0; i < n; i++) {
    const p = ring[i];
    const q = ring[(i + 1) % n];
    const f = p.e * q.n - q.e * p.n;
    aSum += f;
    ce += (p.e + q.e) * f;
    cn += (p.n + q.n) * f;
  }

  if (Math.abs(aSum) < 1e-6) {
    let se = 0;
    let sn = 0;
    for (const pt of ring) {
      se += pt.e;
      sn += pt.n;
    }
    return { e: round3(se / n), n: round3(sn / n) };
  }

  const denom = 3 * aSum;
  return { e: round3(ce / denom), n: round3(cn / denom) };
}

function getParcelSegments(parcel: SnapParcelInput): Segment2D[] {
  const verts = parcel.vertices;
  const n = verts.length;
  if (n < 2 || parcel.geometryType === 'puntos') return [];
  const isClosed = parcel.geometryType !== 'abierta' && n >= 3;
  const count = isClosed ? n : n - 1;
  const segs: Segment2D[] = [];
  for (let i = 0; i < count; i++) {
    const a = verts[i];
    const b = verts[(i + 1) % n];
    if (
      !Number.isFinite(a.esteRegven) ||
      !Number.isFinite(a.norteRegven) ||
      !Number.isFinite(b.esteRegven) ||
      !Number.isFinite(b.norteRegven)
    ) {
      continue;
    }
    segs.push({
      ax: a.esteRegven,
      ay: a.norteRegven,
      bx: b.esteRegven,
      by: b.norteRegven,
      parcelId: parcel.id,
      parcelCode: parcel.code,
      labelA: a.shortId || a.id,
      labelB: b.shortId || b.id,
    });
  }
  return segs;
}

function projectPointOntoSegment(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): { e: number; n: number; t: number; distM: number } {
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  if (len2 < 1e-12) {
    return { e: ax, n: ay, t: 0, distM: Math.hypot(px - ax, py - ay) };
  }
  const t = ((px - ax) * dx + (py - ay) * dy) / len2;
  const tc = Math.max(0, Math.min(1, t));
  const e = ax + tc * dx;
  const n = ay + tc * dy;
  return { e, n, t, distM: Math.hypot(px - e, py - n) };
}

function segmentIntersection(
  s1: Segment2D,
  s2: Segment2D,
  allowEndpoints: boolean,
): { e: number; n: number; t: number; u: number } | null {
  const dx1 = s1.bx - s1.ax;
  const dy1 = s1.by - s1.ay;
  const dx2 = s2.bx - s2.ax;
  const dy2 = s2.by - s2.ay;
  const denom = cross(dx1, dy1, dx2, dy2);
  if (Math.abs(denom) < 1e-9) return null;

  const rx = s2.ax - s1.ax;
  const ry = s2.ay - s1.ay;
  const t = cross(rx, ry, dx2, dy2) / denom;
  const u = cross(rx, ry, dx1, dy1) / denom;

  if (allowEndpoints) {
    if (t < -1e-6 || t > 1 + 1e-6 || u < -1e-6 || u > 1 + 1e-6) return null;
  } else {
    const eps = 1e-4;
    if (t <= eps || t >= 1 - eps || u <= eps || u >= 1 - eps) return null;
  }

  return {
    e: s1.ax + t * dx1,
    n: s1.ay + t * dy1,
    t,
    u,
  };
}

function segmentAABBOverlap(
  s1: Segment2D,
  s2: Segment2D,
  pad = 0.01,
): boolean {
  const minX1 = Math.min(s1.ax, s1.bx) - pad;
  const maxX1 = Math.max(s1.ax, s1.bx) + pad;
  const minY1 = Math.min(s1.ay, s1.by) - pad;
  const maxY1 = Math.max(s1.ay, s1.by) + pad;
  const minX2 = Math.min(s2.ax, s2.bx);
  const maxX2 = Math.max(s2.ax, s2.bx);
  const minY2 = Math.min(s2.ay, s2.by);
  const maxY2 = Math.max(s2.ay, s2.by);
  return !(maxX1 < minX2 || maxX2 < minX1 || maxY1 < minY2 || maxY2 < minY1);
}

/**
 * Finds the best AutoCAD-style OSNAP lock point within `toleranceM` of `cursor`.
 * Tie-breaking follows CAD priority: END > INT > MID > PER > CEN > NEA.
 */
export function findBestOsnap(params: {
  cursor: UtmPoint;
  toleranceM: number;
  parcels: SnapParcelInput[];
  excludeParcelId?: string | null;
  referencePoint?: UtmPoint | null;
  enabled: OsnapEnabledMap;
  includeActiveParcelVertices?: boolean;
  activeParcelId?: string | null;
  excludeVertexId?: string | null;
}): OsnapCandidate | null {
  const {
    cursor,
    toleranceM,
    parcels,
    excludeParcelId = null,
    referencePoint = null,
    enabled,
    includeActiveParcelVertices = false,
    activeParcelId = null,
    excludeVertexId = null,
  } = params;

  if (!Number.isFinite(cursor.e) || !Number.isFinite(cursor.n) || toleranceM <= 0) {
    return null;
  }

  let best: OsnapCandidate | null = null;
  const consider = (cand: OsnapCandidate) => {
    if (cand.distM > toleranceM) return;
    if (!best) {
      best = cand;
      return;
    }
    const priA = OSNAP_PRIORITY[cand.mode];
    const priB = OSNAP_PRIORITY[best.mode];
    if (priA < priB || (priA === priB && cand.distM < best.distM)) {
      best = cand;
    }
  };

  const neighborParcels = parcels.filter((p) => p.id !== excludeParcelId);
  const allNeighborSegments: Segment2D[] = [];
  const endpointCoords: UtmPoint[] = [];

  for (const parcel of neighborParcels) {
    const verts = parcel.vertices;

    // END: vertices
    for (const v of verts) {
      if (!Number.isFinite(v.esteRegven) || !Number.isFinite(v.norteRegven)) continue;
      endpointCoords.push({ e: v.esteRegven, n: v.norteRegven });
      if (enabled.endpoint) {
        const d = Math.hypot(cursor.e - v.esteRegven, cursor.n - v.norteRegven);
        if (d <= toleranceM) {
          consider({
            mode: 'endpoint',
            e: round3(v.esteRegven),
            n: round3(v.norteRegven),
            distM: d,
            parcelId: parcel.id,
            parcelCode: parcel.code,
            label: `END · ${parcel.code} ${v.shortId || v.id}`,
            vertexId: v.id,
          });
        }
      }
    }

    // CEN: polygon centroid
    if (enabled.center && verts.length >= 3 && parcel.geometryType !== 'abierta' && parcel.geometryType !== 'puntos') {
      const c = computePolygonCentroid(
        verts.map((v) => ({ e: v.esteRegven, n: v.norteRegven })),
      );
      const d = Math.hypot(cursor.e - c.e, cursor.n - c.n);
      if (d <= toleranceM) {
        consider({
          mode: 'center',
          e: c.e,
          n: c.n,
          distM: d,
          parcelId: parcel.id,
          parcelCode: parcel.code,
          label: `CEN · ${parcel.code}`,
        });
      }
    }

    const segs = getParcelSegments(parcel);
    for (const seg of segs) {
      allNeighborSegments.push(seg);

      // MID: edge midpoint
      if (enabled.midpoint) {
        const me = (seg.ax + seg.bx) / 2;
        const mn = (seg.ay + seg.by) / 2;
        const d = Math.hypot(cursor.e - me, cursor.n - mn);
        if (d <= toleranceM) {
          consider({
            mode: 'midpoint',
            e: round3(me),
            n: round3(mn),
            distM: d,
            parcelId: parcel.id,
            parcelCode: parcel.code,
            label: `MID · ${parcel.code} ${seg.labelA}-${seg.labelB}`,
          });
        }
      }

      // PER: perpendicular foot from referencePoint onto edge
      if (enabled.perpendicular && referencePoint) {
        const proj = projectPointOntoSegment(
          referencePoint.e,
          referencePoint.n,
          seg.ax,
          seg.ay,
          seg.bx,
          seg.by,
        );
        if (proj.t > 0.001 && proj.t < 0.999) {
          const dCursor = Math.hypot(cursor.e - proj.e, cursor.n - proj.n);
          if (dCursor <= toleranceM) {
            consider({
              mode: 'perpendicular',
              e: round3(proj.e),
              n: round3(proj.n),
              distM: dCursor,
              parcelId: parcel.id,
              parcelCode: parcel.code,
              label: `PER · ${parcel.code} ${seg.labelA}-${seg.labelB}`,
            });
          }
        }
      }

      // NEA: closest point on edge to cursor
      if (enabled.nearest) {
        const proj = projectPointOntoSegment(
          cursor.e,
          cursor.n,
          seg.ax,
          seg.ay,
          seg.bx,
          seg.by,
        );
        if (proj.distM <= toleranceM) {
          consider({
            mode: 'nearest',
            e: round3(proj.e),
            n: round3(proj.n),
            distM: proj.distM,
            parcelId: parcel.id,
            parcelCode: parcel.code,
            label: `NEA · ${parcel.code} ${seg.labelA}-${seg.labelB}`,
          });
        }
      }
    }
  }

  // Optionally snap to other vertices of active parcel (e.g. single vertex editing)
  if (includeActiveParcelVertices && activeParcelId && enabled.endpoint) {
    const active = parcels.find((p) => p.id === activeParcelId);
    if (active) {
      for (const v of active.vertices) {
        if (excludeVertexId && v.id === excludeVertexId) continue;
        const d = Math.hypot(cursor.e - v.esteRegven, cursor.n - v.norteRegven);
        if (d <= toleranceM) {
          consider({
            mode: 'endpoint',
            e: round3(v.esteRegven),
            n: round3(v.norteRegven),
            distM: d,
            parcelId: active.id,
            parcelCode: active.code,
            label: `END · ${active.code} ${v.shortId || v.id}`,
            vertexId: v.id,
          });
        }
      }
    }
  }

  // INT: exact crossings between neighbor segments (skip trivial endpoint duplicates)
  if (enabled.intersection && allNeighborSegments.length >= 2) {
    const searchSegs = allNeighborSegments.filter((s) => {
      const proj = projectPointOntoSegment(cursor.e, cursor.n, s.ax, s.ay, s.bx, s.by);
      return proj.distM <= toleranceM * 1.5;
    });

    for (let i = 0; i < searchSegs.length; i++) {
      for (let j = i + 1; j < searchSegs.length; j++) {
        const s1 = searchSegs[i];
        const s2 = searchSegs[j];
        if (!segmentAABBOverlap(s1, s2, 0.01)) continue;
        const hit = segmentIntersection(s1, s2, false);
        if (!hit) continue;
        const d = Math.hypot(cursor.e - hit.e, cursor.n - hit.n);
        if (d > toleranceM) continue;
        const nearEnd = endpointCoords.some((ep) => Math.hypot(ep.e - hit.e, ep.n - hit.n) < 0.002);
        if (nearEnd) continue;
        consider({
          mode: 'intersection',
          e: round3(hit.e),
          n: round3(hit.n),
          distM: d,
          parcelId: s1.parcelId,
          parcelCode: s1.parcelCode,
          label:
            s1.parcelId === s2.parcelId
              ? `INT · ${s1.parcelCode}`
              : `INT · ${s1.parcelCode}×${s2.parcelCode}`,
        });
      }
    }
  }

  return best;
}

/**
 * Returns lightweight neighbor OSNAP guide markers for visual display in CAD mode.
 */
export function collectVisibleOsnapGuides(
  parcels: SnapParcelInput[],
  excludeParcelId: string | null,
  enabled: OsnapEnabledMap,
): OsnapGuidePoint[] {
  const guides: OsnapGuidePoint[] = [];
  for (const p of parcels) {
    if (p.id === excludeParcelId) continue;
    if (enabled.endpoint) {
      for (const v of p.vertices) {
        if (!Number.isFinite(v.esteRegven) || !Number.isFinite(v.norteRegven)) continue;
        guides.push({
          mode: 'endpoint',
          e: v.esteRegven,
          n: v.norteRegven,
          parcelId: p.id,
          label: v.shortId || v.id,
        });
      }
    }
    if (enabled.midpoint) {
      for (const seg of getParcelSegments(p)) {
        guides.push({
          mode: 'midpoint',
          e: (seg.ax + seg.bx) / 2,
          n: (seg.ay + seg.by) / 2,
          parcelId: p.id,
          label: '',
        });
      }
    }
    if (enabled.center && p.vertices.length >= 3 && p.geometryType !== 'abierta' && p.geometryType !== 'puntos') {
      const c = computePolygonCentroid(
        p.vertices.map((v) => ({ e: v.esteRegven, n: v.norteRegven })),
      );
      guides.push({
        mode: 'center',
        e: c.e,
        n: c.n,
        parcelId: p.id,
        label: p.code,
      });
    }
  }
  return guides;
}

/**
 * Pure rigid translation (0 rotation, 1.0 scale) matching base -> target in UTM meters.
 */
export function translateParcelRigid(
  vertices: UtmPoint[],
  base: UtmPoint,
  target: UtmPoint,
): RigidMoveResult {
  const dE = round3(target.e - base.e);
  const dN = round3(target.n - base.n);
  const moved = vertices.map((v) => ({
    e: round3(v.e + dE),
    n: round3(v.n + dN),
  }));
  const distanceM = round3(Math.hypot(dE, dN));
  const azimuthDeg = normalizeAzimuth360((Math.atan2(dE, dN) * 180) / Math.PI);
  return { vertices: moved, dE, dN, distanceM, azimuthDeg };
}

/**
 * Pure rigid 2-point boundary alignment (translation + rotation, NO scaling).
 * Aligns base1 -> target1 and rotates rigidly around target1 so vector (base1->base2)
 * matches direction of (target1->target2), preserving all lengths and area.
 */
export function alignParcelTwoPoints(
  vertices: UtmPoint[],
  base1: UtmPoint,
  target1: UtmPoint,
  base2: UtmPoint,
  target2: UtmPoint,
): AlignTwoPointsResult {
  const bDx = base2.e - base1.e;
  const bDy = base2.n - base1.n;
  const tDx = target2.e - target1.e;
  const tDy = target2.n - target1.n;
  const bLen = Math.hypot(bDx, bDy);
  const tLen = Math.hypot(tDx, tDy);

  if (bLen < 1e-6 || tLen < 1e-6) {
    const tr = translateParcelRigid(vertices, base1, target1);
    return {
      vertices: tr.vertices,
      dE: tr.dE,
      dN: tr.dN,
      rotationDeg: 0,
      distanceM: tr.distanceM,
    };
  }

  let rotRad = Math.atan2(tDy, tDx) - Math.atan2(bDy, bDx);
  while (rotRad > Math.PI) rotRad -= 2 * Math.PI;
  while (rotRad < -Math.PI) rotRad += 2 * Math.PI;

  const cosR = Math.cos(rotRad);
  const sinR = Math.sin(rotRad);

  const aligned = vertices.map((v) => {
    const dx = v.e - base1.e;
    const dy = v.n - base1.n;
    return {
      e: round3(target1.e + dx * cosR - dy * sinR),
      n: round3(target1.n + dx * sinR + dy * cosR),
    };
  });

  const dE = round3(target1.e - base1.e);
  const dN = round3(target1.n - base1.n);
  return {
    vertices: aligned,
    dE,
    dN,
    rotationDeg: Math.round(((rotRad * 180) / Math.PI) * 1000) / 1000,
    distanceM: round3(Math.hypot(dE, dN)),
  };
}

/**
 * Moves a single vertex to target UTM coordinates while keeping all other vertices fixed.
 */
export function moveSingleVertex(
  vertices: UtmPoint[],
  vertexIndex: number,
  target: UtmPoint,
): MoveVertexResult {
  const prev = vertices[vertexIndex] ?? target;
  const newE = round3(target.e);
  const newN = round3(target.n);
  const updated = vertices.map((v, idx) =>
    idx === vertexIndex ? { e: newE, n: newN } : { e: v.e, n: v.n },
  );
  const dE = round3(newE - prev.e);
  const dN = round3(newN - prev.n);
  return {
    vertices: updated,
    dE,
    dN,
    distanceM: round3(Math.hypot(dE, dN)),
  };
}

// ── Exact polygon triangulation (ear-clipping) + Sutherland-Hodgman overlap ──

function normalizeToCCW(ring: UtmPoint[]): UtmPoint[] {
  const clean: UtmPoint[] = [];
  for (const pt of ring) {
    if (!Number.isFinite(pt.e) || !Number.isFinite(pt.n)) continue;
    if (clean.length === 0 || dist(clean[clean.length - 1], pt) > 1e-6) {
      clean.push({ e: pt.e, n: pt.n });
    }
  }
  if (clean.length >= 2 && dist(clean[0], clean[clean.length - 1]) <= 1e-6) {
    clean.pop();
  }
  if (clean.length < 3) return clean;
  return signedArea(clean) < 0 ? [...clean].reverse() : clean;
}

function pointInTriangle(p: UtmPoint, a: UtmPoint, b: UtmPoint, c: UtmPoint): boolean {
  const c1 = cross(b.e - a.e, b.n - a.n, p.e - a.e, p.n - a.n);
  const c2 = cross(c.e - b.e, c.n - b.n, p.e - b.e, p.n - b.n);
  const c3 = cross(a.e - c.e, a.n - c.n, p.e - c.e, p.n - c.n);
  const eps = -1e-9;
  return c1 >= eps && c2 >= eps && c3 >= eps;
}

function triangulateCCW(rawRing: UtmPoint[]): Array<[UtmPoint, UtmPoint, UtmPoint]> {
  const poly = normalizeToCCW(rawRing);
  if (poly.length < 3) return [];
  if (poly.length === 3) return [[poly[0], poly[1], poly[2]]];

  const remaining = [...poly];
  const tris: Array<[UtmPoint, UtmPoint, UtmPoint]> = [];
  let guard = 0;

  while (remaining.length > 3 && guard < remaining.length * remaining.length + 10) {
    guard += 1;
    let clipped = false;
    const m = remaining.length;

    for (let i = 0; i < m; i++) {
      const a = remaining[(i - 1 + m) % m];
      const b = remaining[i];
      const c = remaining[(i + 1) % m];
      const cr = cross(b.e - a.e, b.n - a.n, c.e - b.e, c.n - b.n);
      if (cr <= 1e-10) continue; // reflex or collinear

      let hasInside = false;
      for (let j = 0; j < m; j++) {
        if (j === (i - 1 + m) % m || j === i || j === (i + 1) % m) continue;
        if (pointInTriangle(remaining[j], a, b, c)) {
          hasInside = true;
          break;
        }
      }
      if (hasInside) continue;

      tris.push([a, b, c]);
      remaining.splice(i, 1);
      clipped = true;
      break;
    }

    if (!clipped) {
      // Fallback: remove collinear/zero-area vertex if degenerate
      let removed = false;
      for (let i = 0; i < remaining.length; i++) {
        const a = remaining[(i - 1 + remaining.length) % remaining.length];
        const b = remaining[i];
        const c = remaining[(i + 1) % remaining.length];
        if (Math.abs(cross(b.e - a.e, b.n - a.n, c.e - b.e, c.n - b.n)) <= 1e-8) {
          remaining.splice(i, 1);
          removed = true;
          break;
        }
      }
      if (!removed) break;
    }
  }

  if (remaining.length === 3) {
    tris.push([remaining[0], remaining[1], remaining[2]]);
  }
  return tris;
}

function clipConvexPolygonAgainstEdge(
  subject: UtmPoint[],
  edgeA: UtmPoint,
  edgeB: UtmPoint,
): UtmPoint[] {
  if (subject.length === 0) return [];
  const out: UtmPoint[] = [];
  const ex = edgeB.e - edgeA.e;
  const ey = edgeB.n - edgeA.n;

  const isInside = (p: UtmPoint) => cross(ex, ey, p.e - edgeA.e, p.n - edgeA.n) >= -1e-9;

  const intersectLine = (s: UtmPoint, e: UtmPoint): UtmPoint => {
    const sx = e.e - s.e;
    const sy = e.n - s.n;
    const denom = cross(sx, sy, ex, ey);
    if (Math.abs(denom) < 1e-12) return e;
    const t = cross(edgeA.e - s.e, edgeA.n - s.n, ex, ey) / denom;
    return { e: s.e + t * sx, n: s.n + t * sy };
  };

  let prev = subject[subject.length - 1];
  let prevIn = isInside(prev);

  for (const cur of subject) {
    const curIn = isInside(cur);
    if (curIn) {
      if (!prevIn) out.push(intersectLine(prev, cur));
      out.push(cur);
    } else if (prevIn) {
      out.push(intersectLine(prev, cur));
    }
    prev = cur;
    prevIn = curIn;
  }

  return out;
}

function convexIntersectionArea(
  triA: [UtmPoint, UtmPoint, UtmPoint],
  triB: [UtmPoint, UtmPoint, UtmPoint],
): number {
  let poly: UtmPoint[] = [triA[0], triA[1], triA[2]];
  for (let i = 0; i < 3; i++) {
    poly = clipConvexPolygonAgainstEdge(poly, triB[i], triB[(i + 1) % 3]);
    if (poly.length < 3) return 0;
  }
  return computePolygonAreaM2(poly);
}

function computeAABB(ring: UtmPoint[]): { minE: number; maxE: number; minN: number; maxN: number } {
  let minE = Infinity;
  let maxE = -Infinity;
  let minN = Infinity;
  let maxN = -Infinity;
  for (const pt of ring) {
    if (pt.e < minE) minE = pt.e;
    if (pt.e > maxE) maxE = pt.e;
    if (pt.n < minN) minN = pt.n;
    if (pt.n > maxN) maxN = pt.n;
  }
  return { minE, maxE, minN, maxN };
}

function checkRingSelfIntersection(ring: UtmPoint[]): boolean {
  const n = ring.length;
  if (n < 4) return false;
  const segs: Segment2D[] = [];
  for (let i = 0; i < n; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % n];
    segs.push({
      ax: a.e,
      ay: a.n,
      bx: b.e,
      by: b.n,
      parcelId: '',
      parcelCode: '',
      labelA: '',
      labelB: '',
    });
  }
  for (let i = 0; i < n; i++) {
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue; // adjacent wrap
      if (!segmentAABBOverlap(segs[i], segs[j], 0.001)) continue;
      if (segmentIntersection(segs[i], segs[j], false)) return true;
    }
  }
  return false;
}

/**
 * Checks whether placing `candidateVertices` for `candidateParcelId` overlaps
 * any neighboring parcel (works for both convex and concave polygons), counts
 * coincident shared vertices (allowed flush touches!), and detects duplicate
 * stacked vertices or self-intersections inside the candidate polygon.
 */
export function checkParcelOverlaps(params: {
  candidateParcelId: string;
  candidateVertices: UtmPoint[];
  allParcels: SnapParcelInput[];
  overlapToleranceM2?: number;
  vertexMatchTolM?: number;
}): OverlapCheckResult {
  const {
    candidateParcelId,
    candidateVertices,
    allParcels,
    overlapToleranceM2 = 0.01,
    vertexMatchTolM = 0.005,
  } = params;

  const cleanCand = candidateVertices.filter(
    (v) => Number.isFinite(v.e) && Number.isFinite(v.n),
  );

  // Duplicate vertices within candidate itself
  let hasDuplicateVertices = false;
  for (let i = 0; i < cleanCand.length && !hasDuplicateVertices; i++) {
    for (let j = i + 1; j < cleanCand.length; j++) {
      if (dist(cleanCand[i], cleanCand[j]) <= vertexMatchTolM) {
        hasDuplicateVertices = true;
        break;
      }
    }
  }

  const hasSelfIntersection = checkRingSelfIntersection(cleanCand);
  const candAABB = computeAABB(cleanCand);
  const candTris = cleanCand.length >= 3 ? triangulateCCW(cleanCand) : [];

  const candSegs: Segment2D[] = [];
  if (cleanCand.length >= 2) {
    const count = cleanCand.length >= 3 ? cleanCand.length : cleanCand.length - 1;
    for (let i = 0; i < count; i++) {
      const a = cleanCand[i];
      const b = cleanCand[(i + 1) % cleanCand.length];
      candSegs.push({
        ax: a.e,
        ay: a.n,
        bx: b.e,
        by: b.n,
        parcelId: candidateParcelId,
        parcelCode: '',
        labelA: '',
        labelB: '',
      });
    }
  }

  let sharedVertexMatches = 0;
  let totalOverlapAreaM2 = 0;
  const overlappingParcels: ParcelOverlapInfo[] = [];

  for (const other of allParcels) {
    if (other.id === candidateParcelId) continue;
    const otherRing = other.vertices
      .filter((v) => Number.isFinite(v.esteRegven) && Number.isFinite(v.norteRegven))
      .map((v) => ({ e: v.esteRegven, n: v.norteRegven }));
    if (otherRing.length === 0) continue;

    const otherAABB = computeAABB(otherRing);
    const pad = vertexMatchTolM + 0.01;
    if (
      candAABB.maxE < otherAABB.minE - pad ||
      otherAABB.maxE < candAABB.minE - pad ||
      candAABB.maxN < otherAABB.minN - pad ||
      otherAABB.maxN < candAABB.minN - pad
    ) {
      continue;
    }

    // Count coincident shared boundary vertices (flush alignment is valid!)
    for (const cv of cleanCand) {
      if (otherRing.some((ov) => dist(cv, ov) <= vertexMatchTolM)) {
        sharedVertexMatches += 1;
      }
    }

    if (
      otherRing.length < 3 ||
      other.geometryType === 'abierta' ||
      other.geometryType === 'puntos' ||
      candTris.length === 0
    ) {
      continue;
    }

    // Exact overlap area via triangulated Sutherland-Hodgman clipping
    const otherTris = triangulateCCW(otherRing);
    let area = 0;
    for (const ta of candTris) {
      const aabbA = computeAABB(ta);
      for (const tb of otherTris) {
        const aabbB = computeAABB(tb);
        if (
          aabbA.maxE < aabbB.minE ||
          aabbB.maxE < aabbA.minE ||
          aabbA.maxN < aabbB.minN ||
          aabbB.maxN < aabbA.minN
        ) {
          continue;
        }
        area += convexIntersectionArea(ta, tb);
      }
    }

    // Proper edge crossing markers for visual feedback
    const crossingPoints: UtmPoint[] = [];
    const otherSegs = getParcelSegments(other);
    for (const s1 of candSegs) {
      for (const s2 of otherSegs) {
        if (!segmentAABBOverlap(s1, s2, 0.001)) continue;
        const hit = segmentIntersection(s1, s2, false);
        if (hit) {
          const hp = { e: round3(hit.e), n: round3(hit.n) };
          if (!crossingPoints.some((x) => dist(x, hp) < 0.01)) {
            crossingPoints.push(hp);
          }
        }
      }
    }

    if (area > overlapToleranceM2) {
      const areaRounded = round2(area);
      totalOverlapAreaM2 += areaRounded;
      overlappingParcels.push({
        parcelId: other.id,
        code: other.code,
        overlapAreaM2: areaRounded,
        crossingPoints,
      });
    }
  }

  return {
    hasOverlap: overlappingParcels.length > 0,
    totalOverlapAreaM2: round2(totalOverlapAreaM2),
    overlappingParcels,
    sharedVertexMatches,
    hasDuplicateVertices,
    hasSelfIntersection,
  };
}
