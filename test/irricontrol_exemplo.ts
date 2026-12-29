/**
 * Monta um "Resumo de Operações" da Irricontrol de mentira, com a mesma estrutura do Excel real
 * (abas Painel, Consumo, Consumo Irrigado, Ângulos e Infos; texto como inlineStr), para os testes.
 */
import { zipar } from "./apps_script/zip.ts";

export interface VoltaExemplo {
  inicio: string;   // "10/10/2026, 21:30:37"
  fim: string;
  a0: number;
  a1: number;
  horas: number;
  lamina: number;
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const col = (i: number) => String.fromCharCode(65 + i);
const celula = (r: number, c: number, v: string | number) =>
  typeof v === "number" ? `<c r="${col(c)}${r}" t="n"><v>${v}</v></c>` : `<c r="${col(c)}${r}" t="inlineStr"><is><t>${esc(v)}</t></is></c>`;
const planilha = (linhas: (string | number)[][]) =>
  `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${linhas
    .map((l, i) => `<row r="${i + 1}">${l.map((v, j) => (v === "" ? "" : celula(i + 1, j, v))).join("")}</row>`)
    .join("")}</sheetData></worksheet>`;

/** Voltas parecidas com as do Pivô 120 em dezembro (noites de 8 h cobrindo ~200°) e alguns ajustes. */
export const VOLTAS_EXEMPLO: VoltaExemplo[] = [
  { inicio: "01/12/2026, 21:32:59", fim: "02/12/2026, 05:57:59", a0: 24.8, a1: 224, horas: 8.3836, lamina: 5.5448 },
  { inicio: "02/12/2026, 21:32:47", fim: "03/12/2026, 05:58:47", a0: 225.4, a1: 64.9, horas: 8.4036, lamina: 5.5448 },
  // ajuste de 23 min com o ângulo final um pouco antes do inicial (vira 355°): não é irrigação
  { inicio: "03/12/2026, 09:19:06", fim: "03/12/2026, 09:42:06", a0: 196, a1: 191.1, horas: 0.3833, lamina: 10.0815 },
  { inicio: "03/12/2026, 21:32:24", fim: "04/12/2026, 05:58:24", a0: 65.8, a1: 204.1, horas: 8.41, lamina: 8.0652 },
  // duas voltas no mesmo dia do balanço (termina de tarde e outra termina depois das 18h → dia seguinte)
  { inicio: "04/12/2026, 13:00:00", fim: "04/12/2026, 17:28:00", a0: 140, a1: 82.9, horas: 4.4667, lamina: 10.0815 },
  { inicio: "04/12/2026, 21:33:21", fim: "04/12/2026, 23:58:21", a0: 205.3, a1: 260, horas: 2.4, lamina: 8.0652 },
];

export function xlsxIrricontrol(fazenda: string, pivo: string, voltas: VoltaExemplo[] = VOLTAS_EXEMPLO, periodo = "01/10/2026, 00:00:00 - 29/12/2026, 17:02:59"): Buffer {
  const cab = ["", "Início", "Fim", "Ângulo inicial", "Ângulo final", "HP \n(Ponta)", "HFP \n(Fora-Ponta)", "HR \n(Reduzido)", "Total (horas)", "Lâmina"];
  const linhas = voltas.map((v, i) => [i, v.inicio, v.fim, v.a0, v.a1, 0, 0, v.horas, v.horas, v.lamina]);
  const sheets = [
    ["Painel", planilha([["VISÃO GERAL"], ["Resumo de Operações"]])],
    ["Consumo", planilha([cab, ...linhas, [99, "09/10/2026, 08:41:52", "09/10/2026, 09:35:52", 272.3, 252, 0, 0.9, 0, 0.9, 0]])],
    ["Consumo Irrigado", planilha([cab, ...linhas])],
    ["Ângulos", planilha([["", "Ângulo", "Lâmina Total"], [0, 0, 17.1]])],
    ["Infos", planilha([[fazenda, pivo, "Período:", periodo], ["Âng. Inicial:", 0, "", "Potência (kW):", 250], ["Âng. Final:", 359, "", "Vazão (m³/h):", 447.92]])],
  ] as const;
  const workbook = `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheets
    .map(([n], i) => `<sheet name="${esc(n)}" sheetId="${i + 1}" state="visible" r:id="rId${i + 1}"/>`).join("")}</sheets></workbook>`;
  const rels = `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets
    .map((_s, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join("")}</Relationships>`;
  return zipar([
    { nome: "[Content_Types].xml", dados: "<Types/>" },
    { nome: "xl/workbook.xml", dados: workbook },
    { nome: "xl/_rels/workbook.xml.rels", dados: rels },
    ...sheets.map(([, xml], i) => ({ nome: `xl/worksheets/sheet${i + 1}.xml`, dados: xml })),
  ]);
}
