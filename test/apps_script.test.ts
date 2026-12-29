import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { gerarMotorGs, DESTINO } from "../scripts/gerar_apps_script.ts";
import { deLocal } from "../src/coletor/tempo.ts";
import { criarAmbiente, setFazenda, type Ambiente } from "./apps_script/fake.ts";
import { leiturasMeteoCorrigido } from "./pivo2_exemplo.ts";
import { VOLTAS_EXEMPLO, xlsxIrricontrol } from "./irricontrol_exemplo.ts";

const fixture = async (nome: string) => JSON.parse(await readFile(new URL(`./fixtures/${nome}`, import.meta.url), "utf8"));
const EMAIL = "teste@exemplo.com";

function instalado(): Ambiente {
  const amb = criarAmbiente();
  amb.chamar("instalar");
  setFazenda(amb, "E-mails do relatório", EMAIL);
  return amb;
}

function comLeiturasPivo2(): Ambiente {
  const amb = instalado();
  // a seção 7 foi feita contando toda chuva: zera a chuva mínima para reproduzir a tabela
  setFazenda(amb, "Chuva mínima que conta (mm)", 0);
  const n = amb.chamar<number>("gravarLeituras_", leiturasMeteoCorrigido());
  assert.equal(n, 2834);
  return amb;
}

function pivo2(amb: Ambiente) {
  return amb.aba("BALANCO").objetos().filter((l) => l["Pivô"] === "Pivô 2");
}

test("Motor.gs está em dia com o TypeScript (rode npm run gerar:apps-script)", async () => {
  assert.equal(await readFile(DESTINO, "utf8"), gerarMotorGs());
});

test("instalar cria abas, exemplo do Pivô 2, pastas no Drive e gatilhos — e pode rodar de novo", () => {
  const amb = instalado();
  for (const a of ["PAINEL", "PIVOS", "ESTACAO", "IRRIGACOES", "UMIDADE", "BALANCO", "CLIMA", "LEITURAS", "LOG"]) assert.ok(amb.abas.has(a), a);
  assert.equal(amb.aba("PIVOS").objetos()[0]!["Pivô"], "Pivô 2");
  assert.deepEqual(amb.pastaApp.pastas.map((p) => p.nome).sort(), ["BACKUP", "IRRICONTROL", "RELATORIOS"]);
  assert.deepEqual(amb.gatilhos.map((g) => g.funcao).sort(), ["atualizarPrevisao", "backupDiario", "coletar", "importarIrricontrol", "recuperarRecentes", "relatorioDiario"]);
  const rel = amb.gatilhos.find((g) => g.funcao === "relatorioDiario")!;
  assert.deepEqual(rel.chamadas.find(([n]) => n === "atHour")![1], [18]);

  amb.chamar("instalar");
  assert.equal(amb.gatilhos.length, 6);
  assert.equal(amb.aba("PIVOS").objetos().length, 1);
  assert.equal(amb.pastaApp.pastas.length, 3);
});

test("relatório na planilha reproduz a seção 7 e manda e-mail uma vez só", () => {
  const amb = comLeiturasPivo2();
  amb.chamar("calcularEEnviar_", "2026-02-08", false);

  const bal = pivo2(amb);
  assert.equal(bal.length, 20);
  const def = (d: string) => Number(bal.find((l) => l["Data"] === d)!["Déficit (mm)"]);
  for (const [d, esperado] of [["2026-01-20", 5.7], ["2026-01-29", 21.5], ["2026-02-08", 24.6]] as const)
    assert.ok(Math.abs(def(d) - esperado) <= 0.15, `${d}: ${def(d)}`);
  assert.equal(bal.find((l) => l["Data"] === "2026-01-21")!["Decisão"], "SEM DADOS");
  assert.equal(amb.aba("CLIMA").objetos().length, 20);

  const painel = amb.aba("PAINEL").dados;
  const linhaPivo = painel.find((l) => l[0] === "Pivô 2")!;
  assert.equal(linhaPivo[3], "IRRIGAR");
  assert.ok(Number(linhaPivo[7]) > 10 && Number(linhaPivo[7]) <= 100, `percentímetro ${linhaPivo[7]}`);

  assert.equal(amb.emails.length, 1);
  assert.equal(amb.emails[0]!.to, EMAIL);
  assert.match(amb.emails[0]!.subject, /Manejo 08\/02: irrigar 1 pivô/);
  assert.match(amb.emails[0]!.body, /IRRIGAR — repor 24,\d mm \(\d+% da AFD de 42,0 mm\)/);
  assert.match(amb.emails[0]!.body, /🔴 1 irrigar · 🟡 0 atenção · 🟢 0 ok/);
  assert.match(amb.emails[0]!.body, /Déficit \(mm\) nos últimos dias: 02\/02 \d+ · 03\/02 \d+ · 04\/02 \d+ · 05\/02 \d+ · 06\/02 \d+ · 07\/02 \d+ · 08\/02 \d+/);
  assert.doesNotMatch(amb.emails[0]!.body, /\*/);
  const html = amb.emails[0]!.htmlBody!;
  assert.match(html, /<h2[^>]*>💧 Manejo de irrigação — 08\/02<\/h2>/);
  // PDF: anexo no e-mail e arquivo na pasta RELATORIOS, com o balanço de 30 dias
  const anexo = amb.emails[0]!.attachments![0]!;
  assert.equal(anexo.getName(), "2026-02-08.pdf");
  assert.equal(anexo.getContentType(), "application/pdf");
  assert.match(anexo.getDataAsString(), /Balanço dos últimos 30 dias[\s\S]*Pivô 2 — Soja[\s\S]*08\/02/);
  const rel = amb.pastaApp.pastas.find((p) => p.nome === "RELATORIOS")!;
  assert.deepEqual(rel.arquivos.filter((f) => !f.lixeira).map((f) => f.nome).sort(), ["2026-02-08.pdf", "2026-02-08.txt"]);
  assert.match(html, /border-left:5px solid #c62828/);
  assert.match(html, /Abrir o app/);
  assert.equal(rel.getFilesByName("2026-02-08.txt").hasNext(), true);

  amb.chamar("calcularEEnviar_", "2026-02-08", false);
  assert.equal(amb.emails.length, 1, "não reenvia");
  amb.chamar("calcularEEnviar_", "2026-02-08", true);
  assert.equal(amb.emails.length, 2, "forçado reenvia");
  assert.equal(rel.arquivos.filter((f) => !f.lixeira).length, 2, "um .txt e um .pdf por dia, sem duplicar");
});

test("irrigação e medição lançadas nas abas (com data de célula) entram no balanço", () => {
  const amb = comLeiturasPivo2();
  amb.chamar("calcular_", "2026-02-08");
  const antes = Number(pivo2(amb).at(-1)!["Déficit (mm)"]);
  amb.aba("IRRIGACOES").appendRow([new Date("2026-02-08T12:00:00-03:00"), "pivô 2", 20, ""]);
  amb.chamar("calcular_", "2026-02-08");
  const depois = pivo2(amb).at(-1)!;
  assert.ok(Math.abs(antes - 20 - Number(depois["Déficit (mm)"])) < 1e-9);
  assert.equal(depois["Decisão"], "NÃO IRRIGAR");
  amb.aba("UMIDADE").appendRow(["08/02/2026", "Pivô 2", 29, "", "", "TDR"]);
  amb.chamar("calcular_", "2026-02-08");
  assert.equal(Number(pivo2(amb).at(-1)!["Déficit (mm)"]), 15);
});

test("Irricontrol: Excel na pasta IRRICONTROL vira irrigação por dia, sem duplicar, e avisa lançamento manual no mesmo dia", () => {
  const amb = comLeiturasPivo2();
  amb.agoraMs = deLocal("2026-12-06T10:00:00", "America/Sao_Paulo");
  const pasta = amb.pastaApp.pastas.find((p) => p.nome === "IRRICONTROL")!;
  // na planilha o pivô se chama "Pivô 2"; na Irricontrol veio "PIVO 2" (e a fazenda com "Fazenda" na frente)
  const arq = pasta.createFile("Resumo Pivô 2.xlsx", "");
  arq.bytes = xlsxIrricontrol("Fazenda Água Viva", "PIVO 2");
  arq.mime = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
  // um arquivo que não é da Irricontrol e um de um pivô que não existe
  pasta.createFile("anotacoes.txt", "oi");
  const outro = pasta.createFile("Resumo Pivô 999.xlsx", "");
  outro.bytes = xlsxIrricontrol("Fazenda Água Viva", "Pivô 999");
  // lançamento manual no mesmo dia de uma volta (sem login, como na configuração EXIGIR LOGIN = NÃO)
  amb.aba("CONFIG APP").set(2, 2, "NÃO");
  assert.equal(amb.post({ __lancamento: { id: "manual1", tipo: "irrigacao", pivo: "Pivô 2", data: "2026-12-03", mm: 4, por: "Maria" } }).ok, true);

  const r = amb.chamar<any>("importarIrricontrol");
  assert.equal(r.arquivos, 2);
  assert.equal(r.importados.length, 1);
  assert.equal(r.erros.length, 1);
  assert.match(r.erros[0].erro, /Pivô 999.*não está na aba PIVOS/);
  const imp = r.importados[0];
  assert.equal(imp.pivo, "Pivô 2");
  assert.equal(imp.voltas, VOLTAS_EXEMPLO.length);
  assert.deepEqual([...imp.comManual], ["2026-12-03"]);
  // eficiência do Pivô 2 no exemplo = 85%: 02/12 → 3,1 brutos × 0,85 = 2,6 líquidos
  const irr = amb.aba("IRRIGACOES").objetos().filter((l) => l["Por"] === "Irricontrol");
  assert.deepEqual(irr.map((l) => [l["Data"], l["Lâmina líquida aplicada (mm)"], l["ID"]]),
    [["2026-12-02", 2.6, "irc-2-20261202"], ["2026-12-03", 2.7, "irc-2-20261203"], ["2026-12-04", 4, "irc-2-20261204"], ["2026-12-05", 1, "irc-2-20261205"]]);
  assert.match(String(irr[0]!["Obs."]), /^Irricontrol: 1 volta\(s\), 8\.4 h, 199° do círculo, 3\.1 mm brutos$/);
  assert.equal(imp.novas, 4);
  const log = amb.aba("LOG").objetos().filter((l) => l["Ação"] === "irricontrol");
  assert.equal(log.length, 2);
  assert.match(String(log.find((l) => l["Status"] === "ok")!["Detalhe"]), /4 dia\(s\), 10\.3 mm líquidos.*já tinham lançamento manual: 2026-12-03/);
  // a irrigação entrou no balanço (recalculado)
  const bal = pivo2(amb).find((l) => l["Data"] === "2026-12-02");
  assert.ok(bal, "balanço de 02/12");
  assert.equal(Number(bal!["Irrigação"]), 2.6);

  // de novo, sem mudar o arquivo: pula; com o arquivo alterado: regrava a mesma linha, não duplica
  const r2 = amb.chamar<any>("importarIrricontrol");
  assert.equal(r2.pulados, 2);
  assert.equal(r2.importados.length, 0);
  arq.bytes = xlsxIrricontrol("Fazenda Água Viva", "PIVO 2", VOLTAS_EXEMPLO.concat([{ inicio: "05/12/2026, 21:30:00", fim: "06/12/2026, 05:30:00", a0: 0, a1: 180, horas: 8, lamina: 6 }]));
  arq.atualizadoEm = new Date("2026-12-06T12:00:00Z");
  const r3 = amb.chamar<any>("importarIrricontrol");
  assert.equal(r3.importados[0].novas, 1);
  assert.equal(r3.importados[0].regravadas, 0);
  assert.equal(amb.aba("IRRIGACOES").objetos().filter((l) => l["Por"] === "Irricontrol").length, 5);
  // o manual continua lá: o importador não apaga nada
  assert.equal(amb.aba("IRRIGACOES").objetos().filter((l) => l["ID"] === "manual1").length, 1);

  // pelo app: só administrador, e sempre força
  const sem = amb.post({ __irricontrol: {} });
  assert.equal(sem.ok, true);
  assert.equal(sem.importacao.importados.length, 1);
  assert.ok(sem.resumo);

  // duas pastas IRRICONTROL (uma vazia ao lado da planilha, outra com os Excel, como a da outra conta): vale a que tem arquivos
  const outraPasta = amb.raiz.createFolder("IRRICONTROL");
  const vazia = amb.pastaApp.pastas.find((p) => p.nome === "IRRICONTROL")!;
  vazia.arquivos.splice(0);
  const a2 = outraPasta.createFile("Resumo Pivô 2.xlsx", ""); a2.bytes = xlsxIrricontrol("F", "Pivô 2");
  assert.equal(amb.chamar<any>("importarIrricontrol", true).importados[0].arquivo, "Resumo Pivô 2.xlsx");
  // link da pasta na CONFIG APP manda em tudo
  const cfg = amb.aba("CONFIG APP");
  const linha = cfg.dados.findIndex((l) => l[0] === "PASTA IRRICONTROL") + 1;
  assert.ok(linha > 0, "CONFIG APP tem PASTA IRRICONTROL");
  const especifica = amb.raiz.createFolder("Pivôs da fazenda");
  const a3 = especifica.createFile("P2.xlsx", ""); a3.bytes = xlsxIrricontrol("F", "Pivô 2");
  cfg.set(linha, 2, "https://drive.google.com/drive/folders/" + especifica.getId() + "?usp=sharing");
  const r4 = amb.chamar<any>("importarIrricontrol", true);
  assert.equal(r4.pasta, "Pivôs da fazenda");
  assert.equal(r4.importados[0].arquivo, "P2.xlsx");
  cfg.set(linha, 2, "pasta do joão");
  assert.throws(() => amb.chamar("importarIrricontrol", true), /cole o link da pasta/);
});

test("cadastro com erro não calcula e explica o problema", () => {
  const amb = comLeiturasPivo2();
  amb.aba("PIVOS").set(2, 3, "girassol");
  assert.throws(() => amb.chamar("calcular_", "2026-02-08"), /Cadastro com problemas[\s\S]*girassol/);
});

test("cultura escrita com acento e maiúscula na planilha é reconhecida", () => {
  const amb = comLeiturasPivo2();
  amb.aba("PIVOS").set(2, 3, " Feijão  PD ");
  const r = amb.chamar("calcular_", "2026-02-08") as { itens: { pivo: { cultura: { nome: string } } }[] };
  assert.equal(r.itens[0]!.pivo.cultura.nome, "Feijão plantio direto");
});

test("relatório do gatilho sem chaves da Ecowitt ainda sai com o que tem, e o erro vai pro LOG", () => {
  const amb = comLeiturasPivo2();
  amb.agoraMs = deLocal("2026-02-08T18:20:00", "America/Sao_Paulo");
  amb.chamar("relatorioDiario");
  assert.equal(amb.emails.length, 1);
  const log = amb.aba("LOG").objetos();
  assert.ok(log.some((l) => l["Ação"] === "recuperar" && /Chaves da Ecowitt/.test(String(l["Detalhe"]))));
  assert.ok(log.some((l) => l["Ação"] === "e-mail" && l["Status"] === "enviado" && l["Dia do relatório"] === "2026-02-08"));
});

test("relatório que falha avisa por e-mail", () => {
  const amb = instalado(); // sem leituras
  amb.agoraMs = deLocal("2026-02-08T18:20:00", "America/Sao_Paulo");
  amb.chamar("relatorioDiario");
  assert.equal(amb.emails.length, 1);
  assert.match(amb.emails[0]!.subject, /relatório não saiu/);
  assert.match(amb.emails[0]!.body, /Nenhuma leitura/);
});

test("coleta ao vivo grava a leitura convertida e não duplica", async () => {
  const amb = instalado();
  amb.props.set("ECOWITT_APPLICATION_KEY", "app");
  amb.props.set("ECOWITT_API_KEY", "api");
  amb.props.set("ECOWITT_MAC", "AA:BB");
  const corpo = await fixture("ecowitt_tempo_real.json");
  amb.respostaHttp = () => ({ code: 200, corpo });
  amb.chamar("coletar");
  amb.chamar("coletar");
  const ls = amb.aba("LEITURAS").objetos();
  assert.equal(ls.length, 1);
  assert.equal(ls[0]!["Quando (hora local)"], "2026-01-21T15:00:00");
  assert.ok(Math.abs(Number(ls[0]!["Temp (°C)"]) - 24.389) < 1e-3);
  assert.match(amb.urls[0]!, /real_time\?application_key=app&api_key=api&mac=AA%3ABB/);
  assert.ok(amb.aba("LOG").objetos().some((l) => l["Status"] === "repetida"));
  // tudo o mais que a estação mandou fica na coluna Extras, em SI, e chega ao app na última leitura
  const extras = JSON.parse(String(ls[0]!["Extras (JSON)"]));
  assert.equal(extras["outdoor.feels_like"], 24.67);
  assert.equal(extras["wind.wind_direction"], 120);
  assert.equal(extras["solar_and_uvi.uvi"], 7);
  amb.chamar("gravarUsuario_", { salvar: { nome: "Fabiana", login: "fabiana", perfil: "ADMIN", pin: "1234" } });
  const tok = amb.post({ __login: { login: "fabiana", pin: "1234" } }).token;
  const ult = amb.get({ acao: "dados", s: tok }).ultimaLeitura;
  assert.equal(ult.extras["outdoor.feels_like"], 24.67);
  assert.equal(ult.ventoMs !== undefined, true);
});

test("recuperação preenche o buraco pelo histórico e mantém a aba em ordem", async () => {
  const amb = instalado();
  for (const [k, v] of [["ECOWITT_APPLICATION_KEY", "a"], ["ECOWITT_API_KEY", "b"], ["ECOWITT_MAC", "c"]]) amb.props.set(k!, v!);
  // leituras ao vivo antes e depois de um buraco
  const leitura = (q: string) => ({ quando: q, chuvaAcumDia: 0, tempC: 22, urPct: 80, radWm2: 100, ventoMs: 2, intervaloMin: 10, fonte: "ecowitt" });
  amb.chamar("gravarLeituras_", [leitura("2026-09-30T08:00:00"), leitura("2026-09-30T08:10:00"), leitura("2026-09-30T12:00:00"), leitura("2026-09-30T12:10:00")]);
  const base = await fixture("ecowitt_historico_30min.json");
  amb.respostaHttp = (url) => {
    const ini = new URL(url).searchParams.get("start_date")!;
    const t0 = deLocal(ini.replace(" ", "T"), "America/Sao_Paulo") / 1000;
    const lista = (v: string) => Object.fromEntries(Array.from({ length: 48 }, (_, i) => [String(t0 + i * 1800), v]));
    return { code: 200, corpo: { ...base, data: { outdoor: { temperature: { unit: "℃", list: lista("25") } } } } };
  };
  amb.agoraMs = deLocal("2026-09-30T12:20:00", "America/Sao_Paulo");
  const r = amb.chamar<{ lacunas: number; gravadas: number; erros: string[] }>("recuperar_", "2026-09-30T08:00:00", "2026-09-30T12:10:00", Date.now());
  assert.equal(r.lacunas, 1);
  assert.equal(r.erros.length, 0);
  assert.ok(amb.urls.every((u) => u.includes("cycle_type=5min")));
  const qs = amb.aba("LEITURAS").objetos().map((l) => String(l["Quando (hora local)"]));
  assert.deepEqual(qs, [...qs].sort());
  const novas = qs.filter((q) => q > "2026-09-30T08:10:00" && q < "2026-09-30T12:00:00");
  assert.equal(novas.length, r.gravadas);
  assert.ok(novas.length >= 7, `recuperadas ${novas.length}`);
});

test("recuperação longa para antes do limite e agenda a continuação", () => {
  const amb = instalado();
  for (const [k, v] of [["ECOWITT_APPLICATION_KEY", "a"], ["ECOWITT_API_KEY", "b"], ["ECOWITT_MAC", "c"]]) amb.props.set(k!, v!);
  amb.agoraMs = deLocal("2026-10-08T10:00:00", "America/Sao_Paulo");
  let chamadas = 0;
  amb.respostaHttp = () => {
    chamadas++;
    if (chamadas === 3) amb.agoraMs! += 5 * 60 * 1000; // estoura o tempo na 3ª consulta
    return { code: 200, corpo: { code: 0, msg: "success", data: [] } };
  };
  amb.chamar("recuperarPeriodo", "2026-02-08", "2026-10-08");
  const estado = JSON.parse(amb.props.get("RECUPERACAO")!);
  assert.ok(estado.de > "2026-02-08T00:00:00" && estado.de < "2026-02-12", estado.de);
  assert.equal(amb.gatilhos.filter((g) => g.funcao === "continuarRecuperacao").length, 1);
  assert.equal(chamadas, 3);
});

test("importar METEO antigo converte °F e radiação em MJ por leitura", () => {
  const amb = instalado();
  const antiga = new (amb.aba("LOG").constructor as new (n: string) => import("./apps_script/fake.ts").FakeSheet)("METEO");
  antiga.dados = [
    ["DataHora", "Chuva_mm", "Temp_C", "UR_pct", "Radiacao_MJ", "Vento_m_s", "Fonte"],
    [new Date("2026-03-06T10:05:41-03:00"), 5.334, 19.11, 96, 0.09552, 4.69, "Ecowitt"],
    [new Date("2026-03-06T10:15:38-03:00"), 5.588, 66.2, 96, 812, 3.3, "Ecowitt"],
  ];
  (amb.ctx.SpreadsheetApp as Record<string, unknown>).openByUrl = () => ({ getSheetByName: () => antiga, getName: () => "MASTER" });
  assert.equal(amb.chamar("importarMeteo", "https://docs.google.com/spreadsheets/d/x/edit"), 2);
  const [a, b] = amb.aba("LEITURAS").objetos();
  assert.equal(a!["Quando (hora local)"], "2026-03-06T10:05:41");
  assert.ok(Math.abs(Number(a!["Radiação (W/m²)"]) - 159.2) < 1e-6);
  assert.ok(Math.abs(Number(b!["Temp (°C)"]) - 19) < 1e-9);
  assert.equal(Number(b!["Radiação (W/m²)"]), 812);
});

test("backup copia a planilha na pasta BACKUP e mantém só as 30 mais novas", () => {
  const amb = instalado();
  const backup = amb.pastaApp.pastas.find((p) => p.nome === "BACKUP")!;
  for (let d = 1; d <= 31; d++) backup.createFile(`MANEJO_IRRIGACAO_BACKUP_2026-08-${String(d).padStart(2, "0")}`, "");
  amb.agoraMs = deLocal("2026-10-08T04:00:00", "America/Sao_Paulo");
  amb.chamar("backupDiario");
  const vivos = backup.arquivos.filter((f) => !f.lixeira).map((f) => f.nome).sort();
  assert.equal(vivos.length, 30);
  assert.equal(vivos.at(-1), "MANEJO_IRRIGACAO_BACKUP_2026-10-08");
  assert.ok(!vivos.includes("MANEJO_IRRIGACAO_BACKUP_2026-08-02"));
});

test("coleta pelo menu mostra a leitura ou o erro na tela", async () => {
  const amb = instalado();
  amb.alertas.length = 0;
  amb.chamar("menuColetar");
  assert.match(amb.alertas.at(-1)!, /Não coletou[\s\S]*Chaves da Ecowitt não configuradas/);

  for (const [k, v] of [["ECOWITT_APPLICATION_KEY", "A1B2C3D4E5F6"], ["ECOWITT_API_KEY", "0000-uuid"], ["ECOWITT_MAC", "AA:BB"]]) amb.props.set(k!, v!);
  amb.respostaHttp = () => ({ code: 200, corpo: { code: 40010, msg: "Illegal Application_Key Parameter", data: [] } });
  amb.chamar("menuColetar");
  assert.match(amb.alertas.at(-1)!, /Illegal Application_Key/);

  const corpo = await fixture("ecowitt_tempo_real.json");
  amb.respostaHttp = () => ({ code: 200, corpo });
  amb.chamar("menuColetar");
  assert.match(amb.alertas.at(-1)!, /Leitura gravada[\s\S]*Temperatura: 24\.4 °C/);
  amb.chamar("menuColetar");
  assert.match(amb.alertas.at(-1)!, /não mandou leitura nova/);
});

test("teste de conexão mostra o que a Ecowitt mandou sem revelar as chaves", async () => {
  const amb = instalado();
  for (const [k, v] of [["ECOWITT_APPLICATION_KEY", "A1B2C3D4E5F60718"], ["ECOWITT_API_KEY", "0000aaaa-1111"], ["ECOWITT_MAC", "AA:BB"]]) amb.props.set(k!, v!);
  const corpo = await fixture("ecowitt_tempo_real.json");
  amb.respostaHttp = () => ({ code: 200, corpo });
  const linhas = amb.chamar<string[]>("testarEcowitt").join("\n");
  assert.match(linhas, /code 0 — success/);
  assert.match(linhas, /outdoor\.temperature: 75\.9 ºF/);
  assert.match(linhas, /rainfall\.daily: 0\.20 in/);
  assert.doesNotMatch(linhas, /0718|1111/);
  assert.match(linhas, /A1B2…18 \(16 caracteres\)/);

  amb.respostaHttp = () => ({ code: 200, corpo: { code: 0, msg: "success", data: [] } });
  assert.match(amb.chamar<string[]>("testarEcowitt").join("\n"), /lista vazia/);
});

test("chaves: limpa invisíveis, desfaz troca e o teste aponta formato errado", () => {
  const amb = instalado();
  const APP = "A1B2C3D4E5F60718293A4B5C6D7E8F90";
  const API = "0000aaaa-1111-4222-8333-444455556666";
  const g = amb.chamar<{ trocadas: boolean }>("guardarChaves_", ` ${API}​\n`, `${APP} `, "aa:bb:cc:dd:ee:ff ");
  assert.equal(g.trocadas, true);
  assert.equal(amb.props.get("ECOWITT_APPLICATION_KEY"), APP);
  assert.equal(amb.props.get("ECOWITT_API_KEY"), API);
  assert.equal(amb.props.get("ECOWITT_MAC"), "AA:BB:CC:DD:EE:FF");

  amb.props.set("ECOWITT_APPLICATION_KEY", API + "​");
  amb.respostaHttp = (url) => {
    assert.ok(!url.includes("%E2%80%8B"), "não manda caractere invisível");
    return { code: 200, corpo: { code: 40010, msg: "Invalid application Key", data: [] } };
  };
  const t = amb.chamar<string[]>("testarEcowitt").join("\n");
  assert.match(t, /Application Key: 0000…66 \(36 caracteres, tinha 1 caractere\(s\) invisível\(is\)\) — PARECE A OUTRA CHAVE/);
  assert.match(t, /API Key: 0000…66 \(36 caracteres\) — formato OK/);
  assert.match(t, /code 40010 — Invalid application Key/);
});

test("sensor de solo da estação aparece no pivô; histórico traz o clima diário", async () => {
  const amb = comLeiturasPivo2();
  amb.props.set("ECOWITT_APPLICATION_KEY", "app"); amb.props.set("ECOWITT_API_KEY", "api"); amb.props.set("ECOWITT_MAC", "AA:BB");
  const corpo = await fixture("ecowitt_tempo_real.json") as { data: Record<string, unknown> };
  corpo.data["soil_ch2"] = { soilmoisture: { time: "1770584400", unit: "%", value: "31" } };
  corpo.data["temp_ch2"] = { temperature: { time: "1770584400", unit: "ºF", value: "77" } };
  corpo.data["pressure"] = { relative: { time: "1770584400", unit: "inHg", value: "29.80" } };
  // a leitura ao vivo passa a ser de 08/02 19h (depois do histórico), como na vida real
  const t = String(Math.floor(Date.UTC(2026, 1, 8, 22) / 1000));
  for (const g of Object.values(corpo.data)) for (const v of Object.values(g as Record<string, { time?: string }>)) v.time = t;
  amb.respostaHttp = () => ({ code: 200, corpo });
  amb.chamar("coletar");
  const cab = amb.aba("PIVOS").getRange(1, 1, 1, amb.aba("PIVOS").getLastColumn()).getValues()[0]!;
  amb.aba("PIVOS").set(2, cab.indexOf("Sensor de solo da estação (canal 1-8)") + 1, 2);
  amb.chamar("calcular_", "2026-02-08");
  const r = amb.chamar<{ pivos: { sensorSolo: { canal: number; umidadePct: number; tempC: number } }[] }>("lerResumo_");
  assert.deepEqual({ ...r.pivos[0]!.sensorSolo, quando: undefined }, { canal: 2, umidadePct: 31, tempC: 25, quando: undefined });
  // rosa dos ventos: a leitura ao vivo tem direção 120° (SE-L) a 2 m/s = 7 km/h → setor 5, faixa 3–10
  const rosa = amb.chamar<{ total: number; calmaria: number; predominante: number; setores: { n: number; faixas: number[]; mediaKmh: number }[] }>("rosaVentos24h_");
  assert.equal(rosa.total, 1);
  assert.equal(rosa.predominante, 5);
  assert.deepEqual([...rosa.setores[5]!.faixas], [0, 1, 0, 0]);
  assert.equal(rosa.setores[5]!.mediaKmh, 7);
  const h = amb.chamar<{ clima: { data: string; tmax: number; et0: number }[] }>("historico_", "Pivô 2", 10);
  assert.equal(h.clima.length, 10);
  assert.equal(h.clima[h.clima.length - 1]!.data, "2026-02-08");
  assert.ok(h.clima[0]!.tmax > 20 && h.clima[0]!.et0 > 0);
});

test("alerta por Telegram: curto, uma vez por dia por fazenda, Markdown com recuo sem formatação", () => {
  const amb = comLeiturasPivo2();
  setFazenda(amb, "Telegram (chat ID)", "123456789, -1001234567");
  amb.props.set("TELEGRAM_BOT_TOKEN", "123456:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA");
  const pedidos: string[] = [];
  amb.respostaHttp = (url) => { if (url.includes("api.telegram.org")) { pedidos.push(url); return { code: 200, corpo: { ok: true, result: {} } }; } return { code: 500, corpo: {} }; };
  amb.chamar("calcularEEnviar_", "2026-02-08", false);
  assert.equal(pedidos.length, 2, "um sendMessage por chat");
  assert.ok(pedidos.every((u) => u.endsWith("/sendMessage")), "um sendMessage por chat");
  const log = amb.aba("LOG").dados.filter((l) => String(l[1]) === "telegram");
  assert.equal(log.length, 1);
  assert.equal(log[0]![2], "enviado");
  // segunda vez no mesmo dia: não repete
  amb.chamar("calcularEEnviar_", "2026-02-08", false);
  assert.equal(pedidos.length, 2);
  assert.equal(amb.aba("LOG").dados.filter((l) => String(l[1]) === "telegram").pop()![2], "já enviado");
  // texto do alerta
  const texto = amb.chamar<string>("montarAlertaTeste_", "2026-02-08");
  assert.match(texto, /^💧 \*Manejo 08\/02\*\n🚿 \*IRRIGAR 1 pivô\* · \d[\d.]* m³ · R\$ [\d.,]+\n• \*Pivô 2\*: 24,\d mm de déficit → percentímetro \*\d+%\*, volta \d+ h \d\d min/);
  assert.match(texto, /App: https:\/\//);
});
