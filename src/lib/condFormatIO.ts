import JSZip from "jszip";
import type { FWorkbook, FWorksheet } from "@univerjs/sheets/facade";
import { CFNumberOperator, CFValueType, IIconSetType } from "@univerjs/sheets-conditional-formatting";
import { workbookSheetPaths } from "./validationIO";

export interface CfDxf {
  bg?: string;
  color?: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
}

export interface CfStop {
  type: "num" | "min" | "max" | "percent" | "percentile" | "formula";
  value?: number;
  formula?: string;
}

export interface CfSpec {
  sheetName: string;
  sqref: string;
  kind: "number" | "formula" | "text" | "colorScale" | "dataBar" | "iconSet";
  operator?: string;
  value?: number;
  value2?: number;
  text?: string;
  formula?: string;
  dxf?: CfDxf;
  stops?: CfStop[];
  colors?: string[];
  iconType?: string;
  iconStops?: CfStop[];
  reverse?: boolean;
  showValue?: boolean;
}

function decodeXml(value: string): string {
  return value
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)))
    .replace(/&amp;/g, "&");
}

function attr(head: string, name: string): string | undefined {
  const match = new RegExp(`${name}="([^"]*)"`).exec(head);
  return match ? decodeXml(match[1]) : undefined;
}

/** AARRGGBB / RRGGBB → #RRGGBB */
function toHex(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const clean = value.trim().replace(/^#/, "");
  if (!/^[0-9a-fA-F]{6,8}$/.test(clean)) return undefined;
  return `#${clean.length === 8 ? clean.slice(2) : clean}`.toUpperCase();
}

/** 读取 styles.xml 里的 dxfs（条件格式的差异样式） */
function readDxfs(xml: string): CfDxf[] {
  const block = /<dxfs[^>]*>([\s\S]*?)<\/dxfs>/.exec(xml);
  if (!block) return [];
  const result: CfDxf[] = [];
  for (const dxf of block[1].matchAll(/<dxf>([\s\S]*?)<\/dxf>/g)) {
    const body = dxf[1];
    const fill = /<fill>([\s\S]*?)<\/fill>/.exec(body);
    const font = /<font>([\s\S]*?)<\/font>/.exec(body);
    const bg =
      (fill ? toHex(attr(/<patternFill[^>]*>/.exec(fill[1])?.[0] ?? "", "bgColor")) : undefined) ??
      (fill ? toHex(/<fgColor[^>]*rgb="([^"]*)"/.exec(fill[1])?.[1]) : undefined) ??
      (fill ? toHex(/<bgColor[^>]*rgb="([^"]*)"/.exec(fill[1])?.[1]) : undefined);
    const color = font ? toHex(/<color[^>]*rgb="([^"]*)"/.exec(font[1])?.[1]) : undefined;
    result.push({
      bg,
      color,
      bold: Boolean(font && /<b\/>|<b\s/.test(font[1])),
      italic: Boolean(font && /<i\/>|<i\s/.test(font[1])),
      underline: Boolean(font && /<u\/>|<u\s/.test(font[1])),
      strike: Boolean(font && /<strike\/>|<strike\s/.test(font[1])),
    });
  }
  return result;
}

function parseStop(head: string): CfStop {
  const type = (attr(head, "type") ?? "num") as CfStop["type"];
  const raw = attr(head, "val");
  if (type === "formula") return { type, formula: raw ? decodeXml(raw) : undefined };
  return { type, value: raw !== undefined ? Number(raw) : undefined };
}

/** 解析 xlsx 里的条件格式（Excel 原生 cfRule） */
export async function readConditionalFormats(bytes: Uint8Array): Promise<CfSpec[]> {
  const zip = await JSZip.loadAsync(bytes);
  const workbookFile = zip.file("xl/workbook.xml");
  const relsFile = zip.file("xl/_rels/workbook.xml.rels");
  if (!workbookFile || !relsFile) return [];
  const stylesEntry = zip.file("xl/styles.xml");
  const dxfs = stylesEntry ? readDxfs(await stylesEntry.async("string")) : [];
  const paths = workbookSheetPaths(await workbookFile.async("string"), await relsFile.async("string"));
  const specs: CfSpec[] = [];
  for (const [name, file] of paths) {
    const entry = zip.file(file);
    if (!entry) continue;
    const xml = await entry.async("string");
    for (const block of xml.matchAll(/<conditionalFormatting[^>]*sqref="([^"]*)"[^>]*>([\s\S]*?)<\/conditionalFormatting>/g)) {
      const sqref = block[1].replaceAll("$", "");
      for (const rule of block[2].matchAll(/<cfRule[^>]*>([\s\S]*?)<\/cfRule>|<cfRule[^>]*\/>/g)) {
        const head = rule[0].slice(0, rule[0].indexOf(">") + 1);
        const body = rule[1] ?? "";
        const type = attr(head, "type") ?? "";
        const dxfId = attr(head, "dxfId");
        const dxf = dxfId ? dxfs[Number(dxfId)] : undefined;
        const formulas = [...body.matchAll(/<formula>([\s\S]*?)<\/formula>/g)].map((item) => decodeXml(item[1]));
        const base = { sheetName: name, sqref, dxf };
        if (type === "cellIs") {
          const operator = attr(head, "operator") ?? "greaterThan";
          const first = formulas[0];
          const second = formulas[1];
          specs.push({
            ...base,
            kind: "number",
            operator,
            value: first !== undefined ? Number(first) : undefined,
            value2: second !== undefined ? Number(second) : undefined,
          });
        } else if (type === "expression" && formulas[0]) {
          specs.push({ ...base, kind: "formula", formula: formulas[0] });
        } else if (type === "containsText" || type === "notContainsText" || type === "beginsWith" || type === "endsWith") {
          specs.push({ ...base, kind: "text", operator: type, text: attr(head, "text") ?? "" });
        } else if (type === "colorScale") {
          const stops = [...body.matchAll(/<cfvo[^>]*\/>/g)].map((item) => parseStop(item[0]));
          const colors = [...body.matchAll(/<color[^>]*rgb="([^"]*)"/g)].map((item) => toHex(item[1]) ?? "#FFFFFF");
          if (stops.length >= 2 && colors.length >= 2) specs.push({ ...base, kind: "colorScale", stops, colors });
        } else if (type === "dataBar") {
          const stops = [...body.matchAll(/<cfvo[^>]*\/>/g)].map((item) => parseStop(item[0]));
          const color = toHex(/<color[^>]*rgb="([^"]*)"/.exec(body)?.[1]) ?? "#638EC6";
          if (stops.length >= 2) {
            specs.push({
              ...base,
              kind: "dataBar",
              stops,
              colors: [color],
              showValue: attr(head, "showValue") !== "0",
            });
          }
        } else if (type === "iconSet") {
          const iconType = attr(head, "iconSet") ?? "3TrafficLights1";
          const stops = [...body.matchAll(/<cfvo[^>]*\/>/g)].map((item) => parseStop(item[0]));
          specs.push({
            ...base,
            kind: "iconSet",
            iconType,
            iconStops: stops,
            reverse: attr(head, "reverse") === "1",
            showValue: attr(head, "showValue") !== "0",
          });
        }
      }
    }
  }
  return specs;
}

function stopValue(stop: CfStop | undefined): { type: CFValueType; value?: number } {
  switch (stop?.type) {
    case "min":
      return { type: CFValueType.min };
    case "max":
      return { type: CFValueType.max };
    case "percent":
      return { type: CFValueType.percent, value: stop.value ?? 0 };
    case "percentile":
      return { type: CFValueType.percentile, value: stop.value ?? 0 };
    case "formula":
      return { type: CFValueType.formula, value: Number(String(stop.formula ?? "").replace(/^=/, "")) || 0 };
    default:
      return { type: CFValueType.num, value: stop?.value ?? 0 };
  }
}

const ICON_TYPES = new Set(Object.values(IIconSetType) as string[]);

/** 把解析结果写回 Univer：先清掉桥接层在同一批区域上生成的规则，再按原生 XML 重建 */
export function applyConditionalFormats(book: FWorkbook, specs: CfSpec[]): number {
  let applied = 0;
  const seen = new Set<string>();
  const purge = new Map<string, Set<string>>();
  for (const spec of specs) {
    if (!spec.sqref) continue;
    if (!purge.has(spec.sheetName)) {
      const sheet = book.getSheetByName(spec.sheetName);
      if (!sheet) continue;
      purge.set(spec.sheetName, new Set());
      seen.add(spec.sheetName);
    }
    const sheet = book.getSheetByName(spec.sheetName);
    if (!sheet) continue;
    try {
      const range = sheet.getRange(spec.sqref).getRange();
      const key = `${range.startRow}:${range.startColumn}`;
      const bucket = purge.get(spec.sheetName);
      if (bucket?.has(key)) continue;
      bucket?.add(key);
      // 桥接层对同一区域生成的规则先删掉：它经常只认出类型、丢掉阈值或颜色
      for (const rule of sheet.getConditionalFormattingRules()) {
        if (rule.ranges.some((item) => item.startRow === range.startRow && item.startColumn === range.startColumn)) {
          sheet.deleteConditionalFormattingRule(rule.cfId);
        }
      }
    } catch {
      /* 区域串异常时跳过清理，交给下面的添加 */
    }
  }
  for (const spec of specs) {
    if (!spec.sqref) continue;
    const sheet = book.getSheetByName(spec.sheetName);
    if (!sheet) continue;
    try {
      const range = sheet.getRange(spec.sqref);
      const builder = sheet.newConditionalFormattingRule();
      if (spec.kind === "colorScale" && spec.stops && spec.colors) {
        builder
          .setColorScale(
            spec.colors.map((color, index) => ({
              index,
              color,
              value: stopValue(spec.stops?.[index]),
            })),
          )
          .setRanges([range.getRange()]);
      } else if (spec.kind === "dataBar" && spec.stops) {
        builder
          .setDataBar({
            min: stopValue(spec.stops[0]),
            max: stopValue(spec.stops[1]),
            isGradient: true,
            positiveColor: spec.colors?.[0] ?? "#638EC6",
            nativeColor: "#D24A3A",
            isShowValue: spec.showValue !== false,
          })
          .setRanges([range.getRange()]);
      } else if (spec.kind === "iconSet") {
        const iconType = (ICON_TYPES.has(spec.iconType ?? "") ? spec.iconType : "3TrafficLights1") as IIconSetType;
        const stops = spec.iconStops ?? [];
        const configs = stops.map((stop, index) => {
          const next = stops[index + 1];
          const last = index === stops.length - 1;
          return {
            iconType,
            iconId: String(index),
            operator: last ? CFNumberOperator.lessThanOrEqual : CFNumberOperator.greaterThan,
            value: stopValue(next ?? stop),
          };
        });
        if (configs.length >= 3) {
          builder.setIconSet({ iconConfigs: configs, isShowValue: spec.showValue !== false }).setRanges([range.getRange()]);
        } else {
          continue;
        }
      } else {
        let highlight = builder.whenNumberGreaterThan(-Infinity);
        if (spec.kind === "formula" && spec.formula) {
          highlight = highlight.whenFormulaSatisfied(spec.formula.startsWith("=") ? spec.formula : `=${spec.formula}`);
        } else if (spec.kind === "text" && spec.text) {
          const text = spec.text;
          if (spec.operator === "notContainsText") highlight = highlight.whenTextDoesNotContain(text);
          else if (spec.operator === "beginsWith") highlight = highlight.whenTextStartsWith(text);
          else if (spec.operator === "endsWith") highlight = highlight.whenTextEndsWith(text);
          else highlight = highlight.whenTextContains(text);
        } else if (spec.kind === "number" && spec.value !== undefined && !Number.isNaN(spec.value)) {
          const value = spec.value;
          const second = spec.value2 ?? 0;
          switch (spec.operator) {
            case "lessThan":
              highlight = highlight.whenNumberLessThan(value);
              break;
            case "greaterThanOrEqual":
              highlight = highlight.whenNumberGreaterThanOrEqualTo(value);
              break;
            case "lessThanOrEqual":
              highlight = highlight.whenNumberLessThanOrEqualTo(value);
              break;
            case "equal":
              highlight = highlight.whenNumberEqualTo(value);
              break;
            case "notEqual":
              highlight = highlight.whenNumberNotEqualTo(value);
              break;
            case "between":
              highlight = highlight.whenNumberBetween(value, second);
              break;
            case "notBetween":
              highlight = highlight.whenNumberNotBetween(value, second);
              break;
            default:
              highlight = highlight.whenNumberGreaterThan(value);
              break;
          }
        } else {
          continue;
        }
        if (spec.dxf?.bg) highlight = highlight.setBackground(spec.dxf.bg);
        if (spec.dxf?.color) highlight = highlight.setFontColor(spec.dxf.color);
        if (spec.dxf?.bold) highlight = highlight.setBold(true);
        if (spec.dxf?.italic) highlight = highlight.setItalic(true);
        if (spec.dxf?.underline) highlight = highlight.setUnderline(true);
        if (spec.dxf?.strike) highlight = highlight.setStrikethrough(true);
        highlight.setRanges([range.getRange()]);
      }
      sheet.addConditionalFormattingRule(builder.build());
      applied += 1;
    } catch {
      /* 单条规则异常不影响其它规则 */
    }
  }
  return applied;
}

/* ------------------------------------------------------------------ */
/* 导出：把 Univer 里的条件格式写回 xlsx 原生 <conditionalFormatting>    */
/* ------------------------------------------------------------------ */

/** Univer 规则里出现的颜色可能是 #RRGGBB / rgb() / rgba() / 8 位 hex */
export function normalizeColor(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const raw = value.trim();
  const rgb = /^rgba?\(([^)]+)\)$/i.exec(raw);
  if (rgb) {
    const parts = rgb[1].split(",").map((item) => Number(item.trim()));
    if (parts.length >= 3 && parts.slice(0, 3).every((item) => Number.isFinite(item))) {
      return `#${parts
        .slice(0, 3)
        .map((item) => Math.max(0, Math.min(255, Math.round(item))).toString(16).padStart(2, "0"))
        .join("")}`.toUpperCase();
    }
  }
  const hex = raw.replace(/^#/, "");
  if (/^[0-9a-fA-F]{8}$/.test(hex)) return `#${hex.slice(2)}`.toUpperCase();
  if (/^[0-9a-fA-F]{6}$/.test(hex)) return `#${hex}`.toUpperCase();
  if (/^[0-9a-fA-F]{3}$/.test(hex)) return `#${hex.split("").map((char) => char + char).join("")}`.toUpperCase();
  return undefined;
}

type LooseRule = {
  cfId?: string;
  stopIfTrue?: boolean;
  ranges?: Array<{ startRow: number; endRow: number; startColumn: number; endColumn: number }>;
  rule?: {
    type?: string;
    subType?: string;
    operator?: string;
    value?: number | string | [number, number];
    style?: Record<string, unknown>;
    config?: unknown;
    isShowValue?: boolean;
  };
};

export type CfWorkbookSheet = { sheetName: string; rules: LooseRule[] };

const columnName = (index: number): string => {
  let value = index + 1;
  let name = "";
  while (value > 0) {
    const remainder = (value - 1) % 26;
    name = String.fromCharCode(65 + remainder) + name;
    value = Math.floor((value - 1) / 26);
  }
  return name;
};

const rangeRef = (range: NonNullable<LooseRule["ranges"]>[number]): string => {
  const start = `${columnName(range.startColumn)}${range.startRow + 1}`;
  const end = `${columnName(range.endColumn)}${range.endRow + 1}`;
  return start === end ? start : `${start}:${end}`;
};

const escapeXml = (value: string): string =>
  value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Univer 的样式颜色字段既可能是字符串，也可能是 {rgb} 对象 */
const styleColor = (value: unknown): string | undefined => {
  if (typeof value === "string") return normalizeColor(value);
  if (value && typeof value === "object" && "rgb" in value) {
    return normalizeColor(String((value as { rgb?: unknown }).rgb ?? ""));
  }
  return undefined;
};

/** Univer IStyleBase → dxf 的 key，用于去重 */
function dxfKey(style: Record<string, unknown> | undefined): string | undefined {
  if (!style) return undefined;
  const bg = styleColor(style.bg) ?? styleColor(style.backgroundColor);
  const color = styleColor(style.cl) ?? styleColor(style.color) ?? styleColor(style.foreColor);
  const bold = Number(style.bl ?? 0) > 0;
  const italic = Number(style.it ?? 0) > 0;
  const underline = Boolean(style.ul);
  const strike = Boolean(style.st);
  if (!bg && !color && !bold && !italic && !underline && !strike) return undefined;
  return JSON.stringify({ bg, color, bold, italic, underline, strike });
}

function dxfXml(key: string): string {
  const value = JSON.parse(key) as CfDxf;
  const fontParts = [
    value.color ? `<color rgb="FF${value.color.slice(1)}"/>` : "",
    value.bold ? "<b/>" : "",
    value.italic ? "<i/>" : "",
    value.underline ? "<u/>" : "",
    value.strike ? "<strike/>" : "",
  ].join("");
  const font = fontParts ? `<font>${fontParts}</font>` : "";
  const fill = value.bg
    ? `<fill><patternFill patternType="solid"><fgColor rgb="FF${value.bg.slice(1)}"/><bgColor rgb="FF${value.bg.slice(1)}"/></patternFill></fill>`
    : "";
  return `<dxf>${font}${fill}</dxf>`;
}

const cfvoXml = (type: string, value: number | string | undefined): string => {
  const map: Record<string, string> = {
    min: "min",
    max: "max",
    num: "num",
    percent: "percent",
    percentile: "percentile",
    formula: "formula",
  };
  const kind = map[type] ?? "num";
  if (kind === "min" || kind === "max") return `<cfvo type="${kind}"/>`;
  const raw = typeof value === "string" ? value.replace(/^=/, "") : value;
  return `<cfvo type="${kind}" val="${escapeXml(String(raw ?? 0))}"/>`;
};

/**
 * 把 Univer 的条件格式规则写进 xlsx：sheet XML 里补 <conditionalFormatting>，
 * styles.xml 里补对应 <dxf>。这样用 Excel / WPS 打开也能看到同样的高亮。
 */
export async function writeConditionalFormats(
  bytes: Uint8Array,
  sheets: Array<{ sheetName: string; rules: LooseRule[] }>,
): Promise<Uint8Array> {
  const usable = sheets.filter((item) => item.rules.length > 0);
  if (usable.length === 0) return bytes;
  const zip = await JSZip.loadAsync(bytes);
  const workbookFile = zip.file("xl/workbook.xml");
  const relsFile = zip.file("xl/_rels/workbook.xml.rels");
  if (!workbookFile || !relsFile) return bytes;
  const paths = workbookSheetPaths(await workbookFile.async("string"), await relsFile.async("string"));
  const pathOf = paths;

  const stylesEntry = zip.file("xl/styles.xml");
  const stylesXml = stylesEntry ? await stylesEntry.async("string") : "";
  const dxfsMatch = stylesXml ? /<dxfs\b[^>]*?(\/>|>([\s\S]*?)<\/dxfs>)/.exec(stylesXml) : null;
  const dxfsBlock = dxfsMatch?.[0] ?? "";
  const existingDxfs = dxfsMatch?.[2]
    ? [...(dxfsMatch[2].matchAll(/<dxf>[\s\S]*?<\/dxf>/g))].map((item) => item[0])
    : [];
  const dxfIndex = new Map<string, number>();
  const dxfList = [...existingDxfs];
  existingDxfs.forEach((xml, index) => {
    const key = xml;
    if (!dxfIndex.has(key)) dxfIndex.set(key, index);
  });

  let priority = 1;
  let written = 0;
  for (const sheet of usable) {
    const file = pathOf.get(sheet.sheetName);
    if (!file) continue;
    const entry = zip.file(file);
    if (!entry) continue;
    let xml = await entry.async("string");
    const blocks: string[] = [];
    for (const rule of sheet.rules) {
      const ranges = rule.ranges ?? [];
      if (!ranges.length) continue;
      const sqref = ranges.map(rangeRef).join(" ");
      const body = rule.rule;
      if (!body?.type) continue;
      const head: string[] = [];
      let inner = "";
      const styleKey = dxfKey(body.style);
      let dxfId: number | undefined;
      if (styleKey) {
        if (!dxfIndex.has(styleKey)) {
          dxfIndex.set(styleKey, dxfList.length);
          dxfList.push(dxfXml(styleKey));
        }
        dxfId = dxfIndex.get(styleKey);
      }
      if (body.type === "colorScale") {
        const config = (body.config ?? []) as Array<{ color?: string; value?: { type?: string; value?: number } }>;
        if (config.length < 2) continue;
        head.push(`type="colorScale"`, `priority="${priority++}"`);
        const stops = config.map((stop) => {
          const type = stop.value?.type ?? (stop === config[0] ? "min" : stop === config[config.length - 1] ? "max" : "percentile");
          return cfvoXml(String(type), stop.value?.value ?? (type === "max" ? 100 : 0));
        });
        const colors = config.map((stop) => `<color rgb="FF${(normalizeColor(stop.color) ?? "#FFFFFF").slice(1)}"/>`);
        inner = `${stops.join("")}${colors.join("")}`;
      } else if (body.type === "dataBar") {
        const config = (body.config ?? {}) as { min?: { type?: string; value?: number }; max?: { type?: string; value?: number }; positiveColor?: string };
        head.push(`type="dataBar"`, `priority="${priority++}"`, body.isShowValue === false ? 'showValue="0"' : "");
        // 基础 schema 里数据条的 cfvo/color 必须包在 <dataBar> 里，
        // 直接平铺虽然 Excel 能读，但桥接库（LuckyExcel）会解析失败
        inner = `<dataBar>${cfvoXml(config.min?.type ?? "min", config.min?.value)}${cfvoXml(config.max?.type ?? "max", config.max?.value)}<color rgb="FF${(normalizeColor(config.positiveColor) ?? "#638EC6").slice(1)}"/></dataBar>`;
      } else if (body.type === "iconSet") {
        const config = (body.config ?? []) as Array<{ iconType?: string; value?: { type?: string; value?: number } }>;
        if (config.length < 3) continue;
        const iconSet = config[0]?.iconType ?? "3TrafficLights1";
        head.push(`type="iconSet"`, `iconSet="${escapeXml(iconSet)}"`, `priority="${priority++}"`, body.isShowValue === false ? 'showValue="0"' : "");
        // Univer 每个 config 的 value 是这一档的上界；Excel 的 cfvo 写的是下界，首档补 0
        const thresholds = [
          `<cfvo type="percent" val="0"/>`,
          ...config.slice(0, -1).map((item) => cfvoXml(String(item.value?.type ?? "percent"), item.value?.value)),
        ];
        inner = thresholds.join("");
      } else if (body.type === "highlightCell") {
        if (body.subType === "number") {
          const operator = body.operator ?? "greaterThan";
          head.push(`type="cellIs"`, `operator="${escapeXml(operator)}"`, `priority="${priority++}"`);
          const values = Array.isArray(body.value) ? body.value : [body.value];
          inner = values
            .filter((item) => item !== undefined && item !== null && item !== "")
            .map((item) => `<formula>${escapeXml(String(item))}</formula>`)
            .join("");
        } else if (body.subType === "text") {
          const operator = body.operator ?? "containsText";
          const map: Record<string, string> = {
            containsText: "containsText",
            notContainsText: "notContainsText",
            beginsWith: "beginsWith",
            endsWith: "endsWith",
          };
          const type = map[operator] ?? "containsText";
          const text = String(body.value ?? "");
          head.push(`type="${type}"`, `text="${escapeXml(text)}"`, `priority="${priority++}"`);
          inner = `<formula>${escapeXml(
            type === "containsText"
              ? `NOT(ISERROR(SEARCH("${text}",${rangeRef(ranges[0])})))`
              : type === "notContainsText"
                ? `ISERROR(SEARCH("${text}",${rangeRef(ranges[0])}))`
                : type === "beginsWith"
                  ? `LEFT(${rangeRef(ranges[0])},${text.length})="${text}"`
                  : `RIGHT(${rangeRef(ranges[0])},${text.length})="${text}"`,
          )}</formula>`;
        } else if (body.subType === "formula") {
          head.push(`type="expression"`, `priority="${priority++}"`);
          inner = `<formula>${escapeXml(String(body.value ?? "").replace(/^=/, ""))}</formula>`;
        } else if (body.subType === "duplicateValues") {
          head.push(`type="duplicateValues"`, `priority="${priority++}"`);
        } else if (body.subType === "uniqueValues") {
          head.push(`type="uniqueValues"`, `priority="${priority++}"`);
        } else {
          continue;
        }
      } else {
        continue;
      }
      if (dxfId !== undefined) head.push(`dxfId="${dxfId}"`);
      if (rule.stopIfTrue) head.push(`stopIfTrue="1"`);
      blocks.push(`<conditionalFormatting sqref="${sqref}"><cfRule ${head.filter(Boolean).join(" ")}>${inner}</cfRule></conditionalFormatting>`);
      written += 1;
    }
    if (!blocks.length) continue;
    xml = xml.replace(/<conditionalFormatting[\s\S]*?<\/conditionalFormatting>/g, "");
    const insertAt = ["<dataValidations", "<hyperlinks", "<printOptions", "<pageMargins", "<pageSetup", "<headerFooter", "<extLst", "</worksheet>"].reduce(
      (found, tag) => (found >= 0 ? found : xml.indexOf(tag)),
      -1,
    );
    xml = insertAt >= 0 ? `${xml.slice(0, insertAt)}${blocks.join("")}${xml.slice(insertAt)}` : xml;
    zip.file(file, xml);
  }
  if (!written) return bytes;

  if (stylesXml && dxfList.length) {
    const block = `<dxfs count="${dxfList.length}">${dxfList.join("")}</dxfs>`;
    const next = dxfsBlock
      ? stylesXml.replace(dxfsBlock, block)
      : /<tableStyles[^>]*\/>|<tableStyles[\s\S]*?<\/tableStyles>/.test(stylesXml)
        ? stylesXml.replace(/<tableStyles[^>]*\/>|<tableStyles[\s\S]*?<\/tableStyles>/, (match) => `${block}${match}`)
        : stylesXml.replace("</styleSheet>", `${block}</styleSheet>`);
    zip.file("xl/styles.xml", next);
  }
  return zip.generateAsync({ type: "uint8array", compression: "DEFLATE" });
}



