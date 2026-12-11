import { test } from "node:test";
import assert from "node:assert/strict";
import { capacidade, vazaoM3h, horasNaPonta as horasNaPontaFn, laminaDoPercentimetro as laminaFn, recomendar, type Equipamento } from "../src/motor/index.ts";

// Valores de exemplo, não são os dados de placa do pivô.
const EQ: Equipamento = {
  raioM: 400, anguloGraus: 360, vazaoM3h: 200, velocidadeUltimaTorreMMin: 3,
  percentimetroMinPct: 10, eficienciaPct: 85, potenciaKw: 55, tarifaRsKwh: 0.5,
};
const perto = (a: number, b: number, tol = 1e-2) => assert.ok(Math.abs(a - b) < tol, `${a} ≈ ${b}`);

test("capacidade do pivô: área, volta a 100%, lâmina a 100% e máxima", () => {
  const c = capacidade(EQ);
  perto(c.areaHa, 50.27);
  perto(c.t100h, 13.96);
  perto(c.lamina100Mm, 5.56);
  perto(c.laminaMaxMm, 55.56);
  perto(capacidade({ ...EQ, anguloGraus: 180 }).lamina100Mm, c.lamina100Mm); // meia volta, mesma lâmina
});

test("recomendação para 20 mm de déficit com 85% de eficiência: 23,5 mm brutos não cabem em 36 h → 2 voltas", () => {
  const r = recomendar(EQ, 20);
  assert.equal(r.voltas, 2);
  perto(r.laminaBrutaMm, 11.76);
  perto(r.percentimetroPct, 47.2, 0.05);
  perto(r.tempoVoltaH, 29.6, 0.05);
  perto(r.energiaKwh, 55 * r.tempoVoltaH, 1e-9);
  perto(r.custoRs, r.energiaKwh * 0.5, 1e-9);
  assert.equal(r.limitadoPelaLaminaMax, true);
  // com volta máxima de 72 h cabe numa volta só, como antes
  const uma = recomendar({ ...EQ, voltaMaxH: 72 }, 20);
  assert.equal(uma.voltas, 1);
  perto(uma.laminaBrutaMm, 23.53);
  perto(uma.percentimetroPct, 23.6, 0.05);
  perto(uma.tempoVoltaH, 59.1, 0.05);
  assert.equal(uma.limitadoPelaLaminaMax, false);
});

test("déficit pequeno fica no percentímetro 100%; déficit enorme trava no mínimo", () => {
  const pequeno = recomendar(EQ, 1);
  assert.equal(pequeno.percentimetroPct, 100);
  perto(pequeno.tempoVoltaH, pequeno.t100h, 1e-9);
  // 100 mm líquidos = 117,6 brutos: não cabe em 36 h (a volta a 100 % leva 14 h → 14,3 mm por volta): vira plano de 9 voltas
  const enorme = recomendar(EQ, 100);
  assert.equal(enorme.limitadoPelaLaminaMax, true);
  assert.equal(enorme.voltas, 9);
  perto(enorme.laminaBrutaMm * enorme.voltas, 117.65, 0.05);
  assert.ok(enorme.tempoVoltaH <= 36 + 1e-6 && enorme.tempoVoltaH > 30, String(enorme.tempoVoltaH));
  perto(enorme.tempoTotalH, enorme.tempoVoltaH * 9, 1e-6);
  perto(enorme.custoTotalRs, enorme.custoRs * 9, 1e-6);
  perto(enorme.capacidadeDiaMm, (5.56 / 13.96) * 24, 0.02);
  assert.equal(enorme.saldoDiaMm, null);
  perto(enorme.diasParaRepor!, 100 / enorme.capacidadeDiaLiquidaMm, 1e-6);
  // com o consumo do dia: sobra = capacidade líquida − ETc; consumo maior que a capacidade → não vence
  const vence = recomendar(EQ, 100, undefined, 3);
  perto(vence.saldoDiaMm!, vence.capacidadeDiaLiquidaMm - 3, 1e-9);
  perto(vence.diasParaRepor!, 100 / vence.saldoDiaMm!, 1e-6);
  assert.equal(recomendar(EQ, 100, undefined, 9).diasParaRepor, null);
  // volta máxima própria do pivô: 72 h → cabe mais por volta, menos voltas
  assert.ok(recomendar({ ...EQ, voltaMaxH: 72 }, 100).voltas < 9);
});

test("horário de ponta: hora de ligar, horas na ponta e custo nas duas tarifas", () => {
  const { horasNaPonta, laminaDoPercentimetro } = await_();
  assert.equal(horasNaPonta(21, 10), 0);          // 21h → 7h: fora da ponta
  assert.equal(horasNaPonta(18, 2), 2);           // começa na ponta
  assert.equal(horasNaPonta(17, 2), 1);           // 17h–19h: 1 h na ponta
  assert.equal(horasNaPonta(21, 24), 3);          // volta de 24 h: pega a ponta do dia seguinte inteira
  assert.equal(horasNaPonta(21, 50), 6);          // dois dias de ponta
  const r = recomendar({ ...EQ, tarifaPontaRsKwh: 2.5 }, 20);
  assert.ok(r.ponta);
  assert.equal(r.ponta!.inicioSugerido, "21:00");
  assert.equal(r.ponta!.horasNaPonta, Math.max(0, r.tempoVoltaH - 21) > 0 ? horasNaPonta(21, r.tempoVoltaH) : 0);
  assert.ok(r.ponta!.custoPiorRs > r.custoRs);
  assert.ok(Math.abs(r.ponta!.custoPiorRs - r.custoRs - 3 * EQ.potenciaKw * (2.5 - 0.5)) < 1e-6 || r.tempoVoltaH < 3);
  assert.equal(recomendar(EQ, 20).ponta, undefined);
  // percentímetro → lâmina
  const l = laminaDoPercentimetro(EQ, 50);
  perto(l.brutaMm, 11.11);
  perto(l.liquidaMm, 9.44);
});
function await_() { return { horasNaPonta: horasNaPontaFn, laminaDoPercentimetro: laminaFn }; }

test("dados da placa (lâmina a 100% e tempo da volta) valem sobre a conta por vazão e velocidade", () => {
  const c = capacidade(EQ);
  // só a placa, sem vazão nem velocidade: usa o que a placa diz
  const placa = capacidade({ raioM: 400, anguloGraus: 360, lamina100Mm: 6, tempoVolta100H: 14, percentimetroMinPct: 10, eficienciaPct: 85, potenciaKw: 55, tarifaRsKwh: 0.5 });
  perto(placa.lamina100Mm, 6);
  perto(placa.t100h, 14);
  perto(placa.laminaMaxMm, 60);
  perto(placa.areaHa, c.areaHa);
  // os dois preenchidos: a placa manda
  const mista = capacidade({ ...EQ, lamina100Mm: 6, tempoVolta100H: 14 });
  perto(mista.lamina100Mm, 6); perto(mista.t100h, 14);
  // vazão implícita da placa: 6 mm × 50,27 ha × 10 / 14 h ≈ 215 m³/h
  perto(vazaoM3h({ raioM: 400, anguloGraus: 360, lamina100Mm: 6, tempoVolta100H: 14, percentimetroMinPct: 10, eficienciaPct: 85, potenciaKw: 55, tarifaRsKwh: 0.5 }), 215.4, 0.5);
  perto(vazaoM3h(EQ), 200);
});
