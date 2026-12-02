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
  TableRow,
  TextRun,
  VerticalAlign,
  WidthType,
} from 'docx';
import type { AclaratoriaCatastralData, CardinalOrientation } from '@/types/aclaratoria';
import { formatFormalDateVE } from '@/utils/aclaratoriaCalculations';

const NAVY = '1E3A5F';
const NAVY_TINT = 'EFF6FF';
const ZEBRA = 'F8FAFC';
const BORDER_COLOR = 'CBD5E1';
const TEXT_DARK = '1E293B';
const TEXT_MUTED = '64748B';

const SUBTLE_BORDER = {
  style: BorderStyle.SINGLE,
  size: 4,
  color: BORDER_COLOR,
} as const;

const NO_BORDER = {
  style: BorderStyle.NONE,
  size: 0,
  color: 'FFFFFF',
} as const;

const CELL_BORDERS = {
  top: SUBTLE_BORDER,
  bottom: SUBTLE_BORDER,
  left: SUBTLE_BORDER,
  right: SUBTLE_BORDER,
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
    spacing: { before: 240, after: 100 },
    border: {
      bottom: { style: BorderStyle.SINGLE, size: 8, color: NAVY },
    },
    children: [
      new TextRun({
        text,
        bold: true,
        size: 22,
        color: NAVY,
        font: 'Calibri',
      }),
    ],
  });
}

function headerCell(text: string, widthPct: number, align: (typeof AlignmentType)[keyof typeof AlignmentType] = AlignmentType.LEFT): TableCell {
  return new TableCell({
    width: { size: widthPct, type: WidthType.PERCENTAGE },
    shading: { fill: NAVY, type: ShadingType.CLEAR, color: 'auto' },
    verticalAlign: VerticalAlign.CENTER,
    margins: { top: 80, bottom: 80, left: 100, right: 100 },
    borders: CELL_BORDERS,
    children: [
      new Paragraph({
        alignment: align,
        children: [
          new TextRun({
            text,
            bold: true,
            size: 18,
            color: 'FFFFFF',
            font: 'Calibri',
          }),
        ],
      }),
    ],
  });
}

function bodyCell(
  text: string,
  widthPct: number,
  options?: {
    bold?: boolean;
    align?: (typeof AlignmentType)[keyof typeof AlignmentType];
    fill?: string;
    color?: string;
    font?: string;
    size?: number;
  },
): TableCell {
  return new TableCell({
    width: { size: widthPct, type: WidthType.PERCENTAGE },
    shading: options?.fill ? { fill: options.fill, type: ShadingType.CLEAR, color: 'auto' } : undefined,
    verticalAlign: VerticalAlign.CENTER,
    margins: { top: 65, bottom: 65, left: 100, right: 100 },
    borders: CELL_BORDERS,
    children: [
      new Paragraph({
        alignment: options?.align ?? AlignmentType.LEFT,
        children: [
          new TextRun({
            text: text || '—',
            bold: Boolean(options?.bold),
            size: options?.size ?? 18,
            color: options?.color ?? TEXT_DARK,
            font: options?.font ?? 'Calibri',
          }),
        ],
      }),
    ],
  });
}

function kvRow(label1: string, val1: string, label2: string, val2: string, shaded = false): TableRow {
  const fill = shaded ? ZEBRA : undefined;
  return new TableRow({
    children: [
      bodyCell(label1, 22, { bold: true, fill: NAVY_TINT, color: NAVY, size: 17 }),
      bodyCell(val1, 28, { fill, size: 17 }),
      bodyCell(label2, 22, { bold: true, fill: NAVY_TINT, color: NAVY, size: 17 }),
      bodyCell(val2, 28, { fill, size: 17 }),
    ],
  });
}

function buildCoordTable(
  headers: [string, string, string],
  vertices: Array<{ id: string; este: number; norte: number }>,
): Table {
  const rows: TableRow[] = [
    new TableRow({
      tableHeader: true,
      children: [
        headerCell(headers[0], 24, AlignmentType.CENTER),
        headerCell(headers[1], 38, AlignmentType.RIGHT),
        headerCell(headers[2], 38, AlignmentType.RIGHT),
      ],
    }),
    ...vertices.map(
      (v, idx) =>
        new TableRow({
          children: [
            bodyCell(v.id, 24, { bold: true, align: AlignmentType.CENTER, fill: idx % 2 === 1 ? ZEBRA : undefined, font: 'Consolas', size: 18 }),
            bodyCell(fmt3(v.este), 38, { align: AlignmentType.RIGHT, fill: idx % 2 === 1 ? ZEBRA : undefined, font: 'Consolas', size: 18 }),
            bodyCell(fmt3(v.norte), 38, { align: AlignmentType.RIGHT, fill: idx % 2 === 1 ? ZEBRA : undefined, font: 'Consolas', size: 18 }),
          ],
        }),
    ),
  ];

  return new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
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

  const identTable = new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    rows: [
      kvRow('Denominación / Parcela', inmueble.denominacion, 'Código Catastral (SUNAC)', inmueble.codigoCatastral || 'En trámite', false),
      kvRow('Propietario / Solicitante', inmueble.propietario || '—', 'Cédula / RIF', inmueble.cedulaRif || '—', true),
      kvRow('Ubicación', ubicacionCompleta || '—', 'Cabida Documental', `${fmt2(inmueble.cabidaDocumentalM2)} m² (${fmt4(inmueble.cabidaDocumentalM2 / 10000)} ha)`, false),
      kvRow('Oficina de Registro', inmueble.oficinaRegistro || '—', 'Fecha Protocolización', inmueble.fechaRegistro || '—', true),
      kvRow('N° / Folio / Protocolo', `N° ${inmueble.numeroRegistro || '—'} · Fol. ${inmueble.folio || '—'} · Prot. ${inmueble.protocolo || '—'}`, 'Tomo / Matrícula', `Tomo ${inmueble.tomo || '—'} · Mat. ${inmueble.matricula || '—'}`, false),
    ],
  });

  const tabla1 = buildCoordTable(
    ['Vértice', 'Este Documental (m)', 'Norte Documental (m)'],
    geodesia.verticesOriginales,
  );

  const tabla2 = buildCoordTable(
    ['Vértice', `Este REGVEN Z${geodesia.huso}N (m)`, `Norte REGVEN Z${geodesia.huso}N (m)`],
    geodesia.verticesRegven,
  );

  const linderosTable = new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    rows: [
      new TableRow({
        tableHeader: true,
        children: [
          headerCell('Orient.', 11, AlignmentType.CENTER),
          headerCell('Tramo', 14, AlignmentType.CENTER),
          headerCell('Dist. (m)', 12, AlignmentType.RIGHT),
          headerCell('Azimut', 15, AlignmentType.CENTER),
          headerCell('Rumbo', 18, AlignmentType.CENTER),
          headerCell('Colindante Actual', 30, AlignmentType.LEFT),
        ],
      }),
      ...geodesia.linderos.map(
        (l, idx) =>
          new TableRow({
            children: [
              bodyCell(l.orientacion, 11, { bold: true, align: AlignmentType.CENTER, fill: idx % 2 === 1 ? ZEBRA : undefined, color: NAVY, size: 16 }),
              bodyCell(l.label, 14, { bold: true, align: AlignmentType.CENTER, fill: idx % 2 === 1 ? ZEBRA : undefined, font: 'Consolas', size: 16 }),
              bodyCell(fmt2(l.distanciaM), 12, { align: AlignmentType.RIGHT, fill: idx % 2 === 1 ? ZEBRA : undefined, font: 'Consolas', size: 16 }),
              bodyCell(l.azimutDMS, 15, { align: AlignmentType.CENTER, fill: idx % 2 === 1 ? ZEBRA : undefined, font: 'Consolas', size: 16 }),
              bodyCell(l.rumbo, 18, { align: AlignmentType.CENTER, fill: idx % 2 === 1 ? ZEBRA : undefined, font: 'Consolas', size: 16 }),
              bodyCell(l.colindante, 30, { fill: idx % 2 === 1 ? ZEBRA : undefined, size: 16 }),
            ],
          }),
      ),
    ],
  });

  const b = geodesia.balance;
  const balanceTable = new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    rows: [
      new TableRow({
        tableHeader: true,
        children: [
          headerCell('Concepto Métrico', 42),
          headerCell('Superficie (m²)', 20, AlignmentType.RIGHT),
          headerCell('Equivalente (ha)', 18, AlignmentType.RIGHT),
          headerCell('Observación / Tolerancia', 20, AlignmentType.CENTER),
        ],
      }),
      new TableRow({
        children: [
          bodyCell('Superficie según Documento Protocolizado', 42, { bold: true }),
          bodyCell(fmt2(b.areaDocumentalM2), 20, { align: AlignmentType.RIGHT, font: 'Consolas' }),
          bodyCell(fmt4(b.areaDocumentalHa), 18, { align: AlignmentType.RIGHT, font: 'Consolas' }),
          bodyCell('Base registral', 20, { align: AlignmentType.CENTER }),
        ],
      }),
      new TableRow({
        children: [
          bodyCell(`Superficie Gráfica Poligonal REGVEN (${geodesia.epsgRegven})`, 42, { bold: true, fill: ZEBRA }),
          bodyCell(fmt2(b.areaGraficaM2), 20, { align: AlignmentType.RIGHT, fill: ZEBRA, font: 'Consolas' }),
          bodyCell(fmt4(b.areaGraficaHa), 18, { align: AlignmentType.RIGHT, fill: ZEBRA, font: 'Consolas' }),
          bodyCell(`Perímetro: ${fmt2(b.perimetroM)} m`, 20, { align: AlignmentType.CENTER, fill: ZEBRA }),
        ],
      }),
      new TableRow({
        children: [
          bodyCell('Diferencia de Cabida (Gráfica − Documental)', 42, { bold: true, fill: NAVY_TINT, color: NAVY }),
          bodyCell(`${signoDiff}${fmt2(b.diferenciaM2)} m²`, 20, { bold: true, align: AlignmentType.RIGHT, fill: NAVY_TINT, font: 'Consolas', color: NAVY }),
          bodyCell(`${signoDiff}${fmt2(b.diferenciaPct)} %`, 18, { bold: true, align: AlignmentType.RIGHT, fill: NAVY_TINT, font: 'Consolas', color: NAVY }),
          bodyCell(b.toleranciaLabel, 20, { bold: true, align: AlignmentType.CENTER, fill: NAVY_TINT, color: NAVY }),
        ],
      }),
    ],
  });

  const signBorders = { top: NO_BORDER, bottom: NO_BORDER, left: NO_BORDER, right: NO_BORDER };
  const signaturesTable = new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    rows: [
      new TableRow({
        children: [
          new TableCell({
            width: { size: 48, type: WidthType.PERCENTAGE },
            borders: signBorders,
            margins: { top: 240, bottom: 60, left: 100, right: 100 },
            children: [
              new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: '________________________________________', size: 18, color: TEXT_DARK, font: 'Calibri' })] }),
              new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: encabezado.directorNombre || 'Director(a) de Catastro Municipal', bold: true, size: 19, color: NAVY, font: 'Calibri' })] }),
              new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: encabezado.directorCargo, size: 17, color: TEXT_MUTED, font: 'Calibri' })] }),
              new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: encabezado.alcaldia, size: 16, color: TEXT_MUTED, font: 'Calibri' })] }),
            ],
          }),
          new TableCell({
            width: { size: 4, type: WidthType.PERCENTAGE },
            borders: signBorders,
            children: [new Paragraph({ text: '' })],
          }),
          new TableCell({
            width: { size: 48, type: WidthType.PERCENTAGE },
            borders: signBorders,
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

          sectionTitle('II. TABLA 1 — COORDENADAS ORIGINALES / DOCUMENTALES'),
          new Paragraph({
            spacing: { after: 80 },
            children: [
              new TextRun({
                text:
                  geodesia.metodoOrigen === 'documental'
                    ? 'Coordenadas de origen documentales registradas en el levantamiento / antecedente cartográfico:'
                    : geodesia.metodoOrigen === 'rigida02_inversa'
                      ? 'Coordenadas documentales estimadas por transformación inversa local RIGIDA02 (PSAD-56 / La Canoa):'
                      : geodesia.metodoOrigen === 'importado'
                        ? 'Coordenadas originales importadas manualmente para confrontación documental:'
                        : 'Coordenadas documentales calculadas por transformación inversa Badekas-Molodensky (PATVEN-98 · PSAD-56):',
                italics: true,
                size: 17,
                color: TEXT_MUTED,
                font: 'Calibri',
              }),
            ],
          }),
          tabla1,

          sectionTitle(`III. TABLA 2 — COORDENADAS CORREGIDAS / ACTUALIZADAS EN REGVEN (ZONA ${geodesia.huso}N)`),
          new Paragraph({
            spacing: { after: 80 },
            children: [
              new TextRun({
                text: `Coordenadas geodésicas oficiales vinculadas al marco SIRGAS-REGVEN (${geodesia.epsgRegven}), elipsoide GRS80, redondeadas al milímetro:`,
                italics: true,
                size: 17,
                color: TEXT_MUTED,
                font: 'Calibri',
              }),
            ],
          }),
          tabla2,

          sectionTitle('IV. CÁLCULO DE LINDEROS, MEDIDAS Y COLINDANCIAS (SENTIDO HORARIO)'),
          linderosTable,
          new Paragraph({ spacing: { before: 100, after: 40 }, children: [new TextRun({ text: 'Descripción literal por orientación cardinal:', bold: true, size: 18, color: NAVY, font: 'Calibri' })] }),
          ...buildCardinalNarrative(data),

          sectionTitle('V. BALANCE DE CABIDA (SUPERFICIE GAUSS / SHOELACE Y PERÍMETRO)'),
          balanceTable,

          sectionTitle('VI. OBSERVACIONES TÉCNICAS Y CLÁUSULA LEGAL PARA SAREN'),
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
