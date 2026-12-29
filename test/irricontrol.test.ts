import { test } from "node:test";
import assert from "node:assert/strict";
import { deszipar, zipar } from "./apps_script/zip.ts";
import { VOLTAS_EXEMPLO, xlsxIrricontrol } from "./irricontrol_exemplo.ts";
import {
  chavePivoIrricontrol, dataHoraIrricontrol, diaDaVolta, grausDaVolta, grausPercorridos, idIrrigacaoIrricontrol,
  irrigacoesPorDia, lerResumoIrricontrol, linhasDaPlanilha, type ArquivoZip,
} from "../src/coletor/irricontrol.ts";

const arquivos = (zip: Buffer): ArquivoZip[] => deszipar(zip).map((e) => ({ nome: e.nome, texto: e.dados.toString("utf8") }));

test("zip de teste: zipa e deszipa de volta", () => {
  const z = zipar([{ nome: "a/b.xml", dados: "<x>é</x>" }, { nome: "c.txt", dados: Buffer.from("abc") }]);
  assert.deepEqual(deszipar(z).map((e) => [e.nome, e.dados.toString("utf8")]), [["a/b.xml", "<x>é</x>"], ["c.txt", "abc"]]);
});

test("lê fazenda, pivô, período e as voltas do Excel da Irricontrol", () => {
  const r = lerResumoIrricontrol(arquivos(xlsxIrricontrol("Fazenda Exemplo", "Pivô 120")));
  assert.equal(r.fazenda, "Fazenda Exemplo");
  assert.equal(r.pivo, "Pivô 120");
  assert.match(r.periodo, /^01\/10\/2026/);
  assert.equal(r.voltas.length, VOLTAS_EXEMPLO.length);
  assert.deepEqual(r.voltas[0], { inicio: "2026-12-01T21:32:59", fim: "2026-12-02T05:57:59", anguloIni: 24.8, anguloFim: 224, horas: 8.3836, laminaMm: 5.5448 });
});

test("planilha com sharedStrings e células vazias também é lida", () => {
  const xml = '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="n"><v>2.5</v></c><c r="D1" s="3"/></row><row r="2"><c r="B2" t="str"><v>x &amp; y</v></c></row></sheetData></worksheet>';
  assert.deepEqual(linhasDaPlanilha(xml, ["Início"]), [["Início", "", 2.5, ""], ["", "x & y"]]);
});

test("arquivo que não é o Resumo de Operações dá erro claro", () => {
  const z = zipar([{ nome: "xl/workbook.xml", dados: '<workbook><sheets><sheet name="Plan1" r:id="rId1"/></sheets></workbook>' },
    { nome: "xl/_rels/workbook.xml.rels", dados: '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>' },
    { nome: "xl/worksheets/sheet1.xml", dados: "<worksheet><sheetData/></worksheet>" }]);
  assert.throws(() => lerResumoIrricontrol(arquivos(z)), /Consumo Irrigado/);
  assert.throws(() => lerResumoIrricontrol([{ nome: "x.txt", texto: "oi" }]), /não é uma planilha Excel/);
});

test("data e hora no formato da Irricontrol", () => {
  assert.equal(dataHoraIrricontrol("10/10/2026, 21:30:37"), "2026-10-10T21:30:37");
  assert.equal(dataHoraIrricontrol("3/1/2026 7:05"), "2026-01-03T07:05:00");
  assert.equal(dataHoraIrricontrol("ontem"), null);
});

test("graus percorridos contam no sentido de avanço, passando pelo zero", () => {
  assert.equal(Math.round(grausPercorridos({ anguloIni: 273.9, anguloFim: 163.7 }) * 10) / 10, 249.8);
  assert.equal(Math.round(grausPercorridos({ anguloIni: 24.8, anguloFim: 224 }) * 10) / 10, 199.2);
  assert.equal(grausPercorridos({ anguloIni: 10, anguloFim: 10 }), 0);
});

test("sentido do giro: frente quando a velocidade é plausível, senão ré; impossível nos dois = ajuste", () => {
  const v = (a0: number, a1: number, horas: number) => ({ inicio: "", fim: "", anguloIni: a0, anguloFim: a1, horas, laminaMm: 10 });
  assert.equal(Math.round(grausDaVolta(v(24.8, 224, 8.38))! * 10) / 10, 199.2);          // noite normal, para a frente
  assert.equal(Math.round(grausDaVolta(v(140, 82.9, 4.47))! * 10) / 10, 57.1);           // 303° em 4,5 h é impossível: andou 57° de ré
  assert.equal(Math.round(grausDaVolta(v(196, 191.1, 0.38))! * 10) / 10, 4.9);           // ajuste de 23 min: 4,9° de ré
  assert.ok(grausDaVolta(v(82.7, 82.1, 0.1))! < 1);
  assert.equal(grausDaVolta(v(0, 180, 0.5)), null);                                       // 180° em meia hora: nem frente nem ré
  assert.equal(grausDaVolta(v(0, 180, 0.5), 400), 180);                                   // limite maior (cadastro): vale
  assert.equal(grausDaVolta(v(0, 10, 0)), null);
});

test("volta entra no dia em que termina; depois das 18h vai para o dia seguinte", () => {
  assert.equal(diaDaVolta("2026-12-02T05:57:59"), "2026-12-02");
  assert.equal(diaDaVolta("2026-12-04T17:28:00"), "2026-12-04");
  assert.equal(diaDaVolta("2026-12-04T18:00:00"), "2026-12-05");
  assert.equal(diaDaVolta("2026-12-31T23:58:21"), "2027-01-01");
});

test("irrigação do dia = lâmina × fração do círculo, somando as voltas, com a eficiência", () => {
  const r = lerResumoIrricontrol(arquivos(xlsxIrricontrol("F", "Pivô 120")));
  const dias = irrigacoesPorDia(r.voltas, { eficienciaPct: 85 });
  assert.deepEqual(dias.map((d) => d.data), ["2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05"]);
  // 02/12: 199,2° de 360 × 5,5448 = 3,07 mm brutos → 2,6 líquidos
  assert.equal(dias[0]!.brutaMm, 3.1);
  assert.equal(dias[0]!.liquidaMm, 2.6);
  assert.equal(dias[0]!.voltas, 1);
  // 03/12: a volta da noite (199,5° × 5,5448 = 3,07) + o ajuste de 23 min (4,9° de ré × 10,08 = 0,14)
  assert.equal(dias[1]!.voltas, 2);
  assert.equal(dias[1]!.brutaMm, 3.2);
  // 04/12: noite (138,3° × 8,0652 = 3,10) + tarde de ré (57,1° × 10,0815 = 1,60) = 4,7 brutos
  assert.equal(dias[2]!.voltas, 2);
  assert.equal(dias[2]!.brutaMm, 4.7);
  assert.equal(dias[2]!.liquidaMm, 4);
  // 05/12: a volta que terminou 23:58 de 04/12 → 54,7° × 8,0652 = 1,2 brutos
  assert.equal(dias[3]!.brutaMm, 1.2);
  assert.equal(dias[3]!.grausPercorridos, 55);
});

test("pivô setorial: a fração é do ângulo cadastrado; sem eficiência = 100%", () => {
  const voltas = [{ inicio: "2026-12-01T21:00:00", fim: "2026-12-02T05:00:00", anguloIni: 0, anguloFim: 90, horas: 8, laminaMm: 10 }];
  assert.equal(irrigacoesPorDia(voltas)[0]!.brutaMm, 2.5);
  assert.equal(irrigacoesPorDia(voltas, { anguloPivoGraus: 180 })[0]!.brutaMm, 5);
  assert.equal(irrigacoesPorDia(voltas, { anguloPivoGraus: 180 })[0]!.liquidaMm, 5);
  // pivô rápido (volta a 100% em 4 h): 90° em 1 h é para a frente, não ré
  const rapida = [{ ...voltas[0]!, horas: 1 }];
  assert.equal(irrigacoesPorDia(rapida).length, 0);                                       // 60°/h padrão: 90°/h não cabe nem de ré → ajuste
  assert.equal(irrigacoesPorDia(rapida, { tempoVolta100H: 4 })[0]!.brutaMm, 2.5);
  // lâmina zero (volta a seco) não entra
  assert.equal(irrigacoesPorDia([{ ...voltas[0]!, laminaMm: 0 }]).length, 0);
});

test("nome do pivô casa entre Irricontrol e aba PIVOS; id é um por pivô e dia", () => {
  for (const n of ["Pivô 120", "PIVO 120", "pivo-120", "P120", "Pivô  120 "]) assert.equal(chavePivoIrricontrol(n), "120", n);
  assert.equal(chavePivoIrricontrol("Pivô 2"), "2");
  assert.equal(chavePivoIrricontrol("Talhão Norte"), "talhaonorte");
  assert.equal(idIrrigacaoIrricontrol("Pivô 120", "2026-12-02"), "irc-120-20261202");
  assert.match(idIrrigacaoIrricontrol("Pivô 120", "2026-12-02"), /^[A-Za-z0-9_-]{1,40}$/);
});
