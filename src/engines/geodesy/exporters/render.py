import sys
import urllib.parse
import json
import math
import datetime
import pathlib
from pathlib import Path
import os
import ezdxf
from ezdxf.math import Matrix44
try:
    from ezdxf.enums import TextEntityAlignment
except Exception:
    # Fallback for older ezdxf versions without enums
    from ezdxf import const as _const
    class TextEntityAlignment:
        LEFT = _const.TEXT_ALIGNMENT_LEFT
        MIDDLE_CENTER = _const.TEXT_ALIGNMENT_MIDDLE_CENTER
        MIDDLE_RIGHT = _const.TEXT_ALIGNMENT_MIDDLE_RIGHT
# Configure ezdxf to locate SHX font files
ezdxf.options.support_dir = str(Path(__file__).parent / "fonts")
print(f"[DB] DXF Support Dir set to: {ezdxf.options.support_dir}", file=sys.stderr)
import unicodedata
import re
import io as _io

_EXPORTERS_DIR = str(Path(__file__).parent)
if _EXPORTERS_DIR not in sys.path:
    sys.path.insert(0, _EXPORTERS_DIR)

from cad_geometry import (
    annotate_parcel_cad,
    compute_outward_vertex_bisector,
    draw_segment_ticks,
    draw_utm_grid_left_top,
    find_guaranteed_interior_point,
    normalize_vertex_id,
    render_adaptive_construction_tables,
    render_contours_in_map_box,
    unify_parcels_exterior,
)

# ── Caché de template DXF (en memoria, por proceso Python) ──────────────────────
# Guarda el template original serializado como bytes (antes de eliminar entidades).
# Evita readfile() en cada request: ahorra ~0.5-1 s por generación de DXF.
_TEMPLATE_CACHE: dict = {}  # {template_path: bytes}
# ──────────────────────────────────────────────────────────────────────────────


def detect_epsg_regven(cx_utm: float) -> int:
    """Detecta el EPSG REGVEN según la coordenada Este del centroide (Venezuela: Zonas 19N=2201, 20N=2202, 21N=2203)."""
    if cx_utm < 500_000:
        return 2201
    elif cx_utm < 1_000_000:
        return 2202
    else:
        return 2203


# ── Croquis de Ubicación Vectorial Nativo (SUNAC / IGVSB) ──────────────────────
# La exportación DXF utiliza un croquis vectorial nativo de ubicación a escala
# reducida (1:5000) con el contorno de la parcela, vértices y rosa de los vientos,
# garantizando un archivo 100% portable y autónomo para cualquier versión de CAD.
# ──────────────────────────────────────────────────────────────────────────────

def clean_text(value, fallback=''):
    if value is None:
        return fallback
    val_str = str(value)
    # Normalize NFKD to strip accents/diacritics
    nfkd_form = unicodedata.normalize('NFKD', val_str)
    only_ascii = nfkd_form.encode('ASCII', 'ignore').decode('ASCII')
    # Keep only safe standard drawing chars
    cleaned = re.sub(r'[^a-zA-Z0-9.,:/()#°\'" \-]', '', only_ascii)
    return cleaned.strip()

def validate_layers(doc):
    """Validate that essential layers exist in the DXF document.
    Logs warnings to stderr if any are missing and creates them with default colors.
    """
    required_layers = {
        'MARCO': 7,
        'POLIGONO': 10,
        'TEXTOS': 7,
        'GRILLA': 8,
        'COTAS': 230,
        'NOTAS': 7,
        'COPYRIGHT': 8,
    }
    for layer_name, color in required_layers.items():
        if layer_name not in doc.layers:
            doc.layers.new(layer_name, dxfattribs={'color': color})
            print(f"[WARN] Layer '{layer_name}' was missing and has been created.", file=sys.stderr)


def format_number(value, decimals=3):
    try:
        val_float = float(value)
        if math.isfinite(val_float):
            return f"{val_float:.{decimals}f}"
        return f"{0.0:.{decimals}f}"
    except Exception:
        return f"{0.0:.{decimals}f}"

def get_bearing(dx, dy):
    angle_rad = math.atan2(abs(dx), abs(dy))
    angle_deg = math.degrees(angle_rad)
    d = math.floor(angle_deg)
    m_float = (angle_deg - d) * 60.0
    m = math.floor(m_float)
    s = (m_float - m) * 60.0
    ns = 'N' if dy >= 0 else 'S'
    ew = 'E' if dx >= 0 else 'W'
    return f"{ns} {d:02d}°{m:02d}'{s:05.2f}\" {ew}"

def get_bearing_deg(dx, dy):
    angle_rad = math.atan2(dx, dy)
    angle_deg = math.degrees(angle_rad)
    if angle_deg < 0:
        angle_deg += 360.0
    return format_number(angle_deg, 2)

def nice_step(value_range):
    if not math.isfinite(value_range) or value_range <= 0:
        return 10.0
    raw = value_range / 3.0
    power = 10.0 ** math.floor(math.log10(raw))
    normalized = raw / power
    if normalized <= 1.0:
        return power
    elif normalized <= 2.0:
        return 2.0 * power
    elif normalized <= 5.0:
        return 5.0 * power
    else:
        return 10.0 * power

def calculate_geometry(points):
    area = 0.0
    perim = 0.0
    n = len(points)
    for i in range(n):
        p1 = points[i]
        p2 = points[(i + 1) % n]
        area += p1['x'] * p2['y'] - p2['x'] * p1['y']
        perim += math.hypot(p2['x'] - p1['x'], p2['y'] - p1['y'])
    return {'area': area / 2.0, 'perim': perim, 'signedArea': area / 2.0}

def draw_line(msp, x1, y1, x2, y2, layer='MARCO', linetype=None, **kwargs):
    attribs = {'layer': layer}
    if linetype:
        attribs['linetype'] = linetype
    msp.add_line((x1, y1), (x2, y2), dxfattribs=attribs)

def draw_circle(msp, cx, cy, radius, layer='TEXTOS', **kwargs):
    msp.add_circle((cx, cy), radius, dxfattribs={'layer': layer})

def draw_rect(msp, x, y, w, h, thickness=0.0, layer='MARCO', **kwargs):
    pts = [(x, y), (x + w, y), (x + w, y + h), (x, y + h)]
    attribs = {'layer': layer}
    if thickness > 0:
        attribs['const_width'] = thickness
    msp.add_lwpolyline(pts, close=True, dxfattribs=attribs)

def draw_left_text(msp, x, y, height, text, rotation=0, layer='TEXTOS', style='GEO_ARIAL'):
    t = msp.add_text(text, dxfattribs={'layer': layer, 'height': height, 'rotation': rotation, 'color': 7, 'style': style})
    t.set_placement((x, y), align=TextEntityAlignment.LEFT)
    return t

def draw_centered_text(msp, x, y, height, text, rotation=0, layer='TEXTOS', style='GEO_ARIAL'):
    t = msp.add_text(text, dxfattribs={'layer': layer, 'height': height, 'rotation': rotation, 'color': 7, 'style': style})
    t.set_placement((x, y), align=TextEntityAlignment.MIDDLE_CENTER)
    return t

def draw_cell_text(msp, x, y, height, text, rotation=0, layer='TEXTOS', style='GEO_ARIAL'):
    t = msp.add_text(text, dxfattribs={'layer': layer, 'height': height, 'rotation': rotation, 'color': 7, 'style': style})
    t.set_placement((x, y), align=TextEntityAlignment.MIDDLE_CENTER)
    return t

def draw_compass_rose(msp, cx, cy, size, doc=None, has_template_blocks=False, style='GEO_ARIAL'):
    if has_template_blocks and doc and 'NORTE' in doc.blocks:
        try:
            scale = size / 5.5
            insert_x = cx - 700.96 * scale
            insert_y = cy - 488.98 * scale
            msp.add_blockref('NORTE', (insert_x, insert_y), dxfattribs={
                'xscale': scale,
                'yscale': scale,
                'layer': 'TEXTOS'
            })
            return
        except Exception as e:
            print(f"Failed to insert block NORTE: {e}", file=sys.stderr)
            
    # Fallback to simple geometric rose
    draw_circle(msp, cx, cy, size * 0.5, layer='TEXTOS')
    draw_circle(msp, cx, cy, size * 0.4, layer='TEXTOS')
    draw_line(msp, cx, cy + size, cx + size * 0.15, cy + size * 0.15, layer='TEXTOS')
    draw_line(msp, cx, cy + size, cx - size * 0.15, cy + size * 0.15, layer='TEXTOS')
    draw_line(msp, cx, cy - size, cx + size * 0.15, cy - size * 0.15, layer='TEXTOS')
    draw_line(msp, cx, cy - size, cx - size * 0.15, cy - size * 0.15, layer='TEXTOS')
    draw_line(msp, cx + size, cy, cx + size * 0.15, cy + size * 0.15, layer='TEXTOS')
    draw_line(msp, cx + size, cy, cx + size * 0.15, cy - size * 0.15, layer='TEXTOS')
    draw_line(msp, cx - size, cy, cx - size * 0.15, cy + size * 0.15, layer='TEXTOS')
    draw_line(msp, cx - size, cy, cx - size * 0.15, cy - size * 0.15, layer='TEXTOS')
    
    text_h = size * 0.3
    draw_centered_text(msp, cx, cy + size * 1.2, text_h, 'N', layer='TEXTOS', style=style)
    draw_centered_text(msp, cx, cy - size * 1.5, text_h, 'S', layer='TEXTOS', style=style)
    draw_centered_text(msp, cx + size * 1.3, cy - text_h * 0.5, text_h, 'E', layer='TEXTOS', style=style)
    draw_centered_text(msp, cx - size * 1.3, cy - text_h * 0.5, text_h, 'O', layer='TEXTOS', style=style)


# ══════════════════════════════════════════════════════════════════════════════
# FUNCIONES DXF PROFESIONALES (Fase 2)
# ══════════════════════════════════════════════════════════════════════════════

def draw_hatch_polygon(msp, doc, pts, layer='HATCH', color=253):
    """
    Paso 6 — Dibuja un HATCH (relleno sólido semi-transparente) sobre el polígono.
    Solo para polígonos cerrados con 3+ vértices. Usa edge_path con segmentos LINE
    para máxima compatibilidad con AutoCAD 2010+.
    """
    if len(pts) < 3:
        return
    # Asegurar que la capa HATCH existe
    if layer not in doc.layers:
        doc.layers.new(layer, dxfattribs={'color': color, 'linetype': 'CONTINUOUS'})
    try:
        hatch = msp.add_hatch(color=color, dxfattribs={'layer': layer})
        hatch.set_pattern_fill('SOLID')
        # Construir edge_path con segmentos LINE entre vértices consecutivos
        edge_path = hatch.paths.add_edge_path()
        n = len(pts)
        for i in range(n):
            p1 = pts[i]
            p2 = pts[(i + 1) % n]
            edge_path.add_line((p1['x'], p1['y']), (p2['x'], p2['y']))
        # Aplicar transparencia (70% trans → 30% visible)
        # ezdxf almacena transparencia como entero 0-90 (porcentaje)
        try:
            hatch.dxf.transparency = 0.70  # 70% transparente
        except Exception:
            pass
        print(f"[DXF] HATCH dibujado en capa {layer} con {n} vértices", file=sys.stderr)
    except Exception as e:
        print(f"[DXF] HATCH fallido (polígono cóncavo o auto-intersección): {e}", file=sys.stderr)


def draw_scale_bar(msp, x, y, print_scale, width, text_h, layer='COTAS', style='GEO_ARIAL'):
    """
    Dibuja una barra de escala gráfica proporcional en unidades del modelo (1 unidad DXF = 1 m).
    x, y: posición inferior izquierda de la barra.
    width: ancho máximo disponible para la barra en metros reales del terreno.
    """
    if width <= 0:
        return
    target_m = width * 0.68
    magnitude = 10.0 ** math.floor(math.log10(max(target_m, 0.1)))
    norm = target_m / magnitude
    if norm >= 5.0:
        nice_val = 5.0 * magnitude
    elif norm >= 2.0:
        nice_val = 2.0 * magnitude
    else:
        nice_val = 1.0 * magnitude

    bar_len = nice_val
    seg_len = bar_len / 4.0
    tick_h = text_h * 0.75

    msp.add_line((x, y), (x + bar_len, y), dxfattribs={'layer': layer})
    for i in range(5):
        tx = x + i * seg_len
        msp.add_line((tx, y), (tx, y + tick_h), dxfattribs={'layer': layer})
    for i in range(4):
        if i % 2 == 0:
            rect_pts = [
                (x + i * seg_len, y),
                (x + (i + 1) * seg_len, y),
                (x + (i + 1) * seg_len, y + tick_h),
                (x + i * seg_len, y + tick_h),
            ]
            msp.add_lwpolyline(rect_pts, close=True, dxfattribs={'layer': layer, 'const_width': text_h * 0.08})

    mid_txt = f"{nice_val * 0.5:.1f}m" if (nice_val * 0.5) % 1 else f"{int(nice_val * 0.5)}m"
    end_txt = f"{nice_val:.1f}m" if nice_val % 1 else f"{int(nice_val)}m"
    draw_left_text(msp, x, y + tick_h * 1.35, text_h * 0.65, '0', layer=layer, style=style)
    draw_centered_text(msp, x + bar_len * 0.5, y + tick_h * 1.7, text_h * 0.65, mid_txt, layer=layer, style=style)
    draw_centered_text(msp, x + bar_len, y + tick_h * 1.7, text_h * 0.65, end_txt, layer=layer, style=style)
    draw_centered_text(msp, x + bar_len * 0.5, y - text_h * 1.15, text_h * 0.72,
                       f"ESCALA GRAFICA 1:{int(print_scale)}", layer=layer, style=style)


def draw_membrete(msp, box_x, box_y, box_w, box_h, metadata, print_scale, fecha,
                  layer='MARCO', text_layer='TEXTOS', style='GEO_ARIAL'):
    """
    Paso 8 — Dibuja cuadro de membrete profesional venezolano en la esquina inferior derecha.
    Celdas: Número de Plano, Escala, Fecha, Revisión, Profesional, CIV, Municipio, Estado.
    """
    profesional = metadata.get('profesional') or ''
    civ = metadata.get('civ') or ''
    municipio = metadata.get('municipio') or ''
    estado = metadata.get('estado') or ''
    numero_plano = metadata.get('numeroplano') or ''
    revision = metadata.get('revision') or '0'

    # Limpieza
    def ct(v, fb=''):
        return clean_text(str(v) if v else fb, fb).upper()

    rows = [
        ('N DE PLANO', ct(numero_plano, '')),
        ('ESCALA',     f'1:{int(print_scale)}'),
        ('FECHA',      ct(fecha, datetime.date.today().strftime('%d/%m/%Y'))),
        ('REVISION',   ct(revision, '0')),
        ('PROFESIONAL', ct(profesional, '')),
        ('C.I.V.',     ct(civ, '')),
        ('MUNICIPIO',  ct(municipio, '')),
        ('ESTADO',     ct(estado, '')),
    ]

    n_rows = len(rows)
    row_h = box_h / n_rows
    label_w = box_w * 0.42
    text_h = min(row_h * 0.38, box_w * 0.018)

    # Marco exterior
    draw_rect(msp, box_x, box_y, box_w, box_h, layer=layer)

    for i, (label, value) in enumerate(rows):
        ry = box_y + box_h - (i + 1) * row_h
        # Línea divisoria horizontal
        if i > 0:
            draw_line(msp, box_x, ry + row_h, box_x + box_w, ry + row_h, layer=layer)
        # Separador etiqueta/valor
        draw_line(msp, box_x + label_w, ry, box_x + label_w, ry + row_h, layer=layer)
        # Textos
        mid_y = ry + row_h / 2.0
        draw_centered_text(msp, box_x + label_w / 2.0, mid_y - text_h * 0.5, text_h,
                           label, layer=text_layer, style=style)
        draw_left_text(msp, box_x + label_w + text_h * 0.4, mid_y - text_h * 0.5, text_h,
                       value, layer=text_layer, style=style)

    print(f"[DXF] Membrete profesional dibujado: {n_rows} filas en ({box_x:.1f},{box_y:.1f})", file=sys.stderr)


# ══════════════════════════════════════════════════════════════════════════════

def _to_finite_float(val):
    if val is None or val == '':
        return None
    try:
        f = float(val)
        return f if math.isfinite(f) else None
    except Exception:
        return None


def _extract_coords(pt):
    """Helper to extract finite X and Y from various payload formats."""
    if not isinstance(pt, dict):
        return None, None
    x, y = None, None
    for k_x in ('x', 'este', 'e'):
        x = _to_finite_float(pt.get(k_x))
        if x is not None:
            break
    for k_y in ('y', 'norte', 'n'):
        y = _to_finite_float(pt.get(k_y))
        if y is not None:
            break
    for container_key in ('result', 'input'):
        if x is not None and y is not None:
            break
        sub = pt.get(container_key)
        if isinstance(sub, dict):
            if x is None:
                for k_x in ('este', 'x', 'e'):
                    x = _to_finite_float(sub.get(k_x))
                    if x is not None:
                        break
            if y is None:
                for k_y in ('norte', 'y', 'n'):
                    y = _to_finite_float(sub.get(k_y))
                    if y is not None:
                        break
    return x, y


def render_pure_dxf(doc, msp, processed_parcels, payload, metadata, output_path, text_style='GEO_ARIAL'):
    """
    Exporta DXF PURO en Espacio de Modelo (R2010, metros 1:1 exactos en UTM REGVEN)
    con todos los polígonos, líneas y vértices de un proyecto, sin plantilla A3,
    sin cajetín, sin marcos ni tablas externas. Cada parcela escala sus textos
    a su propio tamaño real para evitar distorsión cuando el proyecto abarca kilómetros.
    """
    pure_layers = {
        'POLIGONOS': 1,   # Rojo estándar poligonales
        'PUNTOS': 3,      # Verde vértices
        'COTAS': 2,       # Amarillo cotas Z
        'TEXTOS': 7,      # Blanco/Negro rótulos
        'COPYRIGHT': 8,
    }
    for lname, lcolor in pure_layers.items():
        if lname not in doc.layers:
            doc.layers.new(lname, dxfattribs={'color': lcolor})
        else:
            doc.layers.get(lname).dxf.color = lcolor

    min_x = min(p['min_x'] for p in processed_parcels)
    max_x = max(p['max_x'] for p in processed_parcels)
    min_y = min(p['min_y'] for p in processed_parcels)
    max_y = max(p['max_y'] for p in processed_parcels)

    for p_item in processed_parcels:
        p_pts = p_item['pts']
        p_geom = p_item['geometryType']
        n_pts = len(p_pts)
        if n_pts == 0:
            continue

        if p_geom == 'cerrada' and n_pts >= 3:
            msp.add_lwpolyline(
                [(pt['x'], pt['y']) for pt in p_pts],
                close=True,
                dxfattribs={'layer': 'POLIGONOS', 'const_width': 0.0},
            )
        elif p_geom == 'abierta' and n_pts >= 2:
            msp.add_lwpolyline(
                [(pt['x'], pt['y']) for pt in p_pts],
                close=False,
                dxfattribs={'layer': 'POLIGONOS', 'const_width': 0.0},
            )

        p_span = max(p_item['data_w'], p_item['data_h'], 1.0)
        if p_geom != 'puntos' and n_pts >= 2 and p_item['perim'] > 0:
            edge_lens = []
            seg_count = n_pts if p_geom == 'cerrada' else n_pts - 1
            for si in range(seg_count):
                pa = p_pts[si]
                pb = p_pts[(si + 1) % n_pts]
                el = math.hypot(pb['x'] - pa['x'], pb['y'] - pa['y'])
                if el > 1e-4:
                    edge_lens.append(el)
            min_edge = min(edge_lens) if edge_lens else p_span
            avg_edge = p_item['perim'] / max(seg_count, 1)
            pt_h = max(0.35, min(min_edge * 0.14, avg_edge * 0.07, p_span * 0.035, 3.0))
        else:
            pt_h = max(0.6, min(p_span * 0.018, 3.5))

        marker_r = pt_h * 0.22

        for idx, pt in enumerate(p_pts):
            vx, vy = pt['x'], pt['y']
            zv = _to_finite_float(pt.get('z'))
            point_coord = (vx, vy, zv) if zv is not None else (vx, vy, 0.0)
            msp.add_point(point_coord, dxfattribs={'layer': 'PUNTOS'})
            draw_circle(msp, vx, vy, marker_r, layer='PUNTOS')

            id_txt = normalize_vertex_id(pt.get('id'), idx + 1)
            if p_geom == 'cerrada' and n_pts >= 3:
                bx, by = compute_outward_vertex_bisector(
                    idx, p_pts, p_item['is_ccw'], probe_eps=max(marker_r * 1.8, 0.02)
                )
                off = marker_r + pt_h * 1.05
                draw_centered_text(
                    msp, vx + bx * off, vy + by * off, pt_h, id_txt,
                    layer='TEXTOS', style=text_style
                )
            else:
                draw_left_text(
                    msp, vx + marker_r + pt_h * 0.45, vy + pt_h * 0.35, pt_h, id_txt,
                    layer='TEXTOS', style=text_style
                )

            if zv is not None and abs(zv) > 1e-4:
                draw_left_text(
                    msp, vx + marker_r + pt_h * 0.45, vy - pt_h * 0.95, pt_h * 0.78,
                    f"Z:{zv:.2f}", layer='COTAS', style=text_style
                )

        p_name = p_item['nombre']
        if p_geom == 'cerrada' and n_pts >= 3:
            (in_x, in_y), max_clr = find_guaranteed_interior_point(p_pts, p_item['cx'], p_item['cy'])
            inner_dim = max(min(p_item['data_w'], p_item['data_h']), 1.0)
            lbl_h = max(0.45, min(inner_dim * 0.065, max_clr * 0.32 if max_clr > 0 else inner_dim * 0.05, 5.0))
            area_m2 = p_item['area_mensura']
            area_ha = area_m2 / 10000.0
            area_txt = f"SUP: {area_ha:.4f} ha ({area_m2:.2f} m2)" if area_m2 >= 10000.0 else f"SUP: {area_m2:.2f} m2"
            per_txt = f"PER: {p_item['perim']:.2f} m"
            longest_len = max(len(p_name), len(area_txt), len(per_txt), 1)
            if max_clr > 0:
                max_fit_h = (max_clr * 1.75) / max(longest_len * 0.65, 1.0)
                lbl_h = max(0.35, min(lbl_h, max_fit_h))
            line_gap = lbl_h * 1.35
            draw_centered_text(msp, in_x, in_y + line_gap, lbl_h, p_name, layer='TEXTOS', style=text_style)
            draw_centered_text(msp, in_x, in_y, lbl_h * 0.88, area_txt, layer='TEXTOS', style=text_style)
            draw_centered_text(msp, in_x, in_y - line_gap, lbl_h * 0.82, per_txt, layer='TEXTOS', style=text_style)
        elif p_geom == 'abierta' and n_pts >= 2:
            mid_i = (n_pts - 1) // 2
            mx = (p_pts[mid_i]['x'] + p_pts[mid_i + 1]['x']) * 0.5
            my = (p_pts[mid_i]['y'] + p_pts[mid_i + 1]['y']) * 0.5
            draw_centered_text(
                msp, mx, my + pt_h * 1.4, pt_h * 1.05,
                f"{p_name} (L={p_item['perim']:.2f} m)",
                layer='TEXTOS', style=text_style
            )
        elif n_pts >= 2:
            draw_centered_text(
                msp, p_item['cx'], p_item['cy'] + pt_h * 1.4, pt_h * 1.05,
                f"{p_name} ({n_pts} PTS)",
                layer='TEXTOS', style=text_style
            )

    g_w = max(max_x - min_x, 10.0)
    g_h = max(max_y - min_y, 10.0)
    g_cx = (min_x + max_x) * 0.5
    g_cy = (min_y + max_y) * 0.5
    pad = max(g_w, g_h) * 0.08

    should_watermark = bool(
        payload.get('watermark')
        or (isinstance(metadata, dict) and metadata.get('demoWatermark'))
    )
    if should_watermark:
        wm_layer = 'DEMO_WATERMARK_GEOTRANSFORMER'
        if wm_layer not in doc.layers:
            doc.layers.new(wm_layer, dxfattribs={'color': 1})
        wm_h = max(1.5, min(g_w, g_h) * 0.032)
        draw_centered_text(
            msp, g_cx, g_cy + wm_h * 0.75, wm_h,
            'VERSION DEMO - AKEYGIS6 - SIN VALIDEZ CATASTRAL OFICIAL',
            rotation=30, layer=wm_layer, style=text_style
        )

    copy_label = '© 2026 GeoCerm6 by PCRM C.A.'
    copy_h = max(0.8, min(g_w, g_h) * 0.008)
    msp.add_text(
        copy_label,
        dxfattribs={'height': copy_h, 'layer': 'COPYRIGHT', 'style': text_style},
    ).set_placement(
        (max_x, min_y - pad * 0.45),
        align=TextEntityAlignment.MIDDLE_RIGHT,
    )

    ext_min = (min_x - pad, min_y - pad, 0.0)
    ext_max = (max_x + pad, max_y + pad, 0.0)
    doc.header['$EXTMIN'] = ext_min
    doc.header['$EXTMAX'] = ext_max
    doc.header['$LIMMIN'] = (ext_min[0], ext_min[1])
    doc.header['$LIMMAX'] = (ext_max[0], ext_max[1])

    try:
        from ezdxf import zoom
        zoom.extents(msp, factor=1.08)
    except Exception:
        pass

    view_w = max(g_w + 2.0 * pad, 20.0)
    view_h = max(g_h + 2.0 * pad, view_w / 1.34)
    view_aspect = max(1.34, view_w / max(1e-6, view_h))
    try:
        active_vports = [vp for vp in doc.viewports if str(vp.dxf.name).upper() == '*ACTIVE']
        if not active_vports:
            vp = doc.viewports.new('*Active')
            active_vports = [vp]
        for vp in active_vports:
            vp.dxf.center = (g_cx, g_cy)
            vp.dxf.height = view_h
            vp.dxf.aspect_ratio = view_aspect
            vp.dxf.target = (0.0, 0.0, 0.0)
            vp.dxf.direction = (0.0, 0.0, 1.0)
    except Exception as e:
        print(f"Warning setting active viewport zoom in pure mode: {e}", file=sys.stderr)

    try:
        auditor = doc.audit()
        if auditor.has_errors:
            auditor.fixes
    except Exception:
        pass

    base_no_ext = os.path.splitext(output_path)[0]
    dxf_path = output_path if output_path.lower().endswith('.dxf') else f"{base_no_ext}.dxf"
    doc.saveas(dxf_path)

    return {
        'status': 'success',
        'render_mode': 'pure',
        'parcel_count': len(processed_parcels),
        'file': dxf_path,
        'dxf_file': dxf_path,
        'bounds': {'minE': min_x, 'maxE': max_x, 'minN': min_y, 'maxN': max_y},
    }

def main():
    try:
        input_data = sys.stdin.read()
        if not input_data:
            print(json.dumps({'status': 'error', 'message': 'No input data provided'}))
            sys.exit(1)
        data = json.loads(input_data)
        
        template_path = data.get('template_path')
        output_path = data.get('output_path')
        payload_input = data.get('payload')

        if not template_path or not output_path or not payload_input:
            print(json.dumps({'status': 'error', 'message': 'Missing required fields: template_path, output_path, or payload'}))
            sys.exit(1)
            
        payload = payload_input
        output_format = str(data.get('output_format') or payload.get('outputFormat') or 'dxf').lower()
        render_mode = str(data.get('render_mode') or payload.get('renderMode') or 'layout').lower()
        include_svg = bool(data.get('include_svg') or payload.get('includeSvg') or False)
        satellite_overlay = bool(data.get('satellite_overlay') or payload.get('satelliteOverlay') or False)
        satellite_image_data_url = data.get('satellite_image_data_url') or payload.get('satelliteImageDataUrl') or None
    except Exception as e:
        print(json.dumps({'status': 'error', 'message': f'Invalid input: {str(e)}'}))
        sys.exit(1)
    
    # Extract required fields with defaults
    sat_img_path = None  # Assigned if satellite image is embedded
    metadata = payload.get('metadata', {})
    text_style = payload.get('textStyle', 'GEO_ARIAL')
    dxf_scale_factor = payload.get('dxfScaleFactor', 1.0)
    dxf_offset_x = payload.get('dxfOffsetX', 0)
    dxf_offset_y = payload.get('dxfOffsetY', 0)
    include_satellite = payload.get('includeSatellite')
    if include_satellite is None and isinstance(metadata, dict):
        include_satellite = metadata.get('includeSatellite', True)
    if include_satellite is None:
        include_satellite = True
    else:
        include_satellite = bool(include_satellite)

    # Crear documento DXF limpio R2010 desde cero para evitar objetos/diccionarios
    # huérfanos de plantillas antiguas que obligan a ejecutar AUDIT en AutoCAD.
    doc = ezdxf.new('R2010')
    doc.header['$INSUNITS'] = 6
    msp = doc.modelspace()
    has_template_blocks = False

    doc.header['$TEXTSTYLE'] = 'GEO_ARIAL'

    styles_to_register = [
        ('GEO_ARIAL', 'arial.ttf', True),
        ('GEO_SHX', 'simplex.shx', False),
    ]
    for style_name, font_name, is_tt in styles_to_register:
        if style_name in doc.styles:
            style = doc.styles.get(style_name)
        else:
            style = doc.styles.new(style_name)
        style.dxf.font = font_name
        style.dxf.height = 0.0
        style.dxf.width = 1.0
    
    common_styles = [
        ('STANDARD', 'arial.ttf', True),
        ('ROMANS', 'arial.ttf', True),
        ('SIMPLEX', 'arial.ttf', True),
    ]
    for style_name, font_name, is_tt in common_styles:
        if style_name not in doc.styles:
            doc.styles.new(style_name)
        style = doc.styles.get(style_name)
        style.dxf.font = font_name
        style.dxf.height = 0.0
        style.dxf.width = 1.0
    
    if 'MARCO' not in doc.layers:
        doc.layers.new('MARCO', dxfattribs={'color': 7})
    else:
        doc.layers.get('MARCO').dxf.color = 7
        
    if 'POLIGONO' not in doc.layers:
        doc.layers.new('POLIGONO', dxfattribs={'color': 10})
    else:
        doc.layers.get('POLIGONO').dxf.color = 10
        
    if 'TEXTOS' not in doc.layers:
        doc.layers.new('TEXTOS', dxfattribs={'color': 7})
    else:
        doc.layers.get('TEXTOS').dxf.color = 7
        
    if 'GRILLA' not in doc.layers:
        doc.layers.new('GRILLA', dxfattribs={'color': 8})
    else:
        doc.layers.get('GRILLA').dxf.color = 8
        
    validate_layers(doc)
        
    if 'COTAS' not in doc.layers:
        doc.layers.new('COTAS', dxfattribs={'color': 230})
    else:
        doc.layers.get('COTAS').dxf.color = 230

    if 'UBICACION' not in doc.layers:
        doc.layers.new('UBICACION', dxfattribs={'color': 4})  # Cian — capa plano de ubicación
    else:
        doc.layers.get('UBICACION').dxf.color = 4
    
    msp = doc.modelspace()

    # ── Parse Parcela(s) ──────────────────────────────────────────────────────
    raw_parcels = payload.get('parcels')
    if not raw_parcels or not isinstance(raw_parcels, list):
        pts_input = payload.get('points') or payload.get('puntos') or []
        raw_parcels = [{
            'nombre': metadata.get('projectName', 'PARCELA'),
            'puntos': pts_input,
            'area': metadata.get('areaDoc'),
            'geometryType': payload.get('geometryType') or metadata.get('geometryType', 'cerrada')
        }]

    contours_data = payload.get('contoursData')
    has_contours = isinstance(contours_data, dict) and bool(contours_data.get('contours'))

    vertices_z_by_idx = []
    vertices_z_by_id = {}
    if has_contours and isinstance(contours_data.get('verticesZ'), list):
        for vz_item in contours_data.get('verticesZ'):
            if isinstance(vz_item, dict):
                z_v = vz_item.get('z')
                vid = clean_text(vz_item.get('id') or '', '')
                try:
                    zf = float(z_v) if z_v is not None else None
                except Exception:
                    zf = None
                vertices_z_by_idx.append(zf)
                if vid and zf is not None:
                    vertices_z_by_id[vid] = zf
            else:
                try:
                    vertices_z_by_idx.append(float(vz_item))
                except Exception:
                    vertices_z_by_idx.append(None)

    processed_parcels = []
    all_raw_xs, all_raw_ys = [], []

    for p_idx, p_data in enumerate(raw_parcels):
        p_pts_raw = p_data.get('points') or p_data.get('puntos') or []
        p_name = clean_text(p_data.get('nombre') or f"PARCELA_{p_idx + 1}", f"PARCELA_{p_idx + 1}")
        p_geom_type = p_data.get('geometryType') or 'cerrada'
        
        parsed_pts = []
        for index, pt in enumerate(p_pts_raw):
            x_val, y_val = _extract_coords(pt)
            pt_id = pt.get('id', str(index + 1))
            if not pt_id:
                pt_id = str(index + 1)
            clean_id = clean_text(pt_id, str(index + 1))
            z_val = None
            for kz in ('cota_regven', 'z', 'h', 'alt'):
                if pt.get(kz) is not None:
                    try:
                        zv = float(pt.get(kz))
                        if math.isfinite(zv):
                            z_val = zv
                            break
                    except Exception:
                        pass
            if z_val is None and isinstance(pt.get('result'), dict):
                res_d = pt['result']
                for kz in ('cota_regven', 'h', 'alt', 'z'):
                    if res_d.get(kz) is not None:
                        try:
                            zv = float(res_d.get(kz))
                            if math.isfinite(zv):
                                z_val = zv
                                break
                        except Exception:
                            pass
            if z_val is None and has_contours and p_idx == 0:
                if clean_id in vertices_z_by_id:
                    z_val = vertices_z_by_id[clean_id]
                elif index < len(vertices_z_by_idx):
                    z_val = vertices_z_by_idx[index]

            if x_val is not None and y_val is not None:
                parsed_pts.append({
                    'x': x_val,
                    'y': y_val,
                    'z': z_val,
                    'id': clean_id
                })
        
        if not parsed_pts:
            continue

        raw_xs = [p['x'] for p in parsed_pts]
        raw_ys = [p['y'] for p in parsed_pts]
        all_raw_xs.extend(raw_xs)
        all_raw_ys.extend(raw_ys)

        scaled_pts = [
            {
                'x': (p['x'] + dxf_offset_x) * dxf_scale_factor,
                'y': (p['y'] + dxf_offset_y) * dxf_scale_factor,
                'z': p.get('z'),
                'id': p['id']
            } for p in parsed_pts
        ]

        if p_geom_type == 'cerrada' and len(scaled_pts) >= 4:
            first_pt = scaled_pts[0]
            last_pt = scaled_pts[-1]
            if math.hypot(last_pt['x'] - first_pt['x'], last_pt['y'] - first_pt['y']) < 1e-4:
                scaled_pts = scaled_pts[:-1]

        min_req = 1 if p_geom_type == 'puntos' else (2 if p_geom_type == 'abierta' else 3)
        if len(scaled_pts) >= min_req:
            if p_geom_type == 'cerrada' and len(scaled_pts) >= 3:
                geo = calculate_geometry(scaled_pts)
            elif p_geom_type == 'abierta' and len(scaled_pts) >= 2:
                open_perim = sum(
                    math.hypot(scaled_pts[i + 1]['x'] - scaled_pts[i]['x'], scaled_pts[i + 1]['y'] - scaled_pts[i]['y'])
                    for i in range(len(scaled_pts) - 1)
                )
                geo = {'area': 0.0, 'perim': open_perim, 'signedArea': 0.0}
            else:
                geo = {'area': 0.0, 'perim': 0.0, 'signedArea': 0.0}
            area_m = abs(geo['area'])
            perim_m = geo['perim']
            is_ccw = geo['signedArea'] > 0
            
            p_xs = [pt['x'] for pt in scaled_pts]
            p_ys = [pt['y'] for pt in scaled_pts]
            
            raw_area_doc = _to_finite_float(p_data.get('area'))
            area_doc_val = raw_area_doc if (raw_area_doc is not None and raw_area_doc > 0) else area_m

            processed_parcels.append({
                'nombre': p_name,
                'geometryType': p_geom_type,
                'pts': scaled_pts,
                'area_mensura': area_m,
                'area_doc': area_doc_val,
                'perim': perim_m,
                'is_ccw': is_ccw,
                'min_x': min(p_xs), 'max_x': max(p_xs),
                'min_y': min(p_ys), 'max_y': max(p_ys),
                'cx': (min(p_xs) + max(p_xs)) / 2.0,
                'cy': (min(p_ys) + max(p_ys)) / 2.0,
                'data_w': max(p_xs) - min(p_xs),
                'data_h': max(p_ys) - min(p_ys),
            })

    if not processed_parcels:
        raise ValueError("No se encontraron parcelas o vértices válidos para exportar.")

    should_unify = bool(
        payload.get('unifyParcels')
        or (isinstance(metadata, dict) and metadata.get('unifyParcels'))
    )
    if should_unify and len(processed_parcels) > 1:
        unify_name = clean_text(metadata.get('projectName') or 'PARCELA_UNIFICADA', 'PARCELA_UNIFICADA')
        processed_parcels = unify_parcels_exterior(processed_parcels, project_name=unify_name)

    if render_mode == 'pure':
        pure_resp = render_pure_dxf(
            doc=doc,
            msp=msp,
            processed_parcels=processed_parcels,
            payload=payload,
            metadata=metadata,
            output_path=output_path,
            text_style=text_style,
        )
        print(json.dumps(pure_resp))
        return

    if all_raw_xs and all_raw_ys:
        cx_raw = (min(all_raw_xs) + max(all_raw_xs)) / 2.0
        cy_raw = (min(all_raw_ys) + max(all_raw_ys)) / 2.0
    else:
        cx_raw, cy_raw = 0.0, 0.0

    # Global Bounding Box & Centroid across all parcels
    min_x = min(p['min_x'] for p in processed_parcels)
    max_x = max(p['max_x'] for p in processed_parcels)
    min_y = min(p['min_y'] for p in processed_parcels)
    max_y = max(p['max_y'] for p in processed_parcels)
    data_w = max_x - min_x
    data_h = max_y - min_y
    cx = (min_x + max_x) / 2.0
    cy = (min_y + max_y) / 2.0
    
    parsed_pts = processed_parcels[0]['pts']
    geometry_type = processed_parcels[0]['geometryType']

    raw_project_name = metadata.get('projectName', processed_parcels[0]['nombre'])
    decoded_name = urllib.parse.unquote(raw_project_name) if isinstance(raw_project_name, str) else raw_project_name
    project_name = clean_text(decoded_name, 'PARCELA') or decoded_name
    
    estado = clean_text(metadata.get('estado') or '').upper()
    municipio = clean_text(metadata.get('municipio') or '').upper()
    parroquia = clean_text(metadata.get('parroquia') or '').upper()
    propietario = clean_text(metadata.get('propietario') or '').upper()
    rif = clean_text(metadata.get('rif') or '').upper()
    domicilio = clean_text(metadata.get('domicilio') or '').upper()
    profesional = clean_text(metadata.get('profesional') or '').upper()
    civ = clean_text(metadata.get('civ') or '').upper()
    zona = clean_text(metadata.get('zona') or '').upper()
    seccion = clean_text(metadata.get('seccion') or '').upper()
    cedula_cat = clean_text(metadata.get('cedulaCat') or '').upper()
    observaciones = clean_text(metadata.get('observaciones') or '').upper()
    
    # 1. Scaling Snap logic matching exportDxf.ts exactly
    padding = 1.35
    scale_w = (data_w * padding) / (0.420 * 0.51)
    scale_h = (data_h * padding) / (0.297 * 0.90)
    raw_scale = max(scale_w, scale_h, 250.0)
    
    power = 10.0 ** math.floor(math.log10(raw_scale))
    norm = raw_scale / power
    if norm <= 1.0:
        snap = 1.0
    elif norm <= 2.0:
        snap = 2.0
    elif norm <= 2.5:
        snap = 2.5
    elif norm <= 5.0:
        snap = 5.0
    else:
        snap = 10.0
    print_scale = snap * power
    
    sheet_w = 0.420 * print_scale
    sheet_h = 0.297 * print_scale
    margin = sheet_h * 0.02
    
    outer = {'x': 0.0, 'y': 0.0, 'w': sheet_w, 'h': sheet_h}
    inner = {'x': margin, 'y': margin, 'w': sheet_w - 2.0 * margin, 'h': sheet_h - 2.0 * margin}
    
    map_box = {'x': inner['x'], 'y': inner['y'], 'w': inner['w'] * 0.49, 'h': inner['h']}
    middle_box = {'x': map_box['x'] + map_box['w'], 'y': inner['y'], 'w': inner['w'] * 0.31, 'h': inner['h']}
    side_box = {'x': middle_box['x'] + middle_box['w'], 'y': inner['y'], 'w': inner['w'] * 0.20, 'h': inner['h']}
    
    plot_box = {
        'x': cx - (map_box['w'] / 2.0),
        'y': cy - (map_box['h'] / 2.0),
        'w': map_box['w'],
        'h': map_box['h']
    }
    
    sheet_offset = {
        'x': plot_box['x'] - map_box['x'],
        'y': plot_box['y'] - map_box['y']
    }
    
    outer['x'] += sheet_offset['x']; outer['y'] += sheet_offset['y']
    inner['x'] += sheet_offset['x']; inner['y'] += sheet_offset['y']
    map_box['x'] += sheet_offset['x']; map_box['y'] += sheet_offset['y']
    middle_box['x'] += sheet_offset['x']; middle_box['y'] += sheet_offset['y']
    side_box['x'] += sheet_offset['x']; side_box['y'] += sheet_offset['y']
    
    # Escalar y reposicionar dinámicamente las entidades de la capa NOTAS (logotipo y marca de agua)
    notas_matrix = (
        Matrix44.translate(sheet_offset['x'], sheet_offset['y'], 0.0)
        @ Matrix44.scale(print_scale, print_scale, 1.0)
    )
    for entity in list(msp):
        if entity.dxf.layer == 'NOTAS':
            try:
                entity.transform(notas_matrix)
            except Exception as e:
                print(f"Error transforming NOTAS entity {entity.dxftype()}: {e}", file=sys.stderr)
    
    frame_thickness = print_scale * 0.0004
    poly_thickness = print_scale * 0.0006
    # Alturas de texto basadas en print_scale (norma catastral SUNAC/IGVSB)
    # text_h ~3.0mm en papel, cota_base_h ~2.2mm en papel — Garantiza legibilidad total
    text_h = print_scale * 0.0030        # 3.0 mm papel — texto base
    cota_base_h = print_scale * 0.0022   # 2.2 mm papel — cotas y distancias
    
    # ================= 2. BORDERS (MARCO layer) ================= //
    draw_rect(msp, outer['x'], outer['y'], outer['w'], outer['h'], thickness=0.0, layer='MARCO')
    draw_rect(msp, inner['x'], inner['y'], inner['w'], inner['h'], thickness=frame_thickness, layer='MARCO')
    
    # Vertical dividers for tables
    draw_line(msp, middle_box['x'], inner['y'], middle_box['x'], inner['y'] + inner['h'], layer='MARCO')
    draw_line(msp, side_box['x'], inner['y'], side_box['x'], inner['y'] + inner['h'], layer='MARCO')
    
    # ================= 3. GRID (GRILLA layer) ================= //
    grid_step = nice_step(max(data_w, data_h))
    grid_start_x = math.ceil(plot_box['x'] / grid_step) * grid_step
    grid_start_y = math.ceil(plot_box['y'] / grid_step) * grid_step
    
    grid_dash_len = max(1.0, grid_step * 0.02)
    grid_gap_len = max(1.0, grid_step * 0.02)
    
    if 'GRILLA_PUNTEADA' not in doc.linetypes:
        doc.linetypes.add(
            name='GRILLA_PUNTEADA',
            pattern=[grid_dash_len + grid_gap_len, grid_dash_len, -grid_gap_len],
            description='Grilla Punteada Fina _ _ _ _'
        )
    
    if 'GRILLA' in doc.layers:
        try:
            doc.layers.get('GRILLA').dxf.linetype = 'GRILLA_PUNTEADA'
        except Exception as e:
            print(f"Error setting layer linetype: {e}", file=sys.stderr)
    
    # Grid Labels (Coordenadas UTM únicamente en el lado SUPERIOR e IZQUIERDO)
    draw_utm_grid_left_top(
        msp, plot_box, grid_step, text_h, text_style=text_style,
        min_left_y=plot_box['y'] + margin + text_h * (12.2 if has_contours else 9.2),
        max_left_y=plot_box['y'] + plot_box['h'] - text_h * 1.6
    )

    if has_contours:
        render_contours_in_map_box(
            msp, doc, contours_data, plot_box, print_scale, text_h,
            text_style=text_style,
            dxf_scale_factor=dxf_scale_factor,
            dxf_offset_x=dxf_offset_x,
            dxf_offset_y=dxf_offset_y,
        )

    # ================= 4. POLYGONS & ANNOTATIONS FOR ALL PARCELS ================= //
    placed_boxes = []
    for p_item in processed_parcels:
        annotate_parcel_cad(
            msp,
            p_item['pts'],
            p_item['geometryType'],
            p_item['nombre'],
            p_item['cx'],
            p_item['cy'],
            p_item['perim'],
            p_item['is_ccw'],
            p_item['data_w'],
            p_item['data_h'],
            print_scale,
            poly_thickness,
            text_style,
            placed_boxes=placed_boxes,
            draw_ticks_fn=draw_segment_ticks,
        )
    
    # ================= 5. MIDDLE COLUMN (ADAPTIVE 3-LEVEL CATASTRAL TABLES + ANNEX) ================= //
    table_unit = inner['h'] / 100.0
    pa_override = payload.get('puntoApoyo') or metadata.get('puntoApoyo')
    table_meta = dict(metadata)
    if pa_override is not None:
        table_meta['puntoApoyo'] = pa_override

    extra_right_extent = render_adaptive_construction_tables(
        msp=msp,
        processed_parcels=processed_parcels,
        middle_box=middle_box,
        inner=inner,
        outer=outer,
        margin=margin,
        print_scale=print_scale,
        text_h=text_h,
        frame_thickness=frame_thickness,
        text_style=text_style,
        get_bearing_fn=get_bearing,
        format_number_fn=format_number,
        clean_text_fn=clean_text,
        extract_coords_fn=_extract_coords,
        metadata=table_meta,
        project_name=project_name,
        contours_data=contours_data if has_contours else None,
    )

    # ================= 6. TITLE BLOCK COLUMN (SIDE) ================= //
    s_unit = inner['h'] / 75.0
    s_y = inner['y'] + inner['h']

    # 6.1 Mensura / Planialtimetric Header (6 units)
    s_y -= s_unit * 6.0
    draw_line(msp, side_box['x'], s_y, side_box['x'] + side_box['w'], s_y, layer='MARCO')
    header_title = 'PLANO TOPOGRAFICO Y DE MENSURA' if has_contours else 'MENSURA DE TERRENO'
    draw_centered_text(
        msp, side_box['x'] + side_box['w'] / 2.0, s_y + s_unit * 4.5,
        text_h * (0.78 if has_contours else 1.0), header_title, layer='TEXTOS', style=text_style
    )
    draw_left_text(msp, side_box['x'] + side_box['w'] * 0.1, s_y + s_unit * 3.0, text_h * 0.8, f"ESTADO: {estado}", layer='TEXTOS', style=text_style)
    draw_left_text(msp, side_box['x'] + side_box['w'] * 0.1, s_y + s_unit * 1.8, text_h * 0.8, f"MUNICIPIO: {municipio}", layer='TEXTOS', style=text_style)
    draw_left_text(msp, side_box['x'] + side_box['w'] * 0.1, s_y + s_unit * 0.6, text_h * 0.8, f"PARROQUIA: {parroquia}", layer='TEXTOS', style=text_style)
    
    # 6.2 Amparada (8 units)
    s_y -= s_unit * 8.0
    draw_line(msp, side_box['x'], s_y, side_box['x'] + side_box['w'], s_y, layer='MARCO')
    draw_centered_text(msp, side_box['x'] + side_box['w'] / 2.0, s_y + s_unit * 6.5, text_h * 0.8, 'AMPARADA POR EL DOCUMENTO', layer='TEXTOS', style=text_style)
    if estado and municipio:
        reg_text = f"OFICINA SUBALTERNA DE REGISTRO DEL MUNICIPIO {municipio.upper()} DEL ESTADO {estado.upper()},"
    elif estado:
        reg_text = f"OFICINA SUBALTERNA DE REGISTRO DEL ESTADO {estado.upper()},"
    elif municipio:
        reg_text = f"OFICINA SUBALTERNA DE REGISTRO DEL MUNICIPIO {municipio.upper()},"
    else:
        reg_text = "OFICINA SUBALTERNA DE REGISTRO DEL MUNICIPIO ________ DEL ESTADO ________,"
    reg_text += " BAJO EL NRO. ____, FOLIOS ____ AL ___, PROTOCOLO: ________ TRIMESTRE ______, Ano: ________"
    
    reg_words = reg_text.split()
    reg_lines = []
    curr_line = ""
    for w in reg_words:
        if len(curr_line) + len(w) + 1 < 30:
            curr_line += (" " if curr_line else "") + w
        else:
            reg_lines.append(curr_line)
            curr_line = w
    if curr_line:
        reg_lines.append(curr_line)
        
    for r_idx, r_line in enumerate(reg_lines[:4]):
        draw_left_text(msp, side_box['x'] + margin * 0.5, s_y + s_unit * 5.0 - r_idx * text_h * 1.25, text_h * 0.55, r_line, layer='TEXTOS', style=text_style)
    
    # 6.3 Antecedentes (12 units)
    s_y -= s_unit * 12.0
    draw_line(msp, side_box['x'], s_y, side_box['x'] + side_box['w'], s_y, layer='MARCO')
    draw_left_text(msp, side_box['x'] + margin * 0.5, s_y + s_unit * 10.5, text_h * 0.8, 'ANTECEDENTES Y OBSERVACIONES', layer='TEXTOS', style=text_style)
    
    obs_text_src = observaciones
    if not obs_text_src and has_contours:
        obs_text_src = 'LEVANTAMIENTO PLANIALTIMETRICO REGVEN-SIRGAS UTM. DATUM VERTICAL: MAREOGRAFO DE LA GUAIRA. LEY DE GEOGRAFIA, CARTOGRAFIA Y CATASTRO NACIONAL (G.O. 37.002).'
    obs_words = obs_text_src.split()
    obs_lines = []
    curr_line = ""
    for w in obs_words:
        if len(curr_line) + len(w) + 1 < 27:
            curr_line += (" " if curr_line else "") + w
        else:
            obs_lines.append(curr_line)
            curr_line = w
    if curr_line:
        obs_lines.append(curr_line)
        
    for o_idx, o_line in enumerate(obs_lines[:6]):
        draw_left_text(msp, side_box['x'] + margin * 0.5, s_y + s_unit * 8.5 - o_idx * text_h * 1.3, text_h * 0.6, o_line, layer='TEXTOS', style=text_style)
        
    # 6.4 Plano de Ubicación Local (20 units) — Croquis Vectorial Oficial
    s_y -= s_unit * 20.0
    draw_line(msp, side_box['x'], s_y, side_box['x'] + side_box['w'], s_y, layer='MARCO')
    draw_line(msp, side_box['x'] + side_box['w'] * 0.6, s_y + s_unit * 20.0, side_box['x'] + side_box['w'] * 0.6, s_y, layer='MARCO')
    draw_left_text(msp, side_box['x'] + margin * 0.5, s_y + s_unit * 18.5, text_h * 0.8, 'PLANO DE UBICACIÓN LOCAL:', layer='TEXTOS', style=text_style)

    croq_box = {
        'x': side_box['x'] + margin,
        'y': s_y + margin,
        'w': side_box['w'] * 0.6 - margin * 2.0,
        'h': s_unit * 17.0
    }

    pad_x = croq_box['w'] * 0.02
    pad_y = croq_box['h'] * 0.02
    disp_w = croq_box['w'] - 2.0 * pad_x
    disp_h = croq_box['h'] - 2.0 * pad_y
    ins_x  = croq_box['x'] + pad_x
    ins_y  = croq_box['y'] + pad_y

    croq_scale_val = 5000.0
    mini_scale = print_scale / croq_scale_val
    max_croq_w = croq_box['w'] * 0.8; max_croq_h = croq_box['h'] * 0.7
    if data_w * mini_scale > max_croq_w or data_h * mini_scale > max_croq_h:
        req_s = max((data_w*print_scale)/max_croq_w, (data_h*print_scale)/max_croq_h)
        pwr = 10.0 ** math.floor(math.log10(req_s))
        nrm = req_s / pwr
        cs = 1.0 if nrm<=1 else 2.0 if nrm<=2 else 2.5 if nrm<=2.5 else 5.0 if nrm<=5 else 10.0
        croq_scale_val = max(5000.0, cs * pwr)
        mini_scale = print_scale / croq_scale_val

    croq_cx = ins_x + disp_w / 2.0
    croq_cy = ins_y + disp_h / 2.0

    for croq_item in processed_parcels:
        croq_pts = croq_item['pts']
        croq_verts = [
            (croq_cx + (p['x'] - cx) * mini_scale, croq_cy + (p['y'] - cy) * mini_scale)
            for p in croq_pts
        ]
        msp.add_lwpolyline(
            croq_verts, close=(croq_item['geometryType'] == 'cerrada'),
            dxfattribs={'layer': 'UBICACION', 'const_width': poly_thickness * 0.8}
        )
        for vp in croq_verts:
            draw_circle(msp, vp[0], vp[1], text_h * 0.4, layer='UBICACION')

    draw_line(msp, croq_cx - text_h * 2.5, croq_cy, croq_cx + text_h * 2.5, croq_cy, layer='GRILLA')
    draw_line(msp, croq_cx, croq_cy - text_h * 2.5, croq_cx, croq_cy + text_h * 2.5, layer='GRILLA')

    draw_centered_text(msp, croq_cx, s_y + s_unit * 17.0, text_h * 0.85, 'CROQUIS DE UBICACION', layer='TEXTOS', style=text_style)
    draw_centered_text(msp, croq_cx, s_y + s_unit * 15.5, text_h * 0.70, f"ESC. 1:{int(croq_scale_val)}", layer='TEXTOS', style=text_style)
    
    draw_line(msp, side_box['x'] + side_box['w'] * 0.6, s_y + s_unit * 17.0, side_box['x'] + side_box['w'], s_y + s_unit * 17.0, layer='MARCO')
    draw_left_text(msp, side_box['x'] + side_box['w'] * 0.62, s_y + s_unit * 18.0 - text_h * 0.35, text_h * 0.75, 'ZONIFICACIÓN', layer='TEXTOS', style=text_style)
    draw_left_text(msp, side_box['x'] + side_box['w'] * 0.62, s_y + s_unit * 15.0 - text_h * 0.35, text_h * 0.65, f"ZONA: {zona}", layer='TEXTOS', style=text_style)
    draw_left_text(msp, side_box['x'] + side_box['w'] * 0.62, s_y + s_unit * 13.5 - text_h * 0.35, text_h * 0.65, f"SECCIÓN: {seccion}", layer='TEXTOS', style=text_style)
    draw_left_text(msp, side_box['x'] + side_box['w'] * 0.62, s_y + s_unit * 12.0 - text_h * 0.35, text_h * 0.65, f"CATASTRAL: {cedula_cat}", layer='TEXTOS', style=text_style)
    
    draw_compass_rose(msp, side_box['x'] + side_box['w'] * 0.8, s_y + s_unit * 6.0, text_h * 2.5, doc=doc, has_template_blocks=has_template_blocks, style=text_style)
    
    # 6.5 Propietario / Dirección (9 units)
    s_y -= s_unit * 9.0
    draw_line(msp, side_box['x'], s_y, side_box['x'] + side_box['w'], s_y, layer='MARCO')
    draw_line(msp, side_box['x'] + side_box['w'] * 0.6, s_y + s_unit * 9.0, side_box['x'] + side_box['w'] * 0.6, s_y, layer='MARCO')
    
    draw_left_text(msp, side_box['x'] + margin * 0.5, s_y + s_unit * 7.5, text_h * 0.8, 'PROPIETARIO:', layer='TEXTOS', style=text_style)
    draw_left_text(msp, side_box['x'] + margin * 0.5, s_y + s_unit * 5.0, text_h * 0.75, propietario[:24], layer='TEXTOS', style=text_style)
    draw_left_text(msp, side_box['x'] + margin * 0.5, s_y + s_unit * 1.5, text_h * 0.7, f"C.I / RIF: {rif}", layer='TEXTOS', style=text_style)
    
    draw_left_text(msp, side_box['x'] + side_box['w'] * 0.62, s_y + s_unit * 7.5, text_h * 0.8, 'DOMICILIO:', layer='TEXTOS', style=text_style)
    dom_lines = []
    curr_dom = ""
    for w in domicilio.split():
        if len(curr_dom) + len(w) + 1 < 13:
            curr_dom += (" " if curr_dom else "") + w
        else:
            dom_lines.append(curr_dom)
            curr_dom = w
    if curr_dom:
        dom_lines.append(curr_dom)
    for d_idx, d_line in enumerate(dom_lines[:3]):
        draw_left_text(msp, side_box['x'] + side_box['w'] * 0.62, s_y + s_unit * 5.5 - d_idx * text_h * 1.2, text_h * 0.6, d_line, layer='TEXTOS', style=text_style)
        
    # 6.6 Profesional (8 units)
    s_y -= s_unit * 8.0
    draw_line(msp, side_box['x'], s_y, side_box['x'] + side_box['w'], s_y, layer='MARCO')
    draw_line(msp, side_box['x'] + side_box['w'] * 0.6, s_y + s_unit * 8.0, side_box['x'] + side_box['w'] * 0.6, s_y, layer='MARCO')
    
    draw_left_text(msp, side_box['x'] + margin * 0.5, s_y + s_unit * 6.5, text_h * 0.8, 'FECHA DE MENSURA', layer='TEXTOS', style=text_style)
    date_str = metadata.get('fecha', datetime.date.today().strftime('%d/%m/%Y'))
    draw_left_text(msp, side_box['x'] + margin * 0.5, s_y + s_unit * 4.5, text_h * 0.8, date_str, layer='TEXTOS', style=text_style)
    
    draw_left_text(msp, side_box['x'] + margin * 0.5, s_y + s_unit * 2.5, text_h * 0.8, 'ESCALA', layer='TEXTOS', style=text_style)
    draw_left_text(msp, side_box['x'] + margin * 0.5, s_y + s_unit * 1.0, text_h * 0.8, f"1:{int(print_scale)}", layer='TEXTOS', style=text_style)
    
    draw_left_text(msp, side_box['x'] + side_box['w'] * 0.62, s_y + s_unit * 6.5, text_h * 0.8, 'PROFESIONAL', layer='TEXTOS', style=text_style)
    prof_lines = []
    curr_prof = ""
    for w in profesional.split():
        if len(curr_prof) + len(w) + 1 < 13:
            curr_prof += (" " if curr_prof else "") + w
        else:
            prof_lines.append(curr_prof)
            curr_prof = w
    if curr_prof:
        prof_lines.append(curr_prof)
    for p_idx, p_line in enumerate(prof_lines[:2]):
        draw_left_text(msp, side_box['x'] + side_box['w'] * 0.62, s_y + s_unit * 4.8 - p_idx * text_h * 1.2, text_h * 0.7, p_line, layer='TEXTOS', style=text_style)
    draw_left_text(msp, side_box['x'] + side_box['w'] * 0.62, s_y + s_unit * 1.5, text_h * 0.7, f"REG: {civ}", layer='TEXTOS', style=text_style)
    
    # 6.7 Firmas (6 units)
    s_y -= s_unit * 6.0
    draw_line(msp, side_box['x'], s_y, side_box['x'] + side_box['w'], s_y, layer='MARCO')
    draw_line(msp, side_box['x'] + side_box['w'] * 0.6, s_y + s_unit * 6.0, side_box['x'] + side_box['w'] * 0.6, s_y, layer='MARCO')
    
    draw_left_text(msp, side_box['x'] + margin * 0.5, s_y + s_unit * 4.5, text_h * 0.8, 'REVISADO', layer='TEXTOS', style=text_style)
    draw_left_text(msp, side_box['x'] + side_box['w'] * 0.62, s_y + s_unit * 4.5, text_h * 0.8, 'LEVANTAMIENTO', layer='TEXTOS', style=text_style)
    draw_left_text(msp, side_box['x'] + side_box['w'] * 0.62, s_y + s_unit * 1.0, text_h * 0.7, 'FIRMA:', layer='TEXTOS', style=text_style)
    
    # 6.8 Registrado (6 units)
    s_y -= s_unit * 6.0
    draw_line(msp, side_box['x'], s_y, side_box['x'] + side_box['w'], s_y, layer='MARCO')
    draw_line(msp, side_box['x'] + side_box['w'] * 0.6, s_y + s_unit * 6.0, side_box['x'] + side_box['w'] * 0.6, s_y, layer='MARCO')
    
    draw_left_text(msp, side_box['x'] + margin * 0.5, s_y + s_unit * 4.5, text_h * 0.8, 'REGISTRADO', layer='TEXTOS', style=text_style)
    draw_centered_text(msp, side_box['x'] + side_box['w'] * 0.3, s_y + s_unit * 1.5, text_h * 0.8, 'JEFE DE CATASTRO', layer='TEXTOS', style=text_style)
    draw_left_text(msp, side_box['x'] + side_box['w'] * 0.62, s_y + s_unit * 4.5, text_h * 0.8, 'DIGITALIZACION', layer='TEXTOS', style=text_style)
    draw_left_text(msp, side_box['x'] + side_box['w'] * 0.62, s_y + s_unit * 1.0, text_h * 0.7, 'FIRMA:', layer='TEXTOS', style=text_style)

    # ── Membrete Oficial en Espacio Restante ───────────────────────────────
    membrete_h = s_y - inner['y'] - margin
    if membrete_h > text_h * 4.0:
        fecha_str = metadata.get('fecha', datetime.date.today().strftime('%d/%m/%Y'))
        draw_membrete(
            msp,
            box_x=side_box['x'],
            box_y=inner['y'] + margin,
            box_w=side_box['w'],
            box_h=membrete_h,
            metadata=metadata,
            print_scale=print_scale,
            fecha=fecha_str,
            layer='MARCO',
            text_layer='TEXTOS',
            style=text_style
        )

    # ================= 7. PROJECT INFO BOX (CUADRO DE DATOS Y ESCALA) ================= //
    # Ubicado estrictamente en la esquina inferior izquierda del viewport del mapa (map_box)
    box_w = min(map_box['w'] * 0.56, text_h * 27.0)
    box_h = text_h * (11.2 if has_contours else 8.5)
    
    box_x = map_box['x'] + margin
    box_y = map_box['y'] + margin
    
    draw_rect(msp, box_x, box_y, box_w, box_h, thickness=poly_thickness * 0.6, layer='MARCO')
    
    total_area_mensura = sum(p['area_mensura'] for p in processed_parcels)
    total_area_ha = total_area_mensura / 10000.0
    total_perim = sum(p['perim'] for p in processed_parcels)
    
    epsg_code = payload.get('epsg') or metadata.get('epsg') or detect_epsg_regven(cx_raw)
    zona_utm = "19N" if epsg_code == 2201 else "20N" if epsg_code == 2202 else "21N"
    datum_str = f"REGVEN (SIRGAS) / UTM ZONA {zona_utm}"

    if total_area_mensura >= 10000.0:
        area_total_str = f"AREA TOTAL: {format_number(total_area_mensura, 2)} m2 ({format_number(total_area_ha, 4)} ha)"
    else:
        area_total_str = f"AREA TOTAL: {format_number(total_area_mensura, 2)} m2"

    line_h = text_h * 1.45
    start_y = box_y + box_h - line_h
    
    draw_left_text(msp, box_x + text_h * 0.6, start_y, text_h * 0.85, f"PROYECTO: {project_name[:28]}", layer='TEXTOS', style=text_style)
    draw_left_text(msp, box_x + text_h * 0.6, start_y - line_h, text_h * 0.80, area_total_str, layer='TEXTOS', style=text_style)
    draw_left_text(msp, box_x + text_h * 0.6, start_y - line_h * 2, text_h * 0.80, f"PERIMETRO TOTAL: {format_number(total_perim, 2)} m", layer='TEXTOS', style=text_style)
    draw_left_text(msp, box_x + text_h * 0.6, start_y - line_h * 3, text_h * 0.85, f"ESCALA DE DIBUJO: 1:{int(print_scale)}", layer='TEXTOS', style=text_style)
    draw_left_text(msp, box_x + text_h * 0.6, start_y - line_h * 4, text_h * 0.70, f"DATUM: {datum_str}", layer='TEXTOS', style=text_style)
    if has_contours:
        c_iv = contours_data.get('interval', 1)
        c_miv = contours_data.get('masterInterval', 5)
        c_gm = contours_data.get('gridSpacingMeters', 10)
        draw_left_text(msp, box_x + text_h * 0.6, start_y - line_h * 5, text_h * 0.68, f"CURVAS: dZ={c_iv}m (MAEST {c_miv}m) | MALLA {c_gm}x{c_gm}m", layer='TEXTOS', style=text_style)
        draw_left_text(msp, box_x + text_h * 0.6, start_y - line_h * 6, text_h * 0.66, "DATUM VERT.: MAREOGRAFO LA GUAIRA (m.s.n.m.)", layer='TEXTOS', style=text_style)

    # Barra de Escala Gráfica a la derecha del cuadro de datos en la esquina inferior de map_box
    bar_x = box_x + box_w + text_h * 1.6
    bar_avail_w = (map_box['x'] + map_box['w'] - margin) - bar_x
    has_scale_bar = bar_avail_w > text_h * 12.0
    if has_scale_bar:
        draw_scale_bar(
            msp, bar_x, box_y + text_h * 2.1, print_scale, bar_avail_w, text_h,
            layer='COTAS', style=text_style
        )

    def _rect_frac(rx, ry, rw, rh):
        return {
            'x': float(rx),
            'y': float(ry),
            'w': float(rw),
            'h': float(rh),
            'fracX': float((rx - outer['x']) / outer['w']),
            'fracY': float((outer['y'] + outer['h'] - (ry + rh)) / outer['h']),
            'fracW': float(rw / outer['w']),
            'fracH': float(rh / outer['h']),
        }

    sb_x = bar_x - text_h * 0.6
    sb_y = box_y + text_h * 0.35
    sb_w = min(bar_avail_w + text_h * 1.2, (map_box['x'] + map_box['w'] - margin * 0.4) - sb_x)
    sb_h = text_h * 4.5
    map_viewport = {
        'minE': float(plot_box['x']),
        'maxE': float(plot_box['x'] + plot_box['w']),
        'minN': float(plot_box['y']),
        'maxN': float(plot_box['y'] + plot_box['h']),
        'fracX': float((plot_box['x'] - outer['x']) / outer['w']),
        'fracY': float((outer['y'] + outer['h'] - (plot_box['y'] + plot_box['h'])) / outer['h']),
        'fracW': float(plot_box['w'] / outer['w']),
        'fracH': float(plot_box['h'] / outer['h']),
        'infoBox': _rect_frac(box_x, box_y, box_w, box_h),
        'scaleBarBox': _rect_frac(sb_x, sb_y, sb_w, sb_h) if has_scale_bar and sb_w > 0 else None,
    }


    
    # ================= 8. MARCA DE AGUA OPCIONAL (CAPA DEMO_WATERMARK_GEOTRANSFORMER) ================= //
    should_watermark = bool(
        payload.get('watermark')
        or (isinstance(metadata, dict) and metadata.get('demoWatermark'))
    )
    if should_watermark:
        wm_layer = 'DEMO_WATERMARK_GEOTRANSFORMER'
        if wm_layer not in doc.layers:
            doc.layers.new(wm_layer, dxfattribs={'color': 1})
        else:
            doc.layers.get(wm_layer).dxf.color = 1

        wm_h_main = max(text_h * 2.2, min(plot_box['w'], plot_box['h']) * 0.032)
        wm_h_sub = wm_h_main * 0.65

        # Marca de agua diagonal sobre el polígono / área de dibujo
        draw_centered_text(
            msp, cx, cy + wm_h_main * 0.8, wm_h_main,
            'VERSION DEMO - AKEYGIS6 - SIN VALIDEZ CATASTRAL OFICIAL',
            rotation=30, layer=wm_layer, style=text_style
        )
        draw_centered_text(
            msp, cx, cy - wm_h_main * 0.8, wm_h_sub,
            'DOCUMENTO DE EVALUACION TECNICA - PROHIBIDA SU REPRODUCCION COMERCIAL',
            rotation=30, layer=wm_layer, style=text_style
        )

        # Marca de agua diagonal sobre el área de tablas/membrete
        sheet_wm_x = middle_box['x'] + (middle_box['w'] + side_box['w']) * 0.5
        sheet_wm_y = inner['y'] + inner['h'] * 0.5
        draw_centered_text(
            msp, sheet_wm_x, sheet_wm_y, wm_h_main * 0.85,
            'VERSION DEMO - SIN VALIDEZ OFICIAL',
            rotation=30, layer=wm_layer, style=text_style
        )

    # ================= 9. MARCA DE DERECHOS DE AUTOR (CAPA COPYRIGHT) ================= //
    if 'COPYRIGHT' not in doc.layers:
        doc.layers.new('COPYRIGHT', dxfattribs={'color': 8})
    copy_h = min(text_h * 0.55, margin * 0.42)
    msp.add_text(
        '© 2026 AkeyGIS6',
        dxfattribs={'height': copy_h, 'layer': 'COPYRIGHT', 'style': text_style},
    ).set_placement(
        (inner['x'] + inner['w'], outer['y'] + margin * 0.5),
        align=TextEntityAlignment.MIDDLE_RIGHT,
    )

    ext_min = (outer['x'] - margin, outer['y'] - margin, 0.0)
    ext_max = (outer['x'] + outer['w'] + extra_right_extent + margin, outer['y'] + outer['h'] + margin, 0.0)
    doc.header['$EXTMIN'] = ext_min
    doc.header['$EXTMAX'] = ext_max
    doc.header['$LIMMIN'] = (ext_min[0], ext_min[1])
    doc.header['$LIMMAX'] = (ext_max[0], ext_max[1])
    doc.header['$DIMSCALE'] = print_scale

    # Encuadrar automáticamente la cámara inicial (*Active VPORT)
    # para que al abrir el DXF en AutoCAD/Civil3D/BricsCAD aparezca el plano completo
    # en pantalla sin necesidad de ejecutar ZOOM -> EXTENTS (Z E).
    view_cx = outer['x'] + (outer['w'] + extra_right_extent) * 0.5
    view_cy = outer['y'] + outer['h'] * 0.5
    view_w = (outer['w'] + extra_right_extent + margin * 2.0) * 1.06
    view_h = max((outer['h'] + margin * 2.0) * 1.06, view_w / 1.34)
    view_aspect = max(1.34, view_w / max(1e-6, view_h))

    try:
        from ezdxf import zoom
        zoom.extents(msp, factor=1.08)
    except Exception:
        pass

    try:
        active_vports = [vp for vp in doc.viewports if str(vp.dxf.name).upper() == '*ACTIVE']
        if not active_vports:
            vp = doc.viewports.new('*Active')
            active_vports = [vp]
        for vp in active_vports:
            vp.dxf.center = (view_cx, view_cy)
            vp.dxf.height = view_h
            vp.dxf.aspect_ratio = view_aspect
            vp.dxf.target = (0.0, 0.0, 0.0)
            vp.dxf.direction = (0.0, 0.0, 1.0)
    except Exception as e:
        print(f"Warning setting active viewport zoom: {e}", file=sys.stderr)

    try:
        auditor = doc.audit()
        if auditor.has_errors:
            auditor.fixes
    except Exception:
        pass

    base_no_ext = os.path.splitext(output_path)[0]
    dxf_path = output_path if output_path.lower().endswith('.dxf') else f"{base_no_ext}.dxf"
    pdf_path = output_path if output_path.lower().endswith('.pdf') else f"{base_no_ext}.pdf"
    svg_path = f"{base_no_ext}.svg"

    if output_format in ('dxf', 'both') or (output_format != 'pdf' and output_path.lower().endswith('.dxf')):
        doc.saveas(dxf_path)

    pdf_meta = None
    svg_files = []

    if output_format in ('pdf', 'both'):
        from dxf_to_pdf import render_doc_to_pdf
        pdf_meta = render_doc_to_pdf(
            doc,
            msp,
            outer=outer,
            margin=margin,
            extra_right_extent=extra_right_extent,
            pdf_output_path=pdf_path,
            svg_output_path=svg_path if include_svg else None,
            satellite_overlay=satellite_overlay,
            map_viewport=map_viewport,
            satellite_image_data_url=satellite_image_data_url,
        )
        svg_files = pdf_meta.get('svg_files') or ([pdf_meta['svg_file']] if pdf_meta.get('svg_file') else [])
    elif include_svg:
        from dxf_to_pdf import render_pages_to_svg
        svg_files = render_pages_to_svg(
            doc,
            msp,
            outer=outer,
            margin=margin,
            extra_right_extent=extra_right_extent,
            svg_output_path=svg_path,
            satellite_overlay=satellite_overlay,
            map_viewport=map_viewport,
        )

    import gc
    gc.collect()

    resp = {'status': 'success', 'map_viewport': map_viewport}
    if output_format == 'pdf':
        resp['file'] = pdf_path
        resp['pdf_file'] = pdf_path
    elif output_format == 'both':
        resp['file'] = dxf_path
        resp['dxf_file'] = dxf_path
        resp['pdf_file'] = pdf_path
    else:
        resp['file'] = dxf_path
        resp['dxf_file'] = dxf_path

    if pdf_meta and pdf_meta.get('pages') is not None:
        resp['pages'] = pdf_meta['pages']
    existing_svg_files = [p for p in svg_files if p and os.path.exists(p)]
    if existing_svg_files:
        resp['svg_file'] = existing_svg_files[0]
        resp['svg_files'] = existing_svg_files

    print(json.dumps(resp))
        
    
if __name__ == '__main__':
    try:
        main()
    except Exception as e:
        import traceback
        tb = traceback.format_exc()
        print(json.dumps({'status': 'error', 'message': str(e), 'traceback': tb}))
        sys.exit(1)
