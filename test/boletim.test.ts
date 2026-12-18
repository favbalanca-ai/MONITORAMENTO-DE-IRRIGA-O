import { test } from "node:test";
import assert from "node:assert/strict";
import { validarBoletim, veranicoBoletim, juntarBoletim, montarLongoPrazoComBoletim, resumoBoletim, MODELO_BOLETIM } from "../src/motor/boletim.ts";
import type { DiaPrevisao, DiaSazonal } from "../src/motor/previsao.ts";

const dia = (k: number) => new Date(Date.UTC(2026, 11, 18) + k * 86_400_000).toISOString().slice(0, 10);
/** 45 dias no desenho do boletim de 18/12: chove 18 e 19, seca de 20/12 a 06/01 (18 dias), chuva forte em janeiro. */
const dias = Array.from({ length: 45 }, (_, k) => ({ data: dia(k), chuvaMm: k < 2 ? 7 - 6 * k : k < 20 ? (k === 10 ? 0.4 : 0) : 8 + (k % 5) * 3, tmin: 21, tmax: k < 20 ? 36 : 29 }));
const importado = "2026-12-18T20:10";

test("validar: limpa, ordena e recusa o que não é número", () => {
  const b = validarBoletim({ fonte: "Rural Clima RC-Model", cidade: " Chapada Gaucha - MG ", rodada: "2026-12-18", dias: [dias[1], dias[0], { ...dias[0], chuvaMm: "7.25" }] }, importado);
  assert.equal(b.cidade, "Chapada Gaucha - MG");
  assert.deepEqual(b.dias.map((d) => d.data), [dia(0), dia(1)]);
  assert.equal(b.dias[0]!.chuvaMm, 7.3);   // o último valor do mesmo dia vale, arredondado
  assert.throws(() => validarBoletim({ cidade: "X", rodada: "18/12/2026", dias }, importado), /data da rodada/);
  assert.throws(() => validarBoletim({ cidade: "X", rodada: "2026-12-18", dias: [{ data: "2026-12-18", chuvaMm: -1 }] }, importado), /Chuva inválida/);
  assert.throws(() => validarBoletim({ cidade: "X", rodada: "2026-12-18", dias: [{ data: "2026-12-18", chuvaMm: 2, tmax: 80 }] }, importado), /Temperatura inválida/);
  assert.throws(() => validarBoletim({ cidade: "", rodada: "2026-12-18", dias }, importado), /cidade/);
});

test("veranico: a maior sequência sem chuva a partir de hoje (0,4 mm ainda é seco)", () => {
  const v = veranicoBoletim(dias, "2026-12-18")!;
  assert.deepEqual(v, { dias: 18, de: "2026-12-20", ate: "2027-01-06", emCurso: false });
  // olhando de dentro do veranico: só o que falta, e "em curso"
  assert.deepEqual(veranicoBoletim(dias, "2026-12-25"), { dias: 13, de: "2026-12-25", ate: "2027-01-06", emCurso: true });
  assert.equal(veranicoBoletim(dias, "2027-01-07"), null);   // janeiro chuvoso: nada com 7 dias
  assert.equal(veranicoBoletim(dias, "2026-12-18", 19), null);
});

test("juntar: o boletim entra como mais um modelo e a faixa é refeita; reenviar não duplica", () => {
  const prev: DiaPrevisao[] = [
    { data: dia(1), chuvaMm: 3, probPct: 60, tmin: 20, tmax: 33, modelos: [{ nome: "ECMWF", chuvaMm: 4, tmax: 33, tmin: 20 }, { nome: "GFS", chuvaMm: 0, tmax: 34, tmin: 21 }] },
    { data: dia(60), chuvaMm: 1, probPct: 10, tmin: 20, tmax: 33, modelos: [{ nome: "ECMWF", chuvaMm: 1, tmax: 33, tmin: 20 }, { nome: MODELO_BOLETIM, chuvaMm: 9, tmax: 30, tmin: 20 }] },
  ];
  const j = juntarBoletim(juntarBoletim(prev, dias), dias);
  assert.deepEqual(j[0]!.modelos!.map((m) => m.nome), ["ECMWF", "GFS", MODELO_BOLETIM]);
  assert.equal(j[0]!.modelos![2]!.chuvaMm, 1);
  assert.equal(j[0]!.faixaChuva!.modelos, 3);
  assert.equal(j[0]!.faixaChuva!.comChuva, 2);   // ECMWF 4 mm e o boletim 1 mm
  // dia fora do boletim: o "RC-Model" velho sai
  assert.deepEqual(j[1]!.modelos!.map((m) => m.nome), ["ECMWF"]);
  assert.equal(juntarBoletim(prev, []), prev);
});

test("60 dias: modelos até onde vão, depois o boletim, depois o sazonal", () => {
  const modelos: DiaPrevisao[] = Array.from({ length: 14 }, (_, k) => ({ data: dia(k + 1), chuvaMm: 2, probPct: 40, tmin: 20, tmax: 30 }));
  const sazonal: DiaSazonal[] = Array.from({ length: 61 }, (_, k) => ({ data: dia(k + 1), chuvaMm: 5, tmax: 31, tmin: 21, radiacaoMJ: 20, membros: 4 }));
  const l = montarLongoPrazoComBoletim(modelos, sazonal, dias, "2026-12-18", 60);
  assert.equal(l.length, 60);
  assert.deepEqual([l[0]!.fonte, l[13]!.fonte, l[14]!.fonte, l[43]!.fonte, l[44]!.fonte, l[59]!.fonte], ["modelos", "modelos", "boletim", "boletim", "sazonal", "sazonal"]);
  assert.equal(l[14]!.chuvaMm, dias[15]!.chuvaMm);
  assert.equal(l[14]!.probPct, null);
  // sem boletim é a série de sempre
  assert.deepEqual(montarLongoPrazoComBoletim(modelos, sazonal, null, "2026-12-18", 60).map((d) => d.fonte).filter((f) => f === "boletim"), []);
});

test("resumo: chuva daqui pra frente, 15 dias, veranico e boletim velho", () => {
  const b = validarBoletim({ cidade: "Chapada Gaucha - MG", rodada: "2026-12-18", dias }, importado);
  const r = resumoBoletim(b, "2026-12-18");
  assert.equal(r.diasRestantes, 45);
  assert.equal(r.ate, dia(44));
  assert.equal(r.chuva15Mm, 8.4);   // 7 + 1 (18 e 19) + 0,4
  assert.equal(r.veranico!.dias, 18);
  assert.equal(r.velho, false);
  const r2 = resumoBoletim(b, "2026-12-28");
  assert.equal(r2.diasRestantes, 35);
  assert.equal(r2.velho, true);
  assert.equal(r2.idadeDias, 10);
});
