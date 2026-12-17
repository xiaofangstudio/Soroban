import { invoke } from "@tauri-apps/api/core";
import type { NativeExtras } from "./nativeExtras";

/**
 * 原生 drawing（图片 / 图表）与批注的只读解析。
 *
 * Univer 自己的模型里没有浮动图片、没有图表、没有批注，界面上就会“看不见”。
 * 这里把打开时抄下来的 xl/drawings、xl/charts、xl/comments 解析成带单元格锚点的
 * 只读覆盖层数据；不写进工作簿模型，也不参与导出，存盘仍走 restoreNativeExtras。
 */

const EMU_PER_PX = 9525;

export type NativeMediaKind = "image" | "chart";

export type ParsedChartSeries = {
  name: string;
  values: number[];
};

export type ParsedChart = {
  title: string;
  kind: "bar" | "line" | "pie" | "area" | "doughnut" | "scatter" | "unknown";
  stacked: boolean;
  categories: string[];
  series: ParsedChartSeries[];
};

export type NativeAnchor = {
  id: string;
  kind: NativeMediaKind;
  /** 左上角锚点（0 基）与 EMU 偏移 */
  fromCol: number;
  fromRow: number;
  fromColOff: number;
  fromRowOff: number;
  /** 右下角锚点；oneCellAnchor 时用 ext 换算 */
  toCol: number;
  toRow: number;
  toColOff: number;
  toRowOff: number;
  /** EMU 尺寸（绝对锚点或图片自带 ext 时优先用） */
  cx?: number;
  cy?: number;
  dataUrl?: string;
  name?: string;
  chart?: ParsedChart;
  /** EMF/WMF 图元文件：浏览器画不出来，需要后端光栅化后再填 dataUrl */
  metafile?: Uint8Array;
};

export type NativeCommentCell = {
  row: number;
  column: number;
  text: string;
  author: string;
};

export type NativeOverlay = {
  bySheet: Record<string, { anchors: NativeAnchor[]; comments: NativeCommentCell[] }>;
  imageCount: number;
  chartCount: number;
  commentCount: number;
};

export const EMPTY_OVERLAY: NativeOverlay = { bySheet: {}, imageCount: 0, chartCount: 0, commentCount: 0 };

const decoder = new TextDecoder("utf-8");

function text(parts: Record<string, Uint8Array>, path: string): string | null {
  const bytes = parts[path];
  return bytes ? decoder.decode(bytes) : null;
}

function attr(xml: string, name: string): string {
  const match = xml.match(new RegExp(`\\b${name}="([^"]*)"`));
  return match ? match[1] : "";
}

function unescapeXml(value: string): string {
  return value
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)))
    .replace(/&amp;/g, "&");
}

function allText(xml: string): string {
  const out: string[] = [];
  for (const match of xml.matchAll(/<a:t>([\s\S]*?)<\/a:t>/g)) out.push(unescapeXml(match[1]));
  return out.join("").trim();
}

function mimeFor(path: string): string {
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  if (ext === "png") return "image/png";
  if (ext === "jpg" || ext === "jpeg") return "image/jpeg";
  if (ext === "gif") return "image/gif";
  if (ext === "bmp") return "image/bmp";
  if (ext === "svg") return "image/svg+xml";
  if (ext === "emf" || ext === "wmf") return "image/emf";
  if (ext === "tif" || ext === "tiff") return "image/tiff";
  return "application/octet-stream";
}

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunk));
  }
  return btoa(binary);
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

/** 解析 drawing 里一个 <xdr:from>/<xdr:to> 块。 */
function parseMarker(xml: string, tag: "from" | "to"): { col: number; colOff: number; row: number; rowOff: number } | null {
  const block = xml.match(new RegExp(`<xdr:${tag}[^>]*>([\\s\\S]*?)</xdr:${tag}>`));
  if (!block) return null;
  const inner = block[1];
  const col = Number(inner.match(/<xdr:col>(-?\d+)<\/xdr:col>/)?.[1] ?? NaN);
  const colOff = Number(inner.match(/<xdr:colOff>(-?\d+)<\/xdr:colOff>/)?.[1] ?? 0);
  const row = Number(inner.match(/<xdr:row>(-?\d+)<\/xdr:row>/)?.[1] ?? NaN);
  const rowOff = Number(inner.match(/<xdr:rowOff>(-?\d+)<\/xdr:rowOff>/)?.[1] ?? 0);
  if (!Number.isFinite(col) || !Number.isFinite(row)) return null;
  return { col, colOff, row, rowOff };
}

function parseChart(xml: string): ParsedChart {
  const title = xml.match(/<c:title>([\s\S]*?)<\/c:title>/);
  const chart: ParsedChart = {
    title: title ? allText(title[1]) : "",
    kind: "unknown",
    stacked: /<c:grouping[^>]*val="(stacked|percentStacked)"/.test(xml),
    categories: [],
    series: [],
  };
  if (/<c:barChart\b/.test(xml)) chart.kind = "bar";
  else if (/<c:lineChart\b/.test(xml)) chart.kind = "line";
  else if (/<c:pieChart\b/.test(xml)) chart.kind = "pie";
  else if (/<c:doughnutChart\b/.test(xml)) chart.kind = "doughnut";
  else if (/<c:areaChart\b/.test(xml)) chart.kind = "area";
  else if (/<c:scatterChart\b/.test(xml)) chart.kind = "scatter";

  const categories: string[] = [];
  const firstCat = xml.match(/<c:cat>([\s\S]*?)<\/c:cat>/);
  if (firstCat) {
    for (const point of firstCat[1].matchAll(/<c:pt\b[^>]*>([\s\S]*?)<\/c:pt>/g)) {
      const value = point[1].match(/<c:v>([\s\S]*?)<\/c:v>/);
      categories.push(value ? unescapeXml(value[1]) : "");
    }
  }
  chart.categories = categories;

  for (const match of xml.matchAll(/<c:ser>([\s\S]*?)<\/c:ser>/g)) {
    const block = match[1];
    const nameBlock = block.match(/<c:tx>([\s\S]*?)<\/c:tx>/);
    const name = nameBlock ? (nameBlock[1].match(/<c:v>([\s\S]*?)<\/c:v>/)?.[1] ?? "") : "";
    const values: number[] = [];
    const valBlocks = [...block.matchAll(/<c:val>([\s\S]*?)<\/c:val>/g)];
    const source = valBlocks.length > 0 ? valBlocks[0][1] : block;
    for (const point of source.matchAll(/<c:pt\b[^>]*>([\s\S]*?)<\/c:pt>/g)) {
      const value = point[1].match(/<c:v>([\s\S]*?)<\/c:v>/);
      const parsed = value ? Number(value[1]) : NaN;
      values.push(Number.isFinite(parsed) ? parsed : 0);
    }
    if (values.length > 0) chart.series.push({ name: unescapeXml(name), values });
  }
  return chart;
}

/** 一张工作表 drawing 里的图片与图表。 */
function parseDrawing(
  parts: Record<string, Uint8Array>,
  drawingPath: string,
  sheetName: string,
): NativeAnchor[] {
  const xml = text(parts, drawingPath);
  if (!xml) return [];
  const dir = drawingPath.split("/").slice(0, -1).join("/");
  const base = drawingPath.split("/").pop() ?? "";
  const relXml = text(parts, `${dir}/_rels/${base}.rels`) ?? "";
  const rels: Record<string, { target: string; type: string }> = {};
  for (const match of relXml.matchAll(/<Relationship\b[^>]*>/g)) {
    const id = attr(match[0], "Id");
    if (!id) continue;
    rels[id] = { target: resolvePath(dir, attr(match[0], "Target")), type: attr(match[0], "Type") };
  }

  const anchors: NativeAnchor[] = [];
  const blocks = [...xml.matchAll(/<xdr:(twoCellAnchor|oneCellAnchor|absoluteAnchor)\b[\s\S]*?<\/xdr:\1>/g)];
  blocks.forEach((block, index) => {
    const body = block[0];
    const from = parseMarker(body, "from");
    const to = parseMarker(body, "to");
    const ext = body.match(/<xdr:ext\b[^>]*cx="(\d+)"[^>]*cy="(\d+)"/);
    const picture = body.match(/<xdr:pic>([\s\S]*?)<\/xdr:pic>/);
    const frame = body.match(/<xdr:graphicFrame\b[\s\S]*?<\/xdr:graphicFrame>/);
    const id = `${sheetName}-${index}`;
    const baseAnchor = {
      fromCol: from?.col ?? 0,
      fromRow: from?.row ?? 0,
      fromColOff: from?.colOff ?? 0,
      fromRowOff: from?.rowOff ?? 0,
      toCol: to?.col ?? from?.col ?? 0,
      toRow: to?.row ?? from?.row ?? 0,
      toColOff: to?.colOff ?? 0,
      toRowOff: to?.rowOff ?? 0,
      cx: ext ? Number(ext[1]) : undefined,
      cy: ext ? Number(ext[2]) : undefined,
    };

    if (picture) {
      const embed = picture[1].match(/r:embed="([^"]+)"/)?.[1] ?? "";
      const rel = rels[embed];
      if (!rel) return;
      const bytes = parts[rel.target];
      if (!bytes) return;
      const nameMatch = body.match(/<xdr:cNvPr\b[^>]*name="([^"]*)"/);
      const ext = rel.target.split(".").pop()?.toLowerCase() ?? "";
      const isMetafile = ext === "emf" || ext === "wmf";
      anchors.push({
        id,
        kind: "image",
        ...baseAnchor,
        // 图元文件先留空，交给 rasterizeMetafiles 异步转 PNG 再回填。
        dataUrl: isMetafile ? undefined : `data:${mimeFor(rel.target)};base64,${toBase64(bytes)}`,
        metafile: isMetafile ? bytes : undefined,
        name: nameMatch ? unescapeXml(nameMatch[1]) : "",
      });
      return;
    }

    if (frame) {
      const chartId = frame[0].match(/<c:chart\b[^>]*r:id="([^"]+)"/)?.[1] ?? "";
      const rel = rels[chartId];
      if (!rel) return;
      const chartXml = text(parts, rel.target);
      if (!chartXml) return;
      const frameExt = frame[0].match(/<xdr:ext\b[^>]*cx="(\d+)"[^>]*cy="(\d+)"/);
      anchors.push({
        id,
        kind: "chart",
        ...baseAnchor,
        cx: frameExt ? Number(frameExt[1]) : baseAnchor.cx,
        cy: frameExt ? Number(frameExt[2]) : baseAnchor.cy,
        chart: parseChart(chartXml),
      });
    }
  });
  return anchors;
}

function parseComments(parts: Record<string, Uint8Array>, path: string): NativeCommentCell[] {
  const xml = text(parts, path);
  if (!xml) return [];
  const authors: string[] = [];
  const authorsBlock = xml.match(/<authors>([\s\S]*?)<\/authors>/);
  if (authorsBlock) {
    for (const match of authorsBlock[1].matchAll(/<author>([\s\S]*?)<\/author>/g)) authors.push(unescapeXml(match[1]));
  }
  const out: NativeCommentCell[] = [];
  for (const match of xml.matchAll(/<comment\b([^>]*)>([\s\S]*?)<\/comment>/g)) {
    const ref = attr(match[1], "ref");
    const authorId = Number(attr(match[1], "authorId"));
    const rowMatch = ref.match(/^([A-Z]+)(\d+)/);
    if (!rowMatch) continue;
    const letters = rowMatch[1];
    let column = 0;
    for (const char of letters) column = column * 26 + (char.charCodeAt(0) - 64);
    const row = Number(rowMatch[2]);
    const body = match[2].match(/<t\b[^>]*>([\s\S]*?)<\/t>/);
    out.push({
      row: row - 1,
      column: column - 1,
      text: body ? unescapeXml(body[1]) : "",
      author: authors[authorId] ?? "",
    });
  }
  return out;
}

/** 把 NativeExtras 解析成界面可用的只读覆盖层。 */
export function parseNativeOverlay(extras: NativeExtras | null): NativeOverlay {
  if (!extras) return EMPTY_OVERLAY;
  const overlay: NativeOverlay = { bySheet: {}, imageCount: 0, chartCount: 0, commentCount: 0 };
  for (const [sheetName, refs] of Object.entries(extras.bySheetName)) {
    const anchors = refs.drawing ? parseDrawing(extras.parts, refs.drawing, sheetName) : [];
    const comments = refs.legacyOrigin ? parseComments(extras.parts, refs.legacyOrigin) : [];
    if (anchors.length === 0 && comments.length === 0) continue;
    overlay.bySheet[sheetName] = { anchors, comments };
    overlay.imageCount += anchors.filter((item) => item.kind === "image").length;
    overlay.chartCount += anchors.filter((item) => item.kind === "chart").length;
    overlay.commentCount += comments.length;
  }
  return overlay;
}

/** 把这张表里的 EMF/WMF 交给后端 GDI+ 光栅化，返回补好 dataUrl 的新覆盖层。 */
export async function rasterizeMetafiles(overlay: NativeOverlay): Promise<NativeOverlay> {
  const pending = Object.values(overlay.bySheet)
    .flatMap((sheet) => sheet.anchors)
    .filter((anchor) => anchor.metafile && !anchor.dataUrl);
  if (!pending.length) return overlay;
  const next: NativeOverlay = {
    ...overlay,
    bySheet: Object.fromEntries(
      Object.entries(overlay.bySheet).map(([name, sheet]) => [name, { ...sheet, anchors: [...sheet.anchors] }]),
    ),
  };
  for (const anchors of Object.values(next.bySheet)) {
    for (let index = 0; index < anchors.anchors.length; index += 1) {
      const anchor = anchors.anchors[index];
      if (!anchor.metafile || anchor.dataUrl) continue;
      try {
        const base64 = await invoke<string>("rasterize_metafile", {
          data: Array.from(anchor.metafile),
          scale: 2,
        });
        if (base64) anchors.anchors[index] = { ...anchor, dataUrl: `data:image/png;base64,${base64}`, metafile: undefined };
      } catch {
        // 转换失败就保留空图；计数仍算进去，用户能看到“有图但显示不了”而不是静默丢图。
      }
    }
  }
  return next;
}

export type PixelBox = { left: number; top: number; width: number; height: number };

export type SkeletonLike = {
  rowHeaderWidthAndMarginLeft: number;
  columnHeaderHeightAndMarginTop: number;
  scrollX: number;
  scrollY: number;
  getDistanceFromTopLeft(row: number, column: number): { x: number; y: number };
  getColWidth(column: number): number;
  getRowHeight(row: number): number;
};

/** 锚点 → 画布内像素盒（含表头偏移、扣掉滚动量）。 */
export function anchorToBox(anchor: NativeAnchor, skeleton: SkeletonLike): PixelBox {
  const origin = skeleton.getDistanceFromTopLeft(anchor.fromRow, anchor.fromCol);
  const left = skeleton.rowHeaderWidthAndMarginLeft + origin.x + anchor.fromColOff / EMU_PER_PX - skeleton.scrollX;
  const top = skeleton.columnHeaderHeightAndMarginTop + origin.y + anchor.fromRowOff / EMU_PER_PX - skeleton.scrollY;

  let width = 0;
  let height = 0;
  if (typeof anchor.cx === "number" && typeof anchor.cy === "number" && anchor.cx > 0 && anchor.cy > 0) {
    width = anchor.cx / EMU_PER_PX;
    height = anchor.cy / EMU_PER_PX;
  } else {
    for (let column = anchor.fromCol; column < anchor.toCol; column += 1) width += skeleton.getColWidth(column);
    width += anchor.toColOff / EMU_PER_PX - anchor.fromColOff / EMU_PER_PX;
    for (let row = anchor.fromRow; row < anchor.toRow; row += 1) height += skeleton.getRowHeight(row);
    height += anchor.toRowOff / EMU_PER_PX - anchor.fromRowOff / EMU_PER_PX;
  }
  return { left, top, width: Math.max(8, width), height: Math.max(8, height) };
}
