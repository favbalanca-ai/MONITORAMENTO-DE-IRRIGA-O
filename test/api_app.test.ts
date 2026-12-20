/** API do app (doGet/doPost do sync/Code.gs) com a planilha simulada. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { deLocal } from "../src/coletor/tempo.ts";
import { CONTADOR } from "./apps_script/fake.ts";
import { criarAmbiente, setFazenda, type Ambiente } from "./apps_script/fake.ts";
import { leiturasMeteoCorrigido } from "./pivo2_exemplo.ts";

/** Planilha instalada, leituras de jan/fev, "agora" = 08/02 19h e um admin e um operador. */
function pronto(): Ambiente {
  const amb = criarAmbiente();
  amb.chamar("instalar");
  amb.chamar("gravarLeituras_", leiturasMeteoCorrigido());
  amb.agoraMs = deLocal("2026-02-08T19:00:00", "America/Sao_Paulo");
  amb.chamar("gravarUsuario_", { salvar: { nome: "Fabiana", login: "fabiana", perfil: "ADMIN", pin: "1234" } });
  const u = amb.aba("USUÁRIOS APP");
  u.appendRow(["José", "jose", "OPERADOR", "4321", "", "SIM", 1, ""]);
  return amb;
}
const entrar = (amb: Ambiente, login: string, pin: string) => amb.post({ __login: { login, pin } });

test("sem login, o app recebe só o pedido para entrar", () => {
  const amb = pronto();
  assert.deepEqual(amb.get({ acao: "dados" }), { login: true, erro: "Entre com seu login e PIN." });
  const r = amb.post({ __lancamento: { id: "x1", tipo: "irrigacao", pivo: "Pivô 2", data: "2026-02-08", mm: 10 } });
  assert.equal(r.login, true);
  assert.equal(amb.aba("IRRIGACOES").getLastRow(), 1);
});

test("login com PIN: admin, PIN NOVO da planilha vira hash, PIN errado bloqueia depois de 5", () => {
  const amb = pronto();
  const a = entrar(amb, "FABIANA", "1234");
  assert.equal(a.ok, true);
  assert.deepEqual({ ...a.usuario, fazendas: [...a.usuario.fazendas] }, { nome: "Fabiana", login: "fabiana", perfil: "ADMIN", fazendas: [] });
  assert.ok(a.token.includes("."));

  const j = entrar(amb, "jose", "4321");
  assert.equal(j.ok, true);
  const linhaJose = amb.aba("USUÁRIOS APP").objetos().find((l) => l["LOGIN"] === "jose")!;
  assert.equal(linhaJose["PIN NOVO"], "");
  assert.notEqual(linhaJose["PIN"], "4321");
  assert.equal(entrar(amb, "jose", "4321").ok, true, "depois de virar hash o mesmo PIN continua valendo");

  for (let i = 0; i < 5; i++) assert.equal(entrar(amb, "jose", "0000").ok, false);
  const bloqueado = entrar(amb, "jose", "4321");
  assert.equal(bloqueado.ok, false);
  assert.match(bloqueado.erro, /Muitas tentativas/);
});

test("dados: resumo do dia, cadastro, lançamentos e hash", () => {
  const amb = pronto();
  const s = entrar(amb, "fabiana", "1234").token;
  const d = amb.get({ acao: "dados", s });
  assert.equal(d.ok, true);
  assert.equal(d.hoje, "2026-02-08");
  assert.equal(d.usuario.perfil, "ADMIN");
  assert.equal(d.resumo.dia, "2026-02-08");
  assert.equal(d.resumo.pivos[0].decisao, "IRRIGAR");
  assert.equal(d.cadastro.pivos[0].nome, "Pivô 2");
  assert.deepEqual(d.lancamentos, []);
  assert.equal(amb.get({ acao: "hash", s }).hash, d.hash);
});

test("operador lança irrigação; reenviar o mesmo id não duplica; apagar desfaz", () => {
  const amb = pronto();
  const s = entrar(amb, "jose", "4321").token;
  amb.get({ acao: "dados", s });
  const lanc = { id: "Lk7a1", tipo: "irrigacao", pivo: "pivô 2", data: "2026-02-08", mm: "25,5", obs: "=SOMA(A1)" };
  const r1 = amb.post({ s, __lancamento: lanc });
  assert.equal(r1.ok, true);
  assert.equal(r1.resumo.pivos[0].decisao, "NÃO IRRIGAR");
  const r2 = amb.post({ s, __lancamento: { ...lanc, mm: "27" } });
  assert.equal(r2.ok, true);
  const linhas = amb.aba("IRRIGACOES").objetos();
  assert.equal(linhas.length, 1);
  assert.equal(linhas[0]!["Lâmina líquida aplicada (mm)"], 27);
  assert.equal(linhas[0]!["Obs."], "'=SOMA(A1)", "texto do usuário não vira fórmula");
  assert.equal(linhas[0]!["Por"], "José");
  assert.equal(linhas[0]!["ID"], "Lk7a1");

  const lista = amb.get({ acao: "dados", s }).lancamentos;
  assert.deepEqual(lista.map((l: { id: string; tipo: string; por: string }) => [l.id, l.tipo, l.por]), [["Lk7a1", "irrigacao", "José"]]);

  assert.equal(amb.post({ s, __apagar: { id: "Lk7a1" } }).resumo.pivos[0].decisao, "IRRIGAR");
  assert.equal(amb.aba("IRRIGACOES").getLastRow(), 1);
  assert.equal(amb.post({ s, __apagar: { id: "Lk7a1" } }).jaApagado, true);
});

test("medição de umidade e lançamentos feitos à mão na planilha ganham id", () => {
  const amb = pronto();
  const s = entrar(amb, "jose", "4321").token;
  const r = amb.post({ s, __lancamento: { id: "U1", tipo: "umidade", pivo: "Pivô 2", data: "2026-02-08", umidadeRaiz: "29", umidadeProfunda: "", tensao: "-40", fonte: "TDR" } });
  assert.equal(r.resumo.pivos[0].deficit, 15);
  amb.aba("IRRIGACOES").appendRow(["2026-02-07", "Pivô 2", 8, "à mão"]);
  const lista = amb.get({ acao: "dados", s }).lancamentos;
  assert.equal(lista.length, 2);
  const manual = lista.find((l: { tipo: string }) => l.tipo === "irrigacao");
  assert.match(manual.id, /^P[0-9a-f]{10}$/);
  assert.equal(amb.post({ s, __apagar: { id: manual.id } }).ok, true);
  assert.equal(amb.aba("IRRIGACOES").getLastRow(), 1);
});

test("validação: pivô, data futura, números e tipo de pedido", () => {
  const amb = pronto();
  const s = entrar(amb, "jose", "4321").token;
  const erro = (lanc: Record<string, unknown>) => amb.post({ s, __lancamento: { id: "x", tipo: "irrigacao", pivo: "Pivô 2", data: "2026-02-08", mm: 10, ...lanc } }).erro;
  assert.match(erro({ pivo: "Pivô 9" }), /não está na aba PIVOS/);
  assert.match(erro({ data: "2026-02-09" }), /futuro/);
  assert.match(erro({ mm: "abc" }), /lâmina deve ser um número/);
  assert.match(amb.post({ s, __lancamento: {}, __apagar: {} }).erro, /um tipo de gravação por pedido/);
  assert.equal(amb.aba("IRRIGACOES").getLastRow(), 1);
});

test("só o admin edita pivôs e usuários; operador recebe recusa", () => {
  const amb = pronto();
  const op = entrar(amb, "jose", "4321").token;
  const adm = entrar(amb, "fabiana", "1234").token;
  const cad = amb.get({ acao: "dados", s: adm }).cadastro;
  const novo = { ...cad.pivos[0], nome: "Pivô 3", raioM: "350,5" };
  assert.match(amb.post({ s: op, __pivo: { dados: novo } }).erro, /Só o administrador/);
  assert.match(amb.get({ acao: "usuarios", s: op }).erro, /Só o administrador/);

  const r = amb.post({ s: adm, __pivo: { dados: novo, original: null } });
  assert.equal(r.ok, true);
  assert.deepEqual(r.cadastro.pivos.map((p: { nome: string }) => p.nome), ["Pivô 2", "Pivô 3"]);
  assert.match(amb.post({ s: adm, __pivo: { dados: { ...novo, pmp: "40" }, original: "Pivô 3" } }).erro, /PMP precisa ser menor/);

  const us = amb.post({ s: adm, __usuario: { salvar: { nome: "Ana", login: "ana", perfil: "OPERADOR", pin: "5555" } } });
  assert.deepEqual(us.usuarios.map((u: { login: string }) => u.login), ["fabiana", "jose", "ana"]);
  assert.match(amb.post({ s: adm, __usuario: { excluir: "fabiana" } }).erro, /pelo menos um administrador/);
});

test("trocar PIN ou desativar derruba as sessões antigas", () => {
  const amb = pronto();
  const velho = entrar(amb, "jose", "4321").token;
  const novo = amb.post({ s: velho, __trocarPin: { atual: "4321", novo: "9876" } }).token;
  assert.equal(amb.get({ acao: "dados", s: velho }).login, true);
  assert.equal(amb.get({ acao: "dados", s: novo }).ok, true);
  assert.equal(entrar(amb, "jose", "9876").ok, true);

  const adm = entrar(amb, "fabiana", "1234").token;
  amb.post({ s: adm, __usuario: { salvar: { nome: "José", login: "jose", perfil: "OPERADOR", ativo: "NÃO" } } });
  assert.match(amb.get({ acao: "dados", s: novo }).erro, /acesso mudou/);
  assert.equal(entrar(amb, "jose", "9876").ok, false);
});

test("sessão adulterada ou vencida é recusada", () => {
  const amb = pronto();
  const s: string = entrar(amb, "jose", "4321").token;
  const [corpo, assinatura] = s.split(".");
  const falso = Buffer.from(Buffer.from(corpo!, "base64url").toString().replace("jose", "fabiana")).toString("base64url") + "." + assinatura;
  assert.match(amb.get({ acao: "dados", s: falso }).erro, /Sessão inválida/);
  amb.agoraMs! += 31 * 86400000;
  assert.match(amb.get({ acao: "dados", s }).erro, /Sessão vencida/);
});

test("EXIGIR LOGIN = NÃO: funciona sem entrar", () => {
  const amb = pronto();
  amb.aba("CONFIG APP").set(2, 2, "NÃO");
  assert.equal(amb.get({ acao: "dados" }).ok, true);
  const r = amb.post({ __lancamento: { id: "a1", tipo: "irrigacao", pivo: "Pivô 2", data: "2026-02-08", mm: 5 } });
  assert.equal(r.ok, true);
});

test("histórico pelo GET", () => {
  const amb = pronto();
  const s = entrar(amb, "jose", "4321").token;
  amb.get({ acao: "dados", s });
  const h = amb.get({ acao: "historico", pivo: "Pivô 2", dias: "7", s }).historico;
  assert.equal(h.linhas.length, 7);
  assert.equal(h.linhas.at(-1).data, "2026-02-08");
});

test("menu cria o administrador e mostra o endereço para o app", () => {
  const amb = criarAmbiente();
  amb.chamar("instalar");
  const respostas = ["Fabiana", "fabiana", "2468"];
  (amb.ctx.SpreadsheetApp as { getUi: () => unknown }).getUi = () => ({
    alert: (t: string) => amb.alertas.push(t),
    prompt: () => ({ getSelectedButton: () => "OK", getResponseText: () => respostas.shift() }),
    ButtonSet: { OK_CANCEL: 1 }, Button: { OK: "OK" },
  });
  amb.chamar("menuCriarAdmin");
  assert.equal(entrar(amb, "fabiana", "2468").ok, true);
  (amb.ctx.SpreadsheetApp as { getUi: () => unknown }).getUi = () => ({
    showModalDialog: (saida: { html: string }, titulo: string) => amb.alertas.push(titulo + "\n" + saida.html),
  });
  amb.chamar("menuLinkApp");
  const janela = amb.alertas.at(-1)!;
  assert.match(janela, /Ligar o app/);
  assert.match(janela, /value="https:\/\/script\.google\.com\/macros\/s\/TESTE\/exec"/);
  assert.ok(janela.includes("https://favbalanca-ai.github.io/MONITORAMENTO-DE-IRRIGA-O/?exec=" + encodeURIComponent("https://script.google.com/macros/s/TESTE/exec")));
  assert.match(janela, /qrcode-generator@1\.4\.4/);
});

test("catálogo de culturas vai com nome, ciclo, curva de Kc e sugestão da Embrapa", () => {
  const amb = pronto();
  const adm = entrar(amb, "fabiana", "1234").token;
  const cs = amb.get({ acao: "dados", s: adm }).cadastro.culturas;
  assert.deepEqual(cs.map((c: { chave: string }) => c.chave), ["soja", "soja precoce", "milho", "sorgo", "feijao", "feijao pd", "trigo", "algodao"]);
  const trigo = cs.find((c: { chave: string }) => c.chave === "trigo");
  assert.equal(trigo.nome, "Trigo");
  assert.equal(trigo.cicloDias, 115);
  assert.equal(trigo.emergenciaDias, 5);
  assert.equal(trigo.curvaKc.length, 121);
  assert.equal(trigo.sugestao.fatorDeplecaoFixo, 0.4);
  assert.match(trigo.fonte, /Embrapa Cerrados/);
  const resumo = amb.get({ acao: "dados", s: adm }).resumo;
  assert.equal(resumo.pivos[0].fimCicloDas, 120);
  assert.equal(resumo.pivos[0].curvaKc.length, 121);
  assert.equal(resumo.pivos[0].dae, resumo.pivos[0].das);
});

test("coluna Ciclo é opcional: planilha antiga sem ela funciona, e salvar pelo app cria a coluna", () => {
  const amb = pronto();
  const piv = amb.aba("PIVOS");
  const cab = piv.getRange(1, 1, 1, piv.getLastColumn()).getValues()[0]!;
  const idx = cab.indexOf("Ciclo (dias, vazio = padrão)");
  assert.ok(idx >= 0);
  piv.deleteColumns(idx + 1, 1); // planilha instalada antes desta versão
  const adm = entrar(amb, "fabiana", "1234").token;
  const cad = amb.get({ acao: "dados", s: adm }).cadastro;
  assert.equal(cad.pivos[0].cicloDias, "");
  type Calc = { itens: { pivo: { cultura: { cicloDias: number; cicloPadraoDias?: number } }; linha: { alertas: string[] } }[] };
  assert.equal((amb.chamar("calcular_", "2026-02-08") as Calc).itens[0]!.pivo.cultura.cicloDias, 120);

  const r = amb.post({ s: adm, __pivo: { dados: { ...cad.pivos[0], cultura: "milho", cicloDias: "140" }, original: "Pivô 2" } });
  assert.equal(r.ok, true);
  assert.equal(amb.aba("PIVOS").objetos()[0]!["Ciclo (dias, vazio = padrão)"], 140);
  const it = (amb.chamar("calcular_", "2026-02-08") as Calc).itens[0]!;
  assert.equal(it.pivo.cultura.cicloDias, 140);
  assert.equal(it.pivo.cultura.cicloPadraoDias, 120);
  assert.match(amb.post({ s: adm, __pivo: { dados: { ...cad.pivos[0], cicloDias: "10" }, original: "Pivô 2" } }).erro, /cicloDias/);
});

test("ciclo encerrado vira alerta no balanço", () => {
  const amb = pronto();
  amb.aba("PIVOS").set(2, 5, "2025-10-01"); // plantio 130 dias antes de 08/02
  amb.aba("PIVOS").set(2, 6, "2026-01-20");
  const it = (amb.chamar("calcular_", "2026-02-08") as { itens: { linha: { alertas: string[] } }[] }).itens[0]!;
  assert.ok(it.linha.alertas.some((a: string) => /Ciclo da cultura encerrado há 10 dia/.test(a)));
});

test("previsão: Open-Meteo dá os mm, INMET o texto; vai para a aba, o app e o relatório", () => {
  const amb = pronto();
  const om = JSON.parse(readFileSync(new URL("./fixtures/previsao_openmeteo.json", import.meta.url), "utf8"));
  const inmet = JSON.parse(readFileSync(new URL("./fixtures/previsao_inmet.json", import.meta.url), "utf8"));
  const time = [], temperature_2m = [], relative_humidity_2m = [], wind_speed_10m = [], wind_gusts_10m = [], precipitation = [], precipitation_probability = [];
  for (let h = 0; h < 48; h++) { time.push("2026-02-0" + (h < 24 ? 8 : 9) + "T" + String(h % 24).padStart(2, "0") + ":00"); temperature_2m.push(h % 24 < 8 ? 22 : 31); relative_humidity_2m.push(h % 24 < 8 ? 75 : 45); wind_speed_10m.push(1.5); wind_gusts_10m.push(2); precipitation.push(0); precipitation_probability.push(5); }
  const omHoras = { hourly: { time, temperature_2m, relative_humidity_2m, wind_speed_10m, wind_gusts_10m, precipitation, precipitation_probability } };
  amb.respostaHttp = (url) => (url.includes("hourly=") ? { code: 200, corpo: omHoras } : url.includes("open-meteo") ? { code: 200, corpo: om } : url.includes("inmet") ? { code: 200, corpo: inmet } : { code: 500, corpo: {} });
  const p = amb.chamar("atualizarPrevisao") as { dias: { data: string; chuvaMm: number | null; resumo?: string }[]; fontes: string[]; horas: { quando: string; nivel: string }[] };
  assert.equal(p.horas.length, 48);
  assert.equal(p.horas[3]!.nivel, "bom");
  assert.equal(p.horas[12]!.nivel, "ruim");
  // luz do dia pela posição da fazenda: 03h é noite (avião não aplica), 12h tem luz; nascer/pôr dos próximos 4 dias vão para o app
  assert.equal((p.horas[3] as { luz?: boolean }).luz, false);
  assert.equal((p.horas[12] as { luz?: boolean }).luz, true);
  const luz = (p as unknown as { luz: { data: string; primeiraLuz: string; nascer: string; por: string; ultimaLuz: string }[] }).luz;
  assert.equal(luz.length, 4);
  assert.equal(luz[0]!.data, "2026-02-08");
  assert.ok(luz[0]!.primeiraLuz < luz[0]!.nascer && luz[0]!.nascer < "06:10" && luz[0]!.por > "18:20" && luz[0]!.ultimaLuz > luz[0]!.por, JSON.stringify(luz[0]));
  assert.deepEqual([...p.fontes], ["Open-Meteo", "INMET"]);
  assert.ok(amb.urls.some((u) => /open-meteo.*latitude=-14\.74&longitude=-46\.24/.test(u)));
  assert.ok(amb.urls.some((u) => u.endsWith("/previsao/3126208")));
  assert.equal(p.dias[8]!.chuvaMm, 12.4);
  assert.match(p.dias[8]!.resumo!, /pancadas/);
  assert.equal(amb.aba("PREVISAO").objetos().length, 14);

  const adm = entrar(amb, "fabiana", "1234").token;
  const d = amb.get({ acao: "dados", s: adm });
  assert.equal(d.previsao.dias.length, 8); // o app recebe só de ontem (07/02) em diante; a planilha guarda os 14
  const pv = d.resumo.pivos[0];
  assert.equal(pv.avisoChuva, null, "20,5 mm previstos não cobrem 80% do déficit de " + pv.deficit);
  assert.equal(pv.projecao.dias.length, 6, "projeção com a ET₀ prevista de 09/02 a 14/02");
  assert.equal(pv.projecao.emDias, 0);
  assert.ok(pv.projecao.deficitFimVoltaMm > pv.deficit);
  amb.aba("PIVOS").set(2, 15, 40); // lâmina mínima alta: hoje não irriga, projeção aponta o dia
  const pv2 = amb.chamar<{ itens: { linha: { decisao: string; projecao: { proximaIrrigacao: string | null; emDias: number | null } } }[] }>("calcular_", "2026-02-08").itens[0]!.linha;
  assert.equal(pv2.decisao, "NÃO IRRIGAR");
  assert.ok(pv2.projecao.emDias !== null && pv2.projecao.emDias >= 1, JSON.stringify(pv2.projecao));
  amb.aba("PIVOS").set(2, 15, 5);
  const texto08 = amb.chamar<{ texto: string }>("calcular_", "2026-02-08").texto;
  assert.match(texto08, /🌧 Previsão: 09\/02 12,4 mm/);
  // a última leitura gravada é das 13:30 de 08/02: 4h30 (≈ 5 h) antes do fim da janela → o relatório acusa a estação parada
  assert.match(texto08, /🔴 Estação parada: sem leitura há 5 h \(última 13:30 de 08\/02\)/);
  // o pivô está em IRRIGAR com plano de 3 voltas: a AFD e as voltas já estão nas linhas 🚿 e 📋, não repetem como ⚠️
  assert.match(texto08, /66% da AFD de 42,0 mm/);
  assert.doesNotMatch(texto08, /⚠️ Déficit de .* passou da AFD/);
  assert.doesNotMatch(texto08, /⚠️ Déficit maior do que uma volta repõe/);

  // INMET fora do ar: continua com o Open-Meteo e registra no LOG
  amb.respostaHttp = (url) => (url.includes("hourly=") ? { code: 200, corpo: omHoras } : url.includes("open-meteo") ? { code: 200, corpo: om } : { code: 503, corpo: {} });
  const p2 = amb.chamar("atualizarPrevisao") as { fontes: string[] };
  assert.deepEqual([...p2.fontes], ["Open-Meteo"]);
  assert.ok(amb.aba("LOG").objetos().some((l) => l["Ação"] === "previsão" && l["Status"] === "parcial" && /INMET: HTTP 503/.test(String(l["Detalhe"]))));
});

test("tendência: cada rodada vai para PREVISAO HISTORICO e o dia-alvo ganha 89% → 60% → 50% (caindo)", () => {
  const amb = pronto();
  const base = JSON.parse(readFileSync(new URL("./fixtures/previsao_openmeteo_modelos.json", import.meta.url), "utf8"));
  const inmet = JSON.parse(readFileSync(new URL("./fixtures/previsao_inmet.json", import.meta.url), "utf8"));
  // três rodadas, em dias seguidos, com a chance de 12/02 caindo: 89 → 60 → 50 (e os modelos desistindo da chuva)
  const rodada = (prob: number, mm: number, comChuva: number) => {
    const o = JSON.parse(JSON.stringify(base)); const d = o.daily; const i = d.time.indexOf("2026-02-12");
    d.precipitation_probability_max_best_match[i] = prob; d.precipitation_sum_best_match[i] = mm;
    ["ecmwf_ifs025", "gfs_seamless", "icon_seamless", "gem_seamless", "meteofrance_seamless"].forEach((m, k) => { d["precipitation_sum_" + m][i] = k < comChuva - 1 ? mm : 0; });
    return o;
  };
  const rodadas = [rodada(89, 18, 6), rodada(60, 9, 4), rodada(50, 6, 2)];
  for (let r = 0; r < 3; r++) {
    amb.agoraMs = deLocal("2026-02-" + String(8 + r).padStart(2, "0") + "T09:00:00", "America/Sao_Paulo");
    amb.respostaHttp = (url) => (url.includes("hourly=") ? { code: 500, corpo: {} } : url.includes("open-meteo") ? { code: 200, corpo: rodadas[r] } : url.includes("inmet") ? { code: 200, corpo: inmet } : { code: 500, corpo: {} });
    // duas rodadas no mesmo dia: a segunda substitui a primeira (não duplica)
    amb.chamar("atualizarPrevisao");
    amb.chamar("atualizarPrevisao");
  }
  const hist = amb.aba("PREVISAO HISTORICO").objetos();
  const de12 = hist.filter((l) => String(l["Dia previsto"]).slice(0, 10) === "2026-02-12");
  assert.deepEqual(de12.map((l) => [String(l["Emitida em"]).slice(0, 10), l["Probabilidade (%)"], l["Chuva prevista (mm)"], l["Modelos com chuva"]]), [["2026-02-08", 89, 18, 6], ["2026-02-09", 60, 9, 4], ["2026-02-10", 50, 6, 2]]);
  // só dias previstos (nada de dias passados), uma linha por emissão × dia
  assert.ok(hist.every((l) => String(l["Dia previsto"]).slice(0, 10) >= String(l["Emitida em"]).slice(0, 10)));
  assert.equal(hist.filter((l) => String(l["Emitida em"]).slice(0, 10) === "2026-02-10").length, 5); // 10 a 14/02
  const adm = entrar(amb, "fabiana", "1234").token;
  const d = amb.get({ acao: "dados", s: adm });
  const dia = d.previsao.dias.find((x: { data: string }) => x.data === "2026-02-12");
  assert.equal(dia.tendencia.direcao, "caindo");
  assert.equal(dia.tendencia.texto, "89% → 60% → 50% · caindo");
  assert.equal(dia.tendencia.emissoes, 3);
  assert.equal(dia.tendencia.nivel, "baixa");
  const amanha = d.previsao.dias.find((x: { data: string }) => x.data === "2026-02-11");
  assert.equal(amanha.tendencia.direcao, "estavel");
  // o relatório conta a tendência de amanhã
  const rel = amb.chamar("calcular_", "2026-02-10") as { fazendas: { texto: string }[] };
  assert.match(rel.fazendas[0]!.texto, /Tendência amanhã: 20% → 20% → 20% · estável/);
});

test("Open-Meteo ocupado (429): a planilha espera e tenta de novo; se as 48 h falharem, ficam as da rodada anterior", () => {
  const amb = pronto();
  const om = JSON.parse(readFileSync(new URL("./fixtures/previsao_openmeteo.json", import.meta.url), "utf8"));
  const time = [], temperature_2m = [], relative_humidity_2m = [], wind_speed_10m = [], wind_gusts_10m = [], precipitation = [], precipitation_probability = [];
  for (let h = 0; h < 48; h++) { time.push("2026-02-0" + (h < 24 ? 8 : 9) + "T" + String(h % 24).padStart(2, "0") + ":00"); temperature_2m.push(24); relative_humidity_2m.push(70); wind_speed_10m.push(1.5); wind_gusts_10m.push(2); precipitation.push(0); precipitation_probability.push(5); }
  const omHoras = { hourly: { time, temperature_2m, relative_humidity_2m, wind_speed_10m, wind_gusts_10m, precipitation, precipitation_probability } };
  // 1ª rodada: o diário dá 429 duas vezes e passa na terceira; as horas passam de primeira
  let falhas = 2;
  amb.respostaHttp = (url) => (url.includes("hourly=") ? { code: 200, corpo: omHoras } : url.includes("open-meteo") ? (falhas-- > 0 ? { code: 429, corpo: {} } : { code: 200, corpo: om }) : { code: 500, corpo: {} });
  let p = amb.chamar("atualizarPrevisao") as { horas: unknown[]; horasDe?: string; atualizadoEm: string; luz: unknown[] };
  assert.equal(p.horas.length, 48);
  assert.equal(amb.urls.filter((u) => u.includes("open-meteo") && !u.includes("hourly=")).length, 3);
  const primeiro = amb.aba("LOG").objetos().filter((l) => l["Ação"] === "previsão").pop()!;
  assert.doesNotMatch(String(primeiro["Detalhe"]), /429/); // repetiu em silêncio e conseguiu (só o INMET, sem resposta, fica no aviso)
  // 2ª rodada: as horas falham de vez (429 sempre) → ficam as 48 h e a luz da rodada anterior, com aviso no LOG
  amb.agoraMs! += 3 * 3600_000;
  amb.respostaHttp = (url) => (url.includes("hourly=") ? { code: 429, corpo: {} } : url.includes("open-meteo") ? { code: 200, corpo: om } : { code: 500, corpo: {} });
  p = amb.chamar("atualizarPrevisao") as typeof p;
  assert.equal(p.horas.length, 48);
  assert.equal(p.luz.length, 4);
  assert.equal(p.horasDe, "2026-02-08T19:00:00");
  const ultimo = amb.aba("LOG").objetos().filter((l) => l["Ação"] === "previsão").pop()!;
  assert.equal(ultimo["Status"], "parcial");
  assert.match(String(ultimo["Detalhe"]), /Open-Meteo horas: HTTP 429 \| 48 h: mantive as horas da rodada 19:00/);
  // rodada só com INMET (sem número): nada vai para o histórico e nenhum dia ganha tendência
  const amb2 = pronto();
  const inmet2 = JSON.parse(readFileSync(new URL("./fixtures/previsao_inmet.json", import.meta.url), "utf8"));
  amb2.respostaHttp = (url) => (url.includes("inmet") ? { code: 200, corpo: inmet2 } : { code: 429, corpo: {} });
  const p2 = amb2.chamar("atualizarPrevisao") as { dias: { tendencia?: unknown; chuvaMm: number | null }[] };
  assert.ok(p2.dias.length > 0 && p2.dias.every((d) => d.chuvaMm === null && d.tendencia === undefined));
  assert.equal(amb2.aba("PREVISAO HISTORICO").getLastRow(), 1);
  // erro que não adianta repetir (404) não insiste
  amb.respostaHttp = (url) => (url.includes("open-meteo") ? { code: 404, corpo: {} } : { code: 500, corpo: {} });
  const antes = amb.urls.length;
  amb.chamar("atualizarPrevisao");
  assert.equal(amb.urls.slice(antes).filter((u) => u.includes("open-meteo") && !u.includes("hourly=") && u.includes("models=")).length, 1);
});

test("previsão pelo celular (__previsaoDados): o app manda as respostas do Open-Meteo e a planilha não busca nada do Google", () => {
  const amb = pronto();
  const om = JSON.parse(readFileSync(new URL("./fixtures/previsao_openmeteo_modelos.json", import.meta.url), "utf8"));
  const inmet = JSON.parse(readFileSync(new URL("./fixtures/previsao_inmet.json", import.meta.url), "utf8"));
  const time = [], temperature_2m = [], relative_humidity_2m = [], wind_speed_10m = [], wind_gusts_10m = [], precipitation = [], precipitation_probability = [];
  for (let h = 0; h < 48; h++) { time.push("2026-02-0" + (h < 24 ? 8 : 9) + "T" + String(h % 24).padStart(2, "0") + ":00"); temperature_2m.push(24); relative_humidity_2m.push(70); wind_speed_10m.push(1.5); wind_gusts_10m.push(2); precipitation.push(0); precipitation_probability.push(5); }
  const horas = { hourly: { time, temperature_2m, relative_humidity_2m, wind_speed_10m, wind_gusts_10m, precipitation, precipitation_probability } };
  amb.respostaHttp = (url) => (url.includes("inmet") ? { code: 200, corpo: inmet } : { code: 429, corpo: {} });
  const ensemble = JSON.parse(readFileSync(new URL("./fixtures/previsao_ensemble.json", import.meta.url), "utf8"));
  const sazonal = JSON.parse(readFileSync(new URL("./fixtures/previsao_sazonal.json", import.meta.url), "utf8"));
  const op = entrar(amb, "jose", "4321").token;   // operador também pode: é só previsão
  const r = amb.post({ s: op, __previsaoDados: { fazenda: "agua viva", diario: om, horas, ensemble, sazonal } });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.atualizou, true);
  assert.equal(r.log.status, "ok");
  assert.ok(!amb.urls.some((u) => u.includes("open-meteo")), "não pediu nada ao Open-Meteo pelo Google");
  const d = amb.get({ acao: "dados", s: op });
  assert.deepEqual([...d.previsao.fontes], ["Open-Meteo (6 modelos) via app", "INMET", "ECMWF ensemble (51 rodadas) via app", "NCEP CFSv2 sazonal via app"]);
  // 60 dias: 6 dos modelos (09 a 14/02) + 54 do sazonal, só na aba PREVISAO 60 DIAS (o app não recebe)
  assert.equal(d.previsao.longo, undefined);
  const l60 = amb.aba("PREVISAO 60 DIAS").objetos();
  assert.equal(l60.length, 60);
  assert.equal(String(l60[0]!["Data"]).slice(0, 10), "2026-02-09");
  assert.equal(l60[0]!["Fonte"], "modelos");
  assert.equal(amb.aba("PREVISAO 60 DIAS").objetos()[6]!["Fonte"], "sazonal (CFSv2)");
  assert.match(d.estacoes["agua viva"].previsaoUrls.sazonal, /^https:\/\/seasonal-api\.open-meteo\.com\/v1\/seasonal\?latitude=-14\.74/);
  const dia9 = d.previsao.dias.find((x: { data: string }) => x.data === "2026-02-09");
  assert.equal(dia9.faixaChuva.modelos, 6);
  // a chance do dia passou a ser a contada nas rodadas do ensemble; a do modelo ficou guardada
  assert.equal(dia9.probPct, 100);
  assert.equal(dia9.probModeloPct, 80);
  assert.equal(dia9.ensemble.p90Mm, 17.8);
  const linha9 = amb.aba("PREVISAO").objetos().find((l) => String(l["Data"]).slice(0, 10) === "2026-02-09")!;
  assert.equal(linha9["Probabilidade (%)"], 100);
  assert.equal(linha9["Chance do modelo (%)"], 80);
  assert.equal(linha9["Ensemble p50 (mm)"], 12);
  assert.equal(linha9["Ensemble rodadas"], 11);
  assert.match(d.estacoes["agua viva"].previsaoUrls.ensemble, /^https:\/\/ensemble-api\.open-meteo\.com\/v1\/ensemble\?latitude=-14\.74/);
  assert.doesNotMatch(d.estacoes["agua viva"].previsaoUrls.diarioSimples, /models=/);
  assert.equal(d.previsao.horas.length, 29) // só as horas a partir de agora (19h de 08/02): 5 de hoje + 24 de amanhã;
  assert.equal(d.previsao.luz.length, 4);
  assert.match(d.estacoes["agua viva"].previsaoUrls.diario, /^https:\/\/api\.open-meteo\.com\/v1\/forecast\?latitude=-14\.74&longitude=-46\.24.*models=best_match/);
  assert.match(d.estacoes["agua viva"].previsaoUrls.horas, /hourly=temperature_2m/);
  // recusas: fazenda desconhecida, resposta sem série diária
  assert.match(amb.post({ s: op, __previsaoDados: { fazenda: "outra", diario: om } }).erro, /Fazenda não encontrada/);
  assert.match(amb.post({ s: op, __previsaoDados: { fazenda: "agua viva", diario: { daily: {} } } }).erro, /série diária/);
  // rodada seguinte sem o sazonal (planilha, pelo Google): os dias dos modelos se renovam e o sazonal fica da rodada anterior
  amb.agoraMs! += 3 * 3600_000;
  amb.respostaHttp = (url) => (url.includes("hourly=") ? { code: 500, corpo: {} } : url.includes("open-meteo") ? { code: 200, corpo: om } : url.includes("inmet") ? { code: 200, corpo: inmet } : { code: 500, corpo: {} });
  const p2 = amb.chamar("atualizarPrevisao") as { longo: { fonte: string }[]; longoDe?: string };
  assert.equal(p2.longo.length, 60);
  assert.equal(p2.longo.filter((x) => x.fonte === "sazonal").length, 54);
  assert.equal(p2.longoDe, "2026-02-08T19:00:00");
});

test("Open-Meteo falhou na rodada: a previsão diária boa anterior fica (só o texto do INMET se renova)", () => {
  const amb = pronto();
  const om = JSON.parse(readFileSync(new URL("./fixtures/previsao_openmeteo_modelos.json", import.meta.url), "utf8"));
  const inmet = JSON.parse(readFileSync(new URL("./fixtures/previsao_inmet.json", import.meta.url), "utf8"));
  amb.respostaHttp = (url) => (url.includes("hourly=") ? { code: 500, corpo: {} } : url.includes("open-meteo") ? { code: 200, corpo: om } : url.includes("inmet") ? { code: 200, corpo: inmet } : { code: 500, corpo: {} });
  amb.chamar("atualizarPrevisao");
  amb.agoraMs! += 3 * 3600_000;
  amb.respostaHttp = (url) => (url.includes("inmet") ? { code: 200, corpo: inmet } : { code: 429, corpo: {} });
  const p = amb.chamar("atualizarPrevisao") as { dias: { data: string; chuvaMm: number | null; resumo?: string }[]; fontes: string[]; diasDe?: string; atualizadoEm: string };
  assert.equal(p.dias.find((x) => x.data === "2026-02-09")!.chuvaMm, 12.4);
  assert.match(p.dias.find((x) => x.data === "2026-02-09")!.resumo!, /pancadas/);
  assert.deepEqual([...p.fontes], ["Open-Meteo (6 modelos)", "INMET"]);
  assert.equal(p.diasDe, "2026-02-08T19:00:00");
  assert.equal(p.atualizadoEm, "2026-02-08T22:00:00");
  const ultimo = amb.aba("LOG").objetos().filter((l) => l["Ação"] === "previsão").pop()!;
  assert.match(String(ultimo["Detalhe"]), /previsão diária: mantive a da rodada 2026-02-08 19:00/);
  // aba PREVISAO continua com os números
  assert.equal(amb.aba("PREVISAO").objetos().find((l) => String(l["Data"]).slice(0, 10) === "2026-02-09")!["Chuva prevista (mm)"], 12.4);
});

test("previsão com vários modelos: faixa e concordância vão para a aba e o app; se o pedido falhar, cai para o melhor ajuste", () => {
  const amb = pronto();
  const omModelos = JSON.parse(readFileSync(new URL("./fixtures/previsao_openmeteo_modelos.json", import.meta.url), "utf8"));
  const om = JSON.parse(readFileSync(new URL("./fixtures/previsao_openmeteo.json", import.meta.url), "utf8"));
  const inmet = JSON.parse(readFileSync(new URL("./fixtures/previsao_inmet.json", import.meta.url), "utf8"));
  amb.respostaHttp = (url) => (url.includes("hourly=") ? { code: 500, corpo: {} } : url.includes("models=") ? { code: 200, corpo: omModelos } : url.includes("open-meteo") ? { code: 200, corpo: om } : url.includes("inmet") ? { code: 200, corpo: inmet } : { code: 500, corpo: {} });
  let p = amb.chamar("atualizarPrevisao") as { dias: { data: string; chuvaMm: number | null; tempo?: string; faixaChuva?: { comChuva: number; modelos: number; minMm: number; maxMm: number }; modelos?: { nome: string }[] }[]; fontes: string[] };
  assert.deepEqual([...p.fontes], ["Open-Meteo (6 modelos)", "INMET"]);
  assert.equal(p.dias[8]!.tempo, "Pancadas de chuva fracas");
  assert.deepEqual({ ...p.dias[8]!.faixaChuva }, { minMm: 0, maxMm: 18.6, medianaMm: 12.4, comChuva: 5, modelos: 6, minComChuvaMm: 6.2 });
  assert.equal(p.dias[8]!.modelos!.length, 6);
  const linha = amb.aba("PREVISAO").objetos().find((l) => String(l["Data"]).slice(0, 10) === "2026-02-09")!;
  assert.equal(linha["Tempo"], "Pancadas de chuva fracas");
  assert.equal(linha["Chuva mín. modelos (mm)"], 0);
  assert.equal(linha["Chuva máx. modelos (mm)"], 18.6);
  assert.equal(linha["Modelos com chuva"], 5);
  assert.equal(linha["Modelos"], 6);
  assert.equal(linha["UR média (%)"], 67);
  assert.equal(linha["Vento máx. (km/h)"], 12);
  assert.equal(linha["ET₀ (mm)"], 4.1);
  assert.equal(linha["Sol (h)"], 7.5);
  assert.equal(linha["UV máx."], 11);
  const adm = entrar(amb, "fabiana", "1234").token;
  const d = amb.get({ acao: "dados", s: adm });
  assert.equal(d.previsao.dias.find((x: { data: string }) => x.data === "2026-02-09").faixaChuva.comChuva, 5);

  // pedido com modelos falha (HTTP 400) → repete só com o melhor ajuste e anota no LOG
  amb.respostaHttp = (url) => (url.includes("hourly=") ? { code: 500, corpo: {} } : url.includes("models=") ? { code: 400, corpo: {} } : url.includes("open-meteo") ? { code: 200, corpo: om } : url.includes("inmet") ? { code: 200, corpo: inmet } : { code: 500, corpo: {} });
  p = amb.chamar("atualizarPrevisao") as typeof p;
  assert.deepEqual([...p.fontes], ["Open-Meteo", "INMET"]);
  assert.equal(p.dias[8]!.faixaChuva, undefined);
  const log = amb.aba("LOG").objetos();
  assert.ok(log.some((l) => /Open-Meteo modelos: HTTP 400 \(usei só o melhor ajuste\)/.test(String(l["Detalhe"]))));
});

test("pivô com latitude/longitude e contorno vai para o resumo; latitude sem longitude é recusada", () => {
  const amb = pronto();
  const adm = entrar(amb, "fabiana", "1234").token;
  const cad = amb.get({ acao: "dados", s: adm }).cadastro;
  const contorno = [[-14.9, -46.25], [-14.9, -46.24], [-14.91, -46.24], [-14.91, -46.25]];
  const r = amb.post({ s: adm, __pivo: { dados: { ...cad.pivos[0], latitude: "-14,905", longitude: "-46,245", contorno: JSON.stringify(contorno) }, original: "Pivô 2" } });
  assert.equal(r.ok, true);
  const p = r.recalculo.resumo.pivos[0];
  assert.equal(p.latitude, -14.905);
  assert.equal(p.longitude, -46.245);
  assert.deepEqual(p.contorno, contorno);
  assert.equal(p.raioM, 400);
  assert.match(amb.post({ s: adm, __pivo: { dados: { ...cad.pivos[0], latitude: "-14,9", longitude: "" }, original: "Pivô 2" } }).erro, /precisam vir juntas/);
});

test("relatório em PDF pelo GET (base64) e pelo menu", () => {
  const amb = pronto();
  const s = entrar(amb, "jose", "4321").token;
  const r = amb.get({ acao: "pdf", s });
  assert.equal(r.ok, true);
  assert.equal(r.nome, "2026-02-08.pdf");
  assert.match(r.url, /drive\.google\.com/);
  assert.match(Buffer.from(r.base64, "base64").toString("utf8"), /^%PDF-FAKE[\s\S]*Manejo de irrigação — 08\/02/);
  amb.alertas.length = 0;
  amb.chamar("menuPdf");
  assert.match(amb.alertas[0]!, /PDF salvo na pasta RELATORIOS:\n2026-02-08\.pdf/);
});

test("rosa dos ventos por período pelo GET", () => {
  const amb = pronto();
  const s = entrar(amb, "jose", "4321").token;
  // três leituras ao vivo com direção nos extras, em dias diferentes
  const base = { chuvaAcumDia: 0, tempC: 25, urPct: 60, radWm2: 300, intervaloMin: 10, fonte: "ecowitt" };
  amb.chamar("gravarLeituras_", [
    { ...base, quando: "2026-02-01T10:01:00", ventoMs: 2, extras: { "wind.wind_direction": 90 } },
    { ...base, quando: "2026-02-02T10:01:00", ventoMs: 4, extras: { "wind.wind_direction": 95 } },
    { ...base, quando: "2026-02-05T10:01:00", ventoMs: 0.5, extras: { "wind.wind_direction": 200 } },
  ]);
  const r = amb.get({ acao: "rosa", s, de: "2026-02-01", ate: "2026-02-03" }).rosa;
  assert.equal(r.total, 2);
  assert.equal(r.predominante, 4); // L
  assert.deepEqual([...r.setores[4].faixas], [0, 1, 1, 0]);
  const r2 = amb.get({ acao: "rosa", s, de: "2026-02-05", ate: "2026-02-05" }).rosa;
  assert.equal(r2.total, 1);
  assert.equal(r2.calmaria, 1);
  // filtro de hora, todo dia: 09:00–11:00 pega as duas leituras das 10h; 18:00–06:00 (vira a meia-noite) não pega nenhuma
  const r3 = amb.get({ acao: "rosa", s, de: "2026-02-01", ate: "2026-02-03", hDe: "09:00", hAte: "11:00" }).rosa;
  assert.equal(r3.total, 2); assert.equal(r3.hDe, "09:00"); assert.equal(r3.hAte, "11:00");
  assert.equal(amb.get({ acao: "rosa", s, de: "2026-02-01", ate: "2026-02-03", hDe: "18:00", hAte: "06:00" }).rosa.total, 0);
  assert.equal(amb.get({ acao: "rosa", s, de: "2026-02-01", ate: "2026-02-03", hDe: "10:30", hAte: "06:00" }).rosa.total, 0);
  assert.equal(amb.get({ acao: "rosa", s, de: "2026-02-01", ate: "2026-02-03", hDe: "22:00", hAte: "10:30" }).rosa.total, 2);
  assert.match(amb.get({ acao: "rosa", s, de: "2026-02-01", ate: "2026-02-03", hDe: "9h" }).erro, /HH:MM/);
  assert.match(amb.get({ acao: "rosa", s, de: "2026-02-05", ate: "2026-02-01" }).erro, /final vem antes/);
  assert.match(amb.get({ acao: "rosa", s, de: "2025-01-01", ate: "2026-02-01" }).erro, /120 dias/);
});

test("lançar pelo percentímetro: a lâmina líquida sai do equipamento e a observação registra", () => {
  const amb = pronto();
  const s = entrar(amb, "jose", "4321").token;
  const r = amb.post({ s, __lancamento: { id: "Pc1", tipo: "irrigacao", pivo: "Pivô 2", data: "2026-02-08", mm: "", percentimetro: "50", obs: "noite" } });
  assert.equal(r.ok, true);
  const l = amb.aba("IRRIGACOES").objetos()[0]!;
  assert.equal(l["Lâmina líquida aplicada (mm)"], 9.4); // 5,56 mm a 100% → 11,1 brutos a 50% × 85%
  assert.match(String(l["Obs."]), /percentímetro 50% \(11\.1 mm brutos\) · noite/);
  assert.match(amb.post({ s, __lancamento: { id: "Pc2", tipo: "irrigacao", pivo: "Pivô 2", data: "2026-02-08", mm: "", percentimetro: "5" } }).erro, /percentímetro/);
});

test("ESTACAO: chuva mínima e horário de ponta entram no cálculo; tarifa de ponta dá a hora de ligar", () => {
  const amb = pronto();
  const cab = amb.aba("PIVOS").getRange(1, 1, 1, amb.aba("PIVOS").getLastColumn()).getValues()[0]!;
  amb.aba("PIVOS").set(2, cab.indexOf("Tarifa na ponta (R$/kWh, vazio = única)") + 1, 2.5);
  const it = amb.chamar<{ itens: { linha: { recomendacao: { ponta: { inicioSugerido: string; custoPiorRs: number }; custoRs: number }; chuva: number; alertas: string[] } }[]; texto: string }>("calcular_", "2026-02-08");
  const l = it.itens[0]!.linha;
  assert.equal(l.recomendacao.ponta.inicioSugerido, "21:00");
  assert.ok(l.recomendacao.ponta.custoPiorRs > l.recomendacao.custoRs);
  assert.match(it.texto, /Ligar às \*21:00\* \(fora da ponta\)/);
  // chuva de 4,3 mm no dia conta (≥ 2); muda o mínimo para 5 e ela deixa de contar
  assert.equal(Math.round(l.chuva * 10) / 10, 4.3);
  setFazenda(amb, "Chuva mínima que conta (mm)", 5);
  const l2 = amb.chamar<{ itens: { linha: { chuva: number; alertas: string[] } }[] }>("calcular_", "2026-02-08").itens[0]!.linha;
  assert.equal(l2.chuva, 0);
  assert.ok(l2.alertas.some((a) => /abaixo de 5 mm/.test(a)));
});

test("sincronização leve: o pedido \"dados\" lê cada aba uma vez só, o \"hash\" não lê LEITURAS e a previsão vai enxuta", () => {
  const amb = pronto();
  amb.aba("FAZENDAS").appendRow(["Novo Pago", "", -15.2, -46.5, 850, 2, "America/Sao_Paulo", "rainfall", "novo@exemplo.com", 3126208, 2, 18, 21]);
  const om = JSON.parse(readFileSync(new URL("./fixtures/previsao_openmeteo_modelos.json", import.meta.url), "utf8"));
  const inmet = JSON.parse(readFileSync(new URL("./fixtures/previsao_inmet.json", import.meta.url), "utf8"));
  const sazonal = JSON.parse(readFileSync(new URL("./fixtures/previsao_sazonal.json", import.meta.url), "utf8"));
  const time = [], a = [], b = [], c = [], e = [], f = [], g = [];
  for (let h = 0; h < 72; h++) { time.push("2026-02-" + String(8 + Math.floor(h / 24)).padStart(2, "0") + "T" + String(h % 24).padStart(2, "0") + ":00"); a.push(24); b.push(70); c.push(1.5); e.push(2); f.push(0); g.push(5); }
  const horas = { hourly: { time, temperature_2m: a, relative_humidity_2m: b, wind_speed_10m: c, wind_gusts_10m: e, precipitation: f, precipitation_probability: g } };
  amb.respostaHttp = (url) => (url.includes("inmet") ? { code: 200, corpo: inmet } : { code: 429, corpo: {} });
  const adm = entrar(amb, "fabiana", "1234").token;
  amb.post({ s: adm, __previsaoDados: { fazenda: "agua viva", diario: om, horas, sazonal } });
  amb.post({ s: adm, __previsaoDados: { fazenda: "novo pago", diario: om, horas, sazonal } });
  // "dados": poucas leituras de planilha (antes: LEITURAS 5×, FAZENDAS 10×, CONFIG APP 6×, CACHE 4×)
  CONTADOR.leituras = 0;
  const d = amb.get({ acao: "dados", s: adm });
  const leiturasDados = CONTADOR.leituras;
  assert.ok(leiturasDados <= 30, "dados fez " + leiturasDados + " leituras de planilha"); // antes da memória por pedido passava de 45
  // "hash": não varre a aba LEITURAS (só pergunta quantas linhas tem)
  CONTADOR.leituras = 0;
  const h = amb.get({ acao: "hash", s: adm });
  assert.ok(h.ok && h.hash === d.hash);
  assert.ok(CONTADOR.leituras <= 8, "hash fez " + CONTADOR.leituras + " leituras de planilha"); // sessão, FAZENDAS e o CACHE; nada da aba LEITURAS
  // previsão enxuta: sem os 60 dias, só de ontem em diante, 50 horas a partir de agora (19h de 08/02), modelos nos 10 primeiros dias
  const pv = d.estacoes["agua viva"].previsao;
  assert.equal(pv.longo, undefined);
  assert.ok(pv.dias.every((x: { data: string }) => x.data >= "2026-02-07"), "dias antigos fora");
  assert.equal(pv.horas.length, 50);
  assert.equal(pv.horas[0].quando, "2026-02-08T19:00");
  assert.ok(pv.dias.filter((x: { modelos?: unknown }) => x.modelos).length <= 10);
  // mas a planilha guarda tudo: os 60 dias continuam na aba
  assert.equal(amb.aba("PREVISAO 60 DIAS").objetos().length, 120);
  // tamanho da resposta: bem abaixo do que ia antes (duas fazendas com tudo passavam de 150 KB)
  assert.ok(JSON.stringify(d).length < 90000, "resposta com " + JSON.stringify(d).length + " caracteres");
});

test("placar dos modelos: depois de 5 dias medidos, quem acertou mais ganha peso e a previsão vira o consenso ponderado", () => {
  const amb = pronto();
  const om = JSON.parse(readFileSync(new URL("./fixtures/previsao_openmeteo_modelos.json", import.meta.url), "utf8"));
  const inmet = JSON.parse(readFileSync(new URL("./fixtures/previsao_inmet.json", import.meta.url), "utf8"));
  amb.respostaHttp = (url) => (url.includes("hourly=") ? { code: 500, corpo: {} } : url.includes("open-meteo") ? { code: 200, corpo: om } : url.includes("inmet") ? { code: 200, corpo: inmet } : { code: 500, corpo: {} });
  // a estação mede exatamente o que o ECMWF previu (fixture: 1,2× o melhor ajuste); GEM nunca vê chuva, GFS vê metade
  const clima = amb.aba("CLIMA");
  const d = om.daily;
  for (let i = 7; i < 14; i++) clima.appendRow([d.time[i], d.temperature_2m_max_ecmwf_ifs025[i], d.temperature_2m_min_ecmwf_ifs025[i], 25, 60, 2, 20, d.precipitation_sum_ecmwf_ifs025[i], 144, "", 4.5, 4.2, 8, 12.5, "Água Viva"]);
  // 7 rodadas, uma por dia (08 a 14/02)
  for (let r = 0; r < 7; r++) {
    amb.agoraMs = deLocal("2026-02-" + String(8 + r).padStart(2, "0") + "T09:00:00", "America/Sao_Paulo");
    amb.chamar("atualizarPrevisao");
  }
  const modelos = amb.aba("PREVISAO MODELOS").objetos();
  assert.ok(modelos.length > 60, "registros por modelo: " + modelos.length); // o fixture só vai até 14/02
  assert.ok(modelos.every((l) => String(l["Dia previsto"]).slice(0, 10) > String(l["Emitida em"]).slice(0, 10)));
  const placar = amb.aba("PESOS MODELOS").objetos();
  assert.equal(placar.length, 6);
  assert.equal(placar[0]!["Modelo"], "ECMWF"); // maior peso primeiro
  assert.equal(placar[0]!["Vale?"], "SIM");
  assert.ok(Number(placar[0]!["Peso (%)"]) > Number(placar[placar.length - 1]!["Peso (%)"]));
  assert.ok(Number(placar[0]!["Erro chuva (mm)"]) < 0.2, "ECMWF erro " + placar[0]!["Erro chuva (mm)"]);
  assert.ok(Number(placar.find((l) => l["Modelo"] === "GEM")!["Acerto chove/não chove (%)"]) < 100);
  const adm = entrar(amb, "fabiana", "1234").token;
  const dados = amb.get({ acao: "dados", s: adm });
  const pv = dados.previsao;
  assert.equal(pv.pesos.suficiente, true);
  assert.ok(pv.pesos.diasComparados >= 5);
  assert.ok(pv.fontes.includes("consenso ponderado"));
  // o dia 14/02: melhor ajuste 15 mm; consenso puxa para o ECMWF (18 mm) e fica acima de 15
  const dia14 = pv.dias.find((x: { data: string }) => x.data === "2026-02-14");
  assert.equal(dia14.modeloMm, 15);
  assert.ok(dia14.chuvaMm > 15 && dia14.chuvaMm <= 18, "consenso " + dia14.chuvaMm);
  assert.equal(dia14.consenso.modelos, 4); // GEM e Météo-France não chegam a 14/02 no fixture
  assert.equal(amb.aba("PREVISAO").objetos().find((l) => String(l["Data"]).slice(0, 10) === "2026-02-14")!["Melhor ajuste (mm)"], 15);
  // "ontem, previsto × medido": rodada da véspera (13/02 emitida em 13/02? não: a de 12/02) contra a aba CLIMA
  const ontem = pv.ontem;
  assert.ok(ontem && ontem.data === "2026-02-13" && ontem.emissao === "2026-02-12", JSON.stringify(ontem));
  assert.equal(ontem.fonte, "estação");
  assert.ok(["acertou", "parcial", "errou", "indefinida"].includes(ontem.veredito));
  // placar dos últimos 7 dias: dias com previsão da véspera e medição (09 a 13/02 = 5 dias; 07 e 08/02 sem rodada da véspera)
  const ps = pv.placarSemana;
  assert.equal(ps.dias.length, 7);
  assert.equal(ps.dias[6].data, "2026-02-13");
  assert.equal(ps.conferidos, 5);
  assert.equal(ps.acertou + ps.parcial + ps.errou + ps.indefinida, 5);
  assert.equal(ps.dias.filter((x: { veredito: string | null }) => x.veredito === null).length, 2);
  assert.ok(/choveu|não choveu/.test(ontem.texto), ontem.texto);
  // primeiro dia (sem história): pesos iguais e nada de consenso
  const amb2 = pronto();
  amb2.respostaHttp = amb.respostaHttp;
  const p1 = amb2.chamar("atualizarPrevisao") as { pesos: { suficiente: boolean; diasComparados: number }; dias: { consenso?: unknown }[] };
  assert.equal(p1.pesos.suficiente, false);
  assert.equal(p1.pesos.diasComparados, 0);
  assert.ok(p1.dias.every((x) => x.consenso === undefined));
});

test("INMET: lista as estações próximas, baixa as medições da estação escolhida e usa no placar quando a fazenda não mediu", () => {
  const amb = pronto();
  const estacoes = [
    { CD_ESTACAO: "A036", DC_NOME: "POSSE", SG_ESTADO: "GO", VL_LATITUDE: "-14.09", VL_LONGITUDE: "-46.37", CD_SITUACAO: "Operante" },
    { CD_ESTACAO: "A545", DC_NOME: "CHAPADA GAUCHA", SG_ESTADO: "MG", VL_LATITUDE: "-15.30", VL_LONGITUDE: "-45.62", CD_SITUACAO: "Operante" },
    { CD_ESTACAO: "A001", DC_NOME: "BRASILIA", SG_ESTADO: "DF", VL_LATITUDE: "-15.79", VL_LONGITUDE: "-47.93", CD_SITUACAO: "Operante" },
  ];
  // medições horárias (UTC) de 01 a 09/02: chove 10 mm no dia local 09/02 (UTC 13h = 10h local), 0 nos outros
  const horas: Record<string, string>[] = [];
  for (let d = 1; d <= 10; d++) for (let h = 0; h < 24; h++) horas.push({ DT_MEDICAO: "2026-02-" + String(d).padStart(2, "0"), HR_MEDICAO: String(h).padStart(2, "0") + "00", CHUVA: d === 9 && h === 13 ? "10.0" : "0.0", TEM_MAX: String(22 + h / 2), TEM_MIN: String(20 + h / 2) });
  const om = JSON.parse(readFileSync(new URL("./fixtures/previsao_openmeteo_modelos.json", import.meta.url), "utf8"));
  const inmetPrev = JSON.parse(readFileSync(new URL("./fixtures/previsao_inmet.json", import.meta.url), "utf8"));
  amb.respostaHttp = (url) => (url.includes("/estacoes/T") ? { code: 200, corpo: estacoes } : url.includes("apitempo.inmet.gov.br/estacao/") ? { code: 200, corpo: horas } : url.includes("apiprevmet3") ? { code: 200, corpo: inmetPrev } : url.includes("hourly=") ? { code: 500, corpo: {} } : url.includes("open-meteo") ? { code: 200, corpo: om } : { code: 500, corpo: {} });
  // menu: estações próximas (Posse a ~73 km, Chapada Gaúcha a ~93 km)
  amb.chamar("menuEstacoesInmet");
  const logEst = amb.aba("LOG").objetos().filter((l) => l["Ação"] === "INMET estações").pop()!;
  assert.match(String(logEst["Detalhe"]), /Água Viva:.*A036 — POSSE\/GO · 7\d km · Operante.*A545 — CHAPADA GAUCHA\/MG · 9\d km/);
  // sem código ainda: nada baixado
  assert.equal(amb.chamar("atualizarClimaInmet"), null);
  // código na aba FAZENDAS → baixa e grava por dia local
  const faz = amb.aba("FAZENDAS"); const cab = faz.getRange(1, 1, 1, faz.getLastColumn()).getValues()[0]!;
  let col = cab.indexOf("Estação INMET (código, ex.: A036)");
  if (col < 0) { col = cab.length; faz.getRange(1, col + 1).setValue("Estação INMET (código, ex.: A036)"); }
  faz.getRange(2, col + 1).setValue("a036");
  const r = amb.chamar("atualizarClimaInmet") as { ok: string[]; erros: string[] };
  assert.deepEqual([...r.erros], [], JSON.stringify(r)); // (cópia: a lista vem de outro contexto do VM)
  assert.match(r.ok[0]!, /Água Viva: \d+ dias \(A036\)/);
  const ci = amb.aba("CLIMA INMET").objetos();
  const dia9 = ci.find((l) => String(l["Data"]).slice(0, 10) === "2026-02-09")!;
  assert.equal(dia9["Chuva (mm)"], 10);
  assert.equal(dia9["Horas medidas"], 24);
  assert.equal(dia9["Estação"], "A036");
  assert.ok(amb.urls.some((u) => /apitempo\.inmet\.gov\.br\/estacao\/2025-12-30\/2026-02-09\/A036$/.test(u)), amb.urls.filter((u) => u.includes("apitempo")).join("\n"));
  // o INMET devolve 204 para data final no futuro: a planilha tenta até hoje e depois até ontem
  const antes = amb.urls.length;
  amb.respostaHttp = (url) => (url.includes("apitempo.inmet.gov.br/estacao/") ? (/\/2026-02-0[89]\/A036$/.test(url) ? { code: 204, corpo: {} } : { code: 200, corpo: horas }) : { code: 500, corpo: {} });
  const r2 = amb.chamar("atualizarClimaInmet") as { ok: string[]; erros: string[] };
  assert.deepEqual([...r2.erros], []);
  assert.deepEqual(amb.urls.slice(antes).map((u) => u.replace(/^.*\/estacao\//, "")), ["2025-12-30/2026-02-09/A036", "2025-12-30/2026-02-08/A036", "2025-12-30/2026-02-07/A036"]);
  // 204 em tudo: erro explicado
  amb.respostaHttp = () => ({ code: 204, corpo: {} });
  const r3 = amb.chamar("atualizarClimaInmet") as { ok: string[]; erros: string[] };
  assert.match(r3.erros[0]!, /não devolveu medições para a estação A036 \(HTTP 204\): confira o código/);
  // placar: a fazenda não tem CLIMA para 09/02 → o INMET preenche (10 mm) e os modelos são comparados com isso
  amb.respostaHttp = (url) => (url.includes("/estacoes/T") ? { code: 200, corpo: estacoes } : url.includes("apitempo.inmet.gov.br/estacao/") ? { code: 200, corpo: horas } : url.includes("apiprevmet3") ? { code: 200, corpo: inmetPrev } : url.includes("hourly=") ? { code: 500, corpo: {} } : url.includes("open-meteo") ? { code: 200, corpo: om } : { code: 500, corpo: {} });
  amb.aba("CLIMA").clearContents();
  amb.aba("CLIMA").appendRow(["Data", "Tmax", "Tmin", "Tmed", "UR", "Vento", "Radiação (MJ/m²)", "Chuva (mm)", "Leituras (eq. 10 min)", "Estimado", "ET0 PM (mm)", "ET0 Hargreaves (mm)", "Horas de sol", "Fotoperíodo (h)", "Fazenda"]);
  for (let rnd = 0; rnd < 3; rnd++) { amb.agoraMs = deLocal("2026-02-" + String(7 + rnd).padStart(2, "0") + "T09:00:00", "America/Sao_Paulo"); amb.chamar("atualizarPrevisao"); }
  const placar = amb.aba("PESOS MODELOS").objetos();
  assert.ok(placar.length >= 2);
  assert.ok(Number(placar[0]!["Dias comparados"]) >= 1, JSON.stringify(placar[0]));
  // o app recebe o INMET da fazenda (últimos dias) para a tabela "chuva confirmada"
  const adm = entrar(amb, "fabiana", "1234").token;
  const d = amb.get({ acao: "dados", s: adm });
  assert.equal(d.estacoes["agua viva"].inmet.codigo, "A036");
  assert.ok(d.estacoes["agua viva"].inmet.dias.length >= 7 && d.estacoes["agua viva"].inmet.dias.length <= 8);
  assert.equal(d.estacoes["agua viva"].inmet.dias.find((x: { data: string }) => x.data === "2026-02-09").chuvaMm, 10);
});

test("acao=fis: a planilha busca no Sentinel Hub as estatísticas do índice dentro do pivô (polígono, 10 m, 90 dias)", () => {
  const amb = pronto();
  const cfgAba = amb.aba("CONFIG APP"), chaves = cfgAba.dados.map((l) => String(l[0]));
  cfgAba.set(chaves.indexOf("COPERNICUS INSTANCE ID") + 1, 2, "a1b2-c3d4");
  const resposta = { C0: [{ date: "2026-02-03", basicStats: { min: 0.05, max: 0.08, mean: 0.064, stDev: 0.006 } }] };
  amb.respostaHttp = (url) => (url.includes("/ogc/fis/a1b2-c3d4") ? { code: 200, corpo: resposta } : { code: 500, corpo: {} });
  // o pivô precisa de posição (centro + raio, ou contorno do KMZ)
  const adm = entrar(amb, "fabiana", "1234").token;
  const cad = amb.get({ acao: "dados", s: adm }).cadastro;
  amb.post({ s: adm, __pivo: { dados: { ...cad.pivos[0], latitude: "-14,9", longitude: "-46,3", raioM: "400" }, original: "Pivô 2" } });
  const op = entrar(amb, "jose", "4321").token;
  assert.match(amb.get({ acao: "fis", s: op, pivo: "Pivô 1", indice: "ndvi" }).erro || "", /não tem posição|não encontrado/);
  const r = amb.get({ acao: "fis", s: op, pivo: "Pivô 2", indice: "ndmi", fim: "2026-02-08" });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.fis.C0[0].date, "2026-02-03");
  const url = amb.urls.find((u) => u.includes("/ogc/fis/"))!;
  assert.match(url, /LAYER=VEGETATION_INDEX&CRS=CRS:84&TIME=2025-11-10\/2026-02-08&RESOLUTION=10m&MAXCC=60&BINS=20&GEOMETRY=POLYGON\(\(/);
  assert.match(url, /&EVALSCRIPT=/);
  const evalscript = Buffer.from(decodeURIComponent(url.split("EVALSCRIPT=")[1]!), "base64").toString("utf8");
  assert.match(evalscript, /B11\) \/ \(s\.B08 \+ s\.B11\)/); // NDMI
  // pivô desconhecido, índice sem fórmula, sem Instance ID
  assert.match(amb.get({ acao: "fis", s: op, pivo: "Inexistente", indice: "ndvi" }).erro, /Pivô não encontrado/);
  assert.match(amb.get({ acao: "fis", s: op, pivo: "Pivô 2", indice: "cor" }).erro, /sem fórmula/);
  // com contorno do KMZ (JSON em texto no cadastro) o polígono é o próprio contorno
  amb.post({ s: adm, __pivo: { dados: { ...cad.pivos[0], latitude: "-14,9", longitude: "-46,3", raioM: "400", contorno: JSON.stringify([[-14.9, -46.3], [-14.9, -46.29], [-14.89, -46.29], [-14.89, -46.3]]) }, original: "Pivô 2" } });
  amb.urls.length = 0;
  assert.equal(amb.get({ acao: "fis", s: op, pivo: "Pivô 2", indice: "ndvi" }).ok, true);
  assert.match(amb.urls.find((u) => u.includes("/ogc/fis/"))!, /GEOMETRY=POLYGON\(\(-46\.300000%20-14\.900000%2C-46\.290000%20-14\.900000%2C-46\.290000%20-14\.890000%2C-46\.300000%20-14\.890000%2C-46\.300000%20-14\.900000\)\)/);
  cfgAba.set(chaves.indexOf("COPERNICUS INSTANCE ID") + 1, 2, "");
  assert.match(amb.get({ acao: "fis", s: op, pivo: "Pivô 2", indice: "ndvi" }).erro, /Sem Instance ID/);
});

test("cache grande: duas fazendas com 6 modelos, 21 dias, 72 h e várias rodadas passam de 50.000 caracteres — o CACHE vai em pedaços", () => {
  const amb = pronto();
  amb.aba("FAZENDAS").appendRow(["Novo Pago", "", -15.2, -46.5, 850, 2, "America/Sao_Paulo", "rainfall", "novo@exemplo.com", 3126208, 2, 18, 21]);
  const om = JSON.parse(readFileSync(new URL("./fixtures/previsao_openmeteo_modelos.json", import.meta.url), "utf8"));
  const inmet = JSON.parse(readFileSync(new URL("./fixtures/previsao_inmet.json", import.meta.url), "utf8"));
  // resposta mais longa que a da vida real (21 dias): repete a série do fixture
  const d = om.daily; const n = d.time.length;
  for (const k of Object.keys(d)) if (k !== "time") d[k] = d[k].concat(d[k].slice(0, 7));
  d.time = d.time.concat(Array.from({ length: 7 }, (_, i) => "2026-02-" + String(15 + i).padStart(2, "0")));
  const time = [], a = [], b = [], c = [], e = [], f = [], g = [];
  for (let h = 0; h < 72; h++) { time.push("2026-02-" + String(8 + Math.floor(h / 24)).padStart(2, "0") + "T" + String(h % 24).padStart(2, "0") + ":00"); a.push(24); b.push(70); c.push(1.5); e.push(2); f.push(0); g.push(5); }
  const horas = { hourly: { time, temperature_2m: a, relative_humidity_2m: b, wind_speed_10m: c, wind_gusts_10m: e, precipitation: f, precipitation_probability: g } };
  amb.respostaHttp = (url) => (url.includes("hourly=") ? { code: 200, corpo: horas } : url.includes("open-meteo") ? { code: 200, corpo: om } : url.includes("inmet") ? { code: 200, corpo: inmet } : { code: 500, corpo: {} });
  for (let r = 0; r < 4; r++) { amb.chamar("atualizarPrevisao"); amb.agoraMs! += 86400000; }
  const cache = amb.aba("CACHE");
  const total = String(cache.getRange(2, 1).getValue()).length + String(cache.getRange(2, 2).getValue()).length + String(cache.getRange(2, 3).getValue()).length;
  assert.ok(total > 50000, "o teste precisa de um cache maior que uma célula: " + total);
  assert.ok(String(cache.getRange(2, 1).getValue()).length <= 40000);
  const adm = entrar(amb, "fabiana", "1234").token;
  const dados = amb.get({ acao: "dados", s: adm });
  assert.equal(dados.ok, true);
  assert.equal(dados.estacoes["novo pago"].previsao.dias.length, 11); // de ontem (11/02, 4 rodadas depois) a 21/02
  assert.equal(dados.estacoes["agua viva"].previsao.horas.length, 0) // as horas do fixture ficaram no passado (relógio avançou 4 dias): o app não recebe hora velha;
  assert.equal(amb.get({ acao: "hash", s: adm }).ok, true);
  // o cache "diminuindo" (rodada menor) não deixa sobras das colunas antigas
  amb.respostaHttp = (url) => (url.includes("inmet") ? { code: 200, corpo: inmet } : { code: 429, corpo: {} });
  amb.chamar("atualizarPrevisao");
  assert.equal(amb.get({ acao: "dados", s: adm }).estacoes["novo pago"].previsao.dias.length, 11); // manteve a diária boa
});

test("duas fazendas: cada usuário vê só a sua; talhão sem pivô tem só o relatório do ciclo", () => {
  const amb = pronto();
  // segunda fazenda sem estação: o clima vem do Open-Meteo (92 dias passados)
  const faz = amb.aba("FAZENDAS");
  faz.appendRow(["Novo Pago", "", -15.2, -46.5, 850, 2, "America/Sao_Paulo", "rainfall", "novo@exemplo.com", 3126208, 2, 18, 21]);
  const time: string[] = [], tmax: number[] = [], tmin: number[] = [], tmean: number[] = [], ur: number[] = [], vento: number[] = [], rad: number[] = [], chuva: number[] = [], et0: number[] = [], sol: number[] = [];
  for (let i = 92; i >= -1; i--) {
    const d = new Date(Date.parse("2026-02-08T00:00:00Z") - i * 86400000).toISOString().slice(0, 10);
    time.push(d); tmax.push(30); tmin.push(18); tmean.push(24); ur.push(60); vento.push(2); rad.push(20); chuva.push(i % 7 === 0 ? 8 : 0); et0.push(4.2); sol.push(8 * 3600);
  }
  const omDiario = { daily: { time, temperature_2m_max: tmax, temperature_2m_min: tmin, temperature_2m_mean: tmean, relative_humidity_2m_mean: ur, wind_speed_10m_mean: vento, shortwave_radiation_sum: rad, precipitation_sum: chuva, et0_fao_evapotranspiration: et0, sunshine_duration: sol } };
  amb.respostaHttp = (url) => (url.includes("past_days=92") ? { code: 200, corpo: omDiario } : { code: 500, corpo: {} });
  // áreas da fazenda nova: um pivô (copiando o Pivô 2) e um talhão só com cultura e plantio
  const adm = entrar(amb, "fabiana", "1234").token;
  const cad = amb.get({ acao: "dados", s: adm }).cadastro;
  assert.deepEqual([...cad.fazendas.map((f: { nome: string }) => f.nome)], ["Água Viva", "Novo Pago"]);
  let r = amb.post({ s: adm, __pivo: { dados: { ...cad.pivos[0], nome: "Pivô 1", fazenda: "Novo Pago", plantio: "2026-01-10", inicioBalanco: "2026-01-10" }, original: null } });
  assert.equal(r.ok, true, r.erro);
  r = amb.post({ s: adm, __pivo: { dados: { nome: "Talhão 1", fazenda: "Novo Pago", tipo: "talhão", ativo: "SIM", cultura: "milho", plantio: "2026-01-05", palhada: "NÃO" }, original: null } });
  assert.equal(r.ok, true, r.erro);
  // mesmo nome em fazendas diferentes é permitido
  r = amb.post({ s: adm, __pivo: { dados: { ...cad.pivos[0], nome: "Pivô 2", fazenda: "Novo Pago" }, original: null } });
  assert.equal(r.ok, true, r.erro);
  assert.match(amb.post({ s: adm, __pivo: { dados: { ...cad.pivos[0], nome: "Pivô 2", fazenda: "Novo Pago" }, original: null } }).erro, /Já existe uma área chamada Pivô 2 nessa fazenda/);

  const calc = amb.chamar<{ fazendas: { cfg: { nome: string }; itens: { pivo: { nome: string; semBalanco: boolean }; linha?: unknown; aviso?: string; ciclo: { grausDia: number; horasSolAcumH: number | null; fotoperiodoAcumH: number } }[]; assunto: string; texto: string }[] }>("calcular_", "2026-02-08");
  assert.deepEqual([...calc.fazendas.map((f) => f.cfg.nome)], ["Água Viva", "Novo Pago"]);
  const np = calc.fazendas[1]!;
  assert.match(np.assunto, /Manejo 08\/02 · Novo Pago/);
  const talhao = np.itens.find((i) => i.pivo.nome === "Talhão 1")!;
  assert.equal(talhao.pivo.semBalanco, true);
  assert.equal(talhao.linha, undefined);
  assert.match(talhao.aviso!, /talhão sem balanço/);
  assert.equal(talhao.ciclo.grausDia, 35 * 14); // 35 dias (05/01–08/02) × (24 − 10)
  assert.equal(talhao.ciclo.horasSolAcumH, 35 * 8);
  assert.match(np.texto, /🌱 \*Talhão 1\* — Milho \(talhão\)[\s\S]*Ciclo 35 d: 490 GD/);
  const p1 = np.itens.find((i) => i.pivo.nome === "Pivô 1")!;
  assert.ok(p1.linha, "pivô da fazenda sem estação tem balanço pelo Open-Meteo");
  assert.ok((p1.linha as { alertas: string[] }).alertas.some((a) => /Open-Meteo/.test(a)));

  // operador restrito ao Novo Pago
  amb.aba("USUÁRIOS APP").appendRow(["Carlos", "carlos", "OPERADOR", "9999", "", "SIM", 1, "", "Novo Pago"]);
  const op = entrar(amb, "carlos", "9999").token;
  const d = amb.get({ acao: "dados", s: op });
  assert.deepEqual([...d.fazendas.map((f: { nome: string }) => f.nome)], ["Novo Pago"]);
  assert.deepEqual([...d.resumo.pivos.map((p: { nome: string }) => p.nome)].sort(), ["Pivô 1", "Pivô 2", "Talhão 1"]);
  assert.ok(d.resumo.pivos.every((p: { fazenda: string }) => p.fazenda === "Novo Pago"));
  assert.deepEqual([...d.cadastro.pivos.map((p: { nome: string }) => p.nome)].sort(), ["Pivô 1", "Pivô 2", "Talhão 1"]);
  assert.equal(d.estacoes["novo pago"].temEstacao, false);
  // lançar na fazenda do outro: recusa; na própria, com o nome repetido, precisa dizer a fazenda
  assert.match(amb.post({ s: op, __lancamento: { id: "L1", tipo: "irrigacao", pivo: "Pivô 2", data: "2026-02-08", mm: "10", fazenda: "Água Viva" } }).erro, /não tem acesso à fazenda/);
  assert.match(amb.post({ s: op, __lancamento: { id: "L1", tipo: "irrigacao", pivo: "Pivô 2", data: "2026-02-08", mm: "10" } }).erro, /mais de uma área chamada/);
  const ok = amb.post({ s: op, __lancamento: { id: "L1", tipo: "irrigacao", pivo: "Pivô 2", data: "2026-02-08", mm: "10", fazenda: "Novo Pago" } });
  assert.equal(ok.ok, true, ok.erro);
  assert.equal(amb.aba("IRRIGACOES").objetos()[0]!["Fazenda"], "Novo Pago");
  assert.match(amb.post({ s: op, __lancamento: { id: "L2", tipo: "irrigacao", pivo: "Talhão 1", data: "2026-02-08", mm: "10", fazenda: "Novo Pago" } }).erro, /talhão sem balanço/);
  // o admin (sem restrição) vê tudo, e a irrigação ficou na área certa
  const tudo = amb.get({ acao: "dados", s: adm });
  assert.equal(tudo.resumo.pivos.length, 4);
  const p2np = tudo.resumo.pivos.find((p: { nome: string; fazenda: string }) => p.nome === "Pivô 2" && p.fazenda === "Novo Pago");
  const p2av = tudo.resumo.pivos.find((p: { nome: string; fazenda: string }) => p.nome === "Pivô 2" && p.fazenda === "Água Viva");
  assert.equal(p2np.irrigacao, 10);
  assert.equal(p2av.irrigacao, 0);
  assert.equal(tudo.lancamentos[0].fazenda, "Novo Pago");
  // histórico e rosa respeitam a fazenda
  assert.match(amb.get({ acao: "historico", s: op, pivo: "Pivô 2", fazenda: "Água Viva" }).erro, /não tem acesso/);
  assert.equal(amb.get({ acao: "historico", s: op, pivo: "Pivô 2", fazenda: "Novo Pago" }).historico.fazenda, "Novo Pago");
});

test("reservatório: pivô abastecido por piscinão, nível lançado, volume estimado e dias de irrigação", () => {
  const amb = pronto();
  amb.aba("RESERVATORIOS").appendRow(["Água Viva", "Piscinão 1", 20000, 200, 10, 2000, "bomba do rio"]);
  const adm = entrar(amb, "fabiana", "1234").token;
  const cad = amb.get({ acao: "dados", s: adm }).cadastro;
  assert.deepEqual([...cad.reservatorios.map((r: { nome: string; volumeUtilM3: number }) => [r.nome, r.volumeUtilM3])], [["Piscinão 1", 20000]]);
  // fonte que não existe é recusada; a certa (sem acento, caixa diferente) é aceita
  assert.match(amb.post({ s: adm, __pivo: { dados: { ...cad.pivos[0], fonte: "Piscinão 9" }, original: "Pivô 2" } }).erro, /fonte de água "Piscinão 9" não está na aba RESERVATORIOS/);
  let r = amb.post({ s: adm, __pivo: { dados: { ...cad.pivos[0], fonte: "piscinao 1" }, original: "Pivô 2" } });
  assert.equal(r.ok, true, r.erro);
  assert.equal(amb.aba("PIVOS").objetos()[0]!["Fonte de água (vazio = direto)"], "piscinao 1");
  // nível de 60 % no dia 05 e uma irrigação de 10 mm no dia 06
  r = amb.post({ s: adm, __lancamento: { id: "N1", tipo: "nivel", pivo: "Piscinão 1", data: "2026-02-05", nivel: "60", obs: "régua" } });
  assert.equal(r.ok, true, r.erro);
  assert.equal(amb.aba("NIVEL RESERVATORIO").objetos()[0]!["Nível (%)"], 60);
  assert.equal(amb.aba("NIVEL RESERVATORIO").objetos()[0]!["Fazenda"], "Água Viva");
  assert.match(amb.post({ s: adm, __lancamento: { id: "N2", tipo: "nivel", pivo: "Piscinão 1", data: "2026-02-05", nivel: "140" } }).erro, /O nível deve ser um número entre 0 e 100/);
  r = amb.post({ s: adm, __lancamento: { id: "L1", tipo: "irrigacao", pivo: "Pivô 2", data: "2026-02-06", mm: "10" } });
  assert.equal(r.ok, true, r.erro);

  const calc = amb.chamar<{ fazendas: { reservatorios: { nome: string; volumeM3: number; pct: number; reposicaoDiaM3: number; retiradoDesdeNivelM3: number; demandaDiaM3: number; pivos: string[]; diasAutonomia: number | null; semaforo: string }[]; texto: string; html: string }[] }>("calcular_", "2026-02-08");
  const b = calc.fazendas[0]!.reservatorios[0]!;
  assert.equal(b.nome, "Piscinão 1");
  assert.deepEqual([...b.pivos], ["Pivô 2"]);
  // Pivô 2: raio 400 m → 50,27 ha; 10 mm líquidos ÷ 0,85 × 50,27 × 10 = 5.914 m³
  assert.equal(b.retiradoDesdeNivelM3, 5914);
  assert.equal(b.reposicaoDiaM3, 2000);
  assert.equal(b.volumeM3, 12000 + 3 * 2000 - 5914);
  assert.equal(b.pct, 60);
  assert.ok(b.demandaDiaM3 > 0);
  assert.ok(b.diasAutonomia === null || b.diasAutonomia > 0);
  assert.match(calc.fazendas[0]!.texto, /\*Piscinão 1\* — 12\.086 m³ \(60% de 20\.000 m³\) · nível 60% lançado 05\/02[\s\S]*Entra 2\.000 m³\/dia na bomba · Pivô 2 consome/);
  assert.match(calc.fazendas[0]!.html, /🏞 Piscinão 1/);
  assert.match(calc.fazendas[0]!.texto, /água do Piscinão 1/);

  const d = amb.get({ acao: "dados", s: adm });
  assert.equal(d.resumo.reservatorios.length, 1);
  assert.equal(d.resumo.reservatorios[0].chaveFazenda, "agua viva");
  assert.equal(d.resumo.pivos.find((p: { nome: string }) => p.nome === "Pivô 2").fonte, "Piscinão 1");
  const niv = d.lancamentos.find((l: { id: string }) => l.id === "N1");
  assert.equal(niv.tipo, "nivel");
  assert.equal(niv.pivo, "Piscinão 1");
  assert.deepEqual([...niv.valores], [60, "régua"]);
  // apagar o nível: o reservatório fica "sem nível lançado"
  r = amb.post({ s: adm, __apagar: { id: "N1" } });
  assert.equal(r.ok, true, r.erro);
  assert.equal(r.resumo.reservatorios[0].volumeM3, null);
  assert.equal(r.resumo.reservatorios[0].semaforo, "sem");
  // painel tem a linha do reservatório
  assert.ok(amb.aba("PAINEL").dados.some((l) => String(l[0]).includes("Piscinão 1")));
});

test("cadastro do piscinão pelo app: cria, renomeia (pivô acompanha), não apaga em uso, apaga livre", () => {
  const amb = pronto();
  const adm = entrar(amb, "fabiana", "1234").token;
  const op = entrar(amb, "jose", "4321").token;
  assert.match(amb.post({ s: op, __reservatorio: { dados: { nome: "Piscinão 1", volumeUtilM3: "20000" } } }).erro, /Só o administrador/);
  assert.match(amb.post({ s: adm, __reservatorio: { dados: { nome: "Piscinão 1", volumeUtilM3: "" } } }).erro, /volume útil/);
  let r = amb.post({ s: adm, __reservatorio: { dados: { nome: "Piscinão 1", volumeUtilM3: "20000", bombaM3h: "200", horasBombaDia: "10", reservaMinM3: "2000", obs: "rio" }, original: null } });
  assert.equal(r.ok, true, r.erro);
  assert.deepEqual([...r.cadastro.reservatorios.map((x: { nome: string; volumeUtilM3: number; bombaM3h: number; horasBombaDia: number; reservaMinM3: number }) => [x.nome, x.volumeUtilM3, x.bombaM3h, x.horasBombaDia, x.reservaMinM3])], [["Piscinão 1", 20000, 200, 10, 2000]]);
  assert.equal(amb.aba("RESERVATORIOS").objetos()[0]!["Fazenda"], "Água Viva");
  assert.match(amb.post({ s: adm, __reservatorio: { dados: { nome: "piscinao 1", volumeUtilM3: "500" }, original: null } }).erro, /Já existe um piscinão chamado/);
  // pivô ligado; renomear o piscinão leva o pivô junto
  const cad = amb.get({ acao: "dados", s: adm }).cadastro;
  r = amb.post({ s: adm, __pivo: { dados: { ...cad.pivos[0], fonte: "Piscinão 1" }, original: "Pivô 2" } });
  assert.equal(r.ok, true, r.erro);
  r = amb.post({ s: adm, __reservatorio: { dados: { nome: "Piscinão do rio", volumeUtilM3: "25000", bombaM3h: "200", horasBombaDia: "12" }, original: "Piscinão 1" } });
  assert.equal(r.ok, true, r.erro);
  assert.equal(r.cadastro.reservatorios.length, 1);
  assert.equal(r.cadastro.reservatorios[0].volumeUtilM3, 25000);
  assert.equal(r.cadastro.pivos[0].fonte, "Piscinão do rio");
  assert.match(amb.post({ s: adm, __reservatorio: { apagar: true, nome: "Piscinão do rio" } }).erro, /Tire o piscinão dos pivôs Pivô 2 antes de apagar/);
  r = amb.post({ s: adm, __pivo: { dados: { ...cad.pivos[0], fonte: "" }, original: "Pivô 2" } });
  assert.equal(r.ok, true, r.erro);
  r = amb.post({ s: adm, __reservatorio: { apagar: true, nome: "Piscinão do rio" } });
  assert.equal(r.ok, true, r.erro);
  assert.equal(r.cadastro.reservatorios.length, 0);
  assert.equal(amb.aba("RESERVATORIOS").getLastRow(), 1);
});

test("CONFIG APP: Instance ID do Copernicus chega ao app (vazio = só MODIS)", () => {
  const amb = pronto();
  const adm = entrar(amb, "fabiana", "1234").token;
  let d = amb.get({ acao: "dados", s: adm });
  assert.equal(d.copernicus.instancia, "");
  assert.deepEqual({ ...d.copernicus.camadas }, { ndvi: "VEGETATION_INDEX", ndmi: "MOISTURE_INDEX", cir: "COLOR_INFRARED", cor: "TRUE_COLOR" });
  const cfg = amb.aba("CONFIG APP");
  const linhas = cfg.dados.map((l) => String(l[0]));
  assert.ok(linhas.includes("COPERNICUS INSTANCE ID") && linhas.includes("COPERNICUS CAMADA NDVI"), "chaves criadas no instalar");
  cfg.set(linhas.indexOf("COPERNICUS INSTANCE ID") + 1, 2, " a1b2-c3d4 ");
  cfg.set(linhas.indexOf("COPERNICUS CAMADA NDVI") + 1, 2, "NDVI-FAZENDA");
  d = amb.get({ acao: "dados", s: adm });
  assert.equal(d.copernicus.instancia, "a1b2-c3d4");
  assert.equal(d.copernicus.camadas.ndvi, "NDVI-FAZENDA");
});

test("previsão pelo app: __previsao busca na hora e devolve o LOG; sem previsão o app recebe o motivo", () => {
  const amb = pronto();
  const adm = entrar(amb, "fabiana", "1234").token;
  const op = entrar(amb, "jose", "4321").token;
  amb.respostaHttp = () => ({ code: 503, corpo: {} });
  assert.match(amb.post({ s: op, __previsao: {} }).erro, /Só o administrador/);
  let r = amb.post({ s: adm, __previsao: {} });
  assert.equal(r.ok, true, r.erro);
  assert.equal(r.atualizou, false);
  assert.equal(r.log.status, "erro");
  assert.match(r.log.detalhe, /Open-Meteo: HTTP 503/);
  let d = amb.get({ acao: "dados", s: adm });
  assert.equal(d.estacoes["agua viva"].previsao, null);
  assert.equal(d.logPrevisao.status, "erro");
  // agora o Open-Meteo responde
  const om = JSON.parse(readFileSync(new URL("./fixtures/previsao_openmeteo.json", import.meta.url), "utf8"));
  amb.respostaHttp = (url) => (url.includes("open-meteo") && !url.includes("hourly=") ? { code: 200, corpo: om } : { code: 500, corpo: {} });
  r = amb.post({ s: adm, __previsao: {} });
  assert.equal(r.atualizou, true);
  assert.equal(r.log.status, "parcial");
  d = amb.get({ acao: "dados", s: adm });
  assert.ok(d.estacoes["agua viva"].previsao.dias.length > 0);
});

test("fazenda sem latitude/longitude: a previsão usa o centro dos pivôs dela", () => {
  const amb = pronto();
  const om = JSON.parse(readFileSync(new URL("./fixtures/previsao_openmeteo.json", import.meta.url), "utf8"));
  const urls: string[] = [];
  amb.respostaHttp = (url) => { urls.push(url); return url.includes("open-meteo") && !url.includes("hourly=") ? { code: 200, corpo: om } : { code: 500, corpo: {} }; };
  setFazenda(amb, "Latitude", ""); setFazenda(amb, "Longitude", "");
  const adm = entrar(amb, "fabiana", "1234").token;
  let r = amb.post({ s: adm, __previsao: {} });
  assert.equal(r.atualizou, false);
  assert.match(r.log.detalhe, /preencha Latitude e Longitude na linha da fazenda "Água Viva"/);
  // pivô com posição (do KMZ/GPS): a fazenda passa a ter coordenadas
  const cad = amb.get({ acao: "dados", s: adm }).cadastro;
  const salvo = amb.post({ s: adm, __pivo: { dados: { ...cad.pivos[0], latitude: "-14,9", longitude: "-46,3" }, original: "Pivô 2" } });
  assert.equal(salvo.ok, true, salvo.erro);
  urls.length = 0;
  r = amb.post({ s: adm, __previsao: {} });
  assert.equal(r.atualizou, true, r.log && r.log.detalhe);
  assert.ok(urls.some((u) => /latitude=-14\.9&longitude=-46\.3/.test(u)), urls.join("\n"));
});

test("cabeçalho editado à mão (espaço, acento, maiúscula) ainda é reconhecido; erro de coordenadas mostra o que leu", () => {
  const amb = pronto();
  const faz = amb.aba("FAZENDAS");
  const cab = faz.dados[0]!.map(String);
  faz.set(1, cab.indexOf("Latitude") + 1, " LATITUDE ");
  faz.set(1, cab.indexOf("Longitude") + 1, "longitude");
  faz.set(1, cab.indexOf("Município (código IBGE)") + 1, "Municipio (codigo IBGE)");
  const urls: string[] = [];
  amb.respostaHttp = (url) => { urls.push(url); return { code: 500, corpo: {} }; };
  const adm = entrar(amb, "fabiana", "1234").token;
  let r = amb.post({ s: adm, __previsao: {} });
  assert.ok(urls.some((u) => /latitude=-14\.74/.test(u)), "leu a latitude mesmo com o cabeçalho diferente");
  assert.ok(urls.some((u) => /3126208/.test(u)), "leu o IBGE");
  // célula com lixo: a mensagem diz o que estava lá
  setFazenda(amb, " LATITUDE ", "sul 14");
  r = amb.post({ s: adm, __previsao: {} });
  assert.match(r.log.detalhe, /Lido: latitude="sul 14", longitude=-46\.24/);
});

test("Web Push: aparelho se inscreve, recebe o push assinado (VAPID) às 18h e busca o alerta do dia; endpoint morto some", async () => {
  const { createPublicKey, verify } = await import("node:crypto");
  const amb = pronto();
  const adm = entrar(amb, "fabiana", "1234").token;
  const d0 = amb.get({ acao: "dados", s: adm });
  const publica: string = d0.push.publica;
  assert.match(publica, /^[A-Za-z0-9_-]{86,88}$/, "chave pública VAPID (65 bytes em base64url)");
  assert.equal(amb.get({ acao: "dados", s: adm }).push.publica, publica, "a chave não muda entre chamadas");
  // inscrição (precisa de sessão) e inscrição inválida
  assert.match(amb.post({ s: adm, __push: { inscricao: { endpoint: "nada" } } }).erro, /inválida/);
  let r = amb.post({ s: adm, __push: { inscricao: { endpoint: "https://fcm.googleapis.com/fcm/send/abc123", keys: { p256dh: "pk", auth: "au" } } } });
  assert.equal(r.ok, true, r.erro);
  r = amb.post({ s: adm, __push: { inscricao: { endpoint: "https://web.push.apple.com/xyz", keys: { p256dh: "pk2", auth: "au2" } } } });
  assert.equal(r.ok, true, r.erro);
  assert.equal(amb.aba("PUSH").objetos().length, 2);
  assert.equal(amb.aba("PUSH").objetos()[0]!["Login"], "fabiana");
  // mesma inscrição de novo não duplica
  amb.post({ s: adm, __push: { inscricao: { endpoint: "https://fcm.googleapis.com/fcm/send/abc123", keys: { p256dh: "pk", auth: "au" } } } });
  assert.equal(amb.aba("PUSH").objetos().length, 2);

  // 18h: um push por aparelho, vazio, com Authorization vapid válido; o da Apple responde 410 e é apagado
  amb.respostaHttp = (url) => (url.includes("web.push.apple.com") ? { code: 410, corpo: {} } : url.includes("fcm.googleapis.com") ? { code: 201, corpo: {} } : { code: 500, corpo: {} });
  amb.chamar("calcularEEnviar_", "2026-02-08", false);
  const envios = amb.pedidos.filter((p) => /fcm\.googleapis|web\.push\.apple/.test(p.url));
  assert.equal(envios.length, 2);
  const op = envios[0]!.opcoes as { method: string; headers: Record<string, string>; payload: string };
  assert.equal(op.method, "post");
  assert.equal(op.payload, "");
  assert.equal(op.headers.TTL, "86400");
  const m = /^vapid t=([^,]+), k=([A-Za-z0-9_-]+)$/.exec(op.headers.Authorization ?? "")!;
  assert.ok(m, op.headers.Authorization);
  assert.equal(m[2], publica);
  const [cab, corpo, sig] = m[1]!.split(".");
  const claims = JSON.parse(Buffer.from(corpo ?? "", "base64url").toString());
  assert.equal(claims.aud, "https://fcm.googleapis.com");
  const pub = Buffer.from(publica, "base64url");
  const chave = createPublicKey({ key: { kty: "EC", crv: "P-256", x: pub.subarray(1, 33).toString("base64url"), y: pub.subarray(33, 65).toString("base64url") }, format: "jwk" });
  assert.equal(verify("sha256", Buffer.from(cab + "." + corpo), { key: chave, dsaEncoding: "ieee-p1363" }, Buffer.from(sig!, "base64url")), true, "assinatura ES256 válida");
  assert.deepEqual(amb.aba("PUSH").objetos().map((l) => l["Endpoint"]), ["https://fcm.googleapis.com/fcm/send/abc123"]);
  const log = amb.aba("LOG").dados.filter((l) => String(l[1]) === "push").pop()!;
  assert.equal(log[2], "enviado");
  assert.match(String(log[3]), /1 aparelho\(s\), 1 removido\(s\)/);
  // segunda vez no dia não reenvia
  amb.pedidos.length = 0;
  amb.chamar("calcularEEnviar_", "2026-02-08", false);
  assert.equal(amb.pedidos.filter((p) => /fcm\.googleapis/.test(p.url)).length, 0);

  // o service worker busca o alerta pelo endpoint, sem sessão
  const al = amb.get({ acao: "alerta", endpoint: "https://fcm.googleapis.com/fcm/send/abc123" });
  assert.equal(al.ok, true, al.erro);
  assert.match(al.titulo, /🚿 Irrigar 1 pivô · 08\/02/);
  assert.match(al.corpo, /Pivô 2 \d+% \(2\d mm\)/);
  assert.equal(al.tag, "manejo-2026-02-08");
  assert.match(amb.get({ acao: "alerta", endpoint: "https://web.push.apple.com/xyz" }).erro, /não inscrito/);
  // sair
  r = amb.post({ s: adm, __pushSair: { endpoint: "https://fcm.googleapis.com/fcm/send/abc123" } });
  assert.equal(r.ok, true);
  assert.equal(amb.aba("PUSH").objetos().length, 0);
});

test("cadastro do pivô pela placa: lâmina a 100% e tempo da volta bastam, sem vazão e velocidade", () => {
  const amb = pronto();
  const adm = entrar(amb, "fabiana", "1234").token;
  const cad = amb.get({ acao: "dados", s: adm }).cadastro;
  // sem nenhum dos dois caminhos o pivô fica "sem equipamento" (vale, mas sem percentímetro); só a placa já basta
  let r = amb.post({ s: adm, __pivo: { dados: { ...cad.pivos[0], nome: "Pivô 9", vazaoM3h: "", velocidadeUltimaTorreMMin: "" }, original: null } });
  assert.equal(r.ok, true, r.erro);
  assert.equal(amb.chamar<{ itens: { pivo: { nome: string; equipamento?: unknown } }[] }>("calcular_", "2026-02-08").itens.find((i) => i.pivo.nome === "Pivô 9")!.pivo.equipamento, undefined);
  // só vazão + tempo da volta: falta a lâmina → o app calcula (200 m³/h × 14 h ÷ (50,27 ha × 10) = 5,57 mm)
  r = amb.post({ s: adm, __pivo: { dados: { ...cad.pivos[0], nome: "Pivô 9", velocidadeUltimaTorreMMin: "", tempoVolta100H: "14" }, original: "Pivô 9" } });
  assert.equal(r.ok, true, r.erro);
  assert.equal(amb.chamar<{ itens: { pivo: { nome: string; equipamento?: { tempoVolta100H: number } } }[] }>("calcular_", "2026-02-08").itens.find((i) => i.pivo.nome === "Pivô 9")!.pivo.equipamento!.tempoVolta100H, 14);
  // placa completa (lâmina + tempo), sem vazão: também vale
  r = amb.post({ s: adm, __pivo: { dados: { ...cad.pivos[0], nome: "Pivô 9", vazaoM3h: "", velocidadeUltimaTorreMMin: "", lamina100Mm: "6", tempoVolta100H: "14" }, original: "Pivô 9" } });
  assert.equal(r.ok, true, r.erro);
  const salvo = amb.aba("PIVOS").objetos().find((l) => l["Pivô"] === "Pivô 9")!;
  assert.equal(salvo["Lâmina bruta a 100% (mm, da placa — opcional)"], 6);
  assert.equal(salvo["Tempo da volta a 100% (h)"], 14);
  const calc = amb.chamar<{ itens: { pivo: { nome: string }; linha?: { recomendacao?: { laminaBrutaMm: number; percentimetroPct: number; tempoVoltaH: number } } }[] }>("calcular_", "2026-02-08");
  const p9 = calc.itens.find((i) => i.pivo.nome === "Pivô 9")!;
  assert.ok(p9.linha && p9.linha.recomendacao, "tem recomendação com os dados da placa");
  const rec = p9.linha!.recomendacao!;
  // volta a X% dura 14 h ÷ (X/100) e aplica 6 mm ÷ (X/100)
  assert.ok(Math.abs(rec.tempoVoltaH - 14 / (rec.percentimetroPct / 100)) < 0.2, `${rec.tempoVoltaH} h a ${rec.percentimetroPct}%`);
  assert.ok(Math.abs(rec.laminaBrutaMm - 6 / (rec.percentimetroPct / 100)) < 0.3);
  // lançamento pelo percentímetro também usa a placa: 50% → 12 mm brutos → 10,2 líquidos
  r = amb.post({ s: adm, __lancamento: { id: "LP1", tipo: "irrigacao", pivo: "Pivô 9", data: "2026-02-08", mm: "", percentimetro: "50" } });
  assert.equal(r.ok, true, r.erro);
  assert.equal(amb.aba("IRRIGACOES").objetos().find((l) => l["ID"] === "LP1")!["Lâmina líquida aplicada (mm)"], 10.2);
});

test("sinais da estação: vento de oeste e pressão caindo viram aba SINAIS ESTACAO, a planilha aprende e corrige a chance de amanhã", () => {
  const amb = pronto();   // 08/02 19:00
  const om = JSON.parse(readFileSync(new URL("./fixtures/previsao_openmeteo_modelos.json", import.meta.url), "utf8"));
  amb.respostaHttp = (url) => (url.includes("hourly=") ? { code: 500, corpo: {} } : url.includes("open-meteo") ? { code: 200, corpo: om } : { code: 500, corpo: {} });
  // leituras ao vivo de 01 a 08/02 (6 por dia): dias 01, 02, 05 e 06 com vento de oeste e pressão baixa; os outros com vento leste
  const base = { chuvaAcumDia: 0, tempC: 25, urPct: 60, radWm2: 300, intervaloMin: 10, fonte: "ecowitt" };
  const leituras: Record<string, unknown>[] = [];
  for (let d = 1; d <= 8; d++) {
    const oeste = d % 4 === 1 || d % 4 === 2;
    for (let h = 6; h <= 16; h += 2) leituras.push({ ...base, quando: "2026-02-" + String(d).padStart(2, "0") + "T" + String(h).padStart(2, "0") + ":01:00", ventoMs: 3, extras: { "wind.wind_direction": oeste ? 265 + h : 85 + h, "pressure.relative": oeste ? 1006 - h / 10 : 1013 } });
  }
  amb.chamar("gravarLeituras_", leituras);
  // a estação mediu: choveu em 03 e 07/02 (depois dos dias de oeste), seco nos outros
  const clima = amb.aba("CLIMA");
  for (let d = 1; d <= 7; d++) clima.appendRow(["2026-02-" + String(d).padStart(2, "0"), 30, 20, 25, 60, 2, 20, d === 3 || d === 7 ? 12 : 0, 144, "", 4.5, 4.2, 8, 12.5, "Água Viva"]);
  const p = amb.chamar("atualizarPrevisao") as { dias: { data: string; probPct: number | null; sinalEstacao?: { oeste: boolean; pressaoCai: boolean; norte: boolean; fator: number; probModelosPct: number | null } }[]; fontes: string[]; sinais: { hoje: { oestePct: number; pressao24hHpa: number }; aprendizado: { dias: number; oeste: { fator: number } }; texto: string } };
  // aba SINAIS ESTACAO: um dia por linha; "chuva 2 dias depois" só quando os dois dias já fecharam (até 05/02 → 06 e 07)
  const sinais = amb.aba("SINAIS ESTACAO").objetos();
  assert.equal(sinais.length, 8);
  const dia5 = sinais.find((l) => String(l["Data"]).slice(0, 10) === "2026-02-05")!;
  assert.equal(dia5["Vento oeste (% do dia)"], 100);
  assert.equal(dia5["Direção predominante"], "W");
  assert.equal(Number(dia5["Pressão 24 h (hPa)"]) < -2, true, String(dia5["Pressão 24 h (hPa)"]));   // 04/02 estava em 1013
  assert.equal(dia5["Chuva 2 dias depois (mm)"], 12);   // 06/02 (0) + 07/02 (12)
  assert.equal(sinais.find((l) => String(l["Data"]).slice(0, 10) === "2026-02-07")!["Chuva 2 dias depois (mm)"], "");   // 09/02 ainda não fechou
  assert.equal(sinais.find((l) => String(l["Data"]).slice(0, 10) === "2026-02-01")!["Chuva 2 dias depois (mm)"], 12);   // 02/02 (0) + 03/02 (12)
  assert.equal(sinais.find((l) => String(l["Data"]).slice(0, 10) === "2026-02-04")!["Vento oeste (% do dia)"], 0);
  // hoje (08/02): vento leste e pressão estável → sem sinal, nada muda
  assert.equal(p.sinais.hoje.oestePct, 0);
  assert.equal(p.sinais.texto, "");
  assert.ok(p.dias.every((d) => !d.sinalEstacao));
  assert.ok(!p.fontes.includes("sinal da estação"));
  assert.equal(p.sinais.aprendizado.dias, 5);   // 01 a 05/02 com resultado conhecido
  assert.ok(p.sinais.aprendizado.oeste.fator > 1.5, "oeste " + p.sinais.aprendizado.oeste.fator);   // o dado puxa o palpite pra cima
  // amanhã (09/02): a estação vê oeste e pressão caindo (1006 contra 1013 de hoje); a chance de 10/02 sobe e a dos modelos fica guardada
  for (let h = 6; h <= 16; h += 2) leituras.length = 0, leituras.push({ ...base, quando: "2026-02-09T" + String(h).padStart(2, "0") + ":01:00", ventoMs: 3, extras: { "wind.wind_direction": 270, "pressure.relative": 1006 } }), amb.chamar("gravarLeituras_", leituras);
  amb.agoraMs = deLocal("2026-02-09T19:00:00", "America/Sao_Paulo");
  const p2 = amb.chamar("atualizarPrevisao") as typeof p;
  assert.match(p2.sinais.texto, /^vento de oeste \(100% do dia\) · pressão -\d+(,\d)? hPa em 24 h$/);
  assert.ok(p2.fontes.includes("sinal da estação"));
  const d10 = p2.dias.find((d) => d.data === "2026-02-10")!, d11 = p2.dias.find((d) => d.data === "2026-02-11")!, d12 = p2.dias.find((d) => d.data === "2026-02-12")!;
  assert.deepEqual([d10.sinalEstacao!.oeste, d10.sinalEstacao!.pressaoCai, d10.sinalEstacao!.norte, d10.sinalEstacao!.probModelosPct], [true, true, false, 65]);
  assert.equal(sinais.find((l) => String(l["Data"]).slice(0, 10) === "2026-02-05")!["Vento norte (% do dia)"], 0);
  assert.ok(d10.probPct! > 65 && d10.probPct! <= 98, "10/02 " + d10.probPct);
  assert.ok(d11.sinalEstacao && d11.probPct! > 20, "11/02 " + d11.probPct);
  assert.equal(d12.sinalEstacao, undefined);
  // o histórico guarda a chance dos modelos ao lado da ajustada
  const hist = amb.aba("PREVISAO HISTORICO").objetos().find((l) => String(l["Emitida em"]).slice(0, 10) === "2026-02-09" && String(l["Dia previsto"]).slice(0, 10) === "2026-02-10")!;
  assert.equal(hist["Probabilidade modelos (%)"], 65);
  assert.equal(hist["Probabilidade (%)"], d10.probPct);
  // o app recebe o sinal e o relatório conta
  const adm = entrar(amb, "fabiana", "1234").token;
  const dados = amb.get({ acao: "dados", s: adm });
  assert.equal(dados.previsao.sinais.hoje.oestePct, 100);
  assert.match(dados.previsao.sinais.aprendido, /dias medidos · vento de oeste/);
  const rel = amb.chamar("calcular_", "2026-02-09") as { fazendas: { texto: string }[] };
  assert.match(rel.fazendas[0]!.texto, /Sinal da estação: vento de oeste \+ pressão caindo \(×\d,\d+\) → chance de amanhã 65% → \d+%/);
  // menu: resumo sem erro
  amb.chamar("menuSinais");
});

test("boletim de previsão (__boletim): entra na aba BOLETIM, na previsão guardada, nos 60 dias e no relatório", () => {
  const amb = pronto();
  const om = JSON.parse(readFileSync(new URL("./fixtures/previsao_openmeteo_modelos.json", import.meta.url), "utf8"));
  const sazonal = JSON.parse(readFileSync(new URL("./fixtures/previsao_sazonal.json", import.meta.url), "utf8"));
  amb.respostaHttp = () => ({ code: 429, corpo: {} });
  const op = entrar(amb, "jose", "4321").token;   // operador também pode: é só previsão
  assert.equal(amb.post({ s: op, __previsaoDados: { fazenda: "agua viva", diario: om, sazonal } }).ok, true);
  // 45 dias a partir da rodada (06/02): chove até 09/02, seca de 10 a 25/02 (16 dias), volta a chover
  const dias = [];
  for (let i = 0; i < 45; i++) {
    const data = new Date(Date.parse("2026-02-06T00:00:00Z") + i * 86_400_000).toISOString().slice(0, 10);
    const seco = data >= "2026-02-10" && data <= "2026-02-25";
    dias.push({ data, chuvaMm: seco ? 0 : 8, tmin: 20, tmax: seco ? 36 : 30 });
  }
  const r = amb.post({ s: op, __boletim: { fazenda: "agua viva", fonte: "Rural Clima", cidade: "Chapada Gaucha - MG", rodada: "2026-02-06", dias } });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.boletim.resumo.veranico.dias, 16);
  assert.equal(r.boletim.resumo.veranico.de, "2026-02-10");
  assert.equal(r.boletim.resumo.velho, false);
  // aba BOLETIM: uma linha por dia, só desta fazenda
  const linhasB = amb.aba("BOLETIM").objetos();
  assert.equal(linhasB.length, 45);
  assert.equal(linhasB[0]!["Cidade"], "Chapada Gaucha - MG");
  assert.equal(linhasB[0]!["Por"], "José");
  // a previsão guardada já recebeu o boletim: mais um modelo nos 14 dias, fonte nova, resumo para o app
  const d = amb.get({ acao: "dados", s: op });
  assert.ok(d.previsao.fontes.includes("boletim Rural Clima 06/02/2026"), d.previsao.fontes.join(","));
  const dia9 = d.previsao.dias.find((x: { data: string }) => x.data === "2026-02-09");
  assert.equal(dia9.faixaChuva.modelos, 7);
  assert.ok(dia9.modelos.some((m: { nome: string }) => m.nome === "RC-Model (boletim)"));
  assert.equal(d.previsao.boletim.cidade, "Chapada Gaucha - MG");
  assert.equal(d.previsao.boletim.resumo.veranico.ate, "2026-02-25");
  assert.equal(d.previsao.boletim.dias.length, 45);
  // 60 dias: modelos (09 a 14/02), boletim (15/02 a 22/03), depois o sazonal
  const l60 = amb.aba("PREVISAO 60 DIAS").objetos();
  assert.equal(l60.length, 60);
  assert.equal(l60[5]!["Fonte"], "modelos");
  assert.equal(l60[6]!["Fonte"], "boletim (Rural Clima)");
  assert.equal(String(l60[6]!["Data"]).slice(0, 10), "2026-02-15");
  assert.equal(l60[41]!["Fonte"], "boletim (Rural Clima)");
  assert.equal(l60[42]!["Fonte"], "sazonal (CFSv2)");
  // relatório das 18h avisa o veranico
  const texto = amb.chamar<{ texto: string }>("calcular_", "2026-02-08").texto;
  assert.match(texto, /📄 Boletim 06\/02 \(Chapada Gaucha - MG\): 16 dias sem chuva de 10\/02 a 25\/02\./);
  assert.match(texto, /📄 Boletim 06\/02: .* mm em 15 dias/);
  // rodada seguinte da previsão: o boletim continua valendo (lido da aba)
  amb.agoraMs! += 3 * 3600_000;
  assert.equal(amb.post({ s: op, __previsaoDados: { fazenda: "agua viva", diario: om, sazonal } }).ok, true);
  const d2 = amb.get({ acao: "dados", s: op });
  assert.equal(d2.previsao.boletim.rodada, "2026-02-06");
  assert.equal(amb.aba("PREVISAO 60 DIAS").objetos()[6]!["Fonte"], "boletim (Rural Clima)");
  // boletim novo substitui o antigo da mesma fazenda
  const r2 = amb.post({ s: op, __boletim: { fazenda: "agua viva", cidade: "Buritis - MG", rodada: "2026-02-08", dias: dias.slice(2).map((x) => ({ ...x, chuvaMm: 5 })) } });
  assert.equal(r2.ok, true, JSON.stringify(r2));
  assert.equal(amb.aba("BOLETIM").objetos().length, 43);
  assert.equal(amb.get({ acao: "dados", s: op }).previsao.boletim.resumo.veranico, null);
  // recusas
  assert.match(amb.post({ s: op, __boletim: { fazenda: "outra", cidade: "X", rodada: "2026-02-06", dias } }).erro, /Fazenda não encontrada/);
  assert.match(amb.post({ s: op, __boletim: { fazenda: "agua viva", cidade: "X", rodada: "2026-02-06", dias: [] } }).erro, /sem dias/);
  assert.match(amb.post({ s: op, __boletim: { fazenda: "agua viva", cidade: "X", rodada: "06/02/2026", dias } }).erro, /rodada/);
});

test("estação parada: a chuva do dia sem leitura vem do INMET (dia bem medido) ou do Open-Meteo, e desconta do déficit", () => {
  const amb = pronto();
  const om = JSON.parse(readFileSync(new URL("./fixtures/previsao_openmeteo_modelos.json", import.meta.url), "utf8"));
  amb.respostaHttp = (url) => (url.includes("hourly=") ? { code: 500, corpo: {} } : url.includes("open-meteo") ? { code: 200, corpo: om } : { code: 500, corpo: {} });
  amb.chamar("atualizarPrevisao");   // previsão guardada em 08/02: traz chuva e ET₀ de 09/02 em diante
  // a estação parou em 08/02 à tarde; o INMET do município mediu 25 mm em 09/02 (24 horas medidas)
  const faz = amb.aba("FAZENDAS"); const cab = faz.getRange(1, 1, 1, faz.getLastColumn()).getValues()[0]!;
  let col = cab.indexOf("Estação INMET (código, ex.: A036)");
  if (col < 0) { col = cab.length; faz.getRange(1, col + 1).setValue("Estação INMET (código, ex.: A036)"); }
  faz.getRange(2, col + 1).setValue("A036");
  amb.aba("CLIMA INMET").appendRow(["2026-02-09", 25, 31, 20, 24, "A036", "Água Viva", "2026-02-10 06:00"]);
  amb.agoraMs = deLocal("2026-02-10T19:00:00", "America/Sao_Paulo");
  amb.chamar("calcular_", "2026-02-10");
  const bal = amb.aba("BALANCO").objetos().filter((l) => l["Pivô"] === "Pivô 2");
  const d8 = bal.find((l) => String(l["Data"]).slice(0, 10) === "2026-02-08")!, d9 = bal.find((l) => String(l["Data"]).slice(0, 10) === "2026-02-09")!, d10 = bal.find((l) => String(l["Data"]).slice(0, 10) === "2026-02-10")!;
  assert.equal(d9["Chuva"], 25);
  assert.match(String(d9["Alertas"]), /Chuva de 25\.0 mm veio do INMET \(a estação não mediu o dia\)/);
  assert.ok(Number(d9["Déficit (mm)"]) < Number(d8["Déficit (mm)"]), "a chuva do INMET baixou o déficit: " + d8["Déficit (mm)"] + " → " + d9["Déficit (mm)"]);
  // 10/02 não tem INMET: vale a chuva passada do Open-Meteo guardada na previsão
  const prev10 = (amb.chamar("lerPrevisao_") as { dias: { data: string; chuvaMm: number }[] }).dias.find((x) => x.data === "2026-02-10")!;
  assert.equal(Number(d10["Chuva"]), Math.round(prev10.chuvaMm * 10) / 10 >= 2 ? prev10.chuvaMm : 0);
  if (prev10.chuvaMm > 0) assert.match(String(d10["Alertas"]), /veio do Open-Meteo/);
  // aba CLIMA anota a origem
  const clima9 = amb.aba("CLIMA").objetos().find((l) => String(l["Data"]).slice(0, 10) === "2026-02-09")!;
  assert.match(String(clima9["Estimado"]), /chuva \(INMET\)/);
});
