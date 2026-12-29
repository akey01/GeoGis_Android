# GeoGIS6 — Grafo de Localización de Parcelas y Cámara AR

Mapa compacto de dependencias, marcos de referencia geodésicos y fallas corregidas para el subsistema de localización de parcelas y replanteo AR (ver versión estructurada en [parcel-localization-graph.json](file:///c:/Users/akey02/Desktop/IA-PROJECTS/GeoGis6/GeoGis_Android/docs/parcel-localization-graph.json)).

## Flujo de Datos y Marcos de Coordenadas

```mermaid
flowchart TD
  GPS["Android GPS_PROVIDER + NMEA GSA/GGA (WGS84)"] --> NAT["GeoGisGnssPlugin.java"]
  ROT["SensorManager TYPE_ROTATION_VECTOR (Mag ENU) + GeomagneticField"] --> NAT
  NAT --> BR["lib/mobileNativeGnss.ts (ref-counted)"]
  WEBGPS["WebView Geolocation (fallback, maxAge=0)"] --> SH["GeoGis6MobileShell.tsx"]
  BR --> SH
  FD["fieldData.ts (REGVEN/PSAD56 -> WGS84)"] --> SH
  GE["geo-engine.ts (PATVEN98 / RIGIDA02)"] -. "convención" .-> FD
  SH --> COR["mobileGnssCorrection.ts (gating edad+distancia + Shift/Jalón/Geoide)"]
  COR --> SH
  BR --> CMP["mobileCompass.ts (True -> UTM Grid North 3D basis + Pinhole AR)"]
  SH --> PLS["PointLocateScreen.tsx (AR 3D + Calibración 1 toque)"]
  CMP --> PLS
  COR --> PLS
  PLS --> RAD["StakeoutRadar.tsx (Norte/Brújula Arriba)"]
  SH --> MAP["ProjectMapScreen.tsx (OpenLayers EPSG:3857)"]
  SH --> DIA["GnssDiagnosticsScreen.tsx (Skyplot/IMU/BM)"]
```

## Resumen de Archivos y Responsabilidad

| Archivo | Marco / Entrada → Salida | Solución clave |
|---|---|---|
| [GeoGisGnssPlugin.java](file:///c:/Users/akey02/Desktop/IA-PROJECTS/GeoGis6/GeoGis_Android/native-android/GeoGisGnssPlugin.java) | `LocationManager` + `TYPE_ROTATION_VECTOR` → `gnssLocation`, `compassOrientation` (True North) | GPS nativo real, parseo GGA (`fixQuality`, `geoidSeparation`), `GeomagneticField` declinación y matriz 3D. |
| [mobileNativeGnss.ts](file:///c:/Users/akey02/Desktop/IA-PROJECTS/GeoGis6/GeoGis_Android/lib/mobileNativeGnss.ts) | Eventos nativos → hooks React con ref-count | Evita detener sensores nativos al cambiar entre pantallas. |
| [mobileCompass.ts](file:///c:/Users/akey02/Desktop/IA-PROJECTS/GeoGis6/GeoGis_Android/lib/mobileCompass.ts) | `Mag ENU` → `True ENU` → `UTM Grid ENU` → `AR (u%, v%)` | Elimina gimbal lock (`360-alpha`), colisión de eventos relativos/absolutos, aplica declinación WMM2025 + convergencia UTM y proyección pinhole 3D. |
| [mobileGnssCorrection.ts](file:///c:/Users/akey02/Desktop/IA-PROJECTS/GeoGis6/GeoGis_Android/lib/mobileGnssCorrection.ts) | `rawGnssFix` + épocas → `correctedGnssFix` | `selectMotionAwareSamples` corta el arrastre de muestras viejas al detenerse sobre el hito. |
| [fieldData.ts](file:///c:/Users/akey02/Desktop/IA-PROJECTS/GeoGis6/GeoGis_Android/components/geogis6-mobile/data/fieldData.ts) | JSON Cloud → `FieldParcel` (REGVEN + WGS84) | Evita usar `lat/lng` de PSAD56 cuando `direction === 'regven_canoa'`. |
| [GeoGis6MobileShell.tsx](file:///c:/Users/akey02/Desktop/IA-PROJECTS/GeoGis6/GeoGis_Android/components/geogis6-mobile/GeoGis6MobileShell.tsx) | Orquestación GNSS + Huso | Prioriza GPS nativo, `maximumAge: 0` en fallback, resetea buffer al cambiar de huso UTM. |
| [PointLocateScreen.tsx](file:///c:/Users/akey02/Desktop/IA-PROJECTS/GeoGis6/GeoGis_Android/components/geogis6-mobile/PointLocateScreen.tsx) | `ENU` → HUD + Cámara AR 3D | Aspect ratio real (`ResizeObserver`), `dZ` al piso, alerta brújula, trim/altura/HFOV persistentes y calibración en 1 toque sobre punto geodésico. |
| [mobileCadOsnap.ts](file:///c:/Users/akey02/Desktop/IA-PROJECTS/GeoGis6/GeoGis_Android/lib/mobileCadOsnap.ts) | `REGVEN UTM` → snaps CAD / geometría ajustada | OSNAP (`END/INT/MID/PER/CEN/NEA`), mover rígido P→P, alinear 2P sin escala, editar vértice y detección exacta de solapes convexos/cóncavos. |
| [verify-cad-osnap.mjs](file:///c:/Users/akey02/Desktop/IA-PROJECTS/GeoGis6/GeoGis_Android/scripts/verify-cad-osnap.mjs) | Pruebas Node sin dependencias | Valida los 6 OSNAP, prioridad CAD, traslación/alineación rígida y solape cero en linderos coincidentes. |
| [verify-localization-math.mjs](file:///c:/Users/akey02/Desktop/IA-PROJECTS/GeoGis6/GeoGis_Android/scripts/verify-localization-math.mjs) | Pruebas Node sin dependencias | Valida matriz 3D, declinación VE, convergencia UTM, pinhole AR, gating GNSS y calibración. |

## Cadena de Causas Raíz del Desplazamiento (~3 m)

1. **Gimbal lock + colisión `deviceorientation` (`mobileCompass.ts`)**: `360 - alpha` falla con el teléfono vertical (un balanceo de 10° genera hasta 90° de salto).
2. **Declinación magnética (~10°–14° O en Venezuela) + convergencia UTM**: sin corregir, a 10–15 m desplaza el hito AR entre **2.1 y 3.1 m**.
3. **Proyección AR 1D fija (`top: '46%'`)**: al inclinar hacia un hito en el suelo, el marcador queda flotando visualmente detrás.
4. **Arrastre de media móvil GNSS (`dynamic`, 6 épocas)**: al caminar hasta el punto y detenerse, muestras previas siguen tirando la posición 2–4 m atrás.
5. **Deriva tectónica REGVEN (1995.4) ↔ WGS84 (2026) + sesgo GNSS L1/L5**: ~0.45 m + 1.5–3.5 m en teléfono standalone (se compensa con calibración en 1 toque).
6. **Guardia CRS en `parseCloudProjectParcels`**: evita contaminar `lat/lng` WGS84 con coordenadas Hayford cuando `dir === 'regven_canoa'`.
