# PLAN DE LIMPIEZA Y AUDITORÍA ARQUITECTÓNICA — APK GeoCerm6 / GeoGIS6 Android

> **Modo de esta fase:** Auditoría estricta de **solo lectura**. No se modificó, eliminó ni renombró ningún archivo existente del repositorio; este documento (`PLAN_LIMPIEZA_APK.md`) es el único artefacto generado.  
> **Objetivo:** Identificar dependencias, activos, rutas, código muerto, permisos y acoplamientos que se pueden eliminar o aislar para reducir peso, complejidad y tiempo de CI, preparando la base para futuras capacidades GNSS avanzadas (promediado ponderado multi-época, satélites activos/NMEA extendido, replanteo AR 3D y soporte RTK/Bluetooth), **sin romper la app móvil ni la versión Web/API en Render**.

---

## Resumen Ejecutivo y Diagnóstico Actual

### Arquitectura Dual del Repositorio
Este repositorio cumple **dos roles simultáneos** que deben respetarse al ejecutar cualquier limpieza:

1. **APK Android (`npm run build:apk` + CI `.github/workflows/build-apk.yml`)**
   - `scripts/build-apk-export.mjs` mueve temporalmente `app/api`, `app/dashboard`, `app/login`, `app/register`, `proxy.ts` y `public/wasm` a `.apk-export-staging/`, reemplaza `app/page.tsx` por `<GeoGis6MobileShell />` y ejecuta `next build` con `NEXT_EXPORT_APK=1` (`output: 'export'`, `trailingSlash: true`).
   - En CI, el workflow ejecuta **`rm -rf android && npx cap add android && npx cap sync android`**, reinstala `native-android/GeoGisGnssPlugin.java`, genera `MainActivity.java`, aplica permisos al `AndroidManifest.xml`, compila el APK firmado (`assembleRelease`) y empaqueta `geogis6-web-bundle.zip` para OTA (`@capgo/capacitor-updater`).
2. **Servidor Web + API en Render (`render.yaml` + `Dockerfile` → `geogis6-android.onrender.com`)**
   - Ejecuta `npm run build` / `npm start` en modo SSR completo (Node 22 + Python 3 / Cairo / Pango / `requirements.txt`).
   - Provee las APIs críticas consumidas por el APK (`/api/auth/apk-login`, `/api/projects`, `/api/apk-version`, `/api/ota-bundle`, `/api/health`, `/api/geodesy/scan-document`) y la interfaz web (`/dashboard`, `/login`, `/register`).

### Métricas Reales Medidas (peso y complejidad actual)

| Concepto | Tamaño medido | Estado / Diagnóstico |
|---|---:|---|
| `GeoGis6_Android.apk` (trackeado en Git) | `4,135.9 KB` (~4.04 MB) | Artefacto compilado antiguo trackeado innecesariamente en Git (CI lo genera en Releases). |
| `android/` (trackeado en Git) | `6,658.2 KB` (~6.50 MB) | CI lo borra y regenera con `rm -rf android && npx cap add android`; contiene `assets/public/*` y `capacitor.plugins.json: []` desactualizados. |
| `out/` (export estático actual) | `2,286.9 KB` (~2.23 MB) | Incluye `503.0 KB` de fuente muerta (`Roboto-Regular.ttf`) + fuga de `app/layout.tsx`. |
| `public/` | `1,743.0 KB` (~1.70 MB) | **~`1,196.5 KB` (68.6%)** son activos muertos, duplicados exactos (SHA-256) o exclusivos de la web CAD. |
| `src/` | `1,625.0 KB` | Mayoritariamente motores Python CAD/transformación y visor Web; el APK solo importa `src/components/ui/GeoGisLogo.tsx`. |
| `components/` | `698.4 KB` | Mezcla pantallas APK (`geogis6-mobile/`) con componentes Web/Dashboard y **7 archivos muertos**. |
| `lib/` | `317.7 KB` | Mezcla helpers móviles (`mobile*`) con servicios backend/CAD y **`lib/dwg-service.ts` huérfano**. |
| `app/` | `126.1 KB` | Rutas API/Web aisladas en export APK; **`app/layout.tsx` filtra estado de escritorio al APK**. |
| `utils/` | `43.0 KB` | Solo Web (informes Word de aclaratoria). |

### Hallazgos Clave
- **`package.json` tiene 53 paquetes totales**: **19 `[CRÍTICO APK]`**, **15 `[SOLO WEB / GABINETE / BACKEND RENDER]`** y **19 `[NO USADO / DUPLICADO / HUÉRFANO]`** (18 sin ninguna referencia real en código y 1 huérfano solo en código muerto).
- **Fuga activa de `app/layout.tsx` al APK**: aunque la shell móvil es completamente independiente, `app/layout.tsx` importa `LoadingOverlay.tsx` → `lib/store.ts` (`697` líneas, `zustand`) → `lib/polygon-union.ts` + `import type` de `lib/file-service.ts` (que además importa `exceljs` y `dxf-parser`), y `ToasterProvider.tsx` (`react-hot-toast`). **11 archivos** entran al cierre transitivo del APK únicamente por culpa de `app/layout.tsx`.
- **Desperdicio de `68.6%` en `public/`**: `Roboto-Regular.ttf` (`503.0 KB`), duplicados exactos de branding `geogis6-*.png` (`545.8 KB`), `public/index.html` legacy Leaflet+CDN (`134.9 KB`) y `template_previews/*.svg` (`12.8 KB`).
- **9 archivos TS/TSX 100% inalcanzables** desde cualquier ruta (ni APK ni Web/API).
- **Permisos Android mínimos y limpios**: no están instalados plugins redundantes como `@capacitor/geolocation` ni `@capacitor/camera`; todo pasa por `GeoGisGnssPlugin.java` + WebView estándar.

> **Cierre real del APK:** `29` archivos transitivos en total, de los cuales solo **18 son código puro móvil** y **11 provienen exclusivamente de `app/layout.tsx`**.

---

## 1. Mapa Completo de Dependencias (`package.json` — 53/53 paquetes)

### 1A. `[CRÍTICO APK]` — 19 paquetes
Necesarios para compilar y ejecutar las 5 pantallas móviles (Login/Proyectos, Mapa OpenLayers, Parcelas, Localización/AR, Satélites/GNSS) y el actualizador OTA.

| Paquete | Tipo | Versión | Uso real verificado (APK / Build) | Veredicto |
|---|---|---|---|---|
| `next` | dep | `^16.4.3` | `app/layout.tsx`, `GeoGis6MobileShell.tsx` (`dynamic`) y export estático `output: 'export'` | **Mantener** |
| `react` | dep | `rc` | 12 archivos del cierre APK (11 puros móviles) | **Mantener** |
| `react-dom` | dep | `rc` | Runtime de renderizado React/Next (APK y Web) | **Mantener** |
| `@capacitor/core` | dep | `^7.4.4` | `lib/mobileNativeGnss.ts`, `lib/mobileOtaUpdater.ts` | **Mantener** |
| `@capacitor/android` | dep | `^7.4.4` | Proyecto nativo Android (`capacitor.settings.gradle`, CI) | **Mantener** |
| `@capacitor/cli` | dev | `^7.4.4` | CLI `npx cap add/sync android` en CI | **Mantener** |
| `@capgo/capacitor-updater` | dep | `^7.4.0` | `lib/mobileOtaUpdater.ts` (OTA en línea + `notifyAppReady`) | **Mantener** |
| `ol` | dep | `^10.11.0` | `components/geogis6-mobile/ProjectMapScreen.tsx` (mapa satelital/CAD) | **Mantener** |
| `proj4` | dep | `^2.22.0` | `fieldData.ts`, `lib/mobileGnssCorrection.ts` (REGVEN ↔ PSAD56 ↔ WGS84) | **Mantener** |
| `lucide-react` | dep | `^0.454.0` | 7 pantallas/componentes móviles | **Mantener** |
| `clsx` | dep | `^2.1.1` | `lib/utils.ts` (usado por `GeoGisLogo.tsx` y `GeoGisCopyright.tsx`) | **Mantener** |
| `tailwind-merge` | dep | `^2.5.4` | `lib/utils.ts` | **Mantener** |
| `tailwindcss` | dep | `^4.2.4` | `app/globals.css`, `postcss.config.mjs` | **Mantener** |
| `@tailwindcss/postcss` | dep | `^4.2.4` | `postcss.config.mjs` (compilación Tailwind v4) | **Mantener** |
| `postcss` | dep | `^8.5.14` | `postcss.config.mjs` | **Mantener** |
| `typescript` | dep | `5.8.2` | Compilación/chequeo TS | **Mantener** |
| `@types/node` | dep | `^20.17.6` | Tipos globales Node en build | **Mantener** |
| `@types/react` | dep | `19.2.14` | Tipos React en build | **Mantener** |
| `@types/proj4` | dep | `^2.5.6` | Tipos de `proj4` | **Mantener** |

### 1B. `[SOLO WEB / GABINETE / BACKEND RENDER]` — 15 paquetes
**No deben eliminarse de este repo** mientras Render despliegue desde la misma raíz (`Dockerfile`), pero tampoco deben filtrarse al bundle estático del APK.

| Paquete | Subgrupo | Versión | Dónde se usa | Riesgo / Acción |
|---|---|---|---|---|
| `@supabase/supabase-js` | Backend Render | `^2.118.0` | `src/middleware/authGuard.ts`, `src/store/useMapStore.ts` | **Mantener** (Auth/RBAC/PostGIS en servidor) |
| `pg` | Backend Render | `^8.11.3` | `lib/db.ts`, `app/api/parcels/route.ts` | **Mantener** (PostgreSQL que consume el APK vía API) |
| `@types/pg` | Backend Render | `^8.11.6` | Tipos de `pg` | **Mantener** |
| `bcryptjs` | Backend Render | `^2.4.3` | `app/api/auth/apk-login/route.ts`, actions login/register/password | **Mantener** (Login del APK) |
| `@types/bcryptjs` | Backend Render | `^2.4.6` | Tipos de `bcryptjs` | **Mantener** |
| `jose` | Backend Render | `^6.2.3` | `lib/auth.ts`, `proxy.ts`, `app/api/auth/apk-login/route.ts` | **Mantener** (JWT oficial Edge/Node) |
| `zod` | Backend Render | `^4.6.7` | `lib/authSchema.ts`, `apk-login`, `projects/[id]`, actions | **Mantener** (validación) |
| `ioredis` | Backend Render | `^5.11.1` | `lib/redis.ts` | **Mantener** (caché opcional servidor) |
| `zustand` | Web UI (**fuga a APK**) | `^5.0.13` | `lib/store.ts` (vía `LoadingOverlay.tsx` en `app/layout.tsx`) y 3 stores web | **Aislar del APK** (Fase 2) |
| `react-hot-toast` | Web UI (**fuga a APK**) | `^2.4.0` | `components/ToasterProvider.tsx` (en `app/layout.tsx`) + 14 comps web | **Aislar del APK** (Fase 2) |
| `dxf-parser` | Gabinete Web | `^1.1.2` | `lib/file-service.ts` (referenciado por `import type` en `lib/store.ts`) | **Aislar del APK** (no se usa en `geogis6-mobile/`) |
| `dxf-writer` | Gabinete Web | `^1.18.4` | `lib/exportDxf.ts` (el APK genera DXF ligero nativo en `fieldData.ts`) | **Mantener solo Web** |
| `exceljs` | Gabinete Web | `^3.4.0` | `lib/file-service.ts`, `lib/parcel-summary.ts` | **Aislar del APK** (muy pesado; riesgo de arrastre si se importa `file-service.ts`) |
| `jszip` | Gabinete Web | `^3.10.1` | `lib/exportDxf.ts` | **Mantener solo Web** |
| `docx` | Gabinete Web | `^9.16.2` | `utils/exportAclaratoriaDocx.ts` | **Mantener solo Web** |

### 1C. `[NO USADO / DUPLICADO / HUÉRFANO]` — 19 paquetes
Candidatos directos a desinstalación para aligerar `node_modules`, acelerar `npm install --legacy-peer-deps` en CI/Docker y eliminar parches innecesarios.

| Paquete | Tipo | Versión | Evidencia verificada | Motivo |
|---|---|---|---|---|
| `aspose-cad` | dep | `^23.1.2` | **0 refs** en todo el repo (solo parche `patches/aspose-cad+23.1.2.patch`) | Paquete CAD muy pesado sin uso |
| `patch-package` | dev | `^8.0.1` | Solo en `scripts.postinstall` para parchear `aspose-cad` | Obsoleto al eliminar `aspose-cad` |
| `@openrouter/agent` | dep | `^0.7.1` | **0 refs** en todo el repo | Sin uso |
| `jsonwebtoken` | dep | `^9.0.2` | **0 refs** en todo el repo | Duplicado de **`jose`** |
| `jspdf` | dep | `^4.2.1` | **0 refs** en todo el repo | PDF se genera en Python (`dxf_to_pdf.py`) |
| `pdf-lib` | dep | `^1.17.1` | **0 refs** en todo el repo | Redundante / sin uso |
| `pdfkit` | dep | `^0.18.0` | **0 refs** en todo el repo | Redundante / sin uso |
| `@types/pdfkit` | dep | `^0.17.6` | **0 refs** en todo el repo | Tipos de paquete sin uso |
| `blob-stream` | dep | `^0.1.3` | **0 refs** en todo el repo | Compañero legado de `pdfkit` |
| `html2canvas` | dep | `^1.4.1` | Solo mención en comentario dentro de `app/globals.css` | Sin imports en código |
| `html-to-image` | dep | `^1.11.13` | **0 refs** en todo el repo | Duplicado de `html2canvas` / sin uso |
| `file-saver` | dep | `^2.0.5` | **0 refs** en todo el repo | Se usan `<a download>` con `Blob` |
| `@types/file-saver` | dep | `^2.0.7` | **0 refs** en todo el repo | Tipos de paquete sin uso |
| `utm` | dep | `^1.1.1` | **0 imports** del paquete npm (`git grep` = 0) | Duplicado de `proj4` y `GeoEngine` |
| `@types/utm` | dep | `^1.1.4` | **0 refs** en todo el repo | Tipos de paquete sin uso |
| `cors` | dep | `^2.8.5` | **0 refs** en todo el repo | APIs Next usan `CORS_HEADERS` manuales |
| `dotenv` | dep | `^16.3.1` | **0 refs** en todo el repo | Next.js carga `.env*` nativamente |
| `autoprefixer` | dep | `^10.5.0` | **0 refs**; `postcss.config.mjs` usa `@tailwindcss/postcss` | Obsoleto en Tailwind v4 |
| `@mlightcad/libredwg-web` | dep | `^0.8.6` | Solo en `scripts/copy-libredwg-wasm.mjs` y `lib/dwg-service.ts` (huérfano) | **Huérfano**: `dwg-service.ts` solo se importa desde `BatchImport.tsx` y `DxfImportModal.tsx`, ambos inalcanzables |

> **Nota adicional en `package.json`:** revisar `overrides.magic-string: "0.30.21"` tras retirar el lote 1C para confirmar si alguna dependencia restante aún lo requiere.

---

## 2. Rutas, Componentes, Activos y Lógica Muerta

### 2.1 Cierre real del APK (18 archivos puros) vs Fuga de `app/layout.tsx` (11 archivos)

**Cierre puro móvil (alcanzables desde `GeoGis6MobileShell.tsx` — 18 archivos):**
- `components/geogis6-mobile/`: `GeoGis6MobileShell.tsx`, `AuthProjectsScreen.tsx`, `ProjectMapScreen.tsx`, `ParcelDetailScreen.tsx`, `PointLocateScreen.tsx`, `StakeoutRadar.tsx`, `GnssDiagnosticsScreen.tsx`, `geogis6-mobile.css`, `data/fieldData.ts`.
- `lib/`: `mobileApi.ts`, `mobileCompass.ts`, `mobileGnssCorrection.ts`, `mobileNativeGnss.ts`, `mobileOfflineStore.ts`, `mobileOtaUpdater.ts`, `utils.ts`.
- UI compartida: `src/components/ui/GeoGisLogo.tsx`, `components/ui/GeoGisCopyright.tsx`.

**Fuga arrastrada únicamente por `app/layout.tsx` (11 archivos innecesarios para el APK):**
- `app/layout.tsx` → `components/LoadingOverlay.tsx` → `lib/store.ts` (`697` líneas, `zustand`) → `lib/polygon-union.ts` (+ `import type` de `lib/file-service.ts`, que en el grafo estático conecta con `exceljs`, `dxf-parser`, `lib/geo-engine.ts`, `lib/idw-correction.ts`, `lib/malla-patven98.ts`, `lib/elevation-service.ts`).
- `app/layout.tsx` → `components/ToasterProvider.tsx` (`react-hot-toast`, redundante porque `GeoGis6MobileShell.tsx` ya tiene su propio toast nativo ligero `toastMsg`).
- `app/globals.css` (compartido; revisar si contiene estilos solo web).

### 2.2 Archivos TS/TSX 100% inalcanzables (9 archivos muertos)
Ningún archivo bajo `app/` ni `GeoGis6MobileShell.tsx` importa directa o transitivamente estos 9 módulos (solo se referencian entre sí):
1. `components/dashboard/AdicoraRigidControls.tsx` (solo citado por `BatchImport.tsx` y `TransformationForm.tsx`)
2. `components/dashboard/BatchImport.tsx` (solo citado por `lib/file-service.ts`? no, importado en 0 rutas activas)
3. `components/dashboard/BottomNavMobile.tsx` (0 refs externas)
4. `components/dashboard/DxfImportModal.tsx` (0 refs externas)
5. `components/dashboard/MobileBottomSheet.tsx` (0 refs externas)
6. `components/dashboard/ResultsTable.tsx` (0 refs externas)
7. `components/dashboard/TransformationForm.tsx` (0 refs externas)
8. `lib/dwg-service.ts` (solo citado por `BatchImport.tsx` y `DxfImportModal.tsx` — arrastra `@mlightcad/libredwg-web`)
9. `src/components/map/LayerBand.tsx` (0 refs externas)

### 2.3 Scripts Python legacy o de respaldo (sin llamadas en `app/api/`)
- `src/engines/geodesy/transform/transform_v2_RESPALDO.py`: copia de respaldo manual; candidato directo a eliminar (el historial vive en Git).
- `src/engines/geodesy/transform/transform.py`: obsoleto (usa `proj=helmert` sin pivote con error de **80–170 m**, reemplazado por `transform_v2.py`). Riesgoso mantenerlo si alguien lo invoca por error.
- `src/engines/geodesy/exporters/render_sat.py` y `src/engines/geodesy/transform/motor_transformacion.py`: sin referencias en `app/api/`; confirmar si algún proceso externo/Desktop los ejecuta antes de archivar.

### 2.4 Activos muertos/duplicados en `public/` y artefactos de build en Git

| Ruta | Tamaño | Hash / Referencias | Diagnóstico |
|---|---:|---|---|
| `public/fonts/Roboto-Regular.ttf` | `503.0 KB` | **0 refs** en todo el repo | Fuente huérfana; hoy se copia a `out/fonts/` y entra al APK/OTA. |
| `public/images/geogis6-logo-horizontal.png` | `310.3 KB` | SHA-256 `7e24013a66e1ad7a`, **0 refs** | Duplicado byte-a-byte de `akeygis6-logo-horizontal.png`. |
| `public/images/geogis6-isotipo.png` | `235.5 KB` | SHA-256 `df0bb76bd777be29`, **0 refs** | Duplicado byte-a-byte de `akeygis6-isotipo.png`. |
| `public/index.html` | `134.9 KB` | **0 refs** (prototipo Leaflet + CDN Tailwind) | Legacy obsoleto; no se usa en Next.js ni Capacitor. |
| `public/template_previews/*.svg` | `12.8 KB` | Solo `generate_templates.py` / Web CAD | Excluir en `scripts/build-apk-export.mjs` (no borrar si la web los usa). |
| `GeoGis6_Android.apk` (raíz) | `4,135.9 KB` | **Trackeado en Git** | Binario compilado antiguo (infla el repositorio); CI publica el real en GitHub Releases. |
| `android/app/src/main/assets/public/*` | parte de `6,658.2 KB` | **Trackeado en Git** | Snapshot viejo; CI ejecuta `rm -rf android && npx cap add android` en cada build. |

### 2.5 Dependencias cruzadas peligrosas (acoplamientos detectados)
1. **`GeoGis6MobileShell.tsx` / `AuthProjectsScreen.tsx` → `src/components/ui/GeoGisLogo.tsx` → `lib/utils.ts`**: aunque está bajo `src/` (carpeta históricamente "web"), `GeoGisLogo.tsx` es **crítico para el APK**. No borrar `src/components/ui/` ni `lib/utils.ts` ni `public/images/akeygis6-*.png`.
2. **`ProjectMapScreen.tsx` → `components/ui/GeoGisCopyright.tsx` → `lib/utils.ts`**: otro puente compartido APK ↔ Web.
3. **`app/layout.tsx` → `LoadingOverlay.tsx` → `lib/store.ts` (`zustand`) + `ToasterProvider.tsx` (`react-hot-toast`)**: acoplamiento que mete lógica de escritorio dentro del bundle móvil.
4. **APK en ejecución → APIs de Render (`app/api/*`)**: aunque `scripts/build-apk-export.mjs` oculta `app/api/` durante el export del APK, el APK instalado **depende en tiempo de ejecución** de `geogis6-android.onrender.com` (`/api/auth/apk-login`, `/api/projects`, `/api/apk-version`, `/api/ota-bundle`, `/api/health`, `/api/geodesy/scan-document`), que a su vez dependen de `lib/db.ts`, `lib/auth.ts`, `lib/rbac.ts`, `src/middleware/authGuard.ts` (`@supabase/supabase-js`), `src/types/auth.ts` y `lib/serverOtaBundle.ts`.
5. **`tsconfig.json` → `../GeoGis_Desktop/node_modules/*`**: `typeRoots` y `paths` apuntan fuera del repositorio hacia una carpeta hermana de escritorio; acoplamiento frágil para builds reproducibles.

---

## 3. Capacidades y Permisos Android (`AndroidManifest.xml`, `build.gradle` y Plugins Capacitor)

### 3.1 Auditoría de `android/app/src/main/AndroidManifest.xml`

| Declaración | Estado actual | Uso real en código | Veredicto |
|---|---|---|---|
| `INTERNET` | Declarado | Tiles OpenLayers, login/sync Render, OTA updater, Release GitHub | **CRÍTICO — Mantener** |
| `ACCESS_FINE_LOCATION` | Declarado | `GeoGisGnssPlugin.java` (`GPS_PROVIDER`, `GnssStatus`, NMEA) y fallback `navigator.geolocation` | **CRÍTICO — Mantener** |
| `ACCESS_COARSE_LOCATION` | Declarado | Requerido junto con `ACCESS_FINE_LOCATION` en Android 12+ | **CRÍTICO — Mantener** |
| `CAMERA` | Declarado | Cámara AR (`getUserMedia`) en `PointLocateScreen.tsx` y captura de `Foto Hito` | **CRÍTICO — Mantener** |
| `android.hardware.camera` (`required="false"`) | Declarado | Permite instalar en dispositivos/emuladores sin cámara física | **CRÍTICO — Mantener** |
| `android:usesCleartextTraffic="true"` | Habilitado | Todas las URLs configuradas (`onrender.com`, `github.com`, Esri, Google) son **HTTPS** | **Endurecer** (pasar a `false` salvo que se requiera HTTP local en pruebas) |
| `android:allowBackup="true"` | Habilitado | Podría respaldar `localStorage`/WebView con token de sesión y proyectos privados | **Endurecer** (evaluar `false` o reglas `dataExtractionRules`) |
| `FileProvider` (`${applicationId}.fileprovider`) | Declarado | Estándar de Capacitor / soporte de descargas e integraciones Android | **Mantener** |

> **Nota sobre sensores (brújula / rotación):** `Sensor.TYPE_ROTATION_VECTOR` y `TYPE_GEOMAGNETIC_ROTATION_VECTOR` usados en `GeoGisGnssPlugin.java` **no requieren permisos** en `AndroidManifest.xml`.

### 3.2 Auditoría de Plugins Capacitor y Gradle

| Plugin / Módulo | Instalado en `package.json` | Registrado en `capacitor.plugins.json` (local) | Uso real en código | Veredicto |
|---|---|---|---|---|
| `@capacitor/core` + `@capacitor/android` | Sí (`^7.4.4`) | Core | Bridge nativo y `registerPlugin('GeoGisGnss')` | **Mantener** |
| `@capgo/capacitor-updater` | Sí (`^7.4.0`) | No (snapshot local `[]` desactualizado; CI regenera `android/`) | `lib/mobileOtaUpdater.ts` (`notifyAppReady`, `download`, `set`) | **Mantener** |
| `GeoGisGnss` (plugin Java propio) | En `native-android/GeoGisGnssPlugin.java` | Registrado en `MainActivity.java` | `lib/mobileNativeGnss.ts` (`gnssStatus`, `gnssLocation`, `compassOrientation`, NMEA GSA/GGA) | **CRÍTICO — Mantener y extender** |
| `@capacitor/geolocation` | **No instalado** | No | No necesario (duplicaría `GeoGisGnss`) | **No instalar** |
| `@capacitor/camera` | **No instalado** | No | Cámara AR usa WebRTC `getUserMedia` | **No instalar** salvo captura nativa avanzada |
| `@capacitor/filesystem` / otros | **No instalados** | No | Descargas usan `Blob` + `DownloadListener` | Sin excedentes |

### 3.3 Preparación para futuras funciones GNSS avanzadas
- **Concentrar toda telemetría en `GeoGisGnssPlugin.java`**: ya dispone de `LocationManager.GPS_PROVIDER`, `GnssStatus.Callback`, `OnNmeaMessageListener` (GSA/GGA) y `SensorManager` (`TYPE_ROTATION_VECTOR` + `GeomagneticField`). Es la base ideal para añadir en el futuro `GnssMeasurementsEvent` (raw pseudoranges/carrier phase), promedio ponderado nativo, alertas de multipath o clientes NTRIP/Bluetooth RTK sin instalar plugins genéricos.
- **Permiso futuro opcional**: evaluar `android.permission.WAKE_LOCK` (o `FLAG_KEEP_SCREEN_ON` en la vista de promediado/replanteo) para evitar que la pantalla se apague durante ocupaciones estáticas.
- **Coherencia `capacitor.config.ts` vs `capacitor.config.json`**: ambos existen y están alineados (`com.geogis6.mobile`, `GeoCerm6`, `webDir: 'out'`); mantener `capacitor.config.ts` como fuente de verdad o asegurar sincronización.

---

## 4. Riesgos de Ruptura — Zona Intocable ("NO TOCAR")

Antes de ejecutar cualquier fase de limpieza, estos archivos y flujos quedan **protegidos**:

1. **Autenticación, Sesiones, Supabase y RBAC**
   - `app/api/auth/apk-login/route.ts`, `app/api/auth/logout/route.ts`, `app/api/auth/me/route.ts`
   - `lib/auth.ts`, `lib/session.ts`, `lib/rbac.ts`, `lib/db.ts`, `lib/authSchema.ts`
   - `proxy.ts`, `src/middleware/authGuard.ts`, `src/types/auth.ts`, `src/utils/device.ts`
   - `supabase/migrations/*`, `supabase_security_hardening.sql`
2. **Motores Geodésicos y Proyecciones Oficiales**
   - `components/geogis6-mobile/data/fieldData.ts` (proyecciones IGVSB `EPSG:2201–2204`, `EPSG:24818–24821`, guardia WGS84 en `parseCloudProjectParcels`)
   - `lib/geo-engine.ts`, `lib/idw-correction.ts`, `lib/malla-patven98.ts`
   - `lib/mobileGnssCorrection.ts` (`selectMotionAwareSamples`, calibración 1-punto)
   - `lib/mobileCompass.ts` (matriz 3D W3C, declinación WMM2025, convergencia UTM, proyección pinhole AR)
   - `src/engines/geodesy/transform/transform_v2.py` y exporters activos (`render.py`, `dxf_to_pdf.py`, `export_kml.py`, `cad_geometry.py`)
3. **OpenLayers y Shell Móvil de 5 Pantallas**
   - `components/geogis6-mobile/GeoGis6MobileShell.tsx`
   - `components/geogis6-mobile/AuthProjectsScreen.tsx`
   - `components/geogis6-mobile/ProjectMapScreen.tsx`
   - `components/geogis6-mobile/ParcelDetailScreen.tsx`
   - `components/geogis6-mobile/PointLocateScreen.tsx`
   - `components/geogis6-mobile/StakeoutRadar.tsx`
   - `components/geogis6-mobile/GnssDiagnosticsScreen.tsx`
   - `src/components/MapViewer.tsx` (visor web OpenLayers)
   - `src/components/ui/GeoGisLogo.tsx`, `components/ui/GeoGisCopyright.tsx`, `lib/utils.ts`
   - `public/images/akeygis6-logo-horizontal.png`, `public/images/akeygis6-isotipo.png`
4. **Pipeline GNSS Nativo, Offline y Build/OTA**
   - `native-android/GeoGisGnssPlugin.java` (fuente de verdad en CI; mantener espejo en `android/.../GeoGisGnssPlugin.java` si se compila local)
   - `lib/mobileNativeGnss.ts`, `lib/mobileOtaUpdater.ts`, `lib/mobileOfflineStore.ts`, `lib/mobileApi.ts`
   - `app/api/apk-version/route.ts`, `app/api/ota-bundle/route.ts`, `lib/serverOtaBundle.ts`
   - `scripts/build-apk-export.mjs`, `next.config.mjs`, `capacitor.config.ts`, `.github/workflows/build-apk.yml`, `keystore/geogis6-release.keystore`
   - `scripts/verify-localization-math.mjs` y `docs/parcel-localization-graph.{json,md}`

---

## 5. Plan de Limpieza en 4 Fases Atómicas y Reversibles

> Cada fase debe ejecutarse en **un commit independiente** para poder revertir con `git revert <sha>` si surge cualquier regresión.

### Fase 1: Permisos, Manifest, Capacitor y Artefactos Trackeados
*(Bajo riesgo — sin cambios de lógica runtime)*

| # | Archivo exacto | Acción | Impacto esperado | Reversibilidad | Verificación |
|---|---|---|---|---|---|
| 1.1 | `android/app/src/main/AndroidManifest.xml` y paso manifest de `.github/workflows/build-apk.yml` | Endurecer `android:usesCleartextTraffic="false"` (confirmando que no haya endpoints `http://`) y evaluar `android:allowBackup="false"`. | Mayor seguridad de red y protección de tokens/proyectos en backups Android. | Revertir el atributo booleano / commit. | Compilar APK en CI y probar login, sync de proyectos, tiles Esri/Google y check OTA en dispositivo real. |
| 1.2 | `GeoGis6_Android.apk` (raíz) + `.gitignore` | Dejar de trackear con `git rm --cached GeoGis6_Android.apk` y añadir `GeoGis6_Android.apk` a `.gitignore`. | Reduce ~`4.04 MB` por commit en el árbol del repo (CI lo sube a Releases). | `git checkout` / quitar regla de `.gitignore`. | Confirmar que el workflow de GitHub Actions sigue generando y publicando el asset en Releases. |
| 1.3 | `tsconfig.json` | Eliminar las referencias externas `../GeoGis_Desktop/node_modules/*` de `typeRoots` y `paths` (una vez validado `npm install` local). | Elimina acoplamiento frágil fuera del repositorio y hace builds reproducibles. | Revertir 4 líneas en `tsconfig.json`. | Ejecutar `npx tsc --noEmit` sin la carpeta hermana. |
| 1.4 | `capacitor.config.json` vs `capacitor.config.ts` | Conservar `capacitor.config.ts` como fuente única (verificar que `cap sync` la lea) o documentar sincronía obligatoria. | Evita desalineación silenciosa de `appId`/`allowNavigation`. | Restaurar archivo JSON desde Git. | Ejecutar `npx cap sync android` y revisar `android/app/src/main/assets/capacitor.config.json`. |

---

### Fase 2: Aislamiento de Fuga `app/layout.tsx`, Activos `public/` y Código Muerto
*(Alto impacto en tamaño del APK/OTA — riesgo bajo-medio)*

| # | Archivo exacto | Acción | Impacto esperado | Reversibilidad | Verificación |
|---|---|---|---|---|---|
| 2.1 | `scripts/build-apk-export.mjs` | **Aislar `app/layout.tsx` en export APK**: respaldar temporalmente `app/layout.tsx` (igual que `app/page.tsx`) y usar un layout mínimo exclusivo móvil sin `LoadingOverlay` ni `ToasterProvider` (conservando fuentes Google, metadata y `globals.css`). Además mover temporalmente `public/template_previews/` a `.apk-export-staging/` durante el export. | Elimina **11 archivos** (`lib/store.ts`, `lib/polygon-union.ts`, `LoadingOverlay`, `ToasterProvider`, `zustand`, `react-hot-toast`) del bundle JS del APK y `12.8 KB` de SVGs web. La versión Web SSR no cambia en absoluto. | Revertir commit de `scripts/build-apk-export.mjs`. | Ejecutar `npm run build:apk`, comprobar que `out/` no contiene `template_previews/` ni referencias a `LoadingOverlay` / `react-hot-toast`, y que la app arranca y muestra toasts nativos (`toastMsg`). |
| 2.2 | `public/fonts/Roboto-Regular.ttf` | **Eliminar** (0 referencias en todo el proyecto). | **-`503.0 KB`** directos en `public/`, `out/`, ZIP OTA y APK. | `git revert`. | `git grep "Roboto-Regular"` vacío + build Web y APK limpios. |
| 2.3 | `public/images/geogis6-logo-horizontal.png` y `public/images/geogis6-isotipo.png` | **Eliminar** duplicados exactos (mismo SHA-256 que `akeygis6-*.png`, 0 referencias). | **-`545.8 KB`** directos en `public/`, `out/`, ZIP OTA y APK. | `git revert`. | Verificar que `GeoGisLogo.tsx` y `app/layout.tsx` cargan `/images/akeygis6-*.png` sin 404. |
| 2.4 | `public/index.html` | **Eliminar** prototipo legacy Leaflet+CDN (0 referencias). | **-`134.9 KB`** y evita confusión con el `out/index.html` real de Next.js. | `git revert`. | Confirmar `npm run build` y `npm run build:apk` generan rutas y `out/index.html` correctamente. |
| 2.5 | `components/dashboard/{AdicoraRigidControls,BatchImport,BottomNavMobile,DxfImportModal,MobileBottomSheet,ResultsTable,TransformationForm}.tsx`, `lib/dwg-service.ts`, `src/components/map/LayerBand.tsx` | **Eliminar** (9 archivos 100% inalcanzables desde APK y Web/API). *Nota*: si se planea reactivar importación DWG/DXF en el futuro, mover primero a una rama `archive/legacy-cad` o tag antes de borrar. | Menor superficie de mantenimiento y desbloquea la retirada de `@mlightcad/libredwg-web`. | Tag Git `pre-cleanup-legacy-cad` + `git revert`. | `npx tsc --noEmit`, `npm run build` (Web/Render) y `npm run build:apk`. |
| 2.6 | `src/engines/geodesy/transform/transform_v2_RESPALDO.py` y `transform.py` | **Eliminar** respaldo manual y motor sin pivote obsoleto (80–170 m de error). Dejar `render_sat.py` y `motor_transformacion.py` hasta confirmar uso en Desktop. | Evita invocaciones accidentales al modelo geodésico incorrecto. | `git revert`. | Probar `/api/transform` y `/api/geodetic` (ambos invocan `transform_v2.py`). |

---

### Fase 3: Limpieza de Dependencias en `package.json` y `patches/`
*(Impacto fuerte en peso de `node_modules`, memoria y velocidad de CI/Docker)*

| # | Lote / Archivos exactos | Acción | Impacto esperado | Reversibilidad | Verificación |
|---|---|---|---|---|---|
| 3.1 | **Lote 3A** (`package.json`, `package-lock.json`, `patches/aspose-cad+23.1.2.patch`) | Desinstalar los **18 paquetes con 0 referencias**: `aspose-cad`, `patch-package`, `@openrouter/agent`, `jsonwebtoken`, `jspdf`, `pdf-lib`, `pdfkit`, `@types/pdfkit`, `blob-stream`, `html2canvas`, `html-to-image`, `file-saver`, `@types/file-saver`, `utm`, `@types/utm`, `cors`, `dotenv`, `autoprefixer`. Eliminar `patches/aspose-cad+23.1.2.patch` y quitar `patch-package &&` de `scripts.postinstall`. | Reducción masiva de `node_modules` (varios cientos de MB por `aspose-cad` WASM, `pdfkit`, `jspdf`, etc.) y builds mucho más rápidos en GitHub Actions y Render. | `git revert` + `npm install --legacy-peer-deps`. | `npm install --legacy-peer-deps`, `npx tsc --noEmit`, `npm run build`, `npm run build:apk`. |
| 3.2 | **Lote 3B (opcional tras Fase 2.5)** (`package.json`, `scripts/copy-libredwg-wasm.mjs`) | Desinstalar `@mlightcad/libredwg-web`, eliminar `scripts/copy-libredwg-wasm.mjs` y quitar su llamada de `prebuild` / `postinstall`. | Elimina descarga y copia de archivos `.wasm` pesados usados solo por el `lib/dwg-service.ts` huérfano. | `git revert`. | `npm run build` y `npm run build:apk` completan sin `public/wasm/`. |
| 3.3 | **Lote 3C (estrategia de aislamiento futuro)** | **NO desinstalar** los 15 paquetes de la Tabla 1B (`pg`, `bcryptjs`, `jose`, `zod`, `@supabase/supabase-js`, `ioredis`, `exceljs`, `docx`, `dxf-*`, `jszip`, `zustand`, `react-hot-toast`) mientras Render siga usando este mismo `package.json`. Si más adelante se separa en monorepo (`apps/mobile` + `apps/api`), moverlos solo a `apps/api` / `apps/web`. | Mantiene intacta la versión Web y la API de Render consumida por el APK. | N/A (decisión arquitectónica). | Verificar que `Dockerfile` sigue compilando y levantando en Render. |
| 3.4 | `package.json` (`overrides.magic-string`) | Comprobar con `npm ls magic-string` tras 3A/3B si el override sigue siendo necesario; si nadie lo usa, retirarlo. | Reduce overrides manuales heredados. | `git revert`. | `npm install --legacy-peer-deps` sin warnings/conflictos. |

---

### Fase 4: Verificación Integral de Build y Smoke Test en Campo

Ejecutar **al cierre de cada fase** (y completa al final):

1. **Verificación matemática GNSS / AR (sin `node_modules`)**:
   - `node scripts/verify-localization-math.mjs` → debe terminar con **`ALL 12 LOCALIZATION MATH TESTS PASSED`**.
2. **Paridad de plugin nativo Java**:
   - Confirmar que `native-android/GeoGisGnssPlugin.java` y `android/app/src/main/java/com/geogis6/mobile/GeoGisGnssPlugin.java` son idénticos si se conservan ambos.
3. **Verificación de tipos y build Web/API (Render)**:
   - `npx tsc --noEmit`
   - `npm run build` (modo SSR completo, verificando `/login`, `/dashboard`, `/api/apk-version`, `/api/ota-bundle`, `/api/auth/apk-login`, `/api/projects`).
4. **Verificación de export estático APK y peso**:
   - `npm run build:apk` → validar que `out/index.html` exista, comparar tamaño total de `out/` (esperado: **caída de ~`2.23 MB` → ~`1.0–1.1 MB`** tras Fase 2).
   - Inspeccionar `out/` para confirmar ausencia de `Roboto-Regular.ttf`, `geogis6-*.png`, `index.html` legacy y `template_previews/`.
5. **Verificación de CI Android + OTA**:
   - Confirmar en GitHub Actions que el workflow completa los pasos 1–17 (`Build Signed Release APK with Gradle`, `apksigner verify`, publicación Release).
   - Verificar `https://geogis6-android.onrender.com/api/apk-version` (nuevo `versionCode`, `nativeVersionCode` y `bundleSha256` válido de 64 hex).
6. **Smoke Test en dispositivo Android real (las 5 pantallas)**:
   - **Login / Proyectos**: autenticación cloud y modo offline + carga de proyecto.
   - **Mapa (OpenLayers)**: carga de tiles Esri/Google, polígonos de parcelas y puck GPS.
   - **Parcelas**: detalle de vértices, cambio REGVEN ↔ PSAD56 y export TXT/DXF/KML local.
   - **Localización (Radar + AR 3D)**: distancia/azimut, `Brújula 3D`, cámara AR con pin proyectado al suelo y calibración 1-punto.
   - **Satélites / GNSS**: skyplot nativo `GeoGisGnss`, `HDOP`, dispersión, nivel IMU y filtros de corrección.
   - **OTA**: actualización en línea detectada correctamente desde una versión anterior.

---

## Impacto Estimado Acumulado al Completar Fases 1–3

- **Activos en `public/`**: `-1,183.7 KB` (**-67.9%**) permanentes (+ `-12.8 KB` excluidos en export APK).
- **Bundle JS/CSS de `out/` y paquete OTA `.zip`**: reducción relevante al cortar la fuga de `app/layout.tsx` (`lib/store.ts`, `lib/polygon-union.ts`, `zustand`, `react-hot-toast`).
- **Peso del repositorio Git**: `-4.04 MB` inmediatos al dejar de trackear `GeoGis6_Android.apk`.
- **`package.json`**: de **53 → 34 paquetes** (`-19`, **-35.8%** de dependencias totales), eliminando `aspose-cad`, `pdfkit`, `jspdf`, `pdf-lib`, `html2canvas`, `html-to-image`, `jsonwebtoken`, `utm`, `@mlightcad/libredwg-web` y `patch-package`.
- **Base GNSS limpia**: queda aislada en `GeoGisGnssPlugin.java` + `lib/mobileNativeGnss.ts` + `lib/mobileGnssCorrection.ts` + `lib/mobileCompass.ts`, lista para promediado ponderado avanzado, NMEA/satélites extendidos y replanteo de precisión.
