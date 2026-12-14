import { NextResponse } from 'next/server';
import fs from 'fs';
import path from 'path';
import { createHash } from 'crypto';
import { runPythonScript } from '@/src/lib/python-bridge';
import { cacheGet, cacheSet } from '@/lib/cache';
import { enforceAuthAndDeviceGuard } from '@/src/middleware/authGuard';
import { getRoleConstraints, isDemoRole } from '@/src/types/auth';
import { cleanupOutputsDirAsync } from '@/src/utils/dxfWatermark';

export const dynamic = 'force-dynamic';

const CACHE_TTL_PDF = 86_400;
const isRenderCloud = Boolean(process.env.RENDER || process.env.NODE_ENV === 'production');
const MAX_POINTS = isRenderCloud ? 500 : 5000;
const MAX_JSON_BYTES = isRenderCloud ? 8 * 1024 * 1024 : 20 * 1024 * 1024;

function pdfCacheKey(body: any, role: string, shouldWatermark: boolean): string {
  const stable = JSON.stringify({ ...body, __role: role, __wm: shouldWatermark }, (_k, v) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.keys(v).sort().reduce((a, k) => { (a as any)[k] = (v as any)[k]; return a; }, {} as any)
      : v
  );
  return `pdf_v1:${createHash('sha256').update(stable).digest('hex')}`;
}

function validateCadPayload(body: any, maxPointsAllowed: number | null) {
  if (!body || typeof body !== 'object') {
    return 'Payload invalido';
  }
  if (!Array.isArray(body.points)) {
    return 'points debe ser un array';
  }
  const minPts = body.geometryType === 'puntos' ? 1 : body.geometryType === 'abierta' ? 2 : 3;
  if (body.points.length < minPts) {
    return `La parcela debe tener al menos ${minPts} punto(s) para geometría ${body.geometryType || 'cerrada'}`;
  }
  const limit = maxPointsAllowed !== null ? Math.min(MAX_POINTS, maxPointsAllowed) : MAX_POINTS;
  if (body.points.length > limit) {
    return `Su perfil permite un máximo de ${limit} vértices por cálculo/exportación (recibidos: ${body.points.length})`;
  }
  if (Buffer.byteLength(JSON.stringify(body), 'utf8') > MAX_JSON_BYTES) {
    return 'Payload demasiado grande';
  }
  return null;
}

/**
 * POST /api/export/pdf
 * Exportación de planos PDF vectoriales monocromáticos A3 idénticos al DXF oficial.
 * Estrictamente bloqueada para el rol 'demo' y 'operador_campo'.
 * Si no se envían puntos/parcelas, actúa como validación RBAC previa (usado en modo Ortofoto).
 */
export async function POST(request: Request) {
  const guard = await enforceAuthAndDeviceGuard(request, {
    requiredCapability: 'export_pdf',
    endpoint: '/api/export/pdf',
  });

  if (!guard.ok) {
    return guard.response;
  }

  if (isDemoRole(guard.canonicalRole)) {
    return NextResponse.json(
      {
        error: 'La descarga de PDF, memorias descriptivas y fichas catastrales está estrictamente bloqueada en Modo Demo.',
        code: 'DEMO_PDF_BLOCKED',
      },
      { status: 403 },
    );
  }

  try {
    const body = await request.json().catch(() => ({}));

    const hasGeometry =
      (Array.isArray(body?.parcels) && body.parcels.length > 0) ||
      (Array.isArray(body?.points) && body.points.length > 0) ||
      (Array.isArray(body?.puntos) && body.puntos.length > 0);

    if (!hasGeometry) {
      return NextResponse.json({
        ok: true,
        role: guard.canonicalRole,
        authorized: true,
        timestamp: new Date().toISOString(),
        projectName: body?.projectName || 'Plano Catastral',
      });
    }

    const constraints = getRoleConstraints(guard.canonicalRole);
    const shouldWatermark = Boolean(
      constraints.dxfWatermarkRequired || (constraints.capabilities as any)?.dxf_watermark,
    );

    if (Array.isArray(body.parcels) && body.parcels.length > 0) {
      if (!body.points || !Array.isArray(body.points) || body.points.length === 0) {
        body.points = body.parcels.flatMap((p: any) => p.points || p.puntos || []);
      }
    } else if (!body.points && body.puntos) {
      body.points = body.puntos;
      delete body.puntos;
    }

    const validationError = validateCadPayload(body, constraints.maxVerticesPerCalculation);
    if (validationError) {
      return NextResponse.json({ error: validationError }, { status: 403 });
    }

    body.watermark = shouldWatermark;
    if (!body.metadata || typeof body.metadata !== 'object') {
      body.metadata = {};
    }
    if (shouldWatermark) {
      body.metadata.demoWatermark = 'MODO DEMO - AKEYGIS6';
    } else {
      delete body.metadata.demoWatermark;
    }
    // Plano PDF monocromático CAD: no forzar ortofoto satelital salvo que el cliente lo solicite explícitamente
    if (body.metadata.includeSatellite === undefined && body.includeSatellite === undefined) {
      body.metadata.includeSatellite = false;
      body.includeSatellite = false;
    }

    const outputsDir = (process.env.NODE_ENV === 'production' && process.platform !== 'win32')
      ? path.join('/tmp', 'outputs')
      : path.resolve(process.cwd(), 'outputs');

    const key = pdfCacheKey(body, guard.canonicalRole, shouldWatermark);
    const cached = await cacheGet<{ filename: string; pages?: number }>(key);
    if (cached) {
      const cachedPath = path.join(/*turbopackIgnore: true*/ outputsDir, cached.filename);
      if (fs.existsSync(/*turbopackIgnore: true*/ cachedPath)) {
        const pdfUrl = `/api/download?file=${cached.filename}`;
        return NextResponse.json({
          ok: true,
          status: 'success',
          authorized: true,
          role: guard.canonicalRole,
          file: pdfUrl,
          fileUrl: pdfUrl,
          pdfUrl,
          pages: cached.pages ?? 1,
          cache: 'hit',
        });
      }
    }

    if (!fs.existsSync(/*turbopackIgnore: true*/ outputsDir)) {
      fs.mkdirSync(/*turbopackIgnore: true*/ outputsDir, { recursive: true });
    }
    cleanupOutputsDirAsync(outputsDir);

    const projectName = body.metadata?.projectName || body.metadata?.nombreProyecto || '';
    const sanitizedProjectName = String(projectName).replace(/[^a-z0-9]/gi, '_').toLowerCase();
    const filename = sanitizedProjectName
      ? `${sanitizedProjectName}_${Date.now()}.pdf`
      : `plano_${Date.now()}.pdf`;
    const outputFilePath = path.join(/*turbopackIgnore: true*/ outputsDir, filename);

    const TEMPLATE_DIRS = [
      path.join(process.cwd(), 'src/engines/geodesy/exporters/plantilla'),
      path.join(process.cwd(), 'plantilla'),
    ];
    function resolveTpl(tplFile: string): string | null {
      for (const d of TEMPLATE_DIRS) {
        const fp = path.join(/*turbopackIgnore: true*/ d, tplFile);
        if (fs.existsSync(/*turbopackIgnore: true*/ fp)) return fp;
      }
      return null;
    }

    let templatePath =
      resolveTpl('MENSURA_BASE00.dxf') ||
      path.join(/*turbopackIgnore: true*/ process.cwd(), 'src/engines/geodesy/exporters/plantilla/MENSURA_BASE00.dxf');
    if (body.templateId) {
      const metaPath = path.join(/*turbopackIgnore: true*/ process.cwd(), 'src/engines/geodesy/exporters/plantilla/templates_meta.json');
      try {
        const metaRaw = fs.readFileSync(/*turbopackIgnore: true*/ metaPath, 'utf-8');
        const templates = JSON.parse(metaRaw);
        const match = templates.find((t: any) => t.id === body.templateId && t.file);
        if (match && match.file) {
          const resolved = resolveTpl(match.file);
          if (resolved) templatePath = resolved;
        }
      } catch { /* fallback to default */ }
    }

    const scriptPath = path.join(/*turbopackIgnore: true*/ process.cwd(), 'src/engines/geodesy/exporters/render.py');
    const env = {
      ...process.env,
      GOOGLE_MAPS_API_KEY: process.env.GOOGLE_MAPS_API_KEY || '',
    };

    const result = await runPythonScript(scriptPath, {
      template_path: templatePath,
      output_path: outputFilePath,
      output_format: 'pdf',
      satellite_overlay: Boolean(body.satelliteOverlay),
      satellite_image_data_url: typeof body.satelliteImageDataUrl === 'string' ? body.satelliteImageDataUrl : null,
      payload: body,
      layout_config: body.layoutConfig || null,
      render_mode: body.renderMode || 'layout',
    }, env);

    if (result.status === 'success') {
      const pdfPath = (result as any).pdf_file || result.file || outputFilePath;
      if (fs.existsSync(/*turbopackIgnore: true*/ pdfPath)) {
        const pdfFilename = path.basename(pdfPath);
        const pages = (result as any).pages ?? 1;
        await cacheSet(key, { filename: pdfFilename, pages }, CACHE_TTL_PDF);
        const pdfUrl = `/api/download?file=${pdfFilename}`;
        return NextResponse.json({
          ok: true,
          status: 'success',
          authorized: true,
          role: guard.canonicalRole,
          file: pdfUrl,
          fileUrl: pdfUrl,
          pdfUrl,
          pages,
          cache: 'miss',
        });
      }
    }

    throw new Error(result.message || 'Error generando plano PDF');
  } catch (err: any) {
    console.error('[API Export PDF] Error:', err);
    return NextResponse.json(
      { error: err?.message || 'Error procesando exportación PDF' },
      { status: 500 },
    );
  }
}

export async function GET(request: Request) {
  const guard = await enforceAuthAndDeviceGuard(request, {
    requiredCapability: 'export_pdf',
    endpoint: '/api/export/pdf',
  });

  if (!guard.ok) {
    return guard.response;
  }

  return NextResponse.json({
    ok: true,
    role: guard.canonicalRole,
    authorized: true,
  });
}
