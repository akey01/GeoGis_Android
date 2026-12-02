import {
  AlignmentType,
  BorderStyle,
  Document,
  Footer,
  Header,
  Packer,
  PageNumber,
  Paragraph,
  ShadingType,
  Table,
  TableCell,
  TableLayoutType,
  TableRow,
  TextRun,
  VerticalAlign,
  WidthType,
} from 'docx';
import type { AclaratoriaCatastralData, CardinalOrientation } from '@/types/aclaratoria';
import { formatFormalDateVE } from '@/utils/aclaratoriaCalculations';

const WHITE = 'FFFFFF';
const NAVY = '1E3A5F';
const NAVY_TINT = 'EFF6FF';
const ZEBRA = 'F8FAFC';
const BORDER_COLOR = 'CBD5E1';
const TEXT_DARK = '1E293B';
const TEXT_MUTED = '64748B';

/** Ancho útil en twips (DXA) para carta vertical con márgenes izq/der de 1000 DXA: 12240 - 2000 = 10240. */
const PAGE_CONTENT_DXA = 10240;

const SUBTLE_BORDER = {
  style: BorderStyle.SINGLE,
  size: 4,
  color: BORDER_COLOR,
} as const;

const NO_BORDER = {
  style: BorderStyle.NONE,
  size: 0,
  color: WHITE,
} as const;

const CELL_BORDERS = {
  top: SUBTLE_BORDER,
  bottom: SUBTLE_BORDER,
  left: SUBTLE_BORDER,
  right: SUBTLE_BORDER,
};

const NO_BORDERS = {
  top: NO_BORDER,
  bottom: NO_BORDER,
  left: NO_BORDER,
  right: NO_BORDER,
};

function fmt3(v: number): string {
  return Number.isFinite(v) ? v.toFixed(3) : '0.000';
}

function fmt2(v: number): string {
  return Number.isFinite(v) ? v.toFixed(2) : '0.00';
}

function fmt4(v: number): string {
  return Number.isFinite(v) ? v.toFixed(4) : '0.0000';
}

function sectionTitle(text: string): Paragraph {
  return new Paragraph({
    spacing: { before: 220, after: 100 },
    border: {
      bottom: { style: BorderStyle.SINGLE, size: 8, color: NAVY },
    },
    children: [
      new TextRun({
        text,
        bold: true,
        size: 20,
        color: NAVY,
        font: 'Calibri',
      }),
    ],
  });
}

function sectionTitleCompact(text: string): Paragraph {
  return new Paragraph({
    spacing: { before: 80, after: 80 },
    border: {
      bottom: { style: BorderStyle.SINGLE, size: 8, color: NAVY },
    },
    children: [
      new TextRun({
        text,
        bold: true,
        size: 18,
        color: NAVY,
        font: 'Calibri',
      }),
    ],
  });
}

function headerCell(
  text: string,
  widthDxa: number,
  align: (typeof AlignmentType)[keyof typeof AlignmentType] = AlignmentType.LEFT,
  fontSize = 17,
): TableCell {
  return new TableCell({
    width: { size: widthDxa, type: WidthType.DXA },
    shading: { fill: NAVY, type: ShadingType.CLEAR, color: 'auto' },
    verticalAlign: VerticalAlign.CENTER,
    margins: { top: 75, bottom: 75, left: 90, right: 90 },
    borders: CELL_BORDERS,
    children: [
      new Paragraph({
        alignment: align,
        spacing: { before: 0, after: 0 },
        children: [
          new TextRun({
            text,
            bold: true,
            size: fontSize,
            color: WHITE,
            font: 'Calibri',
          }),
        ],
      }),
    ],
  });
}

function bodyCell(
  text: string,
  widthDxa: number,
  options?: {
    bold?: boolean;
    align?: (typeof AlignmentType)[keyof typeof AlignmentType];
    fill?: string;
    color?: string;
    font?: string;
    size?: number;
  },
): TableCell {
  const fillColor = options?.fill ?? WHITE;
  return new TableCell({
    width: { size: widthDxa, type: WidthType.DXA },
    shading: { fill: fillColor, type: ShadingType.CLEAR, color: 'auto' },
    verticalAlign: VerticalAlign.CENTER,
    margins: { top: 60, bottom: 60, left: 90, right: 90 },
    borders: CELL_BORDERS,
    children: [
      new Paragraph({
        alignment: options?.align ?? AlignmentType.LEFT,
        spacing: { before: 0, after: 0 },
        children: [
          new TextRun({
            text: text || '—',
            bold: Boolean(options?.bold),
            size: options?.size ?? 17,
            color: options?.color ?? TEXT_DARK,
            font: options?.font ?? 'Calibri',
          }),
        ],
      }),
    ],
  });
}

function kvRow(
  label1: string,
  val1: string,
  label2: string,
  val2: string,
  colWidths: [number, number, number, number],
  shaded = false,
): TableRow {
  const fill = shaded ? ZEBRA : WHITE;
  return new TableRow({
    children: [
      bodyCell(label1, colWidths[0], { bold: true, fill: NAVY_TINT, color: NAVY, size: 16 }),
      bodyCell(val1, colWidths[1], { fill, size: 16 }),
      bodyCell(label2, colWidths[2], { bold: true, fill: NAVY_TINT, color: NAVY, size: 16 }),
      bodyCell(val2, colWidths[3], { fill, size: 16 }),
    ],
  });
}

function buildCoordTableDxa(
  headers: [string, string, string],
  vertices: Array<{ id: string; este: number; norte: number }>,
  colWidths: [number, number, number],
): Table {
  const totalWidth = colWidths[0] + colWidths[1] + colWidths[2];
  const rows: TableRow[] = [
    new TableRow({
      tableHeader: true,
      children: [
        headerCell(headers[0], colWidths[0], AlignmentType.CENTER, 16),
        headerCell(headers[1], colWidths[1], AlignmentType.RIGHT, 16),
        headerCell(headers[2], colWidths[2], AlignmentType.RIGHT, 16),
      ],
    }),
    ...vertices.map((v, idx) => {
      const rowFill = idx % 2 === 1 ? ZEBRA : WHITE;
      return new TableRow({
        children: [
          bodyCell(v.id, colWidths[0], { bold: true, align: AlignmentType.CENTER, fill: rowFill, font: 'Consolas', size: 16 }),
          bodyCell(fmt3(v.este), colWidths[1], { align: AlignmentType.RIGHT, fill: rowFill, font: 'Consolas', size: 16 }),
          bodyCell(fmt3(v.norte), colWidths[2], { align: AlignmentType.RIGHT, fill: rowFill, font: 'Consolas', size: 16 }),
        ],
      });
    }),
  ];

  return new Table({
    width: { size: totalWidth, type: WidthType.DXA },
    layout: TableLayoutType.FIXED,
    columnWidths: colWidths,
    rows,
  });
}

function buildCardinalNarrative(data: AclaratoriaCatastralData): Paragraph[] {
  const order: CardinalOrientation[] = ['NORTE', 'ESTE', 'SUR', 'OESTE'];
  const paras: Paragraph[] = [];

  for (const dir of order) {
    const segs = data.geodesia.linderos.filter((l) => l.orientacion === dir);
    if (segs.length === 0) continue;
    const totalDist = segs.reduce((acc, s) => acc + s.distanciaM, 0);
    const detail = segs
      .map(
        (s) =>
          `tramo ${s.label} de ${fmt2(s.distanciaM)} m (Az. ${s.azimutDMS}, Rumbo ${s.rumbo}), colindando con ${s.colindante}`,
      )
      .join('; ');

    paras.push(
      new Paragraph({
        spacing: { before: 60, after: 60 },
        alignment: AlignmentType.JUSTIFIED,
        children: [
          new TextRun({
            text: `• POR EL ${dir} (${fmt2(totalDist)} m): `,
            bold: true,
            size: 18,
            color: NAVY,
            font: 'Calibri',
          }),
          new TextRun({
            text: `${detail}.`,
            size: 18,
            color: TEXT_DARK,
            font: 'Calibri',
          }),
        ],
      }),
    );
  }
  return paras;
}

export function buildAclaratoriaDocxDocument(data: AclaratoriaCatastralData): Document {
  const { encabezado, inmueble, geodesia } = data;
  const formalDate = formatFormalDateVE(encabezado.fecha);
  const signoDiff = geodesia.balance.diferenciaM2 >= 0 ? '+' : '';
  const ubicacionCompleta = [
    inmueble.sector ? `Sector ${inmueble.sector}` : '',
    inmueble.parroquia ? `Parroquia ${inmueble.parroquia}` : '',
    inmueble.municipio ? `Municipio ${inmueble.municipio}` : '',
    inmueble.estado ? `Estado ${inmueble.estado}` : '',
  ]
    .filter(Boolean)
    .join(', ');

  const identCols: [number, number, number, number] = [2250, 2870, 2250, 2870];
  const identTable = new Table({
    width: { size: PAGE_CONTENT_DXA, type: WidthType.DXA },
    layout: TableLayoutType.FIXED,
    columnWidths: identCols,
    rows: [
      kvRow('Denominación / Parcela', inmueble.denominacion, 'Código Catastral (SUNAC)', inmueble.codigoCatastral || 'En trámite', identCols, false),
      kvRow('Propietario / Solicitante', inmueble.propietario || '—', 'Cédula / RIF', inmueble.cedulaRif || '—', identCols, true),
      kvRow('Ubicación', ubicacionCompleta || '—', 'Cabida Documental', `${fmt2(inmueble.cabidaDocumentalM2)} m² (${fmt4(inmueble.cabidaDocumentalM2 / 10000)} ha)`, identCols, false),
      kvRow('Oficina de Registro', inmueble.oficinaRegistro || '—', 'Fecha Protocolización', inmueble.fechaRegistro || '—', identCols, true),
      kvRow('N° / Folio / Protocolo', `N° ${inmueble.numeroRegistro || '—'} · Fol. ${inmueble.folio || '—'} · Prot. ${inmueble.protocolo || '—'}`, 'Tomo / Matrícula', `Tomo ${inmueble.tomo || '—'} · Mat. ${inmueble.matricula || '—'}`, identCols, false),
    ],
  });

  const coordColWidths: [number, number, number] = [960, 2000, 2000]; // 4960 DXA cada tabla
  const tabla1 = buildCoordTableDxa(
    ['Vértice', 'Este Documental (m)', 'Norte Documental (m)'],
    geodesia.verticesOriginales,
    coordColWidths,
  );

  const tabla2 = buildCoordTableDxa(
    ['Vértice', `Este REGVEN Z${geodesia.huso}N (m)`, `Norte REGVEN Z${geodesia.huso}N (m)`],
    geodesia.verticesRegven,
    coordColWidths,
  );

  const coordWrapperCols: [number, number, number] = [4960, 320, 4960]; // 10240 DXA total
  const coordsWrapperTable = new Table({
    width: { size: PAGE_CONTENT_DXA, type: WidthType.DXA },
    layout: TableLayoutType.FIXED,
    columnWidths: coordWrapperCols,
    borders: NO_BORDERS,
    rows: [
      new TableRow({
        children: [
          new TableCell({
            width: { size: coordWrapperCols[0], type: WidthType.DXA },
            borders: NO_BORDERS,
            verticalAlign: VerticalAlign.TOP,
            margins: { top: 0, bottom: 0, left: 0, right: 0 },
            children: [
              sectionTitleCompact('II. TABLA 1 — COORDENADAS ORIGINALES / DOCUMENTALES'),
              tabla1,
              new Paragraph({ spacing: { before: 0, after: 0 } }),
            ],
          }),
          new TableCell({
            width: { size: coordWrapperCols[1], type: WidthType.DXA },
            borders: NO_BORDERS,
            margins: { top: 0, bottom: 0, left: 0, right: 0 },
            children: [new Paragraph({ spacing: { before: 0, after: 0 } })],
          }),
          new TableCell({
            width: { size: coordWrapperCols[2], type: WidthType.DXA },
            borders: NO_BORDERS,
            verticalAlign: VerticalAlign.TOP,
            margins: { top: 0, bottom: 0, left: 0, right: 0 },
            children: [
              sectionTitleCompact(`III. TABLA 2 — COORDENADAS REGVEN Z${geodesia.huso}N`),
              tabla2,
              new Paragraph({ spacing: { before: 0, after: 0 } }),
            ],
          }),
        ],
      }),
    ],
  });

  const linderosCols: [number, number, number, number, number, number] = [1100, 1400, 1200, 1550, 1850, 3140]; // 10240 DXA
  const linderosTable = new Table({
    width: { size: PAGE_CONTENT_DXA, type: WidthType.DXA },
    layout: TableLayoutType.FIXED,
    columnWidths: linderosCols,
    rows: [
      new TableRow({
        tableHeader: true,
        children: [
          headerCell('Orient.', linderosCols[0], AlignmentType.CENTER, 16),
          headerCell('Tramo', linderosCols[1], AlignmentType.CENTER, 16),
          headerCell('Dist. (m)', linderosCols[2], AlignmentType.RIGHT, 16),
          headerCell('Azimut', linderosCols[3], AlignmentType.CENTER, 16),
          headerCell('Rumbo', linderosCols[4], AlignmentType.CENTER, 16),
          headerCell('Colindante Actual', linderosCols[5], AlignmentType.LEFT, 16),
        ],
      }),
      ...geodesia.linderos.map((l, idx) => {
        const rowFill = idx % 2 === 1 ? ZEBRA : WHITE;
        return new TableRow({
          children: [
            bodyCell(l.orientacion, linderosCols[0], { bold: true, align: AlignmentType.CENTER, fill: rowFill, color: NAVY, size: 16 }),
            bodyCell(l.label, linderosCols[1], { bold: true, align: AlignmentType.CENTER, fill: rowFill, font: 'Consolas', size: 16 }),
            bodyCell(fmt2(l.distanciaM), linderosCols[2], { align: AlignmentType.RIGHT, fill: rowFill, font: 'Consolas', size: 16 }),
            bodyCell(l.azimutDMS, linderosCols[3], { align: AlignmentType.CENTER, fill: rowFill, font: 'Consolas', size: 16 }),
            bodyCell(l.rumbo, linderosCols[4], { align: AlignmentType.CENTER, fill: rowFill, font: 'Consolas', size: 16 }),
            bodyCell(l.colindante, linderosCols[5], { fill: rowFill, size: 16 }),
          ],
        });
      }),
    ],
  });

  const b = geodesia.balance;
  const balanceCols: [number, number, number, number] = [4200, 2040, 1800, 2200]; // 10240 DXA
  const balanceTable = new Table({
    width: { size: PAGE_CONTENT_DXA, type: WidthType.DXA },
    layout: TableLayoutType.FIXED,
    columnWidths: balanceCols,
    rows: [
      new TableRow({
        tableHeader: true,
        children: [
          headerCell('Concepto Métrico', balanceCols[0], AlignmentType.LEFT, 16),
          headerCell('Superficie (m²)', balanceCols[1], AlignmentType.RIGHT, 16),
          headerCell('Equivalente (ha)', balanceCols[2], AlignmentType.RIGHT, 16),
          headerCell('Observación / Tolerancia', balanceCols[3], AlignmentType.CENTER, 16),
        ],
      }),
      new TableRow({
        children: [
          bodyCell('Superficie según Documento Protocolizado', balanceCols[0], { bold: true, fill: WHITE, size: 16 }),
          bodyCell(fmt2(b.areaDocumentalM2), balanceCols[1], { align: AlignmentType.RIGHT, fill: WHITE, font: 'Consolas', size: 16 }),
          bodyCell(fmt4(b.areaDocumentalHa), balanceCols[2], { align: AlignmentType.RIGHT, fill: WHITE, font: 'Consolas', size: 16 }),
          bodyCell('Base registral', balanceCols[3], { align: AlignmentType.CENTER, fill: WHITE, size: 16 }),
        ],
      }),
      new TableRow({
        children: [
          bodyCell(`Superficie Gráfica Poligonal REGVEN (${geodesia.epsgRegven})`, balanceCols[0], { bold: true, fill: ZEBRA, size: 16 }),
          bodyCell(fmt2(b.areaGraficaM2), balanceCols[1], { align: AlignmentType.RIGHT, fill: ZEBRA, font: 'Consolas', size: 16 }),
          bodyCell(fmt4(b.areaGraficaHa), balanceCols[2], { align: AlignmentType.RIGHT, fill: ZEBRA, font: 'Consolas', size: 16 }),
          bodyCell(`Perímetro: ${fmt2(b.perimetroM)} m`, balanceCols[3], { align: AlignmentType.CENTER, fill: ZEBRA, size: 16 }),
        ],
      }),
      new TableRow({
        children: [
          bodyCell('Diferencia de Cabida (Gráfica − Documental)', balanceCols[0], { bold: true, fill: NAVY_TINT, color: NAVY, size: 16 }),
          bodyCell(`${signoDiff}${fmt2(b.diferenciaM2)} m²`, balanceCols[1], { bold: true, align: AlignmentType.RIGHT, fill: NAVY_TINT, font: 'Consolas', color: NAVY, size: 16 }),
          bodyCell(`${signoDiff}${fmt2(b.diferenciaPct)} %`, balanceCols[2], { bold: true, align: AlignmentType.RIGHT, fill: NAVY_TINT, font: 'Consolas', color: NAVY, size: 16 }),
          bodyCell(b.toleranciaLabel, balanceCols[3], { bold: true, align: AlignmentType.CENTER, fill: NAVY_TINT, color: NAVY, size: 16 }),
        ],
      }),
    ],
  });

  const signCols: [number, number, number] = [4910, 420, 4910]; // 10240 DXA
  const signaturesTable = new Table({
    width: { size: PAGE_CONTENT_DXA, type: WidthType.DXA },
    layout: TableLayoutType.FIXED,
    columnWidths: signCols,
    borders: NO_BORDERS,
    rows: [
      new TableRow({
        children: [
          new TableCell({
            width: { size: signCols[0], type: WidthType.DXA },
            borders: NO_BORDERS,
            margins: { top: 240, bottom: 60, left: 100, right: 100 },
            children: [
              new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: '________________________________________', size: 18, color: TEXT_DARK, font: 'Calibri' })] }),
              new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: encabezado.directorNombre || 'Director(a) de Catastro Municipal', bold: true, size: 19, color: NAVY, font: 'Calibri' })] }),
              new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: encabezado.directorCargo, size: 17, color: TEXT_MUTED, font: 'Calibri' })] }),
              new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: encabezado.alcaldia, size: 16, color: TEXT_MUTED, font: 'Calibri' })] }),
            ],
          }),
          new TableCell({
            width: { size: signCols[1], type: WidthType.DXA },
            borders: NO_BORDERS,
            children: [new Paragraph({ text: '' })],
          }),
          new TableCell({
            width: { size: signCols[2], type: WidthType.DXA },
            borders: NO_BORDERS,
            margins: { top: 240, bottom: 60, left: 100, right: 100 },
            children: [
              new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: '________________________________________', size: 18, color: TEXT_DARK, font: 'Calibri' })] }),
              new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: encabezado.revisorNombre || 'Profesional Responsable', bold: true, size: 19, color: NAVY, font: 'Calibri' })] }),
              new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: encabezado.revisorCargo, size: 17, color: TEXT_MUTED, font: 'Calibri' })] }),
              new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: encabezado.revisorCiv ? `CIV / CVIG: ${encabezado.revisorCiv}` : 'CIV / CVIG: __________', size: 16, color: TEXT_MUTED, font: 'Calibri' })] }),
            ],
          }),
        ],
      }),
    ],
  });

  return new Document({
    creator: 'GeoGIS v.6',
    title: `Informe Técnico de Aclaratoria - ${inmueble.denominacion}`,
    description: 'Informe Técnico Municipal de Aclaratoria de Linderos, Medidas y Coordenadas',
    sections: [
      {
        properties: {
          page: {
            margin: { top: 1000, right: 1000, bottom: 1000, left: 1000 },
          },
        },
        headers: {
          default: new Header({
            children: [
              new Paragraph({
                alignment: AlignmentType.RIGHT,
                children: [
                  new TextRun({
                    text: `${encabezado.alcaldia} · ${encabezado.direccion} · ${encabezado.numeroOficio}`,
                    size: 16,
                    color: TEXT_MUTED,
                    font: 'Calibri',
                  }),
                ],
              }),
            ],
          }),
        },
        footers: {
          default: new Footer({
            children: [
              new Paragraph({
                alignment: AlignmentType.RIGHT,
                children: [
                  new TextRun({ text: '© 2026 GeoGIS v.6   ·   Página ', size: 16, color: TEXT_MUTED, font: 'Calibri' }),
                  new TextRun({ children: [PageNumber.CURRENT], size: 16, color: TEXT_MUTED, font: 'Calibri' }),
                  new TextRun({ text: ' de ', size: 16, color: TEXT_MUTED, font: 'Calibri' }),
                  new TextRun({ children: [PageNumber.TOTAL_PAGES], size: 16, color: TEXT_MUTED, font: 'Calibri' }),
                ],
              }),
            ],
          }),
        },
        children: [
          new Paragraph({
            alignment: AlignmentType.CENTER,
            spacing: { after: 40 },
            children: [new TextRun({ text: 'REPÚBLICA BOLIVARIANA DE VENEZUELA', bold: true, size: 18, color: TEXT_MUTED, font: 'Calibri' })],
          }),
          new Paragraph({
            alignment: AlignmentType.CENTER,
            spacing: { after: 40 },
            children: [new TextRun({ text: encabezado.alcaldia, bold: true, size: 24, color: NAVY, font: 'Calibri' })],
          }),
          new Paragraph({
            alignment: AlignmentType.CENTER,
            spacing: { after: 40 },
            children: [new TextRun({ text: encabezado.direccion, bold: true, size: 20, color: NAVY, font: 'Calibri' })],
          }),
          new Paragraph({
            alignment: AlignmentType.CENTER,
            spacing: { after: 140 },
            children: [new TextRun({ text: encabezado.sede, size: 17, color: TEXT_MUTED, font: 'Calibri' })],
          }),
          new Paragraph({
            alignment: AlignmentType.CENTER,
            shading: { fill: NAVY, type: ShadingType.CLEAR, color: 'auto' },
            spacing: { before: 80, after: 120 },
            children: [
              new TextRun({
                text: '  INFORME TÉCNICO MUNICIPAL DE ACLARATORIA DE LINDEROS, MEDIDAS Y COORDENADAS  ',
                bold: true,
                size: 20,
                color: 'FFFFFF',
                font: 'Calibri',
              }),
            ],
          }),
          new Paragraph({
            alignment: AlignmentType.RIGHT,
            spacing: { after: 140 },
            children: [
              new TextRun({ text: `Oficio N°: ${encabezado.numeroOficio}    |    `, bold: true, size: 18, color: NAVY, font: 'Calibri' }),
              new TextRun({ text: `Fecha: ${formalDate}`, size: 18, color: TEXT_DARK, font: 'Calibri' }),
            ],
          }),

          sectionTitle('I. IDENTIFICACIÓN DEL INMUEBLE Y ANTECEDENTE REGISTRAL'),
          identTable,

          new Paragraph({ spacing: { before: 140, after: 0 } }),
          coordsWrapperTable,
          new Paragraph({
            spacing: { before: 80, after: 100 },
            children: [
              new TextRun({
                text:
                  geodesia.metodoOrigen === 'documental'
                    ? `Tabla 1: coordenadas documentales del antecedente. Tabla 2: marco SIRGAS-REGVEN (${geodesia.epsgRegven}), elipsoide GRS80, redondeadas al milímetro.`
                    : geodesia.metodoOrigen === 'rigida02_inversa'
                      ? `Tabla 1: transformación inversa local RIGIDA02 (PSAD-56 / La Canoa). Tabla 2: marco SIRGAS-REGVEN (${geodesia.epsgRegven}), elipsoide GRS80, redondeadas al milímetro.`
                      : geodesia.metodoOrigen === 'importado'
                        ? `Tabla 1: coordenadas originales importadas manualmente. Tabla 2: marco SIRGAS-REGVEN (${geodesia.epsgRegven}), elipsoide GRS80, redondeadas al milímetro.`
                        : `Tabla 1: transformación inversa Badekas-Molodensky (PATVEN-98 · PSAD-56). Tabla 2: marco SIRGAS-REGVEN (${geodesia.epsgRegven}), elipsoide GRS80, redondeadas al milímetro.`,
                italics: true,
                size: 16,
                color: TEXT_MUTED,
                font: 'Calibri',
              }),
            ],
          }),

          sectionTitle('IV. LINDEROS, MEDIDAS Y COLINDANCIAS (SENTIDO HORARIO)'),
          linderosTable,
          new Paragraph({ spacing: { before: 100, after: 40 }, children: [new TextRun({ text: 'Descripción literal por orientación cardinal:', bold: true, size: 18, color: NAVY, font: 'Calibri' })] }),
          ...buildCardinalNarrative(data),

          sectionTitle('V. BALANCE DE CABIDA (SUPERFICIE Y PERÍMETRO)'),
          balanceTable,

          sectionTitle('VI. FUNDAMENTACIÓN LEGAL Y NOTA MARGINAL SAREN'),
          ...(data.observacionesTecnicas
            ? [
                new Paragraph({
                  alignment: AlignmentType.JUSTIFIED,
                  spacing: { after: 100 },
                  children: [
                    new TextRun({ text: 'Observaciones Técnicas: ', bold: true, size: 18, color: NAVY, font: 'Calibri' }),
                    new TextRun({ text: data.observacionesTecnicas, size: 18, color: TEXT_DARK, font: 'Calibri' }),
                  ],
                }),
              ]
            : []),
          new Paragraph({
            alignment: AlignmentType.JUSTIFIED,
            spacing: { after: 200 },
            children: [new TextRun({ text: data.clausulaSubsanacion, size: 18, color: TEXT_DARK, font: 'Calibri' })],
          }),

          signaturesTable,
        ],
      },
    ],
  });
}

export async function exportAclaratoriaToDocx(data: AclaratoriaCatastralData): Promise<void> {
  const doc = buildAclaratoriaDocxDocument(data);
  const blob = await Packer.toBlob(doc);
  const safeName = (data.inmueble.denominacion || 'PARCELA')
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .toUpperCase();
  const safeOficio = (data.encabezado.numeroOficio || 'DC')
    .replace(/[^a-zA-Z0-9_-]+/g, '_');
  const fileName = `ACLARATORIA_${safeName}_${safeOficio}.docx`;

  const objectUrl = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = objectUrl;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(objectUrl), 60000);
}
