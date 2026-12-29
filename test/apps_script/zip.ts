/**
 * Zip mínimo (sem criptografia, deflate ou armazenado) para os testes: monta um .xlsx de
 * mentira e imita o Utilities.unzip do Apps Script.
 */
import { deflateRawSync, inflateRawSync } from "node:zlib";

export interface EntradaZip {
  nome: string;
  dados: Buffer;
}

function crc32(buf: Buffer): number {
  let c = ~0;
  for (const b of buf) {
    c ^= b;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c >>> 0;
}

export function zipar(entradas: { nome: string; dados: Buffer | string }[]): Buffer {
  const locais: Buffer[] = [];
  const centrais: Buffer[] = [];
  let desloc = 0;
  for (const e of entradas) {
    const nome = Buffer.from(e.nome, "utf8");
    const dados = typeof e.dados === "string" ? Buffer.from(e.dados, "utf8") : e.dados;
    const comp = deflateRawSync(dados);
    const crc = crc32(dados);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x800, 6); local.writeUInt16LE(8, 8);
    local.writeUInt32LE(crc, 14); local.writeUInt32LE(comp.length, 18); local.writeUInt32LE(dados.length, 22); local.writeUInt16LE(nome.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt16LE(0x800, 8); central.writeUInt16LE(8, 10);
    central.writeUInt32LE(crc, 16); central.writeUInt32LE(comp.length, 20); central.writeUInt32LE(dados.length, 24); central.writeUInt16LE(nome.length, 28);
    central.writeUInt32LE(desloc, 42);
    locais.push(local, nome, comp);
    centrais.push(central, nome);
    desloc += local.length + nome.length + comp.length;
  }
  const dir = Buffer.concat(centrais);
  const fim = Buffer.alloc(22);
  fim.writeUInt32LE(0x06054b50, 0); fim.writeUInt16LE(entradas.length, 8); fim.writeUInt16LE(entradas.length, 10);
  fim.writeUInt32LE(dir.length, 12); fim.writeUInt32LE(desloc, 16);
  return Buffer.concat([...locais, dir, fim]);
}

export function deszipar(zip: Buffer): EntradaZip[] {
  const fim = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (fim < 0) throw new Error("Arquivo não é um zip.");
  const n = zip.readUInt16LE(fim + 10);
  let p = zip.readUInt32LE(fim + 16);
  const out: EntradaZip[] = [];
  for (let i = 0; i < n; i++) {
    if (zip.readUInt32LE(p) !== 0x02014b50) throw new Error("Zip corrompido.");
    const metodo = zip.readUInt16LE(p + 10), tamComp = zip.readUInt32LE(p + 20);
    const nNome = zip.readUInt16LE(p + 28), nExtra = zip.readUInt16LE(p + 30), nCom = zip.readUInt16LE(p + 32);
    const descLocal = zip.readUInt32LE(p + 42);
    const nome = zip.subarray(p + 46, p + 46 + nNome).toString("utf8");
    const nNomeL = zip.readUInt16LE(descLocal + 26), nExtraL = zip.readUInt16LE(descLocal + 28);
    const ini = descLocal + 30 + nNomeL + nExtraL;
    const bruto = zip.subarray(ini, ini + tamComp);
    out.push({ nome, dados: metodo === 8 ? inflateRawSync(bruto) : Buffer.from(bruto) });
    p += 46 + nNome + nExtra + nCom;
  }
  return out;
}
