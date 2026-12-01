"""
dxf_to_pdf.py — Renderizador Vectorial Monocromático DXF -> PDF ISO A3 Horizontal (420x297 mm)

Convierte un documento `ezdxf` (generado por `render.py`) en un PDF vectorial
idéntico al plano CAD usando una tabla CTB monocromática fija y paginación
automática (Hoja 1: Plano Principal; Hoja 2+: Anexo Lateral cuando >38 vértices).
"""

import io
import math
import os
import sys
from typing import Callable, Optional, Tuple

from ezdxf.addons.drawing import Frontend, RenderContext, config, layout
from ezdxf.addons.drawing.svg import SVGBackend
from ezdxf.addons.drawing.config import TextPolicy
from ezdxf import bbox as ezdxf_bbox

from reportlab.graphics import renderPDF
from reportlab.lib.units import mm
from reportlab.pdfgen import canvas as rl_canvas
from svglib.svglib import svg2rlg


A3_WIDTH_MM = 420.0
A3_HEIGHT_MM = 297.0
A3_WIDTH_PT = A3_WIDTH_MM * mm
A3_HEIGHT_PT = A3_HEIGHT_MM * mm


class _MonochromeCtbFrontend(Frontend):
    """Aplica tabla de plumillas (CTB) monocromática y espesores CAD al exportar PDF/SVG."""

    def override_properties(self, entity, properties):
        layer = (properties.layer or getattr(entity.dxf, 'layer', '') or '').upper()

        if layer == 'DEFPOINTS':
            properties.is_visible = False
            return

        if layer == 'HATCH':
            properties.color = '#e6e6e6'
        elif layer == 'DEMO_WATERMARK_GEOTRANSFORMER':
            properties.color = '#999999'
        elif layer in ('GRILLA', 'MALLA_DEM', 'NODOS_DEM'):
            properties.color = '#777777'
        elif layer == 'CURVAS_INTERMEDIAS':
            properties.color = '#444444'
        elif layer == 'COTAS':
            properties.color = '#111111'
        else:
            # POLIGONO, UBICACION, MARCO, TEXTOS, NOTAS, CURVAS_MAESTRAS, 0, etc.
            properties.color = '#000000'

        lw = float(properties.lineweight or 0.0)
        if layer == 'POLIGONO':
            properties.lineweight = max(lw, 0.35)
        elif layer == 'CURVAS_MAESTRAS':
            properties.lineweight = max(lw, 0.30)
        elif layer in ('MARCO', 'UBICACION'):
            properties.lineweight = max(lw, 0.18)


def _entity_x_bounds(entity) -> Optional[Tuple[float, float]]:
    """Obtiene el rango X aproximado [min_x, max_x] de una entidad DXF para paginación."""
    etype = entity.dxftype()
    try:
        if etype == 'LINE':
            x0, x1 = float(entity.dxf.start.x), float(entity.dxf.end.x)
            return (min(x0, x1), max(x0, x1))
        if etype == 'LWPOLYLINE':
            xs = [float(p[0]) for p in entity.get_points('xy')]
            if xs:
                return (min(xs), max(xs))
        if etype == 'POLYLINE':
            xs = [float(p[0]) for p in entity.points()]
            if xs:
                return (min(xs), max(xs))
        if etype in ('TEXT', 'MTEXT', 'INSERT'):
            x = float(entity.dxf.insert.x)
            return (x, x)
        if etype == 'POINT':
            x = float(entity.dxf.location.x)
            return (x, x)
        if etype in ('CIRCLE', 'ARC', 'ELLIPSE'):
            cx = float(entity.dxf.center.x)
            r = float(getattr(entity.dxf, 'radius', 0.0) or 0.0)
            return (cx - r, cx + r)
        if etype in ('SOLID', 'TRACE'):
            xs = [float(getattr(entity.dxf, f'vtx{i}').x) for i in range(4) if hasattr(entity.dxf, f'vtx{i}')]
            if xs:
                return (min(xs), max(xs))
        box = ezdxf_bbox.extents([entity], fast=True)
        if box.has_data:
            return (float(box.extmin.x), float(box.extmax.x))
    except Exception:
        pass
    return None


def _entity_in_x_range(entity, min_x: float, max_x: float) -> bool:
    """Retorna True si la entidad pertenece al rango horizontal [min_x, max_x]."""
    bounds = _entity_x_bounds(entity)
    if bounds is None:
        return True
    center_x = (bounds[0] + bounds[1]) * 0.5
    return min_x <= center_x <= max_x


def _render_region_to_svg(
    doc,
    msp,
    min_x: float,
    max_x: float,
    text_policy: TextPolicy = TextPolicy.OUTLINE,
) -> Tuple[str, float, float]:
    """Renderiza una región X de modelspace DXF como string SVG monocromático."""
    ctx = RenderContext(doc)
    ctx.set_current_layout(msp)
    backend = SVGBackend()
    svg_cfg = config.Configuration(
        color_policy=config.ColorPolicy.COLOR,
        background_policy=config.BackgroundPolicy.WHITE,
        text_policy=text_policy,
        show_defpoints=False,
        min_lineweight=0.10,
    )
    matched_count = 0

    def _page_filter(entity) -> bool:
        nonlocal matched_count
        if _entity_in_x_range(entity, min_x, max_x):
            matched_count += 1
            return True
        return False

    frontend = _MonochromeCtbFrontend(ctx, backend, config=svg_cfg)
    frontend.draw_layout(
        msp,
        finalize=True,
        filter_func=_page_filter,
    )

    if matched_count == 0:
        raise ValueError(f'Región DXF sin geometría visible en [{min_x:.2f}, {max_x:.2f}]')

    page = layout.Page(
        width=A3_WIDTH_MM,
        height=A3_HEIGHT_MM,
        units=layout.Units.mm,
        margins=layout.Margins(0, 0, 0, 0),
    )
    settings = layout.Settings(fit_page=True)
    svg_str = backend.get_string(page, settings=settings)
    return svg_str, A3_WIDTH_MM, A3_HEIGHT_MM


def _draw_svg_page_on_canvas(pdf_canvas: rl_canvas.Canvas, svg_str: str) -> None:
    """Dibuja un SVG centrado proporcionalmente dentro de una página A3 (420x297 mm)."""
    drawing = svg2rlg(io.BytesIO(svg_str.encode('utf-8')))
    if drawing is None or not drawing.width or not drawing.height:
        raise ValueError('svg2rlg no pudo convertir el SVG generado a gráficos vectoriales ReportLab')

    scale_x = A3_WIDTH_PT / float(drawing.width)
    scale_y = A3_HEIGHT_PT / float(drawing.height)
    scale = min(scale_x, scale_y)

    drawn_w = float(drawing.width) * scale
    drawn_h = float(drawing.height) * scale
    offset_x = (A3_WIDTH_PT - drawn_w) * 0.5
    offset_y = (A3_HEIGHT_PT - drawn_h) * 0.5

    pdf_canvas.saveState()
    pdf_canvas.setFillColorRGB(1.0, 1.0, 1.0)
    pdf_canvas.rect(0, 0, A3_WIDTH_PT, A3_HEIGHT_PT, stroke=0, fill=1)
    pdf_canvas.translate(offset_x, offset_y)
    pdf_canvas.scale(scale, scale)
    renderPDF.draw(drawing, pdf_canvas, 0, 0)
    pdf_canvas.restoreState()


def render_doc_to_pdf(
    doc,
    msp,
    outer: dict,
    margin: float,
    extra_right_extent: float,
    pdf_output_path: str,
    svg_output_path: Optional[str] = None,
) -> dict:
    """
    Exporta `doc` a PDF vectorial monocromático A3 horizontal (`420x297 mm`) y
    opcionalmente escribe el SVG de la Hoja 1 en `svg_output_path`.
    """
    outer_x = float(outer['x'])
    outer_w = float(outer['w'])
    safe_margin = max(float(margin or 0.0), 1e-3)

    # Hoja 1: marco principal [outer_x - margin, outer_x + outer_w + margin]
    # El módulo anexo en cad_geometry comienza en outer_x + outer_w + 2*margin,
    # por lo que split_x separa limpiamente Hoja 1 y Anexo sin solapamiento.
    split_x = outer_x + outer_w + safe_margin
    pages_x_ranges = [(outer_x - safe_margin * 2.0, split_x)]

    has_annex = float(extra_right_extent or 0.0) > 0.0
    if has_annex:
        annex_max_x = outer_x + outer_w + float(extra_right_extent) + safe_margin * 2.0
        pages_x_ranges.append((split_x, annex_max_x))

    os.makedirs(os.path.dirname(os.path.abspath(pdf_output_path)), exist_ok=True)
    pdf_canvas = rl_canvas.Canvas(pdf_output_path, pagesize=(A3_WIDTH_PT, A3_HEIGHT_PT))
    pdf_canvas.setTitle('Plano Topografico Catastral GeoGis')
    pdf_canvas.setCreator('GeoGis CAD Engine (ezdxf + svglib + reportlab)')

    svg_written = None
    rendered_pages = 0

    for idx, (min_x, max_x) in enumerate(pages_x_ranges):
        svg_str, _, _ = _render_region_to_svg(doc, msp, min_x, max_x, text_policy=TextPolicy.OUTLINE)

        if idx == 0 and svg_output_path:
            os.makedirs(os.path.dirname(os.path.abspath(svg_output_path)), exist_ok=True)
            with open(svg_output_path, 'w', encoding='utf-8') as f_svg:
                f_svg.write(svg_str)
            svg_written = svg_output_path

        _draw_svg_page_on_canvas(pdf_canvas, svg_str)
        rendered_pages += 1
        if idx < len(pages_x_ranges) - 1:
            pdf_canvas.showPage()

    pdf_canvas.save()
    print(
        f"[PDF] Generado PDF vectorial monocromatico A3: {pdf_output_path} ({rendered_pages} pagina(s))",
        file=sys.stderr,
    )
    return {
        'pdf_file': pdf_output_path,
        'svg_file': svg_written,
        'pages': rendered_pages,
    }


def render_page1_to_svg(
    doc,
    msp,
    outer: dict,
    margin: float,
    svg_output_path: str,
) -> str:
    """Genera únicamente el archivo SVG de la Hoja 1 (para PrintPreview)."""
    outer_x = float(outer['x'])
    outer_w = float(outer['w'])
    safe_margin = max(float(margin or 0.0), 1e-3)
    split_x = outer_x + outer_w + safe_margin
    svg_str, _, _ = _render_region_to_svg(doc, msp, outer_x - safe_margin * 2.0, split_x, text_policy=TextPolicy.OUTLINE)
    os.makedirs(os.path.dirname(os.path.abspath(svg_output_path)), exist_ok=True)
    with open(svg_output_path, 'w', encoding='utf-8') as f_svg:
        f_svg.write(svg_str)
    return svg_output_path
