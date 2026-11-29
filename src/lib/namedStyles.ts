import { WrapStrategy } from "@univerjs/core";

/**
 * 命名单元格样式库（1.3.0）。
 *
 * 样式快照只保存可跨单元格复用的格式字段，不含值 / 公式；
 * 捕获与套用都走 Univer 选区命令，因此进入既有撤销 / 重做栈。
 */

export type StyleHorizontal = "left" | "center" | "right";
export type StyleVertical = "top" | "middle" | "bottom";
export type StyleBorder = "all" | "none" | "mixed";

export type NamedStyleSnapshot = {
  fontFamily: string;
  fontSize: number;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strike: boolean;
  fontColor: string;
  fill: string;
  horizontal: StyleHorizontal;
  vertical: StyleVertical;
  numberFormat: string;
  wrap: boolean;
  border: StyleBorder;
  borderColor: string;
};

export type NamedCellStyle = {
  id: string;
  name: string;
  builtin?: boolean;
  style: NamedStyleSnapshot;
};

export const EMPTY_SNAPSHOT: NamedStyleSnapshot = {
  fontFamily: "",
  fontSize: 12,
  bold: false,
  italic: false,
  underline: false,
  strike: false,
  fontColor: "#16241d",
  fill: "",
  horizontal: "left",
  vertical: "middle",
  numberFormat: "General",
  wrap: false,
  border: "mixed",
  borderColor: "#b9cdc2",
};

/** 结构最小化的选区接口，避免在 lib 层直接依赖 facade 类型。 */
export type StyleRange = {
  getCellStyleData(): Record<string, unknown> | null;
  getBackground(): string;
  getHorizontalAlignment(): string;
  getVerticalAlignment(): string;
  getNumberFormat(): string;
  getWrap(): boolean;
  setFontWeight(value: string | null): StyleRange;
  setFontStyle(value: string | null): StyleRange;
  setFontLine(value: string | null): StyleRange;
  setFontFamily(value: string | null): StyleRange;
  setFontSize(value: number): StyleRange;
  setFontColor(value: string | null): StyleRange;
  setBackgroundColor(value: string): StyleRange;
  setHorizontalAlignment(value: string): StyleRange;
  setVerticalAlignment(value: string): StyleRange;
  setNumberFormat(value: string): StyleRange;
  setWrapStrategy(value: WrapStrategy): StyleRange;
  setBorder(type: unknown, style: unknown, color: string): StyleRange;
  Enum?: { BorderType: Record<string, unknown>; BorderStyleTypes: Record<string, unknown> };
};

function colorOf(raw: unknown): string {
  if (typeof raw === "string") return raw;
  if (raw && typeof raw === "object") {
    const rgb = (raw as { rgb?: unknown }).rgb;
    if (typeof rgb === "string") return rgb;
  }
  return "#16241d";
}

function normalizeHorizontal(raw: string): StyleHorizontal {
  if (raw === "center") return "center";
  if (raw === "normal" || raw === "right") return "right";
  return "left";
}

function normalizeVertical(raw: string): StyleVertical {
  if (raw === "top" || raw === "bottom") return raw;
  return "middle";
}

function readBorder(style: Record<string, unknown>): { border: StyleBorder; borderColor: string } {
  const bd = style.bd as Record<string, { s?: number; cl?: { rgb?: string } }> | undefined;
  if (!bd || typeof bd !== "object") return { border: "mixed", borderColor: "#b9cdc2" };
  const sides = ["t", "b", "l", "r"] as const;
  const active = sides.filter((side) => {
    const line = bd[side];
    return Boolean(line) && Number(line?.s ?? 0) > 0;
  });
  const color = bd.t?.cl?.rgb ?? bd.b?.cl?.rgb ?? bd.l?.cl?.rgb ?? bd.r?.cl?.rgb ?? "#b9cdc2";
  if (active.length === 4) return { border: "all", borderColor: color };
  if (active.length === 0) return { border: "none", borderColor: color };
  return { border: "mixed", borderColor: color };
}

/** 从选区左上角单元格读取完整格式快照（不含值 / 公式）。 */
export function captureSnapshot(range: StyleRange): NamedStyleSnapshot {
  const style = range.getCellStyleData() ?? {};
  const background = range.getBackground();
  let numberFormat = "General";
  try {
    numberFormat = range.getNumberFormat() || "General";
  } catch {
    /* 数字格式插件未就绪时退回常规 */
  }
  const underlineRaw = style.ul as { s?: number } | number | undefined;
  const underline = Boolean(underlineRaw && Number((underlineRaw as { s?: number })?.s ?? underlineRaw) > 0);
  const border = readBorder(style);
  return {
    fontFamily: typeof style.ff === "string" ? style.ff : "",
    fontSize: typeof style.fs === "number" && style.fs > 0 ? style.fs : 12,
    bold: Number(style.bl) > 0,
    italic: Number(style.it) > 0,
    underline,
    strike: Number(style.st) > 0,
    fontColor: colorOf(style.cl),
    fill: background && background !== "rgb(255, 255, 255)" ? background : "",
    horizontal: normalizeHorizontal(range.getHorizontalAlignment()),
    vertical: normalizeVertical(range.getVerticalAlignment()),
    numberFormat,
    wrap: range.getWrap(),
    border: border.border,
    borderColor: border.borderColor,
  };
}

/** 把快照套用到选区；不触碰值与公式。 */
export function applySnapshot(range: StyleRange, snapshot: NamedStyleSnapshot): void {
  range.setFontWeight(snapshot.bold ? "bold" : null);
  range.setFontStyle(snapshot.italic ? "italic" : null);
  range.setFontLine(snapshot.underline ? "underline" : snapshot.strike ? "strike" : null);
  range.setFontFamily(snapshot.fontFamily || null);
  range.setFontSize(snapshot.fontSize);
  range.setFontColor(snapshot.fontColor || null);
  range.setBackgroundColor(snapshot.fill || "#ffffff");
  range.setHorizontalAlignment(snapshot.horizontal === "right" ? "normal" : snapshot.horizontal);
  range.setVerticalAlignment(snapshot.vertical);
  range.setNumberFormat(snapshot.numberFormat || "General");
  range.setWrapStrategy(snapshot.wrap ? WrapStrategy.WRAP : WrapStrategy.OVERFLOW);
  if (range.Enum && snapshot.border !== "mixed") {
    const borderType =
      snapshot.border === "all" ? range.Enum.BorderType.ALL : range.Enum.BorderType.NONE;
    range.setBorder(borderType, range.Enum.BorderStyleTypes.THIN, snapshot.borderColor || "#b9cdc2");
  }
}

export const STYLE_NAME_MAX = 32;

/** 名称校验：非空、去空白、长度上限、不与既有名称重复。 */
export function validateStyleName(name: string, existing: string[]): { ok: boolean; message: string; trimmed: string } {
  const trimmed = name.trim();
  if (!trimmed) return { ok: false, message: "样式名称不能为空", trimmed };
  if (trimmed.length > STYLE_NAME_MAX) return { ok: false, message: `名称不能超过 ${STYLE_NAME_MAX} 个字符`, trimmed };
  if (existing.some((item) => item.trim().toLowerCase() === trimmed.toLowerCase())) {
    return { ok: false, message: "样式名称已存在", trimmed };
  }
  return { ok: true, message: "", trimmed };
}

export function makeStyleId(): string {
  return `style-${Date.now()}-${Math.floor(Math.random() * 9999)}`;
}

export function normalizeNamedStyles(value: unknown): NamedCellStyle[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter(
      (item): item is NamedCellStyle =>
        !!item &&
        typeof item === "object" &&
        typeof (item as NamedCellStyle).id === "string" &&
        typeof (item as NamedCellStyle).name === "string" &&
        (item as NamedCellStyle).style &&
        typeof (item as NamedCellStyle).style === "object",
    )
    .map((item) => ({
      id: item.id,
      name: item.name,
      builtin: !!item.builtin,
      style: { ...EMPTY_SNAPSHOT, ...item.style },
    }));
}

function keyOf(docPath: string | null, docName: string): string {
  return `soroban:styles:${docPath ? `path:${docPath}` : `name:${docName}`}`;
}

export function styleStorageKey(docPath: string | null, docName: string): string {
  return keyOf(docPath, docName);
}

export function loadNamedStyles(key: string): NamedCellStyle[] {
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? normalizeNamedStyles(JSON.parse(raw)) : [];
  } catch {
    return [];
  }
}

export function saveNamedStyles(key: string, styles: NamedCellStyle[]): void {
  try {
    if (styles.length === 0) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, JSON.stringify(styles));
  } catch {
    /* 写满时不影响表格 */
  }
}
