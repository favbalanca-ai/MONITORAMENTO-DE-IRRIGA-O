/**
 * Imitação mínima do ambiente do Google Apps Script (planilha, Drive, e-mail, gatilhos...)
 * para rodar Motor.gs + Codigo.gs no Node e testar o fluxo inteiro.
 */
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { createHash, createHmac, randomUUID } from "node:crypto";
import { paraLocal } from "../../src/coletor/tempo.ts";
import { deszipar } from "./zip.ts";

type Celula = unknown;

/** Quantas vezes a planilha foi lida (getValues) — para medir o custo de um pedido. */
export const CONTADOR = { leituras: 0 };
function contarLeitura() { CONTADOR.leituras++; }
/** Como o Google Sheets: uma célula não aceita mais de 50.000 caracteres. */
function limiteCelula(x: Celula) {
  if (typeof x === "string" && x.length > 50000) throw new Error("Your input contains more than the maximum of 50000 characters in a single cell.");
}
class FakeRange {
  readonly aba: FakeSheet;
  readonly r: number;
  readonly c: number;
  readonly nr: number;
  readonly nc: number;
  constructor(aba: FakeSheet, r: number, c: number, nr: number, nc: number) {
    this.aba = aba; this.r = r; this.c = c; this.nr = nr; this.nc = nc;
  }
  getValues(): Celula[][] {
    contarLeitura();
    const out: Celula[][] = [];
    for (let i = 0; i < this.nr; i++) {
      const linha: Celula[] = [];
      for (let j = 0; j < this.nc; j++) linha.push(this.aba.dados[this.r - 1 + i]?.[this.c - 1 + j] ?? "");
      out.push(linha);
    }
    return out;
  }
  setValues(v: Celula[][]) {
    if (v.length !== this.nr || v.some((l) => l.length !== this.nc)) throw new Error(`setValues: tamanho ${v.length}x${v[0]?.length} ≠ ${this.nr}x${this.nc}`);
    v.forEach((l) => l.forEach(limiteCelula));
    v.forEach((l, i) => l.forEach((x, j) => this.aba.set(this.r + i, this.c + j, x)));
    return this;
  }
  setValue(x: Celula) { limiteCelula(x); this.aba.set(this.r, this.c, x); return this; }
  getValue() { return this.aba.dados[this.r - 1]?.[this.c - 1] ?? ""; }
  sort({ column, ascending }: { column: number; ascending: boolean }) {
    const linhas = this.getValues();
    linhas.sort((a, b) => {
      const x = String(a[column - this.c]), y = String(b[column - this.c]);
      return (x < y ? -1 : x > y ? 1 : 0) * (ascending ? 1 : -1);
    });
    this.setValues(linhas);
    return this;
  }
  clearContent() { for (let i = 0; i < this.nr; i++) for (let j = 0; j < this.nc; j++) this.aba.set(this.r + i, this.c + j, ""); return this; }
  setNumberFormat() { return this; }
  setFontWeight() { return this; }
}

export class FakeSheet {
  readonly nome: string;
  dados: Celula[][] = [];
  constructor(nome: string) { this.nome = nome; }
  set(r: number, c: number, x: Celula) {
    while (this.dados.length < r) this.dados.push([]);
    const linha = this.dados[r - 1]!;
    while (linha.length < c) linha.push("");
    linha[c - 1] = x;
  }
  getName() { return this.nome; }
  getLastRow() {
    for (let i = this.dados.length; i > 0; i--) if (this.dados[i - 1]!.some((x) => x !== "" && x !== null && x !== undefined)) return i;
    return 0;
  }
  getLastColumn() { return Math.max(0, ...this.dados.map((l) => { let k = l.length; while (k > 0 && (l[k - 1] === "" || l[k - 1] == null)) k--; return k; })); }
  getRange(a: number | string, c = 1, nr = 1, nc = 1) {
    if (typeof a === "string") return new FakeRange(this, 1, 1, 0, 0); // só usado para formatar coluna inteira
    return new FakeRange(this, a, c, nr, nc);
  }
  appendRow(v: Celula[]) { const r = this.getLastRow() + 1; v.forEach((x, j) => this.set(r, j + 1, x)); }
  clearContents() { this.dados = []; }
  deleteRows(ini: number, n: number) { this.dados.splice(ini - 1, n); }
  deleteColumns(ini: number, n: number) { this.dados.forEach((l) => { if (l.length >= ini) l.splice(ini - 1, n); }); }
  setFrozenRows() {}
  hideSheet() {}
  /** Linhas como objetos pelo cabeçalho (para os testes). */
  objetos(): Record<string, Celula>[] {
    const [cab, ...resto] = this.dados;
    return resto.map((l) => Object.fromEntries((cab ?? []).map((h, i) => [String(h), l[i] ?? ""])));
  }
}

/** Blob do Apps Script: texto ou "PDF" (aqui o PDF é só o HTML com um carimbo, para os testes). */
export class FakeBlob {
  dados: Buffer; mime: string; nome: string;
  constructor(dados: Buffer | string, mime: string, nome: string) { this.dados = typeof dados === "string" ? Buffer.from(dados, "utf8") : dados; this.mime = mime; this.nome = nome; }
  getBytes() { return assinados(this.dados); }
  getDataAsString() { return this.dados.toString("utf8"); }
  getContentType() { return this.mime; }
  setContentType(m: string) { this.mime = m; return this; }
  getName() { return this.nome; }
  setName(n: string) { this.nome = n; return this; }
  getAs(mime: string) { return new FakeBlob(Buffer.concat([Buffer.from("%PDF-FAKE\n"), this.dados]), mime, this.nome.replace(/\.html?$/, "") + ".pdf"); }
}

let PROXIMO_ID_ARQUIVO = 1;
export class FakeFile {
  nome: string;
  bytes: Buffer;
  mime: string;
  lixeira = false;
  readonly id: string;
  atualizadoEm = new Date("2026-10-01T12:00:00Z");
  readonly pai: FakeFolder;
  constructor(nome: string, conteudo: string | Buffer, pai: FakeFolder, mime = "text/plain") {
    this.nome = nome; this.bytes = typeof conteudo === "string" ? Buffer.from(conteudo, "utf8") : conteudo; this.pai = pai; this.mime = mime;
    this.id = "ARQ_" + PROXIMO_ID_ARQUIVO++;
  }
  get conteudo() { return this.bytes.toString("utf8"); }
  getName() { return this.nome; }
  getId() { return this.id; }
  getMimeType() { return this.mime; }
  getLastUpdated() { return new Date(this.atualizadoEm); }
  getBlob() { return new FakeBlob(this.bytes, this.mime, this.nome); }
  getUrl() { return "https://drive.google.com/file/d/FAKE_" + encodeURIComponent(this.nome); }
  setTrashed(v: boolean) { this.lixeira = v; }
  getParents() { return iterador([this.pai]); }
  makeCopy(nome: string, pasta: FakeFolder) { const f = new FakeFile(nome, this.bytes, pasta, this.mime); pasta.arquivos.push(f); return f; }
}

let PROXIMO_ID_PASTA = 1;
class FakeFolder {
  readonly nome: string;
  readonly id: string;
  pastas: FakeFolder[] = [];
  arquivos: FakeFile[] = [];
  constructor(nome: string) { this.nome = nome; this.id = "PASTA_" + PROXIMO_ID_PASTA++; }
  getName() { return this.nome; }
  getId() { return this.id; }
  getFoldersByName(n: string) { return iterador(this.pastas.filter((p) => p.nome === n)); }
  createFolder(n: string) { const p = new FakeFolder(n); this.pastas.push(p); return p; }
  createFile(...args: [string | FakeBlob] | [string, string]) {
    const [n, c] = args;
    // como o Apps Script: createFile(blob) tem UM argumento; (blob, undefined) dá "Os parâmetros (Blob,null) não correspondem…"
    if (n instanceof FakeBlob && args.length !== 1) throw new Error("Os parâmetros (Blob,null) não correspondem à assinatura de método para DriveApp.Folder.createFile.");
    if (typeof n === "string" && (args.length !== 2 || typeof c !== "string")) throw new Error("Os parâmetros (String," + (c === undefined ? "null" : typeof c) + ") não correspondem à assinatura de método para DriveApp.Folder.createFile.");
    const f = n instanceof FakeBlob ? new FakeFile(n.getName(), n.dados, this, n.mime) : new FakeFile(n, c ?? "", this);
    this.arquivos.push(f); return f;
  }
  /** Todas as subpastas com esse nome, em qualquer nível (como DriveApp.getFoldersByName). */
  buscarPastas(n: string): FakeFolder[] { return this.pastas.flatMap((p) => (p.nome === n ? [p] : []).concat(p.buscarPastas(n))); }
  todasPastas(): FakeFolder[] { return this.pastas.flatMap((p) => [p].concat(p.todasPastas())); }
  getFilesByName(n: string) { return iterador(this.arquivos.filter((f) => f.nome === n && !f.lixeira)); }
  getFiles() { return iterador(this.arquivos.filter((f) => !f.lixeira)); }
}

/** Bytes como o Apps Script devolve: números de -128 a 127. */
function assinados(buf: Buffer): number[] {
  return Array.from(buf, (x) => (x > 127 ? x - 256 : x));
}

function iterador<T>(xs: T[]) {
  let i = 0;
  return { hasNext: () => i < xs.length, next: () => xs[i++]! };
}

/** Encadeia qualquer método (menu, construtor de gatilho...). */
function encadeavel(ao: (chamadas: [string, unknown[]][]) => unknown = () => undefined): unknown {
  const chamadas: [string, unknown[]][] = [];
  const p: unknown = new Proxy(() => {}, {
    get: (_t, nome: string) => (...args: unknown[]) => {
      chamadas.push([nome, args]);
      if (nome === "create" || nome === "addToUi") return ao(chamadas);
      return p;
    },
  });
  return p;
}

export interface Ambiente {
  ctx: vm.Context;
  abas: Map<string, FakeSheet>;
  emails: { to: string; subject: string; body: string; htmlBody?: string; attachments?: FakeBlob[] }[];
  props: Map<string, string>;
  gatilhos: { funcao: string; chamadas: [string, unknown[]][] }[];
  raiz: FakeFolder;
  pastaApp: FakeFolder;
  urls: string[];
  pedidos: { url: string; opcoes?: unknown }[];
  alertas: string[];
  respostaHttp: (url: string) => { code: number; corpo: unknown };
  agoraMs: number | null;
  aba(nome: string): FakeSheet;
  chamar<T = unknown>(fn: string, ...args: unknown[]): T;
  /** Como o app chama a planilha: GET com parâmetros e POST com corpo JSON. */
  get(params: Record<string, string>): any;
  post(corpo: Record<string, unknown>): any;
}

export function criarAmbiente(): Ambiente {
  const abas = new Map<string, FakeSheet>();
  const raiz = new FakeFolder("Meu Drive");
  const pastaApp = raiz.createFolder("MANEJO_IRRIGACAO_APP");
  const arquivoPlanilha = pastaApp.createFile("MANEJO_IRRIGACAO", "");
  const amb = {
    abas, raiz, pastaApp,
    emails: [] as Ambiente["emails"],
    props: new Map<string, string>(),
    gatilhos: [] as Ambiente["gatilhos"],
    urls: [] as string[],
    pedidos: [] as { url: string; opcoes?: unknown }[],
    alertas: [] as string[],
    respostaHttp: (() => ({ code: 500, corpo: {} })) as Ambiente["respostaHttp"],
    agoraMs: null as number | null,
  } as Ambiente;

  const ss = {
    getSheetByName: (n: string) => abas.get(n) ?? null,
    insertSheet: (n: string) => { const s = new FakeSheet(n); abas.set(n, s); return s; },
    getId: () => "ID_PLANILHA",
    getName: () => "MANEJO_IRRIGACAO",
    setSpreadsheetTimeZone: () => {},
    getUi: () => ({
      alert: (t: string) => { amb.alertas.push(t); },
      showModalDialog: (saida: { html: string }, titulo: string) => { amb.alertas.push(titulo + "\n" + saida.html); },
      createMenu: () => encadeavel(),
      prompt: () => { throw new Error("prompt não disponível no teste"); },
    }),
  };

  const DateReal = Date;
  class DateFake extends DateReal {
    constructor(...a: unknown[]) {
      if (a.length === 0 && amb.agoraMs !== null) super(amb.agoraMs);
      else super(...(a as [string]));
    }
    static now() { return amb.agoraMs ?? DateReal.now(); }
    static [Symbol.hasInstance](x: unknown) { return x instanceof DateReal; }
  }

  const globais = {
    console,
    Date: DateFake,
    SpreadsheetApp: { getActive: () => ss, getActiveSpreadsheet: () => ss, getUi: () => ss.getUi() },
    UrlFetchApp: {
      fetch: (url: string, opcoes?: unknown) => {
        amb.urls.push(url);
        amb.pedidos.push({ url, opcoes });
        const r = amb.respostaHttp(url);
        return { getResponseCode: () => r.code, getContentText: () => JSON.stringify(r.corpo) };
      },
    },
    MailApp: { sendEmail: (m: Ambiente["emails"][number]) => { amb.emails.push(m); } },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: (k: string) => amb.props.get(k) ?? null,
        setProperty: (k: string, v: string) => { amb.props.set(k, v); },
        deleteProperty: (k: string) => { amb.props.delete(k); },
      }),
    },
    Utilities: {
      formatDate: (d: Date, fuso: string, fmt: string) => {
        const l = paraLocal(d.getTime(), fuso);
        if (fmt === "yyyy-MM-dd'T'HH:mm:ss") return l;
        if (fmt === "yyyy-MM-dd") return l.slice(0, 10);
        if (fmt === "yyyy") return l.slice(0, 4);
        throw new Error(`formato não suportado no fake: ${fmt}`);
      },
      sleep: () => {},
      getUuid: () => randomUUID(),
      DigestAlgorithm: { SHA_256: "sha256" },
      Charset: { UTF_8: "utf8" },
      computeDigest: (alg: string, texto: string | number[]) => assinados(createHash(alg).update(typeof texto === "string" ? Buffer.from(texto, "utf8") : Buffer.from(Uint8Array.from(texto, (x) => x & 255))).digest()),
      computeHmacSha256Signature: (texto: string | number[], chave: string | number[]) => assinados(createHmac("sha256", typeof chave === "string" ? chave : Buffer.from(Uint8Array.from(chave, (x) => x & 255))).update(typeof texto === "string" ? Buffer.from(texto, "utf8") : Buffer.from(Uint8Array.from(texto, (x) => x & 255))).digest()),
      base64Encode: (b: number[] | string) => Buffer.from(typeof b === "string" ? Buffer.from(b) : Uint8Array.from(b, (x) => x & 255)).toString("base64"),
      base64EncodeWebSafe: (b: number[] | string) => Buffer.from(typeof b === "string" ? Buffer.from(b) : Uint8Array.from(b, (x) => x & 255)).toString("base64url") + "=".repeat((4 - (Buffer.from(typeof b === "string" ? Buffer.from(b) : Uint8Array.from(b, (x) => x & 255)).toString("base64url").length % 4)) % 4),
      base64DecodeWebSafe: (t: string) => assinados(Buffer.from(t.replace(/=+$/, ""), "base64url")),
      newBlob: (b: number[] | string, mime = "application/octet-stream", nome = "blob") =>
        new FakeBlob(typeof b === "string" ? b : Buffer.from(Uint8Array.from(b, (x) => x & 255)), mime, nome),
      unzip: (b: FakeBlob) => {
        if (b.getContentType() !== "application/zip") throw new Error("Utilities.unzip: o blob precisa ser application/zip (use setContentType).");
        return deszipar(b.dados).map((e) => new FakeBlob(e.dados, "application/octet-stream", e.nome));
      },
    },
    ContentService: {
      MimeType: { JSON: "application/json" },
      createTextOutput: (texto: string) => ({ texto, setMimeType() { return this; } }),
    },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock: () => {} }) },
    ScriptApp: {
      getProjectTriggers: () => amb.gatilhos.map((g) => ({ getHandlerFunction: () => g.funcao, _g: g })),
      deleteTrigger: (t: { _g: Ambiente["gatilhos"][number] }) => { amb.gatilhos = amb.gatilhos.filter((g) => g !== t._g); },
      newTrigger: (funcao: string) => encadeavel((chamadas) => { amb.gatilhos.push({ funcao, chamadas: [...chamadas] }); }),
      getService: () => ({ getUrl: () => "https://script.google.com/macros/s/TESTE/exec" }),
    },
    HtmlService: {
      createHtmlOutput: (html: string) => ({ html, setWidth() { return this; }, setHeight() { return this; } }),
      createHtmlOutputFromFile: (nome: string) => encadeavel(() => undefined) && { nome, ...Object.fromEntries(["setTitle", "addMetaTag"].map((m) => [m, function (this: unknown) { return this; }])) },
    },
    DriveApp: {
      getFileById: () => arquivoPlanilha,
      getRootFolder: () => raiz,
      getFoldersByName: (n: string) => iterador(raiz.buscarPastas(n)),
      getFolderById: (id: string) => { const p = raiz.todasPastas().find((x) => x.id === id); if (!p) throw new Error("No item with the given ID could be found."); return p; },
    },
  };
  const ctx = vm.createContext(globais);
  const codigo = ["Motor.gs", "Code.gs"].map((f) => readFileSync(new URL(`../../sync/${f}`, import.meta.url), "utf8")).join("\n");
  vm.runInContext(codigo, ctx, { filename: "apps-script" });
  amb.ctx = ctx;
  amb.aba = (n) => { const a = abas.get(n); if (!a) throw new Error(`aba ${n} não existe`); return a; };
  // como no Google: cada execução (gatilho, menu, doGet, doPost) começa sem a memória do pedido anterior
  amb.chamar = (fn, ...args) => { if (typeof ctx["limparMemo_"] === "function") (ctx["limparMemo_"] as () => void)(); return (ctx[fn] as (...a: unknown[]) => unknown)(...args) as never; };
  amb.get = (params) => JSON.parse((amb.chamar<{ texto: string }>("doGet", { parameter: params })).texto);
  amb.post = (corpo) => JSON.parse((amb.chamar<{ texto: string }>("doPost", { postData: { contents: JSON.stringify(corpo) } })).texto);
  return amb;
}

/** Escreve um valor na linha de uma fazenda da aba FAZENDAS (pelo cabeçalho). Sem nome = a primeira linha. */
export function setFazenda(amb: Ambiente, coluna: string, valor: Celula, fazenda?: string) {
  const aba = amb.aba("FAZENDAS");
  const cab = aba.dados[0]!.map(String);
  const col = cab.indexOf(coluna);
  if (col < 0) throw new Error(`FAZENDAS sem a coluna ${coluna}`);
  let linha = 2;
  if (fazenda) { const i = aba.dados.findIndex((l, k) => k > 0 && String(l[0]) === fazenda); if (i < 0) throw new Error(`fazenda ${fazenda} não existe`); linha = i + 1; }
  aba.set(linha, col + 1, valor);
}
