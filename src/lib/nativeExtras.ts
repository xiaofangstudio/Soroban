import JSZip from "jszip";

/**
 * 原生 xlsx 部件（图表 / 图片 / 批注 / VML）原样保留。
 *
 * 背景：Univer 的 xlsx 导出只写单元格，图表、浮动图片、批注这些都不在它管的范围里。
 * 老师发来的表格一存，图片和批注在 Excel 里就消失了。这里在打开时把原始 zip 里的
 * drawings / media / charts / comments / vml 部件抄下来，保存时再原样塞回导出的包，
 * 并把工作表里的 <drawing> / <legacyDrawing> 引用补回去，Excel 就能照旧显示。
 */

export type SheetNativeRefs = {
  drawing?: string;
  legacy?: string;
  /** 批注正文部件（xl/comments1.xml），只用于补内容类型和关系，不参与标签 */
  legacyOrigin?: string;
  /** 原稿的 <cols> 块与 <sheetFormatPr>/，用于把列宽、默认行高按原值写回 */
  colsXml?: string;
  formatXml?: string;
  colWidths?: Record<number, number>;
  /** 行号 → 原稿的 ht 值（"" 表示原稿这一行没有固定行高） */
  rowHt?: Record<number, string>;
};

export type NativeExtras = {
  parts: Record<string, Uint8Array>;
  /** 工作表名 → 它原来的 drawing / legacyDrawing 部件路径 */
  bySheetName: Record<string, SheetNativeRefs>;
  /** 原稿 styles.xml 里的默认字体（Normal 字体），用于让列宽/行高的字宽算法与 Excel 一致 */
  normalFont?: string;
};

const store = new Map<string, NativeExtras>();

export function nativeExtrasKey(path: string | null, name: string): string {
  return path ? `path:${path}` : `name:${name}`;
}

export function rememberNativeExtras(path: string | null, name: string, extras: NativeExtras | null): void {
  const key = nativeExtrasKey(path, name);
  const hasGeometry = extras ? Object.values(extras.bySheetName).some((refs) => refs.colsXml || refs.formatXml) : false;
  if (!extras || (Object.keys(extras.parts).length === 0 && !hasGeometry)) store.delete(key);
  else store.set(key, extras);
}

export function dropoutNativeExtras(key: string): void {
  store.delete(key);
}

export function getNativeExtras(path: string | null, name: string): NativeExtras | null {
  return store.get(nativeExtrasKey(path, name)) ?? null;
}

function resolvePath(baseDir: string, target: string): string {
  if (target.startsWith("/")) return target.slice(1);
  const segments = `${baseDir}/${target}`.split("/");
  const out: string[] = [];
  for (const segment of segments) {
    if (!segment || segment === ".") continue;
    if (segment === "..") out.pop();
    else out.push(segment);
  }
  return out.join("/");
}

function textOf(xml: string, tag: string): string | null {
  const match = xml.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`));
  return match ? match[1] : null;
}

function attr(xml: string, name: string): string {
  const match = xml.match(new RegExp(`\\b${name}="([^"]*)"`));
  return match ? match[1] : "";
}

/** 解析 xl/workbook.xml：工作表名 → 工作表部件路径（worksheets/sheet1.xml）。 */
function sheetPaths(workbookXml: string, relsXml: string): Record<string, string> {
  const relMap: Record<string, string> = {};
  for (const match of relsXml.matchAll(/<Relationship\b[^>]*>/g)) {
    const id = attr(match[0], "Id");
    const target = attr(match[0], "Target");
    if (id && target) relMap[id] = target;
  }
  const out: Record<string, string> = {};
  for (const match of workbookXml.matchAll(/<sheet\b[^>]*>/g)) {
    const name = attr(match[0], "name");
    const rid = attr(match[0], "r:id");
    const target = relMap[rid];
    if (!name || !target) continue;
    out[name] = target.replace(/^\.\//, "").replace(/^\//, "");
  }
  return out;
}

const DRAWING_TYPE = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing";
const VML_TYPE = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/vmlDrawing";
const COMMENTS_TYPE = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments";

/** 把 <cols> 里 min~max 展开成「列号 → 字符宽」。 */
function expandColWidths(xml: string): Record<number, number> {
  const out: Record<number, number> = {};
  const block = xml.match(/<cols>[\s\S]*?<\/cols>/);
  if (!block) return out;
  for (const match of block[0].matchAll(/<col\b[^>]*>/g)) {
    const min = Number(attr(match[0], "min"));
    const max = Number(attr(match[0], "max"));
    const width = Number(attr(match[0], "width"));
    if (!Number.isFinite(min) || !Number.isFinite(max) || !Number.isFinite(width)) continue;
    if (max - min > 500) continue; // 整表默认列宽，交给 sheetFormatPr 管
    for (let index = min; index <= max; index += 1) out[index] = width;
  }
  return out;
}

function sameColWidths(a: Record<number, number> | undefined, b: Record<number, number>): boolean {
  if (!a) return false;
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  for (const key of keysA) {
    const other = b[Number(key)];
    if (typeof other !== "number") return false;
    // Univer 存的是「字符宽 + 0.2 内边距」，差值在这个量级内视为用户没动过
    if (Math.abs(other - a[Number(key)]) > 0.35) return false;
  }
  return true;
}

/** 打开工作簿时抓取原生部件。没有图表/图片/批注就返回 null，不占内存。 */
export async function captureNativeExtras(bytes: Uint8Array): Promise<NativeExtras | null> {
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(bytes);
  } catch {
    return null;
  }
  const workbookFile = zip.file("xl/workbook.xml");
  const workbookRels = zip.file("xl/_rels/workbook.xml.rels");
  if (!workbookFile || !workbookRels) return null;
  const workbookXml = await workbookFile.async("string");
  const relsXml = await workbookRels.async("string");
  const paths = sheetPaths(workbookXml, relsXml);

  const bySheetName: Record<string, SheetNativeRefs> = {};
  const referenced = new Set<string>();
  for (const [name, sheetPath] of Object.entries(paths)) {
    const refs: SheetNativeRefs = {};
    const sheetFile = zip.file(`xl/${sheetPath}`);
    if (sheetFile) {
      const sheetXml = await sheetFile.async("string");
      const cols = sheetXml.match(/<cols>[\s\S]*?<\/cols>/);
      const format = sheetXml.match(/<sheetFormatPr\b[^>]*\/?>/);
      if (cols) {
        refs.colsXml = cols[0];
        refs.colWidths = expandColWidths(cols[0]);
      }
      if (format) refs.formatXml = format[0];
      const rows: Record<number, string> = {};
      for (const row of sheetXml.matchAll(/<row\b[^>]*>/g)) {
        const index = Number(attr(row[0], "r"));
        if (!Number.isFinite(index)) continue;
        rows[index] = attr(row[0], "ht");
      }
      if (Object.keys(rows).length > 0) refs.rowHt = rows;
    }
    const fileName = sheetPath.split("/").pop() ?? "";
    const relFile = zip.file(`xl/worksheets/_rels/${fileName}.rels`);
    if (relFile) {
      const xml = await relFile.async("string");
      for (const match of xml.matchAll(/<Relationship\b[^>]*>/g)) {
        const type = attr(match[0], "Type");
        const target = attr(match[0], "Target");
        if (!target) continue;
        const resolved = resolvePath("xl/worksheets", target);
        if (type === DRAWING_TYPE) refs.drawing = resolved;
        else if (type === VML_TYPE) refs.legacy = resolved;
        else if (type === COMMENTS_TYPE) refs.legacyOrigin = resolved;
      }
    }
    if (refs.drawing || refs.legacy || refs.colsXml || refs.formatXml) bySheetName[name] = refs;
  }

  // 收集部件：工作表引用的 drawing、它的 rels、图表、图片，以及批注与 VML
  const parts: Record<string, Uint8Array> = {};
  const queue: string[] = [];
  const want = (path: string) => {
    if (referenced.has(path)) return;
    referenced.add(path);
    const file = zip.file(path);
    if (file) queue.push(path);
  };
  for (const refs of Object.values(bySheetName)) {
    if (refs.drawing) want(refs.drawing);
    if (refs.legacy) want(refs.legacy);
    if (refs.legacyOrigin) want(refs.legacyOrigin);
  }
  // drawing 的 rels 指向图表 / 图片，继续追一层
  while (queue.length > 0) {
    const path = queue.shift() as string;
    const file = zip.file(path);
    if (!file) continue;
    parts[path] = await file.async("uint8array");
    const dir = path.split("/").slice(0, -1).join("/");
    const base = path.split("/").pop() ?? "";
    const relPath = `${dir}/_rels/${base}.rels`;
    const relFile = zip.file(relPath);
    if (!relFile) continue;
    const xml = await relFile.async("string");
    parts[relPath] = await relFile.async("uint8array");
    for (const match of xml.matchAll(/<Relationship\b[^>]*>/g)) {
      const target = attr(match[0], "Target");
      if (!target) continue;
      const resolved = resolvePath(dir, target);
      want(resolved);
    }
  }
  const hasGeometry = Object.values(bySheetName).some((refs) => refs.colsXml || refs.formatXml);
  // 默认字体：列宽按「字符数」存，字宽由 Normal 字体决定，字体不还原的话
  // Excel 里列会比原稿宽一截、行高也会从 14 掉到 13.5。
  let normalFont: string | undefined;
  const stylesFile = zip.file("xl/styles.xml");
  if (stylesFile) {
    const stylesXml = await stylesFile.async("string");
    const fonts = stylesXml.match(/<fonts\b[^>]*>([\s\S]*?)<\/fonts>/);
    const first = fonts?.[1].match(/<font>[\s\S]*?<\/font>/);
    if (first) normalFont = first[0];
  }
  if (Object.keys(parts).length === 0 && !hasGeometry && !normalFont) return null;
  return { parts, bySheetName, normalFont };
}

const CT_DRAWING = "application/vnd.openxmlformats-officedocument.drawing+xml";
const CT_COMMENTS = "application/vnd.openxmlformats-officedocument.spreadsheetml.comments+xml";
const CT_VML = "application/vnd.openxmlformats-officedocument.vmlDrawing";
const CT_CHART = "application/vnd.openxmlformats-officedocument.drawingml.chart+xml";

function contentTypeFor(path: string): string | null {
  if (/^xl\/drawings\/drawing\d+\.xml$/.test(path)) return CT_DRAWING;
  if (/^xl\/comments\d*\.xml$/.test(path)) return CT_COMMENTS;
  if (/^xl\/drawings\/vmlDrawing\d*\.vml$/.test(path)) return CT_VML;
  if (/^xl\/charts\/chart\d+\.xml$/.test(path)) return CT_CHART;
  return null;
}

function extensionOf(path: string): string {
  return (path.split(".").pop() ?? "").toLowerCase();
}

/**
 * 保存时把原生部件写回导出的 xlsx：
 * - 复制部件；
 * - 补 [Content_Types].xml；
 * - 给对应工作表补 <drawing> / <legacyDrawing> 与 sheet rels。
 */
export async function restoreNativeExtras(bytes: Uint8Array, extras: NativeExtras): Promise<Uint8Array> {
  const zip = await JSZip.loadAsync(bytes);
  const workbookFile = zip.file("xl/workbook.xml");
  const workbookRels = zip.file("xl/_rels/workbook.xml.rels");
  if (!workbookFile || !workbookRels) return bytes;
  const paths = sheetPaths(await workbookFile.async("string"), await workbookRels.async("string"));

  // 1. 复制部件
  for (const [path, data] of Object.entries(extras.parts)) {
    zip.file(path, data);
  }

  // 1.5 默认字体：把导出的 Normal 字体换成原稿的（Soroban 默认写 Calibri 11）
  if (extras.normalFont) {
    const stylesFile = zip.file("xl/styles.xml");
    if (stylesFile) {
      let stylesXml = await stylesFile.async("string");
      stylesXml = stylesXml.replace(/(<fonts\b[^>]*>)(\s*)(<font>[\s\S]*?<\/font>)/, (_m, open: string, ws: string) => `${open}${ws}${extras.normalFont}`);
      zip.file("xl/styles.xml", stylesXml);
    }
  }

  // 2. Content Types
  const ctFile = zip.file("[Content_Types].xml");
  if (ctFile) {
    let ct = await ctFile.async("string");
    const defaults = new Set([...ct.matchAll(/<Default\b[^>]*Extension="([^"]+)"/g)].map((m) => m[1].toLowerCase()));
    const overrides = new Set([...ct.matchAll(/<Override\b[^>]*PartName="([^"]+)"/g)].map((m) => m[1]));
    const additions: string[] = [];
    const mediaTypes: Record<string, string> = {
      png: "image/png",
      jpg: "image/jpeg",
      jpeg: "image/jpeg",
      gif: "image/gif",
      bmp: "image/bmp",
      webp: "image/webp",
      emf: "image/x-emf",
      wmf: "image/x-wmf",
    };
    for (const path of Object.keys(extras.parts)) {
      const type = contentTypeFor(path);
      if (type && !overrides.has(`/${path}`)) additions.push(`<Override PartName="/${path}" ContentType="${type}"/>`);
      const ext = extensionOf(path);
      if (mediaTypes[ext] && !defaults.has(ext)) {
        defaults.add(ext);
        additions.push(`<Default Extension="${ext}" ContentType="${mediaTypes[ext]}"/>`);
      }
    }
    if (additions.length > 0) {
      ct = ct.replace("</Types>", `${additions.join("")}</Types>`);
      zip.file("[Content_Types].xml", ct);
    }
  }

  // 3. 列宽 / 默认行高：写入的 xlsx 里 Univer 会给列宽加 0.2 内边距，并给
  //    sheetFormatPr 打上 customHeight，于是 Excel 里列差 0.2 字符、行高从 14 掉到 13.5。
  //    用户没改列宽时用原稿的 <cols> / <sheetFormatPr> 覆盖回去，改了则保留用户的值。
  for (const [sheetName, refs] of Object.entries(extras.bySheetName)) {
    if (!refs.colsXml && !refs.formatXml) continue;
    const sheetPath = paths[sheetName];
    if (!sheetPath) continue;
    const sheetFile = zip.file(`xl/${sheetPath}`);
    if (!sheetFile) continue;
    let sheetXml = await sheetFile.async("string");
    const currentCols = sheetXml.match(/<cols>[\s\S]*?<\/cols>/);
    if (refs.colsXml && currentCols && sameColWidths(refs.colWidths, expandColWidths(currentCols[0]))) {
      // 只搬宽度，不搬原稿的 style：样式编号在两边不是同一张表，
      // 搬过来会指到别的字体（表头 20pt），整张表的默认行高会被带成 25.5。
      sheetXml = sheetXml.replace(currentCols[0], refs.colsXml.replace(/\sstyle="[^"]*"/g, ""));
    }
    if (refs.formatXml) {
      const currentFormat = sheetXml.match(/<sheetFormatPr\b[^>]*\/?>/);
      if (currentFormat) sheetXml = sheetXml.replace(currentFormat[0], refs.formatXml);
      else sheetXml = sheetXml.replace(/<dimension\b[^>]*\/>/, (tag) => `${tag}${refs.formatXml}`);
    }
    // 行高：Soroban 会给每一行写死 ht="13.5" customHeight="1"，原稿本来没设行高的行
    // 到了 Excel 就从 14 掉成 13.5，还变成「固定行高」拖不动。这里按原稿还原。
    if (refs.rowHt) {
      const rowHt = refs.rowHt;
      sheetXml = sheetXml.replace(/<row\b[^>]*>/g, (tag) => {
        const index = Number(attr(tag, "r"));
        if (!Number.isFinite(index) || !(index in rowHt)) return tag;
        const original = rowHt[index];
        let next = tag.replace(/\s(?:ht|customHeight)="[^"]*"/g, "");
        if (original) next = next.replace(/<row\b/, `<row ht="${original}" customHeight="1"`);
        return next;
      });
    }
    // dimension：Soroban 一律写到 A1:xx100，Excel 的 UsedRange 会凭空多出几十行，
    // 打印区域和滚动条都跟着变。按真正的单元格重算一次。
    let maxRow = 0;
    let maxCol = 0;
    const colIndex = (letters: string) => {
      let value = 0;
      for (const char of letters) value = value * 26 + (char.charCodeAt(0) - 64);
      return value;
    };
    const colLetters = (value: number) => {
      let out = "";
      let n = value;
      while (n > 0) {
        const rem = (n - 1) % 26;
        out = String.fromCharCode(65 + rem) + out;
        n = Math.floor((n - 1) / 26);
      }
      return out;
    };
    for (const cell of sheetXml.matchAll(/<c r="([A-Z]+)(\d+)"/g)) {
      maxCol = Math.max(maxCol, colIndex(cell[1]));
      maxRow = Math.max(maxRow, Number(cell[2]));
    }
    if (maxRow > 0 && maxCol > 0) {
      sheetXml = sheetXml.replace(/<dimension ref="[^"]*"\/>/, `<dimension ref="A1:${colLetters(maxCol)}${maxRow}"/>`);
    } else {
      sheetXml = sheetXml.replace(/<dimension ref="[^"]*"\/>/, '<dimension ref="A1"/>');
    }
    // 尾部空行（Soroban 会补到 100 行，还常用自闭合 <row/>）会让 Excel 的
    // UsedRange 多出几十行，删掉
    sheetXml = sheetXml.replace(/<row\b[^>]*\/>|<row\b([^>]*)>([\s\S]*?)<\/row>/g, (whole: string, attrsXml?: string, inner?: string) => {
      const isSelfClosing = typeof attrsXml !== "string";
      const source = isSelfClosing ? whole : attrsXml;
      const index = Number(attr(source, "r"));
      if (!Number.isFinite(index) || index <= maxRow) return whole;
      if (!isSelfClosing && (inner ?? "").includes("<c")) return whole;
      return "";
    });
    zip.file(`xl/${sheetPath}`, sheetXml);
  }

  // 4. 给工作表补引用
  let counter = 0;
  for (const [sheetName, refs] of Object.entries(extras.bySheetName)) {
    const sheetPath = paths[sheetName];
    if (!sheetPath) continue; // 工作表被删了，部件留着也无害
    const sheetFile = zip.file(`xl/${sheetPath}`);
    if (!sheetFile) continue;
    let sheetXml = await sheetFile.async("string");
    if (!extras.parts[refs.drawing ?? ""] && !refs.legacy) continue;

    const fileName = sheetPath.split("/").pop() ?? "";
    const relPath = `xl/worksheets/_rels/${fileName}.rels`;
    const relFile = zip.file(relPath);
    let relXml = relFile ? await relFile.async("string") : "";
    if (!relFile) {
      relXml =
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>';
    }
    const usedIds = new Set([...relXml.matchAll(/Id="([^"]+)"/g)].map((m) => m[1]));
    const nextId = () => {
      let id = "";
      do {
        counter += 1;
        id = `rIdNative${counter}`;
      } while (usedIds.has(id));
      usedIds.add(id);
      return id;
    };
    const newRels: string[] = [];
    const newTags: string[] = [];

    const addRel = (type: string, path: string) => {
      const id = nextId();
      newRels.push(`<Relationship Id="${id}" Type="${type}" Target="/${path}"/>`);
      return id;
    };

    if (refs.drawing && extras.parts[refs.drawing]) {
      const id = addRel(DRAWING_TYPE, refs.drawing);
      newTags.push(`<drawing r:id="${id}"/>`);
    }
    if (refs.legacy && extras.parts[refs.legacy]) {
      const id = addRel(VML_TYPE, refs.legacy);
      newTags.push(`<legacyDrawing r:id="${id}"/>`);
    }
    if (refs.legacyOrigin && extras.parts[refs.legacyOrigin]) {
      // 批注正文：Excel 靠它显示批注内容
      addRel(COMMENTS_TYPE, refs.legacyOrigin);
    }
    if (newTags.length === 0 && newRels.length === 0) continue;
    relXml = relXml.replace("</Relationships>", `${newRels.join("")}</Relationships>`);
    zip.file(relPath, relXml);
    // 标签顺序：drawing 必须在 pageSetup/headerFooter 之后、extLst 之前，直接插在 </worksheet> 前最稳
    sheetXml = sheetXml.replace("</worksheet>", `${newTags.join("")}</worksheet>`);
    zip.file(`xl/${sheetPath}`, sheetXml);
  }

  return zip.generateAsync({ type: "uint8array", compression: "DEFLATE" });
}
