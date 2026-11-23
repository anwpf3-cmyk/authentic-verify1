// xenon_files.js — чтение вложений прямо в браузере (ничего не отправляется на сервер, кроме текста, который вы сами отправляете модели).
export const MAX_DOC_CHARS = 16000;
const TEXT_EXT = /\.(txt|md|markdown|csv|tsv|json|html?|xml|css|js|mjs|ts|tsx|jsx|py|java|c|cpp|h|cs|go|rs|php|rb|sql|sh|bat|ps1|yml|yaml|ini|toml|log|tex)$/i;
const IMG_EXT = /\.(png|jpe?g|webp|gif|bmp)$/i;

const u16 = (dv, o) => dv.getUint16(o, true), u32 = (dv, o) => dv.getUint32(o, true);

/** Достаёт текст из .docx без библиотек: docx — это zip, нужный файл word/document.xml сжат deflate. */
export async function docxToText(buf) {
  const dv = new DataView(buf);
  let eocd = -1;
  for (let i = buf.byteLength - 22; i >= Math.max(0, buf.byteLength - 65557); i--) if (u32(dv, i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error("Это не docx (zip не найден)");
  let off = u32(dv, eocd + 16); const count = u16(dv, eocd + 10);
  const dec = new TextDecoder();
  for (let n = 0; n < count; n++) {
    if (u32(dv, off) !== 0x02014b50) break;
    const method = u16(dv, off + 10), csize = u32(dv, off + 20), nlen = u16(dv, off + 28), xlen = u16(dv, off + 30), clen = u16(dv, off + 32), lho = u32(dv, off + 42);
    const name = dec.decode(new Uint8Array(buf, off + 46, nlen));
    if (name === "word/document.xml") {
      const lnl = u16(dv, lho + 26), lxl = u16(dv, lho + 28), start = lho + 30 + lnl + lxl;
      const data = new Uint8Array(buf, start, csize);
      let xmlBuf;
      if (method === 0) xmlBuf = data;
      else if (method === 8) xmlBuf = new Uint8Array(await new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw"))).arrayBuffer());
      else throw new Error("Неподдерживаемое сжатие docx");
      const xml = dec.decode(xmlBuf);
      return xml.replace(/<w:tab\/>/g, "\t").replace(/<w:br[^>]*\/>/g, "\n").replace(/<\/w:p>/g, "\n").replace(/<\/w:tc>/g, "\t").replace(/<[^>]+>/g, "")
        .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&").replace(/\n{3,}/g, "\n\n").trim();
    }
    off += 46 + nlen + xlen + clen;
  }
  throw new Error("В файле не найден word/document.xml");
}

async function imageToDataUrl(file, maxSide = 1280) {
  const bmp = await createImageBitmap(file);
  const k = Math.min(1, maxSide / Math.max(bmp.width, bmp.height));
  const c = document.createElement("canvas"); c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
  c.getContext("2d").drawImage(bmp, 0, 0, c.width, c.height);
  return c.toDataURL("image/jpeg", 0.85);
}

/** -> {name, kind: 'text'|'image'|'unsupported', text?, truncated?, dataUrl?, note}  */
export async function readAttachment(file) {
  const name = file.name;
  try {
    if (/\.docx$/i.test(name)) return finish(name, await docxToText(await file.arrayBuffer()), "docx");
    if (TEXT_EXT.test(name) || file.type.startsWith("text/")) return finish(name, await file.text(), "текст");
    if (IMG_EXT.test(name) || file.type.startsWith("image/")) return { name, kind: "image", dataUrl: await imageToDataUrl(file), note: "изображение" };
    if (/\.pdf$/i.test(name)) return { name, kind: "unsupported", note: "PDF пока не поддерживается: сохраните как .docx или .txt" };
    return { name, kind: "unsupported", note: "формат не поддерживается (доступны: .docx, .txt, .md, .csv, .json, .html, код)" };
  } catch (e) { return { name, kind: "unsupported", note: "не удалось прочитать: " + e.message }; }
}
function finish(name, text, label) {
  const truncated = text.length > MAX_DOC_CHARS;
  return { name, kind: "text", text: truncated ? text.slice(0, MAX_DOC_CHARS) : text, truncated, note: `${label}, ${text.length.toLocaleString("ru-RU")} симв.${truncated ? " (будет обрезан до " + MAX_DOC_CHARS.toLocaleString("ru-RU") + ")" : ""}` };
}
