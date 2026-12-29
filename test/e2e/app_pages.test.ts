/**
 * O app de app/ (o mesmo que vai para o GitHub Pages) num Chromium de verdade, servido localmente.
 * As chamadas ao endereço /exec da planilha são desviadas para a planilha simulada (sync/Code.gs no Node).
 * Prints em test/e2e/prints/.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { mkdirSync, readFileSync, existsSync } from "node:fs";
import { deflateRawSync } from "node:zlib";
import { extname, join } from "node:path";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import { xlsxIrricontrol } from "../irricontrol_exemplo.ts";
import { deLocal } from "../../src/coletor/tempo.ts";
import { criarAmbiente, setFazenda, type Ambiente } from "../apps_script/fake.ts";
import { leiturasMeteoCorrigido } from "../pivo2_exemplo.ts";

const PASTA_APP = new URL("../../app/", import.meta.url).pathname;
const PRINTS = new URL("./prints/", import.meta.url).pathname;
const EXEC = "https://script.google.com/macros/s/TESTE123/exec";
const TIPOS: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".webmanifest": "application/manifest+json" };

let servidor: Server, base: string, browser: Browser;
before(async () => {
  mkdirSync(PRINTS, { recursive: true });
  servidor = createServer((req, res) => {
    const caminho = join(PASTA_APP, decodeURIComponent((req.url || "/").split("?")[0]!.replace(/\/$/, "/index.html")));
    if (!caminho.startsWith(PASTA_APP) || !existsSync(caminho)) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { "Content-Type": TIPOS[extname(caminho)] || "application/octet-stream" });
    res.end(readFileSync(caminho));
  });
  await new Promise<void>((ok) => servidor.listen(0, "127.0.0.1", ok));
  base = `http://127.0.0.1:${(servidor.address() as { port: number }).port}/`;
  // CHROMIUM_PATH: usa um Chromium já instalado quando a versão do Playwright não baixou o dela
  browser = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {});
});
after(async () => { await browser?.close(); servidor?.close(); });

function planilha(): Ambiente {
  const amb = criarAmbiente();
  amb.chamar("instalar");
  amb.chamar("gravarLeituras_", leiturasMeteoCorrigido());
  amb.agoraMs = deLocal("2026-02-08T19:00:00", "America/Sao_Paulo");
  amb.chamar("gravarUsuario_", { salvar: { nome: "Fabiana", login: "fabiana", perfil: "ADMIN", pin: "1234" } });
  amb.chamar("gravarUsuario_", { salvar: { nome: "José", login: "jose", perfil: "OPERADOR", pin: "4321" } });
  return amb;
}

/** Pedidos de NDVI feitos ao NASA GIBS (stub) — para o teste do mapa. */
const ndviPedidos: string[] = [];
/** Os cartões de Hoje ficam recolhidos: abre todos (o toque no cabeçalho) para ler o conteúdo. */
async function abrirCards(page: Page) {
  await page.locator(".card.recolhivel").first().waitFor();   // espera os dados chegarem (antes disso não há cartão)
  const fechados = page.locator(".card.recolhivel:not(.aberto) .card-cab");
  for (let n = await fechados.count(); n > 0; n = await fechados.count()) await fechados.first().click();
  await page.waitForFunction(() => !document.querySelector(".card-corpo[hidden]"));
}
/** Abre o app num "celular", com o /exec desviado para a planilha simulada. */
async function abrir(amb: Ambiente): Promise<{ ctx: BrowserContext; page: Page; chamadas: string[] }> {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, serviceWorkers: "block", isMobile: true, hasTouch: true });
  const chamadas: string[] = [];
  await ctx.route(EXEC + "**", async (route) => {
    const req = route.request();
    let corpo: unknown;
    if (req.method() === "GET") {
      const params = Object.fromEntries(new URL(req.url()).searchParams);
      chamadas.push("GET " + params["acao"]);
      corpo = amb.get(params);
    } else {
      const c = JSON.parse(req.postData() || "{}");
      chamadas.push("POST " + Object.keys(c).filter((k) => k.startsWith("__")).join(","));
      corpo = amb.post(c);
    }
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(corpo), headers: { "Access-Control-Allow-Origin": "*" } });
  });
  // Mapa: o Leaflet do CDN vem da cópia local (node_modules) e as imagens de satélite viram um pixel
  const LEAFLET = new URL("../../node_modules/leaflet/dist/", import.meta.url).pathname;
  await ctx.route(/cdnjs\.cloudflare\.com\/ajax\/libs\/leaflet\/1\.9\.4\/leaflet\.min\.(js|css)/, (r) => {
    const js = r.request().url().endsWith(".js");
    r.fulfill({ status: 200, contentType: js ? "text/javascript" : "text/css", body: readFileSync(join(LEAFLET, js ? "leaflet.js" : "leaflet.css")) });
  });
  const PIXEL = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=", "base64");
  await ctx.route(/arcgisonline\.com|openstreetmap\.org/, (r) => r.fulfill({ status: 200, contentType: "image/png", body: PIXEL }));
  await ctx.route(/gibs\.earthdata\.nasa\.gov|sh\.dataspace\.copernicus\.eu/, (r) => {
    const u = r.request().url(); ndviPedidos.push(u);
    if (u.includes("/ogc/fis/")) return r.fulfill({ status: 403, body: "" });   // o navegador não consegue direto: o app pede à planilha
    return r.fulfill({ status: 200, contentType: "image/png", body: PIXEL });
  });
  // Open-Meteo buscado pelo celular: sem internet por padrão (cada teste libera com a própria resposta, se quiser)
  await ctx.route(/open-meteo\.com/, (r) => r.abort("internetdisconnected"));
  const page = await ctx.newPage();
  const erros: string[] = [];
  page.on("pageerror", (e) => erros.push(e.message));
  page.on("dialog", (d) => d.accept());
  (page as unknown as { erros: string[] }).erros = erros;
  await page.goto(base);
  return { ctx, page, chamadas };
}

async function configurarEEntrar(page: Page, login: string, pin: string) {
  await page.getByText("Abrir Ajustes").click();
  await page.fill("#s-url", EXEC);
  await page.getByRole("button", { name: "Salvar" }).click();
  await page.locator("#f-login").waitFor();
  await page.fill("#lg-login", login);
  await page.fill("#lg-pin", pin);
  await page.locator("#f-login button[type=submit]").click();
  await page.getByText(/Olá,/).waitFor();
}

test("primeiro uso: endereço, login e a decisão do dia", async () => {
  const amb = planilha();
  const { ctx, page } = await abrir(amb);
  await page.getByText("cole o endereço da planilha").waitFor();
  await page.screenshot({ path: PRINTS + "0_primeiro_uso.png" });
  await page.getByText("Abrir Ajustes").click();
  await page.fill("#s-url", "https://exemplo.com/qualquer");
  await page.getByRole("button", { name: "Salvar" }).click();
  await page.getByText(/deve começar com https:\/\/script.google.com/).waitFor();
  await page.fill("#s-url", EXEC);
  await page.getByRole("button", { name: "Salvar" }).click();
  await page.locator("#f-login").waitFor();
  await page.screenshot({ path: PRINTS + "1_entrar.png" });
  await page.fill("#lg-login", "fabiana");
  await page.fill("#lg-pin", "9999");
  await page.locator("#f-login button[type=submit]").click();
  await page.getByText("Login ou PIN errado.").waitFor();
  await page.fill("#lg-pin", "1234");
  await page.locator("#f-login button[type=submit]").click();
  await page.locator(".badge.irrigar").first().waitFor();
  // recolhido: só cabeçalho, ciclo e a linha "Hoje"; o toque abre
  const fechado = await page.locator(".card.pivo").first().innerText();
  assert.match(fechado, /Hoje: irrigar 2\d mm · percentímetro \d+% · volta \d+h\d\d · 3 voltas · R\$ \d/);
  assert.doesNotMatch(fechado, /PERCENTÍMETRO\s+\d+%/);
  assert.match(fechado, /Ciclo\s+75\/120 · faltam 45 d/);
  // o selo IRRIGAR já diz que o déficit passou da AFD: nem contador "1 alerta" nem caixa amarela repetindo
  assert.doesNotMatch(fechado, /\d alertas?/);
  // a barra d'água saiu da frente: fica em Detalhes (o % da CAD não aparece no cartão recolhido)
  assert.doesNotMatch(fechado, /\d+%\s+(déficit|irrigar|adequado|saturado)/);
  assert.equal(await page.locator(".card.pivo").first().locator(".faixa-dias").count(), 0, "sem previsão ainda, sem faixa de dias");
  await abrirCards(page);
  const card = await page.locator(".card.pivo").first().innerText();
  assert.match(card, /Pivô 2/);
  assert.match(card, /Soja\s+R3\s+75 DAS/);
  assert.match(card, /Recomendação de hoje: 2\d,\d mm líquidos/);
  assert.match(card, /PERCENTÍMETRO\s+\d+%/i);
  // linha do solo em números: CC, PMP, raiz de hoje, CAD, AFD, déficit e lâmina mínima
  assert.match(card, /CC \d+%\s+PMP \d+%\s+Raiz \d+ cm\s+CAD 70 mm\s+AFD 42 mm\s+Déficit 2\d,\d mm\s+Mín\. 5 mm/);
  // a barra d'água (dentro de Detalhes) traz as marcas em mm: murcha 0, AFD no lugar certo e CAD na ponta direita
  const barra = await page.locator(".card.pivo .agua").first().evaluate((el) => (el as HTMLElement).textContent || "");
  assert.match(barra, /murcha 0\s*AFD 42 mm\s*CAD 70 mm/);
  const posAfd = await page.locator(".card.pivo .m-afd").first().evaluate((el) => parseFloat((el as HTMLElement).style.left));
  assert.ok(posAfd > 35 && posAfd < 45, "AFD de 42 mm numa CAD de 70 cai em 40% da barra: " + posAfd);
  // 27,6 mm de déficit = 32,4 brutos: não cabe numa volta de 36 h → plano de 3 voltas, e o pivô vence o consumo
  assert.match(card, /Plano: 3 voltas de 10,8 mm a 51%/);
  assert.match(card, /déficit zera em ≈ \d+ dias rodando direto/);
  assert.doesNotMatch(card, /passou da AFD/);
  assert.doesNotMatch(card, /Déficit maior do que uma volta repõe/);
  assert.equal(await page.locator(".card.pivo").first().locator(".alertas:not(.det .alertas)").count(), 0, "sem caixa amarela na frente repetindo o que o cartão já mostra");
  assert.match(await page.locator(".resumo").innerText(), /1 pivô pra irrigar/);
  // a última leitura da planilha de teste é de 2026: pro relógio de hoje a estação está parada há meses → aviso vermelho no cartão de cima
  assert.match(await page.locator(".resumo .alertas li.grave").innerText(), /Estação parada: sem leitura há \d+ dias \(última 08\/02 13:30\)\. O cálculo das 18h sai estimado/);
  // totais do dia: a volta de hoje de cada pivô em IRRIGAR (lâmina bruta, m³ pela área, kWh e R$)
  assert.match(await page.locator(".totais-hoje").innerText(), /PRA HOJE\s+1 pivô\s+1\d mm brutos\s+[\d.]+ m³\s+[\d.]+ kWh\s+R\$ [\d.]+/i);
  const [pdf] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: /PDF/ }).click()]);
  assert.equal(pdf.suggestedFilename(), "2026-02-08.pdf");
  await page.getByText(/2026-02-08\.pdf pronto/).waitFor();
  assert.match(await page.locator("#user-chip").innerText(), /Fabiana/);
  assert.ok(await page.locator("#sync-status.ok").count() === 1, "estado sincronizado");
  await page.screenshot({ path: PRINTS + "2_hoje.png", fullPage: true });
  assert.deepEqual((page as unknown as { erros: string[] }).erros, []);
  await ctx.close();
});

test("operador lança irrigação, a decisão muda e a planilha recebe com o nome dele", async () => {
  const amb = planilha();
  const { ctx, page } = await abrir(amb);
  await configurarEEntrar(page, "jose", "4321");
  // botão "Lancei a volta de hoje" no cartão do pivô: confirma inline e grava pelo percentímetro recomendado
  await abrirCards(page);
  await page.getByRole("button", { name: /Lancei a volta de hoje/ }).click();
  await page.getByText(/Registrar irrigação de 08\/02 no Pivô 2: percentímetro \d+% ≈ \d+,\d mm líquidos \(1 das 3 voltas do plano\)/).waitFor();
  await page.getByRole("button", { name: "Confirmar" }).click();
  await page.waitForFunction(() => !!document.querySelector(".lancei-feito"));
  await page.waitForFunction(() => document.querySelector("#sync-status.ok") !== null && !document.querySelector(".badge.pend"));
  const l0 = amb.aba("IRRIGACOES").objetos();
  assert.equal(l0.length, 1);
  assert.match(String(l0[0]!["Obs."]), /percentímetro \d+% .* · pelo cartão Hoje/);
  assert.equal(l0[0]!["Por"], "José");
  assert.match(await page.locator(".card.pivo").first().innerText(), /Lançado hoje: \d+,\d mm líquidos/);
  await page.getByRole("link", { name: /Lançar/ }).click();
  await page.getByRole("button", { name: "Apagar" }).click();
  await page.getByText("Nada lançado ainda.").waitFor();
  assert.equal(amb.aba("IRRIGACOES").getLastRow(), 1);
  assert.equal(await page.locator("#l-data").inputValue(), "2026-02-08");
  await page.getByRole("button", { name: "Pela lâmina (mm)" }).click();
  await page.fill("#l-mm", "25");
  await page.fill("#l-obs", "percentímetro 30%");
  await page.locator("#f-lanc button[type=submit]").click();
  await page.waitForFunction(() => !document.querySelector(".badge.pend"));
  await page.getByText(/· José/).waitFor();
  const linhas = amb.aba("IRRIGACOES").objetos();
  assert.equal(linhas.length, 1);
  assert.equal(linhas[0]!["Por"], "José");
  assert.equal(linhas[0]!["Lâmina líquida aplicada (mm)"], 25);
  await page.screenshot({ path: PRINTS + "3_lancar.png", fullPage: true });
  await page.getByRole("link", { name: /Hoje/ }).click();
  await page.getByText("NÃO IRRIGAR").first().waitFor();

  await page.getByRole("link", { name: /Lançar/ }).click();
  await page.getByRole("button", { name: "Apagar" }).click();
  await page.getByText("Nada lançado ainda.").waitFor();
  assert.equal(amb.aba("IRRIGACOES").getLastRow(), 1);

  // pelo percentímetro: o app mostra a lâmina estimada e a planilha grava a lâmina líquida do equipamento
  await page.getByRole("button", { name: "Pelo percentímetro" }).click();
  await page.fill("#l-pct", "40");
  await page.getByText(/≈ 11,8 mm líquidos \(13,9 brutos\)/).waitFor();
  await page.locator("#f-lanc button[type=submit]").click();
  await page.waitForFunction(() => !document.querySelector(".badge.pend"));
  const l2 = amb.aba("IRRIGACOES").objetos();
  assert.equal(l2.length, 1);
  assert.equal(l2[0]!["Lâmina líquida aplicada (mm)"], 11.8);
  assert.match(String(l2[0]!["Obs."]), /percentímetro 40%/);
  await ctx.close();
});

test("sem internet: o lançamento fica na fila e sobe quando o sinal volta, sem duplicar", async () => {
  const amb = planilha();
  const { ctx, page, chamadas } = await abrir(amb);
  await configurarEEntrar(page, "jose", "4321");
  await page.getByRole("link", { name: /Lançar/ }).click();
  await ctx.setOffline(true);
  await ctx.unroute(EXEC + "**");
  await ctx.route(EXEC + "**", (r) => r.abort("internetdisconnected"));
  await page.getByRole("button", { name: "🌱 Umidade do solo" }).click();
  await page.fill("#l-raiz", "28");
  await page.locator("#f-lanc button[type=submit]").click();
  await page.locator(".badge.pend").waitFor();
  assert.match(await page.locator("#fila-bar").innerText(), /1 lançamento\(s\) esperando internet/);
  await page.waitForFunction(() => /Sem (internet|conexão)/.test(document.querySelector("#sync-status")!.textContent || ""));
  assert.equal(amb.aba("UMIDADE").getLastRow(), 1);
  await page.screenshot({ path: PRINTS + "4_sem_internet.png", fullPage: true });

  // volta a internet (e a planilha)
  await ctx.unroute(EXEC + "**");
  await ctx.route(EXEC + "**", async (route) => {
    const req = route.request();
    const corpo = req.method() === "GET" ? amb.get(Object.fromEntries(new URL(req.url()).searchParams)) : amb.post(JSON.parse(req.postData() || "{}"));
    chamadas.push(req.method());
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(corpo) });
  });
  await ctx.setOffline(false);
  await page.waitForFunction(() => document.querySelector("#fila-bar")!.hasAttribute("hidden"), null, { timeout: 15000 });
  assert.equal(amb.aba("UMIDADE").getLastRow(), 2);
  // reenvio do mesmo id (ex.: resposta perdida) não duplica
  const id = amb.aba("UMIDADE").objetos()[0]!["ID"];
  const s = await page.evaluate(() => JSON.parse(localStorage.getItem("irrigacao_sessao")!).token);
  amb.post({ s, __lancamento: { id, tipo: "umidade", pivo: "Pivô 2", data: "2026-02-08", umidadeRaiz: 28 } });
  assert.equal(amb.aba("UMIDADE").getLastRow(), 2);
  await ctx.close();
});

test("Irricontrol: o administrador importa os Excel da pasta IRRICONTROL pelo Lançar; o operador não vê o botão", async () => {
  const amb = planilha();
  const pasta = amb.pastaApp.pastas.find((p) => p.nome === "IRRICONTROL")!;
  const arq = pasta.createFile("Resumo Pivô 2.xlsx", "");
  arq.bytes = xlsxIrricontrol("Fazenda Exemplo", "Pivô 2", [
    { inicio: "06/02/2026, 21:30:00", fim: "07/02/2026, 05:30:00", a0: 10, a1: 190, horas: 8, lamina: 6 },
    { inicio: "07/02/2026, 21:30:00", fim: "08/02/2026, 05:30:00", a0: 190, a1: 10, horas: 8, lamina: 6 },
  ]);
  const { ctx, page } = await abrir(amb);
  await configurarEEntrar(page, "jose", "4321");
  await page.locator("#nav").getByRole("link", { name: /Lançar/ }).click();
  await page.locator("#f-lanc").waitFor();
  assert.equal(await page.getByRole("button", { name: "Importar agora" }).count(), 0);
  await ctx.close();

  const adm = await abrir(amb);
  await configurarEEntrar(adm.page, "fabiana", "1234");
  await adm.page.locator("#nav").getByRole("link", { name: /Lançar/ }).click();
  await adm.page.getByRole("button", { name: "Importar agora" }).click();
  await adm.page.locator("#toast").filter({ hasText: /Pivô 2: 2 dia\(s\), 5,2 mm/ }).waitFor();   // 180° de 360 × 6 mm = 3 brutos × 85% = 2,55 → 2,6 por dia
  await adm.page.getByText(/· Irricontrol/).first().waitFor();
  const irr = amb.aba("IRRIGACOES").objetos();
  assert.deepEqual(irr.map((l) => [l["Data"], l["Lâmina líquida aplicada (mm)"], l["Por"]]), [["2026-02-07", 2.6, "Irricontrol"], ["2026-02-08", 2.6, "Irricontrol"]]);
  assert.ok(adm.chamadas.includes("POST __irricontrol"));
  await adm.page.screenshot({ path: PRINTS + "lancar-irricontrol.png", fullPage: true });
  await adm.ctx.close();
});

test("medição que zera um déficit grande: o cartão mostra a diferença e o botão abre Lançar já preenchido com data passada", async () => {
  const amb = planilha();
  amb.chamar("gravarLancamento_", { id: "Umed1", tipo: "umidade", pivo: "Pivô 2", data: "2026-02-08", umidadeRaiz: "29" }, { nome: "Fabiana", login: "fabiana" });
  const { ctx, page } = await abrir(amb);
  await configurarEEntrar(page, "jose", "4321");
  await abrirCards(page);
  const bloco = page.locator(".medicao-dif");
  assert.match(await bloco.innerText(), /Medição de 08\/02: o solo estava 12,6 mm mais úmido do que a conta dizia\. Provável irrigação ou chuva não lançada/);
  // o alerta do motor não aparece repetido no cartão
  assert.equal(await page.locator(".card.pivo").first().locator("li", { hasText: /^.*Medição de umidade:/ }).count(), 0);
  await page.getByRole("button", { name: /Lançar irrigação de 12,6 mm/ }).click();
  await page.waitForURL(/#\/lancar$/);
  assert.equal(await page.inputValue("#l-pivo"), "Pivô 2");
  assert.equal(await page.inputValue("#l-mm"), "12,6");
  assert.equal(await page.inputValue("#l-data"), "2026-02-07");
  assert.equal(await page.inputValue("#l-obs"), "pela medição de 08/02");
  await page.screenshot({ path: PRINTS + "lancar-pela-medicao.png", fullPage: true });
  await page.locator("#f-lanc button[type=submit]").click();
  await page.waitForFunction(() => document.querySelector("#sync-status.ok") !== null && !document.querySelector(".badge.pend"));
  const irr = amb.aba("IRRIGACOES").objetos();
  assert.equal(irr.length, 1);
  assert.equal(irr[0]!["Data"], "2026-02-07");
  assert.equal(Number(irr[0]!["Lâmina líquida aplicada (mm)"]), 12.6);
  assert.equal(irr[0]!["Obs."], "pela medição de 08/02");
  // de volta em Hoje: com a irrigação lançada a conta bate com a medição (diferença < 5 mm) e o aviso some
  await page.evaluate(() => { location.hash = "#/hoje"; });
  await abrirCards(page);
  assert.equal(await page.locator(".medicao-dif").count(), 0);
  assert.match(await page.locator(".card.pivo").first().innerText(), /Déficit 15,0 mm/);
  assert.deepEqual((page as unknown as { erros: string[] }).erros, []);
  await ctx.close();
});

test("clima sem previsão: mostra o motivo do LOG e o administrador atualiza pelo app", async () => {
  const amb = planilha();
  amb.respostaHttp = () => ({ code: 503, corpo: {} });
  amb.chamar("atualizarPrevisao");   // falha e deixa o motivo no LOG
  const { ctx, page, chamadas } = await abrir(amb);
  await configurarEEntrar(page, "fabiana", "1234");
  await page.locator("#nav").getByRole("link", { name: /Clima/ }).click();
  await page.getByText(/Última tentativa da planilha: .* — erro/).waitFor();
  await page.getByText(/Open-Meteo: HTTP 503/).waitFor();
  // a busca automática (1,5 s depois de sincronizar) falha com a internet "caída" e fica no LOG; espera ela acabar
  // antes de trocar a resposta, senão ela emenda com a do botão e as duas rodadas são contadas
  await page.waitForFunction(() => (localStorage.getItem("irrigacao_log") || "").includes("Previsão pelo celular"));
  // "Atualizar": o celular busca o Open-Meteo (a planilha continua sem conseguir: 503) e manda pra planilha
  const om = JSON.parse(readFileSync(new URL("../fixtures/previsao_openmeteo_modelos.json", import.meta.url), "utf8"));
  const time: string[] = [], temperature_2m: number[] = [], relative_humidity_2m: number[] = [], wind_speed_10m: number[] = [], wind_gusts_10m: number[] = [], precipitation: number[] = [], precipitation_probability: number[] = [];
  const h0 = new Date(); h0.setMinutes(0, 0, 0);
  for (let i = 0; i < 48; i++) {
    const d = new Date(h0.getTime() + i * 3600_000);
    time.push(new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 13) + ":00"); temperature_2m.push(24); relative_humidity_2m.push(70); wind_speed_10m.push(1.5); wind_gusts_10m.push(2); precipitation.push(0); precipitation_probability.push(5);
  }
  const omHoras = { hourly: { time, temperature_2m, relative_humidity_2m, wind_speed_10m, wind_gusts_10m, precipitation, precipitation_probability } };
  const ensemble = JSON.parse(readFileSync(new URL("../fixtures/previsao_ensemble.json", import.meta.url), "utf8"));
  const sazonal = JSON.parse(readFileSync(new URL("../fixtures/previsao_sazonal.json", import.meta.url), "utf8"));
  const pedidosCel: string[] = [];
  await ctx.route(/open-meteo\.com/, (r) => { const u = r.request().url(); pedidosCel.push(u); return r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(u.includes("seasonal-api") ? sazonal : u.includes("ensemble-api") ? ensemble : u.includes("hourly=") ? omHoras : om), headers: { "Access-Control-Allow-Origin": "*" } }); });
  await page.getByRole("button", { name: /Atualizar/ }).click();
  await page.getByText(/Previsão atualizada pelo celular/).waitFor();
  await page.getByText("Próximos dias").waitFor();
  await page.locator(".prev-dia").first().waitFor();
  assert.equal(pedidosCel.length, 4);
  assert.ok(pedidosCel.some((u) => u.includes("models=best_match,ecmwf_ifs025")));
  assert.ok(pedidosCel.some((u) => u.includes("ensemble-api.open-meteo.com")));
  assert.ok(pedidosCel.some((u) => u.includes("seasonal-api.open-meteo.com")));
  // a aba Clima não mostra mais o cartão dos 60 dias nem o mapa (os 60 dias ficam só na aba PREVISAO 60 DIAS da planilha)
  assert.equal(await page.getByText("Próximos 60 dias").count(), 0);
  assert.equal(await page.locator(".mini-mapa").count(), 0);
  assert.ok(chamadas.includes("POST __previsaoDados"));
  // a lista de fontes fica dentro dos detalhes; o rodapé só diz quando atualizou
  await page.locator(".prev-rodape", { hasText: /^Atualizado \d\d\/\d\d \d\d:\d\d · a previsão não entra no balanço; só avisa\.$/ }).waitFor();
  await page.locator(".prev-det").getByText(/Fonte: Open-Meteo \(6 modelos\) via app \+ ECMWF ensemble \(51 rodadas\) via app/).waitFor({ state: "attached" });
  // a chance de 09/02 é a do ensemble (100%, 11 rodadas no fixture) e a faixa p10–p90 aparece no dia
  const dia9 = page.locator(".prev-dia", { hasText: "09/02" });
  await dia9.locator(".prev-ens", { hasText: "100%" }).waitFor();
  await dia9.locator(".prev-faixa", { hasText: "6–18 mm" }).waitFor();
  await page.locator(".j48").waitFor(); // as 48 h também vieram pelo celular
  // sem Open-Meteo na planilha, a aba PREVISAO ficou com os números que o celular mandou
  assert.equal(amb.aba("PREVISAO").objetos().find((l) => String(l["Data"]).slice(0, 10) === "2026-02-09")!["Chuva prevista (mm)"], 12.4);
  await ctx.close();
});

test("avisos no celular: liga em Ajustes e, ao sincronizar um dia com pivô pedindo irrigação, mostra a notificação", async () => {
  const amb = planilha();
  const { ctx, page } = await abrir(amb);
  await ctx.grantPermissions(["notifications"]);
  await configurarEEntrar(page, "jose", "4321");
  // registra as notificações mostradas (pelo service worker ou direto)
  await page.evaluate(() => {
    const w = window as unknown as { __notifs: string[]; Notification: typeof Notification };
    w.__notifs = [];
    const Orig = w.Notification;
    const Fake = function (this: unknown, t: string, o: { body?: string }) { w.__notifs.push(t + " | " + (o && o.body)); } as unknown as typeof Notification;
    Object.defineProperty(Fake, "permission", { get: () => "granted" });
    (Fake as unknown as { requestPermission: () => Promise<string> }).requestPermission = () => Promise.resolve("granted");
    w.Notification = Fake; void Orig;
    // serviço de push simulado: a inscrição "chega" com um endpoint do FCM
    const sub = { endpoint: "https://fcm.googleapis.com/fcm/send/e2e-aparelho", unsubscribe: () => Promise.resolve(true), toJSON: () => ({ endpoint: "https://fcm.googleapis.com/fcm/send/e2e-aparelho", keys: { p256dh: "pk", auth: "au" } }) };
    let inscrito: typeof sub | null = null;
    const reg = { pushManager: { getSubscription: () => Promise.resolve(inscrito), subscribe: (o: { applicationServerKey: Uint8Array }) => { if (!o.applicationServerKey || o.applicationServerKey.length !== 65) return Promise.reject(new Error("chave VAPID ruim")); inscrito = sub; return Promise.resolve(sub); } },
      showNotification: (t: string, o: { body?: string }) => { w.__notifs.push(t + " | " + (o && o.body)); return Promise.resolve(); } };
    Object.defineProperty(navigator.serviceWorker, "ready", { get: () => Promise.resolve(reg) });
    navigator.serviceWorker.getRegistration = () => Promise.resolve(reg as unknown as ServiceWorkerRegistration);
  });
  await page.goto(base + "#/sync");
  await page.getByText("Avisos no celular").waitFor();
  await page.locator("#avisos-on + span").click();
  await page.getByText("Avisos ligados neste celular.").waitFor();
  await page.getByText(/a planilha manda o aviso pra este celular, mesmo com o app fechado/).waitFor();
  assert.deepEqual(amb.aba("PUSH").objetos().map((l) => [l["Endpoint"], l["Login"]]), [["https://fcm.googleapis.com/fcm/send/e2e-aparelho", "jose"]]);
  await page.waitForFunction(() => ((window as unknown as { __notifs: string[] }).__notifs || []).length > 0);
  const notifs = await page.evaluate(() => (window as unknown as { __notifs: string[] }).__notifs);
  assert.match(notifs[0]!, /🚿 Irrigar 1 pivô · 08\/02 \| Pivô 2 \d+% \(2\d mm\)/);
  // sincronizar de novo o mesmo dia não repete o aviso
  await page.getByRole("button", { name: /Puxar agora/ }).click();
  await page.waitForTimeout(500);
  assert.equal((await page.evaluate(() => (window as unknown as { __notifs: string[] }).__notifs)).length, 1);
  // desligar tira a inscrição da planilha
  await page.locator("#avisos-on + span").click();
  await page.waitForFunction(() => !document.querySelector("#avisos-on:checked"));
  await page.waitForTimeout(300);
  assert.equal(amb.aba("PUSH").objetos().length, 0);
  await ctx.close();
});

test("histórico desenha gráfico e tabela", async () => {
  const amb = planilha();
  const { ctx, page } = await abrir(amb);
  await configurarEEntrar(page, "jose", "4321");
  await page.getByRole("link", { name: /Histórico/ }).click();
  await page.locator("#grafico svg").waitFor();
  // modelo iCrop: um painel escuro com chuva/irrigação penduradas no topo e a água disponível embaixo; totais acumulados em cima
  assert.equal(await page.locator("#grafico .gfx-titulo").count(), 2);
  assert.equal(await page.locator("#grafico .gfx-painel").count(), 1, "painel escuro");
  assert.match(await page.locator("#grafico .acum").innerText(), /Valores acumulados · 20 dias[\s\S]*Consumo \(ETc\)\s+\d+\s*mm[\s\S]*ET₀\s+\d+\s*mm[\s\S]*Chuva\s+\d+\s*mm[\s\S]*Irrigação\s+\d+\s*mm[\s\S]*Dias em estresse\s+\d+/i);
  // chuva pendurada no topo: a barra começa na borda de cima do painel
  const topoChuva = await page.locator("#grafico .gfx-chuva").first().getAttribute("y");
  const topoPainel = await page.locator("#grafico .gfx-painel").getAttribute("y");
  assert.equal(Number(topoChuva), Number(topoPainel));
  assert.equal(await page.locator("#grafico .gfx-def").count(), 1);
  assert.equal(await page.locator("#grafico .gfx-afd").count(), 1);
  assert.equal(await page.locator("#grafico .gfx-cc").count(), 1, "linha da capacidade de campo");
  assert.equal(await page.locator("#grafico .gfx-pmp").count(), 1, "linha do ponto de murcha no zero");
  assert.ok((await page.locator("#grafico .gfx-chuva").count()) > 0, "colunas de chuva");
  // água disponível = CAD − déficit: Pivô 2 com CAD 70 e déficit ~27 → ~43 mm
  assert.match((await page.locator("#grafico .gfx-rotulo").textContent())!, /4\d mm hoje \(déficit 2\d,\d\)/);
  assert.match((await page.locator("#grafico .gfx-rotulo-cc").textContent())!, /capacidade de campo \(CAD 70 mm\)/);
  assert.equal(await page.locator(".gfx-legenda span").count(), 9);
  assert.match(await page.locator(".gfx-legenda").innerText(), /Umidade de segurança[\s\S]*Ponto de murcha \(PMP\)/);
  // crosshair + tooltip ao tocar no gráfico
  const hit = page.locator("#grafico .gfx-hit");
  const caixa = (await hit.boundingBox())!;
  await hit.dispatchEvent("pointermove", { clientX: caixa.x + caixa.width * 0.5, clientY: caixa.y + caixa.height * 0.3, bubbles: true });
  await page.locator("#grafico .gfx-tip").waitFor();
  const tip = await page.locator("#grafico .gfx-tip").innerText();
  assert.match(tip, /\d\d\/\d\d\/2026 · \d+ DAS · R\d[\s\S]*\d+,\d mm\s+água disponível[\s\S]*déficit \(falta pra encher\)[\s\S]*capacidade de campo \(CAD\)[\s\S]*limite de estresse \(CAD − AFD\)[\s\S]*consumo \(ETc\)/);
  assert.equal(await page.locator("#grafico .gfx-cross.on").count(), 1, "crosshair visível");
  await hit.dispatchEvent("pointerleave", { bubbles: true });
  assert.equal(await page.locator("#grafico .gfx-tip").isHidden(), true);
  assert.equal(await page.locator("#tab-hist tbody tr").count(), 20);
  const resumo = await page.locator("#resumo-hist").innerText();
  assert.match(resumo, /Pivô 2 · 20 dias/);
  assert.match(resumo, /CONSUMO \(ETC\)\s+\d+/i);
  assert.match(resumo, /ÁGUA NO SOLO AGORA\s+4\d\s+de 70 mm \(CAD\)/i);
  assert.match(resumo, /Pediu irrigação em \d+ dias?/);
  assert.match(resumo, /Cobertura: chuva \+ irrigação = \d+% do consumo/);
  // barras Recomendado × Irrigado × Chuva (recomendado = ETc − chuva útil) e o calendário do mês do último dia
  assert.equal(await page.locator(".barras3 .barra").count(), 3);
  assert.match(resumo, /RECOMENDADO[\s\S]*IRRIGADO[\s\S]*CHUVA ÚTIL/i);
  assert.match(resumo, /Sem consumo descoberto no período: a chuva cobriu tudo\./);   // 144 mm de chuva útil contra 80 mm de ETc
  assert.match(resumo, /Fevereiro 2026/);
  assert.equal(await page.locator(".cal .cel:not(.vazio)").count(), 28);
  assert.equal(await page.locator(".cal .cel.hoje").count(), 1, "08/02 marcado");
  assert.ok((await page.locator(".cal .cel.fut").count()) >= 20, "dias sem dados apagados");
  assert.ok((await page.locator(".cal .cel.buraco").count()) >= 1, "dia em que pediu irrigação sem lançamento");
  await page.getByRole("button", { name: "Mês anterior" }).click();
  await page.getByText("Janeiro 2026").waitFor();
  assert.equal(await page.locator(".cal .cel:not(.vazio)").count(), 31);
  assert.ok(await page.getByRole("button", { name: "Mês anterior" }).isDisabled(), "antes de 20/01 não tem dados");
  await page.getByRole("button", { name: "Mês seguinte" }).click();
  await page.getByText("Fevereiro 2026").waitFor();
  assert.equal(await page.locator("#tab-hist thead th").count(), 8);
  await page.getByRole("button", { name: "Mais colunas" }).click();
  assert.equal(await page.locator("#tab-hist thead th").count(), 14);
  assert.match(await page.locator("#tab-hist tbody tr").first().innerText(), /R3/);
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: /Baixar CSV/ }).click()]);
  assert.equal(download.suggestedFilename(), "balanco_Piv_2_2026-01-20_2026-02-08.csv");
  await page.selectOption("#h-dias", "15");
  await page.waitForFunction(() => document.querySelectorAll("#grafico svg .gfx-eixo").length > 0 && document.querySelector("#tab-hist tbody")!.querySelectorAll("tr").length === 15);
  await page.screenshot({ path: PRINTS + "5_historico.png", fullPage: true });
  await ctx.close();
});

test("pivôs: operador só vê; administrador edita e a planilha valida", async () => {
  const amb = planilha();
  let { ctx, page } = await abrir(amb);
  await configurarEEntrar(page, "jose", "4321");
  await page.getByRole("link", { name: /Pivôs/ }).click();
  await page.getByText("Só o administrador edita os pivôs.").waitFor();
  await page.getByRole("link", { name: "Ver" }).click();
  assert.equal(await page.locator("#p_raioM").isDisabled(), true);
  await ctx.close();

  ({ ctx, page } = await abrir(amb));
  await configurarEEntrar(page, "fabiana", "1234");
  await page.getByRole("link", { name: /Pivôs/ }).click();
  await page.getByRole("link", { name: "Editar" }).click();
  await page.fill("#p_pmp", "40");
  await page.locator("#f-pivo button[type=submit]").click();
  await page.getByText(/PMP precisa ser menor que a CC/).waitFor();
  await page.fill("#p_pmp", "18");
  await page.fill("#p_laminaMinimaMm", "6,5");
  // ajuda do solo: CAD/AFD ao vivo, referência por textura e conversão do laudo (% peso → % volume)
  await page.getByText(/CAD com raiz de 50 cm = 70 mm, AFD ≈ 42 mm/).waitFor();
  await page.selectOption("#p_textura", "argiloso");
  await page.getByText(/Referência pra solo argiloso \(Latossolo do Cerrado\)/).waitFor();
  await page.locator('[data-act="usar-textura"]').click();
  assert.equal(await page.inputValue("#p_cc"), "34");
  assert.equal(await page.inputValue("#p_pmp"), "21");
  assert.equal(await page.inputValue("#p_densidade"), "1,15");
  await page.locator("#solo-laudo summary").click();
  await page.fill("#l-cc1", "28"); await page.fill("#l-pmp1", "16"); await page.fill("#l-cc2", "26"); await page.fill("#l-pmp2", "15"); await page.fill("#l-dens", "1,2");
  await page.locator('[data-act="converter-laudo"]').click();
  // raiz máxima 50 cm → 20 cm da camada 1 e 20 cm da camada 2 (até 40): média 27 × 1,2 = 32,4 · 15,5 × 1,2 = 18,6
  assert.equal(await page.inputValue("#p_cc"), "32,4");
  assert.equal(await page.inputValue("#p_pmp"), "18,6");
  await page.screenshot({ path: PRINTS + "6_pivos_solo.png", fullPage: true });
  await page.locator("#f-pivo button[type=submit]").click();
  await page.getByText("✅ Pivô salvo").waitFor();
  const salvo = amb.aba("PIVOS").objetos()[0]!;
  assert.equal(salvo["Lâmina mínima p/ irrigar (mm)"], 6.5);
  assert.equal(salvo["Textura do solo"], "argiloso");
  assert.equal(salvo["Densidade do solo (g/cm³)"], 1.2);
  assert.equal(salvo["Capacidade de campo (%)"], 32.4);
  await page.screenshot({ path: PRINTS + "6_pivos.png", fullPage: true });
  await ctx.close();
});

test("administrador cria usuário pelo app; computador mostra o menu lateral", async () => {
  const amb = planilha();
  const { ctx, page } = await abrir(amb);
  await configurarEEntrar(page, "fabiana", "1234");
  await page.goto(base + "#/usuarios");
  await page.getByText("José").waitFor();
  await page.fill("#u-nome", "Ana");
  await page.fill("#u-login", "ana");
  await page.fill("#u-pin", "5555");
  await page.locator("#f-user button[type=submit]").click();
  await page.getByText("Usuário salvo.").waitFor();
  assert.ok(amb.aba("USUÁRIOS APP").objetos().some((u) => u["LOGIN"] === "ana"));
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(base + "#/hoje");
  await page.locator(".badge.irrigar").first().waitFor();
  assert.equal(await page.locator(".brand-title").isVisible(), true);
  assert.deepEqual((await page.locator("#nav a.active").allInnerTexts()).map((t) => t.replace(/\W*\n/, "")), ["Hoje"]);
  await page.mouse.move(1000, 700);
  await page.screenshot({ path: PRINTS + "7_computador.png" });
  await ctx.close();
});

test("link do menu (?exec=) já liga o app à planilha", async () => {
  const amb = planilha();
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: "block" });
  await ctx.route(EXEC + "**", async (route) => {
    const req = route.request();
    const corpo = req.method() === "GET" ? amb.get(Object.fromEntries(new URL(req.url()).searchParams)) : amb.post(JSON.parse(req.postData() || "{}"));
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(corpo) });
  });
  const page = await ctx.newPage();
  await page.goto(base + "?exec=" + encodeURIComponent(EXEC));
  await page.getByText("App ligado à planilha").waitFor();
  assert.equal(new URL(page.url()).search, "", "o endereço sai da barra");
  await page.locator("#f-login").waitFor();
  await page.fill("#lg-login", "jose");
  await page.fill("#lg-pin", "4321");
  await page.locator("#f-login button[type=submit]").click();
  await page.locator(".badge.irrigar").first().waitFor();
  await ctx.close();
});

test("pivôs: culturas com nome, sugestão da Embrapa preenche o solo e a curva de Kc aparece", async () => {
  const amb = planilha();
  const { ctx, page } = await abrir(amb);
  await configurarEEntrar(page, "fabiana", "1234");
  await abrirCards(page);
  await page.getByText("Detalhes").first().click();
  await page.getByText("Curva de Kc do ciclo").first().click();
  await page.locator("svg[aria-label='Curva de Kc']").first().waitFor();
  await page.getByRole("link", { name: /Pivôs/ }).click();
  await page.getByText(/Soja · plantio/).waitFor();
  await page.getByRole("link", { name: "Editar" }).click();
  assert.equal(await page.locator("#p_cultura option:checked").textContent(), "Soja (120 dias)");
  await page.selectOption("#p_cultura", "trigo");
  await page.getByText(/raiz máxima 40 cm em 50 dias, fator fixo 0,40/).waitFor();
  await page.getByRole("button", { name: "Usar", exact: true }).click();
  assert.equal(await page.inputValue("#p_raizMaxCm"), "40");
  assert.equal(await page.inputValue("#p_fatorFixo"), "0,4");
  await page.fill("#p_cicloDias", "130");
  await page.locator("#f-pivo button[type=submit]").click();
  await page.getByText("✅ Pivô salvo").waitFor();
  assert.equal(amb.aba("PIVOS").objetos()[0]!["Ciclo (dias, vazio = padrão)"], 130);
  await page.getByText(/Trigo \(130 dias\)/).waitFor();
  await page.screenshot({ path: PRINTS + "9_culturas.png", fullPage: true });
  await ctx.close();
});

/** KML com um desenho por pivô (contorno circular aproximado) — nomes como vêm do Google Earth. */
function kmlExemplo(nomes: string[]): string {
  const pm = nomes.map((n, i) => {
    const lat0 = -14.9 - i * 0.02, lon0 = -46.25, r = 0.0036; // ~400 m
    const pts = Array.from({ length: 36 }, (_, k) => { const a = (k / 36) * 2 * Math.PI; return `${(lon0 + r * Math.cos(a)).toFixed(6)},${(lat0 + r * Math.sin(a)).toFixed(6)},0`; });
    return `<Placemark><name>${n}</name><Polygon><outerBoundaryIs><LinearRing><coordinates>${pts.join(" ")} ${pts[0]}</coordinates></LinearRing></outerBoundaryIs></Polygon></Placemark>`;
  });
  return `<?xml version="1.0" encoding="UTF-8"?><kml xmlns="http://www.opengis.net/kml/2.2"><Document><name>Pivôs</name>${pm.join("")}</Document></kml>`;
}
/** .kmz = zip com um doc.kml dentro (deflate), como o Google Earth salva. */
function kmzDe(kml: string): Buffer {
  const nome = Buffer.from("doc.kml"), dados = Buffer.from(kml, "utf8"), comp = deflateRawSync(dados);
  const crc = (() => { let c = ~0; for (const b of dados) { c ^= b; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)); } return ~c >>> 0; })();
  const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(8, 8); local.writeUInt32LE(crc, 14);
  local.writeUInt32LE(comp.length, 18); local.writeUInt32LE(dados.length, 22); local.writeUInt16LE(nome.length, 26);
  const cen = Buffer.alloc(46); cen.writeUInt32LE(0x02014b50, 0); cen.writeUInt16LE(20, 4); cen.writeUInt16LE(20, 6); cen.writeUInt16LE(8, 10); cen.writeUInt32LE(crc, 16);
  cen.writeUInt32LE(comp.length, 20); cen.writeUInt32LE(dados.length, 24); cen.writeUInt16LE(nome.length, 28); cen.writeUInt32LE(0, 42);
  const fim = Buffer.alloc(22); fim.writeUInt32LE(0x06054b50, 0); fim.writeUInt16LE(1, 8); fim.writeUInt16LE(1, 10);
  fim.writeUInt32LE(cen.length + nome.length, 12); fim.writeUInt32LE(local.length + nome.length + comp.length, 16);
  return Buffer.concat([local, nome, comp, cen, nome, fim]);
}

test("previsão na tela Hoje e semáforo no cartão do pivô", async () => {
  const amb = planilha();
  const om = JSON.parse(readFileSync(new URL("../fixtures/previsao_openmeteo_modelos.json", import.meta.url), "utf8"));
  const inmet = JSON.parse(readFileSync(new URL("../fixtures/previsao_inmet.json", import.meta.url), "utf8"));
  // horas previstas a partir de agora (o app só mostra o futuro): madrugada boa, dia quente e seco
  const time: string[] = [], temperature_2m: number[] = [], relative_humidity_2m: number[] = [], wind_speed_10m: number[] = [], wind_gusts_10m: number[] = [], precipitation: number[] = [], precipitation_probability: number[] = [];
  const h0 = new Date(); h0.setMinutes(0, 0, 0);
  for (let i = 0; i < 48; i++) {
    const d = new Date(h0.getTime() + i * 3600_000);
    const loc = new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 13) + ":00";
    const noite = d.getHours() < 7 || d.getHours() >= 19;
    time.push(loc); temperature_2m.push(noite ? 22 : 33); relative_humidity_2m.push(noite ? 75 : 35); wind_speed_10m.push(1.5); wind_gusts_10m.push(2); precipitation.push(0); precipitation_probability.push(5);
  }
  const omHoras = { hourly: { time, temperature_2m, relative_humidity_2m, wind_speed_10m, wind_gusts_10m, precipitation, precipitation_probability } };
  // rodada de ontem dizia 95% de chance pra 09/02; a de hoje diz 80% → tendência "caindo"
  const omOntem = JSON.parse(JSON.stringify(om)); omOntem.daily.precipitation_probability_max_best_match[8] = 95;
  amb.agoraMs = deLocal("2026-02-07T19:00:00", "America/Sao_Paulo");
  amb.respostaHttp = (url) => (url.includes("hourly=") ? { code: 500, corpo: {} } : url.includes("open-meteo") ? { code: 200, corpo: omOntem } : { code: 500, corpo: {} });
  amb.chamar("atualizarPrevisao");
  amb.agoraMs = deLocal("2026-02-08T19:00:00", "America/Sao_Paulo");
  amb.respostaHttp = (url) => (url.includes("hourly=") ? { code: 200, corpo: omHoras } : url.includes("open-meteo") ? { code: 200, corpo: om } : url.includes("inmet") ? { code: 200, corpo: inmet } : { code: 500, corpo: {} });
  amb.chamar("atualizarPrevisao");
  // leitura ao vivo com todos os sensores (vento forte, chovendo, UV, pressão, sensor de solo 2)
  const t = String(Math.floor(Date.UTC(2026, 1, 8, 21, 50) / 1000));
  const v = (unit: string, value: string) => ({ time: t, unit, value });
  const corpo = { code: 0, msg: "success", data: {
    outdoor: { temperature: v("ºC", "27.4"), feels_like: v("ºC", "29"), humidity: v("%", "61"), dew_point: v("ºC", "19") },
    solar_and_uvi: { solar: v("W/m²", "640"), uvi: v("", "8") }, rainfall: { daily: v("mm", "4.3"), rain_rate: v("mm/hr", "3.2") },
    wind: { wind_speed: v("m/s", "3.1"), wind_gust: v("m/s", "6.5"), wind_direction: v("º", "135") }, pressure: { relative: v("hPa", "1012.4") },
    soil_ch2: { soilmoisture: v("%", "33") }, temp_ch2: { temperature: v("ºC", "24.1") } } };
  amb.props.set("ECOWITT_APPLICATION_KEY", "app"); amb.props.set("ECOWITT_API_KEY", "api"); amb.props.set("ECOWITT_MAC", "AA:BB");
  const respPrev = amb.respostaHttp;
  amb.respostaHttp = (url) => (url.includes("ecowitt") ? { code: 200, corpo } : respPrev(url));
  amb.chamar("coletar");
  const cabP = amb.aba("PIVOS").getRange(1, 1, 1, amb.aba("PIVOS").getLastColumn()).getValues()[0]!;
  amb.aba("PIVOS").set(2, cabP.indexOf("Sensor de solo da estação (canal 1-8)") + 1, 2);
  amb.chamar("calcular_", "2026-02-08");
  const { ctx, page } = await abrir(amb);
  await configurarEEntrar(page, "jose", "4321");
  // Hoje só decide; o clima fica na aba Clima
  await page.getByText(/prev. 2 dias 20,5 mm/).waitFor();
  assert.equal(await page.locator(".card.estacao").count(), 0);
  await page.locator("#nav").getByRole("link", { name: /Clima/ }).click();
  await page.getByText("Próximos dias").waitFor();
  await page.locator("svg[aria-label='Clima da estação']").waitFor();
  const est = await page.locator(".card.estacao").innerText();
  // painel de instrumentos: mostradores de temperatura (com mín/máx do dia), vento (bússola), pressão, UV, chuva, raios e solo
  assert.match(est, /Temperatura\s+27,4\s*°C\s+mín \d+° · máx \d+°\s+sens\. 29° · UR 61%/);
  assert.match(est, /Vento\s+N\s+NE\s+L\s+SE\s+S\s+SO\s+O\s+NO\s+11\s+km\/h\s+3,1 m\/s · rajada 23 km\/h/);   // bússola + leitura
  assert.match(est, /Pressão\s+1012\s+hPa/);
  assert.match(est, /UV\s+8\s+Muito alto\s+radiação \d+ W\/m²/);
  assert.match(est, /Chuva hoje\s+[\d,]+ mm\s+3,2 mm\/h agora/);
  assert.match(est, /Solo 2 · Pivô 2\s+33%/);
  assert.equal(await page.locator(".card.estacao .gauge").count(), 3);
  assert.equal(await page.locator(".card.estacao .rosa svg").count(), 1);
  assert.match(est, /Chovendo agora \(3,2 mm\/h\)/);
  assert.match(est, /Vento forte \(6,5 m\/s\)/);
  // pulverização: T 27,4 / UR 61 → Delta T 5,6 (ideal) na barra de 0 a 20 com o ponto de orvalho; vento 11 km/h = atenção; chovendo = ruim
  assert.match(est, /Delta T\s+5,6 °C ideal 2–8 · orvalho 19,\d °C\s+0\s+2\s+4\s+6\s+8\s+10/);
  assert.match(est, /Bom\s+Arriscado\s+Ruim/);
  assert.match(est, /Condição pra aplicar[\s\S]*Ruim[\s\S]*Vento 11 km\/h: no limite \(10 a 15\)[\s\S]*Rajadas de 23 km\/h[\s\S]*Chovendo agora/);
  assert.equal(await page.getByText("Aérea", { exact: true }).count(), 0); // não existe mais a modalidade separada (o texto "aplicação aérea" da luz do dia não conta)
  await page.locator(".j48").waitFor();
  const j48 = await page.locator(".j48").innerText();
  assert.match(j48, /Próximas 48 h \(previsão\)/i);
  assert.equal(await page.locator(".horas48 i").count(), 48);
  // aplicação aérea: só da primeira à última luz — de noite (fixture: boa) o avião não voa; o que sobra é 05h–07h (22 °C, UR 75 %)
  assert.match(j48, /avião, da primeira à última luz[\s\S]*Melhor hora: (hoje|amanhã) 0[456]h–0[678]h \(\d h\)/);
  assert.match(j48, /Luz \d\d:\d\d–\d\d:\d\d\s*·\s*ⓘ faixas usuais/); // (itens de um flex: o innerText quebra linha entre eles)
  assert.match(await page.locator(".j48-ref").getAttribute("title") || "", /Delta T 2–8 °C, vento 3–10 km\/h/);
  assert.ok((await page.locator(".horas48 i.h-noite").count()) >= 15);
  await page.getByText("20,5 mm em 2 dias").waitFor();
  // o texto do INMET foi para dentro de "Detalhes"
  assert.equal(await page.getByText(/INMET amanhã/).count(), 1);
  assert.ok(await page.locator(".prev-det").evaluate((el) => el.textContent!.includes("INMET amanhã")));
  // cartão "Próximos dias": tempo, faixa dos modelos e, em detalhes, os 14 dias + comparação modelo a modelo
  await page.getByText(/Amanhã: Pancadas de chuva fracas · 5 de 6 modelos veem chuva \(6–19 mm\)/).waitFor();
  await page.getByText(/Tendência pra \w+ 09\/02: 95% → 80% ↓ caindo · confiança alta \(7\d\)/).waitFor();
  // os selos de tendência saíram dos dias (ficam na tabela de detalhes); cada dia mostra a chuva útil e a faixa
  assert.equal(await page.locator(".prev-dia .tend").count(), 0);
  assert.ok((await page.locator(".prev-dia .prev-util").count()) >= 5);
  assert.match(await page.locator(".prev-dia").first().innerText(), /12,4\s*mm\s+80%\s+0–19 mm\s+útil 12,4\s+19–28°/);
  // novas peças: resumo com útil, gráfico dos 14 dias, "o que muda no manejo" por pivô, "como ler"
  assert.match(await page.locator(".prev-resumo").innerText(), /2 DIAS\s+20,5 mm\s+útil 20,5/i);
  assert.equal(await page.locator(".g14 .g14-chuva").count(), 5); // 5 dos 6 dias têm chuva > 0
  assert.equal(await page.locator(".g14 .g14-chance").count(), 2); // dias com chance ≥ 70 % (09/02 e 14/02)
  assert.equal(await page.locator(".prev-manejo").count(), 0); // o bloco "o que muda no manejo" saiu da tela a pedido da dona
  // "Como ler" e os detalhes ficam num dobrável só
  assert.equal(await page.locator(".prev-det").count(), 1);
  await page.getByText(/Como ler · detalhes dos 6 dias · modelos e placar/).click();
  await page.getByText(/parte que entra no solo/).waitFor();
  assert.equal(await page.locator(".prev-dia").count(), 6); // a resposta guardada só tem 6 dias depois de 08/02
  await page.getByText("Chuva por modelo (mm)").waitFor(); // já aberto: é o mesmo dobrável
  assert.deepEqual(await page.locator(".prev-modelos tbody tr td:first-child").allInnerTexts(), ["Melhor ajuste", "ECMWF", "GFS", "ICON", "GEM", "Météo-France"]);
  // placar dos modelos: sem nenhum dia medido ainda, só o aviso (a tabela aparece quando há comparações)
  await page.getByText(/Placar dos modelos: 0 de 5 dias medidos/).waitFor();
  assert.equal(await page.locator(".prev-placar-tab").count(), 0);
  const tabPrev = await page.locator(".prev-tab").first().innerText();
  assert.match(tabPrev, /ter 10\/02\s+🌧️ Chuva fraca\s+8,1 mm\s+65%\s+–\s+65% → 65% · estável\s+5\/6 · 0–12 mm\s+18–28°\s+71%\s+15 \(30\) km\/h\s+3,9\s+9,5 h\s+9/);
  assert.equal(await page.locator(".prev-tab .spark-tend").count(), 6);
  // rosa dos ventos 24 h: uma leitura ao vivo vinda de 135° (SE) a 11 km/h
  const rosa = await page.locator(".card.rosa24").innerText();
  assert.match(rosa, /Vento nas últimas 24 h\s+1 leituras/);
  assert.match(rosa, /Predominante: SE \(100% do tempo, média 11 km\/h\)/);
  assert.match(rosa, /Calmaria \(< 3 km\/h\): 0%/);
  await page.screenshot({ path: PRINTS + "12_clima.png", fullPage: true });
  // filtro por período: janeiro (histórico sem direção) → nada; volta para as 24 h
  await page.fill("#r-de", "2026-01-20"); await page.fill("#r-ate", "2026-01-25");
  await page.getByRole("button", { name: "Ver período" }).click();
  await page.getByText("Vento de 20/01 a 25/01").waitFor();
  await page.getByText("Nenhuma leitura com direção do vento nesse período.").waitFor();
  await page.getByRole("button", { name: "Últimas 24 h" }).click();
  await page.getByText("Vento nas últimas 24 h").waitFor();
  await page.getByRole("link", { name: /Hoje/ }).click();
  await abrirCards(page);
  await page.getByText("Detalhes").first().click();
  await page.getByText(/Sensor de solo 2: 33%/).waitFor();
  // com a chuva mínima de 2 mm o déficit sobe a ~27,6 mm e os 20,5 mm previstos não cobrem: sem aviso de adiar
  assert.equal(await page.getByText(/avalie adiar a irrigação/).count(), 0);
  await page.getByText(/Ao fim da volta o déficit chega a ≈/).waitFor();
  assert.equal(await page.locator(".card.sem-ruim").count(), 1);
  // IRRIGAR com previsão: a fileira traz o cenário "se não irrigar hoje", com o déficit crescendo dia a dia
  const cen = await page.locator(".card.pivo").first().locator(".faixa-frase.cenario").innerText();
  assert.match(cen, /Se não irrigar hoje: seg \d+ mm · ter \d+ mm · qua \d+ mm\./);
  const mms = cen.match(/(\d+) mm/g)!.map((x) => parseInt(x));
  assert.ok(mms[0]! < mms[1]! && mms[1]! < mms[2]!, "déficit sobe sem irrigar: " + cen);
  // tabela de recomendações: pivôs × 7 dias (hoje + 6), lâmina em mm colorida; cabeçalho com a chuva prevista de seg (12 mm, 80%)
  const tab = page.locator(".card.tab-rec");
  assert.match(await tab.locator("h2").innerText(), /Recomendações · 7 dias/);
  assert.equal(await tab.locator("thead tr th, tr:first-child th").count(), 8);
  assert.match(await tab.locator("th").nth(2).innerText(), /seg\s+09\/02\s+🌧 12 mm · 80%/i);
  const celulas = async () => (await tab.locator("tr:nth-child(2) .tr-cel").allInnerTexts()).map((t) => parseInt(t));
  const semChuva = await celulas();
  assert.equal(semChuva.length, 7);
  assert.ok(semChuva[0]! >= 27 && semChuva[1]! > semChuva[0]!, "déficit sem chuva só sobe: " + semChuva.join(","));
  assert.ok((await tab.locator("tr:nth-child(2) .tr-cel.tr-ruim").count()) >= 1, "alguma célula vermelha (passou da AFD)");
  // "E se chover?": a chuva de seg (12,4 mm, 80%) desconta e o déficit de seg cai em relação ao sem chuva
  await tab.getByLabel("E se chover?").check();
  await page.waitForFunction(() => (document.querySelector(".tr-toggle input") as HTMLInputElement).checked);
  const comChuva = await celulas();
  assert.equal(comChuva[0], semChuva[0]);
  assert.ok(comChuva[1]! < semChuva[1]!, "com a chuva de seg a lâmina cai: " + semChuva[1] + " → " + comChuva[1]);
  await page.getByLabel("E se chover?").uncheck();
  // irrigando bastante hoje, a decisão vira NÃO IRRIGAR e aparece a próxima irrigação prevista
  amb.post({ __login: { login: "jose", pin: "4321" } });
  const s = amb.post({ __login: { login: "jose", pin: "4321" } }).token;
  amb.post({ s, __lancamento: { id: "E2e1", tipo: "irrigacao", pivo: "Pivô 2", data: "2026-02-08", mm: "27" } });
  await page.getByRole("button", { name: /Recalcular/ }).click();
  await page.getByText(/Hoje: não irriga · déficit \d+,\d mm \(mín\. 5\) · próxima \w{3} \d\d\/\d\d/).waitFor();
  // sem irrigar hoje: a faixa começa em ✓ e a chuva de 09/02 (12,4 mm, chance alta) aparece como 🌧 e entra na frase
  assert.match(await page.locator(".card.pivo").first().locator(".faixa-dias .dia.hoje").innerText(), /dom 8\s+✓\s+\d+ mm/i);   // o dia vem em maiúsculas pelo CSS
  assert.match(await page.locator(".card.pivo").first().locator(".faixa-dias .dia.chuva").first().innerText(), /seg 9\s+🌧 12\s+\d+%/i);
  assert.match(await page.locator(".card.pivo").first().locator(".faixa-frase").first().innerText(), /chuva de seg/);
  // com déficit abaixo de 2 mm não faz sentido o cenário "irrigando hoje": a frase não aparece
  assert.equal(await page.locator(".card.pivo").first().locator(".faixa-frase.cenario").count(), 0);
  await abrirCards(page);
  await page.getByText("Detalhes").first().click();
  await page.getByText(/Déficit previsto \(sem chuva\):/).waitFor();
  // cartão "Próximos dias": tempo, faixa dos modelos e a tabela com os 14 dias + comparação modelo a modelo
  await page.screenshot({ path: PRINTS + "10_previsao.png", fullPage: true });
  await ctx.close();
});

test("mapa: KMZ importa o contorno de cada pivô pelo nome; KML no cadastro preenche centro e raio", async () => {
  const amb = planilha();
  const adm = amb.post({ __login: { login: "fabiana", pin: "1234" } }).token;
  const cad = amb.get({ acao: "dados", s: adm }).cadastro;
  amb.post({ s: adm, __pivo: { dados: { ...cad.pivos[0], nome: "Pivô 3", raioM: "" }, original: null } });
  // estatísticas do pivô em foco (FIS) pela planilha: duas passagens, a mais nova com variação pequena
  const hist = (lo: number, passo: number) => ({ bins: Array.from({ length: 20 }, (_, i) => ({ lowEdge: lo + i * passo, count: i === 0 || i === 19 ? 2 : 10 })) });
  const fisResposta = { C0: [
    { date: "2026-01-20", basicStats: { min: 0.21, max: 0.62, mean: 0.45, stDev: 0.1 }, histogram: hist(0.21, 0.0205) },
    { date: "2026-02-03", basicStats: { min: 0.05, max: 0.08, mean: 0.064, stDev: 0.006 }, histogram: hist(0.05, 0.0015) },
  ] };
  amb.respostaHttp = (url) => (url.includes("/ogc/fis/") ? { code: 200, corpo: fisResposta } : { code: 500, corpo: {} });
  const { ctx, page, chamadas } = await abrir(amb);
  await configurarEEntrar(page, "fabiana", "1234");
  await page.getByRole("link", { name: /Mapa/ }).click();
  await page.getByText("Nenhum pivô com posição ainda.").waitFor();
  await page.getByText(/Sem posição: Pivô 2, Pivô 3/).waitFor();

  await page.goto(base + "#/pivos");
  await page.locator("#kmz-todos").setInputFiles({ name: "pivos.kmz", mimeType: "application/vnd.google-earth.kmz", buffer: kmzDe(kmlExemplo(["PIVO 02", "P3", "Reservatório"])) });
  await page.getByText(/raio ≈ [34]\d\d m/).first().waitFor();
  assert.equal(await page.locator("select[data-desenho='0'] option:checked").textContent(), "Pivô 2");
  assert.equal(await page.locator("select[data-desenho='1'] option:checked").textContent(), "Pivô 3");
  assert.equal(await page.locator("select[data-desenho='2'] option:checked").textContent(), "— não importar —");
  await page.locator("#kmz-salvar").click();
  await page.getByText("✅ 2 pivô(s) com posição salva.").waitFor();
  const linhas = amb.aba("PIVOS").objetos();
  assert.ok(Math.abs(Number(linhas[0]!["Latitude (centro)"]) - -14.9) < 0.001);
  assert.ok(String(linhas[0]!["Contorno (do KMZ)"]).startsWith("[["));
  assert.ok(Math.abs(Number(linhas[1]!["Raio (m)"]) - 400) < 30, "raio estimado pelo contorno só onde não havia");
  assert.equal(linhas[0]!["Raio (m)"], 400);

  await page.locator(".leaflet-interactive").first().waitFor();
  assert.equal(await page.locator(".leaflet-interactive").count(), 2);
  await page.getByText("Pivô 2", { exact: true }).first().waitFor();
  // NDVI: desligado não pede nada ao GIBS; ligado pede as imagens WMS do composto escolhido
  assert.equal(await page.locator(".ndvi-ctl").isHidden(), true);
  ndviPedidos.length = 0;
  await page.locator(".ndvi-card .chave").click();
  await page.locator(".ndvi-ctl").waitFor();
  await page.waitForFunction(() => document.querySelectorAll(".leaflet-tile-pane img").length > 0);
  await page.waitForTimeout(300);
  assert.ok(ndviPedidos.length > 0, "pediu tiles do NDVI");
  // com a camada ligada o pivô vira só contorno (sem preenchimento) pra não cobrir a imagem
  assert.equal(await page.locator(".leaflet-interactive").first().getAttribute("fill-opacity"), "0");
  assert.equal(await page.locator(".leaflet-interactive").first().getAttribute("stroke-dasharray"), "6 4");
  assert.match(ndviPedidos[0]!, /gibs\.earthdata\.nasa\.gov\/wms\/epsg3857\/best\/wms\.cgi\?.*MODIS_Terra_L3_NDVI_16Day/i);
  assert.doesNotMatch(ndviPedidos[0]!, /time=/i);
  await page.fill("#ndvi-data", "2026-02-05");
  await page.locator("#ndvi-data").dispatchEvent("change");
  await page.getByText("Composto de 02/02/2026 a 17/02/2026.").waitFor();
  await page.waitForTimeout(300);
  assert.ok(ndviPedidos.some((u) => /time=2026-02-02/i.test(u)), "tiles do período escolhido");
  assert.equal(await page.locator('[data-act="ndvi-fonte"]').count(), 0, "sem Instance ID não há Sentinel-2");
  await page.getByText(/Quer 10 m de detalhe \(Sentinel-2\)\?/).waitFor();
  await page.screenshot({ path: PRINTS + "11_mapa.png", fullPage: true });
  // com o Instance ID na CONFIG APP aparece a fonte Sentinel-2 (WMS do Sentinel Hub, janela de 30 dias, até 40 % de nuvem)
  const cfgAba = amb.aba("CONFIG APP"), chaves = cfgAba.dados.map((l) => String(l[0]));
  cfgAba.set(chaves.indexOf("COPERNICUS INSTANCE ID") + 1, 2, "a1b2-c3d4");
  await page.goto(base + "#/sync");
  const resposta = page.waitForResponse((r) => /acao=dados/.test(r.url()));
  await page.getByRole("button", { name: /Puxar agora/ }).click();
  await resposta;
  await page.goto(base + "#/mapa");
  await page.locator('[data-act="ndvi-fonte"][data-fonte="sentinel"]').click();
  await page.getByText(/Sentinel-2, 10 m: a passagem mais recente com até 40% de nuvem entre 06\/01\/2026 e 05\/02\/2026/).waitFor();
  await page.waitForTimeout(300);
  const sentinel = ndviPedidos.find((u) => /sh\.dataspace\.copernicus\.eu\/ogc\/wms\/a1b2-c3d4\?/.test(u));
  assert.ok(sentinel, "pediu tiles ao Sentinel Hub");
  assert.match(sentinel!, /layers=VEGETATION_INDEX/i);
  assert.match(sentinel!, /time=2026-01-06%2F2026-02-05/i);
  assert.match(sentinel!, /maxcc=40/i);
  // seletor de índice: NDMI troca a camada e a legenda
  assert.deepEqual(await page.locator('[data-act="ndvi-indice"]').allTextContents(), ["NDVI", "NDMI", "Infravermelho", "Cor natural"]);
  ndviPedidos.length = 0;
  await page.locator('[data-act="ndvi-indice"][data-indice="ndmi"]').click();
  await page.getByText(/folha cheia d'água/).waitFor();
  await page.getByText(/Água dentro da planta/).waitFor();
  await page.waitForTimeout(300);
  assert.ok(ndviPedidos.some((u) => /layers=MOISTURE_INDEX/i.test(u)), "pediu a camada NDMI");
  await page.locator('[data-act="ndvi-indice"][data-indice="cor"]').click();
  assert.equal(await page.locator(".ndvi-legenda").count(), 0, "cor natural não tem legenda");
  // pivô em foco: estatísticas no polígono do pivô, cores esticadas entre os percentis 5 e 95, recorte e passagem escolhida
  await page.locator('[data-act="ndvi-indice"][data-indice="ndvi"]').click();
  ndviPedidos.length = 0;
  await page.selectOption("#ndvi-foco", "Pivô 2");
  await page.locator(".foco-legenda").waitFor();
  const legFoco = await page.locator(".foco-legenda").innerText();
  assert.match(legFoco, /0,05\d – 0,05\d[\s\S]*≥ 0,07\d[\s\S]*NDVI em 03\/02\/2026 · média 0,064 · variação 0,02\d/);
  const fis = ndviPedidos.find((u) => u.includes("/ogc/fis/a1b2-c3d4"));
  assert.ok(fis, "tentou as estatísticas direto do celular");
  assert.match(fis!, /GEOMETRY=POLYGON/);
  assert.match(fis!, /RESOLUTION=10m/);
  assert.match(fis!, /EVALSCRIPT=/);
  assert.ok(chamadas.includes("GET fis"), "o celular falhou (403) e o app pediu à planilha");
  const fisPlanilha = amb.urls.find((u) => u.includes("/ogc/fis/a1b2-c3d4"));
  assert.ok(fisPlanilha && /GEOMETRY=POLYGON/.test(fisPlanilha) && /RESOLUTION=10m/.test(fisPlanilha) && /EVALSCRIPT=/.test(fisPlanilha), "planilha pediu o FIS com polígono e evalscript");
  await page.waitForTimeout(300);
  const tileFoco = ndviPedidos.find((u) => /\/ogc\/wms\/a1b2-c3d4\?.*evalscript=/i.test(u));
  assert.ok(tileFoco, "tiles com o evalscript das faixas");
  assert.match(tileFoco!, /geometry=POLYGON/i);
  assert.match(tileFoco!, /time=2026-02-03%2F2026-02-03/i);
  assert.match(tileFoco!, /upsampling=NEAREST/i); // pixels de 10 m firmes, sem suavização
  assert.equal(await page.inputValue("#ndvi-op"), "100"); // em foco, opaco por padrão
  assert.ok((await page.locator(".leaflet-tile-pane img.ndvi-nitida, .leaflet-tile-pane .ndvi-nitida img").count()) > 0, "camada com a classe de nitidez");
  assert.deepEqual(await page.locator("#ndvi-cena option").allTextContents(), ["03/02/2026 · média 0,06", "20/01/2026 · média 0,45"]);
  // outra passagem: muda a data dos tiles e a legenda
  ndviPedidos.length = 0;
  await page.selectOption("#ndvi-cena", "2026-01-20");
  await page.getByText(/NDVI em 20\/01\/2026 · média 0,450/).waitFor();
  await page.waitForTimeout(300);
  assert.ok(ndviPedidos.some((u) => /time=2026-01-20%2F2026-01-20/i.test(u)));
  assert.ok(!ndviPedidos.some((u) => u.includes("/ogc/fis/")), "não buscou as estatísticas de novo");
  // volta pra região inteira
  await page.selectOption("#ndvi-foco", "");
  await page.locator(".ndvi-legenda").waitFor();
  assert.equal(await page.locator(".foco-legenda").count(), 0);
  // no MODIS o seletor some
  await page.locator('[data-act="ndvi-fonte"][data-fonte="modis"]').click();
  assert.equal(await page.locator("#ndvi-indices").isHidden(), true);
  await page.screenshot({ path: PRINTS + "11_mapa_sentinel.png", fullPage: true });

  // cadastro de um pivô: KML de um desenho só
  await page.goto(base + "#/pivos/1");
  await page.locator("#p_arquivo").setInputFiles({ name: "p3.kml", mimeType: "application/vnd.google-earth.kml+xml", buffer: Buffer.from(kmlExemplo(["Pivô 3"])) });
  await page.getByText(/Desenho "Pivô 3" · raio ≈ [34]\d\d m · 37 pontos/).waitFor();
  assert.equal(await page.inputValue("#p_latitude"), "-14,9");
  await ctx.close();
});

test("duas fazendas: seletor no app, talhão com relatório do ciclo, operador vê só a sua fazenda", async () => {
  const amb = planilha();
  setFazenda(amb, "MAC da estação Ecowitt (vazio = sem estação)", "AA:BB:CC:DD:EE:FF"); // Água Viva tem estação
  amb.aba("FAZENDAS").appendRow(["Novo Pago", "", -15.2, -46.5, 850, 2, "America/Sao_Paulo", "rainfall", "", 3126208, 2, 18, 21]);
  const time: string[] = [], serie = (v: number) => Array.from({ length: 94 }, () => v);
  for (let i = 92; i >= -1; i--) time.push(new Date(Date.parse("2026-02-08T00:00:00Z") - i * 86400000).toISOString().slice(0, 10));
  const omDiario = { daily: { time, temperature_2m_max: serie(31), temperature_2m_min: serie(19), temperature_2m_mean: serie(25), relative_humidity_2m_mean: serie(55), wind_speed_10m_mean: serie(2), shortwave_radiation_sum: serie(21), precipitation_sum: serie(0), et0_fao_evapotranspiration: serie(4.5), sunshine_duration: serie(9 * 3600) } };
  amb.respostaHttp = (url) => (url.includes("past_days=92") ? { code: 200, corpo: omDiario } : { code: 500, corpo: {} });
  const adm = amb.post({ __login: { login: "fabiana", pin: "1234" } }).token;
  amb.post({ s: adm, __pivo: { dados: { nome: "Talhão 1", fazenda: "Novo Pago", tipo: "talhão", ativo: "SIM", cultura: "milho", plantio: "2026-01-05", palhada: "NÃO" }, original: null } });
  amb.aba("USUÁRIOS APP").appendRow(["Carlos", "carlos", "OPERADOR", "9999", "", "SIM", 1, "", "Novo Pago"]);

  const { ctx, page } = await abrir(amb);
  await configurarEEntrar(page, "fabiana", "1234");
  await page.locator("#faz-sel").waitFor();
  assert.deepEqual(await page.locator("#faz-sel option").allTextContents(), ["Água Viva", "Novo Pago (sem estação)"]);
  await page.locator(".card.pivo").first().waitFor();
  assert.equal(await page.locator(".card.sem-ciclo").count(), 0);
  await page.selectOption("#faz-sel", "novo pago");
  await page.locator(".card.sem-ciclo").waitFor();
  await abrirCards(page);
  const talhao = await page.locator(".card.sem-ciclo").innerText();
  assert.match(talhao, /Talhão 1[\s\S]*Milho[\s\S]*talhão[\s\S]*GRAUS-DIA\s+525/i); // 35 d × (25 − 10)
  assert.match(talhao, /LUZ \(FOTOPERÍODO\)[\s\S]*HORAS DE SOL\s+315/i);
  assert.match(talhao, /34 dias desde o plantio · faltam 86/);
  assert.equal(await page.locator(".card.pivo").count(), 0);
  // cadastro: a lista mostra só as áreas da fazenda escolhida e o formulário tem Fazenda/Tipo
  await page.goto(base + "#/pivos");
  await page.getByText(/Talhão \(só relatório do ciclo\)/).waitFor();
  assert.equal(await page.getByText("Pivô 2", { exact: true }).count(), 0);
  await page.getByRole("link", { name: "Editar" }).click();
  assert.equal(await page.locator("#p_tipo").inputValue(), "talhão");
  assert.equal(await page.locator('fieldset[data-grupo="Equipamento"]').isHidden(), true);
  await page.screenshot({ path: PRINTS + "13_fazendas.png", fullPage: true });
  await ctx.close();

  // operador restrito: sem seletor, só o Novo Pago
  const op = await abrir(amb);
  await configurarEEntrar(op.page, "carlos", "9999");
  await op.page.locator(".card.sem-ciclo").waitFor();
  assert.equal(await op.page.locator("#faz-sel").count(), 0);
  assert.equal(await op.page.locator(".card.pivo").count(), 0);
  await op.page.getByRole("link", { name: /Lançar/ }).click();
  assert.deepEqual(await op.page.locator("#l-pivo option").allTextContents(), []); // talhão sem balanço não recebe irrigação
  await op.ctx.close();
});

test("piscinão: cartão na tela Hoje, lançamento de nível e fonte de água no cadastro do pivô", async () => {
  const amb = planilha();
  amb.aba("RESERVATORIOS").appendRow(["Água Viva", "Piscinão 1", 20000, 200, 10, 2000, ""]);
  const adm = amb.post({ __login: { login: "fabiana", pin: "1234" } }).token;
  const cad = amb.get({ acao: "dados", s: adm }).cadastro;
  amb.post({ s: adm, __pivo: { dados: { ...cad.pivos[0], fonte: "Piscinão 1" }, original: "Pivô 2" } });
  amb.post({ s: adm, __lancamento: { id: "N1", tipo: "nivel", pivo: "Piscinão 1", data: "2026-02-05", nivel: "60" } });
  amb.post({ s: adm, __lancamento: { id: "L1", tipo: "irrigacao", pivo: "Pivô 2", data: "2026-02-08", mm: "5" } });
  const om = JSON.parse(readFileSync(new URL("../fixtures/previsao_openmeteo.json", import.meta.url), "utf8"));
  amb.respostaHttp = (url) => (url.includes("open-meteo") && !url.includes("hourly=") ? { code: 200, corpo: om } : { code: 500, corpo: {} });
  amb.chamar("atualizarPrevisao");
  amb.chamar("calcular_", "2026-02-08");

  const { ctx, page } = await abrir(amb);
  await configurarEEntrar(page, "jose", "4321");
  await page.locator(".card.reservatorio").waitFor();
  const fechado = await page.locator(".card.reservatorio").innerText();
  assert.match(fechado, /Hoje: saiu 2\.957 · entrou 2\.000 · saldo −957 m³ · água pra 20,6 d/);
  assert.doesNotMatch(fechado, /SAÍDA HOJE/);
  await page.screenshot({ path: PRINTS + "14_piscinao_fechado.png", fullPage: true });
  await abrirCards(page);
  await page.screenshot({ path: PRINTS + "14_piscinao_hoje.png", fullPage: true });
  const card = await page.locator(".card.reservatorio").innerText();
  // 12.000 + 3 × 2.000 − 5 mm ÷ 0,85 × 50,27 ha × 10 = 2.957 → 15.043 m³ (75 %)
  assert.match(card, /Piscinão 1[\s\S]*piscinão[\s\S]*Pivô 2[\s\S]*75%[\s\S]*Atual 15\.043 m³[\s\S]*útil 20\.000 · reserva 2\.000 m³/);
  assert.match(card, /SAÍDA HOJE\s+2\.957[\s\S]*ENTRADA HOJE\s+2\.000[\s\S]*SALDO DO DIA\s+−957[\s\S]*ÁGUA PRA[\s\S]*PIVÔS PUXAM[\s\S]*CONSUMO PREVISTO\s+\d/i);
  assert.match(card, /Próximos dias \(previsão do tempo\)[\s\S]*BOMBA SUGERIDA|BOMBA SUGERIDA[\s\S]*Próximos dias \(previsão do tempo\)/);
  assert.ok((await page.locator(".res-dia").count()) >= 3, "barras da projeção");
  assert.match(card, /h\/dia de bomba|a bomba precisa de/);
  assert.match(card, /Nível 60% lançado 05\/02 \(há 3 d: \+ 6\.000 m³ de bomba − 2\.957 m³ puxados\)/);
  assert.match(await page.locator(".card.pivo").first().innerText(), /Piscinão 1/);
  // lançar o nível de hoje pelo app
  await page.getByRole("link", { name: /Lançar/ }).click();
  await page.getByRole("button", { name: /Nível do piscinão/ }).click();
  await page.locator("#l-nivel").waitFor();
  assert.deepEqual(await page.locator("#l-pivo option").allTextContents(), ["Piscinão 1"]);
  await page.fill("#l-nivel", "55");
  await page.fill("#l-obs", "régua da tarde");
  await page.getByRole("button", { name: "Lançar", exact: true }).click();
  await page.getByText(/nível 55% · régua da tarde/).waitFor();
  await page.waitForFunction(() => !document.querySelector(".badge.pend"));
  const niveis = amb.aba("NIVEL RESERVATORIO").objetos();
  assert.equal(niveis.length, 2);
  assert.equal(niveis[1]!["Nível (%)"], 55);
  assert.equal(niveis[1]!["Por"], "José");
  await page.screenshot({ path: PRINTS + "14_piscinao.png", fullPage: true });
  // cadastro: o administrador vê a fonte de água no formulário
  await ctx.close();
  const a = await abrir(amb);
  await configurarEEntrar(a.page, "fabiana", "1234");
  await a.page.goto(base + "#/pivos");
  await a.page.getByText(/água do Piscinão 1/).waitFor();
  await a.page.getByRole("link", { name: "Editar" }).first().click();
  await a.page.locator("#p_fonte").waitFor();
  assert.equal(await a.page.locator("#p_fonte").inputValue(), "Piscinão 1");
  assert.deepEqual(await a.page.locator("#p_fonte option").allTextContents(), ["Abastecimento direto", "Piscinão 1 (piscinão)"]);
  await a.ctx.close();
});

/**
 * PDF no formato do boletim da Rural Clima (capa com a data da rodada; uma página por cidade com o gráfico de 45 dias:
 * barras azuis de chuva, bolinhas laranja/azul-claro de Tmax/Tmin, grade com 0 e 100 mm e um traço a cada 3 dias).
 * O boletim de verdade é licenciado e não vai pro repositório: este imita só o desenho.
 */
function pdfBoletim(rodada: string, cidades: { nome: string; dias: { chuvaMm: number; tmin: number; tmax: number }[] }[]): Buffer {
  const X0 = 84, PASSO = 15.2, Y0 = 170, Y100 = 430, ALT = Y100 - Y0;
  const MESES = ["Jan", "Fev", "Mar", "Abr", "Mai", "Jun", "Jul", "Ago", "Set", "Out", "Nov", "Dez"];
  const n = (x: number) => x.toFixed(2);
  const circulo = (cx: number, cy: number, r: number) => { const k = 0.5523 * r; return `${n(cx + r)} ${n(cy)} m ${n(cx + r)} ${n(cy + k)} ${n(cx + k)} ${n(cy + r)} ${n(cx)} ${n(cy + r)} c ${n(cx - k)} ${n(cy + r)} ${n(cx - r)} ${n(cy + k)} ${n(cx - r)} ${n(cy)} c ${n(cx - r)} ${n(cy - k)} ${n(cx - k)} ${n(cy - r)} ${n(cx)} ${n(cy - r)} c ${n(cx + k)} ${n(cy - r)} ${n(cx + r)} ${n(cy - k)} ${n(cx + r)} ${n(cy)} c h f\n`; };
  const paginaCidade = (c: { nome: string; dias: { chuvaMm: number; tmin: number; tmax: number }[] }) => {
    const [ano, mes, dia] = rodada.split("-").map(Number) as [number, number, number];
    let t = `BT /F1 14 Tf 26 550 Td (${c.nome}) Tj ET\n`;
    for (let i = 0; i < c.dias.length; i += 3) {
      const d = new Date(Date.UTC(ano, mes - 1, dia + i));
      t += `BT /F1 8 Tf ${n(X0 + i * PASSO - 10)} 153 Td (${String(d.getUTCDate()).padStart(2, "0")} ${MESES[d.getUTCMonth()]}) Tj ET\n`;
      t += `0 0 0 RG 0.5 w ${n(X0 + i * PASSO)} ${Y0 - 5} m ${n(X0 + i * PASSO)} ${Y0} l S\n`;
    }
    for (let k = 0; k <= 10; k++) t += `0.8 0.8 0.8 RG 0.5 w ${X0} ${n(Y0 + (ALT * k) / 10)} m ${n(X0 + 45 * PASSO)} ${n(Y0 + (ALT * k) / 10)} l S\n`;
    c.dias.forEach((d, i) => {
      t += `0.196 0.565 0.737 rg ${n(X0 + i * PASSO + 2)} ${Y0} ${n(PASSO - 4)} ${n((d.chuvaMm * ALT) / 100)} re f\n`;
      t += `0.992 0.678 0.353 rg ` + circulo(X0 + (i + 0.5) * PASSO, Y0 + ((d.tmax + 5) * ALT) / 50, 2);
      t += `0.310 0.788 0.859 rg ` + circulo(X0 + (i + 0.5) * PASSO, Y0 + ((d.tmin + 5) * ALT) / 50, 2);
    });
    return t;
  };
  const conteudos = [`BT /F1 20 Tf 300 400 Td (Previsoes Climaticas) Tj ET\nBT /F1 12 Tf 330 370 Td (Rodada: ${rodada.split("-").reverse().join("/")}) Tj ET\n`, ...cidades.map(paginaCidade)];
  const objs: string[] = [];
  const kids = conteudos.map((_, i) => `${4 + i * 2} 0 R`).join(" ");
  objs.push("<< /Type /Catalog /Pages 2 0 R >>");
  objs.push(`<< /Type /Pages /Kids [${kids}] /Count ${conteudos.length} >>`);
  objs.push("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  conteudos.forEach((c, i) => {
    objs.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 841.92 595.92] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + i * 2} 0 R >>`);
    objs.push(`<< /Length ${Buffer.byteLength(c)} >>\nstream\n${c}endstream`);
  });
  let pdf = "%PDF-1.4\n"; const offs: number[] = [];
  objs.forEach((o, i) => { offs.push(Buffer.byteLength(pdf)); pdf += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = Buffer.byteLength(pdf);
  pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + offs.map((o) => String(o).padStart(10, "0") + " 00000 n \n").join("") + `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf, "latin1");
}

test("boletim Rural Clima: o celular lê o gráfico do PDF, escolhe a cidade e a planilha passa a usar os 45 dias", async () => {
  const amb = planilha();
  const om = JSON.parse(readFileSync(new URL("../fixtures/previsao_openmeteo_modelos.json", import.meta.url), "utf8"));
  amb.respostaHttp = (url) => (url.includes("hourly=") ? { code: 500, corpo: {} } : url.includes("open-meteo") ? { code: 200, corpo: om } : { code: 500, corpo: {} });
  amb.chamar("atualizarPrevisao");
  const { ctx, page, chamadas } = await abrir(amb);
  // o leitor de PDF do CDN vem da cópia local (node_modules)
  const PDFJS = new URL("../../node_modules/pdfjs-dist/legacy/build/", import.meta.url).pathname;
  await ctx.route(/cdnjs\.cloudflare\.com\/ajax\/libs\/pdf\.js\/3\.11\.174\/pdf(\.worker)?\.min\.js/, (r) => {
    r.fulfill({ status: 200, contentType: "text/javascript", body: readFileSync(join(PDFJS, r.request().url().includes("worker") ? "pdf.worker.min.js" : "pdf.min.js")) });
  });
  await configurarEEntrar(page, "jose", "4321");   // operador também pode importar
  await page.locator("#nav").getByRole("link", { name: /Clima/ }).click();
  await page.getByText("Sem boletim importado").waitFor();
  // 45 dias a partir da rodada (06/02): chuva até 09/02, seco de 10 a 25/02, chuva de novo
  const dias = []; for (let i = 0; i < 45; i++) { const seco = i >= 4 && i <= 19; dias.push({ chuvaMm: seco ? 0 : 12.5, tmin: 20, tmax: seco ? 36 : 29 }); }
  const pdf = pdfBoletim("2026-02-06", [{ nome: "Buritis - MG", dias: dias.map((d) => ({ ...d, chuvaMm: 5 })) }, { nome: "Chapada Gaucha - MG", dias }]);
  await page.locator("#bol-arquivo").setInputFiles({ name: "Previsoes_06_02_2026.pdf", mimeType: "application/pdf", buffer: pdf });
  // primeira vez: não sabe a cidade da fazenda → escolhe
  await page.getByText(/Boletim de 06\/02 com 2 cidades/).waitFor();
  await page.locator("#bol-cidade").selectOption({ label: "Chapada Gaucha - MG" });
  await page.getByRole("button", { name: "Usar esta cidade" }).click();
  await page.getByText(/Boletim de 06\/02 \(Chapada Gaucha - MG\) guardado: 45 dias, 363 mm/).waitFor();
  assert.ok(chamadas.includes("POST __boletim"));
  // planilha: aba BOLETIM com os 45 dias lidos do desenho
  const linhas = amb.aba("BOLETIM").objetos();
  assert.equal(linhas.length, 45);
  assert.equal(linhas[0]!["Cidade"], "Chapada Gaucha - MG");
  assert.equal(String(linhas[0]!["Data"]).slice(0, 10), "2026-02-06");
  assert.equal(Number(linhas[0]!["Chuva (mm)"]), 12.5);
  assert.equal(Number(linhas[4]!["Chuva (mm)"]), 0);
  assert.equal(Number(linhas[4]!["Tmax"]), 36);
  assert.equal(Number(linhas[4]!["Tmin"]), 20);
  assert.equal(amb.aba("PREVISAO 60 DIAS").objetos()[6]!["Fonte"], "boletim (Rural Clima)");
  // cartão: rodada, cidade, veranico à vista e o gráfico com as 45 barras
  const card = page.locator(".card-boletim");
  await card.getByText(/Veranico à vista: 16 dias sem chuva de 10\/02 a 25\/02/).waitFor();
  await card.getByText(/06\/02/).first().waitFor();
  await card.getByText(/Chapada Gaucha - MG/).first().waitFor();
  assert.equal(await card.locator(".bol-chuva").count(), 45);
  await page.screenshot({ path: PRINTS + "clima-boletim.png", fullPage: true });
  // segunda importação: a cidade fica lembrada e vai direto, sem perguntar
  await page.locator("#bol-arquivo").setInputFiles({ name: "Previsoes_08_02_2026.pdf", mimeType: "application/pdf", buffer: pdfBoletim("2026-02-08", [{ nome: "Chapada Gaucha - MG", dias: dias.slice(2) }]) });
  await page.getByText(/Boletim de 08\/02 \(Chapada Gaucha - MG\) guardado: 43 dias/).waitFor();
  assert.equal(await page.locator("#bol-cidade").count(), 0);
  assert.equal(amb.aba("BOLETIM").objetos().length, 43);
  // PDF que não é o boletim: avisa e não manda nada
  const antes = chamadas.filter((c) => c === "POST __boletim").length;
  await page.locator("#bol-arquivo").setInputFiles({ name: "outro.pdf", mimeType: "application/pdf", buffer: Buffer.from(pdfBoletim("2026-02-08", []).toString("latin1").replace("Rodada: 08/02/2026", "Sem data aqui"), "latin1") });
  await page.getByText(/Não achei a data da rodada na capa/).waitFor();
  assert.equal(chamadas.filter((c) => c === "POST __boletim").length, antes);
  assert.deepEqual((page as unknown as { erros: string[] }).erros, []);
  await ctx.close();
});

test("piscinão: administrador cadastra pelo app e liga o pivô a ele", async () => {
  const amb = planilha();
  const { ctx, page } = await abrir(amb);
  await configurarEEntrar(page, "fabiana", "1234");
  await page.goto(base + "#/pivos");
  await page.getByText("Nenhum piscinão.").waitFor();
  await page.getByRole("link", { name: "+ Novo piscinão" }).click();
  await page.locator("#f-res").waitFor();
  await page.fill("#r_nome", "Piscinão 1");
  await page.fill("#r_volumeUtilM3", "20000");
  await page.fill("#r_reservaMinM3", "2000");
  await page.fill("#r_bombaM3h", "200");
  await page.fill("#r_horasBombaDia", "10");
  assert.match(await page.locator("#r-info").innerText(), /Entram 2\.000 m³ por dia · do vazio ao cheio em 10,0 dias/);
  await page.getByRole("button", { name: "Salvar na planilha" }).click();
  await page.getByText(/útil 20\.000 m³ · bomba 200 m³\/h × 10 h\/dia = 2\.000 m³\/dia · reserva 2\.000 m³/).waitFor();
  assert.equal(amb.aba("RESERVATORIOS").objetos()[0]!["Volume útil (m³)"], 20000);
  // liga o Pivô 2 ao piscinão pelo formulário do pivô
  await page.getByRole("link", { name: "Editar" }).first().click();
  await page.locator("#p_fonte").waitFor();
  await page.selectOption("#p_fonte", "Piscinão 1");
  await page.getByRole("button", { name: "Salvar na planilha" }).click();
  await page.getByText(/abastece: Pivô 2/).waitFor();
  assert.equal(amb.aba("PIVOS").objetos()[0]!["Fonte de água (vazio = direto)"], "Piscinão 1");
  await page.screenshot({ path: PRINTS + "15_piscinao_cadastro.png", fullPage: true });
  await ctx.close();
});
