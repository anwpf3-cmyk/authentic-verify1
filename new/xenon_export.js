// xenon_export.js — настоящие .docx и .pptx создаются в браузере (библиотеки лежат в папке vendor/, MIT; без внешних сайтов).
const loaded = {};
function loadScript(src) {
  if (loaded[src]) return loaded[src];
  return (loaded[src] = new Promise((res, rej) => { const s = document.createElement("script"); s.src = src; s.onload = res; s.onerror = () => rej(new Error("Не загрузилась библиотека " + src)); document.head.appendChild(s); }));
}

function runs(d, text, base = {}) {
  const out = []; const re = /(\*\*[^*]+\*\*|\*[^*]+\*|`[^`]+`)/g; let last = 0, m;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(new d.TextRun({ text: text.slice(last, m.index), ...base }));
    const t = m[0];
    if (t.startsWith("**")) out.push(new d.TextRun({ text: t.slice(2, -2), bold: true, ...base }));
    else if (t.startsWith("`")) out.push(new d.TextRun({ text: t.slice(1, -1), font: "Consolas", ...base }));
    else out.push(new d.TextRun({ text: t.slice(1, -1), italics: true, ...base }));
    last = m.index + t.length;
  }
  if (last < text.length) out.push(new d.TextRun({ text: text.slice(last), ...base }));
  return out.length ? out : [new d.TextRun({ text: "", ...base })];
}

export async function toDocxBlob(title, md) {
  await loadScript("vendor/docx.iife.js");
  const d = window.docx; const kids = []; let inst = 0, inOl = false;
  const lines = md.replace(/\r\n/g, "\n").split("\n");
  const H = [d.HeadingLevel.HEADING_1, d.HeadingLevel.HEADING_2, d.HeadingLevel.HEADING_3, d.HeadingLevel.HEADING_4];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    let m;
    if (/^```/.test(line)) {
      const code = []; i++; while (i < lines.length && !/^```/.test(lines[i])) code.push(lines[i++]);
      for (const c of code) kids.push(new d.Paragraph({ children: [new d.TextRun({ text: c, font: "Consolas", size: 20 })] }));
      inOl = false; continue;
    }
    if (/^\s*\|.*\|\s*$/.test(line) && i + 1 < lines.length && /^\s*\|[\s:|-]+\|\s*$/.test(lines[i + 1])) {
      const cells = (l) => l.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
      const rows = [cells(line)]; i += 2;
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) rows.push(cells(lines[i++])); i--;
      kids.push(new d.Table({ width: { size: 100, type: d.WidthType.PERCENTAGE },
        rows: rows.map((r, ri) => new d.TableRow({ children: r.map((c) => new d.TableCell({ children: [new d.Paragraph({ children: runs(d, c, ri === 0 ? { bold: true } : {}) })] })) })) }));
      kids.push(new d.Paragraph({ children: [] })); inOl = false; continue;
    }
    if ((m = line.match(/^(#{1,4})\s+(.*)$/))) { kids.push(new d.Paragraph({ heading: H[m[1].length - 1], children: runs(d, m[2]) })); inOl = false; }
    else if ((m = line.match(/^\s*[-*•]\s+(.*)$/))) { kids.push(new d.Paragraph({ bullet: { level: 0 }, children: runs(d, m[1]) })); inOl = false; }
    else if ((m = line.match(/^\s*\d+[.)]\s+(.*)$/))) { if (!inOl) { inst++; inOl = true; } kids.push(new d.Paragraph({ numbering: { reference: "xn", level: 0, instance: inst }, children: runs(d, m[1]) })); }
    else if (/^\s*(-{3,}|\*{3,})\s*$/.test(line)) { kids.push(new d.Paragraph({ border: { bottom: { style: d.BorderStyle.SINGLE, size: 6, color: "999999", space: 1 } }, children: [] })); inOl = false; }
    else if (!line.trim()) { inOl = false; }
    else { kids.push(new d.Paragraph({ spacing: { after: 120 }, children: runs(d, line) })); inOl = false; }
  }
  const doc = new d.Document({
    title,
    numbering: { config: [{ reference: "xn", levels: [{ level: 0, format: d.LevelFormat.DECIMAL, text: "%1.", alignment: d.AlignmentType.LEFT }] }] },
    sections: [{ children: kids.length ? kids : [new d.Paragraph("")] }],
  });
  return d.Packer.toBlob(doc);
}

export async function toPptxBlob(title, slides) {
  await loadScript("vendor/pptxgen.bundle.js");
  const pptx = new window.PptxGenJS(); pptx.layout = "LAYOUT_WIDE"; pptx.title = title;
  slides.forEach((s, i) => {
    const sl = pptx.addSlide(); sl.background = { color: "FFFFFF" };
    if (i === 0) {
      sl.addText(s.title, { x: 0.8, y: 2.2, w: 11.7, h: 1.4, fontSize: 40, bold: true, color: "1A1917", fontFace: "Calibri" });
      if (s.bullets.length) sl.addText(s.bullets.join("\n"), { x: 0.8, y: 3.8, w: 11.7, h: 1.6, fontSize: 20, color: "6B675E", fontFace: "Calibri", valign: "top" });
    } else {
      sl.addText(s.title, { x: 0.7, y: 0.4, w: 11.9, h: 0.9, fontSize: 30, bold: true, color: "1A1917", fontFace: "Calibri" });
      sl.addShape(pptx.ShapeType.line, { x: 0.7, y: 1.35, w: 11.9, h: 0, line: { color: "CFCBC2", width: 1 } });
      if (s.bullets.length) sl.addText(s.bullets.map((b) => ({ text: b, options: { bullet: true, breakLine: true } })), { x: 0.9, y: 1.7, w: 11.5, h: 5, fontSize: 22, color: "1A1917", fontFace: "Calibri", valign: "top", paraSpaceAfter: 10 });
    }
    if (s.notes) sl.addNotes(s.notes);
  });
  return pptx.write({ outputType: "blob" });
}
