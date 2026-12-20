import { test } from "node:test";
import assert from "node:assert/strict";
import { simularBalanco, type DiaClima } from "../src/motor/index.ts";
import { DIAS_PIVO2, ESTACAO_EXEMPLO, PIVO2_EXEMPLO } from "./pivo2_exemplo.ts";

const base = { pivo: PIVO2_EXEMPLO, estacao: ESTACAO_EXEMPLO, dias: DIAS_PIVO2 };
const semIrrig = simularBalanco(base);

test("irrigação lançada desconta UMA vez do déficit (bug 1 da planilha)", () => {
  const com = simularBalanco({ ...base, irrigacoes: [{ data: "2026-01-29", mm: 10 }] });
  const i = com.findIndex((l) => l.data === "2026-01-29");
  assert.ok(Math.abs(semIrrig[i]!.deficit - 10 - com[i]!.deficit) < 1e-9);
  assert.equal(com[i]!.irrigacao, 10);
});

test("déficit tem piso em zero e volta a acumular depois da chuva (bug 2 da planilha)", () => {
  const chuva = semIrrig.find((l) => l.data === "2026-01-24")!;
  assert.equal(chuva.deficit, 0);
  assert.ok(semIrrig.find((l) => l.data === "2026-01-26")!.deficit > 0);
});

test("medição de umidade substitui o déficit do dia e o balanço segue dali", () => {
  const ajustado = simularBalanco({ ...base, ajustes: [{ data: "2026-02-01", umidadeRaizPct: 31 }] });
  const i = ajustado.findIndex((l) => l.data === "2026-02-01");
  assert.equal(ajustado[i]!.deficit, 5);
  assert.equal(ajustado[i]!.ajustado, true);
  const prox = ajustado[i + 1]!;
  assert.ok(Math.abs(prox.deficit - Math.max(0, 5 + prox.etc - prox.chuva)) < 1e-9);
});

test("medição que acha o solo bem mais úmido do que a conta registra a diferença e avisa (irrigação não lançada)", () => {
  const i = semIrrig.findIndex((l) => l.data === "2026-02-01");
  assert.equal(semIrrig[i]!.medicaoDiferencaMm, undefined);
  const umido = simularBalanco({ ...base, ajustes: [{ data: "2026-02-01", umidadeRaizPct: 31 }] })[i]!;
  assert.ok(Math.abs(umido.medicaoDiferencaMm! - (semIrrig[i]!.deficit - umido.deficit)) < 1e-9);
  assert.ok(umido.medicaoDiferencaMm! > 20);
  assert.ok(umido.alertas.some((a) => /Medição de umidade: o solo estava 20,?\.?9 mm mais úmido .*Provável irrigação ou chuva não lançada/.test(a)));
  const seco = simularBalanco({ ...base, ajustes: [{ data: "2026-02-01", umidadeRaizPct: 25 }] })[i]!;
  assert.ok(seco.medicaoDiferencaMm! < -9);
  assert.ok(seco.alertas.some((a) => /Medição de umidade: o solo estava 9\.1 mm mais seco/.test(a)));
  // diferença pequena (< 5 mm) não vira alerta
  const quase = simularBalanco({ ...base, ajustes: [{ data: "2026-02-01", umidadeRaizPct: 27.5 }] })[i]!;
  assert.ok(Math.abs(quase.medicaoDiferencaMm!) < 5);
  assert.ok(!quase.alertas.some((a) => /^Medição de umidade/.test(a)));
});

test("alertas de sensor: tensão, camada profunda e medição velha", () => {
  const r = simularBalanco({
    ...base,
    ajustes: [{ data: "2026-01-20", umidadeRaizPct: 30, umidadeProfundaPct: 33, tensaoKpa: -75 }],
  });
  assert.ok(r[0]!.alertas.some((a) => a.includes("percolação")));
  assert.ok(r[0]!.alertas.some((a) => a.includes("Tensiômetro")));
  assert.ok(r.at(-1)!.alertas.some((a) => a.includes("Última medição")));
  assert.ok(!r[15]!.alertas.some((a) => a.includes("Última medição")));
});

test("déficit acima da AFD gera alerta de estresse", () => {
  const seco: DiaClima[] = DIAS_PIVO2.map((d) => ({ ...d, chuva: 0 }));
  const r = simularBalanco({ ...base, dias: seco });
  const l = r.find((x) => x.deficit >= x.afdMm)!;
  assert.ok(l.alertas.some((a) => a.includes("AFD")));
});

test("com equipamento cadastrado, dia de IRRIGAR traz percentímetro e custo", () => {
  const pivo = {
    ...PIVO2_EXEMPLO,
    equipamento: {
      raioM: 400, anguloGraus: 360, vazaoM3h: 200, velocidadeUltimaTorreMMin: 3,
      percentimetroMinPct: 10, eficienciaPct: 85, potenciaKw: 55, tarifaRsKwh: 0.5,
    },
  };
  const r = simularBalanco({ ...base, pivo });
  const irrigar = r.find((l) => l.decisao === "IRRIGAR")!;
  assert.ok(irrigar.recomendacao && irrigar.recomendacao.percentimetroPct <= 100);
  assert.equal(r.find((l) => l.decisao === "NÃO IRRIGAR")!.recomendacao, undefined);
});

test("chuva abaixo do mínimo efetivo não entra no balanço (padrão 2 mm) e avisa", () => {
  // zera as outras chuvinhas da série para isolar o efeito de um dia só
  const dias = DIAS_PIVO2.map((d) => ({ ...d, chuva: d.data === "2026-01-29" ? 1.5 : d.chuva < 2 ? 0 : d.chuva }));
  const com2 = simularBalanco({ ...base, dias });
  const com0 = simularBalanco({ ...base, dias, chuvaMinimaMm: 0 });
  const i = com2.findIndex((l) => l.data === "2026-01-29");
  assert.equal(com2[i]!.chuva, 0);
  assert.equal(com0[i]!.chuva, 1.5);
  assert.ok(Math.abs(com2[i]!.deficit - com0[i]!.deficit - 1.5) < 1e-9);
  assert.ok(com2[i]!.alertas.some((a) => /1\.5 mm abaixo de 2 mm/.test(a)));
});

test("dia sem leituras usa a ET₀ do Open-Meteo em vez de travar em SEM DADOS", () => {
  const dias = DIAS_PIVO2.map((d) => (d.data === "2026-02-08" ? { ...d, n: 20, et0Externa: 4.2 } : d));
  const r = simularBalanco({ ...base, dias });
  const u = r[r.length - 1]!;
  assert.equal(u.et0, 4.2);
  assert.notEqual(u.decisao, "SEM DADOS");
  assert.ok(u.alertas.some((a) => /Open-Meteo \(4\.20 mm\)/.test(a)));
  const sem = simularBalanco({ ...base, dias: DIAS_PIVO2.map((d) => (d.data === "2026-02-08" ? { ...d, n: 20 } : d)) });
  assert.equal(sem[sem.length - 1]!.decisao, "SEM DADOS");
});

test("dia sem leituras: a chuva do balanço é só a da estação; o que o INMET mediu vira aviso", () => {
  const r = simularBalanco({ ...base, dias: DIAS_PIVO2.map((d) => (d.data === "2026-02-08" ? { ...d, n: 0, et0Externa: 4.2, chuva: 0, chuvaExterna: { mm: 12, fonte: "INMET" } } : d)) });
  const semAviso = simularBalanco({ ...base, dias: DIAS_PIVO2.map((d) => (d.data === "2026-02-08" ? { ...d, n: 0, et0Externa: 4.2, chuva: 0 } : d)) });
  const u = r[r.length - 1]!;
  assert.equal(u.deficit, semAviso[semAviso.length - 1]!.deficit);   // o déficit não muda
  assert.equal(u.chuva, 0);
  assert.ok(u.alertas.some((x) => x === "A estação não mediu o dia: a chuva entrou como 0.0 mm, mas o INMET mediu 12.0 mm. Confira e, se choveu, lance uma medição de umidade."), u.alertas.join(" | "));
  // fonte externa seca (ou menor do que a estação): sem aviso
  const seco = simularBalanco({ ...base, dias: DIAS_PIVO2.map((d) => (d.data === "2026-02-08" ? { ...d, n: 0, et0Externa: 4.2, chuva: 0, chuvaExterna: { mm: 0.4, fonte: "INMET" } } : d)) });
  assert.ok(!seco[seco.length - 1]!.alertas.some((x) => /não mediu o dia/.test(x)));
});

test("projeção: com a ET₀ prevista diz quando o déficit passa da lâmina mínima e o déficit ao fim da volta", () => {
  const prev = (data: string, et0: number) => ({ data, chuvaMm: 0, probPct: 0, tmin: 18, tmax: 30, et0Mm: et0 });
  const previsao = ["09", "10", "11", "12", "13"].map((d) => prev("2026-02-" + d, 5));
  // pivô "molhado" hoje: lâmina mínima alta para a decisão ser NÃO IRRIGAR e a projeção apontar o dia
  const pivo = { ...PIVO2_EXEMPLO, laminaMinimaMm: 35 };
  const r = simularBalanco({ ...base, pivo, previsao });
  const u = r[r.length - 1]!;
  assert.equal(u.decisao, "NÃO IRRIGAR");
  const p = u.projecao!;
  assert.equal(p.horizonte, 5);
  assert.equal(p.dias[0]!.data, "2026-02-09");
  assert.ok(p.dias[0]!.deficit > u.deficit);
  assert.ok(p.proximaIrrigacao !== null && p.emDias! >= 1, JSON.stringify(p));
  assert.equal(r[0]!.projecao, undefined); // só a última linha
  // hoje já IRRIGAR: próxima = hoje, e déficit ao fim da volta > déficit de hoje
  const eq = { raioM: 400, anguloGraus: 360, vazaoM3h: 200, velocidadeUltimaTorreMMin: 3, percentimetroMinPct: 10, eficienciaPct: 85, potenciaKw: 55, tarifaRsKwh: 0.5 };
  const hoje = simularBalanco({ ...base, pivo: { ...PIVO2_EXEMPLO, equipamento: eq }, previsao })[DIAS_PIVO2.length - 1]!;
  assert.equal(hoje.decisao, "IRRIGAR");
  assert.equal(hoje.projecao!.emDias, 0);
  assert.ok(hoje.projecao!.deficitFimVoltaMm! > hoje.deficit);
});

test("o déficit para na CAD (ponto de murcha) e avisa; a projeção também", () => {
  // sem chuva nem irrigação e lâmina mínima enorme: o déficit sobe até bater na CAD e fica lá
  const dias = DIAS_PIVO2.map((d) => ({ ...d, chuva: 0 }));
  const r = simularBalanco({ ...base, pivo: { ...PIVO2_EXEMPLO, umidadeInicialPct: PIVO2_EXEMPLO.solo.pmp, laminaMinimaMm: 999 }, dias, irrigacoes: [] });
  const u = r[r.length - 1]!;
  assert.ok(u.deficit <= u.cadMm + 1e-9, `${u.deficit} > CAD ${u.cadMm}`);
  assert.ok(u.alertas.some((a) => /ponto de murcha/.test(a)), u.alertas.join(" | "));
  const prev = ["09", "10", "11"].map((d) => ({ data: "2026-02-" + d, chuvaMm: 0, probPct: 0, tmin: 18, tmax: 30, et0Mm: 9 }));
  const pj = simularBalanco({ ...base, pivo: { ...PIVO2_EXEMPLO, umidadeInicialPct: PIVO2_EXEMPLO.solo.pmp, laminaMinimaMm: 999 }, dias, irrigacoes: [], previsao: prev }).at(-1)!.projecao!;
  assert.ok(pj.dias.every((d) => d.deficit <= u.cadMm + 1e-9 && d.deficitComChuva <= u.cadMm + 1e-9));
});

test("projeção com chuva: desconta a chuva prevista com chance ≥ 50%, assume a irrigação pedida e aponta o próximo dia", () => {
  const prev = (data: string, chuva: number, prob: number) => ({ data, chuvaMm: chuva, probPct: prob, tmin: 18, tmax: 30, et0Mm: 5 });
  // 10/02 chove 15 mm com 80% (conta); 11/02 chove 1 mm com 90% (abaixo da chuva mínima: não conta); 12/02 20 mm com 30% (chance baixa: não conta)
  const previsao = [prev("2026-02-09", 0, 0), prev("2026-02-10", 15, 80), prev("2026-02-11", 1, 90), prev("2026-02-12", 20, 30), prev("2026-02-13", 0, 0)];
  const pivo = { ...PIVO2_EXEMPLO, laminaMinimaMm: 60 };
  const p = simularBalanco({ ...base, pivo, previsao }).at(-1)!.projecao!;
  assert.deepEqual(p.dias.map((d) => d.chuvaConta), [0, 15, 0, 0, 0]);
  assert.deepEqual(p.dias.map((d) => d.acao), ["ok", "chuva", "ok", "ok", "ok"]);
  // sem chuva o déficit só sobe; com a chuva de 10/02 ele cai 15 mm naquele dia
  assert.ok(p.dias[1]!.deficitComChuva < p.dias[1]!.deficit - 14.9);
  assert.equal(p.proximaComChuva, null);
  // hoje IRRIGAR: a conta "com chuva" parte do zero (a irrigação de hoje foi feita) e o dia "irrigar" repõe tudo
  const seco = previsao.map((d) => ({ ...d, chuvaMm: 0, probPct: 0, et0Mm: 8 }));
  const q = simularBalanco({ ...base, pivo: { ...PIVO2_EXEMPLO, laminaMinimaMm: 20 }, previsao: seco }).at(-1)!;
  assert.equal(q.decisao, "IRRIGAR");
  const pj = q.projecao!;
  assert.ok(pj.dias[0]!.deficitComChuva < 10, "parte do zero depois de irrigar hoje");
  const i = pj.dias.findIndex((d) => d.acao === "irrigar");
  assert.ok(i >= 1, JSON.stringify(pj.dias));
  assert.equal(pj.proximaComChuva, pj.dias[i]!.data);
  assert.equal(pj.emDiasComChuva, i + 1);
  assert.ok(pj.dias[i]!.irrigarMm! >= 20 && pj.dias[i]!.deficitComChuva === pj.dias[i]!.irrigarMm);
  if (pj.dias[i + 1]) assert.ok(pj.dias[i + 1]!.deficitComChuva < pj.dias[i]!.deficitComChuva, "depois de irrigar, o déficit recomeça");
});

test("graus-dia: com GD do ciclo no pivô, o estádio anda pela soma térmica", () => {
  // tmed ≈ 22 °C, base 10 → ~12 GD/dia; ciclo de 1200 GD anda ~1%/dia, como o ciclo de 120 dias (parecido)
  const rapido = simularBalanco({ ...base, pivo: { ...PIVO2_EXEMPLO, grausDiaCiclo: 1000 } });
  const normal = simularBalanco(base);
  const u = DIAS_PIVO2.length - 1;
  // cultivar de 1000 GD fecha o ciclo mais cedo: estádio mais adiantado que por dias corridos (R5 × R3)
  assert.equal(normal[u]!.estadio, "R3");
  assert.equal(rapido[u]!.estadio, "R5");
  assert.ok(rapido[u]!.kc > normal[u]!.kc);
});
