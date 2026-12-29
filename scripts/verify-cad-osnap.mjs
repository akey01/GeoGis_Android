import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { stripTypeScriptTypes } from 'node:module';

const ROOT = process.cwd();

function loadPureFunctionsFromTs(relPath, exportNames) {
  const fullPath = path.join(ROOT, relPath);
  const raw = fs.readFileSync(fullPath, 'utf8');
  const withoutImports = raw
    .replace(/^'use client';\s*/m, '')
    .replace(/^import\s+[\s\S]*?from\s+['"][^'"]+['"];\s*$/gm, '');
  const js = stripTypeScriptTypes(withoutImports, { mode: 'strip' });
  const cjs = js
    .replace(/\bexport\s+(?=(?:async\s+)?function\b|const\b|let\b|class\b)/g, '')
    .replace(/\bexport\s+\{[^}]*\};?/g, '');
  const fn = new Function(`${cjs}\nreturn { ${exportNames.join(', ')} };`);
  return fn();
}

const osnap = loadPureFunctionsFromTs('lib/mobileCadOsnap.ts', [
  'DEFAULT_OSNAP_ENABLED',
  'findBestOsnap',
  'collectVisibleOsnapGuides',
  'translateParcelRigid',
  'alignParcelTwoPoints',
  'moveSingleVertex',
  'computePolygonAreaM2',
  'computePolygonCentroid',
  'checkParcelOverlaps',
]);

const nearly = (actual, expected, tol, label) => {
  assert.ok(
    Math.abs(actual - expected) <= tol,
    `${label}: expected ${expected} ± ${tol}, got ${actual}`,
  );
};

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
  console.log(`PASS  ${name}`);
}

const makeParcel = (id, code, pts, geometryType = 'cerrada') => ({
  id,
  code,
  geometryType,
  vertices: pts.map((p, i) => ({
    id: `V-0${i + 1}`,
    shortId: `V${i + 1}`,
    esteRegven: p.e,
    norteRegven: p.n,
  })),
});

const neighborA = makeParcel('A', 'P-A', [
  { e: 100, n: 200 },
  { e: 120, n: 200 },
  { e: 120, n: 210 },
  { e: 100, n: 210 },
]);

const crossingLine = makeParcel(
  'X',
  'L-X',
  [
    { e: 105, n: 200 },
    { e: 115, n: 210 },
  ],
  'abierta',
);

const crossingLine2 = makeParcel(
  'Y',
  'L-Y',
  [
    { e: 105, n: 210 },
    { e: 115, n: 200 },
  ],
  'abierta',
);

test('OSNAP END locks onto neighbor vertex and beats MID/NEA within tolerance', () => {
  const hit = osnap.findBestOsnap({
    cursor: { e: 100.3, n: 200.2 },
    toleranceM: 1.5,
    parcels: [neighborA],
    excludeParcelId: 'ME',
    enabled: osnap.DEFAULT_OSNAP_ENABLED,
  });
  assert.ok(hit, 'Expected snap hit');
  assert.equal(hit.mode, 'endpoint');
  nearly(hit.e, 100, 1e-3, 'e');
  nearly(hit.n, 200, 1e-3, 'n');
});

test('OSNAP MID locks onto edge midpoint', () => {
  const hit = osnap.findBestOsnap({
    cursor: { e: 110.2, n: 200.3 },
    toleranceM: 1.5,
    parcels: [neighborA],
    excludeParcelId: 'ME',
    enabled: osnap.DEFAULT_OSNAP_ENABLED,
  });
  assert.ok(hit, 'Expected MID hit');
  assert.equal(hit.mode, 'midpoint');
  nearly(hit.e, 110, 1e-3, 'e');
  nearly(hit.n, 200, 1e-3, 'n');
});

test('OSNAP INT locks onto exact crossing between neighbor segments', () => {
  const hit = osnap.findBestOsnap({
    cursor: { e: 110.1, n: 205.1 },
    toleranceM: 1.5,
    parcels: [crossingLine, crossingLine2],
    excludeParcelId: 'ME',
    enabled: osnap.DEFAULT_OSNAP_ENABLED,
  });
  assert.ok(hit, 'Expected INT hit');
  assert.equal(hit.mode, 'intersection');
  nearly(hit.e, 110, 1e-3, 'e');
  nearly(hit.n, 205, 1e-3, 'n');
});

test('OSNAP PER locks onto perpendicular foot from base point onto neighbor edge', () => {
  const hit = osnap.findBestOsnap({
    cursor: { e: 107.2, n: 200.1 },
    toleranceM: 1.5,
    parcels: [neighborA],
    excludeParcelId: 'ME',
    referencePoint: { e: 107, n: 190 },
    enabled: { ...osnap.DEFAULT_OSNAP_ENABLED, midpoint: false },
  });
  assert.ok(hit, 'Expected PER hit');
  assert.equal(hit.mode, 'perpendicular');
  nearly(hit.e, 107, 1e-3, 'e');
  nearly(hit.n, 200, 1e-3, 'n');
});

test('OSNAP CEN locks onto polygon centroid', () => {
  const hit = osnap.findBestOsnap({
    cursor: { e: 110.1, n: 205.2 },
    toleranceM: 1.0,
    parcels: [neighborA],
    excludeParcelId: 'ME',
    enabled: osnap.DEFAULT_OSNAP_ENABLED,
  });
  assert.ok(hit, 'Expected CEN hit');
  assert.equal(hit.mode, 'center');
  nearly(hit.e, 110, 1e-3, 'e');
  nearly(hit.n, 205, 1e-3, 'n');
});

test('OSNAP NEA locks onto closest point on edge when higher-priority snaps are out of range', () => {
  const hit = osnap.findBestOsnap({
    cursor: { e: 104.0, n: 200.4 },
    toleranceM: 1.0,
    parcels: [neighborA],
    excludeParcelId: 'ME',
    enabled: osnap.DEFAULT_OSNAP_ENABLED,
  });
  assert.ok(hit, 'Expected NEA hit');
  assert.equal(hit.mode, 'nearest');
  nearly(hit.e, 104, 1e-3, 'e');
  nearly(hit.n, 200, 1e-3, 'n');
});

test('translateParcelRigid moves base vertex to target with 0.000m error and exact area invariance', () => {
  const parcelB = [
    { e: 122, n: 203 },
    { e: 132, n: 203 },
    { e: 132, n: 213 },
    { e: 122, n: 213 },
  ];
  const origArea = osnap.computePolygonAreaM2(parcelB);
  const tr = osnap.translateParcelRigid(parcelB, parcelB[0], { e: 120, n: 200 });
  nearly(tr.vertices[0].e, 120, 1e-3, 'v0.e');
  nearly(tr.vertices[0].n, 200, 1e-3, 'v0.n');
  nearly(osnap.computePolygonAreaM2(tr.vertices), origArea, 1e-3, 'area preserved');
  nearly(tr.dE, -2, 1e-3, 'dE');
  nearly(tr.dN, -3, 1e-3, 'dN');
});

test('alignParcelTwoPoints aligns rigidly to rotated neighbor edge without scaling', () => {
  // Neighbor edge runs from (0,0) to (10,10) -> 45 deg angle
  const angle = Math.PI / 4;
  const target1 = { e: 100, n: 200 };
  const target2 = { e: 100 + 10 * Math.cos(angle), n: 200 + 10 * Math.sin(angle) };
  // My parcel is an axis-aligned 8x6 rectangle (area = 48 m^2)
  const myRect = [
    { e: 0, n: 0 },
    { e: 8, n: 0 },
    { e: 8, n: 6 },
    { e: 0, n: 6 },
  ];
  const al = osnap.alignParcelTwoPoints(myRect, myRect[0], target1, myRect[1], target2);
  nearly(al.rotationDeg, 45, 0.01, 'rotationDeg');
  nearly(al.vertices[0].e, target1.e, 1e-3, 'v0.e');
  nearly(al.vertices[0].n, target1.n, 1e-3, 'v0.n');
  // Edge v0->v1 must keep exact length 8.000m (NO scaling!) and match 45 deg direction
  const edgeLen = Math.hypot(al.vertices[1].e - al.vertices[0].e, al.vertices[1].n - al.vertices[0].n);
  const edgeAng = (Math.atan2(al.vertices[1].n - al.vertices[0].n, al.vertices[1].e - al.vertices[0].e) * 180) / Math.PI;
  nearly(edgeLen, 8.0, 0.002, 'edgeLen preserved');
  nearly(edgeAng, 45.0, 0.02, 'edgeAng aligned');
  nearly(osnap.computePolygonAreaM2(al.vertices), 48.0, 0.05, 'area preserved');
});

test('moveSingleVertex updates only the selected vertex', () => {
  const verts = [
    { e: 0, n: 0 },
    { e: 10, n: 0 },
    { e: 10, n: 10 },
  ];
  const mv = osnap.moveSingleVertex(verts, 1, { e: 12.5, n: 0.5 });
  nearly(mv.vertices[0].e, 0, 1e-3, 'v0 unchanged');
  nearly(mv.vertices[1].e, 12.5, 1e-3, 'v1.e updated');
  nearly(mv.vertices[1].n, 0.5, 1e-3, 'v1.n updated');
  nearly(mv.vertices[2].n, 10, 1e-3, 'v2 unchanged');
});

test('checkParcelOverlaps allows flush touching OSNAP boundary with 0 overlap', () => {
  const flushNeighbor = [
    { e: 120, n: 200 },
    { e: 130, n: 200 },
    { e: 130, n: 210 },
    { e: 120, n: 210 },
  ];
  const res = osnap.checkParcelOverlaps({
    candidateParcelId: 'ME',
    candidateVertices: flushNeighbor,
    allParcels: [neighborA],
  });
  assert.equal(res.hasOverlap, false, 'Flush boundary must NOT be flagged as overlap');
  assert.equal(res.totalOverlapAreaM2, 0, 'Overlap area must be 0');
  assert.equal(res.sharedVertexMatches, 2, 'Should count 2 coincident boundary vertices');
  assert.equal(res.hasDuplicateVertices, false);
  assert.equal(res.hasSelfIntersection, false);
});

test('checkParcelOverlaps computes exact overlap area for convex parcels', () => {
  // Overlapping 4m x 10m strip = 40 m^2
  const shifted = [
    { e: 116, n: 200 },
    { e: 126, n: 200 },
    { e: 126, n: 210 },
    { e: 116, n: 210 },
  ];
  const res = osnap.checkParcelOverlaps({
    candidateParcelId: 'ME',
    candidateVertices: shifted,
    allParcels: [neighborA],
  });
  assert.equal(res.hasOverlap, true);
  nearly(res.totalOverlapAreaM2, 40.0, 0.05, 'convex overlap area');
});

test('checkParcelOverlaps computes exact overlap area for concave L-shape polygon', () => {
  // L-shape overlapping neighborA (100..120, 200..210) in (110..120, 200..205) => 50 m^2
  // plus upper arm outside (110..115, 205..210) => 25 m^2 => total 75 m^2
  const lShape = [
    { e: 110, n: 200 },
    { e: 130, n: 200 },
    { e: 130, n: 205 },
    { e: 115, n: 205 },
    { e: 115, n: 215 },
    { e: 110, n: 215 },
  ];
  const res = osnap.checkParcelOverlaps({
    candidateParcelId: 'ME',
    candidateVertices: lShape,
    allParcels: [neighborA],
  });
  assert.equal(res.hasOverlap, true);
  nearly(res.totalOverlapAreaM2, 75.0, 0.1, 'concave L-shape overlap area');
});

test('checkParcelOverlaps detects duplicate vertices and self-intersection', () => {
  const dup = [
    { e: 0, n: 0 },
    { e: 10, n: 0 },
    { e: 10, n: 0.002 },
    { e: 0, n: 10 },
  ];
  const resDup = osnap.checkParcelOverlaps({
    candidateParcelId: 'ME',
    candidateVertices: dup,
    allParcels: [],
  });
  assert.equal(resDup.hasDuplicateVertices, true);

  const bowTie = [
    { e: 0, n: 0 },
    { e: 10, n: 10 },
    { e: 10, n: 0 },
    { e: 0, n: 10 },
  ];
  const resSelf = osnap.checkParcelOverlaps({
    candidateParcelId: 'ME',
    candidateVertices: bowTie,
    allParcels: [],
  });
  assert.equal(resSelf.hasSelfIntersection, true);
});

console.log(`\nALL ${passed} CAD OSNAP & ANTI-OVERLAP TESTS PASSED.`);
