import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { stripTypeScriptTypes } from 'node:module';

const ROOT = process.cwd();

/**
 * Strip TypeScript types and top-level import lines from a source file so pure
 * exported functions can be executed directly in Node without node_modules.
 */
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

const compass = loadPureFunctionsFromTs('lib/mobileCompass.ts', [
  'normalizeAngle360',
  'computeRelativeBearing',
  'estimateVenezuelaDeclinationDeg',
  'computeUtmMeridianConvergenceDeg',
  'rotateEnuVecClockwise',
  'rotateCameraBasisClockwise',
  'computeDeviceOrientationBasis',
  'projectEnuTargetToArScreen',
]);

const gnss = loadPureFunctionsFromTs('lib/mobileGnssCorrection.ts', [
  'selectMotionAwareSamples',
  'computeOnePointCalibration',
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

// 1) 3D tilt-compensated DeviceOrientation matrix vs naive 360 - alpha
test('3D orientation upright cardinal directions (N, E, S, W)', () => {
  const n = compass.computeDeviceOrientationBasis(0, 90, 0);
  const e = compass.computeDeviceOrientationBasis(270, 90, 0);
  const s = compass.computeDeviceOrientationBasis(180, 90, 0);
  const w = compass.computeDeviceOrientationBasis(90, 90, 0);
  nearly(n.cameraHeadingDeg, 0, 0.05, 'North');
  nearly(e.cameraHeadingDeg, 90, 0.05, 'East');
  nearly(s.cameraHeadingDeg, 180, 0.05, 'South');
  nearly(w.cameraHeadingDeg, 270, 0.05, 'West');
  nearly(n.cameraPitchDeg, 0, 0.05, 'North pitch');
});

test('3D orientation tilted 30 deg down facing North', () => {
  const t = compass.computeDeviceOrientationBasis(0, 60, 0);
  nearly(t.cameraHeadingDeg, 0, 0.05, 'Tilted heading');
  nearly(t.cameraPitchDeg, -30, 0.05, 'Tilted pitch');
});

test('3D orientation eliminates 90 deg gimbal jump on 10 deg wrist roll', () => {
  // Real W3C Euler angles for upright phone facing North rolled 10 deg CW: (alpha=270, beta=80, gamma=90)
  const rolled = compass.computeDeviceOrientationBasis(270, 80, 90);
  const err3d = Math.abs(compass.computeRelativeBearing(rolled.cameraHeadingDeg, 0));
  const errNaive = Math.abs(compass.computeRelativeBearing(360 - 270, 0));
  assert.ok(err3d < 0.1, `3D heading error should be <0.1 deg, got ${err3d}`);
  assert.ok(errNaive > 85, `Naive 360-alpha should fail by ~90 deg, got ${errNaive}`);
});

test('3D orientation tilted down 30 deg with 15 deg roll stays well-formed', () => {
  const rolled = compass.computeDeviceOrientationBasis(0, 60, 15);
  nearly(rolled.cameraPitchDeg, -28.9, 0.15, 'Pitch with 15deg roll');
  // Basis vectors must remain unit length and mutually orthogonal
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const len = (a) => Math.hypot(a[0], a[1], a[2]);
  nearly(len(rolled.basis.right), 1, 1e-6, '|right|');
  nearly(len(rolled.basis.up), 1, 1e-6, '|up|');
  nearly(len(rolled.basis.forward), 1, 1e-6, '|forward|');
  nearly(dot(rolled.basis.right, rolled.basis.forward), 0, 1e-6, 'right·forward');
  nearly(dot(rolled.basis.up, rolled.basis.forward), 0, 1e-6, 'up·forward');
});

// 2) Magnetic declination WMM2025 regional fit for Venezuela
test('Venezuela WMM2025 declination accuracy (2026-12)', () => {
  const dec2026 = Date.UTC(2026, 11, 24);
  const caracas = compass.estimateVenezuelaDeclinationDeg(10.48, -66.9, dec2026);
  const adicora = compass.estimateVenezuelaDeclinationDeg(11.945, -69.805, dec2026);
  const maracaibo = compass.estimateVenezuelaDeclinationDeg(10.65, -71.63, dec2026);
  const guayana = compass.estimateVenezuelaDeclinationDeg(8.35, -62.65, dec2026);
  nearly(caracas, -12.08, 0.35, 'Caracas decl');
  nearly(adicora, -10.85, 0.5, 'Adicora/Punto Fijo decl');
  nearly(maracaibo, -9.74, 0.5, 'Maracaibo decl');
  nearly(guayana, -13.9, 0.5, 'Ciudad Guayana decl');
});

test('Magnetic-to-True ENU rotation sign matches VE west declination', () => {
  // Phone facing Magnetic North [0,1,0] under -12 deg declination should point True North 348 deg
  const v = compass.rotateEnuVecClockwise([0, 1, 0], -12);
  const az = compass.normalizeAngle360((Math.atan2(v[0], v[1]) * 180) / Math.PI);
  nearly(az, 348, 0.01, 'Mag N rotated by -12 deg');
});

// 3) UTM meridian convergence for Venezuela Husos 18-21
test('UTM meridian convergence sign and magnitude (Husos 18-21)', () => {
  // Huso 19 CM = -69 deg. At Adicora (-69.805 deg, 11.945 deg) -> negative convergence
  const c19w = compass.computeUtmMeridianConvergenceDeg(11.945, -69.805, 19);
  assert.ok(c19w < -0.1 && c19w > -0.25, `Adicora convergence unexpected: ${c19w}`);
  // At Caracas (-66.904 deg, 10.481 deg) -> east of CM -> positive convergence
  const c19e = compass.computeUtmMeridianConvergenceDeg(10.481, -66.904, 19);
  assert.ok(c19e > 0.3 && c19e < 0.45, `Caracas convergence unexpected: ${c19e}`);
  // Exactly on CM -> 0
  nearly(compass.computeUtmMeridianConvergenceDeg(10.0, -69.0, 19), 0, 1e-6, 'On CM');
  // Huso 18 CM = -75 deg, Huso 20 CM = -63 deg
  nearly(compass.computeUtmMeridianConvergenceDeg(10.0, -75.0, 18), 0, 1e-6, 'Huso 18 CM');
  nearly(compass.computeUtmMeridianConvergenceDeg(10.0, -63.0, 20), 0, 1e-6, 'Huso 20 CM');
});

// 4) Isotropic AR pinhole projection onto ground monument
test('AR pinhole projects ground monument at center when pitched to depression angle', () => {
  const camHeight = 1.45;
  for (const dist of [10, 3, 0.5]) {
    const depDeg = (Math.atan2(camHeight, dist) * 180) / Math.PI;
    // Upright facing North is beta=90; tilting down by depDeg sets beta = 90 - depDeg
    const orient = compass.computeDeviceOrientationBasis(0, 90 - depDeg, 0);
    const proj = compass.projectEnuTargetToArScreen({
      dE: 0,
      dN: dist,
      dZ: -camHeight,
      basis: orient.basis,
      hfovDeg: 52,
      aspectRatio: 0.78,
    });
    assert.equal(proj.inFront, true, `d=${dist} inFront`);
    assert.equal(proj.inView, true, `d=${dist} inView`);
    nearly(proj.uPct, 50, 0.05, `d=${dist} uPct`);
    nearly(proj.vPct, 50, 0.05, `d=${dist} vPct`);
  }
});

test('AR pinhole drops ground monument below center when phone held level', () => {
  const level = compass.computeDeviceOrientationBasis(0, 90, 0);
  const farProj = compass.projectEnuTargetToArScreen({
    dE: 0,
    dN: 10,
    dZ: -1.45,
    basis: level.basis,
    hfovDeg: 52,
    aspectRatio: 0.78,
  });
  const nearProj = compass.projectEnuTargetToArScreen({
    dE: 0,
    dN: 3,
    dZ: -1.45,
    basis: level.basis,
    hfovDeg: 52,
    aspectRatio: 0.78,
  });
  assert.ok(farProj.vPct > 55 && farProj.vPct < 90, `far vPct=${farProj.vPct}`);
  assert.ok(nearProj.vPct > farProj.vPct, `near (${nearProj.vPct}) should be lower than far (${farProj.vPct})`);
});

test('AR pinhole reports behind-camera target as not inFront', () => {
  const level = compass.computeDeviceOrientationBasis(0, 90, 0);
  const behind = compass.projectEnuTargetToArScreen({
    dE: 0,
    dN: -5,
    dZ: -1.45,
    basis: level.basis,
    hfovDeg: 52,
    aspectRatio: 0.78,
  });
  assert.equal(behind.inFront, false);
  assert.equal(behind.inView, false);
});

// 5) Motion-aware GNSS gating removes walking trailing lag
test('GNSS dynamic gating drops stale walking positions when stopped at geodetic point', () => {
  const baseTs = 1_766_500_000_000;
  // User walked North from N=1000 to N=1005 (5m) and stopped at monument N=1005
  const samples = [
    { lat: 10, lng: -69, alt: 10, accuracy: 2.5, altitudeAccuracy: null, esteRegven: 500, norteRegven: 1000.0, speed: 1.2, heading: 0, timestamp: baseTs },
    { lat: 10, lng: -69, alt: 10, accuracy: 2.5, altitudeAccuracy: null, esteRegven: 500, norteRegven: 1001.2, speed: 1.1, heading: 0, timestamp: baseTs + 1000 },
    { lat: 10, lng: -69, alt: 10, accuracy: 2.5, altitudeAccuracy: null, esteRegven: 500, norteRegven: 1002.4, speed: 0.8, heading: 0, timestamp: baseTs + 2000 },
    { lat: 10, lng: -69, alt: 10, accuracy: 2.5, altitudeAccuracy: null, esteRegven: 500, norteRegven: 1004.95, speed: 0.1, heading: 0, timestamp: baseTs + 3000 },
    { lat: 10, lng: -69, alt: 10, accuracy: 2.5, altitudeAccuracy: null, esteRegven: 500, norteRegven: 1005.0, speed: 0.0, heading: 0, timestamp: baseTs + 4000 },
  ];
  const rawFix = {
    esteRegven: 500,
    norteRegven: 1005.0,
    accuracy: 2.5,
    speed: 0.0,
    timestamp: baseTs + 4000,
  };

  // Legacy unbounded 6-sample average lags > 2m behind
  const legacyMeanN = samples.reduce((a, s) => a + s.norteRegven, 0) / samples.length;
  assert.ok(5000 - (legacyMeanN - 1000) > 2.0 || 1005.0 - legacyMeanN > 2.0, `legacy lag=${1005 - legacyMeanN}`);

  const gated = gnss.selectMotionAwareSamples(rawFix, samples, 'dynamic');
  const gatedMeanN = gated.reduce((a, s) => a + s.norteRegven, 0) / gated.length;
  assert.equal(gated.length, 2, 'Should keep only the 2 stationary samples at N≈1005');
  assert.ok(Math.abs(1005.0 - gatedMeanN) < 0.05, `gated lag should be <0.05m, got ${1005.0 - gatedMeanN}`);
});

// 6) 1-point calibration idempotency with raw fix
test('1-point calibration computes exact opposite shift to eliminate bias', () => {
  const knownE = 411000.0;
  const knownN = 1320000.0;
  const biasE = 2.4;
  const biasN = -1.8;
  const ts = 1_766_500_000_000;
  const rawSamples = [0, 1, 2, 3, 4].map((i) => ({
    lat: 11.94,
    lng: -69.8,
    alt: 10,
    accuracy: 2.5,
    altitudeAccuracy: null,
    esteRegven: knownE + biasE + (i - 2) * 0.02,
    norteRegven: knownN + biasN + (i - 2) * -0.02,
    speed: 0,
    heading: 0,
    timestamp: ts + i * 1000,
  }));
  const cal = gnss.computeOnePointCalibration(rawSamples, knownE, knownN, null, 0, 0);
  nearly(cal.shiftEsteM, -biasE, 0.01, 'shiftEsteM');
  nearly(cal.shiftNorteM, -biasN, 0.01, 'shiftNorteM');
  assert.ok(cal.residualRmsM < 0.1, `residualRmsM=${cal.residualRmsM}`);
});

console.log(`\nALL ${passed} LOCALIZATION MATH TESTS PASSED.`);
